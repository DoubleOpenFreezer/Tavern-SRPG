// 像素地块（assets/tiles/*.png，由 tools/make-tiles.mjs 生成）与按区域整理的地形预设。
// 全部是正俯视。每张图横排若干格；mode 决定格子用哪一格：
//   rand   4 格，随机样式，第 4 格出现得较少
//   orient 4 格，桥和门：0 / 2 与 1 / 3 是两个方向（按左右、上下哪边不可通行判断）
//   edge   16 格，墙、崖壁、湖和坑：按上 1、右 2、下 4、左 8 相加，表示这一侧不是同一种地形（要画边缘）；地图边界视为相连
//   link   16 格，同 edge，但地图边界也画边缘（桌子、地毯、栅栏）
//   face   4 格，有正面的家具：依次朝上、右、下、左。椅子朝向旁边的桌子，其他的背靠墙
// 家具和门的图是透明底，下面垫周围的地板（tileBase）

const wallStats = { moveCost: 1, passable: false, flyable: false, blockSight: true };
const gapStats = { passable: false, flyable: true };
const cliffStats = { ...gapStats, blockSight: true }; // 岩壁、密林：步行不可通过，还挡住视线；飞行单位可越过

/** [区域, 名称, { 地块 id: [地形名, 底色, 数值, 描述, 符号, mode] }] */
const REGIONS = [
    ['field', '草原', {
        grass: ['平原', '#79b64a', {}, '开阔的草地，视野良好'],
        flowers: ['花田', '#8bbd5a', {}, '开满野花的草地'],
        tallgrass: ['草丛', '#5f9c3d', { moveCost: 1.5, avoid: 10, conceal: 1 }, '齐腰高的草丛，便于隐蔽', '"'],
        dirt: ['土路', '#bf935c', { moveCost: 0.5 }, '踩实的土路，行军迅速'],
        forest: ['森林', '#3c8841', { moveCost: 2, avoid: 15, defBonus: 20, conceal: 1 }, '茂密的树林，便于隐蔽，提高闪避并减少受到的伤害', '♣'],
        mountain: ['山地', '#8a7a69', { moveCost: 3, avoid: 20, defBonus: 30, visionBonus: 2 }, '崎岖的山岭，难以行进但易守难攻，登高望远', '▲'],
        river: ['河流', '#3f8fdb', gapStats, '湍急的河水，步行无法通过，飞行单位可越过', '≈'],
        bridge: ['桥梁', '#a8713e', {}, '横跨河流的木桥，兵家必争之地', '=', 'orient'],
        canyon: ['峡谷', '#46302a', gapStats, '深不见底的裂谷，只有飞行单位能跨越', '▼', 'edge'],
        cliff: ['岩壁', '#8a7a69', cliffStats, '陡直的岩壁，无法攀登，也挡住视线，只有飞行单位能越过', '◣', 'edge'],
        slope: ['陡坡', '#7c7a48', gapStats, '满是碎石的陡峭山坡，站不住脚，步行无法通过，但不挡视线', '◢', 'edge'],
        boulder: ['巨石', '#8f8374', cliffStats, '比人还高的巨石，只能绕行，也挡住视线', '●'],
        thicket: ['密林', '#235c30', cliffStats, '树干与灌木纠缠的密林，步行无法穿过，也挡住视线', '♠', 'edge'],
        lake: ['湖泊', '#3a86cf', gapStats, '深而平静的湖水，步行无法通过，飞行单位可越过', '≈', 'edge'],
    }],
    ['town', '城镇', {
        cobble: ['石板路', '#a39c94', { moveCost: 0.8 }, '铺着石板的街道'],
        castle_wall: ['城墙', '#8b929c', wallStats, '高耸的石墙，任何单位都无法通过', '█', 'edge'],
        fort: ['堡垒', '#a3abb5', { avoid: 10, defBonus: 30, healPct: 10, visionBonus: 1 }, '坚固的据点，回合开始时恢复10%生命', '⌂'],
        house: ['民居', '#b9503d', { ...wallStats, flyable: true }, '紧闭门窗的民居，步行无法通过', '⌂'],
        fence: ['木栅栏', '#9a6a3c', { moveCost: 3, defBonus: 15 }, '低矮的木栅栏，翻越费力，但能挡住一些攻击', '#', 'link'],
    }],
    ['indoor', '室内', {
        wood_floor: ['木地板', '#a8713e', {}, '吱呀作响的木地板'],
        dark_wood_floor: ['深色木地板', '#5b3a2a', {}, '打过蜡的深色木地板，光泽沉稳'],
        parquet: ['拼花地板', '#b98550', {}, '纵横交错的拼花木地板，常见于宅邸和舞厅'],
        tatami: ['榻榻米', '#b9b873', {}, '散发着蔺草香气的榻榻米'],
        marble_floor: ['大理石地面', '#e4e4e8', {}, '光可鉴人的大理石地面'],
        tile_floor: ['石砖地', '#d6cfc1', {}, '打磨光滑的石砖地面'],
        carpet: ['地毯', '#a2303f', {}, '厚实的红地毯，脚步声被吸去', '', 'link'],
        indoor_wall: ['室内墙壁', '#6d5548', wallStats, '房间的墙壁，任何单位都无法通过', '█', 'edge'],
        door: ['门', '#9a6235', { moveCost: 1.5, blockSight: true }, '厚重的木门，可以推开通过，但挡住视线', '∩', 'orient'],
        window: ['窗户', '#7fb4d6', { passable: false, flyable: false }, '嵌在墙上的玻璃窗，无法通过，但能看见另一侧', '▥', 'orient'],
        pillar: ['石柱', '#b9b4aa', wallStats, '支撑屋顶的粗大石柱，无法通过，也挡住视线', '●'],
        stairs: ['楼梯', '#9a7650', { moveCost: 1.5, avoid: 5, defBonus: 10, visionBonus: 1 }, '通往高处的木楼梯，居高临下', '≡', 'orient'],
        table: ['桌子', '#c98d50', { moveCost: 2, defBonus: 15 }, '结实的木桌，可以掀翻当作掩体', '□', 'link'],
        bookshelf: ['书架', '#5a371d', wallStats, '塞满书籍的高大书架，无法通过', '▤'],
        chair: ['椅子', '#a8713e', { moveCost: 1.5 }, '普通的木椅，有些碍事', 'h', 'face'],
        sofa: ['沙发', '#4f6f8f', { moveCost: 2, defBonus: 15 }, '厚实的布面沙发，可以躲在后面', '∪', 'link'],
        bed: ['床', '#c9d3e0', { moveCost: 2, defBonus: 10 }, '铺着被褥的床，翻过去要费些力气', '▭', 'link'],
        counter: ['柜台', '#7c4f2b', { moveCost: 3, defBonus: 25 }, '齐胸高的长柜台，翻越费力，是可靠的掩体', '▬', 'link'],
        wardrobe: ['衣柜', '#6b4526', wallStats, '高大的木衣柜，无法通过，也挡住视线', '▥', 'face'],
        fireplace: ['壁炉', '#8a4a3a', wallStats, '炉火正旺的砖砌壁炉，无法通过', '♨', 'face'],
        crate: ['木箱', '#b07a45', { moveCost: 3, defBonus: 20 }, '堆放的木箱，可以翻越，也能当作掩体', '▣'],
        barrel: ['木桶', '#8a5a32', { moveCost: 2, avoid: 5, defBonus: 15 }, '装满酒水的木桶，可以当作掩体', '◉'],
        plant: ['盆栽', '#4f9a57', { moveCost: 1.5, avoid: 10 }, '枝叶茂盛的大盆栽，多少能遮住身形', '♣'],
        throne: ['王座', '#d9a441', { moveCost: 1.5, avoid: 10, defBonus: 20, healPct: 5 }, '镶金的王座，坐镇其上令人振奋，回合开始时恢复5%生命', '♛', 'face'],
    }],
    ['dungeon', '地下城', {
        dungeon_floor: ['地牢地面', '#525766', {}, '阴冷潮湿的石板地'],
        dungeon_wall: ['地牢墙壁', '#3b3f4c', wallStats, '长着青苔的石墙，任何单位都无法通过', '█', 'edge'],
        rubble: ['碎石堆', '#767e89', { moveCost: 2, avoid: 10, defBonus: 15 }, '坍塌的碎石，可以当作掩体', '∴'],
        spikes: ['尖刺陷阱', '#8d95a0', { moveCost: 2, enterDamage: 250 }, '从地面伸出的尖刺，落脚时受到250点伤害', '^'],
        pit: ['深坑', '#14151d', gapStats, '漆黑的深坑，只有飞行单位能越过', '▼', 'edge'],
        cave_wall: ['洞窟岩壁', '#4a4540', wallStats, '天然洞窟的岩壁，顶到洞顶，任何单位都无法通过', '█', 'edge'],
    }],
    ['volcano', '火山', {
        ash_ground: ['火山岩地', '#7d4841', {}, '泛着暗红色的火山岩地面，微微发烫'],
        ember_crack: ['灼热裂隙', '#93492f', { moveCost: 1.5, enterDamage: 100 }, '裂缝里透出炽热的红光，落脚时受到100点伤害', '~'],
        lava: ['熔岩', '#df4a18', { moveCost: 2, enterDamage: 250, turnDamagePct: 10 }, '落脚时受到250点伤害；阵营回合开始时损失最大HP的10%，飞行单位免疫', '♨'],
        volcanic_rock: ['黑曜岩丘', '#633639', { moveCost: 2, avoid: 10, defBonus: 25 }, '凝固的熔岩堆成的岩丘，易守难攻', '▲'],
        volcano: ['火山口', '#854a48', gapStats, '不断喷涌岩浆的火山口，步行无法通过', '▲'],
        basalt_cliff: ['玄武岩壁', '#5a3436', cliffStats, '凝固熔岩形成的黑色岩壁，无法攀登，也挡住视线', '◣', 'edge'],
    }],
    ['beach', '海滩', {
        beach_sand: ['沙滩', '#efdca0', { moveCost: 1.5 }, '细软的沙滩，散落着贝壳'],
        shallow: ['浅水', '#66c5cf', { moveCost: 2, avoid: -10 }, '没过膝盖的海水，行动迟缓，难以闪避', '~'],
        sea: ['海面', '#2b6cb8', gapStats, '深邃的海水，步行无法通过，飞行单位可越过', '≈'],
        palm: ['椰树', '#5fb24d', { moveCost: 2, avoid: 10, defBonus: 10 }, '海边的椰子树，树荫可以藏身', '♣'],
        reef: ['礁石', '#767e89', { moveCost: 3, avoid: 10, defBonus: 25 }, '露出海面的礁石，湿滑难行但可以依托防守', '▲'],
        sea_cliff: ['海蚀崖', '#b7a184', cliffStats, '被海浪掏蚀的陡崖，无法攀登，也挡住视线', '◣', 'edge'],
    }],
    ['snow', '雪原', {
        snow: ['雪地', '#edf3f9', { moveCost: 1.5 }, '没过脚踝的积雪，拖慢行军'],
        ice: ['冰面', '#a5d6ee', { moveCost: 0.8, avoid: -15 }, '光滑的冰面，移动迅速但难以闪避', '/'],
        snow_forest: ['雪松林', '#35706d', { moveCost: 2.5, avoid: 15, defBonus: 20, conceal: 1 }, '被积雪压弯的松林，便于隐蔽', '♣'],
        snow_mountain: ['雪山', '#7d93ad', { moveCost: 4, avoid: 20, defBonus: 30, visionBonus: 2 }, '终年积雪的山峰，极难攀登，登高望远', '▲'],
        crevasse: ['冰裂隙', '#345f8c', gapStats, '深不见底的冰裂隙，只有飞行单位能越过', '▼', 'edge'],
        ice_cliff: ['冰崖', '#8fb6d2', cliffStats, '覆着坚冰的崖壁，无法攀登，也挡住视线', '◣', 'edge'],
    }],
    ['desert', '沙漠', {
        dune: ['沙地', '#e3bd6d', { moveCost: 2, avoid: -10 }, '松软的沙地，拖慢行军，难以闪避', '∴'],
        cactus: ['仙人掌', '#3f8a50', { moveCost: 2, avoid: 10, enterDamage: 100 }, '长满尖刺的仙人掌，落脚时受到100点伤害', '♣'],
        oasis: ['绿洲', '#4fb0dc', { moveCost: 1.5, healPct: 10 }, '清凉的泉水，回合开始时恢复10%生命', '≈'],
        quicksand: ['流沙', '#b3833c', { moveCost: 4, avoid: -20 }, '缓缓下陷的流沙，几乎寸步难行', '@'],
        ruins: ['沙岩遗迹', '#cfae72', { moveCost: 1.5, avoid: 10, defBonus: 25 }, '半埋在沙中的石柱，可以当作掩体', '∏'],
        sandstone_cliff: ['砂岩峭壁', '#c08850', cliffStats, '风蚀而成的砂岩峭壁，无法攀登，也挡住视线', '◣', 'edge'],
    }],
    ['swamp', '沼泽', {
        mud: ['泥地', '#6c6340', { moveCost: 1.5 }, '湿滑的泥地'],
        bog: ['泥沼', '#46572f', { moveCost: 3, avoid: -15 }, '冒着气泡的泥沼，行动艰难，难以闪避', '~'],
        reeds: ['芦苇', '#7f8c45', { moveCost: 2, avoid: 10, conceal: 1 }, '高过人头的芦苇荡，便于隐蔽', '"'],
        dead_tree: ['枯树', '#5a4a3b', { moveCost: 2, avoid: 10, defBonus: 10 }, '枯死的老树，枝干扭曲', '♣'],
        poison: ['毒沼', '#6b3f86', { moveCost: 2, effects: [{ type: 'poison', value: 10, turns: 2 }] }, '泛着紫光的毒水，落脚时中毒', '☠'],
        bramble: ['荆棘丛', '#5b4a35', gapStats, '缠成一团的带刺藤蔓，步行无法穿过，但不挡视线', '※'],
        mangrove: ['盘根密林', '#3a4a29', cliffStats, '树根盘结的沼泽密林，步行无法穿过，也挡住视线', '♠', 'edge'],
    }],
];

/** 户外地块脚下的地面 → 站在这种地面上的地块；相邻两格的地面不同时，沿边界互换几个像素。没列出的（室内、人造墙、坑、桥）不融合 */
const GROUNDS = {
    grass: ['flowers', 'forest', 'mountain', 'fort', 'fence', 'cliff', 'slope', 'boulder', 'thicket', 'lake'], tallgrass: [], dirt: [], river: [], cobble: ['house'],
    ash_ground: ['ember_crack', 'volcanic_rock', 'volcano', 'basalt_cliff'], lava: [], beach_sand: ['palm', 'sea_cliff'], shallow: [], sea: ['reef'],
    snow: ['snow_forest', 'snow_mountain', 'ice_cliff'], ice: [], dune: ['cactus', 'oasis', 'quicksand', 'ruins', 'sandstone_cliff'],
    mud: ['dead_tree', 'bramble', 'mangrove'], bog: ['reeds'], poison: [],
};
export const BLEND_GROUNDS = Object.keys(GROUNDS);
const groundOf = Object.fromEntries(Object.entries(GROUNDS).flatMap(([g, list]) => [g, ...list].map(id => [id, g])));

export const TILES = Object.fromEntries(REGIONS.flatMap(([region, , list]) => Object.entries(list).map(([id, [name, color, stats, desc, symbol, mode]]) =>
    [id, { id, region, name, color, stats, desc, symbol: symbol || '', mode: mode || 'rand', frames: mode === 'edge' || mode === 'link' ? 16 : 4 }])));
export const TILE_REGIONS = Object.fromEntries(REGIONS.map(([id, name, list]) => [id, { name, tiles: Object.keys(list) }]));

/** 透明底的地块 */
const ON_FLOOR = new Set(['door', 'window', 'pillar', 'stairs', 'table', 'bookshelf', 'chair', 'sofa', 'bed', 'counter', 'wardrobe', 'fireplace', 'crate', 'barrel', 'plant', 'throne']);
const FLOORS = new Set(['wood_floor', 'dark_wood_floor', 'parquet', 'tatami', 'marble_floor', 'tile_floor', 'dungeon_floor', 'cobble', 'grass', 'dirt', 'ash_ground', 'beach_sand', 'snow', 'dune', 'mud']);

export const isTile = id => typeof id === 'string' && Object.hasOwn(TILES, id);
export const tileUrl = id => new URL(`../assets/tiles/${id}.png`, import.meta.url).href;
/** 融合用的边缘图：4 格依次是上、右、下、左边缘上换过来的像素，其余透明 */
export const edgeUrl = ground => new URL(`../assets/tiles/edge/${ground}.png`, import.meta.url).href;

/** 由地块预设生成一种地形 */
export function terrainFromTile(id, terrainId) {
    const { name, color, stats, desc, symbol } = TILES[id];
    return {
        id: terrainId, name, symbol, color, tile: id, moveCost: 1, passable: true, flyable: true, avoid: 0, defBonus: 0, healPct: 0,
        ...structuredClone(stats), desc,
    };
}

/** 把某区域的地形加进列表，跳过已有同名或同图的；返回新增的地形 */
export function addRegionTerrains(terrains, region, newId) {
    const added = TILE_REGIONS[region].tiles
        .filter(id => !terrains.some(t => t.tile === id || t.name === TILES[id].name))
        .map(id => terrainFromTile(id, newId()));
    terrains.push(...added);
    return added;
}

/** 按 id 或名称找地块（AI 可能填中文名）；找不到返回 '' */
export function findTile(ref) {
    return isTile(ref) ? ref : Object.values(TILES).find(t => t.name === ref)?.id || '';
}

/** 天然的不可通过地形：用来勾出战场轮廓、隔出隘口 */
const BARRIERS = {
    field: ['cliff', 'slope', 'boulder', 'thicket', 'lake', 'river', 'canyon'], dungeon: ['cave_wall', 'pit'], volcano: ['basalt_cliff', 'volcano'],
    beach: ['sea_cliff', 'sea'], snow: ['ice_cliff', 'crevasse'], desert: ['sandstone_cliff'], swamp: ['mangrove', 'bramble'],
};
export const barrierCatalog = () => Object.entries(BARRIERS).map(([r, ids]) => `${TILE_REGIONS[r].name}：${ids.map(id => TILES[id].name).join('、')}`);

/** 给 AI 看的地块清单 */
export const tileCatalog = () => Object.values(TILE_REGIONS).map(r => `${r.name}：${r.tiles.map(id => `${id}（${TILES[id].name}）`).join('、')}`);

const RAND_FRAMES = [0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3]; // 第 4 格较少见，适合放装饰

/** 家具脚下的地板：周围两格内最近、最多的一种，都没有时用木地板；不需要垫地板的地块返回 '' */
export function tileBase(t, x, y, at) {
    if (!ON_FLOOR.has(t.tile)) return '';
    for (const r of [1, 2]) {
        const count = {};
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
            const id = Math.max(Math.abs(dx), Math.abs(dy)) === r && at(x + dx, y + dy)?.tile;
            if (FLOORS.has(id)) count[id] = (count[id] || 0) + (dx && dy ? 1 : 2);
        }
        const best = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
        if (best) return best;
    }
    return 'wood_floor';
}

const SIDES = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // 上右下左

/** 格子 (x,y) 要叠加的融合边缘：[{ ground 邻格的地面, side 0–3 }] */
export function tileBlends(t, x, y, at) {
    const own = groundOf[t.tile];
    if (!own) return [];
    return SIDES.map(([dx, dy], side) => ({ ground: groundOf[at(x + dx, y + dy)?.tile], side })).filter(b => b.ground && b.ground !== own);
}

/** 格子 (x,y) 用第几格图；at(x,y) 返回该处的地形（越界时为 undefined） */
export function tileFrame(t, x, y, at) {
    const mode = TILES[t.tile].mode;
    if (mode === 'edge' || mode === 'link') {
        const joined = n => n ? n.tile === t.tile : mode === 'edge';
        return SIDES.reduce((mask, [dx, dy], i) => mask + (joined(at(x + dx, y + dy)) ? 0 : 1 << i), 0);
    }
    if (mode === 'face') {
        const near = SIDES.map(([dx, dy]) => at(x + dx, y + dy));
        const desk = t.tile === 'chair' ? near.findIndex(n => n?.tile === 'table' || n?.tile === 'counter') : -1;
        if (desk >= 0) return desk;
        const wall = near.findIndex(n => n?.passable === false && TILES[n.tile]?.mode === 'edge');
        return wall >= 0 ? (wall + 2) % 4 : 2;
    }
    let h = Math.imul(x + 1, 73856093) ^ Math.imul(y + 1, 19349663);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); h = (h ^ (h >>> 15)) >>> 0;
    if (mode === 'rand') return RAND_FRAMES[h & 15];
    const blocked = (dx, dy) => at(x + dx, y + dy)?.passable === false;
    const across = blocked(0, -1) + blocked(0, 1), along = blocked(-1, 0) + blocked(1, 0);
    return (h & 1) * 2 + (along > across ? 1 : 0);
}
