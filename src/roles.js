// 换立绘与关卡角色设定（纯逻辑）
//   单位的其他立绘 unit.looks = [{ id, name, portrait, avatar, face, pose, artSize, hidden }]：写法同单位自己的立绘；hidden＝玩家不能选，只由关卡和剧情使用
//     look.when = { by, op, value }：战损等差分，数值达到条件时自动换上，恢复后自动换回；by 见 LOOK_BY，或自定义变量的 id。look.of＝配合哪套立绘（id），没有＝平时的立绘
//   关卡角色设定 map.roles = { 单位 id: { look: 立绘 id, boost, kit } }：该单位在这一关里登场时的立绘、强化，以及技能限制与临时技能（见 kit.js）
//   玩家的皮肤 profile.wardrobe = { 单位 id: { pick: 立绘 id, own: [立绘] } }：own 是玩家自己添加的；写进角色卡时去掉
//   临时强化 boost = { name, desc, hp: 最大 HP 提高 %, effects: [特质效果] }：战斗中变成一条 temp 特质，不写回资料卡
// 都没有时不保留字段，已有角色卡的指纹不变。战斗中单位的 skin / skinName 是关卡或剧情指定的立绘（look 已用作朝向）。
import { TRAIT_EFFECTS } from './engine.js';
import { cleanKit, takeKit } from './kit.js';
import { cleanFrame, cleanArtSize } from './portraits.js';
import { fitDifficulty } from './difficulty.js';
import { uid } from './defaults.js';

const text = v => typeof v === 'string' ? v : '';
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const range = (v, min, max) => Math.max(min, Math.min(max, Math.round(Number(v) || 0)));

// ---------------------------------------------------------------- 立绘

export const makeLook = (over = {}) => ({ id: uid('look'), name: '新立绘', portrait: '', ...over });

/** 自动换上的条件：看哪个数值（另外可以是自定义变量） */
export const LOOK_BY = { hp: 'HP（%）', hpValue: 'HP（数值）' };
export const LOOK_OPS = { lte: '不高于', gte: '不低于' };

export function cleanLookWhen(w) {
    if (!isObj(w)) return null;
    const by = text(w.by) || 'hp';
    return { by, op: w.op === 'gte' ? 'gte' : 'lte', value: range(w.value ?? 50, 0, by === 'hp' ? 100 : 999999) };
}

/** 「HP 不高于 50%」 */
export const whenText = (w, gauges = []) => `${w.by === 'hp' || w.by === 'hpValue' ? 'HP' : gauges.find(g => g.id === w.by)?.name || '（已删除的变量）'} ${LOOK_OPS[w.op]} ${w.value}${w.by === 'hp' ? '%' : ''}`;

/** 单位现在满足条件的差分；of 是正在显示的立绘。同时满足几个时用条件最严的（HP 30% 优先于 60%），一样严时用靠前的 */
export function autoLook(u, looks, of = '') {
    let best = null, least = Infinity;
    for (const l of looks || []) {
        if (!l.when || (l.of || '') !== of) continue;
        const { by, op, value } = l.when, hp = by === 'hp' || by === 'hpValue', g = hp ? null : u.gauges?.find(x => x.id === by);
        const max = hp ? u.maxHp : g?.max, now = hp ? u.hp : g?.value;
        if (!(max > 0) || !Number.isFinite(now)) continue; // 编辑器里的棋子，或没有这个变量
        const at = by === 'hp' ? value / 100 * max : value;
        if (op === 'gte' ? now < at : now > at) continue;
        const room = op === 'gte' ? 1 - at / max : at / max;
        if (room < least) { best = l; least = room; }
    }
    return best;
}

export function cleanLooks(list) {
    const out = [];
    for (const l of Array.isArray(list) ? list : []) {
        if (!isObj(l)) continue;
        const id = text(l.id) && !out.some(x => x.id === l.id) ? l.id : uid('look');
        out.push({ id, name: text(l.name).trim() || `立绘 ${out.length + 1}`, portrait: text(l.portrait), ...(text(l.avatar) ? { avatar: l.avatar } : {}),
            ...(isObj(l.face) ? { face: cleanFrame(l.face) } : {}), ...(isObj(l.pose) ? { pose: cleanFrame(l.pose) } : {}), ...(cleanArtSize(l.artSize) ? { artSize: cleanArtSize(l.artSize) } : {}), ...(l.hidden ? { hidden: true } : {}),
            ...(cleanLookWhen(l.when) ? { when: cleanLookWhen(l.when), ...(text(l.of) && l.of !== id ? { of: l.of } : {}) } : {}) });
    }
    return out;
}

const setLooks = (u, list) => { const l = cleanLooks(list); if (l.length) u.looks = l; else delete u.looks; };

/** 写入玩家的皮肤设置；没有内容时去掉 */
export function setWardrobe(p, unitId, { pick = '', own = [] }) {
    const next = { ...p.wardrobe }, looks = cleanLooks(own);
    if (text(pick) || looks.length) next[unitId] = { pick: text(pick), own: looks }; else delete next[unitId];
    if (Object.keys(next).length) p.wardrobe = next; else delete p.wardrobe;
}

export const wardrobeOf = (p, unitId) => p.wardrobe?.[unitId] || { pick: '', own: [] };

/** 玩家可以选的立绘；自动换上的差分不用选 */
export const choices = (p, def) => [...(def.looks || []).filter(l => !l.hidden), ...wardrobeOf(p, def.id).own].filter(l => !l.when);

/** 这个单位现在显示哪套图片：关卡 / 剧情指定的 → 玩家选的 → 单位自己的，再看这一套有没有满足条件的差分。没有 defId 的是编辑器里的单位，照原样显示 */
export function pictureSource(p, u, defs, stageFirst = true) {
    const def = defs.get(u.defId || u.id);
    if (!def || !u.defId) return def || u;
    const stage = u.skin && def.looks?.find(l => l.id === u.skin), pick = wardrobeOf(p, def.id).pick, mine = pick && choices(p, def).find(l => l.id === pick);
    const drawn = x => x && (x.portrait || x.avatar), base = (stageFirst ? [stage, mine] : [mine, stage]).find(drawn);
    const l = autoLook(u, [...wardrobeOf(p, def.id).own, ...(def.looks || [])].filter(drawn), base?.id) || base;
    // 不带名字和别名：没有填立绘时不会误用 {{user}} / {{char}} 的头像
    return l ? { portrait: l.portrait, avatar: l.avatar, face: l.face, pose: l.pose, artSize: l.artSize } : def;
}

/** 战斗中换成某套立绘；id 为空时恢复。返回是否有变化 */
export function wear(u, id, name = '') {
    if ((u.skin || '') === (id || '')) return false;
    if (id) { u.skin = id; u.skinName = name; } else { delete u.skin; delete u.skinName; }
    return true;
}

// ---------------------------------------------------------------- 临时强化

export const cleanEffects = list => (Array.isArray(list) ? list : []).filter(e => e && Object.hasOwn(TRAIT_EFFECTS, e.type))
    .map(e => ({ type: e.type, value: range(e.value ?? TRAIT_EFFECTS[e.type].value, 0, 99999), ...(e.flat && TRAIT_EFFECTS[e.type].stat && !TRAIT_EFFECTS[e.type].flat ? { flat: true } : {}) }));

export const cleanBoost = b => ({ name: text(b?.name), desc: text(b?.desc), hp: range(b?.hp, 0, 500), effects: cleanEffects(b?.effects) });

/** 给场上的单位加上临时强化；turns 为 0 时持续到战斗结束。同名的会取代，不叠加 */
export function grantBoost(u, raw, turns = 0) {
    const boost = cleanBoost(raw), name = boost.name.trim() || '临时强化';
    const old = (u.traits || []).find(t => t.temp && t.name === name), was = old?.hpUp || 0, base = u.maxHp - was;
    const hpUp = Math.round(base * boost.hp / 100);
    u.maxHp = base + hpUp;
    if (u.hp > 0) u.hp = Math.min(u.maxHp, u.hp + Math.max(0, hpUp - was));
    const trait = { id: old?.id || uid('boost'), name, desc: boost.desc, effects: boost.effects, temp: true, ...(hpUp ? { hp: boost.hp, hpUp } : {}), ...(turns > 0 ? { turns } : {}) };
    u.traits = [...(u.traits || []).filter(t => t !== old), trait];
    return trait;
}

/** 临时强化提高的最大 HP */
export const boostHp = u => (u.traits || []).reduce((n, t) => n + (t.temp && t.hpUp || 0), 0);

/** 过一回合：返回到期的强化名称 */
export function tickBoosts(u) {
    const ended = [];
    for (const t of (u.traits || []).filter(x => x.temp && x.turns > 0)) {
        if (--t.turns > 0) continue;
        u.traits = u.traits.filter(x => x !== t);
        u.maxHp -= t.hpUp || 0;
        u.hp = Math.min(u.hp, u.maxHp);
        ended.push(t.name);
    }
    return ended;
}

// ---------------------------------------------------------------- 关卡角色设定

/** 写入一个单位在这张地图的设定；没有内容时去掉 */
export function setRole(map, unitId, role) {
    const next = { ...map.roles }, look = text(role?.look), boost = isObj(role?.boost) ? cleanBoost(role.boost) : null, kit = cleanKit(role?.kit);
    if (look || boost || kit) next[unitId] = { ...(look ? { look } : {}), ...(boost ? { boost } : {}), ...(kit ? { kit } : {}) }; else delete next[unitId];
    if (Object.keys(next).length) map.roles = next; else delete map.roles;
}

/** 开战时的副本：记下立绘名称，供描写使用 */
export function battleRoles(map, defs) {
    const out = {};
    for (const [id, r] of Object.entries(map.roles || {})) {
        const look = r.look && defs.get(id)?.looks?.find(l => l.id === r.look);
        if (defs.has(id)) out[id] = { ...(look ? { look: look.id, lookName: look.name } : {}), ...(r.boost ? { boost: structuredClone(r.boost) } : {}), ...(r.kit ? { kit: structuredClone(r.kit) } : {}) };
    }
    return out;
}

/** 单位登场时套用难度和本关的设定 */
export function takeRole(b, u) {
    fitDifficulty(b, u); // 先于临时强化，强化的百分比按调整后的数值计算
    const r = b.roles?.[u.defId];
    if (r?.look) wear(u, r.look, r.lookName);
    if (r?.boost) grantBoost(u, r.boost);
    if (r?.kit) takeKit(u, r.kit);
    return u;
}

/** 补齐资料卡里的这几个字段；引用的单位已删除时去掉 */
export function normalizeRoles(p) {
    const ids = new Set(p.units.map(u => u.id));
    for (const u of p.units) if (u.looks) setLooks(u, u.looks);
    for (const m of p.maps) if (m.roles) {
        const old = isObj(m.roles) ? m.roles : {};
        delete m.roles;
        for (const [id, r] of Object.entries(old)) if (ids.has(id)) setRole(m, id, r);
    }
    if (p.wardrobe) {
        const old = isObj(p.wardrobe) ? p.wardrobe : {};
        delete p.wardrobe;
        for (const [id, w] of Object.entries(old)) if (ids.has(id) && isObj(w)) setWardrobe(p, id, w);
    }
}
