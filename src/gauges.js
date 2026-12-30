// 自定义变量：奥义条、MP 等，由玩家定义并指定给小队里的角色；AI 控制的单位没有。
// 定义存在资料卡（profile.gauges），数值存在战场单位上（u.gauges），撤销 / 回溯会一并恢复；每场战斗重新开始。
// 技能的消耗写在 skill.cost = { gauge, amount }，扣除与可用判定见 engine.js 的 gaugeCost。
import { alive, getUnit, isFoe } from './engine.js';
import { inSquad } from './growth.js';
import { uid } from './defaults.js';

export const GAUGE_START = { zero: '从 0 开始', full: '一开始就是满的' };
export const GAUGE_TRIGGERS = {
    attack: { name: '攻击敌人', help: '普通攻击、伤害技能或反击；没打中也算，范围技能算一次' },
    attacked: { name: '被敌人攻击', help: '包括替同伴援护和被反击；没被打中也算' },
    kill: { name: '消灭敌人', help: '每消灭一个，与「攻击敌人」分别计算' },
    support: { name: '使用辅助技能', help: '' },
    turn: { name: '每回合开始', help: '从第 2 回合的我方阶段开始' },
};

export const GAUGE_PRESETS = {
    burst: { name: '奥义条', icon: '🔥', color: '#e8833a', max: 100, start: 'zero', gains: { attack: 20, attacked: 10, kill: 20 }, desc: '战斗中积攒的气势，蓄满后可以施展奥义。' },
    mp: { name: 'MP', icon: '💧', color: '#3f7fd6', max: 100, start: 'full', gains: { turn: 10 }, desc: '施展法术消耗的魔力。' },
};

const int = (v, def, min, max) => {
    const n = Number(v);
    return Math.max(min, Math.min(max, Math.round(v != null && v !== '' && Number.isFinite(n) ? n : def)));
};

/** 补齐字段并限制范围（直接修改并返回） */
export function normalizeGauge(g) {
    g.id ||= uid('gauge');
    g.name = String(g.name || '').trim() || '未命名变量';
    g.icon ??= '';
    g.desc ??= '';
    if (!/^#[0-9a-f]{6}$/i.test(g.color || '')) g.color = '#8e6fd6';
    g.max = int(g.max, 100, 1, 9999);
    if (!Object.hasOwn(GAUGE_START, g.start)) g.start = 'zero';
    g.gains = Object.fromEntries(Object.keys(GAUGE_TRIGGERS).map(k => [k, int(g.gains?.[k], 0, -9999, 9999)]));
    g.units = Array.isArray(g.units) ? [...new Set(g.units.filter(x => typeof x === 'string'))] : [];
    return g;
}

export const makeGauge = (over = {}) => normalizeGauge({ name: '新变量', ...structuredClone(over) });

/** 能启用变量的角色：小队里由玩家操作的角色 */
export const canUseGauge = def => inSquad(def) && def.side === 'player';

export const gaugesFor = (profile, def) => canUseGauge(def) ? (profile.gauges || []).filter(g => g.units.includes(def.id)) : [];

/** 「攻击敌人 +20、每回合开始 -5」 */
export function gainSummary(g) {
    return Object.entries(GAUGE_TRIGGERS).filter(([k]) => g.gains[k]).map(([k, t]) => `${t.name} ${g.gains[k] > 0 ? '+' : ''}${g.gains[k]}`).join('、') || '不会自动变化';
}

/** 按资料卡更新场上单位的变量，保留已有数值；返回是否有变化 */
export function syncGauges(b, profile) {
    const defs = new Map(profile.units.map(u => [u.id, u]));
    let changed = false;
    for (const u of b.units) {
        const def = defs.get(u.defId);
        const list = def && u.side === 'player' && !u.object ? gaugesFor(profile, def) : [];
        if (!list.length && !u.gauges) continue;
        const next = list.map(g => {
            const old = u.gauges?.find(x => x.id === g.id);
            return { id: g.id, name: g.name, icon: g.icon, color: g.color, desc: g.desc, max: g.max, gains: { ...g.gains }, value: Math.min(g.max, old?.value ?? (g.start === 'full' ? g.max : 0)) };
        });
        if (JSON.stringify(u.gauges) === JSON.stringify(next)) continue;
        if (next.length) u.gauges = next; else delete u.gauges;
        changed = true;
    }
    return changed;
}

/** 从战斗事件里找出变量变化的时机：add(uid, 时机) */
function scan(b, events, add) {
    const blow = (attacker, defender, r, count = true) => {
        if (!r || !isFoe(attacker, defender)) return false;
        if (count) add(attacker.uid, 'attack');
        add(defender.uid, 'attacked');
        if (r.killed) add(attacker.uid, 'kill');
        return true;
    };
    for (const e of events) {
        if (e?.type === 'attack') {
            blow(e.target, e.actor, e.firstStrike);
            if (!e.cancelled) blow(e.actor, e.target, e);
            blow(e.target, e.actor, e.counter);
        } else if (e?.type === 'skill') {
            if (e.skill.kind === 'support') { add(e.actor.uid, 'support'); continue; }
            if (e.results.map(r => blow(e.actor, r.target, r, false)).some(Boolean)) add(e.actor.uid, 'attack');
            for (const r of e.results) blow(r.target, e.actor, r.counter);
        } else if (e?.type === 'phase' && e.phase === 'player') {
            for (const u of alive(b)) add(u.uid, 'turn');
        }
    }
}

/**
 * 结算一批战斗事件带来的变化。
 * @returns {{unit:object, gauge:object}[]} 这次刚刚蓄满的变量
 */
export function applyGauges(b, events, profile) {
    syncGauges(b, profile);
    const before = new Map(b.units.flatMap(u => (u.gauges || []).map(g => [g, g.value])));
    if (!before.size) return [];
    scan(b, events, (id, key) => {
        const u = getUnit(b, id);
        if (u?.hp > 0) for (const g of u.gauges || []) g.value = Math.max(0, Math.min(g.max, g.value + (g.gains[key] || 0)));
    });
    return b.units.flatMap(u => (u.gauges || []).filter(g => g.value >= g.max && before.get(g) < g.max).map(gauge => ({ unit: u, gauge })));
}

/** 删除变量，同时去掉技能上的消耗 */
export function removeGauge(profile, g) {
    profile.gauges.splice(profile.gauges.indexOf(g), 1);
    for (const u of profile.units) for (const s of u.skills || []) if (s.cost?.gauge === g.id) delete s.cost;
}
