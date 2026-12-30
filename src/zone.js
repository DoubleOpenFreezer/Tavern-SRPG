// 目标区域（纯逻辑）：突围、护送、占领、追击共用。map.zone = [{ x, y }]（从 0 开始）；没有时不保留字段，已有角色卡的指纹不变。
// 上下左右相连的格子算一处，占领战中每一处是一个据点。

/** 去掉越界、重复的格子并排序；没有时为 null */
export function cleanZone(list, w, h) {
    const keys = new Map();
    for (const p of Array.isArray(list) ? list : []) {
        const x = Number(p?.x), y = Number(p?.y);
        if (Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < w && y < h) keys.set(y * w + x, { x, y });
    }
    return keys.size ? [...keys].sort((a, b) => a[0] - b[0]).map(([, p]) => p) : null;
}

/** 写入地图；没有格子时去掉字段 */
export function setZone(map, list) {
    const zone = cleanZone(list, map.w, map.h);
    if (zone) map.zone = zone; else delete map.zone;
}

export const inZone = (zone, u) => !!zone?.some(p => p.x === u.x && p.y === u.y);

/** 相连的格子分成一处一处 */
export function zoneParts(zone) {
    const left = new Map((zone || []).map(p => [`${p.x},${p.y}`, p])), out = [];
    for (const start of zone || []) {
        if (!left.delete(`${start.x},${start.y}`)) continue;
        const part = [start];
        for (const p of part) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const k = `${p.x + dx},${p.y + dy}`, n = left.get(k);
            if (n) { left.delete(k); part.push(n); }
        }
        out.push(part);
    }
    return out;
}

/** 拆成尽量少的矩形，坐标从 1 开始：[{ x, y, w, h }] */
export function zoneRects(zone) {
    const left = new Set((zone || []).map(p => `${p.x},${p.y}`)), out = [];
    for (const { x, y } of zone || []) {
        if (!left.has(`${x},${y}`)) continue;
        let w = 1, h = 1;
        while (left.has(`${x + w},${y}`)) w++;
        while (Array.from({ length: w }, (_, i) => left.has(`${x + i},${y + h}`)).every(Boolean)) h++;
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) left.delete(`${x + i},${y + j}`);
        out.push({ x: x + 1, y: y + 1, w, h });
    }
    return out;
}

/** 矩形列表 → 格子 */
export function zoneFromRects(rects, w, h) {
    const out = [];
    for (const r of Array.isArray(rects) ? rects : []) {
        const x = Math.round(Number(r?.x)) - 1, y = Math.round(Number(r?.y)) - 1;
        const rw = Math.min(40, Math.max(1, Math.round(Number(r?.w)) || 1)), rh = Math.min(40, Math.max(1, Math.round(Number(r?.h)) || 1));
        for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) out.push({ x: x + i, y: y + j });
    }
    return cleanZone(out, w, h);
}

/** 「(12,3)–(12,6)、(4,4)」 */
export const zoneText = zone => zoneRects(zone).map(r => `(${r.x},${r.y})${r.w * r.h > 1 ? `–(${r.x + r.w - 1},${r.y + r.h - 1})` : ''}`).join('、');
