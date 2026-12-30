import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeMap, makeSkill, DEFAULT_TERRAINS, defaultRules } from './helpers/small.mjs';
import * as E from '../src/engine.js';
import * as G from '../src/growth.js';
import { applyManualChange } from '../src/manual.js';
import { rewindBattle, recordCheckpoint } from '../src/history.js';
import { applyGrowth, normalizeGrowth, growthIds, revertGrowth } from '../src/story.js';
import { formatEvent } from '../src/narrator.js';
import { actionFrames } from '../src/ui/action-process.js';

const rules = { ...defaultRules(), variance: 0, hitEnabled: false };
const only = (...keys) => Object.fromEntries(Object.keys(G.XP_TRIGGERS).map(k => [k, { on: keys.includes(k), xp: 100 }]));
const custom = { hp: 2, atk: 1.5, matk: 0, def: 0.5, mdef: 0, agi: 0 };

function scene({ growth = {}, hero = {}, foe = {}, extra = [], heroes = 1 } = {}) {
    const h = makeUnit({ id: 'hero', name: '骑士', hp: 30, atk: 20, squad: true, ...hero, growth: { enabled: true, focus: 'custom', custom, stepXp: 0, triggers: only('kill'), ...growth } });
    const f = makeUnit({ id: 'foe', name: '哥布林', side: 'enemy', hp: 5, atk: 6, ...foe });
    const profile = { units: [h, f], unitTypes: [], terrains: DEFAULT_TERRAINS, maps: [] };
    const placements = [{ unitId: 'hero', x: 0, y: 0 }, { unitId: 'foe', x: 1, y: 0 }, { unitId: 'foe', x: 5, y: 5 }, ...extra];
    if (heroes > 1) placements.push({ unitId: 'hero', x: 0, y: 3 });
    const b = E.createBattle(makeMap({ placements }), profile.units, DEFAULT_TERRAINS);
    G.syncGrowth(b, profile.units);
    const [u, e] = b.units;
    const act = (...ev) => { const all = [...ev, ...E.commit(b, null)]; return G.awardGrowth(b, all, profile.units); };
    return { profile, h, b, u, e, act };
}

test('旧单位与未开启成长的单位不受影响', () => {
    const { profile, h, b, u, e, act } = scene({ growth: { enabled: false } });
    assert.deepEqual(act(E.doAttack(b, u, e, rules)), []);
    h.growth = null;
    assert.equal(G.syncGrowth(b, profile.units), false);
    assert.equal(G.growthOf(b, u), null);
    assert.equal(G.commitGrowth(profile, b), 0);
});

test('击败敌人升级：属性立即生效，小数累积，结束时才写入资料卡', () => {
    const { profile, h, b, u, e, act } = scene();
    u.hp = 10;
    const [up] = act(E.doAttack(b, u, e, rules));
    assert.deepEqual([up.type, up.from, up.to], ['levelup', 1, 2]);
    assert.deepEqual([u.maxHp, u.hp, u.atk, u.def], [32, 12, 21, 4]);
    assert.match(formatEvent(up), /骑士 升级了：Lv\.1 → Lv\.2，HP\+2 ATK\+1。/);
    assert.equal(h.atk, 20, '资料卡尚未改变');
    u.x = 4; u.y = 5; u.acted = false;
    act(E.doAttack(b, u, b.units[2], rules));
    assert.deepEqual([u.atk, u.def], [23, 5], '1.5 + 1.5 = 3，0.5 + 0.5 = 1');
    assert.equal(G.commitGrowth(profile, b), 1);
    assert.deepEqual([h.hp, h.atk, h.def, h.growth.level, h.growth.xp], [34, 23, 5, 3, 0]);
    G.resetGrowth(h);
    assert.deepEqual([h.hp, h.atk, h.def, h.growth.level, h.growth.enabled], [30, 20, 4, 1, true]);
});

test('经验倍率、成长倍率、递增经验、等级上限', () => {
    const { b, u, e, act } = scene({ growth: { xpRate: 350, rate: 200, stepXp: 50, maxLevel: 3 } });
    act(E.doAttack(b, u, e, rules)); // 350 经验：100 + 150，满级后多余的经验舍弃
    const st = G.growthOf(b, u);
    assert.deepEqual([st.level, st.xp, u.atk, u.maxHp], [3, 0, 26, 38]);
});

test('各时机分别结算：命中、反击、承受、辅助、回合、失败', () => {
    const run = (keys, opt, fn) => { const s = scene({ growth: { triggers: only(...keys), baseXp: 100000 }, ...opt }); fn(s); return G.growthOf(s.b, s.u).earned; };
    const tank = { foe: { hp: 200, atk: 6 } };
    assert.equal(run(['hit'], tank, s => s.act(E.doAttack(s.b, s.u, s.e, rules))), 100);
    assert.equal(run(['kill'], tank, s => s.act(E.doAttack(s.b, s.u, s.e, rules))), 0);
    // 敌人攻击，角色反击：承受 + 反击命中
    assert.equal(run(['guard', 'hit'], tank, s => s.act(E.doAttack(s.b, s.e, s.u, rules))), 200);
    assert.equal(run(['kill'], {}, s => s.act(E.doAttack(s.b, s.e, s.u, rules))), 100, '反击击败');
    const heal = makeSkill({ id: 'heal', kind: 'support', target: 'self', effects: [{ type: 'heal_pct', value: 10, turns: 0 }] });
    assert.equal(run(['support'], { hero: { skills: [heal] } }, s => s.act(E.doSkill(s.b, s.u, s.u.skills[0], 0, 0, rules))), 100);
    // 范围技能：命中只计一次，击败逐个计算
    const blast = makeSkill({ id: 'blast', kind: 'physical', power: 500, radius: 1 });
    const near = { hero: { skills: [blast] }, extra: [{ unitId: 'foe', x: 2, y: 0 }] };
    assert.equal(run(['hit'], near, s => s.act(E.doSkill(s.b, s.u, s.u.skills[0], 1, 0, rules))), 100);
    assert.equal(run(['kill'], near, s => s.act(E.doSkill(s.b, s.u, s.u.skills[0], 1, 0, rules))), 200);
    assert.equal(run(['turn'], tank, s => s.act({ type: 'phase', phase: 'player', turn: 2 })), 100);
    assert.equal(run(['defeat', 'victory'], tank, s => { s.u.hp = 0; s.act(); }), 100, '倒下也能获得失败经验');
});

test('胜利经验只结算一次，手动修改后重新判定不会重复获得', () => {
    const { b, u, profile } = scene({ growth: { triggers: only('victory'), baseXp: 100000 } });
    const data = { units: profile.units, terrains: DEFAULT_TERRAINS };
    G.awardGrowth(b, applyManualChange(b, { type: 'defeatEnemies' }, data), profile.units);
    assert.equal(b.result, 'victory');
    G.awardGrowth(b, applyManualChange(b, { type: 'stat', uid: u.uid, key: 'atk', value: 9 }, data), profile.units);
    assert.equal(G.growthOf(b, u).earned, 100);
});

test('同一资料卡单位的多个棋子共享经验并一起升级，倒下的不复活', () => {
    const { b, u, e, act } = scene({ heroes: 2 });
    const twin = b.units.find(x => x.defId === 'hero' && x !== u);
    twin.hp = 0;
    act(E.doAttack(b, u, e, rules));
    assert.deepEqual([twin.atk, twin.maxHp, twin.hp], [21, 32, 0]);
});

test('不在小队的我方与友军角色不能成长；移出小队后停止获得经验，已得的保留', () => {
    for (const hero of [{ squad: false }, { squad: false, side: 'ally' }]) {
        const { profile, h, b, u, e, act } = scene({ hero });
        assert.deepEqual(act(E.doAttack(b, u, e, rules)), []);
        assert.equal(G.commitGrowth(profile, b), 0);
        assert.equal(h.atk, 20);
    }
    const ally = scene({ hero: { side: 'ally' } });
    assert.equal(ally.act(E.doAttack(ally.b, ally.u, ally.e, rules)).length, 1, '友军编入小队后可以成长');
    const { profile, h, b, u, e, act } = scene();
    act(E.doAttack(b, u, e, rules));
    h.squad = false;
    u.x = 4; u.y = 5; u.acted = false;
    assert.deepEqual(act(E.doAttack(b, u, b.units[2], rules)), []);
    G.commitGrowth(profile, b);
    assert.equal(h.growth.level, 2);
});

test('回溯会恢复经验与升级', () => {
    const { b, u, e, act } = scene();
    const cp = recordCheckpoint(b, { kind: 'start' });
    act(E.doAttack(b, u, e, rules));
    const back = rewindBattle(b, cp.id);
    assert.deepEqual([back.growth.hero.level, back.growth.hero.earned, back.units[0].atk], [1, 0, 20]);
});

test('与剧情成长同时发生：本场升级不会被覆盖，撤销剧情成长保留等级', () => {
    const { profile, h, b, u, e, act } = scene();
    act(E.doAttack(b, u, e, rules));
    const g = normalizeGrowth({ updates: [{ unit: '骑士', changes: { atk: 25, hp: 40 } }] }, profile);
    const res = applyGrowth(profile, g, new Set(growthIds(g)), b);
    assert.deepEqual([u.atk, u.maxHp, h.atk], [26, 42, 25]);
    G.commitGrowth(profile, b);
    assert.deepEqual([h.atk, h.hp], [26, 42]);
    revertGrowth(profile, res.before);
    const now = profile.units[0];
    assert.deepEqual([now.atk, now.hp, now.growth.level], [21, 32, 2]);
});

test('还没获得经验时，成长设置随资料卡更新；敌方单位不成长', () => {
    const { profile, h, b, u } = scene();
    h.growth.level = 5;
    assert.equal(G.syncGrowth(b, profile.units), true);
    assert.equal(G.growthOf(b, u).level, 5);
    assert.equal(G.syncGrowth(b, profile.units), false);
    assert.equal(G.isGrowing({ ...h, side: 'enemy' }), false);
});

test('设置校正与升级回放', () => {
    const cfg = G.growthConfig({ enabled: 1, level: -3, focus: 'x', triggers: { kill: { on: false, xp: 'abc' } }, rate: 'NaN' });
    assert.deepEqual([cfg.level, cfg.focus, cfg.triggers.kill, cfg.triggers.victory, cfg.rate], [1, 'balanced', { on: false, xp: 30 }, { on: true, xp: 50 }, 100]);
    const { b, u, e, act } = scene();
    const before = structuredClone(b);
    const hit = E.doAttack(b, u, e, rules);
    const frames = [...actionFrames(before, b, [hit, ...act(hit)])];
    assert.equal(frames.at(-1).effects[0].text, 'Lv.2');
    assert.equal(frames.at(-1).battle.units[0].maxHp, u.maxHp);
});
