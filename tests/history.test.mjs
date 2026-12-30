import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flatDefaults as defaultSettings } from '../src/defaults.js';
import * as E from '../src/engine.js';
import { recordCheckpoint, rewindBattle, onLine, MAX_CHECKPOINTS } from '../src/history.js';
import { composeMessage } from '../src/narrator.js';

const S = defaultSettings();
S.narration.style = 'detail'; // 这里检查逐条描写的文本；场景描写见 scene.test.mjs

function battle() {
    const b = E.createBattle(S.maps[0], S.units, S.terrains);
    recordCheckpoint(b, { chat: 3, kind: 'start' });
    return b;
}

test('回溯到开战存档：战场恢复，存档列表保留并记录回溯前的进度', () => {
    const b = battle();
    const knight = b.units.find(u => u.side === 'player');
    E.doMove(b, knight, knight.x, knight.y);
    knight.hp = 1;
    b.pending.push(...E.endPlayerPhase(b, S.rules, () => 0.5));
    recordCheckpoint(b, { chat: 5 });
    b.llm = { proposals: null, applied: { snapshot: structuredClone(b) } };
    const before = structuredClone(b);

    const next = rewindBattle(b, b.history[0].id, { chat: 8 });
    assert.deepEqual(b, before, '原战斗不变');
    assert.equal(next.turn, 1);
    assert.equal(next.phase, 'player');
    assert.equal(next.units.find(u => u.uid === knight.uid).hp, knight.maxHp);
    assert.equal(next.units.find(u => u.uid === knight.uid).acted, false);
    assert.equal(next.llm, undefined);
    assert.deepEqual(next.history.map(c => c.kind), ['start', 'turn', 'rewind']);
    assert.equal(next.history[2].chat, 8);
    assert.ok(!('history' in next.history[2].state), '存档不嵌套存档');
    assert.equal(next.pending.at(-1).type, 'rewind');
    assert.match(composeMessage(next, next.pending, S), /【需要描写的行动】[\s\S]*战场回到第 1 回合我方阶段开始时的状态（原进度为第 2 回合）/);

    // 回溯前的进度保留了当时的待发送行动，可以回去
    const back = rewindBattle(next, next.history[2].id);
    assert.equal(back.turn, 2);
    assert.equal(back.units.find(u => u.uid === knight.uid).hp, 1);
    assert.ok(back.pending.some(e => e.type === 'phase'));
    assert.ok(back.pending.at(-1).restore);
});

test('回合存档：战斗结束或非我方阶段不记录；超出上限保留开战存档', () => {
    const b = battle();
    b.result = 'victory';
    assert.equal(recordCheckpoint(b), null);
    b.result = null; b.phase = 'enemy';
    assert.equal(recordCheckpoint(b), null);
    b.phase = 'player';
    for (let i = 2; i < MAX_CHECKPOINTS + 10; i++) { b.turn = i; recordCheckpoint(b); }
    assert.equal(b.history.length, MAX_CHECKPOINTS);
    assert.equal(b.history[0].kind, 'start');
    assert.equal(b.history.at(-1).turn, MAX_CHECKPOINTS + 9);
    assert.equal(new Set(b.history.map(c => c.id)).size, MAX_CHECKPOINTS);
    assert.equal(rewindBattle(b, 'missing'), null);
});

test('回溯后重打到同一回合：新存档与旧进度的存档分开，技能冷却各自正确', () => {
    for (const legacy of [false, true]) {
        const strip = b => { if (legacy) { delete b.line; b.history.forEach(c => { delete c.state.line; }); } };
        let b = battle();
        const cd = x => x.units[0].skills[0].cdLeft;
        const next = () => { b.turn += 1; recordCheckpoint(b); strip(b); };
        const current = () => b.history.filter(c => onLine(b, c)).map(c => [c.turn, cd(c.state)]);
        next();
        b.units[0].skills[0].cdLeft = 4;
        next(); next();
        assert.deepEqual(current(), [[1, 0], [2, 0], [3, 4], [4, 4]]);
        const before = b.history.at(-1).id;
        b = rewindBattle(b, b.history.find(c => c.turn === 2).id);
        assert.deepEqual(current(), [[1, 0], [2, 0]]);
        next();
        assert.deepEqual(current(), [[1, 0], [2, 0], [3, 0]], '旧进度的第 3 回合不算当前进度');
        assert.equal(b.history.length, 6, '旧进度的存档仍然保留');
        b = rewindBattle(b, before);
        assert.equal(cd(b), 4);
        if (!legacy) assert.deepEqual(current(), [[1, 0], [2, 0], [3, 4], [4, 4]], '回到旧进度后，那条线成为当前进度');
    }
});

test('存档超出上限时先丢弃旧进度的存档', () => {
    let b = battle();
    for (let i = 2; i <= 10; i++) { b.turn = i; recordCheckpoint(b); }
    b = rewindBattle(b, b.history[1].id);
    for (let i = 3; i <= 14; i++) { b.turn = i; recordCheckpoint(b); }
    assert.equal(b.history.length, MAX_CHECKPOINTS);
    assert.deepEqual(b.history.filter(c => onLine(b, c)).map(c => c.turn), Array.from({ length: 14 }, (_, i) => i + 1));
});
