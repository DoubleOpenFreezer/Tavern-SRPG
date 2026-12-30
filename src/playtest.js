// 试玩评估（纯逻辑）：我方也交给内置 AI，用真实的战斗规则快速打若干场，估算地图难度
import * as E from './engine.js';
import { syncGauges, applyGauges } from './gauges.js';

const MAX_ROUNDS = 40;

/** 固定种子的随机数：同一张地图反复评估得到相同的结果 */
function seeded(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** 打一场；返回胜负、回合数和我方角色的损失 */
export function playOnce(profile, map, seed = 1) {
    const rng = seeded(seed), rules = profile.rules;
    const b = E.createBattle(map, profile.units, profile.terrains, profile.unitTypes);
    syncGauges(b, profile);
    E.openBattle(b);
    while (!b.result && b.turn <= MAX_ROUNDS) {
        const group = E.alive(b).filter(u => u.side === 'player' && !u.object), queue = [...group];
        while (queue.length && !b.result) {
            const u = queue.shift();
            if (u.hp <= 0 || u.retreated) continue;
            applyGauges(b, E.aiAct(b, u, rules, rng), profile);
            queue.push(...E.refreshedUnits(b, group, queue));
        }
        if (!b.result) applyGauges(b, E.endPlayerPhase(b, rules, rng, evs => applyGauges(b, evs, profile)), profile);
        b.log.length = 0; b.pending.length = 0;
    }
    const mine = b.units.filter(u => u.side === 'player' && !u.object);
    return { result: b.result || 'timeout', turns: Math.min(b.turn, MAX_ROUNDS), total: mine.length, lost: mine.filter(u => u.hp <= 0).length, hp: mine.reduce((s, u) => s + Math.max(0, u.hp) / u.maxHp, 0) / (mine.length || 1) };
}

const mean = list => list.reduce((s, v) => s + v, 0) / (list.length || 1);

/** 难度档位，从易到难；与 experience.js 的 difficulty 对应 */
export const LEVELS = { easy: '轻松', normal: '普通', hard: '困难', brutal: '极难' };

export function summarize(runs) {
    const win = mean(runs.map(r => r.result === 'victory' ? 1 : 0)), stuck = mean(runs.map(r => r.result === 'timeout' ? 1 : 0));
    const hp = mean(runs.map(r => r.hp)), lost = mean(runs.map(r => r.lost)), total = runs[0]?.total || 0;
    const level = stuck > 0.3 ? '' : win >= 0.95 && hp >= 0.7 && lost < 0.1 ? 'easy' : win >= 0.85 ? 'normal' : win >= 0.4 ? 'hard' : 'brutal';
    return { n: runs.length, win, stuck, hp, lost, total, turns: mean(runs.map(r => r.turns)), level };
}

/** 评估一张地图；每打完一场让出一次线程，界面不会卡住 */
export async function playtest(profile, map, { n = 20, pause = () => new Promise(r => setTimeout(r, 0)) } = {}) {
    const runs = [];
    for (let i = 0; i < n; i++) { runs.push(playOnce(profile, map, i + 1)); await pause(); }
    return summarize(runs);
}

const pct = v => `${Math.round(v * 100)}%`;

export function playtestText(t) {
    if (t.stuck > 0.3) return `自动试玩 ${t.n} 场：有 ${pct(t.stuck)} 打满 ${MAX_ROUNDS} 回合仍未分出胜负，双方可能走不到一起，或回复过强`;
    return `自动试玩 ${t.n} 场：我方胜率 ${pct(t.win)}，平均 ${t.turns.toFixed(1)} 回合，剩余 HP ${pct(t.hp)}，平均倒下 ${t.lost.toFixed(1)}/${t.total} 人，估计难度：${LEVELS[t.level]}`;
}

/** 与想要的难度比较；相符或没有指定时返回空字符串，否则返回给 AI 的修改意见 */
export function difficultyAdvice(t, want, name) {
    const at = `地图「${name}」${playtestText(t)}。`;
    if (t.stuck > 0.3) return `${at}请检查道路是否连通、敌人是否会主动接战，并避免过强的持续回复。`;
    if (!want || !LEVELS[want] || want === t.level) return '';
    const order = Object.keys(LEVELS), harder = order.indexOf(want) > order.indexOf(t.level);
    return `${at}目标难度是「${LEVELS[want]}」，请把战斗调得更${harder ? '难' : '容易'}：${harder ? '增加敌人的数量、属性、技能配合或增援' : '减少敌人的数量、攻击力或增援，或给我方更好的地形'}；只改和难度有关的部分。`;
}
