import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeSkill, makeMap, makeProfile, defaultRules } from '../src/defaults.js';
import * as E from '../src/engine.js';
import { makeGauge, syncGauges, applyGauges, removeGauge, GAUGE_PRESETS } from '../src/gauges.js';
import { applyManualChange } from '../src/manual.js';
import { formatEvent } from '../src/narrator.js';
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
        gauges: [{ name: '奥义条', max: 100, start: 'zero', gains: { attack: 20, turn: -5 }, units: ['艾琳'] }] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    assert.deepEqual(profile.units[0].skills[0].cost, { gauge: profile.gauges[0].id, amount: 80 });
    const again = buildFromDesign(designFromProfile(profile));
    assert.deepEqual(again.errors, []);
    assert.deepEqual([again.profile.gauges, again.profile.units[0].skills[0].cost], [profile.gauges, profile.units[0].skills[0].cost]);
    raw.gauges[0].units = ['狼', '谁'];
    assert.match(buildFromDesign(raw).errors.join(), /「狼」不是小队.*「谁」不存在|没有启用/);
});
