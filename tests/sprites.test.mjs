import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { SPRITES, spriteId, spriteUrl } from '../src/sprites.js';
import { pictureOf } from '../src/portraits.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';
import { embedPortraits } from '../creator/images.mjs';

test('自带素材：每个 id 都有一张 64×64 的小图，没有多余文件', () => {
    const files = readdirSync(new URL('../assets/sprites/', import.meta.url)).filter(f => f.endsWith('.png'));
    assert.deepEqual(files.sort(), Object.keys(SPRITES).map(id => `${id}.png`).sort());
    for (const id of Object.keys(SPRITES)) {
        const png = readFileSync(new URL(spriteUrl(id)));
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [64, 64], id);
        assert.ok(png.length < 3000, `${id} ${png.length}`);
    }
});

test('自带素材：棋子和立绘显示整只；不认识的名称不显示图片', () => {
    const slime = { portrait: 'sprite:slime', face: null };
    assert.deepEqual(pictureOf(slime, 'face'), { url: spriteUrl('slime'), frame: { x: 50, y: 50, zoom: 1 }, sprite: true });
    assert.equal(pictureOf(slime, 'portrait').frame.y, 100);
    assert.equal(pictureOf({ ...slime, face: { x: 10, y: 20, zoom: 2 } }, 'face').frame.zoom, 2);
    assert.equal(pictureOf({ portrait: 'https://a/b.png', avatar: 'sprite:bat' }, 'portrait').url, 'https://a/b.png');
    assert.equal(pictureOf({ portrait: 'none', avatar: 'sprite:bat' }, 'portrait').url, '');
    for (const bad of ['sprite:../x', 'sprite:toString', 'sprite:nope']) { assert.equal(spriteId(bad), ''); assert.equal(pictureOf({ portrait: bad }, 'face').url, ''); }
});

test('自带素材：写卡格式往返，命令行工具不当成本地文件', () => {
    const design = portrait => ({ format: DESIGN_FORMAT, name: 'x', units: [{ name: '史莱姆', side: 'enemy', portrait }] });
    assert.deepEqual(embedPortraits(design('sprite:slime'), '/tmp/x.json').errors, []);
    const { profile, errors } = buildFromDesign(design('sprite:slime'));
    assert.ok(!errors.some(e => e.includes('portrait')), errors.join('\n'));
    assert.equal(profile.units[0].portrait, 'sprite:slime');
    assert.equal(designFromProfile(profile).units[0].portrait, 'sprite:slime');
    assert.ok(buildFromDesign(design('sprite:nope')).errors.some(e => e.includes('没有自带素材「nope」')));
});
