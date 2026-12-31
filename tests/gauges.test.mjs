import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeSkill, makeMap, makeProfile, makeItem, defaultRules, defaultSettings } from '../src/defaults.js';
import * as E from '../src/engine.js';
import { makeGauge, syncGauges, applyGauges, removeGauge, gaugeWord, GAUGE_PRESETS } from '../src/gauges.js';
import { applyManualChange } from '../src/manual.js';
import { normalizeItem, itemTiles, itemSummary, useItem } from '../src/items.js';
import { formatEvent, composeMessage } from '../src/narrator.js';
import { sceneText } from '../src/scene.js';
import { playOnce } from '../src/playtest.js';
import { normalizeProfile } from '../src/st.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';

const rules = { ...defaultRules(), hitEnabled: false, variance: 0 };

function setup(gauge = {}) {
    const burst = makeGauge({ ...GAUGE_PRESETS.burst, units: ['h', 'x', 'a', 'f'], ...gauge });
    const ult = makeSkill({ id: 'ult', name: '奥义', kind: 'physical', power: 300, rangeMin: 1, rangeMax: 3, cost: { gauge: burst.id, amount: 100 } });
    const p = makeProfile({
        gauges: [burst],
        units: [
            makeUnit({ id: 'h', name: '主角', side: 'player', squad: true, hp: 60, atk: 12, skills: [ult] }),
            makeUnit({ id: 'x', name: '路人', side: 'player', squad: false, skills: [structuredClone(ult)] }),
            makeUnit({ id: 'a', name: '友军', side: 'ally', squad: true }),
            makeUnit({ id: 'f', name: '敌兵', side: 'enemy', hp: 60, atk: 9, skills: [structuredClone(ult)] }),
        ],
    });
    const map = makeMap({ w: 8, h: 4, placements: [['h', 1, 1], ['x', 0, 3], ['a', 0, 0], ['f', 2, 1]].map(([unitId, x, y]) => ({ unitId, x, y })) });
    map.tiles = Array(32).fill('plain');
    p.maps = [map];
    const b = E.createBattle(map, p.units, p.terrains);
    syncGauges(b, p);
    return { p, b, burst, map };
}

test('only chosen squad members controlled by the player get the gauge', () => {
    const { b, p, burst } = setup();
    assert.deepEqual(b.units.map(u => u.gauges?.length || 0), [1, 0, 0, 0]);
    assert.equal(b.units[0].gauges[0].value, 0);
    assert.equal(setup({ start: 'full' }).b.units[0].gauges[0].value, 100);
    b.units[0].gauges[0].value = 70;
    burst.max = 50;
    assert.equal(syncGauges(b, p), true);
    assert.equal(b.units[0].gauges[0].value, 50);
    assert.equal(syncGauges(b, p), false);
    p.units[0].squad = false; syncGauges(b, p);
    assert.equal(b.units[0].gauges, undefined);
});

test('attack, attacked, kill and turn change the value within bounds', () => {
    const { b, p } = setup({ gains: { attack: 20, attacked: 10, kill: 30, turn: -5 } });
    const [hero, , , foe] = b.units, g = () => hero.gauges[0].value;
    const run = ev => applyGauges(b, [ev], p);
    run(E.doAttack(b, hero, foe, rules, () => 0.5, 'counter'));
    assert.equal(g(), 30, '攻击 20 + 被反击 10');
    run({ type: 'phase', phase: 'player', turn: 2 });
    assert.equal(g(), 25);
    foe.hp = 1; hero.acted = false;
    const full = (hero.gauges[0].value = 60, run(E.doAttack(b, hero, foe, rules, () => 0.5, 'none')));
    assert.equal(g(), 100, '攻击 20 + 消灭 30，不超过上限');
    assert.equal(full[0].unit, hero);
});

test('gains can require a hit, real HP loss, or scale with the damage', () => {
    const { b, p } = setup({ gains: { hit: 1, hurt: 20 } });
    const [hero, , , foe] = b.units;
    const base = E.doAttack(b, foe, hero, rules, () => 0.5, 'none');
    const after = (over, gains) => {
        hero.gauges[0].value = 0; hero.hp = 60; Object.assign(p.gauges[0], { gains });
        applyGauges(b, [{ ...base, hit: true, hpBefore: 60, ...over }], p);
        return hero.gauges[0].value;
    };
    const miss = { hit: false, damage: 0 }, shield = { damage: 15, absorbed: 15 }, wound = { damage: 15 };
    assert.deepEqual([miss, shield, wound].map(x => after(x, { attacked: 10 })), [10, 10, 10]);
    assert.deepEqual([miss, shield, wound].map(x => after(x, { hurt: 20 })), [0, 0, 20]);
    assert.deepEqual([miss, shield, wound, { damage: 21, absorbed: 15 }].map(x => after(x, { hurtPct: 10 })), [0, 0, 25, 10]);
    assert.deepEqual([miss, shield, wound].map(x => after(x, { dodge: 5 })), [5, 0, 0]);
    // 技能：命中只算一次；没打中不算命中
    const skill = results => ({ type: 'skill', actor: E.ref(hero), skill: { kind: 'physical' }, results: results.map(r => ({ target: E.ref(foe), hpBefore: 60, damage: 0, ...r })) });
    const cast = results => { hero.gauges[0].value = 0; p.gauges[0].gains = { hit: 7 }; applyGauges(b, [skill(results)], p); return hero.gauges[0].value; };
    assert.deepEqual([cast([{ missed: true }]), cast([{ damage: 5 }, { damage: 5 }, { missed: true }])], [0, 7]);
    // 没有填写的新判定不留字段
    assert.deepEqual(Object.keys(makeGauge().gains), ['attack', 'attacked', 'kill', 'support', 'turn']);
    assert.equal(makeGauge({ gains: { hurt: 20 } }).gains.hurt, 20);
});

test('skills spend the gauge; units without it are not limited', () => {
    const { b } = setup();
    const [hero, extra, , foe] = b.units, ult = hero.skills[0];
    assert.equal(E.skillUsable(ult, hero), false);
    assert.throws(() => E.doSkill(b, hero, ult, 2, 1, rules), /奥义条不足/);
    assert.equal(E.skillUsable(extra.skills[0], extra), true);
    assert.equal(E.skillUsable(foe.skills[0], foe), true);
    applyManualChange(b, { type: 'gauge', uid: hero.uid, id: hero.gauges[0].id, value: 100 }, {});
    const ev = E.doSkill(b, hero, ult, 2, 1, rules, () => 0.5);
    assert.equal(hero.gauges[0].value, 0);
    assert.match(formatEvent(ev), /消耗奥义条 100，剩 0\/100/);
    assert.match(sceneText(b, ev), /主角耗费奥义条，施展【奥义】/);
    assert.throws(() => applyManualChange(b, { type: 'gauge', uid: hero.uid, id: hero.gauges[0].id, value: 101 }, {}), /0–100/);
});

test('cost above the maximum still works, playtest runs, removal clears costs', () => {
    const { b, p, burst, map } = setup();
    const hero = b.units[0];
    hero.skills[0].cost.amount = 500; hero.gauges[0].value = 100;
    assert.equal(E.skillUsable(hero.skills[0], hero), true);
    assert.ok(playOnce(p, map).result);
    removeGauge(p, burst);
    assert.ok(p.units.every(u => u.skills.every(s => !s.cost)) && !p.gauges.length);
    const old = makeProfile(); delete old.gauges;
    assert.deepEqual(normalizeProfile(old).gauges, []);
});

test('creator design supports gauges and costs with round trip and errors', () => {
    const raw = { format: DESIGN_FORMAT, name: 'x',
        units: [{ name: '艾琳', side: 'player', squad: true, skills: [{ name: '奥义', kind: 'physical', power: 300, cost: { gauge: '奥义条', amount: 80 } }] }, { name: '狼', side: 'enemy' }],
        gauges: [{ name: '奥义条', max: 100, start: 'zero', gains: { attack: 20, hurt: 15, hurtPct: 0, turn: -5 }, units: ['艾琳'] }] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    assert.deepEqual(profile.units[0].skills[0].cost, { gauge: profile.gauges[0].id, amount: 80 });
    const again = buildFromDesign(designFromProfile(profile));
    assert.deepEqual(again.errors, []);
    assert.deepEqual([again.profile.gauges, again.profile.units[0].skills[0].cost], [profile.gauges, profile.units[0].skills[0].cost]);
    raw.gauges[0].units = ['狼', '谁'];
    assert.match(buildFromDesign(raw).errors.join(), /「狼」不是小队.*「谁」不存在|没有启用/);
});

test('items change gauges, only for units that have them', () => {
    const { b, p, burst } = setup({ start: 'full' });
    const potion = normalizeItem(makeItem({ id: 'mp', name: '药剂', uses: 3, left: 3, gauges: [{ gauge: burst.id, value: 50 }] }));
    const [hero, extra] = b.units;
    assert.deepEqual(itemTiles(b, potion), [], '已满或没有变量时不能使用');
    assert.throws(() => useItem(b, potion, extra.x, extra.y, rules));
    hero.gauges[0].value = 20;
    assert.deepEqual(itemTiles(b, potion), [[hero.x, hero.y]]);
    const ev = useItem(b, potion, hero.x, hero.y, rules);
    assert.equal(hero.gauges[0].value, 70);
    assert.match(formatEvent(ev), /奥义条 20→70\/100/);
    assert.match(sceneText(b, ev), /主角奥义条增加/);
    assert.match(itemSummary(potion, p.gauges), /奥义条 \+50/);
    p.items.push(potion); removeGauge(p, burst);
    assert.equal(potion.gauges, undefined);
    assert.equal('gauges' in normalizeItem(makeItem()), false, '没有影响变量时不留字段，指纹不变');
});

test('the narration message tells the AI the state without numbers', () => {
    const { b, p, burst } = setup({ hint: '写出气势', levels: { low: '气势微弱' } });
    const s = { narration: defaultSettings().narration }, hero = b.units[0];
    const ev = E.doAttack(b, hero, b.units[3], rules, () => 0.5, 'none');
    const msg = style => composeMessage(b, [ev], { ...defaultSettings(), narration: { ...s.narration, style } });
    hero.gauges[0].value = 20;
    for (const style of ['scene', 'detail']) assert.match(msg(style), /【角色状态[^】]*】\n· 主角的奥义条：气势微弱；目前不足以施展【奥义】\n· 奥义条的写法：写出气势/);
    hero.gauges[0].value = 100;
    assert.match(msg('scene'), /主角的奥义条：气势达到顶点|主角的奥义条：已满/);
    assert.doesNotMatch(msg('scene'), /不足以施展/);
    delete hero.gauges;
    assert.doesNotMatch(msg('scene'), /角色状态/);
    assert.equal(gaugeWord({ value: 0, max: 10, start: 'full' }), '空空如也');
    assert.equal(p.gauges[0], burst);
});

test('creator design round trips hint, levels and item gauges', () => {
    const raw = { format: DESIGN_FORMAT, name: 'x', units: [{ name: '艾琳', side: 'player', squad: true }],
        gauges: [{ name: 'MP', start: 'full', hint: '写出魔力', levels: { empty: '法力耗尽' }, units: ['艾琳'] }],
        items: [{ name: '魔力药水', target: 'ally', gauges: [{ gauge: 'MP', value: 50 }] }] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    assert.deepEqual(profile.items[0].gauges, [{ gauge: profile.gauges[0].id, value: 50 }]);
    const again = buildFromDesign(designFromProfile(profile));
    assert.deepEqual([again.errors, again.profile.gauges, again.profile.items], [[], profile.gauges, profile.items]);
    raw.items[0].gauges[0].gauge = '气';
    assert.match(buildFromDesign(raw).errors.join(), /变量「气」没有写在/);
});
