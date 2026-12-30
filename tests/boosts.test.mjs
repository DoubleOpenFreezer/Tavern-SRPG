import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeItem, defaultItems } from '../src/defaults.js';
import * as G from '../src/growth.js';
import * as I from '../src/items.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';

const tonic = (stats, over = {}) => I.normalizeItem(makeItem({ name: '秘药', when: 'camp', stats, uses: 9, left: 9, ...over }));
const unit = over => makeUnit({ name: '主角', side: 'player', squad: true, hp: 1000, atk: 400, def: 20, mov: 5, ...over });

test('秘药直接提高数值，不需要开启成长，只能给小队角色用', () => {
    const u = unit(), t = tonic({ atk: 30, mov: 1, def: 0, bogus: 5 });
    assert.deepEqual(t.stats, { atk: 30, mov: 1 });
    assert.match(I.itemSummary(t), /永久 ATK\+30 MOV\+1/);
    assert.match(I.useCampItem(t, u), /永久 ATK\+30 MOV\+1/);
    I.useCampItem(t, u);
    assert.deepEqual([u.atk, u.mov, t.left], [460, 7, 7]);
    assert.deepEqual(u.boosts, { atk: 60, mov: 2 });
    assert.throws(() => I.useCampItem(t, unit({ squad: false })), /小队/);
    assert.equal(t.left, 7);
    G.removeBoosts(u);
    assert.deepEqual([u.atk, u.mov, 'boosts' in u], [400, 5, false]);
});

test('负数有下限，按实际变化记录；没有任何变化时不消耗', () => {
    const u = unit(), t = tonic({ def: -50 });
    I.useCampItem(t, u);
    assert.deepEqual([u.def, u.boosts.def], [0, -20]);
    assert.throws(() => I.useCampItem(t, u), /不能再降低/);
    assert.equal(t.left, 8);
    G.removeBoosts(u);
    assert.equal(u.def, 20);
});

test('同时给经验：没开成长或已满级时只提高数值', () => {
    const t = tonic({ hp: 100 }, { xp: 100 });
    const g = unit({ growth: G.growthConfig({ enabled: true }) }), max = unit({ growth: G.growthConfig({ enabled: true, level: 20 }) });
    assert.match(I.useCampItem(t, g), /永久 HP\+100，获得 100 经验，Lv\.1 → Lv\.2/);
    assert.doesNotMatch(I.useCampItem(t, max), /经验/);
    assert.doesNotMatch(I.useCampItem(t, unit()), /经验/);
    const atk = g.atk;
    G.resetGrowth(g);
    assert.deepEqual([g.hp, g.atk < atk, g.boosts.hp], [1100, true, 100], '重置成长不影响秘药');
});

test('撤销剧情成长时保留之后用的秘药', () => {
    const u = unit(); I.useCampItem(tonic({ atk: 10 }), u);
    const old = structuredClone(u);
    u.atk += 200; I.useCampItem(tonic({ atk: 30 }), u);
    const back = G.keepGrowth(old, u);
    assert.deepEqual([back.atk, back.boosts.atk], [440, 40]);
});

test('没有 stats 的道具不留字段；写卡格式往返与报错', () => {
    assert.ok(defaultItems().map(I.normalizeItem).every(i => !('stats' in i)));
    const raw = { format: DESIGN_FORMAT, name: 'x', items: [{ name: '力量秘药', when: 'camp', stats: { atk: 30, def: -5 } }] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    assert.deepEqual(designFromProfile(profile).items[0].stats, { atk: 30, def: -5 });
    const bad = stats => buildFromDesign({ ...raw, items: [{ name: 'a', when: 'camp', stats }] }).errors.join();
    assert.match(bad({ atk: 1.5 }), /stats\.atk/);
    assert.match(bad({ luck: 1 }), /luck/);
    assert.match(bad({ atk: 0 }), /没有任何效果/);
    assert.match(buildFromDesign({ ...raw, items: [{ name: 'a', damage: 1, stats: { atk: 1 } }] }).errors.join(), /只能用于战斗外/);
});
