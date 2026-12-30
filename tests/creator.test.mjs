import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildFromDesign, designFromProfile, formatGuide, isDesign, DESIGN_FORMAT } from '../src/creator.js';
import { readCard, writeCard, cardEntries, cardPayload } from '../creator/card-file.mjs';
import { sampleProfile } from './helpers/small.mjs';
import { profilePayload } from '../src/profiles.js';
import { normalizeProfile } from '../src/st.js';
import { createBattle, alive } from '../src/engine.js';

const dir = new URL('../creator/', import.meta.url);
const example = () => JSON.parse(readFileSync(new URL('example.json', dir), 'utf8'));
const card = () => ({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: '艾琳', description: '灯塔骑士', extensions: { fav: true, world: '' },
    character_book: { name: '雾港', entries: [{ id: 7, keys: ['走私者'], comment: '走私者', content: '…', enabled: true }, { keys: ['灯塔'], content: '…', enabled: true }] } } });
const PNG = readFileSync(new URL('../assets/tiles/grass.png', import.meta.url));
/** 在 IEND 之前插入 tEXt 块；CRC 不影响读取，这里留空 */
function pngWith(entries) {
    const text = entries.map(([k, v]) => {
        const d = Buffer.concat([Buffer.from(`${k}\0`), Buffer.from(typeof v === 'string' ? v : Buffer.from(JSON.stringify(v)).toString('base64'))]), b = Buffer.alloc(d.length + 12);
        b.writeUInt32BE(d.length); b.write('tEXt', 4); d.copy(b, 8);
        return b;
    });
    return Buffer.concat([PNG.subarray(0, -12), ...text, PNG.subarray(-12)]);
}

test('示例设计通过检查，可以直接开战；FORMAT.md 与代码一致', () => {
    const { profile, errors, hints } = buildFromDesign(example());
    assert.deepEqual(errors, []);
    assert.deepEqual(hints, []);
    assert.equal(readFileSync(new URL('FORMAT.md', dir), 'utf8').trimEnd(), formatGuide().trimEnd(), '请运行 node creator/srpg-card.mjs guide > creator/FORMAT.md');
    const p = normalizeProfile(structuredClone(profile));
    assert.deepEqual(p, profile); // 导入时不会再被改动
    const b = createBattle(p.maps[0], p.units, p.terrains, p.unitTypes);
    assert.equal(alive(b).length, 6);
    const hero = p.units.find(u => u.name === '艾琳');
    assert.ok(hero.squad && hero.growth.enabled);
    assert.equal(hero.growth.focus, 'guard');
    assert.deepEqual([hero.growth.triggers.guard, hero.growth.triggers.hit.on], [{ on: true, xp: 8 }, false]);
    assert.equal(p.rules.airTarget, 'antiAir');
    assert.ok(p.terrains.some(t => t.name === '海面' && t.tile === 'sea' && t.passable === false)); // 预设地形不必定义
});

test('同一份设计得到相同的 id；改动别处不影响已有单位的 id', () => {
    const a = buildFromDesign(example()).profile, raw = example();
    raw.units.unshift({ name: '新人', side: 'ally' });
    const b = buildFromDesign(raw, { id: 'profile_old' }).profile;
    assert.equal(buildFromDesign(example()).profile.id, a.id);
    assert.equal(b.id, 'profile_old');
    const id = (p, n) => p.units.find(u => u.name === n).id;
    assert.equal(id(a, '艾琳'), id(b, '艾琳'));
    assert.deepEqual(a.maps[0].placements, b.maps[0].placements);
    const ids = [...a.units, ...a.units.flatMap(u => [...u.skills, ...u.traits]), ...a.maps, ...a.terrains, ...a.unitTypes].map(x => x.id);
    assert.equal(new Set(ids).size, ids.length);
});

test('检查：拼错的字段、无效取值、越界数值和坐标都会报错', () => {
    const errs = edit => { const raw = example(); edit(raw); return buildFromDesign(raw).errors.join('\n'); };
    assert.match(errs(r => { r.units[0].attack = 5; }), /units\[旅人\]\.attack 不是可用字段/);
    assert.match(errs(r => { r.units[0].side = 'hero'; }), /side 的值「hero」无效/);
    assert.match(errs(r => { r.units[0].hp = '22'; }), /hp 应为数字，实际是字符串/);
    assert.match(errs(r => { r.units[0].tough = 99; }), /tough 的值 99 .*变成 10/);
    assert.match(errs(r => { r.units[0].skills[0].effects[0].type = 'fly'; }), /「fly」不是预设效果/);
    assert.match(errs(r => { r.units[3].squad = true; }), /只有我方/);
    assert.match(errs(r => { delete r.units[0].squad; }), /growth 需要同时设置/);
    assert.match(errs(r => { r.units[0].growth.triggers = { boss: 5 }; }), /triggers\.boss 不是可用/);
    assert.match(errs(r => { r.units.push({ name: '艾琳' }); }), /两个「艾琳」/);
    assert.match(errs(r => { r.maps[0].rows[2] += '~'; }), /第 3 行有 13 个字符/);
    assert.match(errs(r => { r.maps[0].rows[0] = 'ggg...,~~~~X'; }), /字符「X」没有写在 legend/);
    assert.match(errs(r => { r.maps[0].legend.g = '草坪'; }), /地形「草坪」不存在/);
    assert.match(errs(r => { r.maps[0].placements[1].x = 13; }), /坐标 \(13,3\) 不在地图内/);
    assert.match(errs(r => { r.maps[0].placements[1] = { unit: '艾琳', x: 12, y: 1 }; }), /无法站立|没有可站立/);
    assert.match(errs(r => { r.rules.airTarget = 'x'; }), /airTarget 的值/);
    assert.match(errs(r => { r.maps = 5; r.units = null; }), /maps 应为数组/); // 结构错误也不会崩溃
    assert.match(errs(r => { r.units[1] = null; r.units[0].growth = 3; }), /应为对象/);
});

test('提示：走不到的敌人、没用上的单位、没有对应故事人物', () => {
    const raw = example();
    for (const u of raw.units) delete u.aliases;
    raw.units.push({ name: '路人', side: 'ally' });
    raw.maps[0].rows = raw.maps[0].rows.map(r => `${r.slice(0, 5)}~${r.slice(6)}`);
    const { hints } = buildFromDesign(raw);
    assert.ok(hints.some(h => /走不到「走私者」/.test(h)));
    assert.ok(hints.some(h => /路人/.test(h)));
    assert.ok(hints.some(h => /\{\{user\}\}/.test(h)));
});

test('还原：资料卡 → 设计 → 资料卡，内容不变', () => {
    const a = buildFromDesign(example()).profile, raw = designFromProfile(a);
    assert.ok(isDesign(raw));
    const again = buildFromDesign(raw);
    assert.deepEqual(again.errors, []);
    const strip = p => ({ ...p, updatedAt: 0, terrains: p.terrains.map(t => t.id).sort() });
    const byId = p => Object.fromEntries(p.terrains.map(t => [t.id, { ...t, effects: t.effects || [] }]));
    const ter = p => p.maps[0].tiles.map(id => byId(p)[id].name);
    assert.deepEqual(again.profile.units, a.units);
    assert.deepEqual(ter(again.profile), ter(a));
    assert.deepEqual(strip(again.profile).maps[0].placements, a.maps[0].placements);
    const sample = buildFromDesign(designFromProfile(normalizeProfile(sampleProfile())));
    assert.deepEqual(sample.errors, []);
    assert.equal(sample.profile.maps.length, 6);
});

test('角色卡 PNG：同时更新 chara 与 ccv3，图片和其他数据块原样保留', () => {
    const v2 = card(), v3 = { ...card(), spec: 'chara_card_v3', spec_version: '3.0' };
    const src = pngWith([['Comment', 'hello'], ['chara', v2], ['ccv3', v3]]);
    const payload = profilePayload(buildFromDesign(example()).profile);
    const out = writeCard(src, payload), got = readCard(out);
    assert.equal(got.spec, 'chara_card_v3');
    assert.deepEqual(cardPayload(got), payload);
    assert.equal(got.data.extensions.fav, true);
    assert.equal(got.data.description, '灯塔骑士');
    assert.ok(out.includes(Buffer.from('Comment\0hello')));
    assert.ok(out.subarray(0, PNG.length - 12).equals(PNG.subarray(0, -12)));
    assert.deepEqual(readCard(writeCard(out, null)), v3); // 移除后与原卡相同
    assert.throws(() => readCard(PNG), /没有角色卡数据/);
    assert.throws(() => readCard(Buffer.from('{"name":"旧卡"}')), /V2 \/ V3/);
});

test('世界书：书名和 uid 与 SillyTavern 导入后的一致，找不到时报错', () => {
    const entries = cardEntries(card());
    assert.deepEqual(entries.map(e => [e.book, e.uid, e.label]), [['雾港', 7, '走私者'], ['雾港', 1, '灯塔']]);
    const raw = example();
    raw.units[3].wbEntry = '走私者';
    raw.units[2].wbEntry = '不存在';
    const { profile, errors } = buildFromDesign(raw, { entries });
    assert.deepEqual(profile.units[3].wb, { book: '雾港', uid: 7, label: '走私者', keys: ['走私者'] });
    assert.deepEqual(errors, ['单位「灯塔」的世界书条目「不存在」没有找到，未绑定']);
    const without = buildFromDesign(raw);
    assert.deepEqual(without.errors, []);
    assert.ok(without.hints.some(h => /wbEntry/.test(h)));
});

test('命令行：写入、沿用 id、还原；有错误或文件已存在时不写', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'srpg-'));
    const f = n => join(tmp, n), run = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('srpg-card.mjs', dir)), ...a], { encoding: 'utf8' });
    try {
        writeFileSync(f('card.png'), pngWith([['chara', card()]]));
        writeFileSync(f('d.json'), JSON.stringify(example()));
        assert.equal(run('embed', f('d.json'), f('card.png'), '-o', f('out.png')).status, 0);
        const first = cardPayload(readCard(readFileSync(f('out.png')))).profile;
        assert.equal(first.name, '雾港之夜');
        const blocked = run('embed', f('d.json'), f('card.png'), '-o', f('out.png'));
        assert.equal(blocked.status, 1);
        assert.match(blocked.stderr, /已存在/);
        writeFileSync(f('d2.json'), JSON.stringify({ ...example(), name: '改名' }));
        assert.equal(run('embed', f('d2.json'), f('out.png'), '-o', f('out.png'), '--force').status, 0);
        const second = cardPayload(readCard(readFileSync(f('out.png')))).profile;
        assert.deepEqual([second.name, second.id], ['改名', first.id]);
        assert.equal(run('extract', f('out.png'), '-o', f('back.json')).status, 0);
        assert.equal(JSON.parse(readFileSync(f('back.json'), 'utf8')).format, DESIGN_FORMAT);
        writeFileSync(f('bad.json'), JSON.stringify({ ...example(), units: [] }));
        assert.equal(run('embed', f('bad.json'), f('card.png'), '-o', f('no.png')).status, 1);
        assert.equal(existsSync(f('no.png')), false);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('命令行：本地立绘内嵌进角色卡，extract 还原成文件；坏路径报错', t => {
    const tmp = mkdtempSync(join(tmpdir(), 'srpg-img-'));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const f = n => join(tmp, n), run = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('srpg-card.mjs', dir)), ...a], { encoding: 'utf8' });
    const raw = example();
    raw.units[0].portrait = 'hero.png'; raw.units[0].face = { x: 50, y: 8, zoom: 2 };
    writeFileSync(f('hero.png'), PNG); writeFileSync(f('d.json'), JSON.stringify(raw)); writeFileSync(f('c.json'), JSON.stringify(card()));
    let r = run('embed', f('d.json'), f('c.json'), '-o', f('out.json'));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const u = cardPayload(readCard(readFileSync(f('out.json')))).profile.units[0];
    assert.equal(u.portrait, `data:image/png;base64,${PNG.toString('base64')}`);
    assert.deepEqual(u.face, { x: 50, y: 8, zoom: 2 });
    r = run('extract', f('out.json'), '-o', f('back.json'));
    assert.equal(r.status, 0, r.stderr);
    const back = JSON.parse(readFileSync(f('back.json'), 'utf8')).units[0];
    assert.match(back.portrait, /^back-images\//);
    assert.ok(readFileSync(join(tmp, back.portrait)).equals(PNG));
    assert.equal(run('check', f('back.json')).status, 0);
    raw.units[0].portrait = '没有.png'; writeFileSync(f('d.json'), JSON.stringify(raw));
    r = run('embed', f('d.json'), f('c.json'), '-o', f('no.json'));
    assert.equal(r.status, 1); assert.match(r.stdout, /找不到图片/); assert.ok(!existsSync(f('no.json')));
});
