import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleProfile, defaultRules } from './helpers/small.mjs';
import { buildDesignPrompt, normalizeDesign } from '../src/designer.js';
import { experienceLines, EXPERIENCE } from '../src/experience.js';
import { RULE_FIELDS, buildTunePrompt, normalizeTune, applyTune, revertTune, tuneIds, ruleLines } from '../src/tune.js';
import { playtest, playOnce, summarize, difficultyAdvice, LEVELS } from '../src/playtest.js';
import { growthLines } from '../src/story.js';
import { validateMission } from '../src/engine.js';

const unit = (p, id) => p.units.find(u => u.id === id);
const quick = { n: 5, pause: async () => {} };

test('体验偏好写进提示词；没有指定时不输出', () => {
    const p = sampleProfile();
    assert.deepEqual(experienceLines({ difficulty: '', focus: [], note: ' ' }), []);
    const exp = { difficulty: 'hard', growth: 'fast', focus: ['boss', 'nope'], note: '不要限时任务' };
    const { user } = buildDesignPrompt(p, { task: 'campaign', count: 4, experience: exp });
    for (const s of ['难度困难', 'baseXp 约 60', '首领战', '不要限时任务', '输出 4 张地图', '沙滩']) assert.ok(user.includes(s), s);
    assert.ok(!buildDesignPrompt(p, { task: 'units' }).user.includes('玩家想要的体验'));
    assert.deepEqual(Object.keys(EXPERIENCE.difficulty.options), Object.keys(LEVELS));
    assert.deepEqual(Object.keys(RULE_FIELDS).sort(), Object.keys(defaultRules()).sort(), '新增规则时要同步给 AI');
});

test('设计结果支持小队与成长；敌人不能成长；预设地形不必定义', () => {
    const p = sampleProfile();
    const d = normalizeDesign({ units: [
        { name: '神官', side: 'player', squad: true, growth: { focus: 'magic', triggers: { support: 12, kill: false } } },
        { name: '首领', side: 'enemy', squad: true, growth: { focus: 'power' } },
    ], maps: [{ name: '海滩', legend: { s: '沙滩' }, rows: ['ssss', 'ssss', 'ssss'], placements: [{ unit: '神官', x: 1, y: 1 }, { unit: '首领', x: 4, y: 3 }] }] }, p);
    const [cleric, boss] = d.units;
    assert.ok(cleric.squad && cleric.growth.enabled);
    assert.deepEqual([cleric.growth.focus, cleric.growth.triggers.support, cleric.growth.triggers.kill.on, cleric.growth.triggers.victory.on], ['magic', { on: true, xp: 12 }, false, true]);
    assert.equal(boss.squad, false); assert.deepEqual([boss.growth.enabled, boss.growth.focus], [false, 'power'], '只决定关卡等级每级提高多少');
    assert.equal(d.warnings.length, 1);
    assert.equal(d.terrains[0].name, '沙滩');
    assert.ok(d.maps[0].tiles.every(t => t === d.terrains[0].id));
});

const tuneRaw = {
    summary: '更爽快', rules: { variance: 99, counter: false, formula: 'nope', magic: 1, baseHit: 90 },
    units: { updates: [
        { unit: '骑士', changes: { hp: 40, squad: true, growth: { focus: 'guard', level: 50, rate: 130 }, ai: 'fly' } },
        { unit: '哥布林', changes: { ai: 'ranged', squad: true } },
        { unit: '城门', changes: { hp: 80, atk: 50 } },
    ], newUnits: [{ name: '哥布林王', side: 'enemy', hp: 40, atk: 12 }] },
    maps: [
        { map: '河畔之战', mission: { type: 'annihilate', turns: 12 }, fog: { enabled: true }, addUnits: [{ unit: '哥布林王', x: 11, y: 5 }], removeUnits: [{ unit: '哥布林', x: 10, y: 4 }], reinforcements: [{ unit: '哥布林', x: 12, y: 8, startTurn: 3 }] },
        { map: '死守城门', removeUnits: [{ unit: '城门', x: 3, y: 5 }] },
        { map: '不存在' },
    ],
};

test('调整体验：校验规则、单位和地图；会让地图无法开战的修改被忽略', () => {
    const p = sampleProfile(), t = normalizeTune(tuneRaw, p);
    assert.deepEqual(t.rules, { variance: 50, counter: false });
    assert.deepEqual(ruleLines(t.rules, p.rules), ['伤害浮动 ±%：10 → 50', '普通攻击触发反击：开启 → 关闭']);
    const [knight, goblin, gate] = t.growth.updates;
    assert.equal(knight.patch.growth.level, 1, '等级不由 AI 修改');
    assert.equal(knight.patch.ai, undefined);
    assert.ok(growthLines(knight, unit(p, 'unit_sample_knight')).some(l => l.startsWith('成长：开启，侧重 坚守')));
    assert.deepEqual(goblin.patch, { ai: 'ranged' });
    assert.deepEqual(gate.patch, { hp: 80 });
    assert.equal(t.maps.length, 1);
    assert.deepEqual(t.maps[0].lines.map(l => l.slice(0, 2)), ['任务', '移除', '加入', '增援', '战争']);
    for (const s of ['formula', 'magic', '伤害公式', '不能编入小队', '死守城门', '不存在']) if (s !== 'formula') assert.ok(t.warnings.some(w => w.includes(s)), s);
});

test('应用与撤销：地图自动带上新单位；撤销后完全恢复，但保留之后获得的等级', () => {
    const p = sampleProfile(), before = structuredClone(p), t = normalizeTune(tuneRaw, p);
    const map = p.maps[0];
    const one = applyTune(structuredClone(p), t, new Set([`map:${map.id}`]));
    assert.ok(one.ids.includes(t.growth.design.units[0].id));
    const { undo } = applyTune(p, t, new Set(tuneIds(t)));
    assert.equal(p.rules.counter, false);
    assert.equal(unit(p, 'unit_sample_knight').growth.focus, 'guard');
    assert.deepEqual(validateMission(p.maps[0], p.units), []);
    assert.throws(() => applyTune(p, t, new Set([`map:${map.id}`])), /被修改过/);
    const again = structuredClone(p);
    revertTune(p, undo);
    assert.deepEqual({ ...p, updatedAt: 0 }, { ...before, updatedAt: 0 });
    const k = unit(again, 'unit_sample_knight');
    k.growth.level = 3; k.growth.gained.hp = 6; k.hp += 6;
    revertTune(again, undo);
    const back = unit(again, 'unit_sample_knight');
    assert.deepEqual([back.hp, back.growth.level, back.growth.enabled, back.squad], [38, 3, false, false]);
});

test('调整提示词：附上规则、单位与地图资料、试玩结果；选定地图时附上网格', () => {
    const p = sampleProfile(), id = p.maps[0].id;
    const all = buildTunePrompt(p, { request: '更爽快' }).user, one = buildTunePrompt(p, { mapId: id, tests: { [id]: '胜率 100%' } }).user;
    assert.match(all, /更爽快/); assert.match(all, /"defenseScale":12/); assert.doesNotMatch(all, /"rows"/);
    assert.match(one, /"rows"/); assert.match(one, /胜率 100%/); assert.doesNotMatch(one, /"name":"死守城门"/);
});

test('试玩评估：结果可重复，不修改资料卡；敌人变强后难度上升并给出建议', async () => {
    const p = sampleProfile(), before = structuredClone(p), map = p.maps[0];
    const a = await playtest(p, map, quick);
    assert.deepEqual(await playtest(p, map, quick), a);
    assert.deepEqual(p, before);
    assert.equal(a.win, 1);
    unit(p, 'unit_sample_goblin').atk = 60; unit(p, 'unit_sample_goblin').hp = 200;
    const b = await playtest(p, map, quick);
    assert.equal(b.level, 'brutal');
    assert.match(difficultyAdvice(b, 'easy', map.name), /更容易/);
    assert.equal(difficultyAdvice(b, 'brutal', map.name), '');
    assert.equal(difficultyAdvice(b, '', map.name), '');
    assert.match(difficultyAdvice(summarize([{ result: 'timeout', hp: 1, lost: 0, total: 1, turns: 40 }]), '', 'x'), /道路/);
    assert.ok(['victory', 'defeat', 'timeout'].includes(playOnce(p, map).result));
});
