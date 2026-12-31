// 地图布局检查（纯逻辑）：走不到的敌人、几乎没有阻挡的空旷大地图。只作提示，不拦导入
import { enterCost } from './engine.js';

const OPEN_CELLS = 80; // 小于这个格数的地图不要求有阻挡
const OPEN_SHARE = 0.08; // 步行不可通过的格子低于这个比例，就算「全图可跑」

/** 不可通过（步行）的格子占全图的比例 */
export function blockedShare(map, terrains) {
    return map.tiles.filter(id => terrains[id]?.passable === false).length / (map.w * map.h);
}

/**
 * @param {object} map
 * @param {object[]} units 单位定义
 * @param {object[]} terrainList
 * @returns {string[]}
 */
export function mapAdvice(map, units, terrainList) {
    const terrains = Object.fromEntries(terrainList.map(t => [t.id, t])), defs = new Map(units.map(u => [u.id, u]));
    const out = [], probe = { ...map, terrains };
    const all = [...map.placements, ...map.reinforcements].map(q => ({ ...q, def: defs.get(q.unitId) })).filter(q => q.def);
    const mine = all.filter(q => q.def.side === 'player' && q.def.kind !== 'object');
    // 我方能走到（或走到旁边）的格子；敌我都不当作障碍
    const reach = new Set();
    for (const s of mine) {
        const queue = [[s.x, s.y]], seen = new Set([`${s.x},${s.y}`]);
        for (let i = 0; i < queue.length; i++) {
            const [x, y] = queue[i];
            reach.add(`${x},${y}`);
            for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
                const nx = x + dx, ny = y + dy, key = `${nx},${ny}`;
                if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h || seen.has(key)) continue;
                seen.add(key); reach.add(key);
                if (Number.isFinite(enterCost(probe, s.def, nx, ny))) queue.push([nx, ny]);
            }
        }
    }
    const cut = all.filter(q => q.def.side === 'enemy' && !q.def.flying && !reach.has(`${q.x},${q.y}`));
    if (mine.length && cut.length) out.push(`我方走不到「${[...new Set(cut.map(q => q.def.name))].join('、')}」旁边，请确认有路可走，或这是有意的（例如只能远程攻击）`);
    const share = blockedShare(map, terrains);
    if (map.w * map.h >= OPEN_CELLS && share < OPEN_SHARE) out.push(`不可通过的格子只占 ${Math.round(share * 100)}%，几乎全图可跑。用岩壁、陡坡、密林、湖泊（室内用墙和家具）勾出不规则的边界，隔出隘口和绕行路线，除非这里本来就是开阔地`);
    return out;
}
