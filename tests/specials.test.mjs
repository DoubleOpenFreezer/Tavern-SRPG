import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeSkill, makeMap, makeProfile, defaultRules } from '../src/defaults.js';
import * as E from '../src/engine.js';
import { makeGauge, normalizeGauge, syncGauges, applyGauges, gaugeNotice, gaugeNotes, shownSkills, makeSpecial, removeGauge } from '../src/gauges.js';
import { formatEvent } from '../src/narrator.js';
import { sceneText } from '../src/scene.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';
import { playOnce } from '../src/playtest.js';

const rules = { ...defaultRules(), hitEnabled: false, variance: 0 };
const breaker = { id: 'sp1', who: 'enemy', at: 'empty', skill: { name: '破魔重击', kind: 'physical', power: 300, cooldown: 2, desc: '趁屏障消失全力劈下' } };

/** 魔剑士（MP）、同伴、友军、两名敌兵；at 为站位 */
function setup(specials, { gauge = {}, at = [[1, 1], [0, 3], [0, 0], [3, 1], [7, 3]], ai = 'aggressive' } = {}) {
    const mp = makeGauge({ id: 'mp', name: 'MP', max: 100, start: 'full', gains: { attacked: -60 }, units: ['h'], specials, ...gauge });
    const p = makeProfile({ gauges: [mp], units: [
        makeUnit({ id: 'h', name: '魔剑士', side: 'player', squad: true, hp: 5000 }),
        makeUnit({ id: 'x', name: '同伴', side: 'player', hp: 5000 }),
        makeUnit({ id: 'a', name: '友军', side: 'ally', hp: 5000 }),
        makeUnit({ id: 'f', name: '敌兵', side: 'enemy', hp: 5000, ai }),
        makeUnit({ id: 'g', name: '敌将', side: 'enemy', hp: 5000, ai }),
    ] });
    const map = makeMap({ w: 8, h: 4, placements: ['h', 'x', 'a', 'f', 'g'].map((unitId, i) => ({ unitId, x: at[i][0], y: at[i][1] })) });
    p.maps = [map];
    const b = E.createBattle(map, p.units, p.terrains);
    syncGauges(b, p);
    const [hero, mate, ally, foe, boss] = b.units;
    return { p, b, mp, hero, mate, ally, foe, boss, g: hero.gauges[0] };
}
const special = u => u.skills.find(s => s.special);

test('MP 归零时敌人才能用特殊攻击，且只能打 MP 归零的角色', () => {
    const { b, hero, mate, foe, g } = setup([breaker], { at: [[1, 1], [2, 2], [0, 0], [2, 1], [7, 3]] });
    const sk = special(foe);
    assert.ok(sk && !special(hero) && !special(mate));
    assert.deepEqual(E.skillTargetTiles(b, foe, sk), []);
    assert.throws(() => E.doSkill(b, foe, sk, 1, 1, rules), /还不能使用/);
    assert.deepEqual(shownSkills(b, foe), []);
    g.value = 0;
    assert.deepEqual(E.skillTargetTiles(b, foe, sk), [[1, 1]], '旁边的同伴不是目标');
    assert.equal(shownSkills(b, foe).length, 1);
    const ev = E.doSkill(b, foe, sk, 1, 1, rules);
    assert.equal(ev.results[0].damage, 900);
    assert.match(formatEvent(ev), /特殊行动：魔剑士的MP归零/);
    assert.match(sceneText(b, ev), /趁魔剑士MP归零，施展【破魔重击】/);
    assert.equal(sk.cdLeft, 2);
});

test('敌人优先使用特殊攻击：越过更近的目标；同一回合前面的敌人打空 MP 后，后面的立刻能用', () => {
    const near = setup([breaker], { at: [[1, 1], [4, 1], [0, 0], [5, 1], [7, 3]] });
    near.g.value = 0;
    const evs = E.aiAct(near.b, near.foe, rules, () => 0.5), hit = evs.find(e => e.type === 'skill');
    assert.equal(hit?.skill.name, '破魔重击');
    assert.equal(hit.results[0].target.uid, near.hero.uid);

    const { p, b, g } = setup([breaker], { at: [[1, 1], [7, 0], [7, 1], [2, 1], [3, 1]] });
    g.value = 60;
    const all = E.endPlayerPhase(b, rules, () => 0.5, e => applyGauges(b, e, p));
    const acts = all.filter(e => e.actor?.side === 'enemy' && ['attack', 'skill'].includes(e.type));
    assert.deepEqual(acts.map(e => e.type), ['attack', 'skill']);
    const value = g.value;
    applyGauges(b, all.filter(e => e.type !== 'phase'), p);
    assert.equal(g.value, value, '同一批事件不重复计算');
});

test('怒气满了自己能用杀招，使用后清空；数值条件与提示', () => {
    const { p, b, hero, foe, g } = setup([{ who: 'self', at: 'full', after: -100, skill: { name: '杀招', kind: 'physical', power: 300 } }],
        { at: [[1, 1], [0, 3], [0, 0], [2, 1], [7, 3]], gauge: { name: '怒气', start: 'zero', gains: { attack: 100 } } });
    const sk = special(hero);
    assert.equal(hero.skills[0], sk);
    assert.ok(!special(foe));
    assert.equal(E.skillUsable(sk, hero), false);
    const notices = applyGauges(b, [E.doAttack(b, hero, foe, rules, () => 0.5, 'none')], p);
    assert.equal(g.value, 100);
    assert.equal(gaugeNotice(notices[0]), '魔剑士的怒气满了：自己可以使用【杀招】');
    assert.match(gaugeNotes(b).join('\n'), /随时能施展【杀招】/);
    const ev = E.doSkill(b, hero, sk, 2, 1, rules);
    assert.equal(g.value, 0);
    assert.match(sceneText(b, ev), /怒气已满，施展【杀招】/);
    const mid = setup([{ who: 'self', at: 'gte', value: 50, skill: { name: '连斩' } }]);
    mid.g.value = 49; assert.equal(E.skillUsable(special(mid.hero), mid.hero), false);
    mid.g.value = 50; assert.equal(E.skillUsable(special(mid.hero), mid.hero), true);
});

test('友军的支援：只让变量恢复也可以；可以限定单位', () => {
    const { b, hero, mate, ally, foe, g } = setup([{ who: 'ally', at: 'lte', value: 20, after: 50, units: ['a'], skill: { name: '渡魔', kind: 'support', target: 'ally', rangeMin: 1, rangeMax: 2 } }]);
    assert.ok(special(ally) && !special(mate) && !special(foe) && !special(hero));
    g.value = 10;
    const ev = E.aiAct(b, ally, rules, () => 0.5).find(e => e.type === 'skill');
    assert.equal(ev?.skill.name, '渡魔');
    assert.equal(g.value, 60);
});

test('冷却在同步后保留；去掉特殊行动、换角色或没有配置时恢复原样', () => {
    const { p, b, mp, foe } = setup([breaker]);
    special(foe).cdLeft = 2;
    assert.equal(syncGauges(b, p), false);
    assert.equal(special(foe).cdLeft, 2);
    mp.specials[0].skill.power = 400; syncGauges(b, p);
    assert.deepEqual([special(foe).power, special(foe).cdLeft], [400, 2]);
    mp.specials = []; normalizeGauge(mp);
    assert.ok(!('specials' in mp), '没有时不保留字段');
    syncGauges(b, p);
    assert.equal(special(foe), undefined);
    for (const k of ['self', 'enemy', 'ally']) assert.equal(makeSpecial(mp, k).who, k);
});

test('试玩评估会用到特殊行动', () => {
    const { p } = setup([{ ...breaker, skill: { ...breaker.skill, power: 1000 } }], { gauge: { start: 'zero' } });
    assert.ok(['victory', 'defeat', 'timeout'].includes(playOnce(p, p.maps[0], 3).result));
});

test('写卡工具：特殊行动写入、还原与检查', () => {
    const raw = { format: DESIGN_FORMAT, name: '魔剑士', units: [{ name: '魔剑士', side: 'player', squad: true, hp: 1200 }, { name: '敌兵', side: 'enemy', hp: 800 }, { name: '修女', side: 'ally', hp: 800 }],
        gauges: [{ name: 'MP', max: 100, start: 'full', gains: { attacked: -30 }, units: ['魔剑士'], specials: [
            { who: 'enemy', at: 'empty', units: ['敌兵'], skill: { name: '破魔重击', kind: 'physical', power: 250, cooldown: 2, noCounter: true, gauges: [{ gauge: 'MP', value: 30 }] } },
            { who: 'ally', at: 'lte', value: 20, skill: { name: '渡魔', kind: 'support', target: 'ally', rangeMax: 2, gauges: [{ gauge: 'MP', value: 40 }] } }] }] };
    const r = buildFromDesign(raw);
    assert.deepEqual(r.errors, []);
    const [a, c] = r.profile.gauges[0].specials;
    assert.deepEqual([a.units, a.skill.power, a.skill.noCounter, a.skill.gauges[0].value, c.skill.gauges[0].value, c.skill.effects], [[r.profile.units[1].id], 250, true, 30, 40, []]);
    const out = designFromProfile(r.profile), again = buildFromDesign(out);
    assert.deepEqual(again.errors, []);
    assert.deepEqual(again.profile.gauges, r.profile.gauges);
    const bad = structuredClone(raw);
    bad.gauges[0].specials = [{ who: 'boss', at: 'empty', skill: { name: 'x', cost: { gauge: 'MP' } } }, { who: 'ally', at: 'gte', value: 500, skill: { name: 'y', kind: 'support' } }];
    const errors = buildFromDesign(bad).errors.join('\n');
    assert.match(errors, /boss/); assert.match(errors, /cost/); assert.match(errors, /没有任何效果/);
});

test('破魔重击：无法被反击，命中后给目标恢复 MP，且不会被「受到攻击」的变化抵消', () => {
    const { p, b, hero, foe, boss, g } = setup([{ ...breaker, skill: { ...breaker.skill, noCounter: true, gauges: [{ gauge: 'mp', value: 30 }] } }], { at: [[1, 1], [7, 0], [7, 1], [2, 1], [1, 2]] });
    g.value = 0;
    const sk = special(foe);
    assert.equal(E.canRespond(b, foe, hero, rules, sk), false);
    assert.equal(E.canRespond(b, foe, hero, rules), true);
    const ev = E.doSkill(b, foe, sk, 1, 1, rules, () => 0.5, { [hero.uid]: 'counter' });
    assert.ok(!ev.results[0].counter);
    assert.match(formatEvent(ev), /无法被反击/); assert.match(formatEvent(ev), /MP 0→30\/100/);
    assert.match(sceneText(b, ev), /MP增加/);
    applyGauges(b, [ev], p);
    assert.equal(g.value, 30, '不再扣除「受到攻击 -60」');
    assert.deepEqual(E.skillTargetTiles(b, boss, special(boss)), [], '后面的敌人不能接着用');
});

test('未命中不改变变量；普通技能也能影响变量；删除变量会一并清理', () => {
    const { p, b, hero, foe, mp, g } = setup([breaker], { at: [[1, 1], [7, 0], [7, 1], [2, 1], [7, 3]] });
    const drain = E.normalizeSkill(makeSkill({ id: 'd', name: '吸魔', gauges: [{ gauge: 'mp', value: -40 }] }));
    foe.skills.push(structuredClone(drain));
    const miss = E.doSkill(b, foe, foe.skills.at(-1), 1, 1, { ...rules, hitEnabled: true, minHit: 0, baseHit: 0 }, () => 0.9999);
    if (miss.results[0].missed) assert.equal(g.value, 100);
    foe.acted = false;
    const ev = E.doSkill(b, foe, foe.skills.at(-1), 1, 1, rules);
    assert.deepEqual([ev.results[0].gauges[0].to, hero.gauges[0].value], [60, 60]);
    p.units[3].skills = [drain]; mp.specials[0].skill.gauges = [{ gauge: 'mp', value: 5 }];
    removeGauge(p, mp);
    assert.ok(!('gauges' in drain));
    assert.ok(!('noCounter' in E.normalizeSkill(makeSkill({ noCounter: false }))), '默认值不写进资料卡');
});
