import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TILES, TILE_REGIONS, tileUrl, tileFrame, terrainFromTile, addRegionTerrains, tileBlends, tileBase, barrierCatalog, edgeUrl, BLEND_GROUNDS } from '../src/tiles.js';
import { DEFAULT_TERRAINS, makeProfile } from '../src/defaults.js';
import { TERRAIN_EFFECTS } from '../src/engine.js';
import { normalizeDesign } from '../src/designer.js';
import { normalizeProfile } from '../src/st.js';

test('每个地块的 PNG 格数与 mode 一致，自带地形都配了图', () => {
    for (const id of Object.keys(TILES)) {
        const png = readFileSync(fileURLToPath(tileUrl(id)));
        assert.equal(png.toString('latin1', 1, 4), 'PNG', id);
        assert.equal(png.readUInt32BE(16), png.readUInt32BE(20) * TILES[id].frames, id);
    }
    for (const t of DEFAULT_TERRAINS) assert.ok(TILES[t.tile], t.name);
});

test('区域地形：数值完整、效果可用，重复添加会跳过已有的', () => {
    let n = 0;
    const list = structuredClone(DEFAULT_TERRAINS);
    const added = addRegionTerrains(list, 'volcano', () => `t${n++}`);
    assert.deepEqual(added.map(t => t.name), ['火山岩地', '灼热裂隙', '黑曜岩丘', '火山口', '玄武岩壁']); // 熔岩自带
    assert.equal(addRegionTerrains(list, 'volcano', () => 'x').length, 0);
    for (const region of Object.keys(TILE_REGIONS)) addRegionTerrains(list, region, () => `t${n++}`);
    assert.equal(new Set(list.map(t => t.name)).size, list.length);
    for (const id of Object.keys(TILES)) for (const e of terrainFromTile(id, 'x').effects || []) assert.ok(TERRAIN_EFFECTS[e.type], id);
    terrainFromTile('poison', 'a').effects[0].value = 99; // 不共享引用
    assert.equal(terrainFromTile('poison', 'b').effects[0].value, 10);
});

test('拼接：墙与同种地形相连，桥和门看两侧', () => {
    const T = Object.fromEntries(Object.entries({ g: 'grass', r: 'river', b: 'bridge', w: 'castle_wall', d: 'door', t: 'table' }).map(([k, id]) => [k, terrainFromTile(id, id)]));
    const frame = (rows, x, y) => tileFrame(T[rows[y][x]], x, y, (i, j) => T[rows[j]?.[i]]);
    assert.equal(frame(['grg', 'gbg', 'grg'], 1, 1) % 2, 0); // 河上下流，桥横跨
    assert.equal(frame(['ggg', 'rbr', 'ggg'], 1, 1) % 2, 1); // 河左右流，桥纵跨
    assert.equal(frame(['ggg', 'wdw', 'ggg'], 1, 1) % 2, 1); // 门顺着左右的墙
    assert.equal(frame(['ggg', 'gwg', 'ggg'], 1, 1), 15); // 四面都露出
    assert.equal(frame(['gwg', 'gww', 'ggg'], 1, 1), 4 + 8); // 上、右相连
    assert.equal(frame(['w'], 0, 0), 0); // 墙在地图边界外视为相连
    assert.equal(frame(['tt'], 0, 0), 1 + 4 + 8); // 桌子不会伸出地图
});

test('融合：只在两种不同的户外地面之间互换边缘像素', () => {
    const T = Object.fromEntries(Object.entries({ g: 'grass', f: 'forest', s: 'beach_sand', p: 'palm', w: 'castle_wall', o: 'wood_floor' }).map(([k, id]) => [k, terrainFromTile(id, id)]));
    const blends = (rows, x, y) => tileBlends(T[rows[y][x]], x, y, (i, j) => T[rows[j]?.[i]]).map(b => `${b.side}${b.ground}`);
    assert.deepEqual(blends(['gfg'], 1, 0), []); // 森林脚下就是草地
    assert.deepEqual(blends(['fp'], 0, 0), ['1beach_sand']);
    assert.deepEqual(blends(['fp'], 1, 0), ['3grass']); // 双方互换
    assert.deepEqual(blends(['wgo'], 1, 0), []); // 墙和室内不参与
    assert.deepEqual(blends(['ggg', 'gsg', 'ggg'], 1, 1), ['0grass', '1grass', '2grass', '3grass']);
    for (const id of BLEND_GROUNDS) assert.equal(readFileSync(fileURLToPath(edgeUrl(id))).readUInt32BE(16), 64, id);
});

test('旧资料卡：未改动的自带地形配图，改过或自定义的保持原样', () => {
    const old = makeProfile();
    for (const t of old.terrains) delete t.tile;
    old.terrains.find(t => t.id === 'forest').name = '魔法森林';
    old.terrains.find(t => t.id === 'river').color = '#ff0000';
    old.terrains.push({ id: 'ter_x', name: '自定义', color: '#123456' });
    normalizeProfile(old);
    const tile = id => old.terrains.find(t => t.id === id).tile;
    assert.deepEqual(['plain', 'wall', 'forest', 'river', 'ter_x'].map(tile), ['grass', 'castle_wall', '', '', '']);
    old.terrains[0].tile = '';
    assert.equal(normalizeProfile(old).terrains[0].tile, ''); // 手动取消后不再自动配图
});

test('AI 设计的地形：接受 id 或中文名，按地形名兜底，未知的留空', () => {
    const d = normalizeDesign({ terrains: [{ name: '焦土', tile: 'ash_ground' }, { name: '潮间带', tile: '浅水' }, { name: '沙滩' }, { name: '虚空', tile: 'constructor' }] }, makeProfile());
    assert.deepEqual(d.terrains.map(t => t.tile), ['ash_ground', 'shallow', 'beach_sand', '']);
});

test('家具：垫周围的地板，椅子朝桌子，衣柜背靠墙', () => {
    const T = Object.fromEntries(Object.entries({ a: 'tatami', w: 'wood_floor', W: 'indoor_wall', c: 'chair', t: 'table', k: 'wardrobe', N: 'window', p: 'plant' }).map(([k, id]) => [k, terrainFromTile(id, id)]));
    const at = rows => (i, j) => T[rows[j]?.[i]];
    const frame = (rows, x, y) => tileFrame(T[rows[y][x]], x, y, at(rows)), base = (rows, x, y) => tileBase(T[rows[y][x]], x, y, at(rows));
    assert.equal(base(['aaa', 'apw', 'aaa'], 1, 1), 'tatami');
    assert.equal(base(['aa'], 0, 0), ''); // 地板自己不用垫
    assert.equal(base(['pppp', 'pppp', 'aaaa'], 1, 0), 'tatami'); // 隔一格也能找到
    assert.equal(base(['W'], 0, 0) + base(['p'], 0, 0), 'wood_floor');
    assert.deepEqual([frame(['ct'], 0, 0), frame(['tc'], 1, 0), frame(['c', 't'], 0, 0), frame(['t', 'c'], 0, 1)], [1, 3, 2, 0]);
    assert.deepEqual([frame(['W', 'k'], 0, 1), frame(['Wk'], 1, 0), frame(['k', 'W'], 0, 0), frame(['aka'], 1, 0)], [2, 1, 0, 2]);
    assert.equal(frame(['aaa', 'WNW', 'aaa'], 1, 1) % 2, 1); // 窗顺着左右的墙
});

test('自然屏障：每个户外区域都有，步行过不去；洞窟岩壁连飞行也过不去', () => {
    const names = barrierCatalog().flatMap(l => l.split('：')[1].split('、')), all = Object.values(TILES);
    assert.equal(barrierCatalog().length, 7);
    for (const n of names) assert.equal(all.find(t => t.name === n).stats.passable, false, n);
    for (const id of ['cliff', 'slope', 'thicket']) { // 自带地形与预设数值一致
        const { id: _, ...own } = DEFAULT_TERRAINS.find(t => t.id === id), { id: __, ...preset } = terrainFromTile(id, id);
        assert.deepEqual(own, preset);
    }
    assert.equal(TILES.cliff.stats.flyable, true);
    assert.equal(TILES.cave_wall.stats.flyable, false);
});
