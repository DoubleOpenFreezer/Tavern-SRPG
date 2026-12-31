// 自定义变量：奥义条、MP 等，由玩家定义并指定给小队里的角色；AI 控制的单位没有。
// 定义存在资料卡（profile.gauges），数值存在战场单位上（u.gauges），撤销 / 回溯会一并恢复；每场战斗重新开始。
// 技能的消耗写在 skill.cost = { gauge, amount }，扣除与可用判定见 engine.js 的 gaugeCost。
import { alive, getUnit, isFoe, gaugeCost, gaugeChanges, gaugeMet, gaugeEffects, GAUGE_EFFECTS, traitSummary, normalizeSkill, specialOwners } from './engine.js';
import { isLocked, mapSkills } from './kit.js';
import { inSquad } from './growth.js';
import { uid, makeSkill } from './defaults.js';

export const GAUGE_START = { zero: '从 0 开始', full: '一开始就是满的' };
/** 可以同时使用，分别计算。opt：为 0 时不保留字段，已有角色卡的指纹不变 */
export const GAUGE_TRIGGERS = {
    attack: { name: '攻击敌人', help: '普通攻击、伤害技能或反击；没打中也算，范围技能算一次' },
    hit: { name: '命中敌人', help: '打中才算，范围技能算一次', opt: true },
    attacked: { name: '被敌人攻击', help: '只要被攻击就算，没被打中、没受伤也算' },
    hurt: { name: '被攻击并受伤', help: '真正损失 HP 才算；未命中、被临时HP全部挡下都不算', opt: true },
    hurtPct: { name: '每损失 10% HP', help: '被攻击时按伤势计算：填 10 时，损失最大HP 的 25% 变化 25', opt: true },
    dodge: { name: '躲开攻击', help: '敌人的攻击没有打中', opt: true },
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

// ---------------------------------------------------------------- 增益
// g.buffs = [{ type, value, mode, at, flat }]：按变量当前的数值给主人提供常驻效果，数值变化时立即改变；计算见 engine.js 的 gaugeEffects。

export const BUFF_MODES = { scale: '按比例，满时达到', step: '每多少点', gte: '不低于', lte: '不高于' };

function normalizeBuff(e, { max }) {
    const d = GAUGE_EFFECTS[e.type], mode = Object.hasOwn(BUFF_MODES, e.mode) ? e.mode : 'scale';
    return {
        type: e.type, value: int(e.value, d.value, 0, 99999), mode,
        ...(mode === 'scale' ? {} : { at: int(e.at, mode === 'step' ? Math.ceil(max / 10) : Math.round(max / 2), mode === 'step' ? 1 : 0, max) }),
        ...(d.stat && !d.flat && e.flat ? { flat: true } : {}),
    };
}

/** 「满时 ATK+30%（按比例）、不低于 50 时 MOV+1格」 */
export const buffSummary = g => (g.buffs || []).map(e => {
    const what = traitSummary({ effects: [e] });
    return e.mode === 'scale' ? `满时 ${what}（按比例）` : e.mode === 'step' ? `每 ${e.at} 点 ${what}` : `${BUFF_MODES[e.mode]} ${e.at} 时 ${what}`;
}).join('、');

/** 变量此刻提供的效果，例如「ATK+15%」；没有时为空 */
export const gaugeBuffText = g => traitSummary({ effects: gaugeEffects({ gauges: [g] }) });

/** 写进描写的说法，不含数值 */
const buffWords = g => [...new Set(gaugeEffects({ gauges: [g] }).map(e => e.type.startsWith('regen') ? '生命逐渐恢复' : GAUGE_EFFECTS[e.type].name))].join('、');

// ---------------------------------------------------------------- 特殊行动
// g.specials = [{ id, who, at, value, after, units, skill }]：变量到达条件时，自己 / 敌人 / 友军可以使用 skill。
// after 只用于 who＝self（使用后自己的变量增减）；敌人和友军用技能的「影响变量」skill.gauges 改变目标的变量。
// 开战时加到场上单位的技能里（skill.special），条件判定、优先级与使用后的变化见 engine.js 的「特殊行动」。

export const SPECIAL_WHO = { self: '自己', enemy: '敌人', ally: '友军' };
export const SPECIAL_AT = { full: '满了', empty: '归零', gte: '不低于', lte: '不高于' };

/** 「MP归零」「怒气不低于 50」 */
export const specialWhen = (name, s) => `${name}${SPECIAL_AT[s.at]}${s.at === 'gte' || s.at === 'lte' ? ` ${s.value}` : ''}`;

/** 写进描写的条件，不含数值：「MP归零」「怒气已满」 */
export const specialWord = sp => `${sp.name}${{ full: '已满', empty: '归零', gte: '高涨', lte: '低落' }[sp.at]}`;

export const SPECIAL_PRESETS = {
    self: { label: '自己的杀招', make: g => ({ who: 'self', at: 'full', after: -g.max, skill: { name: '杀招', kind: 'physical', power: 300, desc: '' } }) },
    enemy: { label: '敌人的特殊攻击', make: g => ({ who: 'enemy', at: 'empty', skill: { name: '破绽强袭', kind: 'physical', power: 250, noCounter: true, gauges: [{ gauge: g.id, value: Math.ceil(g.max * 0.3) }], desc: '' } }) },
    ally: { label: '友军的支援', make: g => ({ who: 'ally', at: 'empty', skill: { name: '支援', gauges: [{ gauge: g.id, value: Math.ceil(g.max / 2) }], kind: 'support', target: 'ally', rangeMin: 1, rangeMax: 2, cooldown: 3, desc: '' } }) },
};

function normalizeSpecial(s, { id: gauge, max }) {
    const who = Object.hasOwn(SPECIAL_WHO, s.who) ? s.who : 'enemy', at = Object.hasOwn(SPECIAL_AT, s.at) ? s.at : 'empty';
    const skill = normalizeSkill({ ...makeSkill(), ...s.skill });
    delete skill.learn; delete skill.early;
    delete skill.cost; // 自己的变量由 after 决定
    let after = int(s.after, 0, -9999, 9999);
    if (who !== 'self') {
        if (after && !skill.gauges?.some(c => c.gauge === gauge)) skill.gauges = [...(skill.gauges || []), { gauge, value: after }];
        after = 0;
    }
    return {
        id: s.id || uid('sp'), who, at, value: at === 'gte' || at === 'lte' ? int(s.value, Math.round(max / 2), 0, max) : 0, after,
        units: who === 'self' || !Array.isArray(s.units) ? [] : [...new Set(s.units.filter(x => typeof x === 'string'))], skill,
    };
}

export const makeSpecial = (g, preset = 'enemy') => normalizeSpecial(SPECIAL_PRESETS[preset].make(g), g);

/** 一个单位应有的特殊行动。who＝友军时包括其他我方角色；units 为空表示不限单位 */
function specialsFor(b, u, gauges) {
    if (u.object || !gauges.length) return [];
    const has = (v, g) => v.gauges?.some(x => x.id === g.id);
    return gauges.flatMap(g => g.specials.filter(s => (s.who === 'self' ? has(u, g)
        : (!s.units.length || s.units.includes(u.defId)) && b.units.some(v => v !== u && has(v, g) && isFoe(v, u) === (s.who === 'enemy'))))
        .map(s => ({ ...normalizeSkill(structuredClone(s.skill)), id: s.id, special: { gauge: g.id, name: g.name, who: s.who, at: s.at, value: s.value, after: s.after } })));
}

/** 战场上的技能记下所影响变量的名字，说明文字要用；返回是否有变化 */
function nameChanges(sk, names) {
    let changed = false;
    for (const c of sk.gauges || []) if (c.name !== names.get(c.gauge)) { c.name = names.get(c.gauge); changed = true; }
    return changed;
}

/** 更新一个单位的特殊行动，保留冷却与剩余次数；排在最前面 */
function syncSpecials(b, u, gauges, names) {
    const old = (u.skills || []).filter(s => s.special);
    const next = specialsFor(b, u, gauges).map(s => {
        nameChanges(s, names);
        const o = old.find(x => x.id === s.id), uses = Number(s.uses) || 0;
        return { ...s, usesLeft: o && o.uses === s.uses ? o.usesLeft : uses, cdLeft: Math.min(o?.cdLeft || 0, Number(s.cooldown) || 1) };
    });
    if (JSON.stringify(old) === JSON.stringify(next)) return false;
    u.skills = [...next, ...u.skills.filter(s => !s.special)];
    return true;
}

export const GAUGE_PRESETS = {
    burst: { name: '奥义条', icon: '🔥', color: '#e8833a', max: 100, start: 'zero', gains: { attack: 20, attacked: 10, kill: 20 }, desc: '战斗中积攒的气势，蓄满后可以施展奥义。',
        hint: '用神态与气势的变化表现，没有蓄满时不要写出施展奥义。', levels: { full: '气势达到顶点', high: '气势正在高涨', low: '刚开始积攒气势', empty: '气势还没有积攒起来' } },
    rage: { name: '怒气', icon: '💢', color: '#d6453f', max: 100, start: 'zero', gains: { attack: 15, hurt: 20, kill: 10 }, desc: '战斗中累积的怒火：留着能提高攻击力，也可以一口气用掉，施展杀招。',
        hint: '怒气越高，攻势越猛烈；施展杀招后怒火平息。', levels: { full: '怒火达到顶点', high: '怒火中烧', low: '开始动怒', empty: '心情平静' },
        buffs: [{ type: 'atk_up', value: 30, mode: 'scale' }], specials: [SPECIAL_PRESETS.self.make({ max: 100 })] },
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
    g.gains = Object.fromEntries(Object.entries(GAUGE_TRIGGERS).map(([k, t]) => [k, int(g.gains?.[k], 0, -9999, 9999), t.opt]).filter(([, v, opt]) => v || !opt));
    // 没写时不保留字段，已有角色卡的指纹不变
    g.hint = String(g.hint || '').trim();
    if (!g.hint) delete g.hint;
    g.levels = Object.fromEntries(Object.keys(GAUGE_LEVELS).map(k => [k, String(g.levels?.[k] || '').trim()]).filter(([, v]) => v));
    if (!Object.keys(g.levels).length) delete g.levels;
    g.buffs = (Array.isArray(g.buffs) ? g.buffs : []).filter(e => e && Object.hasOwn(GAUGE_EFFECTS, e.type)).map(e => normalizeBuff(e, g));
    if (!g.buffs.length) delete g.buffs;
    g.specials = (Array.isArray(g.specials) ? g.specials : []).filter(s => s && typeof s === 'object').map(s => normalizeSpecial(s, g));
    if (!g.specials.length) delete g.specials;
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
            return { id: g.id, name: g.name, icon: g.icon, color: g.color, desc: g.desc, ...(g.hint ? { hint: g.hint } : {}), ...(g.levels ? { levels: { ...g.levels } } : {}), start: g.start, max: g.max, gains: { ...g.gains }, ...(g.buffs ? { buffs: structuredClone(g.buffs) } : {}), value: Math.min(g.max, old?.value ?? (g.start === 'full' ? g.max : 0)) };
        });
        if (JSON.stringify(u.gauges) === JSON.stringify(next)) continue;
        if (next.length) u.gauges = next; else delete u.gauges;
        changed = true;
    }
    const special = (profile.gauges || []).filter(g => g.specials?.length), names = new Map((profile.gauges || []).map(g => [g.id, g.name]));
    for (const u of b.units) {
        if (syncSpecials(b, u, special, names)) changed = true;
        for (const s of u.skills || []) if (nameChanges(s, names)) changed = true;
    }
    return changed;
}

/** 从战斗事件里找出变量变化的时机：add(uid, 时机, 不再变化的变量, 倍数)。这一击已经直接改变的变量，不再计算「受到攻击」 */
function scan(b, events, add) {
    const blow = (attacker, defender, r, count = true) => {
        if (!r || !isFoe(attacker, defender)) return false;
        const landed = !(r.missed || r.hit === false);
        if (count) { add(attacker.uid, 'attack'); if (landed) add(attacker.uid, 'hit'); }
        add(defender.uid, 'attacked', r.gauges);
        if (!landed) add(defender.uid, 'dodge', r.gauges);
        // 实际损失的 HP：不含临时HP挡下的部分；技能附带的治疗不影响
        const lost = Math.min(r.hpBefore, (r.damage || 0) - (r.absorbed || 0)), maxHp = getUnit(b, defender.uid)?.maxHp;
        if (landed && lost > 0) {
            add(defender.uid, 'hurt', r.gauges);
            if (maxHp) add(defender.uid, 'hurtPct', r.gauges, lost / maxHp * 10);
        }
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
            const foes = e.results.filter(r => blow(e.actor, r.target, r, false));
            if (foes.length) add(e.actor.uid, 'attack');
            if (foes.some(r => !r.missed)) add(e.actor.uid, 'hit');
            for (const r of e.results) blow(r.target, e.actor, r.counter);
        } else if (e?.type === 'phase' && e.phase === 'player') {
            for (const u of alive(b)) add(u.uid, 'turn');
        }
    }
}

const counted = new WeakSet(); // 已经结算过的事件

/**
 * 结算一批战斗事件带来的变化。
 * AI 回合中每个单位行动后就结算一次，让后面的单位能用上特殊行动；同一个事件只计一次，回合结束时可以再传入整批。
 * @returns {{unit:object, gauge:object, full:boolean, specials:object[]}[]} 这次刚刚蓄满，或刚刚能使用特殊行动的变量
 */
export function applyGauges(b, events, profile) {
    events = events.filter(e => e && !counted.has(e));
    events.forEach(e => counted.add(e));
    syncGauges(b, profile);
    const before = new Map(b.units.flatMap(u => (u.gauges || []).map(g => [g, g.value])));
    if (!before.size) return [];
    scan(b, events, (id, key, done, times = 1) => {
        const u = getUnit(b, id);
        if (u?.hp > 0) for (const g of u.gauges || []) if (!done?.some(c => c.id === g.id)) g.value = Math.max(0, Math.min(g.max, g.value + Math.round((g.gains[key] || 0) * times)));
    });
    const defs = new Map((profile.gauges || []).map(g => [g.id, g]));
    // 使用特殊行动时已经改过变量（在 doSkill 里），这里只看结算前后的差别
    return b.units.flatMap(u => (u.gauges || []).map(gauge => {
        const was = { ...gauge, value: before.get(gauge) };
        const full = gauge.value >= gauge.max && was.value < gauge.max;
        const specials = u.hp > 0 ? (defs.get(gauge.id)?.specials || []).filter(s => gaugeMet(s, gauge) && !gaugeMet(s, was)) : [];
        return { unit: u, gauge, full, specials };
    }).filter(n => n.full || n.specials.length));
}

/** 「主角的MP归零：敌人可以使用【破魔重击】」 */
export function gaugeNotice({ unit, gauge, specials }) {
    const by = Object.keys(SPECIAL_WHO).map(w => [w, specials.filter(s => s.who === w)]).filter(([, l]) => l.length)
        .map(([w, l]) => `${SPECIAL_WHO[w]}可以使用${l.map(s => `【${s.skill.name}】`).join('')}`);
    return `${unit.name}的${specials.length ? specialWhen(gauge.name, specials[0]) : `${gauge.name}已满`}${by.length ? `：${by.join('，')}` : ''}`;
}

/** 技能列表里要显示的技能：敌人与友军的特殊行动只在能用时列出 */
export const shownSkills = (b, u) => (u.skills || []).filter(s => !s.special || s.special.who === 'self' || specialOwners(b, u, s).length);

/** 写给 AI 的变量状态，不含数值；没有启用变量的角色时为空 */
export function gaugeNotes(b) {
    const lines = [], hints = new Map();
    for (const u of b.units ? alive(b) : []) for (const g of u.gauges || []) {
        const short = u.skills.filter(s => { const c = gaugeCost(u, s); return c?.gauge === g && g.value < c.amount && !isLocked(u, s); }).map(s => `【${s.name}】`).join('');
        const buffs = buffWords(g);
        lines.push(`${u.name}的${g.name}：${gaugeWord(g)}${buffs ? `，因此${buffs}` : ''}${short ? `；目前不足以施展${short}` : ''}`);
        // 只提醒敌我都已经具备条件，是否出手以战斗结算为准
        const foe = b.units.flatMap(v => v.hp > 0 ? v.skills.filter(s => !isLocked(v, s) && s.special?.who === 'enemy' && s.special.gauge === g.id && isFoe(u, v) && gaugeMet(s.special, g)).map(s => s.name) : []);
        const mine = u.skills.filter(s => !isLocked(u, s) && s.special?.who === 'self' && s.special.gauge === g.id && gaugeMet(s.special, g)).map(s => s.name);
        if (mine.length) lines.push(`${u.name}已经蓄势待发，随时能施展${mine.map(n => `【${n}】`).join('')}（还没有施展，不要提前写出）`);
        if (foe.length) lines.push(`${u.name}此时露出破绽，敌人有机会使出${[...new Set(foe)].map(n => `【${n}】`).join('')}（还没有使出，不要提前写出）`);
        if (g.hint) hints.set(g.id, `${g.name}的写法：${g.hint}`);
    }
    return [...lines, ...hints.values()];
}

/** 道具对变量的影响，例如「MP +50」；gauges 为资料卡里的变量 */
export const itemGaugeLabels = (item, gauges = []) => (item.gauges || []).flatMap(c => {
    const g = gauges.find(x => x.id === c.gauge);
    return g ? [`${g.name} ${c.value > 0 ? '+' : ''}${c.value}`] : [];
});

export const itemGaugeChanges = (item, u) => gaugeChanges(item.gauges, u);

/** 删除变量，同时去掉技能上的消耗，以及技能与道具上的影响 */
export function removeGauge(profile, g) {
    profile.gauges.splice(profile.gauges.indexOf(g), 1);
    const own = [...profile.units.flatMap(u => u.skills || []), ...profile.maps.flatMap(mapSkills)];
    for (const s of own) if (s.cost?.gauge === g.id) delete s.cost;
    const skills = [...own, ...profile.gauges.flatMap(x => (x.specials || []).map(s => s.skill))];
    for (const i of [...profile.items || [], ...skills]) {
        if (i.gauges) i.gauges = i.gauges.filter(c => c.gauge !== g.id);
        if (!i.gauges?.length) delete i.gauges;
    }
}
