import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleProfile, makeProfile } from '../src/defaults.js';
import { mapAdvice } from '../src/map-check.js';
import { normalizeDesign, designRules } from '../src/designer.js';
import { buildFromDesign } from '../src/creator.js';

const units = [{ name: '甲', side: 'player', hp: 1000, atk: 400 }, { name: '乙', side: 'enemy', hp: 800, atk: 400 }];
const design = (rows, legend = { '.': '平原', '#': '岩壁', '~': '湖泊' }) => ({ format: 'tavern-srpg-design', name: '测试', units, maps: [{ name: '谷地', legend, rows, placements: [{ unit: '甲', x: 1, y: 5 }, { unit: '乙', x: 10, y: 5 }] }] });
const open = Array(8).fill('..........');
const pass = ['####...###', '###.....##', '#...##...#', '....##....', '..........', '....~~....', '#...~~...#', '###....###'];

test('空旷的大地图给出提示，但不算错误；有屏障的不提示', () => {
    const d = normalizeDesign(design(open), makeProfile());
    assert.equal(d.warnings.length, 0);
    assert.match(d.tips.join(), /只占 0%/);
    assert.deepEqual(normalizeDesign(design(pass), makeProfile()).tips, []);
    assert.deepEqual(normalizeDesign(design(open.slice(0, 7)), makeProfile()).tips, []); // 小地图不要求
    const r = buildFromDesign(design(open));
    assert.deepEqual(r.errors, []);
    assert.ok(r.hints.some(h => h.includes('全图可跑')));
});

test('被屏障完全隔开时提示走不到', () => {
    const d = normalizeDesign(design(Array(8).fill('....##....')), makeProfile());
    assert.match(d.tips.join(), /走不到「乙」/);
});

test('示例地图都有屏障，且走得到', () => {
    const p = sampleProfile();
    for (const m of p.maps) assert.deepEqual(mapAdvice(m, p.units, p.terrains), [], m.name);
});

test('设计规则列出自然屏障和连通要求', () => {
    const text = designRules().join('\n');
    for (const w of ['空旷矩形', '岩壁', '冰崖', '砂岩峭壁', '两条', '家具']) assert.ok(text.includes(w), w);
});
