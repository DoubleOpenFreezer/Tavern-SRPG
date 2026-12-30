import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeSkill, makeMap, makeProfile, defaultRules } from '../src/defaults.js';
import * as E from '../src/engine.js';
import { makeGauge, syncGauges, gaugeNotes, buffSummary, GAUGE_PRESETS } from '../src/gauges.js';
import { exchangePreview } from '../src/exchange.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';

const rules = { ...defaultRules(), hitEnabled: false, variance: 0 };

function setup(gauge = {}, skill = {}) {
    const rage = makeGauge({ ...GAUGE_PRESETS.rage, units: ['h'], ...gauge });
    const ult = makeSkill({ id: 'ult', name: '杀招', kind: 'physical', power: 200, rangeMax: 1, cost: { gauge: rage.id, amount: 100 }, ...skill });
    const p = makeProfile({ gauges: [rage], units: [
        makeUnit({ id: 'h', name: '主角', side: 'player', squad: true, hp: 5000, atk: 500, def: 100, mov: 4, skills: [ult] }),
        makeUnit({ id: 'f', name: '敌兵', side: 'enemy', hp: 5000, atk: 400, def: 100, skills: [makeSkill({ id: 'calm', name: '安抚', kind: 'physical', power: 100, gauges: [{ gauge: rage.id, value: -100 }] })] })] });
    const map = makeMap({ w: 6, h: 3, placements: [{ unitId: 'h', x: 1, y: 1 }, { unitId: 'f', x: 2, y: 1 }] });
    map.tiles = Array(18).fill('plain');
    const b = E.createBattle(map, p.units, p.terrains);
    syncGauges(b, p);
    const [hero, foe] = b.units;
    return { p, b, hero, foe, g: hero.gauges[0], ult: hero.skills.find(s => s.id === 'ult') };
}
const at = (t, value, key = 'atk') => { t.g.value = value; return E.stat(t.hero, key); };

test('四种算法按当前数值给增益', () => {
    let t = setup();
    assert.deepEqual([0, 50, 100].map(v => at(t, v)), [500, 575, 650]);
    t = setup({ buffs: [{ type: 'mov_up', value: 1, mode: 'step', at: 40 }] });
    assert.deepEqual([39, 40, 80, 100].map(v => at(t, v, 'mov')), [4, 5, 6, 6]);
    t = setup({ buffs: [{ type: 'mov_up', value: 2, mode: 'scale' }] });
    assert.deepEqual([49, 50, 99, 100].map(v => at(t, v, 'mov')), [4, 5, 5, 6]);
    t = setup({ buffs: [{ type: 'atk_up', value: 80, mode: 'gte', at: 50, flat: true }, { type: 'def_down', value: 50, mode: 'lte', at: 10 }] });
    assert.deepEqual([[49, 'atk'], [50, 'atk'], [10, 'def'], [11, 'def']].map(([v, k]) => at(t, v, k)), [500, 580, 50, 100]);
    assert.match(buffSummary(t.p.gauges[0]), /不低于 50 时 ATK\+80点、不高于 10 时 DEF-50%/);
});

test('杀招按消耗前的增益计算，用完才减弱', () => {
    const t = setup();
    t.g.value = 100;
    assert.deepEqual(E.gaugeBuffShift(t.hero, t.ult), { before: 'ATK+30%', after: '' });
    const want = exchangePreview(t.b, t.hero, t.foe, rules, t.ult, 'none').damage;
    const ev = E.doSkill(t.b, t.hero, t.ult, 2, 1, rules, () => 0.5);
    assert.equal(ev.results[0].damage, want);
    assert.equal(want, E.calcDamage(t.b, { ...t.hero, gauges: [], atk: 650 }, t.foe, 'physical', 200, rules, () => 0.5));
    assert.equal(t.g.value, 0);
    assert.equal(E.stat(t.hero, 'atk'), 500);
    assert.equal(E.gaugeBuffShift(t.hero, t.foe.skills[0]), null);
});

test('先被削减变量再反击时，预测与结算一致', () => {
    const t = setup();
    t.g.value = 100;
    const calm = t.foe.skills[0], p = exchangePreview(t.b, t.foe, t.hero, rules, calm, 'counter');
    const ev = E.doSkill(t.b, t.foe, calm, 1, 1, rules, () => 0.5, { [t.hero.uid]: 'counter' });
    assert.equal(ev.results[0].counter.damage, p.counter);
    assert.equal(p.counter, E.calcDamage(t.b, { ...t.hero, gauges: [] }, t.foe, 'physical', 100, rules, () => 0.5));
});

test('每回合恢复与描写提示', () => {
    const t = setup({ buffs: [{ type: 'regen_flat', value: 200, mode: 'scale' }, { type: 'atk_up', value: 30, mode: 'scale' }] });
    t.g.value = 50; t.hero.hp = 1000;
    assert.match(gaugeNotes(t.b)[0], /因此生命逐渐恢复、攻击力上升/);
    t.foe.hp = 5000; t.b.units.splice(1, 1, { ...t.foe, x: 5, y: 0, ai: 'stationary' });
    const evs = E.endPlayerPhase(t.b, rules, () => 0.5);
    assert.ok(evs.some(e => e.type === 'dot' && e.label === '怒气' && e.hpAfter - e.hpBefore === 100));
});

test('没有增益时不留字段；无效的去掉；写卡格式可以往返', () => {
    assert.equal('buffs' in makeGauge({}), false);
    assert.equal(makeGauge({ buffs: [{ type: 'nope' }, null, { type: 'atk_up' }] }).buffs.length, 1);
    const raw = buffs => ({ ...designFromProfile(setup().p), format: DESIGN_FORMAT, gauges: [{ name: '怒气', units: ['主角'], buffs }] });
    const ok = buildFromDesign(raw([{ type: 'atk_up', value: 20, mode: 'gte', at: 60 }]));
    assert.deepEqual(ok.errors.filter(e => e.includes('gauges')), []);
    assert.deepEqual(designFromProfile(ok.profile).gauges[0].buffs, [{ type: 'atk_up', value: 20, mode: 'gte', at: 60 }]);
    assert.ok(buildFromDesign(raw([{ type: 'attract', value: 3 }])).errors.some(e => e.includes('buffs[0].type')));
    assert.ok(buildFromDesign(raw([{ type: 'atk_up', value: 3, mode: 'gte', at: 300 }])).errors.some(e => e.includes('buffs[0].at')));
});
