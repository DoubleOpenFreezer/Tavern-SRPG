import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeMap, makeProfile } from './helpers/small.mjs';
import * as E from '../src/engine.js';
import { pictureSource, setWardrobe, setRole, grantBoost, normalizeRoles, choices } from '../src/roles.js';
import { setScript, scriptProblems } from '../src/script.js';
import { formatEvent } from '../src/narrator.js';
import { buildBattleContext } from '../src/context.js';
import { applyManualChange } from '../src/manual.js';
import { actionFrames } from '../src/ui/action-process.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';
import { sameContent, embedStamp } from '../src/embed.js';

const DARK = { id: 'look_dark', name: '黑化', portrait: '/dark.png', hidden: true }, SWIM = { id: 'look_swim', name: '泳装', portrait: '/swim.png' };
function fixture(over = {}) {
    const hero = makeUnit({ id: 'hero', name: '艾琳', side: 'player', hp: 100, atk: 10, portrait: '/base.png', aliases: '{{user}}', looks: [DARK, SWIM] });
    const foe = makeUnit({ id: 'foe', name: '兽人', side: 'enemy', hp: 100, ai: 'stationary' });
    const map = makeMap({ id: 'm', w: 8, h: 4, placements: [{ unitId: 'hero', x: 0, y: 0 }, { unitId: 'foe', x: 7, y: 3 }], ...over });
    const p = makeProfile({ units: [hero, foe], maps: [map] });
    return { p, map, hero, foe, defs: new Map(p.units.map(u => [u.id, u])), battle: () => E.createBattle(map, p.units, p.terrains, p.unitTypes) };
}
const nextTurn = b => E.endPlayerPhase(b, { randomness: 0 }, () => 0.5);

test('立绘优先级：关卡指定 → 玩家皮肤 → 单位自己的；关闭优先后玩家皮肤在前', () => {
    const { p, defs } = fixture(), url = (u, first) => pictureSource(p, u, defs, first).portrait;
    assert.equal(url({ defId: 'hero' }), '/base.png');
    setWardrobe(p, 'hero', { pick: 'look_swim' });
    assert.equal(url({ defId: 'hero' }), '/swim.png');
    assert.equal(url({ id: 'hero' }), '/base.png', '编辑器里照原样显示');
    assert.equal(url({ defId: 'hero', skin: 'look_dark' }), '/dark.png');
    assert.equal(url({ defId: 'hero', skin: 'look_dark' }, false), '/swim.png');
    assert.equal(url({ defId: 'hero', skin: 'gone' }), '/swim.png');
    setWardrobe(p, 'hero', { pick: 'look_dark' });
    assert.equal(url({ defId: 'hero' }), '/base.png', '玩家不能选仅剧情的立绘');
    assert.deepEqual(choices(p, defs.get('hero')).map(l => l.name), ['泳装']);
    setWardrobe(p, 'hero', { pick: 'mine', own: [{ id: 'mine', name: '自己的', portrait: '' }] });
    assert.equal(url({ defId: 'hero' }), '/base.png', '没有图片时用默认立绘');
    setWardrobe(p, 'hero', {});
    assert.equal('wardrobe' in p, false);
});

test('本关角色设定：登场时换立绘并强化，资料卡不变；其他途径登场的也生效', () => {
    const { p, map, hero, battle } = fixture();
    setRole(map, 'hero', { look: 'look_dark', boost: { name: '觉醒', hp: 50, effects: [{ type: 'atk_up', value: 30 }] } });
    const b = battle(), [u] = b.units;
    assert.deepEqual([u.skin, u.skinName, u.maxHp, u.hp, E.stat(u, 'atk')], ['look_dark', '黑化', 150, 150, 13]);
    assert.deepEqual([hero.hp, hero.traits.length], [100, 0]);
    assert.match(buildBattleContext(b, { map: true, stats: true }), /现在的模样：黑化[\s\S]*临时强化（本场战斗）【觉醒】：最大HP\+50%、ATK\+30%/);
    applyManualChange(b, { type: 'spawn', defId: 'hero', x: 3, y: 3 }, p);
    assert.equal(b.units.at(-1).maxHp, 150);
    setRole(map, 'hero', {});
    assert.equal('roles' in map, false);
    assert.equal('roles' in battle(), false);
});

test('同名强化取代而不叠加；到期后恢复最大 HP', () => {
    const { battle } = fixture(), b = battle(), [u] = b.units;
    grantBoost(u, { name: 'A', hp: 50, effects: [{ type: 'atk_up', value: 50 }] }, 2);
    grantBoost(u, { name: 'A', hp: 100, effects: [{ type: 'atk_up', value: 20 }] }, 2);
    assert.deepEqual([u.maxHp, u.hp, E.stat(u, 'atk'), u.traits.length], [200, 200, 12, 1]);
    nextTurn(b);
    assert.equal(u.traits[0].turns, 1);
    const ev = nextTurn(b);
    assert.deepEqual([u.maxHp, u.hp, E.stat(u, 'atk'), u.traits.length], [100, 100, 10, 0]);
    assert.ok(ev.some(e => e.type === 'statusEnd' && e.effects.includes('A') && e.maxHp === 100));
});

test('剧情：切换立绘、临时强化与台词表情', () => {
    const { p, map, battle } = fixture();
    setScript(map, [{ name: '觉醒', when: { type: 'start' }, do: [
        { type: 'talk', who: 'hero', text: '咦', look: 'look_swim' }, { type: 'talk', who: 'hero', text: '嗯' },
        { type: 'look', who: 'hero', look: 'look_dark' }, { type: 'talk', who: 'hero', text: '哼' },
        { type: 'boost', who: 'hero', name: '暴走', desc: '黑气缠身', hp: 20, effects: [{ type: 'atk_up', value: 50 }, { type: 'nope', value: 1 }], turns: 0 }] }]);
    assert.equal('look' in map.script[0].do[1], false, '没有指定表情时不留字段');
    assert.deepEqual(scriptProblems(map, p.units, p.terrains), []);
    const b = battle(), before = structuredClone(b), ev = E.openBattle(b), [u] = b.units;
    assert.deepEqual(ev.filter(e => e.type === 'story').flatMap(e => e.parts.map(x => x.who.skin)), ['look_swim', undefined, 'look_dark']);
    assert.deepEqual([u.skin, u.maxHp, u.hp, E.stat(u, 'atk')], ['look_dark', 120, 120, 15]);
    const text = ev.map(formatEvent).join('\n');
    assert.match(text, /艾琳.*的模样变成了「黑化」/); assert.match(text, /获得临时强化【暴走】（最大HP\+20%、ATK\+50%）：黑气缠身/);
    const frames = [...actionFrames(before, b, ev, { cutin: () => true })], show = frames.filter(f => f.cutin);
    assert.deepEqual(show.map(f => [f.cutin.text, f.battle.units[0].skin, f.battle.units[0].maxHp]), [['黑化', 'look_dark', 100], ['暴走', 'look_dark', 120]]);
    p.units[0].looks = [];
    assert.ok(scriptProblems(map, p.units, p.terrains).some(x => x.includes('立绘不存在')));
});

test('补齐字段：清理已删除单位的设定；没有内容时不留字段', () => {
    const { p, map } = fixture();
    map.roles = { gone: { look: 'x' }, hero: { look: 'look_dark', boost: null } };
    p.wardrobe = { gone: { pick: 'x' }, hero: { pick: 'look_swim' } };
    p.units[1].looks = [];
    normalizeRoles(p);
    assert.deepEqual(map.roles, { hero: { look: 'look_dark' } });
    assert.deepEqual(Object.keys(p.wardrobe), ['hero']);
    assert.equal('looks' in p.units[1], false);
    const q = structuredClone(p); delete q.wardrobe;
    assert.ok(sameContent(p, q)); assert.equal(embedStamp(p), embedStamp(q), '皮肤不影响角色卡版本判断');
});

test('写卡格式：立绘、角色设定和剧情往返一致，写错时报错', () => {
    const raw = { format: DESIGN_FORMAT, name: 'x', units: [
        { name: '艾琳', side: 'player', portrait: 'https://a/b.png', looks: [{ name: '黑化', portrait: 'https://a/d.png', hidden: true }] }, { name: '兽人', side: 'enemy' }],
    maps: [{ name: 'm', legend: { '.': '平原' }, rows: ['.....', '.....', '.....'], placements: [{ unit: '艾琳', x: 1, y: 1 }, { unit: '兽人', x: 5, y: 3 }],
        roles: [{ unit: '艾琳', look: '黑化', boost: { name: '觉醒', hp: 10, effects: [{ type: 'atk_up', value: 30 }] } }],
        script: [{ name: '开场', when: { type: 'start' }, do: [{ type: 'talk', who: '艾琳', text: '…', look: '黑化' }, { type: 'look', who: '艾琳', look: '黑化' }, { type: 'boost', who: '艾琳', name: '暴走', effects: [{ type: 'def_up', value: 20 }], turns: 2 }] }] }] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    const [hero] = profile.units, [m] = profile.maps, id = hero.looks[0].id;
    assert.deepEqual([m.roles[hero.id].look, m.script[0].do[0].look, m.script[0].do[1].look], [id, id, id]);
    const back = designFromProfile(profile);
    assert.deepEqual(back.units[0].looks, raw.units[0].looks);
    assert.equal(back.maps[0].roles[0].look, '黑化');
    const again = buildFromDesign(back);
    assert.deepEqual(again.errors, []);
    assert.deepEqual([again.profile.maps[0].roles, again.profile.maps[0].script], [m.roles, m.script]);
    raw.maps[0].roles[0].look = '没有'; raw.maps[0].script[0].do[1].look = '没有'; raw.units[0].looks.push({ name: '空' });
    const bad = buildFromDesign(raw).errors.join('\n');
    assert.match(bad, /roles 中「艾琳」没有立绘「没有」/); assert.match(bad, /「艾琳」没有立绘「没有」/); assert.match(bad, /looks\[空\] 没有图片/);
});
