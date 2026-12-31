import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeMap, makeProfile, makeSkill, sampleProfile, defaultRules, defaultSettings, DEFAULT_TERRAINS } from '../src/defaults.js';
import * as E from '../src/engine.js';
import * as C from '../src/campaign.js';
import { settle } from '../src/commands.js';
import { missionFrom } from '../src/designer.js';
import { normalizeTune } from '../src/tune.js';
import { missionText, composeMessage } from '../src/narrator.js';
import { buildCommanderPrompt } from '../src/commander.js';
import { actionFrames } from '../src/ui/action-process.js';
import { buildFromDesign, designFromProfile } from '../src/creator.js';
import { normalizeProfile } from '../src/st.js';
import { playtest } from '../src/playtest.js';
import { battleDifficulty } from '../src/difficulty.js';

const rules = { ...defaultRules(), hitEnabled: false, variance: 0 };
const U = (id, side, over) => makeUnit({ id, name: id, side, hp: 1000, atk: 400, def: 200, mov: 4, ...over });
const units = [U('甲', 'player'), U('乙', 'player'), U('哨兵', 'enemy'), U('友', 'ally')];
function make(at, { mission = {}, unitList = units, w = 12, h = 7, walls = [], trees = [], ...over } = {}) {
    const tiles = Array(w * h).fill('plain');
    walls.forEach(([x, y]) => { tiles[y * w + x] = 'wall'; }); trees.forEach(([x, y]) => { tiles[y * w + x] = 'forest'; });
    const map = makeMap({ name: 't', w, h, tiles, mission: { type: 'stealth', turns: 0, ...mission }, zone: [{ x: 11, y: 0 }],
        placements: at.map(([unitId, x, y, g]) => ({ unitId, x, y, ...g })), ...over });
    return { map, b: E.createBattle(map, unitList, DEFAULT_TERRAINS) };
}
const get = (b, n) => b.units.find(u => u.name === n);
const watch = (b, cls = 'm-watch') => new Set(E.watchMarks(b).filter(m => m[2] === cls).map(m => `${m[0]},${m[1]}`));
const go = (b, u, x, y) => { E.doMove(b, u, x, y); return E.commit(b, E.doWait(b, u)); };
const round = b => E.endPlayerPhase(b, rules, () => 0.5);

test('敌人只看得见面前 3 格宽的矩形；墙挡视线，树丛只在近处被看见；我方视野不变', () => {
    const { b } = make([['甲', 0, 6], ['哨兵', 6, 3, { look: 'left' }]]);
    const want = []; for (let x = 2; x <= 5; x++) for (let y = 2; y <= 4; y++) want.push(`${x},${y}`);
    assert.deepEqual([...watch(b)].sort(), want.sort());
    const wall = watch(make([['甲', 0, 6], ['哨兵', 6, 3, { look: 'left' }]], { walls: [[5, 3]], trees: [[3, 2]] }).b);
    assert.ok(!wall.has('4,3') && !wall.has('3,2'));
    const f = make([['甲', 5, 6], ['哨兵', 6, 3, { look: 'up' }]], { fog: { enabled: true, ai: true } }).b;
    assert.equal(E.visibleTo(f, 'P', get(f, '哨兵')), true, '我方仍看四周');
    assert.equal(E.watchMarks(E.createBattle({ ...make([]).map, mission: { type: 'escape' } }, units, DEFAULT_TERRAINS)).length, 0);
});

test('巡逻：预告与实际一致，走完路线用一回合掉头；转身与固定', () => {
    const { b } = make([['甲', 0, 6], ['哨兵', 8, 1, { look: 'down', patrol: 'walk', leg: 3 }]]), g = get(b, '哨兵'), seen = [];
    for (let i = 0; i < 6; i++) {
        const [f] = E.guardForecast(b);
        round(b);
        assert.deepEqual([g.x, g.y, g.look], [f.next.x, f.next.y, f.next.look]);
        assert.deepEqual([...watch(b)].sort(), [...f.watch].sort());
        seen.push([g.y, g.look]);
    }
    assert.deepEqual(seen, [[3, 'down'], [4, 'down'], [4, 'up'], [2, 'up'], [1, 'up'], [1, 'down']]);
    const t = make([['甲', 0, 6], ['哨兵', 8, 3, { look: 'up', patrol: 'turn' }]]).b;
    const ev = round(t);
    assert.equal(get(t, '哨兵').look, 'right');
    assert.ok(ev.some(e => e.type === 'look') && !ev.some(e => e.type === 'move'));
    const s = make([['甲', 0, 6], ['哨兵', 8, 3, { look: 'up' }]]).b; round(s);
    assert.deepEqual([get(s, '哨兵').x, get(s, '哨兵').look], [8, 'up']);
});

test('行动结束时才会被发现；没有次要目标就战败，有则转入并恢复全向视野与攻击', () => {
    const at = [['甲', 0, 3], ['哨兵', 6, 3, { look: 'left' }]];
    const { b } = make(at), a = get(b, '甲');
    E.doMove(b, a, 3, 3); E.commit(b, null);
    assert.equal(b.result, null, '还能撤销');
    E.commit(b, E.doWait(b, a));
    assert.equal(b.result, 'defeat');
    assert.match(b.resultReason, /「甲」被「哨兵」发现/);

    const { b: c } = make(at, { mission: { fallback: { type: 'annihilate', turns: 3 } } }), before = structuredClone(c);
    assert.match(missionText(c), /潜入战：不被发现.*失败时不会立刻战败，转入次要目标：歼灭战（击败所有敌人，限 3 回合）/);
    const ev = go(c, get(c, '甲'), 3, 3), shift = ev.find(e => e.type === 'shift');
    assert.equal(c.result, null);
    assert.deepEqual([shift.from, shift.to, c.mission.type, c.mission.turns, get(c, '哨兵').look], ['stealth', 'annihilate', 'annihilate', 4, undefined]);
    assert.match(missionText(c), /次要目标（潜入战已失败：.*歼灭战：击败所有敌人，需在第 4 回合/);
    assert.equal([...actionFrames(before, c, ev)].at(-1).battle.mission.type, 'annihilate');
    for (const style of ['scene', 'detail']) {
        const s = defaultSettings(); s.narration.style = style;
        assert.match(composeMessage(c, ev, s), /潜入战失败[\s\S]*歼灭战/);
    }
    assert.ok(round(c).some(e => e.type === 'attack' && e.actor.name === '哨兵'));
    get(c, '甲').hp = 1000; get(c, '哨兵').hp = 0; E.commit(c, null);
    assert.equal(c.result, 'victory');
});

test('背后一击击倒不会惊动别人；没击倒会响警报；眩晕的醒来才报警', () => {
    const at = [['甲', 7, 3], ['哨兵', 6, 3, { look: 'left' }]];
    const strong = make(at, { unitList: [U('甲', 'player', { atk: 9999 }), units[2]] }).b;
    E.commit(strong, E.doAttack(strong, get(strong, '甲'), get(strong, '哨兵'), rules, () => 0.5));
    assert.equal(strong.result, 'victory');
    const weak = make(at).b;
    E.commit(weak, E.doAttack(weak, get(weak, '甲'), get(weak, '哨兵'), rules, () => 0.5));
    assert.match(weak.resultReason, /发出了警报/);
    const nap = make(at).b; const g = get(nap, '哨兵');
    g.statuses.push({ type: 'stun', turns: 1, srcSide: 'player', srcUid: get(nap, '甲').uid });
    E.reveal(nap, get(nap, '甲'), g); E.commit(nap, null);
    assert.equal(nap.result, null);
    round(nap);
    assert.match(nap.resultReason, /发出了警报/);
});

test('被发现前敌人与友军不攻击，也不会交给 LLM 指挥；抵达即胜利', () => {
    const { b } = make([['甲', 7, 0], ['友', 5, 3], ['哨兵', 6, 3, { look: 'right' }]]);
    assert.equal(buildCommanderPrompt(b, 'enemy', [get(b, '哨兵')], rules).options.size, 0);
    assert.ok(!round(b).some(e => e.type === 'attack'));
    assert.equal(b.result, null);
    get(b, '哨兵').look = 'left'; get(b, '友').x = 0;
    go(b, get(b, '甲'), 11, 0);
    assert.equal(b.result, 'victory');
});

test('其他任务的次要目标：回合用尽、目标逃脱；全灭照常战败；剧情同步也会转入', () => {
    const list = [units[0], U('盗贼', 'enemy', { keyTarget: true, ai: 'flee' }), units[2]];
    const chase = make([['甲', 0, 6], ['盗贼', 10, 0], ['哨兵', 6, 6]], { unitList: list, mission: { type: 'chase', fallback: { type: 'annihilate', turns: 0 } } }).b;
    const ev = E.aiAct(chase, get(chase, '盗贼'), rules, () => 0.5);
    assert.deepEqual(ev.map(e => e.type), ['move', 'escape', 'shift']);
    assert.equal(chase.result, null);
    const slow = make([['甲', 0, 6], ['哨兵', 11, 6]], { mission: { type: 'annihilate', turns: 1, fallback: { type: 'escape', turns: 5, need: 1 } } }).b;
    round(slow);
    assert.deepEqual([slow.result, slow.mission.type, slow.mission.turns], [null, 'escape', 6]);
    const dead = make([['甲', 0, 6], ['哨兵', 11, 6]], { mission: { type: 'escape', fallback: { type: 'annihilate', turns: 0 } } }).b;
    get(dead, '甲').hp = 0; E.commit(dead, null);
    assert.match(dead.resultReason, /全军覆没/);
    const s = make([['甲', 0, 3], ['哨兵', 6, 3, { look: 'left' }]], { mission: { fallback: { type: 'annihilate', turns: 0 } } }).b;
    get(s, '甲').x = 4;
    assert.deepEqual(settle(s).map(e => e.type), ['shift']);
});

test('次要胜利可以不发奖励，之后完成主要任务再领取', () => {
    const { map } = make([['甲', 0, 3], ['哨兵', 6, 3]], { mission: { fallback: { type: 'annihilate', turns: 0, noReward: true } }, reward: { text: '信任' } });
    const p = makeProfile({ units: structuredClone(units), maps: [map] });
    normalizeProfile(p);
    const win = primary => ({ result: 'victory', mapId: map.id, turn: 3, ...(primary ? { primary } : {}) });
    assert.deepEqual(C.commitClear(p, win({ type: 'stealth' })).got, []);
    normalizeProfile(p);
    assert.equal(C.clearOf(p, p.maps[0]).minor, true);
    assert.equal(C.commitClear(p, win()).got.length, 1);
    assert.equal(C.clearOf(p, p.maps[0]).minor, undefined);
    assert.deepEqual(C.commitClear(p, win({ type: 'stealth' })).got, []);
});

test('检查、写卡往返、设计与调整', () => {
    const { map } = make([['甲', 0, 3], ['哨兵', 6, 3, { look: 'left', patrol: 'walk', leg: 3 }]], { mission: { need: 1, fallback: { type: 'annihilate', turns: 0 } } });
    const check = over => E.validateMission({ ...map, ...over }, units, DEFAULT_TERRAINS).join();
    assert.equal(check({}), '');
    assert.match(check({ placements: [{ unitId: '甲', x: 4, y: 3 }, map.placements[1]] }), /开战时「甲」被「哨兵」发现/);
    assert.match(check({ mission: { ...map.mission, fallback: { type: 'defend', turns: 3 } } }), /次要目标：守城战需要/);
    assert.match(check({ mission: { ...map.mission, fallback: { type: 'stealth' } } }), /不能是潜入战/);
    const p = makeProfile({ units: structuredClone(units), maps: [structuredClone(map)] }); normalizeProfile(p);
    const raw = designFromProfile(p), { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    assert.deepEqual(profile.maps[0].mission, map.mission);
    const { look, patrol, leg } = profile.maps[0].placements[1];
    assert.deepEqual([look, patrol, leg], ['left', 'walk', 3]);
    raw.maps[0].mission.fallback.type = 'stealth';
    assert.ok(buildFromDesign(raw).errors.length);
    assert.equal(missionFrom({ type: 'escape', fallback: { type: 'escape' } }).fallback, undefined);
    const t = normalizeTune({ maps: [{ map: p.maps[0].name, mission: { fallback: null } }] }, p);
    assert.equal(t.maps[0].after.mission.fallback, undefined);
    assert.match(t.maps[0].lines[0], /失败后转入歼灭战 → 潜入战/);
});

test('示例「潜入营地」可以开战，自动试玩有办法不被发现', async () => {
    const p = normalizeProfile(sampleProfile()) || sampleProfile(), map = p.maps.find(m => m.id === 'map_sample_stealth');
    assert.deepEqual(E.validateMission(map, p.units, p.terrains), []);
    const quiet = structuredClone(map); delete quiet.mission.fallback;
    assert.ok((await playtest(p, quiet, { n: 5, pause: () => {} })).win > 0.5);
});

test('被发现后敌人持续追踪：跑出视野也会追来，原地迎击改为出击；可以关闭', () => {
    const list = [U('甲', 'player'), U('哨兵', 'enemy', { ai: 'defensive', vision: 3 }), U('塔卫', 'enemy', { ai: 'stationary', vision: 3 }), U('巡逻', 'enemy', { ai: 'stationary', vision: 3 }), U('援军', 'enemy', { ai: 'defensive' })];
    const start = mission => {
        const { b } = make([['甲', 5, 3], ['哨兵', 9, 3, { look: 'left' }], ['塔卫', 23, 0], ['巡逻', 23, 6, { look: 'up', patrol: 'walk', leg: 2 }]], { unitList: list, w: 24, zone: [{ x: 23, y: 3 }], fog: { enabled: true, ai: true }, mission: { fallback: { type: 'annihilate', turns: 0 }, ...mission } });
        return { b, ev: go(b, get(b, '甲'), 6, 3) };
    };
    const { b, ev } = start(), a = get(b, '甲'), g = get(b, '哨兵');
    assert.equal(ev.find(e => e.type === 'shift').hunt, true);
    assert.match(missionText(b), /会一直追击/);
    assert.deepEqual(['哨兵', '塔卫', '巡逻'].map(n => get(b, n).ai), ['aggressive', 'stationary', 'aggressive']);
    a.x = 0; a.y = 6; a.revealed = false; // 跑出所有敌人的视野
    assert.equal(E.fogOn(b, 'P'), true, '我方照常受迷雾限制');
    const before = E.dist(g.x, g.y, a.x, a.y);
    round(b);
    assert.ok(E.dist(g.x, g.y, a.x, a.y) < before);
    round(b); round(b); round(b);
    assert.ok(a.hp < 1000, '追上并攻击');
    b.unitDefs[list[4].id] = list[4];
    E.spawnWave(b, { unitId: list[4].id, x: 20, y: 3, count: 1 });
    assert.equal(b.units.at(-1).ai, 'aggressive', '增援也会追击');

    const off = start({ hunt: false });
    assert.equal(off.ev.find(e => e.type === 'shift').hunt, undefined);
    assert.equal(get(off.b, '哨兵').ai, 'defensive');
    assert.equal(E.fogOn(off.b, 'E'), true);
    assert.equal(missionFrom({ type: 'stealth', hunt: false }).hunt, false);
    assert.ok(!('hunt' in missionFrom({ type: 'stealth', hunt: true })) && !('hunt' in missionFrom({ type: 'escape', hunt: false })));
});

test('潜入警报与难度、移动前技能同时生效：增援按难度调整后追击，敌人先加速再追', () => {
    const dash = makeSkill({ id: 'dash', name: '疾走', kind: 'support', target: 'self', effects: [{ type: 'mov_up', value: 2, turns: 1 }] });
    const list = [U('甲', 'player'), U('哨兵', 'enemy', { ai: 'defensive', vision: 3, skills: [dash] }), U('援军', 'enemy', { ai: 'defensive' })];
    const { map } = make([['甲', 5, 3], ['哨兵', 9, 3, { look: 'left' }]], { unitList: list, w: 24, zone: [{ x: 23, y: 3 }], fog: { enabled: true, ai: true }, mission: { fallback: { type: 'annihilate', turns: 0 } } });
    const b = E.createBattle(map, list, DEFAULT_TERRAINS, [], battleDifficulty({ level: 'hard' })), a = get(b, '甲'), g = get(b, '哨兵');
    assert.ok(go(b, a, 6, 3).some(e => e.type === 'shift' && e.hunt));
    assert.ok(g.maxHp > 1000 && a.maxHp === 1000);
    a.x = 0; a.y = 6; a.revealed = false; g.x = 20; g.y = 3;
    const ev = round(b);
    assert.deepEqual(ev.filter(e => e.actor?.uid === g.uid && ['skill', 'move'].includes(e.type)).map(e => e.type), ['skill', 'move']);
    assert.equal(20 - g.x + Math.abs(g.y - 3), 6, '移动力 4 + 2');
    b.unitDefs[list[2].id] = list[2];
    E.spawnWave(b, { unitId: list[2].id, x: 20, y: 0, count: 1 });
    const extra = b.units.at(-1);
    assert.deepEqual([extra.ai, extra.maxHp], ['aggressive', g.maxHp]);
});
