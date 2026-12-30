import assert from 'node:assert/strict';
import { test } from 'node:test';
import { portraitUrl, faceOf, isImageUrl, comparablePortrait, DEFAULT_FACE } from '../src/portraits.js';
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
