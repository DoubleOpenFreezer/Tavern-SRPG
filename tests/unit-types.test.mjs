import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeSkill, makeMap, DEFAULT_TERRAINS, defaultRules } from './helpers/small.mjs';
import * as E from '../src/engine.js';
import { formatEvent } from '../src/narrator.js';
import { buildBattleContext } from '../src/context.js';
import { exchangePreview } from '../src/exchange.js';
import { makeProfile, makeUnitType } from '../src/defaults.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';
import { normalizeGrowth, applyGrowth } from '../src/story.js';

const rules = { ...defaultRules(), variance: 0, hitEnabled: false };
const fixed = () => 0.5;
const types = [
    { id: 'cav', name: '骑兵', desc: '冲锋陷阵', vs: { arc: { dmg: 150, hit: 10, tough: 2 } } },
    { id: 'arc', name: '弓兵', desc: '', vs: { cav: { dmg: 50 } } },
];
function battle(defs, positions, unitTypes = types) {
    return E.createBattle(makeMap({ w: 8, h: 3, placements: positions.map(([x, y], i) => ({ unitId: defs[i].id, x, y })) }), defs, DEFAULT_TERRAINS, unitTypes);
}
const rider = (over = {}) => makeUnit({ id: 'rider', name: '骑士', typeId: 'cav', hp: 40, atk: 12, def: 4, ...over });
const archer = (over = {}) => makeUnit({ id: 'archer', name: '弓手', side: 'enemy', typeId: 'arc', hp: 40, atk: 12, def: 4, ai: 'stationary', ...over });

test('兵种克制：伤害倍率与命中修正按攻防双方兵种计算，反方向使用另一条设置', () => {
    const b = battle([rider(), archer()], [[1, 1], [2, 1]]);
    const [r, a] = b.units;
    const neutral = E.calcDamage({ ...b, unitTypes: {} }, r, a, 'physical', 100, rules, fixed, true);
    assert.equal(E.calcDamage(b, r, a, 'physical', 100, rules, fixed, true), Math.round(neutral * 1.5));
    assert.equal(E.calcDamage(b, a, r, 'physical', 100, rules, fixed, true), Math.round(neutral * 0.5));
    const hitRules = { ...rules, hitEnabled: true, baseHit: 80 };
    assert.equal(E.hitChance(b, r, a, hitRules) - E.hitChance({ ...b, unitTypes: {} }, r, a, hitRules), 10);
    assert.deepEqual(E.matchup(b, a, r), { dmg: 50, hit: 0, tough: 1 });
    assert.equal(E.matchupLabel(E.matchup(b, r, a)), '伤害150%、命中+10%、韧性消耗×2');
    assert.ok(E.isNeutralMatchup(E.matchup(b, r, r)), '没有设置的组合不受影响');
});

test('兵种克制：韧性消耗倍数让一次防御扣除多点韧性，耗尽后只能承受', () => {
    const b = battle([rider(), archer({ tough: 3 })], [[1, 1], [2, 1]]);
    const [r, a] = b.units;
    const ev = E.doAttack(b, r, a, rules, fixed, 'defend');
    assert.deepEqual(ev.tough, [3, 1]);
    assert.equal(ev.matchup.dmg, 150);
    assert.match(formatEvent(ev), /兵种克制：伤害150%/);
    r.acted = false;
    const ev2 = E.doAttack(b, r, a, rules, fixed, 'defend');
    assert.deepEqual(ev2.tough, [1, 0], '剩余韧性不足时扣到 0');
    assert.ok(!E.canBrace(a, rules));
});

test('兵种克制：技能伤害同样受影响；无兵种的旧战斗不变', () => {
    const shot = makeSkill({ id: 'shot', name: '突刺', power: 100, rangeMin: 1, rangeMax: 1 });
    const b = battle([rider({ skills: [shot] }), archer()], [[1, 1], [2, 1]]);
    const [r, a] = b.units;
    const ev = E.doSkill(b, r, r.skills[0], a.x, a.y, rules, fixed, { [a.uid]: 'none' });
    assert.equal(ev.results[0].matchup.dmg, 150);
    assert.match(formatEvent(ev), /兵种克制/);
    const old = battle([rider(), archer()], [[1, 1], [2, 1]], []);
    assert.ok(E.isNeutralMatchup(E.matchup(old, old.units[0], old.units[1])));
});

test('技能可以指定兵种：伤害、命中、韧性、预测和说明都按它计算，挨打仍按自己的兵种', () => {
    const over = { power: 100, rangeMin: 1, rangeMax: 1 };
    const b = battle([rider({ typeId: 'arc', skills: [makeSkill({ id: 'own', name: '射击', ...over }), makeSkill({ id: 'as', name: '冲锋', typeId: 'cav', ...over }), makeSkill({ id: 'bad', name: '旧招', typeId: 'gone', ...over })] }), archer({ tough: 5 })], [[1, 1], [2, 1]]);
    const [r, a] = b.units, [own, as, bad] = r.skills, hitRules = { ...rules, hitEnabled: true, baseHit: 80 };
    const base = exchangePreview(b, r, a, rules, own, 'none').damage, p = exchangePreview(b, r, a, rules, as, 'none');
    assert.equal(p.damage, Math.round(base * 1.5));
    assert.deepEqual(p.range, [p.damage, p.damage]);
    assert.equal(exchangePreview(b, r, a, rules, bad, 'none').damage, base, '兵种已删除时用自己的');
    assert.equal(E.skillHitChance(b, r, as, a, hitRules) - E.skillHitChance(b, r, own, a, hitRules), 10);
    // 挨打与反击按单位自己的兵种
    assert.ok(E.isNeutralMatchup(E.matchup(b, a, r)));
    const ev = E.doSkill(b, r, as, a.x, a.y, rules, fixed, { [a.uid]: 'defend' });
    assert.deepEqual(ev.results[0].tough, [5, 3]);
    assert.equal(ev.results[0].matchup.dmg, 150);
    assert.match(formatEvent(ev), /按骑兵计算克制.*兵种克制：伤害150%/);
    const text = buildBattleContext(b);
    assert.match(text, /按骑兵计算克制/);
    assert.match(text, /骑兵 攻击 弓兵/);
});

const strong = vs => [{ id: 'cav', name: '骑兵', vs: { arc: vs } }, { id: 'arc', name: '弓兵', vs: {} }];
const duel = (vs, foe = {}, me = {}) => { const b = battle([rider({ actions: 3, ...me }), archer({ hp: 200, tough: 5, ...foe })], [[1, 1], [2, 1]], strong(vs)); return [b, ...b.units]; };

test('克制效果：无法反击，先攻也不行；默认改为防御', () => {
    const [b, r, a] = duel({ noCounter: true }, {}, { attackOrder: 'last' });
    assert.equal(E.matchupLabel(E.matchup(b, r, a)), '无法反击');
    assert.equal(E.canRespond(b, r, a, rules), false);
    assert.equal(E.previewAttack(b, r, a, rules, 'counter').responds, false);
    assert.equal(E.defaultReaction(b, r, a, rules), 'defend');
    const ev = E.doAttack(b, r, a, rules, fixed, 'counter');
    assert.deepEqual([ev.counter, ev.firstStrike], [null, null]);
    assert.equal(E.canRespond(b, a, r, rules), true, '反方向不受影响');
});

test('克制效果：破防当场打断反击，下次受到攻击也不能反击，之后解除且不会连锁', () => {
    const [b, r, a] = duel({ effects: [{ type: 'break', turns: 1 }, { type: 'heal', value: 50 }] });
    assert.equal(E.matchup(b, r, a).effects.length, 1, '只能附加减益');
    const p = exchangePreview(b, r, a, rules, null, 'counter');
    assert.deepEqual([p.disarmed, p.responds, p.counter, p.expectedCounter], [true, false, 0, 0]);
    const one = E.doAttack(b, r, a, rules, fixed, 'counter');
    assert.deepEqual([one.disarmed, one.counter, E.hasStatus(a, 'break')], [true, null, true]);
    assert.match(formatEvent(one), /陷入【破防】.*来不及反击/);
    assert.equal(E.canRespond(b, r, a, rules), false);
    const two = E.doAttack(b, r, a, rules, fixed, 'counter');
    assert.deepEqual([two.counter, two.recovered, E.hasStatus(a, 'break')], [null, true, false]);
    assert.match(formatEvent(two), /【破防】解除/);
    // 解除后重新可以被破防；没打中时照常反击，也不会破防
    const miss = E.doAttack(b, r, a, { ...rules, hitEnabled: true, baseHit: 0 }, fixed, 'counter');
    assert.equal(miss.hit, false);
    assert.ok(miss.counter);
    assert.equal(E.hasStatus(a, 'break'), false);
});

test('克制效果：命中削减韧性；技能与反击同样附加，反击附加的减益多一回合', () => {
    const stab = makeSkill({ id: 's', name: '突刺', power: 100, rangeMin: 1, rangeMax: 1 });
    const [b, r, a] = duel({ drain: 2, effects: [{ type: 'def_down', value: 20, turns: 1 }] }, {}, { skills: [stab] });
    const ev = E.doSkill(b, r, r.skills[0], a.x, a.y, rules, fixed, { [a.uid]: 'none' });
    assert.deepEqual([ev.results[0].drain, a.tough], [[5, 3], 3]);
    assert.equal(a.statuses[0].type, 'def_down');
    assert.match(formatEvent(ev), /韧性被削减 5→3/);
    const [b2, r2, a2] = duel({ effects: [{ type: 'break', turns: 1 }] });
    b2.phase = 'enemy';
    const back = E.doAttack(b2, a2, r2, rules, fixed, 'counter');
    assert.equal(back.counter.effects[0].type, 'break');
    assert.equal(a2.statuses[0].turns, 2);
    assert.match(formatEvent(back), /弓手.*陷入【破防】/);
});

test('克制效果：写卡格式往返，错误的效果会报错', () => {
    const raw = { format: DESIGN_FORMAT, name: 'x', unitTypes: [{ name: '枪', vs: [{ target: '马', noCounter: true, drain: 1, effects: [{ type: 'break', turns: 1 }] }] }, { name: '马' }], units: [{ name: '甲', side: 'player', type: '枪' }] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    const vs = Object.values(profile.unitTypes[0].vs)[0];
    assert.deepEqual(vs, { dmg: 100, hit: 0, tough: 1, noCounter: true, drain: 1, effects: [{ type: 'break', value: 0, turns: 1 }] });
    const again = buildFromDesign(designFromProfile(profile));
    assert.deepEqual([again.errors, again.profile.unitTypes], [[], profile.unitTypes]);
    raw.unitTypes[0].vs[0].effects[0].type = 'heal';
    assert.match(buildFromDesign(raw).errors.join(), /不是减益类/);
});

test('技能兵种：没有指定时不留字段；辅助友方的技能不保留；AI 会选克制的技能', () => {
    assert.equal('typeId' in E.normalizeSkill(makeSkill()), false);
    assert.equal('typeId' in E.normalizeSkill(makeSkill({ typeId: 'cav', kind: 'support', target: 'ally' })), false);
    assert.equal(E.normalizeSkill(makeSkill({ typeId: 'cav', kind: 'support', target: 'enemy' })).typeId, 'cav');
    const over = { kind: 'physical', power: 110, rangeMin: 1, rangeMax: 1 };
    const foe = archer({ id: 'foe', side: 'enemy', ai: 'aggressive', skills: [makeSkill({ id: 'own', name: '射击', ...over }), makeSkill({ id: 'as', name: '冲锋', typeId: 'cav', ...over })] });
    const b = battle([archer({ id: 'me', side: 'player', hp: 80 }), foe], [[1, 1], [2, 1]]);
    const evs = E.endPlayerPhase(b, rules, fixed);
    assert.equal(evs.find(e => e.type === 'skill')?.skill.name, '冲锋');
});

test('技能兵种：写卡格式往返与报错；剧情成长能用新兵种', () => {
    const raw = { format: DESIGN_FORMAT, name: 'x', unitTypes: [{ name: '弓兵' }, { name: '刺客', vs: [{ target: '弓兵', dmg: 130 }] }],
        units: [{ name: '游侠', side: 'player', squad: true, type: '弓兵', skills: [{ name: '匕首', type: '刺客', kind: 'physical', power: 120 }] }],
        gauges: [{ name: '怒气', units: ['游侠'], specials: [{ who: 'self', at: 'full', skill: { name: '绝杀', type: '刺客', kind: 'physical', power: 300 } }] }] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    const thief = profile.unitTypes[1].id;
    assert.deepEqual([profile.units[0].skills[0].typeId, profile.gauges[0].specials[0].skill.typeId], [thief, thief]);
    const out = designFromProfile(profile);
    assert.deepEqual([out.units[0].skills[0].type, out.gauges[0].specials[0].skill.type], ['刺客', '刺客']);
    assert.deepEqual(buildFromDesign(out).errors, []);
    raw.units[0].skills[0].type = '龙骑';
    assert.match(buildFromDesign(raw).errors.join(), /兵种「龙骑」不存在/);

    const p = makeProfile({ unitTypes: [makeUnitType({ id: 'arc', name: '弓兵' })], units: [makeUnit({ id: 'u', name: '游侠', typeId: 'arc', skills: [makeSkill({ id: 'k', name: '射击', typeId: 'arc' })] })] });
    const g = normalizeGrowth({ updates: [{ unit: '游侠', editSkills: [{ name: '射击', power: 180 }], addSkills: [{ name: '匕首', kind: 'physical', type: '刺客' }] }], unitTypes: [{ name: '刺客' }] }, p);
    assert.deepEqual(g.warnings, []);
    applyGrowth(p, g, new Set(g.updates.map(x => x.id)));
    assert.equal(p.units[0].skills[0].typeId, 'arc', '修改技能时保留兵种');
    assert.equal(p.unitTypes.find(t => t.id === p.units[0].skills[1].typeId)?.name, '刺客');
});

test('战场信息列出兵种说明和克制关系', () => {
    const b = battle([rider(), archer()], [[1, 1], [2, 1]]);
    const text = buildBattleContext(b);
    assert.match(text, /兵种：骑兵/);
    assert.match(text, /骑兵：冲锋陷阵/);
    assert.match(text, /骑兵 攻击 弓兵：伤害150%、命中\+10%、韧性消耗×2/);
    assert.match(text, /弓兵 攻击 骑兵：伤害50%/);
});

test('旧资料卡升级：补上兵种列表、单位视野、地图迷雾设置和内置地形的视野字段', async () => {
    const { normalizeProfile } = await import('../src/st.js');
    const old = { name: '旧卡', units: [{ id: 'u', name: '兵', skills: [] }, { id: 'g', name: '门', kind: 'object', skills: [] }],
        terrains: [{ id: 'forest', name: '森林' }, { id: 'mountain', name: '山地', visionBonus: 0 }, { id: 'custom', name: '自定义' }], maps: [{ id: 'm', name: '图' }] };
    const p = normalizeProfile(old);
    assert.deepEqual(p.unitTypes, []);
    assert.equal(p.units[0].vision, 4);
    assert.equal(p.units[1].vision, 0);
    assert.equal(p.units[0].typeId, '');
    assert.deepEqual(p.maps[0].fog, { enabled: false, ai: true });
    assert.equal(p.terrains[0].conceal, 1);
    assert.equal(p.terrains[1].visionBonus, 0, '用户改过的值保留');
    assert.equal(p.terrains[2].conceal, undefined);
});
