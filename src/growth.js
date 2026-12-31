// 数值成长（纯逻辑）：战斗中按时机获得经验、升级；结束战斗时写回资料卡。
// 战斗中的经验与升级全部记在战场对象上（b.growth），所以撤销、回溯、取消回合都会一并恢复；资料卡只在结束战斗时修改一次。
import { alive, getUnit, isFoe, team } from './engine.js';

/** 会成长的属性 */
export const GROWTH_STATS = { hp: 'HP', atk: 'ATK', matk: 'MATK', def: 'DEF', mdef: 'MDEF', agi: 'AGI' };

/** 获得经验的时机：默认经验值、是否默认开启 */
export const XP_TRIGGERS = {
    kill: { label: '击败敌人', xp: 30, on: true, help: '每击败一个敌方单位（含反击、范围技能，也包括敌方建筑）；中毒和地形造成的击败不计' },
    hit: { label: '攻击命中', xp: 10, on: false, help: '普通攻击、反击或伤害技能对敌人造成伤害；范围技能每次释放只计一次' },
    support: { label: '使用辅助技能', xp: 10, on: false, help: '释放治疗、增益、减益等辅助技能并生效，适合治疗者' },
    guard: { label: '承受攻击并存活', xp: 5, on: false, help: '被敌人攻击（含被闪避的攻击）后仍然存活，适合前排' },
    turn: { label: '每经过一回合', xp: 5, on: false, help: '每个新回合开始时仍在场' },
    victory: { label: '战斗胜利', xp: 50, on: true, help: '胜利时仍在场的角色获得' },
    defeat: { label: '战斗失败', xp: 20, on: false, help: '参战的角色获得，已倒下的也算' },
};

/**
 * 侧重点：成长倍率 100% 时每级提高的属性（小数会累积，满 1 才提高）。
 * 防御提高得慢一些：攻防同步增长时，减伤会抵消攻击的提升，等级越高打得越久。
 */
export const GROWTH_FOCUS = {
    balanced: { label: '均衡', gains: { hp: 100, atk: 35, matk: 35, def: 15, mdef: 15, agi: 0.3 } },
    power: { label: '力量（物理攻击）', gains: { hp: 100, atk: 60, matk: 5, def: 15, mdef: 6, agi: 0.3 } },
    magic: { label: '魔力（魔法攻击）', gains: { hp: 60, atk: 5, matk: 60, def: 6, mdef: 21, agi: 0.3 } },
    guard: { label: '坚守（生命与防御）', gains: { hp: 160, atk: 25, matk: 5, def: 30, mdef: 18, agi: 0.1 } },
    speed: { label: '敏捷（命中与闪避）', gains: { hp: 70, atk: 40, matk: 10, def: 9, mdef: 9, agi: 0.8 } },
    custom: { label: '自定义', gains: null },
};

const KEYS = Object.keys(GROWTH_STATS);
const num = (v, d, min, max) => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? d : Math.max(min, Math.min(max, n)); };
const int = (...a) => Math.floor(num(...a));
const round3 = n => Math.round(n * 1000) / 1000;
const statMap = (src, d = 0, min = 0) => Object.fromEntries(KEYS.map(k => [k, round3(num(src?.[k], typeof d === 'object' ? d[k] : d, min, 99999))]));

/** 补齐并校正一个单位的成长设置（u.growth 可以为空） */
export function growthConfig(g) {
    g = g && typeof g === 'object' ? g : {};
    return {
        enabled: !!g.enabled,
        level: int(g.level, 1, 1, 999),
        xp: int(g.xp, 0, 0, 9999999),
        maxLevel: int(g.maxLevel, 20, 1, 999),
        baseXp: int(g.baseXp, 100, 1, 999999), // Lv.1 → Lv.2 所需经验
        stepXp: int(g.stepXp, 20, 0, 999999), // 之后每级多需要多少
        xpRate: num(g.xpRate, 100, 0, 10000), // 经验倍率 %
        rate: num(g.rate, 100, 0, 10000), // 成长倍率 %：每级提高的属性
        focus: Object.hasOwn(GROWTH_FOCUS, g.focus) ? g.focus : 'balanced',
        custom: statMap(g.custom, GROWTH_FOCUS.balanced.gains),
        triggers: Object.fromEntries(Object.entries(XP_TRIGGERS).map(([k, d]) => {
            const t = g.triggers?.[k];
            return [k, { on: t?.on == null ? d.on : !!t.on, xp: int(t?.xp, d.xp, 0, 99999) }];
        })),
        carry: statMap(g.carry), // 尚未满 1 的小数部分
        gained: statMap(g.gained), // 升级累计提高的属性，用于重置
    };
}

/** 能否编入小队：我方 / 友军的角色 */
export function canJoinSquad(def) {
    return !!def && def.kind !== 'object' && def.side !== 'enemy';
}

/** 小队成员：属于玩家的角色。只有小队成员能成长，其他友军和可操作角色不能 */
export const inSquad = def => canJoinSquad(def) && !!def.squad;

export const isGrowing = def => inSquad(def) && !!def.growth?.enabled;

export function xpToNext(cfg, level) {
    return cfg.baseXp + cfg.stepXp * (level - 1);
}

/** 每级提高的属性（已计入成长倍率） */
export function gainsPerLevel(cfg) {
    const base = GROWTH_FOCUS[cfg.focus].gains || cfg.custom;
    return Object.fromEntries(KEYS.map(k => [k, round3(base[k] * cfg.rate / 100)]));
}

/** 升一级：返回整数的属性提升与新的小数累积 */
function levelGain(cfg, carry) {
    const per = gainsPerLevel(cfg), gain = {}, next = {};
    for (const k of KEYS) {
        const total = round3((carry[k] || 0) + per[k]);
        gain[k] = Math.floor(total);
        next[k] = round3(total - gain[k]);
    }
    return { gain, carry: next };
}

/** 用 st.xp 连续升级（直接修改 level / xp / carry），返回这几级合计提高的属性 */
function climb(cfg, st, max, onLevel) {
    const gain = addInto({}, {});
    while (st.level < max && st.xp >= xpToNext(cfg, st.level)) {
        st.xp -= xpToNext(cfg, st.level);
        st.level += 1;
        const r = levelGain(cfg, st.carry);
        st.carry = r.carry; addInto(gain, r.gain); onLevel?.(r.gain);
    }
    if (st.level >= max) st.xp = 0;
    return gain;
}

/**
 * 战斗外直接给资料卡里的角色加经验（计入经验倍率）并升级。
 * @returns {{got:number, from:number, to:number, gain:object, learned:string[]}}
 */
export function giveXp(def, xp) {
    if (!isGrowing(def)) throw new Error('只有小队中开启了成长的角色能获得经验');
    const cfg = growthConfig(def.growth), from = cfg.level;
    if (from >= cfg.maxLevel) throw new Error(`${def.name}已满级`);
    const got = Math.round(Math.max(0, Number(xp) || 0) * cfg.xpRate / 100);
    if (!got) throw new Error(`${def.name}的经验倍率为 0，无法获得经验`);
    cfg.xp += got;
    const gain = climb(cfg, cfg, cfg.maxLevel);
    addInto(def, gain); addInto(cfg.gained, gain);
    def.growth = cfg;
    return { got, from, to: cfg.level, gain, learned: learnedBetween(def, from, cfg.level) };
}

function addInto(target, gain) {
    for (const k of KEYS) target[k] = (Number(target[k]) || 0) + (gain[k] || 0);
    return target;
}

/** 预计升到某级时的属性 */
export function projectStats(def, toLevel, cfg = growthConfig(def.growth)) {
    const stats = addInto({}, def);
    let carry = cfg.carry;
    for (let lv = cfg.level; lv < toLevel; lv++) {
        const r = levelGain(cfg, carry);
        carry = r.carry; addInto(stats, r.gain);
    }
    return stats;
}

// ---------------------------------------------------------------- 秘药：战斗外道具直接提高数值，与等级无关
// 实际改变了多少累计在 def.boosts，用于显示和撤回；没有时不保留字段。

/** 道具可以永久改变的数值与下限 */
export const BOOST_STATS = { ...GROWTH_STATS, mov: 'MOV', tough: '韧性', vision: '视野' };
const BOOST_BASE = { tough: 2, vision: 4 };
const boostMin = k => k === 'hp' ? 1 : 0;
const boostBase = (def, k) => Number(def[k] ?? BOOST_BASE[k]) || 0;

/** 只留下有效的非零整数；都没有时为 null */
export function cleanBoosts(src) {
    const out = {};
    for (const k of Object.keys(BOOST_STATS)) {
        const v = Math.trunc(num(src?.[k], 0, -99999, 99999));
        if (v) out[k] = v;
    }
    return Object.keys(out).length ? out : null;
}

/** 「HP+100 MOV+1 DEF-5」 */
export const boostText = src => Object.entries(BOOST_STATS).filter(([k]) => src?.[k]).map(([k, label]) => `${label}${src[k] > 0 ? '+' : ''}${src[k]}`).join(' ');

function shiftStats(def, stats) {
    const got = {};
    for (const [k, v] of Object.entries(cleanBoosts(stats) || {})) {
        const now = boostBase(def, k), next = Math.max(boostMin(k), now + v);
        if (next !== now) { def[k] = next; got[k] = next - now; }
    }
    return cleanBoosts(got);
}

function setBoosts(def, boosts) {
    const b = cleanBoosts(boosts);
    if (b) def.boosts = b; else delete def.boosts;
}

const sumBoosts = (a, b, sign = 1) => Object.fromEntries(Object.keys(BOOST_STATS).map(k => [k, (a?.[k] || 0) + sign * (b?.[k] || 0)]));

/** 永久改变小队角色的数值；返回实际的变化，已到下限而没有变化时为 null */
export function giveStats(def, stats) {
    if (!inSquad(def)) throw new Error('只能对小队里的角色使用');
    const got = shiftStats(def, stats);
    if (got) setBoosts(def, sumBoosts(def.boosts, got));
    return got;
}

/** 撤回道具累计改变的数值 */
export function removeBoosts(def) {
    shiftStats(def, sumBoosts(null, def.boosts, -1));
    delete def.boosts;
}

// ---------------------------------------------------------------- 关卡等级：不在小队里的角色按地图设定的等级提高属性
// 地图 map.levels = { enemy, ally } 是默认值，放置的单位与增援波次可以用 level 单独指定；都没有时使用资料卡的数值。

/** 能否用关卡设定等级：小队成员的等级来自成长，建筑没有等级 */
export const canSetLevel = def => !!def && def.kind !== 'object' && !inSquad(def);

export const cleanLevel = v => int(v, 0, 0, 999);

/** 敌人的默认成长倍率 %：敌人的基础属性通常比主角低，每级提高同样多会让同等级的敌人越来越难打 */
export const ENEMY_RATE = 80;

/** 每级提高多少：没有设置过时按攻击类型决定侧重点。cfg.level 是资料卡数值对应的等级 */
export const levelConfig = def => growthConfig(def.growth || { focus: def.atkType === 'magical' ? 'magic' : 'balanced', rate: def.side === 'enemy' ? ENEMY_RATE : 100 });

/** 某个单位在关卡中的等级；0＝没有设定。own 为放置处或增援波次单独指定的等级 */
export function mapLevel(levels, def, own = 0) {
    const n = canSetLevel(def) ? cleanLevel(own) || cleanLevel(levels?.[def.side]) : 0;
    return n && Math.max(n, levelConfig(def).level);
}

/** 该等级比资料卡数值多出的属性 */
export function levelBonus(def, level) {
    if (!level || !canSetLevel(def)) return addInto({}, {});
    const to = projectStats(def, level, levelConfig(def));
    return Object.fromEntries(KEYS.map(k => [k, to[k] - (Number(def[k]) || 0)]));
}

/** 按关卡等级提高属性后的单位资料；没有设定等级时原样返回 */
export function atLevel(def, level) {
    return level ? { ...def, ...addInto(levelBonus(def, level), def), level } : def;
}

/** 棋子的等级：小队成员看成长，其他单位看关卡设定；没有时为 0 */
export const levelOf = (b, u) => growthOf(b, u)?.level || u?.level || 0;

/** 「HP+100 ATK+35」 */
export function gainText(gain) {
    return KEYS.filter(k => gain?.[k]).map(k => `${GROWTH_STATS[k]}+${gain[k]}`).join(' ');
}

// ---------------------------------------------------------------- 按等级学会技能
// skill.learn：几级学会（没有＝一开始就会）；skill.early：玩家提前解锁，属于自己的进度，不写进角色卡。
// 战斗中还没学会的技能放在 u.unlearned，学会后移到 u.skills。

/** 资料卡里的等级：小队成员看成长，其他单位看关卡等级（没有设定时为资料卡数值对应的等级） */
export const skillLevel = def => cleanLevel(def?.level) || (canSetLevel(def) ? levelConfig(def).level : growthConfig(def?.growth).level);
export const knows = (sk, level) => !!sk.early || !(sk.learn > level);
/** 资料卡里的单位现在会的技能 */
export const knownSkills = def => (def.skills || []).filter(s => knows(s, skillLevel(def)));
/** 从 from 级升到 to 级时学会的技能名 */
export const learnedBetween = (def, from, to) => (def?.skills || []).filter(s => !knows(s, from) && knows(s, to)).map(s => s.name);
export const learnText = names => names?.length ? `学会${names.map(n => `【${n}】`).join('')}` : '';

/** 场上单位学会到了等级的技能，返回技能名 */
export function learnReady(u, ready) {
    const got = (u.unlearned || []).filter(ready);
    if (!got.length) return [];
    u.skills = [...(u.skills || []), ...got];
    u.unlearned = u.unlearned.filter(s => !got.includes(s));
    if (!u.unlearned.length) delete u.unlearned;
    return got.map(s => s.name);
}

/** 资料卡里提前解锁或改了等级的技能，立刻同步到场上；返回是否有变化。只增加，收回要到下一场才生效 */
export function syncLearned(b, defs) {
    let changed = false;
    const byId = new Map((defs || []).map(d => [d.id, d]));
    for (const u of b.units || []) {
        const def = u.unlearned && byId.get(u.defId);
        if (def && learnReady(u, s => knows(def.skills?.find(x => x.id === s.id) || s, levelOf(b, u) || skillLevel(def))).length) changed = true;
    }
    return changed;
}

// ---------------------------------------------------------------- 战斗中

function freshState(cfg) {
    return {
        level: cfg.level, xp: cfg.xp, carry: { ...cfg.carry }, max: cfg.maxLevel, need: xpToNext(cfg, cfg.level),
        earned: 0, levels: [], // levels：本场每次升级的属性提升
        start: { level: cfg.level, xp: cfg.xp, carry: { ...cfg.carry } },
    };
}

/**
 * 为场上开启成长的单位建立战斗内的成长记录；还没获得经验的记录随资料卡更新。
 * @returns {boolean} 是否有变化
 */
export function syncGrowth(b, defs) {
    let changed = false;
    const seen = new Set((b.units || []).map(u => u.defId));
    for (const def of defs || []) {
        if (!seen.has(def.id)) continue;
        const old = b.growth?.[def.id];
        if (old?.earned) continue;
        const next = isGrowing(def) ? freshState(growthConfig(def.growth)) : null;
        if (JSON.stringify(old ?? null) === JSON.stringify(next)) continue;
        b.growth ||= {};
        if (next) b.growth[def.id] = next; else delete b.growth[def.id];
        changed = true;
    }
    return changed;
}

/** 场上单位的成长记录（没有开启时为 null） */
export function growthOf(b, u) {
    return (u && !u.object && team(u) === 'P' && b.growth?.[u.defId]) || null;
}

/** 本场升级累计提高的属性 */
export function battleGain(b, defId) {
    return (b?.growth?.[defId]?.levels || []).reduce(addInto, addInto({}, {}));
}

/** 把尚未生效的升级加到场上的棋子（包括升级之后才登场的） */
function applyLevels(b) {
    const learned = {};
    for (const u of b.units) {
        const st = growthOf(b, u);
        if (!st) continue;
        for (let i = u.grown || 0; i < st.levels.length; i++) {
            const g = st.levels[i];
            u.maxHp += g.hp;
            if (u.hp > 0) u.hp += g.hp; // 倒下的单位不会因升级复活
            for (const k of KEYS) if (k !== 'hp') u[k] += g[k];
        }
        if (st.levels.length) u.grown = st.levels.length;
        const got = learnReady(u, s => knows(s, st.level));
        if (got.length) learned[u.defId] = got;
    }
    return learned; // 单位 id → 刚学会的技能名
}

/** 从战斗事件中找出获得经验的时机：add(uid, 时机) */
function scanEvents(b, events, add) {
    // 一次出手：attacker → defender；技能的命中由调用方统一计算
    const blow = (attacker, defender, r, countHit = true) => {
        if (!r || !isFoe(attacker, defender)) return false;
        const landed = r.hit !== false && !r.missed && r.damage > 0;
        if (landed && countHit) add(attacker.uid, 'hit');
        if (r.killed) add(attacker.uid, 'kill');
        else if (r.hpAfter > 0) add(defender.uid, 'guard');
        return landed;
    };
    for (const e of events) {
        if (e?.type === 'attack') {
            blow(e.target, e.actor, e.firstStrike);
            if (!e.cancelled) blow(e.actor, e.target, e);
            blow(e.target, e.actor, e.counter);
        } else if (e?.type === 'skill') {
            if (e.skill.kind === 'support') {
                if (e.teleport || e.results.some(r => !r.missed)) add(e.actor.uid, 'support');
                continue;
            }
            const landed = e.results.map(r => blow(e.actor, r.target, r, false));
            if (landed.some(Boolean)) add(e.actor.uid, 'hit');
            for (const r of e.results) blow(r.target, e.actor, r.counter);
        } else if (e?.type === 'phase' && e.phase === 'player') {
            for (const u of alive(b)) add(u.uid, 'turn');
        }
    }
    // 胜负各只结算一次：手动修改会重新判定胜负，不能重复获得
    if (b.result && !b.growthResult?.includes(b.result)) {
        b.growthResult = [...(b.growthResult || []), b.result];
        for (const u of b.result === 'victory' ? alive(b) : b.units.filter(x => !x.retreated)) add(u.uid, b.result);
    }
}

/**
 * 结算一批战斗事件带来的经验与升级，直接修改战场。
 * 多个棋子来自同一个资料卡单位时共享经验；回合与胜负的经验每个单位只算一次。
 * @param {object[]} defs 资料卡单位（读取最新的成长设置）
 * @returns {object[]} 升级事件 { type:'levelup', actor, from, to, gain }
 */
export function awardGrowth(b, events, defs) {
    syncGrowth(b, defs);
    const byId = new Map((defs || []).filter(isGrowing).map(d => [d.id, d]));
    const earned = new Map(), once = new Set();
    scanEvents(b, events, (uid, key) => {
        const u = getUnit(b, uid);
        const def = u && byId.get(u.defId);
        if (!def || !growthOf(b, u)) return;
        if (['turn', 'victory', 'defeat'].includes(key)) {
            if (once.has(`${key}:${def.id}`)) return;
            once.add(`${key}:${def.id}`);
        }
        const t = growthConfig(def.growth).triggers[key];
        if (!t.on) return;
        const cur = earned.get(def.id) || { unit: u, xp: 0 };
        cur.xp += t.xp;
        earned.set(def.id, cur);
    });
    const out = [];
    for (const [id, { unit: u, xp }] of earned) {
        const cfg = growthConfig(byId.get(id).growth), st = b.growth[id];
        const got = Math.round(xp * cfg.xpRate / 100);
        st.max = cfg.maxLevel;
        if (got <= 0 || st.level >= st.max) continue;
        st.xp += got; st.earned += got;
        const from = st.level;
        const gain = climb(cfg, st, st.max, g => st.levels.push(g));
        st.need = xpToNext(cfg, st.level);
        if (st.level > from) out.push({ type: 'levelup', turn: b.turn, actor: { uid: u.uid, name: u.name, side: u.side, defId: id }, from, to: st.level, gain });
    }
    const learned = applyLevels(b);
    for (const e of out) if (learned[e.actor.defId]) e.learned = learned[e.actor.defId];
    return out;
}

// ---------------------------------------------------------------- 写回资料卡

/** 本场的成长结果（用于结束战斗时的确认） */
export function growthReport(b, defs) {
    return Object.entries(b?.growth || {}).filter(([, st]) => st.earned > 0).map(([id, st]) => ({
        id, name: (defs || []).find(d => d.id === id)?.name || '（已删除的单位）', from: st.start.level, to: st.level, earned: st.earned,
        xp: st.xp, need: st.need, max: st.level >= st.max, gain: battleGain(b, id), learned: learnedBetween((defs || []).find(d => d.id === id), st.start.level, st.level),
    }));
}

export function reportLine(r) {
    const gain = gainText(r.gain);
    return `${r.name}：获得 ${r.earned} 经验，${r.to > r.from ? `Lv.${r.from} → Lv.${r.to}${gain ? `（${gain}）` : ''}${r.learned?.length ? `，${learnText(r.learned)}` : ''}` : `Lv.${r.to}`}${r.max ? '（已满级）' : `，经验 ${r.xp}/${r.need}`}`;
}

/** 把战斗中获得的经验与升级写入资料卡；按增量写入，战斗期间对资料卡的其他修改会保留 */
export function commitGrowth(profile, b) {
    let n = 0;
    for (const [id, st] of Object.entries(b?.growth || {})) {
        const def = profile.units.find(u => u.id === id);
        if (!def || !st.earned) continue;
        const cfg = growthConfig(def.growth), gain = battleGain(b, id);
        addInto(def, gain);
        cfg.level += st.level - st.start.level;
        cfg.xp = Math.max(0, cfg.xp + st.xp - st.start.xp);
        for (const k of KEYS) cfg.carry[k] = Math.max(0, round3(cfg.carry[k] + st.carry[k] - st.start.carry[k]));
        addInto(cfg.gained, gain);
        def.growth = cfg;
        n++;
    }
    return n;
}

/** 重置成长：扣除升级提高的属性，回到 Lv.1（成长设置保留） */
export function resetGrowth(def) {
    const cfg = growthConfig(def.growth);
    for (const k of KEYS) def[k] = Math.max(k === 'hp' ? 1 : 0, (Number(def[k]) || 0) - cfg.gained[k]);
    def.growth = { ...cfg, level: 1, xp: 0, carry: statMap(), gained: statMap() };
}

/** 把单位恢复成较早的资料，但保留之后升级和使用道具得到的等级与属性（撤销剧情成长时使用） */
export function keepGrowth(old, current) {
    const out = structuredClone(old);
    if (current) out.squad = !!current.squad;
    if (current?.boosts || old.boosts) {
        shiftStats(out, sumBoosts(current?.boosts, old.boosts, -1));
        setBoosts(out, current?.boosts);
    }
    if (!current?.growth) return out;
    const now = growthConfig(current.growth), then = growthConfig(old.growth);
    for (const k of KEYS) {
        const d = now.gained[k] - then.gained[k];
        if (d) out[k] = Math.max(k === 'hp' ? 1 : 0, (Number(out[k]) || 0) + d);
    }
    out.growth = structuredClone(current.growth);
    return out;
}
