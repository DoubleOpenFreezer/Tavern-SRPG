import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeSkill, makeMap, makeProfile, defaultRules } from '../src/defaults.js';
import * as E from '../src/engine.js';
import { actionFrames } from '../src/ui/action-process.js';
import { buildFromDesign, designFromProfile } from '../src/creator.js';

const rules = { ...defaultRules(), hitEnabled: false, variance: 0 }, rng = () => 0.5;

function setup(hero = {}, foe = {}) {
    const p = makeProfile({ units: [
        makeUnit({ id: 'h', name: '主角', side: 'player', hp: 9000, ...hero }), makeUnit({ id: 'k', name: '同伴', side: 'player', hp: 9000 }),
        makeUnit({ id: 'f', name: '首领', side: 'enemy', hp: 9000, ...foe }), makeUnit({ id: 'g', name: '小兵', side: 'enemy', hp: 9000 })] });
    const map = makeMap({ w: 8, h: 3, placements: [['h', 2, 1], ['k', 0, 1], ['f', 3, 1], ['g', 6, 1]].map(([unitId, x, y]) => ({ unitId, x, y })) });
    map.tiles = Array(24).fill('plain');
    p.maps = [map];
    const b = E.createBattle(map, p.units, p.terrains);
    return { p, b, h: b.units[0], k: b.units[1], f: b.units[2] };
}

test('行动 3 次：每次都能重新移动和攻击，用完才算已行动，下回合恢复', () => {
    const { b, h, k, f } = setup({ actions: 3 });
    assert.equal(E.extraActions(b, h), 2);
    assert.equal(E.doAttack(b, h, f, rules, rng, 'none').again, true);
    assert.deepEqual([h.acted, h.moved, E.extraActions(b, h)], [false, false, 1]);
    assert.ok(E.doMove(b, h, 2, 0));
    assert.equal(E.doWait(b, h).again, true);
    E.doMove(b, h, 2, 1);
    assert.equal('again' in E.doAttack(b, h, f, rules, rng, 'none'), false);
    assert.deepEqual([h.acted, E.extraActions(b, h)], [true, 0]);
    E.doWait(b, k);
    assert.equal(k.acted, true, '没有设置的单位仍是一次');
    E.endPlayerPhase(b, rules, rng);
    assert.deepEqual([h.acted, E.extraActions(b, h)], [false, 2]);
});

test('与「额外行动」效果叠加，多一次；冷却中的技能不会提前恢复', () => {
    const haste = makeSkill({ id: 'q', name: '疾行', kind: 'support', target: 'self', quick: true, effects: [{ type: 'refresh' }] });
    const slam = makeSkill({ id: 's', name: '重击', kind: 'physical', power: 100, rangeMax: 1, cooldown: 1 });
    const { b, h, f } = setup({ actions: 2, skills: [haste, slam] });
    E.doSkill(b, h, h.skills[0], h.x, h.y, rules, rng);
    assert.equal(E.extraActions(b, h), 2);
    E.doSkill(b, h, h.skills[1], f.x, f.y, rules, rng);
    assert.equal(E.skillUsable(h.skills[1], h), false);
    E.doWait(b, h); assert.equal(h.acted, false);
    E.doWait(b, h); assert.equal(h.acted, true);
});

test('AI 单位按次数行动，后续行动排在同伴之后；回放中途不变灰', () => {
    const { b, f } = setup({}, { actions: 2 });
    const before = structuredClone(b), evs = E.endPlayerPhase(b, rules, rng);
    assert.equal(evs.filter(e => e.type === 'attack' && e.actor.name === '首领').length, 2);
    const order = evs.filter(e => e.actor && ['attack', 'move', 'wait'].includes(e.type)).map(e => e.actor.name);
    assert.ok(order.indexOf('小兵') > order.indexOf('首领') && order.indexOf('小兵') < order.lastIndexOf('首领'));
    assert.equal(f.acted, false);
    const one = evs.filter(e => e.type === 'attack' && e.actor.name === '首领');
    const greyed = one.map(e => [...actionFrames(before, b, [e, { type: 'wait', actor: { uid: 'none', name: '' } }])].at(-1).battle.units[2].acted);
    assert.deepEqual(greyed, [false, true]);
    assert.deepEqual(one.map(e => !!e.again), [true, false]);
});

test('默认值不写进单位；写卡格式可以往返并检查范围', () => {
    const { p } = setup({ actions: 2 });
    assert.equal('actions' in makeUnit({}), false);
    const raw = designFromProfile(p);
    assert.deepEqual(raw.units.map(u => u.actions), [2, undefined, undefined, undefined]);
    const again = buildFromDesign(raw);
    assert.deepEqual(again.profile.units.map(u => u.actions), [2, undefined, undefined, undefined]);
    assert.equal(again.errors.some(e => e.includes('actions')), false);
    for (const bad of [0, 20, 1.5]) { raw.units[0].actions = bad; assert.ok(buildFromDesign(raw).errors.some(e => e.includes('.actions')), String(bad)); }
    assert.equal(E.actionsOf({ kind: 'object', actions: 3 }), 1);
});
