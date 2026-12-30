import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeMap, makeWave, makeProfile, sampleProfile, defaultRules, defaultSettings, DEFAULT_TERRAINS } from '../src/defaults.js';
import * as E from '../src/engine.js';
import * as Z from '../src/zone.js';
import { normalizeProfile } from '../src/st.js';
import { missionText, composeMessage, formatEvent } from '../src/narrator.js';
import { buildBattleContext } from '../src/context.js';
import { buildCommanderPrompt } from '../src/commander.js';
import { actionFrames } from '../src/ui/action-process.js';
import { buildFromDesign, designFromProfile } from '../src/creator.js';
import { playtest } from '../src/playtest.js';

const rules = { ...defaultRules(), hitEnabled: false, variance: 0 };
const U = (id, side, over) => makeUnit({ id, name: id, side, hp: 1000, atk: 400, def: 200, mov: 3, ...over });
const col = (x, h = 5) => Array.from({ length: h }, (_, y) => ({ x, y }));
function make(type, units, at, { zone = col(9), mission = {}, waves = [], ...over } = {}) {
    const map = makeMap({ name: 't', w: 10, h: 5, tiles: Array(50).fill('plain'), mission: { type, turns: 0, ...mission }, zone, reinforcements: waves,
        placements: Object.entries(at).map(([unitId, [x, y]]) => ({ unitId, x, y })), ...over });
    return { map, units, b: E.createBattle(map, units, DEFAULT_TERRAINS) };
}
const get = (b, name) => b.units.find(u => u.name === name);
const problems = ({ map, units }) => E.validateMission(map, units, DEFAULT_TERRAINS).join();

test('格子：清理、分块、矩形往返', () => {
    const zone = Z.cleanZone([{ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 99, y: 0 }, { x: 2, y: 1 }, { x: 1, y: 2 }, { x: 5, y: 0 }], 8, 5);
    assert.equal(zone.length, 4);
    assert.deepEqual(Z.zoneParts(zone).map(p => p.length).sort(), [1, 3]);
    assert.deepEqual(Z.zoneFromRects(Z.zoneRects(zone), 8, 5), zone);
    assert.equal(Z.zoneText(col(9)), '(10,1)–(10,5)');
    assert.equal(Z.cleanZone([], 5, 5), null);
});

test('突围：行动结束后才算抵达；人数、关键角色与失败条件', () => {
    const units = [U('甲', 'player'), U('乙', 'player', { keyTarget: true }), U('敌', 'enemy')];
    const { b } = make('escape', units, { 甲: [7, 0], 乙: [7, 2], 敌: [0, 4] });
    const [a, k] = [get(b, '甲'), get(b, '乙')];
    E.doMove(b, a, 9, 0); E.commit(b, null);
    assert.equal(b.result, null, '还可以撤销移动');
    E.commit(b, E.doWait(b, a));
    assert.equal(b.result, null, '关键角色还没到');
    E.doMove(b, k, 9, 2);
    assert.equal(E.commit(b, E.doWait(b, k)).at(-1).type, 'result');
    assert.equal(b.result, 'victory');
    const c = make('escape', units, { 甲: [7, 0], 乙: [7, 2], 敌: [0, 4] }).b;
    get(c, '乙').hp = 0; E.commit(c, null);
    assert.match(c.resultReason, /必须突围的「乙」/);
    const d = make('escape', [units[0], U('丙', 'player'), units[2]], { 甲: [1, 0], 丙: [1, 2], 敌: [0, 4] }, { mission: { need: 2 } }).b;
    get(d, '丙').hp = 0; E.commit(d, null);
    assert.equal(d.result, 'defeat');
    const all = make('escape', [units[0], U('丙', 'player'), units[2]], { 甲: [9, 0], 丙: [1, 2], 敌: [0, 4] }, { mission: { need: 0 } }).b;
    assert.equal(E.checkResult(all), null);
    get(all, '丙').hp = 0;
    assert.equal(E.checkResult(all).result, 'victory', '全员＝还活着的人');
});

test('护送：友军自己走到终点；胆小的先躲危险；倒下即失败', () => {
    const mk = ai => make('escort', [U('甲', 'player'), U('商人', 'ally', { keyTarget: true, ai }), U('敌', 'enemy', { ai: 'stationary', mov: 0 })], { 甲: [0, 0], 商人: [0, 2], 敌: [5, 2] }, { zone: [{ x: 9, y: 2 }] }).b;
    const b = mk('stationary');
    E.aiAct(b, get(b, '商人'), rules, () => 0.5);
    assert.equal(get(b, '商人').x, 3);
    const c = mk('flee'), npc = get(c, '商人');
    for (let i = 0; i < 8 && !c.result; i++) { E.aiAct(c, npc, rules, () => 0.5); assert.ok(E.dist(npc.x, npc.y, 5, 2) > 1, '不走进敌人的射程'); }
    assert.equal(c.result, 'victory');
    const d = mk('aggressive'); get(d, '商人').hp = 0; E.commit(d, null);
    assert.match(d.resultReason, /护送的「商人」倒下/);
    assert.deepEqual(E.goalTargets(b, get(b, '敌')).map(t => t.name), ['商人'], '敌人盯着被护送的角色');
});

test('追击：目标逃进区域即失败，被挡住或嘲讽时停下，击败即胜利', () => {
    const units = [U('甲', 'player'), U('盗贼', 'enemy', { keyTarget: true, ai: 'flee' }), U('敌', 'enemy')];
    const run = () => make('chase', units, { 甲: [0, 0], 盗贼: [7, 2], 敌: [0, 4] }, { zone: [{ x: 9, y: 2 }] }).b;
    const b = run(), before = structuredClone(b), ev = E.aiAct(b, get(b, '盗贼'), rules, () => 0.5);
    assert.deepEqual(ev.map(e => e.type), ['move', 'escape', 'result']);
    assert.equal(b.result, 'defeat');
    assert.match(formatEvent(ev[1]), /盗贼.*逃离了战场/);
    assert.equal([...actionFrames(before, b, ev)].at(-1).battle.units[1].retreated, true);
    const c = run(); Object.assign(get(c, '甲'), { x: 9, y: 2 });
    E.aiAct(c, get(c, '盗贼'), rules, () => 0.5);
    assert.equal(c.result, null, '出口被站住');
    get(c, '盗贼').hp = 0; E.commit(c, null);
    assert.equal(c.result, 'victory');
    const t = run(); get(t, '盗贼').statuses.push({ type: 'taunt', turns: 1, src: get(t, '甲').uid, srcUid: get(t, '甲').uid, srcSide: 'player' });
    assert.equal(E.marches(t, get(t, '盗贼')), E.taunters(t, get(t, '盗贼')).length === 0);
});

test('占领：控制全部据点才累计，中断不清零；敌人会来抢没有同伴的据点', () => {
    const units = [U('甲', 'player'), U('乙', 'player'), U('敌', 'enemy', { ai: 'stationary' })];
    const { b } = make('capture', units, { 甲: [2, 0], 乙: [6, 0], 敌: [9, 4] }, { zone: [{ x: 2, y: 0 }, { x: 6, y: 0 }], mission: { hold: 2 } });
    assert.ok(E.finishRound(b).some(e => e.type === 'hold' && e.count === 1));
    get(b, '乙').x = 7;
    assert.ok(!E.finishRound(b).some(e => e.type === 'hold'));
    get(b, '乙').x = 6;
    E.finishRound(b);
    assert.equal(b.result, 'victory');
    const e = make('capture', [units[0], units[1], U('敌', 'enemy'), U('敌二', 'enemy')], { 甲: [0, 4], 乙: [1, 4], 敌: [8, 0], 敌二: [8, 2] }, { zone: [{ x: 6, y: 0 }, { x: 6, y: 3 }] }).b;
    for (const n of ['敌', '敌二']) E.aiAct(e, get(e, n), rules, () => 0.5);
    assert.deepEqual(E.pointStates(e).map(p => p.owner), ['E', 'E'], '分头占住两处');
    assert.match(missionText(e), /全部 2 处据点.*现在控制 0\/2 处/);
});

test('开战检查：没画区域、走不到、站不下、起点在区域里', () => {
    const units = [U('甲', 'player'), U('乙', 'player'), U('敌', 'enemy', { keyTarget: true })], at = { 甲: [0, 0], 乙: [0, 2], 敌: [5, 2] };
    assert.equal(problems(make('escape', units, at)), '');
    assert.match(problems(make('escape', units, at, { zone: null })), /画出「目标区域」/);
    assert.match(problems(make('escape', units, at, { zone: [{ x: 9, y: 0 }], mission: { need: 2 } })), /只有 1 格/);
    assert.match(problems(make('escape', units, at, { mission: { need: 5 } })), /只放置了 2/);
    assert.match(problems(make('chase', units, at, { zone: [{ x: 5, y: 2 }] })), /已经在目标区域/);
    assert.match(problems(make('escort', units, at)), /护送战需要/);
    const wall = Array(50).fill('plain'); for (let y = 0; y < 5; y++) wall[y * 10 + 7] = 'wall';
    assert.match(problems(make('escape', units, at, { tiles: wall })), /走不到/);
    assert.equal('zone' in make('annihilate', units, at).b, false);
});

test('任务说明、战场信息与指挥官选项都写明目标区域', () => {
    const { b } = make('escort', [U('甲', 'player'), U('商人', 'ally', { keyTarget: true }), U('敌', 'enemy')], { 甲: [0, 0], 商人: [0, 2], 敌: [8, 2] });
    assert.match(missionText(b), /护送战：护送「商人」到目标区域\(10,1\)–\(10,5\)/);
    assert.match(buildBattleContext(b), /目标区域：\(10,1\)[\s\S]*护送它/);
    assert.match(buildCommanderPrompt(b, 'ally', [get(b, '商人')], rules).prompt, /向目标区域前进/);
    const [go] = E.aiOptions(b, get(b, '商人'), rules);
    assert.equal(E.actWithPlan(b, get(b, '商人'), go, rules).usedPlan, true);
    for (const style of ['scene', 'detail']) for (const focus of ['all', 'hero']) {
        const s = defaultSettings(); Object.assign(s.narration, { style, focus });
        const msg = composeMessage(b, [{ type: 'hold', turn: 1, count: 1, need: 2, points: 1 }, { type: 'escape', turn: 1, actor: E.ref(get(b, '敌')), at: { x: 9, y: 2 }, terrain: '平原' }], s);
        assert.match(msg, /逃/);
    }
});

test('写卡格式往返；没有目标区域的旧地图不变', () => {
    const p = makeProfile({ units: [U('甲', 'player'), U('敌', 'enemy')] });
    p.maps = [make('capture', p.units, { 甲: [0, 0], 敌: [5, 2] }, { zone: [{ x: 3, y: 0 }, { x: 3, y: 1 }, { x: 8, y: 4 }], mission: { hold: 3 } }).map];
    normalizeProfile(p);
    const raw = designFromProfile(p), { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    assert.deepEqual([profile.maps[0].zone, profile.maps[0].mission], [p.maps[0].zone, { type: 'capture', turns: 0, hold: 3 }]);
    raw.maps[0].zone[0].x = 30;
    assert.match(buildFromDesign(raw).errors.join(), /zone\[1\] 超出地图/);
    assert.ok(sampleProfile().maps.filter(m => !['escape', 'stealth'].includes(m.mission.type)).every(m => !('zone' in m)));
});

test('自动试玩能打完四种任务', async () => {
    const units = [U('甲', 'player', { hp: 2500, atk: 700 }), U('乙', 'player', { hp: 2500, atk: 700 }), U('商人', 'ally', { keyTarget: true, ai: 'flee' }), U('盗贼', 'enemy', { keyTarget: true, ai: 'flee', mov: 2 }), U('敌', 'enemy')];
    const p = makeProfile({ units, rules });
    for (const type of ['escape', 'escort', 'capture', 'chase']) {
        const { map } = make(type, units, { 甲: [1, 0], 乙: [1, 4], 商人: [0, 2], 盗贼: [4, 2], 敌: [5, 1] }, { waves: [makeWave({ unitId: '敌', x: 9, y: 0, startTurn: 1, every: 3, times: 2 })], ...(type === 'capture' ? { zone: [{ x: 4, y: 0 }, { x: 4, y: 4 }] } : {}) });
        const t = await playtest(p, map, { n: 4, pause: () => {} });
        assert.ok(t.stuck < 1, type);
    }
});
