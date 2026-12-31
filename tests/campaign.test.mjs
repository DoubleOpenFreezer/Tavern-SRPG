import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeMap, makeProfile, defaultSettings } from '../src/defaults.js';
import * as E from '../src/engine.js';
import * as C from '../src/campaign.js';
import { growthConfig } from '../src/growth.js';
import { composeMessage } from '../src/narrator.js';
import { embedStamp, sameContent } from '../src/embed.js';
import { normalizeProfile } from '../src/st.js';
import { buildFromDesign, designFromProfile } from '../src/creator.js';

function setup(reward) {
    const p = makeProfile({ name: '战役', units: [
        makeUnit({ id: 'h', name: '主角', side: 'player', squad: true, growth: growthConfig({ enabled: true, baseXp: 100, stepXp: 0 }) }),
        makeUnit({ id: 'k', name: '佣兵', side: 'player' }), makeUnit({ id: 'f', name: '敌兵', side: 'enemy' })] });
    p.maps = ['甲', '乙', '支线', '丙'].map(name => makeMap({ name, w: 5, h: 5, tiles: Array(25).fill('plain'), placements: [{ unitId: 'h', x: 0, y: 0 }, { unitId: 'f', x: 4, y: 4 }] }));
    p.ordered = true; p.maps[2].free = true;
    if (reward) p.maps[0].reward = reward;
    return normalizeProfile(p);
}
const win = (p, m, turn = 3) => ({ ...E.createBattle(m, p.units, p.terrains), result: 'victory', turn });
const labels = p => p.maps.map(m => C.stageLabel(p, m));

test('按顺序解锁；不受限制的地图随时可打；通过后默认选下一关', () => {
    const p = setup();
    assert.deepEqual(labels(p), ['1. 甲', '🔒 2. 乙', '支线', '🔒 3. 丙']);
    C.commitClear(p, win(p, p.maps[0], 5));
    assert.deepEqual(labels(p), ['✓ 1. 甲', '2. 乙', '支线', '🔒 3. 丙']);
    assert.equal(C.nextMap(p).name, '乙');
    C.commitClear(p, win(p, p.maps[0], 4)); C.commitClear(p, win(p, p.maps[0], 9));
    assert.deepEqual(C.clearOf(p, p.maps[0]), { times: 3, turn: 4 });
    delete p.ordered;
    assert.deepEqual(labels(p), ['✓ 甲', '乙', '支线', '丙']);
    assert.equal(C.nextMap(p).name, '甲');
    C.markCleared(p, p.maps[0].id, false);
    assert.equal('cleared' in p, false);
});

test('跳关：解锁后面的关，不算通过也不发奖励；可以回来打或取消', () => {
    const p = setup({ xp: 150, items: [], text: '' }), [a, b, , d] = p.maps, stamp = embedStamp(p);
    C.skipTo(p, d);
    assert.deepEqual(labels(p), ['⏭ 1. 甲', '⏭ 2. 乙', '支线', '3. 丙']);
    assert.deepEqual([C.nextMap(p), C.clearedCount(p), C.skippedCount(p), p.units[0].growth.level], [d, 0, 2, 1]);
    assert.equal(embedStamp(p), stamp, '不影响角色卡版本判断');
    assert.deepEqual(normalizeProfile(structuredClone(p)).skipped, [a.id, b.id]);
    assert.equal(C.commitClear(p, win(p, a)).got.length, 1, '回来打通仍有首次奖励');
    assert.deepEqual(labels(p), ['✓ 1. 甲', '⏭ 2. 乙', '支线', '3. 丙']);
    C.unskip(p, b);
    assert.equal('skipped' in p, false);
    assert.equal(C.lockedBy(p, d), b);
    assert.deepEqual([C.stageAfter(p, b), C.stageAfter(p, d)], [d, null]);
    C.skipTo(p, d); C.resetCleared(p);
    assert.deepEqual(labels(p), ['1. 甲', '🔒 2. 乙', '支线', '🔒 3. 丙']);
});

test('奖励：经验、道具、文字；首次才发，或每次都发；战败和放弃不算', () => {
    const p = setup(), item = p.items[0], m = p.maps[0];
    C.setReward(m, { xp: 150, items: [{ item: item.id, count: 2 }, { item: 'gone', count: 1 }], text: '王国的信任' });
    for (const result of ['defeat', null]) assert.equal(C.commitClear(p, { ...win(p, m), result }), null);
    const { got, first } = C.commitClear(p, win(p, m));
    assert.equal(first, true);
    assert.deepEqual([p.units[0].growth.level, p.units[0].growth.xp, item.extra], [2, 50, 2]);
    assert.equal(got.length, 3);
    assert.deepEqual(C.commitClear(p, win(p, m)).got, []);
    assert.equal(item.extra, 2);
    m.reward.repeat = true;
    C.commitClear(p, win(p, m));
    assert.equal(item.extra, 4);
});

test('获胜时把道具和文字奖励告诉 LLM，不写经验值', () => {
    const p = setup({ xp: 150, items: [], text: '王国的信任' }), s = defaultSettings();
    const b = { ...win(p, p.maps[0]), rewardNote: C.rewardNote(p, p.maps[0]) };
    const msg = result => composeMessage({ ...b, result }, [{ type: 'result', turn: 3, result, reason: '' }], s);
    assert.match(msg('victory'), /通过奖励[^\n]*\n王国的信任/);
    assert.doesNotMatch(msg('victory'), /150/);
    assert.doesNotMatch(msg('defeat'), /王国的信任/);
});

test('没有设置时不留字段；通过记录不影响角色卡版本判断，顺序会', () => {
    const p = normalizeProfile(makeProfile({ maps: [makeMap({ reward: { xp: 0, items: [], text: ' ' }, free: false })] }));
    assert.deepEqual(['ordered' in p, 'cleared' in p, 'reward' in p.maps[0], 'free' in p.maps[0]], [false, false, false, false]);
    const c = structuredClone(p); C.markCleared(c, c.maps[0].id, true);
    assert.equal(embedStamp(c), embedStamp(p)); assert.equal(sameContent(c, p), true);
    c.ordered = true;
    assert.notEqual(embedStamp(c), embedStamp(p)); assert.equal(sameContent(c, p), false);
});

test('写卡格式往返与报错', () => {
    const p = setup();
    C.setReward(p.maps[0], { xp: 200, items: [{ item: p.items[0].id, count: 3 }], text: '钥匙', repeat: true });
    const raw = designFromProfile(p), again = buildFromDesign(raw);
    assert.deepEqual(again.errors, []);
    const back = designFromProfile(again.profile);
    assert.equal(back.ordered, true);
    assert.equal(back.maps[2].free, true);
    assert.deepEqual(back.maps[0].reward, { xp: 200, items: [{ item: p.items[0].name, count: 3 }], text: '钥匙', repeat: true });
    raw.maps[0].reward.items = [{ item: '不存在', count: 0 }];
    const { errors } = buildFromDesign(raw);
    assert.ok(errors.some(e => e.includes('不存在')) && errors.some(e => e.includes('count')));
});
