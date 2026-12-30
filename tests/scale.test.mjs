import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeProfile, makeItem, sampleProfile, defaultRules } from '../src/defaults.js';
import * as small from './helpers/small.mjs';
import { STAT_SCALE, scaleStats, upgradeProfileStats, upgradeBattleStats } from '../src/scale.js';
import { normalizeProfile } from '../src/st.js';
import { profilesFromPayload, ALL_FORMAT } from '../src/profiles.js';
import { buildFromDesign, DESIGN_FORMAT } from '../src/creator.js';
import { sameContent } from '../src/embed.js';
import * as E from '../src/engine.js';

/** v0.45 及更早的资料卡：小数值，没有 statScale */
const legacy = () => { const { statScale, ...p } = small.sampleProfile(); return p; };

test('默认数值：HP 与伤害是百、千量级，两三击倒下', () => {
    const p = sampleProfile(), b = E.createBattle(p.maps[0], p.units, p.terrains);
    const at = id => b.units.find(u => u.defId === id);
    const dmg = E.calcDamage(b, at('unit_sample_knight'), at('unit_sample_goblin'), 'physical', 100, { ...p.rules, variance: 0 });
    assert.equal(dmg, 480);
    assert.equal(at('unit_sample_goblin').maxHp, 900);
});

test('旧资料卡：放大一次，内容与新示例一致；再次载入不重复放大', () => {
    const p = normalizeProfile(legacy());
    assert.ok(sameContent(p, normalizeProfile(sampleProfile())));
    assert.deepEqual([p.rules.defenseScale, p.rules.minDamage, p.terrains.find(t => t.id === 'lava').enterDamage], [600, 50, 250]);
    assert.match(p.terrains.find(t => t.id === 'lava').desc, /受到250点伤害/);
    const once = structuredClone(p);
    assert.deepEqual(normalizeProfile(p), once);
});

test('放大范围：固定值特质、成长、道具；百分比、敏捷、移动、变量和经验不变', () => {
    const p = { units: [makeUnit({ hp: 20, atk: 8, agi: 7, mov: 5,
        traits: [{ id: 't', name: 'x', effects: [{ type: 'atk_up', value: 3, flat: true }, { type: 'atk_up', value: 10 }, { type: 'agi_up', value: 2, flat: true }, { type: 'regen_flat', value: 2 }, { type: 'regen', value: 5 }] }],
        skills: [{ name: 's', power: 150, cost: { gauge: 'mp', amount: 30 }, effects: [{ type: 'heal', value: 120 }] }],
        growth: { xp: 40, custom: { hp: 2, atk: 0.7, agi: 0.3 }, gained: { hp: 4, agi: 1 } } })],
    items: [makeItem({ damage: 6, damagePct: 30, xp: 50 })], gauges: [{ id: 'mp', name: 'MP', max: 100, gains: { attack: 5 }, units: [] }] };
    upgradeProfileStats(p);
    const u = p.units[0];
    assert.deepEqual([u.hp, u.atk, u.agi, u.mov], [1000, 400, 7, 5]);
    assert.deepEqual(u.traits[0].effects.map(e => e.value), [150, 10, 2, 100, 5]);
    assert.deepEqual([u.skills[0].power, u.skills[0].cost.amount, u.skills[0].effects[0].value], [150, 30, 120]);
    assert.deepEqual(u.growth, { xp: 40, custom: { hp: 100, atk: 35, agi: 0.3 }, gained: { hp: 200, agi: 1 } });
    assert.deepEqual([p.items[0].damage, p.items[0].damagePct, p.items[0].xp, p.gauges[0].max], [300, 30, 50, 100]);
});

test('本来就用大数值的资料卡不放大；更早的导出格式照常换算', () => {
    const big = { units: [makeUnit({ hp: 1200, atk: 300 })], maps: [], rules: { defenseScale: 200 } };
    normalizeProfile(big);
    assert.deepEqual([big.units[0].hp, big.rules.defenseScale], [1200, 200]);
    const [old] = profilesFromPayload({ format: ALL_FORMAT, units: [makeUnit({ hp: 20 })], maps: [] });
    assert.equal(normalizeProfile(old).units[0].hp, 1000);
    assert.equal(normalizeProfile(makeProfile({ units: [makeUnit({ hp: 90 })] })).units[0].hp, 90, '新资料卡里故意写小的数值保持原样');
});

test('进行中的旧战斗连同回溯存档一起放大，只做一次', () => {
    const p = legacy(), b = E.createBattle(p.maps[0], p.units, p.terrains);
    delete b.statScale;
    const u = b.units[0];
    u.hp = 10; E.grantTempHp(u, 6, 2, 'player', 30);
    b.pending.push({ type: 'attack', damage: 5, hpBefore: 15, hpAfter: 10 }, { type: 'llm', cmd: 'damage', amount: 4 });
    b.growth = { x: { xp: 30, levels: [{ hp: 2, atk: 1, agi: 1 }] } };
    b.history = [{ id: 'cp1', state: structuredClone({ ...b, history: undefined }) }];
    assert.equal(upgradeBattleStats(b), true);
    assert.equal(upgradeBattleStats(b), false);
    for (const x of [b, b.history[0].state]) {
        assert.deepEqual([x.units[0].hp, x.units[0].maxHp, E.tempHp(x.units[0]), x.units[0].agi], [500, 1600, 300, 4]);
        assert.deepEqual(x.pending, [{ type: 'attack', damage: 250, hpBefore: 750, hpAfter: 500 }, { type: 'llm', cmd: 'damage', amount: 200 }]);
        assert.deepEqual(x.growth.x, { xp: 30, levels: [{ hp: 100, atk: 50, agi: 1 }] });
        assert.equal(x.statScale, STAT_SCALE);
    }
});

test('旧的设计文件自动换算并提示', () => {
    const raw = { format: DESIGN_FORMAT, name: 'x', rules: { defenseScale: 10 }, units: [{ name: '甲', side: 'player', hp: 22, atk: 9 }, { name: '乙', side: 'enemy', hp: 16, atk: 8 }], maps: [] };
    const r = buildFromDesign(raw);
    assert.deepEqual(r.errors, []);
    assert.deepEqual([r.profile.units[0].hp, r.profile.units[0].atk, r.profile.rules.defenseScale], [1100, 450, 500]);
    assert.ok(r.hints.some(h => h.includes('50 倍')));
    assert.equal(raw.units[0].hp, 22, '不修改传入的对象');
    const again = buildFromDesign({ ...raw, rules: {}, units: [{ name: '甲', side: 'player', hp: 1100, atk: 450 }] });
    assert.equal(again.profile.units[0].hp, 1100);
});

test('量级不影响 AI：同一场战斗放大后，AI 的行动选择不变', () => {
    const run = p => p.maps.map(m => {
        const b = E.createBattle(m, p.units, p.terrains), rules = { ...p.rules, variance: 0 };
        return E.alive(b).filter(u => !u.object).map(u => E.aiOptions(b, u, rules, 6).map(o => [o.kind, o.x, o.y, o.target?.uid, o.skill?.id]));
    });
    assert.deepEqual(run(sampleProfile()), run(small.sampleProfile()));
    assert.deepEqual(scaleStats(small.defaultRules()), defaultRules());
});
