import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeMap, makeWave, defaultSettings, DEFAULT_TERRAINS } from '../src/defaults.js';
import * as E from '../src/engine.js';
import { battleDifficulty, cleanPct, difficultyText, fitDifficulty } from '../src/difficulty.js';
import { applyManualChange } from '../src/manual.js';
import { applyGrowth } from '../src/story.js';
import { applyCommand } from '../src/commands.js';

const custom = { level: 'custom', custom: { life: 200, attack: 150, defense: 50 } };
const stats = u => [u.hp, u.maxHp, u.atk, u.matk, u.def, u.mdef];
const base = { hp: 1000, atk: 400, matk: 200, def: 100, mdef: 60 };
const units = () => [
    makeUnit({ id: 'hero', name: '勇者', side: 'player', ...base }),
    makeUnit({ id: 'orc', name: '兽人', side: 'enemy', ...base }),
    makeUnit({ id: 'pal', name: '卫兵', side: 'ally', ...base }),
    makeUnit({ id: 'gate', name: '城门', side: 'enemy', kind: 'object', ...base }),
];
const PLAIN = [1000, 1000, 400, 200, 100, 60], HARD = [2000, 2000, 600, 300, 50, 30];
const map = over => makeMap({ w: 8, h: 4, placements: [['hero', 0, 0], ['orc', 5, 0], ['pal', 0, 1], ['gate', 7, 3]].map(([unitId, x, y]) => ({ unitId, x, y })), ...over });
const battle = (over, cfg = custom, defs = units()) => E.createBattle(map(over), defs, DEFAULT_TERRAINS, [], battleDifficulty(cfg));

test('难度只调整敌人；我方、友军、建筑和资料卡不变', () => {
    const defs = units(), before = structuredClone(defs), b = battle({}, custom, defs);
    assert.deepEqual(b.units.map(u => stats(u).slice(0, 2)), [[1000, 1000], [2000, 2000], [1000, 1000], [1000, 1000]]);
    assert.deepEqual(stats(b.units[1]), HARD);
    assert.deepEqual(defs, before);
    const easy = battle({}, { level: 'easy' }).units[1], hard = battle({}, { level: 'hard' }).units[1];
    assert.ok(easy.maxHp < 1000 && easy.atk < 400 && hard.maxHp > 1000 && hard.atk > 400);
});

test('普通难度与不传难度完全一样，不留字段；无效设置按普通处理', () => {
    assert.equal(battleDifficulty(defaultSettings().difficulty), null);
    for (const cfg of [undefined, {}, { level: 'toString' }, { level: 'custom' }]) assert.equal(battleDifficulty(cfg), null);
    const b = battle({}, { level: 'normal' });
    assert.deepEqual(stats(b.units[1]), PLAIN);
    assert.ok(!('difficulty' in b) && !('diff' in b.units[1]));
    assert.deepEqual([cleanPct(0), cleanPct(9999), cleanPct(''), cleanPct('x')], [10, 500, 100, 100]);
    assert.equal(difficultyText(battleDifficulty(custom)), '敌人 HP +100%、攻击 +50%、防御 −50%');
});

test('增援、手动放置和剧情指令加入的敌人同样套用；与关卡等级、临时强化叠加', () => {
    const defs = units(), b = battle({ reinforcements: [makeWave({ id: 'w', unitId: 'orc', x: 7, y: 0, startTurn: 1 })] }, custom, defs);
    E.processReinforcements(b);
    applyManualChange(b, { type: 'spawn', defId: 'orc', x: 3, y: 3 }, { units: defs });
    applyCommand(b, { cmd: 'spawn', args: ['兽人', '3', '3'] }, { unitDefs: defs });
    const orcs = b.units.filter(u => u.defId === 'orc');
    assert.equal(orcs.length, 4);
    for (const u of orcs) assert.deepEqual(stats(u), HARD);
    const plain = battle({ levels: { enemy: 5 } }, null).units[1], up = battle({ levels: { enemy: 5 } }).units[1];
    assert.equal(up.maxHp, plain.maxHp * 2);
    assert.equal(battle({ roles: { orc: { boost: { name: '狂怒', hp: 50, effects: [] } } } }).units[1].maxHp, 3000);
});

test('倒戈后还原，当前 HP 按比例保留；变成敌人时套用，重复调用不叠加', () => {
    const b = battle({ script: [
        { id: 'a', name: '倒戈', when: { type: 'start' }, do: [{ type: 'side', who: 'orc', side: 'ally' }, { type: 'side', who: 'pal', side: 'enemy' }] },
    ] });
    b.units[1].hp = 1000;
    const events = E.openBattle(b);
    assert.deepEqual(stats(b.units[1]), [500, ...PLAIN.slice(1)]);
    assert.ok(!('diff' in b.units[1]));
    assert.deepEqual(stats(b.units[2]), HARD);
    assert.deepEqual(events.find(e => e.cmd === 'side').life, { hp: 500, maxHp: 1000 });
    fitDifficulty(b, b.units[2]);
    assert.deepEqual(stats(b.units[2]), HARD);
    applyManualChange(b, { type: 'stat', uid: b.units[2].uid, key: 'side', value: 'ally' }, {});
    assert.deepEqual(stats(b.units[2]), PLAIN);
});

test('战斗中剧情同步修改敌人资料时保留难度，之后仍能正确还原', () => {
    const defs = units(), b = battle({}, custom, defs), u = b.units[1];
    const updates = [{ id: 'g', unitId: 'orc', patch: { hp: 1200, atk: 500 }, addSkills: [], editSkills: [], removeSkills: [], addTraits: [], removeTraits: [] }];
    applyGrowth({ units: defs, maps: [], unitTypes: [] }, { updates, design: { units: [], unitTypes: [] } }, new Set(['g']), b);
    assert.deepEqual([u.maxHp, u.atk, defs[1].hp, defs[1].atk], [2400, 750, 1200, 500]);
    u.side = 'ally';
    fitDifficulty(b, u);
    assert.deepEqual([u.maxHp, u.atk, u.def], [1200, 500, 100]);
});
