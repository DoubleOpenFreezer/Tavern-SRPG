// 闯关：地图的挑战顺序、通过记录与通过奖励（纯逻辑，便于测试）
// 顺序就是资料卡里地图的排列顺序；profile.ordered 开启后要逐关通过，map.free 的地图不受限制。
// 通过记录在 profile.cleared[地图 id] = { times, turn, minor }（turn：最快回合；minor：只靠次要目标通过过），和成长、道具库存一样跟着资料卡走。
// 跳过的关在 profile.skipped = [地图 id]：后面的关照常解锁，但不算通过、不发奖励，之后仍可以回来打。
// 奖励 map.reward = { xp, items: [{ item: 道具 id, count }], text, repeat }；没有时不保留字段，已有角色卡的指纹不变。
import { giveXp, isGrowing, learnText } from './growth.js';

export const MAX_STOCK = 999;

const int = (v, def, min, max) => {
    const n = Number(v);
    return Math.max(min, Math.min(max, Math.round(v != null && v !== '' && Number.isFinite(n) ? n : def)));
};

/** 补齐奖励字段；什么都没有时为 null */
export function normalizeReward(r) {
    if (!r || typeof r !== 'object') return null;
    const items = [];
    for (const i of Array.isArray(r.items) ? r.items : []) {
        if (!i || typeof i.item !== 'string' || !i.item) continue;
        const same = items.find(x => x.item === i.item), count = int(i.count, 1, 1, 99);
        if (same) same.count = Math.min(99, same.count + count); else items.push({ item: i.item, count });
    }
    const out = { xp: int(r.xp, 0, 0, 99999), items, text: String(r.text || '').trim(), repeat: !!r.repeat };
    return out.xp || items.length || out.text ? out : null;
}

/** 修改地图的奖励；没有内容时去掉字段 */
export function setReward(map, reward) {
    const r = normalizeReward(reward);
    if (r) map.reward = r; else delete map.reward;
}

/** 补齐资料卡的闯关字段（直接修改） */
export function normalizeCampaign(p) {
    if (p.ordered) p.ordered = true; else delete p.ordered;
    for (const m of p.maps) {
        if (m.free) m.free = true; else delete m.free;
        setReward(m, m.reward);
    }
    const old = p.cleared && typeof p.cleared === 'object' ? p.cleared : {};
    setCleared(p, Object.fromEntries(p.maps.filter(m => old[m.id]).map(m => [m.id, { times: int(old[m.id].times, 1, 1, 9999), turn: int(old[m.id].turn, 0, 0, 9999), ...(old[m.id].minor ? { minor: true } : {}) }])));
    setSkipped(p, Array.isArray(p.skipped) ? p.skipped : []);
}

/** 只保留还没通过的地图；没有时不留字段 */
function setSkipped(p, ids) {
    const list = p.maps.filter(m => ids.includes(m.id) && !clearOf(p, m)).map(m => m.id);
    if (list.length) p.skipped = list; else delete p.skipped;
}

function setCleared(p, cleared) {
    if (Object.keys(cleared).length) p.cleared = cleared; else delete p.cleared;
}

export const clearOf = (p, m) => p.cleared?.[m.id] || null;
export const clearedCount = p => p.maps.filter(m => clearOf(p, m)).length;

/** 手动标记或取消；不发放奖励 */
export function markCleared(p, id, on) {
    const { [id]: old, ...rest } = p.cleared || {};
    setCleared(p, on ? { ...rest, [id]: old || { times: 1, turn: 0 } } : rest);
    setSkipped(p, p.skipped || []);
}

/** 清除通过记录与跳过的关 */
export const resetCleared = p => { delete p.cleared; delete p.skipped; };

export const isSkipped = (p, m) => !!p.ordered && !m.free && !clearOf(p, m) && !!p.skipped?.includes(m.id);
export const skippedCount = p => p.maps.filter(m => isSkipped(p, m)).length;

/** 第几关；没有开启顺序或不受限制的地图为 0 */
export const stageNo = (p, m) => p.ordered && !m.free ? p.maps.filter(x => !x.free).indexOf(m) + 1 : 0;

/** 还没解锁时返回要先通过的地图，否则为 null。通过过的地图随时可以重打 */
export function lockedBy(p, m) {
    if (!stageNo(p, m) || clearOf(p, m)) return null;
    return p.maps.slice(0, p.maps.indexOf(m)).find(x => pendingStage(p, x)) || null;
}

/** 顺序中既没通过也没跳过的关 */
const pendingStage = (p, m) => !m.free && !clearOf(p, m) && !isSkipped(p, m);

/** 直接跳到这一关：前面还没通过的关都算跳过 */
export function skipTo(p, m) {
    if (!stageNo(p, m)) return;
    setSkipped(p, [...p.skipped || [], ...p.maps.slice(0, p.maps.indexOf(m)).filter(x => pendingStage(p, x)).map(x => x.id)]);
}

/** 顺序中排在后面的一关；没有时为 null */
export const stageAfter = (p, m) => stageNo(p, m) ? p.maps.slice(p.maps.indexOf(m) + 1).find(x => !x.free) || null : null;

/** 取消跳过：后面没通过的关会重新锁上 */
export const unskip = (p, m) => setSkipped(p, (p.skipped || []).filter(id => id !== m.id));

/** 默认选中的地图：按顺序挑战时是下一关 */
export const nextMap = p => (p.ordered && p.maps.find(m => pendingStage(p, m))) || p.maps[0] || null;

/** 「✓ 2. 死守城门」「⏭ 3. 夜袭森林」「🔒 4. 破坏水晶」 */
export function stageLabel(p, m) {
    const no = stageNo(p, m);
    return `${clearOf(p, m) ? '✓ ' : lockedBy(p, m) ? '🔒 ' : isSkipped(p, m) ? '⏭ ' : ''}${no ? `${no}. ` : ''}${m.name}`;
}

/** 现在通过这张地图能得到的奖励；已经领过且不能重复领取时为 null */
export function rewardFor(p, m, minor = false) {
    const clear = clearOf(p, m), none = !!m.mission?.fallback?.noReward; // 靠次要目标通过时不发奖励
    if (!m.reward || (minor && none)) return null;
    return m.reward.repeat || !clear || (clear.minor && none) ? m.reward : null;
}

const rewardItems = (p, r) => r.items.map(i => ({ item: p.items.find(x => x.id === i.item), count: i.count })).filter(i => i.item);

/** 奖励说明，逐项列出 */
export const rewardLines = (p, r) => !r ? [] : [
    ...(r.xp ? [`小队成员每人 ${r.xp} 经验`] : []),
    ...rewardItems(p, r).map(({ item, count }) => `${item.icon} ${item.name} ×${count}`),
    ...(r.text ? [r.text] : []),
];

/** 写进描写的奖励：只有道具和文字，经验值不写进故事 */
export const rewardNote = (p, m) => rewardLines(p, rewardFor(p, m) && { ...rewardFor(p, m), xp: 0 }).join('、');

/** 这场战斗结束后会记录的通过情况；没有获胜或地图已删除时为 null */
export function clearReport(p, b) {
    const map = b?.result === 'victory' ? p.maps.find(m => m.id === b.mapId) : null;
    return map ? { map, first: !clearOf(p, map), reward: rewardFor(p, map, !!b.primary), lines: rewardLines(p, rewardFor(p, map, !!b.primary)) } : null;
}

/** 记录通过并发放奖励，直接写入资料卡；返回实际得到的奖励，没有通过时为 null */
export function commitClear(p, b) {
    const report = clearReport(p, b);
    if (!report) return null;
    const { map, first, reward: r } = report, old = clearOf(p, map), got = [];
    p.cleared = { ...p.cleared, [map.id]: { times: (old?.times || 0) + 1, turn: old?.turn ? Math.min(old.turn, b.turn) : b.turn, ...(b.primary && (!old || old.minor) ? { minor: true } : {}) } };
    setSkipped(p, p.skipped || []);
    if (r?.xp) for (const u of p.units.filter(isGrowing)) {
        try {
            const x = giveXp(u, r.xp);
            got.push(`${u.name} +${x.got} 经验${x.to > x.from ? `（Lv.${x.from} → Lv.${x.to}${x.learned.length ? `，${learnText(x.learned)}` : ''}）` : ''}`);
        } catch { /* 已满级或经验倍率为 0 */ }
    }
    if (r) for (const { item, count } of rewardItems(p, r)) {
        item.extra = Math.min(MAX_STOCK, (item.extra || 0) + count);
        got.push(`${item.icon} ${item.name} ×${count}`);
    }
    if (r?.text) got.push(r.text);
    return { map, first, got };
}
