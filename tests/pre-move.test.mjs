import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeMap, makeSkill, makeProfile, DEFAULT_TERRAINS } from '../src/defaults.js';
import * as E from '../src/engine.js';
import { formatEvent, skillSummary } from '../src/narrator.js';
import { applyManualChange } from '../src/manual.js';
import { buildFromDesign, designFromProfile } from '../src/creator.js';

const rules = { formula: 'diminishing', defenseScale: 600, variance: 0, hitEnabled: false, counter: true, minDamage: 1 };
const sup = (effects, over = {}) => makeSkill({ kind: 'support', target: 'self', effects, ...over });
const dash = over => sup([{ type: 'mov_up', value: 2, turns: 1 }], { id: 'dash', name: '疾走', ...over });
const buff = over => sup([{ type: 'atk_up', value: 30, turns: 2 }], { id: 'buff', name: '鼓舞', ...over });
const battle = (units, at, over) => E.createBattle(makeMap({ w: 14, h: 5, placements: units.map((u, i) => ({ unitId: u.id, x: at[i][0], y: at[i][1] })), ...over }), units, DEFAULT_TERRAINS);
const hero = over => makeUnit({ id: 'hero', name: '勇者', side: 'player', hp: 1000, atk: 400, mov: 4, ...over });
const orc = over => makeUnit({ id: 'orc', name: '兽人', side: 'enemy', hp: 1000, atk: 400, mov: 3, ...over });

test('提高移动力的己方技能默认移动前可用；其他辅助技能可以开关；只记录与默认不同的选择', () => {
    const norm = s => E.normalizeSkill(s);
    assert.ok(E.isPreMove(norm(dash())) && !E.isPreMove(norm(buff())));
    assert.ok(E.isPreMove(norm(buff({ preMove: true }))) && !E.isPreMove(norm(dash({ preMove: false }))));
    assert.ok(!('preMove' in norm(dash({ preMove: true }))) && !('preMove' in norm(buff({ preMove: false }))));
    assert.ok(!E.isPreMove(norm(dash({ quick: true }))), '速攻本来就能在移动前用');
    assert.ok(!E.isPreMove(norm(dash({ target: 'enemy' }))) && !E.isPreMove(norm(makeSkill({ preMove: true }))));
});

test('移动前释放：立刻多走两格，不能再攻击或放技能，待机后结束', () => {
    const b = battle([hero({ skills: [dash(), buff(), buff({ id: 'q', quick: true })] }), orc()], [[0, 2], [1, 2]]), [h, o] = b.units;
    const far = () => Math.max(...[...E.reachable(b, h).values()].map(n => n.cost));
    const before = far(), ev = E.doSkill(b, h, h.skills[0], 0, 2, rules);
    assert.deepEqual([h.acted, h.moved, E.isSpent(b, h), far() - before], [false, false, true, 2]);
    assert.match(formatEvent(ev), /移动前释放/);
    assert.match(skillSummary(h.skills[0]), /移动前可用/);
    assert.deepEqual(E.attackTargets(b, h), []);
    assert.throws(() => E.doAttack(b, h, o, rules), /已经用掉/);
    assert.throws(() => E.doSkill(b, h, h.skills[1], 0, 2, rules), /已经用掉/);
    E.doSkill(b, h, h.skills[2], 0, 2, rules);
    E.doMove(b, h, 0, 3);
    assert.equal(h.acted, false);
    E.doWait(b, h);
    assert.ok(h.acted && !('spentTurn' in h));
});

test('移动后释放与普通技能一样结束行动；多次行动的角色用完后还能攻击', () => {
    const b = battle([hero({ skills: [dash()] }), orc()], [[0, 2], [9, 0]]), h = b.units[0];
    E.doMove(b, h, 1, 2);
    const ev = E.doSkill(b, h, h.skills[0], 1, 2, rules);
    assert.ok(h.acted && !ev.skill.first);
    const c = battle([hero({ skills: [dash()], actions: 2 }), orc()], [[0, 2], [5, 2]]), twice = c.units[0];
    E.doSkill(c, twice, twice.skills[0], 0, 2, rules);
    E.doMove(c, twice, 4, 2);
    assert.equal(E.endAction(c, twice), true);
    assert.equal(E.attackTargets(c, twice).length, 1);
});

test('没有走完就结束回合，下一回合照常行动；手动重置也会恢复', () => {
    const b = battle([hero({ skills: [dash()] }), orc({ ai: 'stationary' })], [[0, 2], [13, 0]]), h = b.units[0];
    E.doSkill(b, h, h.skills[0], 0, 2, rules);
    E.endPlayerPhase(b, rules);
    assert.equal(E.isSpent(b, h), false);
    E.doSkill(b, h, h.skills[0], 0, 2, rules);
    applyManualChange(b, { type: 'restore', uid: h.uid }, {});
    assert.equal(E.isSpent(b, h), false);
});

test('AI 先加速再前进，比平时走得更远；LLM 指挥官选择时同样如此', () => {
    const go = (skills, act) => {
        const b = battle([hero(), orc({ skills })], [[0, 2], [13, 2]]), o = b.units[1];
        b.phase = 'enemy';
        const events = act(b, o);
        assert.ok(o.acted);
        return [13 - o.x, events.map(e => e.type)];
    };
    const ai = (b, o) => E.aiAct(b, o, rules);
    assert.deepEqual(go([], ai), [3, ['move']]);
    assert.deepEqual(go([dash()], ai), [5, ['skill', 'move']]);
    assert.deepEqual(go([dash()], (b, o) => E.actWithPlan(b, o, E.aiOptions(b, o, rules).find(p => p.kind === 'skill'), rules).events), [5, ['skill', 'move']]);
    assert.deepEqual(go([dash()], (b, o) => { o.ai = 'stationary'; return ai(b, o); }), [0, ['skill']]);
});

test('写卡格式保留开关', () => {
    const p = makeProfile({ name: 'x', units: [hero({ skills: [dash({ preMove: false }), buff({ preMove: true }), dash({ id: 'd2', name: '冲刺' })] })], maps: [] });
    const out = designFromProfile(p), r = buildFromDesign(out);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.profile.units[0].skills.map(s => s.preMove), [false, true, undefined]);
});
