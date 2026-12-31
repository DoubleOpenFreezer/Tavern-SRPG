import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/engine.js';
import { makeUnit, makeMap, makeProfile, sampleProfile, defaultRules, DEFAULT_TERRAINS } from '../src/defaults.js';
import { setScript, scriptProblems, shownPlaces, scriptRefs } from '../src/script.js';
import { composeMessage, formatEvent } from '../src/narrator.js';
import { buildFromDesign, designFromProfile } from '../src/creator.js';
import { normalizeDesign, applyDesign } from '../src/designer.js';
import { normalizeTune, applyTune, revertTune } from '../src/tune.js';
import { playtest } from '../src/playtest.js';

const hero = makeUnit({ id: 'hero', name: '勇者', side: 'player', hp: 1000, atk: 900, agi: 5, mov: 5 });
const foe = makeUnit({ id: 'foe', name: '哥布林', side: 'enemy', hp: 300, atk: 100, ai: 'stationary' });
const boss = makeUnit({ id: 'boss', name: '首领', side: 'enemy', hp: 5000, atk: 100, ai: 'stationary' });
const pal = makeUnit({ id: 'pal', name: '援兵', side: 'player', hp: 800, atk: 100 });
const units = [hero, foe, boss, pal];
const rules = { ...defaultRules(), hitEnabled: false, variance: 0 };

function battle(script, over = {}) {
    const map = makeMap({ w: 10, h: 5, placements: [{ unitId: 'hero', x: 0, y: 2 }, { unitId: 'foe', x: 9, y: 2 }], ...over });
    setScript(map, script);
    return E.createBattle(map, units, DEFAULT_TERRAINS);
}
const by = (b, name) => b.units.find(u => u.name === name);
const kill = (b, u) => { u.hp = 0; };

test('没有剧情时不留字段', () => {
    const map = makeMap();
    setScript(map, []);
    assert.equal('script' in map, false);
    assert.equal('script' in battle([]), false);
});

test('战斗开始：台词与提示合成一条，之后不再触发', () => {
    const b = battle([{ name: '开场', when: { type: 'start' }, do: [{ type: 'talk', who: 'hero', text: '走吧' }, { type: 'talk', text: '风起' }, { type: 'note', text: '伏笔' }] }]);
    const ev = E.openBattle(b);
    assert.deepEqual(ev.map(e => e.type), ['story']);
    assert.equal(ev[0].parts.length, 3);
    assert.equal(ev[0].parts[0].who.name, '勇者');
    assert.equal(ev[0].parts[1].who, null);
    assert.deepEqual(E.openBattle(b), []);
    assert.match(formatEvent(ev[0]), /勇者：“走吧”/);
    b.pending.push(...ev);
    const text = composeMessage(b, b.pending, { narration: {}, send: {} });
    assert.match(text, /走吧/); assert.match(text, /【剧情提示（[^】]*】\n· 伏笔/);
    assert.match(text, /已经播放过的剧情对话[^】]*不要复述/); assert.doesNotMatch(text, /写进正文/);
});

test('最后的敌人倒下时登场的援军会让战斗继续，全灭后才胜利并播放收尾', () => {
    const b = battle([
        { when: { type: 'down', who: 'enemy' }, do: [{ type: 'spawn', unit: 'boss', x: 8, y: 2 }] },
        { when: { type: 'victory' }, do: [{ type: 'talk', text: '结束了' }, { type: 'end', result: 'defeat' }] }]);
    kill(b, by(b, '哥布林'));
    const ev = E.commit(b, by(b, '勇者'));
    assert.ok(ev.some(e => e.type === 'reinforce'));
    assert.equal(b.result, null);
    assert.ok(by(b, '首领').hp > 0);
    kill(b, by(b, '首领'));
    const end = E.commit(b, null);
    assert.equal(b.result, 'victory');
    assert.deepEqual(end.map(e => e.type), ['result', 'story']);
});

test('到达地点：行动结束后才算，移动仍可撤销', () => {
    const b = battle([{ when: { type: 'reach', who: 'player', zone: [{ x: 3, y: 2 }], show: true }, do: [{ type: 'spawn', unit: 'pal', x: 0, y: 0 }] }]);
    const u = by(b, '勇者');
    assert.equal(shownPlaces(b).length, 1);
    E.doMove(b, u, 3, 2);
    E.commit(b, null);
    assert.equal(by(b, '援兵'), undefined);
    E.commit(b, E.doWait(b, u));
    assert.ok(by(b, '援兵'));
    assert.equal(by(b, '援兵').acted, false); // 我方回合登场可以立即行动
    assert.equal(shownPlaces(b).length, 0);
});

test('回合、HP 与相邻', () => {
    const b = battle([
        { name: '回合', when: { type: 'turn', turn: 2 }, do: [{ type: 'talk', text: 'a' }] },
        { name: '残血', when: { type: 'hp', who: 'foe', pct: 50 }, do: [{ type: 'talk', text: 'b' }] },
        { name: '相遇', when: { type: 'meet', who: 'hero', with: 'foe' }, do: [{ type: 'talk', text: 'c' }] }]);
    const titles = ev => ev.filter(e => e.type === 'story').map(e => e.title);
    assert.deepEqual(titles(E.commit(b, null)), []);
    by(b, '哥布林').hp = 150;
    assert.deepEqual(titles(E.commit(b, null)), ['残血']);
    Object.assign(by(b, '勇者'), { x: 8 });
    assert.deepEqual(titles(E.commit(b, null)), ['相遇']);
    assert.deepEqual(titles(E.finishRound(b)), ['回合']);
});

test('倒戈、离场、伤害、状态与地形', () => {
    const b = battle([{ when: { type: 'start' }, do: [
        { type: 'hp', who: 'hero', amount: -100 }, { type: 'status', who: 'hero', effect: 'atk_up', value: 30, turns: 3 },
        { type: 'terrain', terrain: 'forest', zone: [{ x: 4, y: 2 }] }, { type: 'side', who: 'boss', side: 'player' }, { type: 'leave', who: 'foe' }] }],
    { placements: [{ unitId: 'hero', x: 0, y: 2 }, { unitId: 'foe', x: 9, y: 2 }, { unitId: 'foe', x: 9, y: 3 }, { unitId: 'boss', x: 5, y: 2 }] });
    const ev = E.openBattle(b);
    assert.equal(by(b, '勇者').hp, 1);
    assert.ok(by(b, '勇者').statuses.some(s => s.type === 'atk_up' && s.turns === 3));
    assert.equal(b.tiles[2 * b.w + 4], 'forest');
    assert.equal(by(b, '首领').side, 'player');
    assert.equal(b.units.filter(u => u.defId === 'foe' && u.retreated).length, 2);
    assert.equal(b.result, 'victory');
    for (const e of ev) assert.ok(!/undefined|NaN/.test(formatEvent(e) || ''), formatEvent(e));
});

test('有人站不住的格子不会改变地形', () => {
    const b = battle([{ when: { type: 'start' }, do: [{ type: 'terrain', terrain: 'wall', zone: [{ x: 0, y: 2 }, { x: 1, y: 2 }] }] }]);
    const wall = DEFAULT_TERRAINS.find(t => t.id === 'wall');
    assert.ok(wall && !wall.passable);
    E.openBattle(b);
    assert.equal(b.tiles[2 * b.w], 'plain');
    assert.equal(b.tiles[2 * b.w + 1], 'wall');
});

test('改变任务与直接结束', () => {
    const b = battle([{ when: { type: 'start' }, do: [{ type: 'mission', mission: { type: 'annihilate', turns: 3 } }] }, { when: { type: 'turn', turn: 2 }, do: [{ type: 'end', result: 'defeat', text: '城破' }, { type: 'spawn', unit: 'pal', x: 0, y: 0 }] }]);
    const ev = E.openBattle(b);
    assert.ok(ev.some(e => e.type === 'shift' && e.story));
    assert.equal(b.mission.turns, 3);
    E.finishRound(b);
    assert.equal(b.result, 'defeat'); assert.equal(b.resultReason, '城破');
    assert.equal(by(b, '援兵'), undefined);
});

test('之后回合还有剧情援军时，歼灭战不会提前胜利', () => {
    const b = battle([{ when: { type: 'turn', turn: 3 }, do: [{ type: 'spawn', unit: 'boss', x: 9, y: 0 }] }]);
    kill(b, by(b, '哥布林'));
    E.commit(b, null);
    assert.equal(b.result, null);
});

test('检查未完成与引用错误', () => {
    const map = makeMap();
    setScript(map, [{ when: { type: 'reach', who: 'gone' }, do: [{ type: 'talk', text: '' }, { type: 'spawn', unit: '' }] }, { when: { type: 'nope' }, do: [] }]);
    assert.equal(map.script.length, 1);
    const p = scriptProblems(map, units, DEFAULT_TERRAINS).join();
    for (const s of ['不存在', '地点', '还没有内容', '登场的单位']) assert.ok(p.includes(s), s);
});

test('写卡格式：往返一致，并指出写错的地方', () => {
    const p = sampleProfile();
    const raw = designFromProfile(p), { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    const scripts = d => d.maps.map(m => m.script);
    assert.ok(scripts(raw).some(Boolean));
    assert.deepEqual(scripts(designFromProfile(profile)), scripts(raw));
    const again = buildFromDesign(raw).profile;
    assert.equal(JSON.stringify(again.maps), JSON.stringify(profile.maps));
    const bad = structuredClone(raw), m = bad.maps.find(x => x.script);
    m.script = [{ name: '坏', when: { type: 'turn', turn: 200, who: '骑士' }, do: [{ type: 'talk', who: '路人', text: 'x' }, { type: 'spawn', unit: '哥布林', x: 99, y: 1 }] }];
    const out = buildFromDesign(bad).errors.join('\n');
    for (const s of ['没有作用', '200', '路人', '.x 应为']) assert.ok(out.includes(s), s + out);
});

test('AI 设计会带上剧情里登场的单位；调整体验可以改写并撤销剧情', () => {
    const profile = makeProfile({ units: [structuredClone(hero)], maps: [], terrains: structuredClone(DEFAULT_TERRAINS) });
    const design = normalizeDesign({ units: [{ name: '刺客', side: 'enemy', hp: 300 }, { name: '看守', side: 'enemy', hp: 300 }], maps: [{ name: '巷战', legend: { '.': '平原' }, rows: ['......', '......', '......'], placements: [{ unit: '勇者', x: 1, y: 1 }, { unit: '看守', x: 6, y: 3 }],
        script: [{ name: '伏击', when: { type: 'reach', who: 'player', zone: [{ x: 3, y: 1, w: 1, h: 3 }] }, do: [{ type: 'spawn', unit: '刺客', x: 4, y: 1 }] }] }] }, profile);
    applyDesign(profile, design, new Set([design.maps[0].id]));
    const map = profile.maps[0], killer = profile.units.find(u => u.name === '刺客');
    assert.ok(killer);
    assert.deepEqual(scriptRefs(map.script).units, [killer.id]);
    const before = JSON.stringify(map);
    const t = normalizeTune({ maps: [{ map: '巷战', script: [{ name: '开场', when: { type: 'start' }, do: [{ type: 'talk', text: '安静得可疑' }] }] }] }, profile);
    assert.equal(t.maps.length, 1);
    const { undo } = applyTune(profile, t, [t.maps[0].id]);
    assert.equal(profile.maps[0].script[0].name, '开场');
    revertTune(profile, undo);
    assert.equal(JSON.stringify(profile.maps[0]), before);
});

test('试玩带剧情的示例地图能打完', async () => {
    const p = sampleProfile();
    const r = await playtest(p, p.maps.find(m => m.id === 'map_sample_escape'), { n: 3, pause: () => {} });
    assert.equal(r.n, 3); assert.equal(r.stuck, 0);
});
