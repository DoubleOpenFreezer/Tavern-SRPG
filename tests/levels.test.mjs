import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeMap, makeWave, makeProfile, sampleProfile, DEFAULT_TERRAINS } from './helpers/small.mjs';
import * as E from '../src/engine.js';
import { growthConfig, levelBonus, levelOf, mapLevel, awardGrowth, syncGrowth } from '../src/growth.js';
import { applyManualChange } from '../src/manual.js';
import { upcomingWaves } from '../src/narrator.js';
import { normalizeTune, applyTune, revertTune, tuneIds } from '../src/tune.js';
import { applyGrowth } from '../src/story.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';

const units = () => [
    makeUnit({ id: 'hero', side: 'player', squad: true, hp: 30, growth: growthConfig({ enabled: true, level: 7 }) }),
    makeUnit({ id: 'orc', name: '兽人', side: 'enemy', hp: 20, atk: 8, matk: 0 }),
    makeUnit({ id: 'witch', name: '女巫', side: 'enemy', hp: 20, atkType: 'magical', matk: 8 }),
    makeUnit({ id: 'pal', name: '卫兵', side: 'ally', hp: 20 }),
    makeUnit({ id: 'gate', side: 'enemy', kind: 'object', hp: 40 }),
];
const map = over => makeMap({ w: 8, h: 4, placements: [['hero', 0, 0], ['orc', 5, 0], ['orc', 5, 1, 9], ['witch', 5, 2], ['pal', 0, 1], ['gate', 7, 3]].map(([unitId, x, y, level]) => ({ unitId, x, y, ...(level ? { level } : {}) })), ...over });

test('地图等级提高敌人与友军的属性；单独指定优先；小队、建筑与资料卡不变', () => {
    const defs = units(), before = structuredClone(defs);
    const b = E.createBattle(map({ levels: { enemy: 5, ally: 3 } }), defs, DEFAULT_TERRAINS);
    assert.deepEqual(b.units.map(u => u.level || 0), [0, 5, 9, 5, 3, 0]);
    assert.deepEqual(b.units.map(u => u.maxHp), [30, 340, 660, 212, 220, 40]);
    assert.ok(b.units[1].hp === 340 && b.units[1].atk === 120 && b.units[3].matk === 200, '敌人默认每级提高 80%，魔法单位偏魔力');
    syncGrowth(b, defs);
    assert.deepEqual([levelOf(b, b.units[0]), levelOf(b, b.units[1])], [7, 5]);
    assert.deepEqual(defs, before);
    const plain = E.createBattle(map({ placements: [{ unitId: 'orc', x: 1, y: 1 }] }), defs, DEFAULT_TERRAINS).units[0];
    assert.ok(!('level' in plain) && plain.maxHp === 20);
});

test('资料卡等级是起点，倍率与侧重点可以设置；更低的等级不会削弱', () => {
    const orc = makeUnit({ side: 'enemy', hp: 20, growth: growthConfig({ level: 4, focus: 'guard', rate: 200 }) });
    assert.equal(levelBonus(orc, mapLevel({ enemy: 6 }, orc)).hp, 640);
    assert.equal(mapLevel({ enemy: 2 }, orc), 4);
    assert.equal(levelBonus(orc, 4).hp, 0);
    assert.equal(mapLevel({ enemy: 'x' }, orc), 0);
});

test('增援、手动加入的单位使用地图等级，波次可以单独指定；敌人不获得经验', () => {
    const defs = units();
    const m = map({ levels: { enemy: 5 }, reinforcements: [makeWave({ id: 'a', unitId: 'orc', x: 7, y: 0, startTurn: 1 }), makeWave({ id: 'b', unitId: 'orc', x: 7, y: 1, startTurn: 1, level: 11 })] });
    const b = E.createBattle(m, defs, DEFAULT_TERRAINS);
    assert.match(upcomingWaves(b), /兽人 Lv\.5×1.*兽人 Lv\.11×1/);
    E.processReinforcements(b);
    assert.deepEqual(b.units.slice(-2).map(u => [u.level, u.maxHp]), [[5, 340], [11, 820]]);
    applyManualChange(b, { type: 'spawn', defId: 'orc', x: 3, y: 3 }, { units: defs });
    assert.equal(b.units.at(-1).level, 5);
    const again = structuredClone(b);
    awardGrowth(b, [{ type: 'phase', phase: 'player' }], defs);
    assert.deepEqual(b.units.slice(1), again.units.slice(1));
});

test('战斗中更新资料卡属性时保留等级带来的提高', () => {
    const p = makeProfile({ units: units(), terrains: DEFAULT_TERRAINS });
    const b = E.createBattle(map({ levels: { ally: 3 } }), p.units, DEFAULT_TERRAINS);
    applyGrowth(p, { updates: [{ id: 'g', unitId: 'pal', patch: { hp: 25 }, addSkills: [], editSkills: [], removeSkills: [], addTraits: [], removeTraits: [] }], design: { units: [] } }, new Set(['g']), b);
    assert.equal(p.units[3].hp, 25);
    assert.equal(b.units.find(u => u.defId === 'pal').maxHp, 225);
});

test('AI 调整可以修改地图等级并撤销', () => {
    const p = sampleProfile(), t = normalizeTune({ maps: [{ map: p.maps[0].name, levels: { enemy: 6 } }] }, p);
    assert.match(t.maps[0].lines.join(), /敌人等级：资料卡数值 → Lv\.6/);
    const { undo } = applyTune(p, t, new Set(tuneIds(t)));
    assert.deepEqual(p.maps[0].levels, { enemy: 6 });
    revertTune(p, undo);
    assert.equal('levels' in p.maps[0], false);
});

test('创作者工具：等级写入并还原，超出范围报错', () => {
    const raw = { format: DESIGN_FORMAT, name: 'x', units: [{ name: '甲', side: 'player', squad: true }, { name: '兽人', side: 'enemy', growth: { level: 2, focus: 'power', rate: 150 } }],
        maps: [{ name: '后期', legend: { '.': '平原' }, rows: ['......', '......', '......'], levels: { enemy: 8 }, placements: [{ unit: '甲', x: 1, y: 1 }, { unit: '兽人', x: 5, y: 1 }, { unit: '兽人', x: 5, y: 2, level: 12 }],
            reinforcements: [{ unit: '兽人', x: 6, y: 3, level: 10 }] }] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    const m = profile.maps[0];
    assert.deepEqual([m.levels, m.placements.map(q => q.level), m.reinforcements[0].level], [{ enemy: 8 }, [undefined, undefined, 12], 10]);
    const again = buildFromDesign(designFromProfile(profile));
    assert.deepEqual([again.errors, again.profile.maps, again.profile.units], [[], profile.maps, profile.units]);
    raw.maps[0].levels.enemy = 5000;
    assert.match(buildFromDesign(raw).errors.join(), /levels\.enemy 的等级 5000/);
});
