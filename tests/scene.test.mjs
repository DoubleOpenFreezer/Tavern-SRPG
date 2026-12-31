import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flatDefaults as defaultSettings, DEFAULT_HEADER, DETAIL_HEADER, headerFor } from './helpers/small.mjs';
import * as E from '../src/engine.js';
import { composeMessage } from '../src/narrator.js';
import { eventWeight, heroView, isKeyMoment, onlyMoves, pickFocus } from '../src/scene.js';
import { battleMessageTitle } from '../src/ui/chat-messages.js';

const S = defaultSettings();
const setup = () => {
    const b = E.createBattle(S.maps[0], S.units, S.terrains);
    const [knight, archer, gob] = b.units;
    return { b, knight, archer, gob };
};
const ref = u => ({ uid: u.uid, name: u.name, side: u.side, object: !!u.object, keyTarget: !!u.keyTarget });
const hit = (a, t, from, to, more = {}) => ({ type: 'attack', turn: 1, actor: ref(a), target: ref(t), atkType: 'physical', hit: true, damage: from - to, hpBefore: from, hpAfter: to, killed: to === 0, counter: null, ...more });
const move = (u, x, y, terrain) => ({ type: 'move', turn: 1, actor: ref(u), from: { x: 0, y: 0 }, to: { x, y }, terrain, fromTerrain: '平原' });
const body = msg => msg.slice(msg.indexOf('〔战场'));

test('场景描写：击败列为重点，走位只留最终位置，正文没有坐标、HP 和回合切换', () => {
    const { b, knight, archer, gob } = setup();
    const msg = body(composeMessage(b, [
        move(archer, 1, 1, '平原'), move(archer, 2, 1, '森林'),
        { type: 'phase', turn: 1, phase: 'enemy' },
        { type: 'wait', turn: 1, actor: ref(archer), terrain: '森林' },
        hit(knight, gob, 9, 0),
    ], S));
    const [focus, rest] = msg.split('【描写重点】')[1].split('【其余经过');
    assert.match(focus, /骑士.*攻击哥布林A.*被击败/);
    assert.match(rest, /走位：法师\S*到了森林/);
    assert.doesNotMatch(msg, /到了平原|待命|阶段|\(\d+,\d+\)|HP|点伤害/);
});

test('场景描写：最多三个重点，同一对单位的多次交锋合并', () => {
    const { b, knight, archer, gob } = setup();
    const S = structuredClone(defaultSettings()); S.narration.duel = false;
    gob.maxHp = 100;
    const chip = [hit(archer, gob, 100, 97), hit(archer, gob, 97, 94), hit(archer, gob, 94, 94, { hit: false, damage: 0 })];
    const big = Array.from({ length: 5 }, () => hit(knight, gob, 90, 40));
    assert.equal(pickFocus(b, [...chip, ...big], S.narration).size, 3);
    const calm = body(composeMessage(b, chip, S));
    assert.equal(pickFocus(b, chip, S.narration).size, 1, '没有看点时只取一件');
    assert.match(calm, /没有大的变化/);
    const sized = structuredClone(S); sized.narration.length = 'medium';
    assert.match(body(composeMessage(b, chip, sized)), /用一小段[\s\S]*150–250 字/);
    const msg = body(composeMessage(b, [...chip, ...big], S));
    assert.match(msg, /接连攻击哥布林A，哥布林A只受了点擦伤/);
    assert.match(body(composeMessage(b, [...chip, ...big], sized)), /300–500 字/);
    for (const text of [calm, msg]) assert.doesNotMatch(text, /篇幅|\d 字|用一小段/, '默认不要求字数，由预设决定');
});

test('伤势描述与实际结果一致：护盾、濒危、未命中', () => {
    const { b, knight, gob } = setup();
    const text = e => body(composeMessage(b, [e], S));
    assert.match(text(hit(gob, knight, 32, 32, { absorbed: 5 })), /被护盾挡下/);
    assert.match(text(hit(gob, knight, 32, 3)), /被重创，濒临倒下/);
    assert.match(text(hit(gob, knight, 32, 32, { hit: false, damage: 0 })), /闪开/);
});

test('关键时刻：击败、我方重伤、增援、胜负触发；普通交锋累积到设定的回合数', () => {
    const { b, knight, archer, gob } = setup();
    b.turn = 2;
    const key = events => isKeyMoment(b, events, S);
    assert.equal(key([hit(knight, gob, 18, 15)]), false);
    assert.equal(key([hit(knight, gob, 9, 0)]), true);
    assert.equal(key([hit(gob, knight, 12, 5)]), true, '跌破三成');
    assert.equal(key([hit(gob, knight, 5, 4)]), false, '已经重伤时不反复触发');
    assert.equal(key([{ ...hit(knight, gob, 9, 0), fog: true }]), false, '迷雾中的行动不泄露');
    assert.ok(eventWeight(b, hit(gob, archer, 5, 0)) > eventWeight(b, hit(archer, gob, 5, 0)));
    b.turn = 4;
    assert.equal(key([hit(knight, gob, 18, 15)]), true);
    const s = structuredClone(S); s.send.quietTurns = 0;
    assert.equal(isKeyMoment(b, [hit(knight, gob, 18, 15)], s), false);
});

test('关闭的类别不会成为重点；不简要告知时完全省略', () => {
    const { b, knight, gob } = setup();
    const s = structuredClone(S);
    s.narration.enemy = false;
    const events = [hit(gob, knight, 32, 3), hit(knight, gob, 18, 15)];
    assert.match(composeMessage(b, events, s).split('【其余经过')[1], /哥布林A攻击骑士/);
    s.narration.brief = false;
    assert.doesNotMatch(composeMessage(b, events, s), /哥布林A攻击骑士/);
});

test('实际战斗的事件都能写成场景，不漏出数值，也会折叠成卡片', () => {
    const { b } = setup();
    const events = [{ type: 'mission', turn: 1, text: '歼灭战' }];
    for (let i = 0; i < 6 && !b.result; i++) events.push(...E.endPlayerPhase(b, S.rules, () => 0.5));
    const msg = composeMessage(b, events, S);
    assert.doesNotMatch(body(msg), /undefined|NaN|null|\d→\d|\(\d+,\d+\)/);
    assert.ok(battleMessageTitle({ is_user: true, mes: msg }));
});

test('默认开头跟随描写方式切换，自定义开头保留', () => {
    const s = structuredClone(S);
    s.send.header = DETAIL_HEADER; // 旧版本存下的默认值
    assert.equal(headerFor(s), DEFAULT_HEADER);
    s.narration.style = 'detail';
    assert.equal(headerFor(s), DETAIL_HEADER);
    s.send.header = '我的开头';
    assert.equal(headerFor(s), '我的开头');
});

test('只有走位：移动、待命与回合切换算，伏击、踩到有害地形和交战不算', () => {
    const { knight, gob } = setup();
    const move = { type: 'move', actor: knight };
    assert.equal(onlyMoves([{ type: 'mission' }, { type: 'phase' }, move, { type: 'wait', actor: knight }, { type: 'fogActivity' }]), true);
    for (const e of [{ ...move, ambush: true }, { type: 'terrainDamage', actor: knight }, hit(knight, gob, 18, 15), { type: 'manual' }]) assert.equal(onlyMoves([move, e]), false);
});

const withFocus = (focus, more = {}) => { const s = structuredClone(S); Object.assign(s.narration, { focus }, more); return s; };

test('聚焦主角：重点只选主角的行动，别处只留大事；自动描写由主角触发', () => {
    const { b, knight, archer, gob } = setup();
    b.turn = 1; archer.aliases = '{{user}}';
    const mine = hit(archer, gob, 18, 15), kill = hit(knight, gob, 9, 0), poke = hit(knight, gob, 18, 16);
    const s = withFocus('hero');
    assert.deepEqual([...pickFocus(b, [mine, kill], s.narration)], [mine]);
    const msg = body(composeMessage(b, [mine, kill, move(knight, 1, 1, '森林')], s));
    assert.match(msg.split('【主角之外')[1].split('\n\n')[0], /被击败/);
    assert.doesNotMatch(msg, /到了森林/);
    assert.match(msg, new RegExp(`【叙述聚焦】\n紧跟主角${archer.name}〈{{user}}〉`));
    assert.equal(isKeyMoment(b, [kill], s), false);
    assert.equal(isKeyMoment(b, [hit(gob, archer, 12, 5)], s), true);
    assert.equal(isKeyMoment(b, [hit(gob, knight, 5, 0)], s), true, '同伴倒下');
    // 只有别人的小动作：不罗列，但仍给出局势与聚焦要求
    const quiet = body(composeMessage(b, [poke], s));
    assert.match(quiet, /此刻局势[\s\S]*叙述聚焦/); assert.doesNotMatch(quiet, /接连|受了|擦伤/);
    // 「生成描写」选中的交战优先
    assert.deepEqual([...pickFocus(b, [mine, poke], s.narration, { force: e => e === poke })], [poke]);
    // 指定的主角优先于别名
    knight.hero = true;
    assert.deepEqual([...pickFocus(b, [mine, kill], s.narration)], [kill]);
    // 主角倒下的那一刻照写，之后按均衡
    knight.hp = 0;
    assert.equal(heroView(b, [hit(gob, knight, 5, 0)], s.narration).units[0], knight);
    assert.equal(heroView(b, [mine], s.narration), null);
});

test('聚焦全局：重点更多并分给不同角色；均衡时消息不变；逐条描写同样支持', () => {
    const { b, knight, archer, gob } = setup();
    gob.maxHp = 100;
    const big = u => hit(u, gob, 90, 40);
    const events = [big(archer), big(knight), big(knight), big(knight), big(knight), big(knight)];
    const picked = pickFocus(b, events, withFocus('global', { duel: false }).narration);
    assert.ok(picked.size === 5 && picked.has(events[0]));
    assert.match(composeMessage(b, events, withFocus('global')), /整个战场/);
    assert.doesNotMatch(composeMessage(b, events, S), /叙述聚焦/);
    archer.aliases = '{{user}}';
    const detail = composeMessage(b, [big(archer), big(knight)], withFocus('hero', { style: 'detail' }));
    const [main, bg] = detail.split('【需要描写的行动】')[1].split('【背景信息');
    assert.ok(main.includes(`${archer.name}`) && !main.includes(`${knight.name} `) && bg.includes(knight.name));
});

test('攻防来回：同一对单位的交锋连成一段并附写法要求；聚焦主角时只写主角的交战；可以关闭', () => {
    const { b, knight, archer, gob } = setup();
    knight.aliases = '{{user}}';
    const counter = { hit: true, damage: 4, hpBefore: 32, hpAfter: 28, killed: false };
    const events = [hit(knight, gob, 18, 14, { counter }), hit(archer, gob, 14, 12), hit(gob, knight, 28, 24)];
    const focus = msg => msg.split('【描写重点】')[1].split('\n\n')[0];
    const msg = body(composeMessage(b, events, withFocus('hero')));
    assert.match(focus(msg), /对.*先后 2 次交锋：\(1\).*反击.*。\(2\).*攻击骑士/);
    assert.doesNotMatch(focus(msg), new RegExp(archer.name));
    assert.match(msg, /【交战写法】[\s\S]*一来一回[\s\S]*镜头留在主角/);
    assert.doesNotMatch(msg, /没有大的变化/);
    assert.doesNotMatch(composeMessage(b, events, withFocus('hero', { duel: false })), /交战写法|先后/);
    assert.doesNotMatch(composeMessage(b, [move(knight, 1, 1, '森林')], S), /交战写法/);
    // 「生成描写」只写选中的交战
    assert.deepEqual([...pickFocus(b, events, S.narration, { force: e => e === events[2] })], [events[2]]);
    assert.match(composeMessage(b, events, withFocus('balanced', { style: 'detail' })), /【交战写法】\n交战要像/);
});

test('应对与受击：反击不写成防御，防御不带反击；按伤势要求受击反应', () => {
    const { b, knight, gob } = setup();
    for (const u of [knight, gob]) { u.hp = u.maxHp = 100; }
    const rules = { ...S.rules, variance: 0, hitEnabled: false, counter: true };
    const fight = reaction => { const c = structuredClone(b), [k, g] = [knight, gob].map(u => E.getUnit(c, u.uid)); g.x = k.x + 1; g.y = k.y; return [c, E.doAttack(c, g, k, rules, () => 0.5, reaction)]; };
    const parts = ([c, ev], s = S) => { const msg = body(composeMessage(c, [ev], s)); return [msg.split('【描写重点】')[1]?.split('\n\n')[0], msg.split('【应对与受击】')[1].split('\n\n')[0], msg]; };

    const [counter, note, msg] = parts(fight('counter'));
    assert.match(counter, /骑士没有防御，.*挨了这一下后反击，哥布林A?没有防御/);
    assert.doesNotMatch(counter, /防御架势/);
    assert.match(note, /防御了就不会反击/);
    assert.match(note, /骑士——/); assert.match(note, /哥布林A?——/);
    assert.doesNotMatch(msg.split('【交战写法】')[1], /格挡/);
    const [defend] = parts(fight('defend'));
    assert.match(defend, /摆出防御架势/); assert.doesNotMatch(defend, /反击|没有防御/);

    // 伤势越重反应越强；关闭「攻防来回」和逐条描写时同样附上
    const level = (from, to) => parts([b, hit(gob, knight, from, to)])[1];
    assert.match(level(100, 95), /骑士——擦伤/); assert.match(level(100, 50), /骑士——重创/); assert.match(level(20, 0), /骑士——倒下/);
    assert.match(parts([b, hit(gob, knight, 100, 50)], withFocus('balanced', { duel: false }))[1], /骑士——重创/);
    assert.match(parts([b, hit(gob, knight, 100, 50)], withFocus('balanced', { style: 'detail' }))[1], /骑士——重创/);
    // 没打中时不要求受击反应；没有交战时不附
    assert.doesNotMatch(parts([b, { ...hit(gob, knight, 100, 100), hit: false }])[1], /——/);
    assert.doesNotMatch(composeMessage(b, [move(knight, 1, 1, '森林')], S), /应对与受击/);
});

test('播放过的剧情对话只作前情：不触发描写、不算重点；带提示的剧情照旧', () => {
    const { b, knight, gob } = setup();
    b.turn = 2;
    const talk = { type: 'story', turn: 1, title: '开场', parts: [{ who: ref(knight), text: '小心埋伏' }, { who: null, text: '风起' }] };
    const noted = { ...talk, parts: [...talk.parts, { note: true, text: '伏笔' }] };
    assert.ok(onlyMoves([talk]) && !onlyMoves([noted]));
    assert.equal(isKeyMoment(b, [talk], S), false); assert.equal(isKeyMoment(b, [noted], S), true);
    b.turn = 9;
    assert.equal(isKeyMoment(b, [talk], S), false, '保留下来的旧对话不会让平淡回合提前触发');
    const msg = composeMessage(b, [talk, hit(knight, gob, 18, 15)], S);
    assert.match(msg.split('【已经播放过的剧情对话')[1], /不要复述[\s\S]*小心埋伏[\s\S]*旁白：风起/);
    assert.doesNotMatch(msg, /【剧情提示/);
    assert.match(composeMessage(b, [talk], S), /无需描写，请继续推进剧情/);
});
