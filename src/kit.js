// 技能限制与临时技能（纯逻辑）：没带武器潜入、被缴械、拿到神器……
//   限制 lock = { all: 全部技能, skills: [技能 id], attack: 普通攻击与反击, reason: 原因 }，没有的项不保留
//   开局：map.roles[单位 id].kit = { …lock, add: [技能] }；中途：剧情效果 { type: 'skills', who, mode: lock | unlock | add, … }
//   战斗中记在单位的 u.locks（多一项 keep：全部停用时仍可使用的技能 id），获得的技能直接放进 u.skills；都不写回资料卡
import { normalizeSkill } from './engine.js';
import { uid } from './defaults.js';

export const KIT_MODES = { lock: '停用', unlock: '恢复', add: '获得新技能' };

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const ids = v => [...new Set((Array.isArray(v) ? v : []).filter(x => typeof x === 'string' && x))];
const cleanAdd = list => (Array.isArray(list) ? list : []).filter(isObj).map(s => { s.id ||= uid('sk'); s.name = String(s.name || '').trim() || '新技能'; delete s.learn; delete s.early; return normalizeSkill(s); });

function cleanLock(raw) {
    const reason = typeof raw?.reason === 'string' ? raw.reason.trim() : '';
    return { ...(raw?.all ? { all: true } : { skills: ids(raw?.skills) }), ...(raw?.attack ? { attack: true } : {}), ...(reason ? { reason } : {}) };
}

/** 开局设定；没有内容时为 null */
export function cleanKit(raw) {
    if (!isObj(raw)) return null;
    const lock = cleanLock(raw), add = cleanAdd(raw.add);
    if (!lock.skills?.length) delete lock.skills;
    const out = { ...lock, ...(add.length ? { add } : {}) };
    return Object.keys(out).length ? out : null;
}

/** 剧情效果中除 type、who 以外的字段 */
export function cleanKitAct(raw) {
    const mode = Object.hasOwn(KIT_MODES, raw?.mode) ? raw.mode : 'lock';
    if (mode === 'add') return { mode, add: cleanAdd(raw.add) };
    const { reason, ...rest } = cleanLock(raw);
    return { mode, ...rest, ...(mode === 'lock' && reason ? { reason } : {}) };
}

/** 地图里开局与剧情给的全部技能 */
export const mapSkills = m => [...Object.values(m.roles || {}).flatMap(r => r.kit?.add || []), ...(m.script || []).flatMap(e => e.do.flatMap(a => a.add || []))];

/** 这张地图上可能属于某个单位的技能：自己的，加上开局与剧情给的 */
export const skillsOnMap = (m, unit) => unit ? [...(unit.skills || []), ...(m.roles?.[unit.id]?.kit?.add || []),
    ...(m.script || []).flatMap(e => e.do.filter(a => a.add && (a.who === unit.id || a.who === unit.side)).flatMap(a => a.add))] : [];

// ---------------------------------------------------------------- 战斗中

export const isLocked = (u, sk) => !!u?.locks && !!sk && (!!u.locks.skills?.includes(sk.id) || !!u.locks.all && !u.locks.keep?.includes(sk.id));
export const attackLocked = u => !!u?.locks?.attack;

function setLocks(u, { all, skills = [], keep = [], attack, reason }) {
    const out = { ...(all ? { all: true, ...(keep.length ? { keep } : {}) } : {}), ...(skills.length ? { skills } : {}), ...(attack ? { attack: true } : {}) };
    if (Object.keys(out).length) u.locks = { ...out, ...(reason ? { reason } : {}) }; else delete u.locks;
}

/** 执行后哪些技能、普通攻击的可用状态变了 */
function changed(u, run) {
    const list = u.skills || [], was = list.map(s => isLocked(u, s)), attack = attackLocked(u);
    run();
    return { skills: list.filter((s, i) => isLocked(u, s) !== was[i]).map(s => s.name), attack: attackLocked(u) !== attack };
}

/** 停用；返回 { skills: 刚停用的技能名, attack: 是否刚停用普通攻击 } */
export const lockKit = (u, a) => changed(u, () => {
    const old = u.locks || {}, skills = ids(a.skills);
    setLocks(u, { all: old.all || a.all, skills: a.all ? old.skills : ids([...(old.skills || []), ...skills]), keep: a.all ? [] : (old.keep || []).filter(id => !skills.includes(id)), attack: old.attack || a.attack, reason: a.reason || old.reason });
});

/** 恢复 */
export const unlockKit = (u, a) => changed(u, () => {
    const old = u.locks || {}, skills = ids(a.skills);
    setLocks(u, { all: old.all && !a.all, skills: a.all ? [] : (old.skills || []).filter(id => !skills.includes(id)), keep: a.all ? [] : ids([...(old.keep || []), ...skills]), attack: old.attack && !a.attack, reason: old.reason });
});

/** 获得技能，立刻可以使用；已经有的同一个技能则恢复并补满次数。返回技能名 */
export function learnSkills(u, list) {
    return list.map(raw => {
        const sk = { ...normalizeSkill(structuredClone(raw)), usesLeft: Number(raw.uses) || 0, cdLeft: 0 };
        const at = (u.skills ||= []).findIndex(s => s.id === sk.id);
        if (at >= 0) u.skills[at] = sk; else u.skills.push(sk);
        if (u.locks) unlockKit(u, { skills: [sk.id] });
        return sk.name;
    });
}

/** 登场时套用开局设定：先限制原有的，再给新技能 */
export function takeKit(u, kit) {
    if (!kit || u.object) return;
    lockKit(u, kit);
    learnSkills(u, kit.add || []);
}

// ---------------------------------------------------------------- 说明

const names = list => list.map(n => `【${n}】`).join('');
/** 「普通攻击、【冲锋】【挑衅】」；all 为真时写「全部原有技能」 */
export const kitWords = ({ all, skills = [], attack }) => [attack ? '普通攻击' : '', all ? '全部原有技能' : names(skills)].filter(Boolean).join('、');

/** 开局设定的说明；unit 为资料卡里的单位 */
export function kitText(kit, unit) {
    const off = kitWords({ ...kit, skills: (kit.skills || []).map(id => unit?.skills?.find(s => s.id === id)?.name).filter(Boolean) });
    return [off ? `不能使用${off}${kit.reason ? `（${kit.reason}）` : ''}` : '', kit.add?.length ? `获得${names(kit.add.map(s => s.name))}` : ''].filter(Boolean).join('，');
}

/** 场上单位现在受到的限制；没有时为空 */
export function lockText(u) {
    if (!u.locks) return '';
    const off = kitWords({ skills: (u.skills || []).filter(s => isLocked(u, s)).map(s => s.name), attack: u.locks.attack });
    return off ? `不能使用${off}${u.locks.reason ? `（${u.locks.reason}）` : ''}` : '';
}

/** 剧情事件的说明；e 为 { mode, skills, attack } */
export const kitEventText = e => e.mode === 'add' ? `获得了技能${names(e.skills)}` : `${e.mode === 'lock' ? '不能再使用' : '又可以使用'}${kitWords(e)}`;

// ---------------------------------------------------------------- 设计格式：技能写名字

/** 停用 / 恢复写的技能名 → id；同名的都算 */
export const kitIds = (list, known, miss) => (Array.isArray(list) ? list : []).flatMap(n => {
    const name = String(n ?? '').trim(), hit = known.filter(s => s.name === name).map(s => s.id);
    if (!hit.length) miss(name);
    return hit;
});

export const kitNames = (list, known) => [...new Set((list || []).map(id => known.find(s => s.id === id)?.name).filter(Boolean))];
