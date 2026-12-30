// 自定义变量：奥义条、MP 等，由玩家定义并指定给小队里的角色；AI 控制的单位没有。
// 定义存在资料卡（profile.gauges），数值存在战场单位上（u.gauges），撤销 / 回溯会一并恢复；每场战斗重新开始。
// 技能的消耗写在 skill.cost = { gauge, amount }，扣除与可用判定见 engine.js 的 gaugeCost。
import { alive, getUnit, isFoe, gaugeCost } from './engine.js';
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

/** 数值所处的阶段：玩家可以为每个阶段写一句描写，留空时用 word */
export const GAUGE_LEVELS = {
    full: { name: '满', word: '已满' },
    high: { name: '有余（30% 以上）', word: '还有余裕' },
    low: { name: '偏低（不足 30%）', word: '所剩不多' },
    empty: { name: '空', word: '空空如也' },
};
const levelOf = g => g.value >= g.max ? 'full' : g.value <= 0 ? 'empty' : g.value / g.max >= 0.3 ? 'high' : 'low';

/** 当前阶段的描写，例如「法力所剩不多」 */
export function gaugeWord(g) {
    const k = levelOf(g);
    // 从 0 积攒的变量，低的时候是「才积攒了一点」而不是「所剩不多」
    return g.levels?.[k] || (g.start === 'zero' && k !== 'full' ? { high: '积攒了不少', low: '才积攒了一点', empty: '还没有积攒' }[k] : GAUGE_LEVELS[k].word);
}

export const GAUGE_PRESETS = {
    burst: { name: '奥义条', icon: '🔥', color: '#e8833a', max: 100, start: 'zero', gains: { attack: 20, attacked: 10, kill: 20 }, desc: '战斗中积攒的气势，蓄满后可以施展奥义。',
        hint: '用神态与气势的变化表现，没有蓄满时不要写出施展奥义。', levels: { full: '气势达到顶点', high: '气势正在高涨', low: '刚开始积攒气势', empty: '气势还没有积攒起来' } },
    mp: { name: 'MP', icon: '💧', color: '#3f7fd6', max: 100, start: 'full', gains: { turn: 10 }, desc: '施展法术消耗的魔力。',
        hint: '施法时写出魔力的流动与消耗；法力不足后不要再额外写出施法。', levels: { full: '法力充盈', high: '法力尚可', low: '法力所剩不多，施法开始吃力', empty: '法力耗尽，面色苍白' } },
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
    // 没写时不保留字段，已有角色卡的指纹不变
    g.hint = String(g.hint || '').trim();
    if (!g.hint) delete g.hint;
    g.levels = Object.fromEntries(Object.keys(GAUGE_LEVELS).map(k => [k, String(g.levels?.[k] || '').trim()]).filter(([, v]) => v));
    if (!Object.keys(g.levels).length) delete g.levels;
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
            return { id: g.id, name: g.name, icon: g.icon, color: g.color, desc: g.desc, ...(g.hint ? { hint: g.hint } : {}), ...(g.levels ? { levels: { ...g.levels } } : {}), start: g.start, max: g.max, gains: { ...g.gains }, value: Math.min(g.max, old?.value ?? (g.start === 'full' ? g.max : 0)) };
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

/** 写给 AI 的变量状态，不含数值；没有启用变量的角色时为空 */
export function gaugeNotes(b) {
    const lines = [], hints = new Map();
    for (const u of b.units ? alive(b) : []) for (const g of u.gauges || []) {
        const short = u.skills.filter(s => { const c = gaugeCost(u, s); return c?.gauge === g && g.value < c.amount; }).map(s => `【${s.name}】`).join('');
        lines.push(`${u.name}的${g.name}：${gaugeWord(g)}${short ? `；目前不足以施展${short}` : ''}`);
        if (g.hint) hints.set(g.id, `${g.name}的写法：${g.hint}`);
    }
    return [...lines, ...hints.values()];
}

/** 道具对变量的影响，例如「MP +50」；gauges 为资料卡里的变量 */
export const itemGaugeLabels = (item, gauges = []) => (item.gauges || []).flatMap(c => {
    const g = gauges.find(x => x.id === c.gauge);
    return g ? [`${g.name} ${c.value > 0 ? '+' : ''}${c.value}`] : [];
});

/** 道具会让这个单位的变量怎样变化（不修改），没有变化的不列出 */
export const itemGaugeChanges = (item, u) => (item.gauges || []).flatMap(c => {
    const gauge = u.gauges?.find(g => g.id === c.gauge);
    const to = gauge && Math.max(0, Math.min(gauge.max, gauge.value + c.value));
    return gauge && to !== gauge.value ? [{ gauge, from: gauge.value, to }] : [];
});

/** 删除变量，同时去掉技能上的消耗与道具上的影响 */
export function removeGauge(profile, g) {
    profile.gauges.splice(profile.gauges.indexOf(g), 1);
    for (const u of profile.units) for (const s of u.skills || []) if (s.cost?.gauge === g.id) delete s.cost;
    for (const i of profile.items || []) {
        if (i.gauges) i.gauges = i.gauges.filter(c => c.gauge !== g.id);
        if (!i.gauges?.length) delete i.gauges;
    }
}
