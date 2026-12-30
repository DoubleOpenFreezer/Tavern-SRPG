import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeMap, makeItem, makeProfile, defaultItems, defaultRules, DEFAULT_TERRAINS } from '../src/defaults.js';
import * as E from '../src/engine.js';
import * as I from '../src/items.js';
import { growthConfig } from '../src/growth.js';
import { normalizeProfile } from '../src/st.js';
import { embedStamp, sameContent } from '../src/embed.js';
import { formatEvent } from '../src/narrator.js';
import { sceneText, eventWeight } from '../src/scene.js';
import { actionFrames } from '../src/ui/action-process.js';
import { recordCheckpoint, rewindBattle } from '../src/history.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';

const rules = defaultRules();
const [potion, manual, bomb, banner] = defaultItems();

function battle({ fog = false, extra = [] } = {}) {
    const hero = makeUnit({ id: 'h', name: '勇者', side: 'player', hp: 40, vision: 3 });
    const mate = makeUnit({ id: 'm', name: '友军', side: 'ally', hp: 30, vision: 3 });
    const foe = makeUnit({ id: 'f', name: '敌兵', side: 'enemy', hp: 20 });
    const at = [['h', 0, 0], ['m', 4, 0], ['f', 7, 0], ['f', 7, 1], ['f', 11, 5], ...extra];
    const map = makeMap({ w: 12, h: 6, fog: { enabled: fog, ai: true }, placements: at.map(([unitId, x, y]) => ({ unitId, x, y })) });
    map.tiles = Array(72).fill('plain');
    return E.createBattle(map, [hero, mate, foe], DEFAULT_TERRAINS);
}

test('potion heals an injured player unit without spending its action and is limited per battle', () => {
    const b = battle(), hero = b.units[0];
    assert.deepEqual(I.itemTiles(b, potion), [], '满血时没有目标');
    b.units[1].hp = 1;
    assert.deepEqual(I.itemTiles(b, potion), [], '只能给自己的角色用');
    for (let i = 0; i < 3; i++) { hero.hp = 5; I.useItem(b, potion, 0, 0, rules); assert.equal(hero.hp, 25); }
    assert.equal(hero.acted, false);
    assert.equal(I.itemLeft(potion, b), 0);
    hero.hp = 5;
    assert.throws(() => I.useItem(b, potion, 0, 0, rules), /用完/);
    assert.equal(I.commitItems([potion], b), 0, '每场补满的道具不扣资料卡');
});

test('range is measured from the nearest friendly unit, allies included', () => {
    const b = battle(), dart = makeItem({ target: 'enemy', range: 3, damage: 5 });
    assert.deepEqual(I.itemTiles(b, dart), [[7, 0]], '只有离友军 3 格的敌人');
    b.units[1].hp = 0;
    assert.deepEqual(I.itemTiles(b, dart), []);
    assert.throws(() => I.useItem(b, dart, 7, 0, rules), /不能对这里/);
});

test('bomb damages every enemy in the area, spares friends and can end the battle', () => {
    const b = battle(), [hero, mate, f1, f2, f3] = b.units;
    mate.x = 6;
    const ev = I.useItem(b, bomb, 7, 0, rules);
    assert.deepEqual([f1.hp, f2.hp, f3.hp, mate.hp], [14, 14, 20, 30]);
    assert.match(formatEvent(ev), /使用道具【炸弹】.*目标 \(8,1\).*敌兵.* 受到 6 点伤害（HP 20→14）/);
    assert.ok(!/\d/.test(sceneText(b, ev).replace(/敌兵\S/g, '')), '场景描写不含数值');
    assert.equal(eventWeight(b, ev), 2);
    f3.hp = 0; f1.hp = f2.hp = 1;
    I.useItem(b, bomb, 7, 0, rules);
    assert.equal(E.commit(b, null).at(-1).result, 'victory');
    assert.equal(hero.hp, 40);
});

test('banner buffs friends for this turn and the next', () => {
    const b = battle(), [hero, mate] = b.units, atk = E.stat(hero, 'atk');
    I.useItem(b, banner, 2, 0, rules);
    assert.ok(E.stat(hero, 'atk') > atk);
    assert.equal(mate.statuses[0].turns, 2);
    assert.throws(() => I.useItem(battle(), banner, 8, 0, rules), /没有可作用的目标/);
});

test('fog: unseen enemies are not selectable, blind throws still cost a use and hits reveal', () => {
    const b = battle({ fog: true }), dart = makeItem({ target: 'enemy', damage: 5 });
    const far = b.units[4];
    assert.equal(E.visibleTo(b, 'P', far), false);
    assert.ok(!I.itemTiles(b, dart).some(([x]) => x === 11));
    const long = makeItem({ ...bomb, range: 0 });
    assert.equal(I.itemIntoFog(b, long, 11, 0), true);
    assert.equal(I.useItem(b, long, 11, 0, rules).results.length, 0);
    assert.equal(I.itemLeft(long, b), 1);
    I.useItem(b, long, 11, 5, rules);
    assert.equal(E.visibleTo(b, 'P', far), true);
});

test('uses are restored by rewind and only finite items are deducted afterwards', () => {
    const flare = makeItem({ id: 'x', target: 'tile', damage: 1, uses: 3, left: 2, refill: false });
    let b = battle();
    recordCheckpoint(b, { kind: 'start' });
    I.useItem(b, flare, 7, 0, rules);
    assert.equal(I.itemLeft(flare, b), 1);
    assert.equal(I.itemLeft(flare, rewindBattle(b, b.history[0].id)), 2);
    assert.equal(flare.left, 2);
    I.commitItems([flare], b);
    assert.equal(flare.left, 1);
});

test('playback shows item damage and buffs', () => {
    const b = battle(), before = structuredClone(b);
    const ev = I.useItem(b, bomb, 7, 0, rules);
    const frames = [...actionFrames(before, b, [ev])];
    assert.equal(frames.at(-1).battle.units[2].hp, 14);
    assert.equal(frames.at(-1).effects[0].text, '−6');
});

test('combat manual gives xp outside battle to growing squad members only', () => {
    const def = makeUnit({ side: 'player', squad: true, hp: 20, growth: growthConfig({ enabled: true, baseXp: 40, stepXp: 0, xpRate: 200, maxLevel: 3 }) });
    const book = structuredClone(manual), hp = def.hp;
    assert.match(I.useCampItem(book, def), /获得 100 经验，Lv\.1 → Lv\.3/);
    assert.equal(book.left, 2);
    assert.ok(def.hp > hp && def.growth.gained.hp === def.hp - hp);
    assert.throws(() => I.useCampItem(book, def), /已满级/);
    assert.throws(() => I.useCampItem(book, makeUnit({ side: 'player' })), /小队/);
    assert.equal(book.left, 2, '失败时不消耗');
    assert.throws(() => I.useItem(battle(), book, 0, 0, rules), /战斗外/);
});

test('old profiles get default items without changing the card fingerprint', () => {
    const old = makeProfile({ id: 'p' }); delete old.items;
    const now = normalizeProfile(structuredClone(old));
    assert.deepEqual(now.items, defaultItems());
    // 与 v0.35 算出的指纹一致，处理过的旧卡不会再问一次
    assert.equal(embedStamp({ id: 'p', name: '旧卡', desc: '', terrains: [], unitTypes: [], units: [], maps: [], rules: { a: 1 } }), '6mnjs31h0bzh1');
    const used = structuredClone(now); used.items[1].left = 0;
    assert.ok(sameContent(used, now), '剩余次数不算内容差异');
    assert.deepEqual(normalizeProfile(makeProfile({ items: [] })).items, []);
});

test('creator design: default items, custom items, errors and round trip', () => {
    const base = { format: DESIGN_FORMAT, name: 'x' };
    assert.deepEqual(buildFromDesign(base).profile.items, defaultItems());
    assert.deepEqual(buildFromDesign({ ...base, items: [] }).profile.items, []);
    const items = [{ name: '毒瓶', target: 'enemy', range: 3, uses: 2, refill: false, effects: [{ type: 'poison', value: 10, turns: 3 }] }];
    const { profile, errors } = buildFromDesign({ ...base, items });
    assert.deepEqual(errors, []);
    assert.equal(profile.items[0].left, 2);
    const again = buildFromDesign(designFromProfile(profile));
    assert.deepEqual(again.errors, []);
    assert.deepEqual(again.profile.items, profile.items);
    assert.equal(designFromProfile(buildFromDesign(base).profile).items, undefined);
    assert.match(buildFromDesign({ ...base, items: [{ name: 'a', effects: [{ type: 'heal' }], uses: 200 }] }).errors.join(), /不能用于道具.*uses 的值 200/);
});

test('drops: pools match enemy kinds, roll once, survive undo and respect cheats', () => {
    const mk = () => { const b = battle(); b.dropSeed = 's'; return b; };
    const b = mk(), [hero, , f1, f2, f3] = b.units;
    const at = (from, id = '', chance = 100) => makeItem({ id: `${from}${id}`, drops: [{ from, id, chance }] });
    f1.atkType = 'magical'; f2.maxHp = 60; f3.typeId = 't';
    assert.deepEqual([f1, f2, f3].map(u => I.dropChance(b, manual, u)), [15, 25, 0]);
    assert.deepEqual([f1, f2, f3].map(u => I.dropChance(b, at('type', 't'), u)), [0, 0, 100]);
    assert.equal(I.dropChance(b, at('unit', 'f'), f1), 100);
    const items = [at('all'), at('elite'), at('all', '', 0)];
    items[2].id = 'never';
    f2.hp = 0; hero.hp = 0;
    const [ev, ...more] = I.rollDrops(b, items);
    assert.deepEqual([more.length, ev.items.map(i => i.id)], [0, ['all', 'elite']]);
    assert.match(formatEvent(ev), /敌兵.*掉落了【新道具】/);
    assert.deepEqual(I.rollDrops(b, items), []);
    assert.equal(I.itemLeft(items[0], b), 2, '本场马上可用');
    f1.hp = 0;
    assert.deepEqual(I.rollDrops(b, items, { manual: true }), []);
    // 同一种子结果固定；概率大致准确
    const half = [at('all', '', 50)];
    const roll = seed => { const x = mk(); x.dropSeed = seed; x.units[2].hp = 0; return I.rollDrops(x, half).length; };
    assert.equal(roll('a'), roll('a'));
    const n = Array.from({ length: 1000 }, (_, i) => roll(`seed${i}`)).reduce((x, y) => x + y);
    assert.ok(n > 430 && n < 570, String(n));
});

test('settlement: base uses first, then drops, then stock; loot is kept only on victory', () => {
    const settle = (item, used, got, result) => {
        const i = makeItem({ id: 'x', uses: 2, left: 2, extra: 1, ...item });
        I.commitItems([i], { itemsUsed: { x: used }, itemsGot: { x: got }, result });
        return [i.left, i.extra];
    };
    assert.deepEqual(settle({}, 2, 2, 'victory'), [2, 3]);
    assert.deepEqual(settle({}, 3, 2, 'victory'), [2, 2]);
    assert.deepEqual(settle({}, 5, 2, 'victory'), [2, 0]);
    assert.deepEqual(settle({}, 3, 2, null), [2, 1]);
    assert.deepEqual(settle({ refill: false }, 3, 0, 'defeat'), [0, 0]);
    const book = structuredClone(manual), def = makeUnit({ side: 'player', squad: true, growth: growthConfig({ enabled: true }) });
    Object.assign(book, { left: 0, extra: 1 });
    I.useCampItem(book, def);
    assert.equal(I.itemLeft(book), 0);
});

test('creator drops resolve unit and type names and round trip', () => {
    const raw = { format: DESIGN_FORMAT, name: 'x', unitTypes: [{ name: '法师' }], units: [{ name: '巨龙', side: 'enemy' }],
        items: [{ name: '药', damage: 1, drops: [{ from: 'all', chance: 10 }, { from: '法师', chance: 20 }, { from: '巨龙', chance: 100 }] }] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    assert.deepEqual(profile.items[0].drops.map(d => [d.from, d.id]), [['all', ''], ['type', profile.unitTypes[0].id], ['unit', profile.units[0].id]]);
    assert.deepEqual(buildFromDesign(designFromProfile(profile)).profile.items, profile.items);
    raw.items[0].drops = [{ from: '史莱姆', chance: 200 }];
    assert.match(buildFromDesign(raw).errors.join(), /chance.*来源「史莱姆」/);
});
