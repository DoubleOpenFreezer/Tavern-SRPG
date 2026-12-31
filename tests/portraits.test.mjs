import assert from 'node:assert/strict';
import { test } from 'node:test';
import { portraitUrl, avatarUrl, pictureOf, analyzeImage, autoFrame, SHAPES, faceOf, isImageUrl, comparablePortrait, DEFAULT_FACE, standOf, standBox, cleanArtSize } from '../src/portraits.js';
import { flatDefaults as defaultSettings, makeMap, makeUnit, makeWave } from '../src/defaults.js';
import * as E from '../src/engine.js';
import { actionFrames } from '../src/ui/action-process.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';

const who = { user: 'me 1.png', char: 'hero.png' };

test('立绘来源：自动匹配别名、头像、网址；拒绝其他协议', () => {
    assert.equal(portraitUrl({ name: '骑士', aliases: '{{user}}' }, who), '/User Avatars/me%201.png');
    assert.equal(portraitUrl({ name: '{{char}}' }, who), '/characters/hero.png');
    assert.equal(portraitUrl({ name: '骑士' }, who), '');
    assert.equal(portraitUrl({ aliases: '{{user}}', portrait: 'none' }, who), '');
    assert.equal(portraitUrl({ portrait: 'char:b.png' }, who), '/characters/b.png');
    assert.equal(portraitUrl({ portrait: 'user' }, {}), '');
    assert.equal(portraitUrl({ portrait: 'user/images/a.webp' }, who), '/user/images/a.webp');
    for (const bad of ['javascript:alert(1)', '//evil.example/a.png', 'data:text/html;base64,AA', 'data:image/svg+xml;base64,AA', 5, null]) assert.equal(isImageUrl(bad), false, String(bad));
});

test('头像取景缺失或越界时修正；本机文件与内嵌图片视为相同', () => {
    assert.deepEqual(faceOf({}), DEFAULT_FACE);
    assert.deepEqual(faceOf({ face: { x: -5, y: 'a', zoom: 99 } }), { x: 0, y: DEFAULT_FACE.y, zoom: 5 });
    assert.equal(comparablePortrait('/user/images/Tavern-SRPG/a.webp'), comparablePortrait('data:image/webp;base64,AA'));
    assert.notEqual(comparablePortrait('https://a/b.png'), comparablePortrait(''));
});

test('增援的单位定义不把立绘复制进战场', () => {
    const units = [makeUnit({ id: 'p' }), makeUnit({ id: 'e', side: 'enemy', portrait: 'data:image/png;base64,AA' })];
    const b = E.createBattle(makeMap({ w: 4, h: 3, placements: [{ unitId: 'p', x: 0, y: 0 }], reinforcements: [makeWave({ unitId: 'e', x: 3, y: 2 })] }), units, defaultSettings().terrains);
    assert.ok(b.unitDefs.e);
    assert.ok(!JSON.stringify(b).includes('data:image'));
});

test('技能特写只在有立绘时出现', () => {
    const S = defaultSettings();
    const b = E.createBattle(S.maps[0], S.units, S.terrains), before = structuredClone(b);
    const ev = E.doSkill(b, b.units[0], b.units[0].skills[1], b.units[0].x, b.units[0].y, S.rules, () => 0.5);
    assert.ok(![...actionFrames(before, b, [ev])].some(f => f.cutin));
    const cut = [...actionFrames(before, b, [ev], { cutin: uid => uid === b.units[0].uid })].filter(f => f.cutin);
    assert.deepEqual(cut.map(f => f.cutin.text), ['挑衅']);
});

test('创作者工具：portrait 写入并还原，无效地址报错，本机文件不导出', () => {
    const make = portrait => buildFromDesign({ format: DESIGN_FORMAT, name: 'x', units: [{ name: 'a', side: 'player', portrait }] });
    const ok = make('https://example.com/a.png');
    assert.equal(ok.profile.units[0].portrait, 'https://example.com/a.png');
    assert.equal(designFromProfile(ok.profile).units[0].portrait, 'https://example.com/a.png');
    assert.ok(make('a.png').errors.some(e => e.includes('portrait')));
    ok.profile.units[0].portrait = '/user/images/Tavern-SRPG/a.webp';
    assert.equal(designFromProfile(ok.profile).units[0].portrait, undefined);
});

test('头像与立绘分开：头像默认取自立绘，只有头像时立绘的位置用头像', () => {
    const p = 'https://a/p.png', a = 'https://a/a.png', face = { x: 1, y: 2, zoom: 3 }, pose = { x: 4, y: 5, zoom: 1 };
    assert.equal(avatarUrl({ portrait: p }), p);
    assert.equal(avatarUrl({ portrait: p, avatar: a }), a);
    assert.equal(avatarUrl({ portrait: p, avatar: 'none' }), '');
    assert.deepEqual(pictureOf({ portrait: p, avatar: a, face, pose }, 'face'), { url: a, frame: face });
    assert.deepEqual(pictureOf({ portrait: p, avatar: a, face, pose }, 'portrait'), { url: p, frame: pose });
    assert.deepEqual(pictureOf({ portrait: p, face }, 'portrait'), { url: p, frame: null }, '头像取景不影响立绘');
    assert.equal(pictureOf({ avatar: a }, 'portrait').url, a);
    assert.equal(pictureOf({ portrait: 'none', avatar: a }, 'portrait').url, '');
});

/** 画一个人：圆头、细脖子、宽肩；bg 为背景 RGBA */
function drawPerson(w, h, { cx, top, r, bg = [0, 0, 0, 0], staff = false }) {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const dy = y - top, on = Math.hypot(x - cx, dy - r) <= r || (dy > r && dy < r * 2.6 && Math.abs(x - cx) < r * 0.35)
            || (dy >= r * 2.6 && dy < r * 12 && Math.abs(x - cx) < r * 2) || (staff && Math.abs(x - cx - r * 2.6) < 1);
        px.set(on ? [200, 90, 60, 255] : bg, (y * w + x) * 4);
    }
    return px;
}

/** 取景后看得到的区域（与 setFrame 的显示方式一致） */
function visible(art, shape) {
    const f = autoFrame(art, shape), w = Math.min(art.w, art.h * SHAPES[shape]) / f.zoom, h = w / SHAPES[shape];
    const x = (art.w - w) * f.x / 100, y = (art.h - h) * f.y / 100;
    return { x, y, r: x + w, b: y + h, w };
}

test('自动取景：找到头部，不受位置、背景色与高举的武器影响', () => {
    for (const opt of [{ cx: 26, top: 6, r: 8 }, { cx: 70, top: 20, r: 8 }, { cx: 40, top: 30, r: 7, staff: true }, { cx: 45, top: 10, r: 9, bg: [250, 250, 250, 255] }]) {
        const art = analyzeImage(drawPerson(96, 128, opt), 96, 128), { cx, top, r } = opt;
        assert.ok(Math.abs(art.head.x - cx) < 3 && Math.abs(art.head.y - top - r) < r, JSON.stringify([opt, art.head]));
        const v = visible(art, 'face');
        assert.ok(v.x <= cx - r + 1 && v.r >= cx + r - 1 && v.y <= top + 1 && v.b >= top + 2 * r - 1, `头像包含整个头 ${JSON.stringify([opt, v])}`);
        assert.ok(v.w < r * 4, '头像对准头部');
        for (const s of ['tall', 'wide']) { const t = visible(art, s); assert.ok(t.y <= top + r && t.b >= top + r && t.x < cx && t.r > cx, s); }
    }
});

test('读不到像素或背景复杂时按长宽比估计，结果都在有效范围内', () => {
    assert.deepEqual(autoFrame(analyzeImage(null, 100, 100)), { x: 50, y: 50, zoom: 1 });
    assert.ok(autoFrame(analyzeImage(null, 60, 200)).zoom > 1);
    for (const [w, h] of [[100, 100], [60, 200], [200, 60], [80, 120], [1, 1]]) for (const px of [null, new Uint8ClampedArray(w * h * 4), new Uint8ClampedArray(w * h * 4).fill(255)]) for (const s of Object.keys(SHAPES)) {
        const f = autoFrame(analyzeImage(px, w, h), s);
        assert.ok(f.x >= 0 && f.x <= 100 && f.y >= 0 && f.y <= 100 && f.zoom >= 1 && f.zoom <= 5, JSON.stringify([w, h, s, f]));
    }
});

test('创作者工具：avatar 与 pose 写入并还原', () => {
    const { profile, errors } = buildFromDesign({ format: DESIGN_FORMAT, name: 'x', units: [{ name: 'a', side: 'player', portrait: 'https://a/p.png', avatar: 'https://a/a.png', pose: { x: 40, y: 10, zoom: 1.5 } }] });
    assert.deepEqual(errors, []);
    const out = designFromProfile(profile).units[0];
    assert.deepEqual([out.avatar, out.pose], ['https://a/a.png', { x: 40, y: 10, zoom: 1.5 }]);
});

test('不裁剪的立绘：画框贴合主体，翅膀和武器尖端都在里面；龙横向展开，人物保持原来的宽度', () => {
    const w = 120, h = 80, px = new Uint8ClampedArray(w * h * 4), on = (x, y) => px.set([90, 160, 80, 255], (y * w + x) * 4);
    for (let y = 30; y < 70; y++) for (let x = 45; x < 75; x++) on(x, y); // 身体
    for (let x = 10; x < 110; x++) on(x, 40); // 细长的翅膀
    const art = analyzeImage(px, w, h), s = standOf(art);
    assert.deepEqual([art.cut, art.bounds, s.ratio], [true, { x: 10, y: 30, w: 100, h: 40 }, 2.5]);
    assert.deepEqual(s.img, { left: -10, top: -75, width: 120, height: 200 });
    assert.equal(standOf(art, { frame: { x: 0, y: 0, zoom: 3 } }).framed, undefined, '透明立绘不受手动取景裁剪');
    const photo = analyzeImage(null, 60, 40);
    assert.deepEqual([standOf(photo).ratio, standOf(photo).cut, standOf(photo, { frame: { x: 0, y: 0, zoom: 2 } }).framed], [1.5, false, true]);

    const view = { bust: 300, room: 350, full: 500, wide: 700 };
    const dragon = standBox({ ratio: 1.5, cut: true }, view), man = standBox({ ratio: 0.4, cut: true }, view);
    assert.deepEqual([dragon.width, dragon.above], [450, 300]);
    assert.ok(Math.abs(man.width - 300 * SHAPES.tall) < 0.01 && man.above === 300 && man.height > 500, '瘦高的人物下半身藏到面板后面');
    const huge = standBox({ ratio: 2.5, cut: true }, { ...view, bust: 900 });
    assert.ok(huge.width <= 700 && huge.height === huge.above, '再大也不超出棋盘');
    const sprite = standBox(standOf(null, { sprite: true }), { ...view, bust: 900 });
    assert.deepEqual([sprite.height, sprite.above], [350, 350], '自带素材不会被面板挡住脚');
    assert.deepEqual([cleanArtSize(100), cleanArtSize(undefined), cleanArtSize(999), cleanArtSize('180')], [undefined, undefined, 300, 180]);
    assert.equal(pictureOf({ portrait: 'https://x.y/a.png', artSize: 180 }, 'portrait').size, 180);
});
