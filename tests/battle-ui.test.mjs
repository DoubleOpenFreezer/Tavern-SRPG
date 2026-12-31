import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSettings, META_KEY, makeUnit, makeMap, makeSkill } from './helpers/small.mjs';
import { newBattleUi, renderBattleTab } from '../src/ui/battle.js';
import * as E from '../src/engine.js';
import { formatEvent } from '../src/narrator.js';
import { usePortraits } from '../src/ui/dom.js';
import { renderProfilesTab } from '../src/ui/profiles-tab.js';

// Minimal DOM for exercising the real battle renderer and its event handlers.
class TestNode {
    constructor(tag = '', text = '') {
        this.tag = tag;
        this.text = text;
        this.children = [];
        this.style = {};
        this.dataset = {};
        this.disabled = false;
        this.checked = false;
        this.listeners = {};
        this.classes = new Set();
        this.classList = { add: name => this.classes.add(name), remove: name => this.classes.delete(name), contains: name => this.classes.has(name) };
    }
    get firstChild() { return this.children[0]; }
    get firstElementChild() { return this.children.find(c => c.tag) || null; }
    get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
    set textContent(value) { this.text = String(value); this.children = []; }
    // 与真实 DOM 一样：插入已有父节点的节点时先从原位置移走
    append(...children) {
        for (const child of children) { child.parent?.removeChild(child); child.parent = this; this.children.push(child); }
    }
    insertBefore(child, ref) {
        child.parent?.removeChild(child);
        child.parent = this;
        const i = this.children.indexOf(ref);
        this.children.splice(i < 0 ? this.children.length : i, 0, child);
    }
    remove() { this.parent?.removeChild(this); }
    focus() { document.activeElement = this; }
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
    addEventListener(type, listener) { this.listeners[type] = listener; }
    setAttribute(key, value) {
        this[key] = value;
        if (key.startsWith('data-')) this.dataset[key.slice(5)] = String(value);
    }
}

function find(node, predicate) {
    if (predicate(node)) return node;
    for (const child of node.children) {
        const found = find(child, predicate);
        if (found) return found;
    }
}

function setup(t) {
    const context = { chatId: 'test-chat', chatMetadata: {}, saveMetadataDebounced() { saves++; } };
    let saves = 0;
    const setGlobal = (key, value) => {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        t.after(() => {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        });
    };
    setGlobal('Node', TestNode);
    setGlobal('document', {
        createElement: tag => new TestNode(tag),
        createTextNode: text => new TestNode('', text),
        getElementById: () => null,
    });
    setGlobal('window', { toastr: { success() {} } });
    setGlobal('SillyTavern', { getContext: () => context });
    const settings = defaultSettings();
    settings.bindings['char:test.png'] = settings.profiles[0].id;
    context.characterId = 0;
    context.characters = [{ name: '测试角色', avatar: 'test.png' }];
    context.extensionSettings = { tavern_srpg: settings };
    settings.ui.animate = false; // 常规交互测试即时结算；回放另行验证。
    settings.send.timing = 'key'; // 回合结束时的询问另行验证
    settings.ui.confirmDefense = false; // 交互选择另行验证，常规测试自动响应。
    const root = new TestNode('div');
    let injections = 0;
    const app = {
        settings, data: settings.profiles[0], bs: newBattleUi(),
        panel: new TestNode('div'),
        cellFor: () => 32,
        updateInjection() { injections++; },
        render() { renderBattleTab(this, root); },
    };
    const click = label => {
        const seek = () => find(root, n => n.tag === 'button' && n.textContent === label);
        let button = seek();
        // 不常用的操作收在右上角的按钮里
        for (const drawer of ['more', 'records']) {
            if (button) break;
            const old = app.bs.drawer;
            app.bs.drawer = drawer; app.render(); button = seek();
            if (!button) { app.bs.drawer = old; app.render(); }
        }
        assert.ok(button, `Missing button: ${label}`);
        return button.listeners.click();
    };
    app.render();
    return { app, root, context, click, saves: () => saves, injections: () => injections };
}

test('开战前选择难度：记住选择，并用于这场战斗', t => {
    const { app, root, context, click } = setup(t);
    let saved = 0;
    app.save = () => { saved++; };
    const row = find(root, n => n.classes.has('tsrpg-difficulty'));
    find(row, n => n.tag === 'select').listeners.change({ target: { value: 'hard' } });
    assert.deepEqual([app.settings.difficulty.level, saved], ['hard', 1]);
    assert.ok(root.textContent.includes('敌人 HP +15%'));
    click('开始战斗');
    const b = context.chatMetadata[META_KEY], enemy = b.units.find(u => u.side === 'enemy' && !u.object);
    assert.equal(b.difficulty.level, 'hard');
    assert.equal(enemy.maxHp, Math.round(app.data.units.find(u => u.id === enemy.defId).hp * 1.15));
    app.bs.drawer = 'info'; app.render();
    assert.ok(root.textContent.includes('难度：困难'));
});

test('开始战斗后显示棋盘，并可选择单位和待机', t => {
    const { app, root, context, click } = setup(t);
    click('开始战斗');
    const battle = context.chatMetadata[META_KEY];
    assert.equal(battle.active, true);
    assert.equal(battle.profileId, app.data.id);
    assert.ok(root.textContent.includes('第 1 回合'));
    const board = find(root, n => n.classes.has('tsrpg-board'));
    assert.equal(board.children.length, battle.w * battle.h);
    const unit = battle.units.find(u => u.side === 'player');
    const cell = board.children[unit.y * battle.w + unit.x];
    board.listeners.mousedown({ button: 0, target: { closest: () => cell } });
    assert.equal(app.bs.sel, unit.uid);
    assert.equal(app.bs.mode, 'move');
    click('原地行动');
    click('待机');
    assert.equal(unit.acted, true);
    assert.ok(find(root, n => n.classes.has('tsrpg-board')));
});

test('回溯回到之前回合的战场，聊天不受影响，可撤销返回', async t => {
    const { app, root, context, click } = setup(t);
    app.settings.send.autoOnEndTurn = false;
    context.chat = [{}, {}];
    click('开始战斗');
    const battle = context.chatMetadata[META_KEY];
    battle.units.forEach(u => { if (u.side === 'player') u.acted = true; });
    await click('结束回合');
    assert.equal(battle.turn, 2);
    assert.deepEqual(battle.history.map(c => [c.kind, c.turn]), [['start', 1], ['turn', 2]]);
    battle.units.find(u => u.side === 'player').hp = 1;
    context.chat.push({}, {});
    click('回溯');
    const rows = app.panel.children.at(-1);
    assert.ok(rows.textContent.includes('开战 · 第 1 回合'));
    assert.ok(rows.textContent.includes('聊天第 2 楼'));
    const buttons = [];
    find(rows, n => { if (n.tag === 'button' && n.textContent === '回到这里') buttons.push(n); return false; });
    buttons.at(-1).listeners.click(); // 列表从新到旧，最后一个是开战
    const now = context.chatMetadata[META_KEY];
    assert.notEqual(now, battle);
    assert.equal(now.turn, 1);
    assert.ok(now.units.filter(u => u.side === 'player').every(u => u.hp === u.maxHp && !u.acted));
    assert.equal(context.chat.length, 4);
    assert.equal(now.history.at(-1).kind, 'rewind');
    click('记录');
    assert.ok(root.textContent.includes('战斗回溯'));
    assert.equal(app.rewindDialog, null);
    click('撤销');
    assert.equal(context.chatMetadata[META_KEY].turn, 2);
});

test('回溯列表把旧进度的存档单独列出', async t => {
    const { app, context, click } = setup(t);
    app.settings.send.autoOnEndTurn = false;
    click('开始战斗');
    const now = () => context.chatMetadata[META_KEY];
    const end = async () => { now().units.forEach(u => { u.hp = u.maxHp; if (u.side === 'player') u.acted = true; }); await click('结束回合'); };
    await end();
    click('回溯');
    assert.ok(!app.panel.children.at(-1).textContent.includes('回溯前的旧进度'));
    const buttons = [];
    find(app.panel.children.at(-1), n => { if (n.tag === 'button' && n.textContent === '回到这里') buttons.push(n); return false; });
    buttons.at(-1).listeners.click();
    await end();
    click('回溯');
    const [current, old] = app.panel.children.at(-1).textContent.split('回溯前的旧进度');
    assert.equal(current.match(/第 2 回合开始/g).length, 1);
    assert.equal(old.match(/第 2 回合开始/g).length, 1);
});

test('速攻技能在移动前即可使用，不消耗行动，结算后仍可移动', async t => {
    const { app, root, context, click } = setup(t);
    const hero = app.data.units.find(u => u.side === 'player' && u.kind !== 'object');
    hero.skills = [makeSkill({ id: 'rage', name: '鼓舞', kind: 'support', target: 'self', quick: true, effects: [{ type: 'atk_up', value: 30, turns: 2 }] })];
    app.render();
    click('开始战斗');
    const b = context.chatMetadata[META_KEY];
    const unit = b.units.find(u => u.defId === hero.id);
    const board = find(root, n => n.classes.has('tsrpg-board'));
    board.listeners.mousedown({ button: 0, target: { closest: () => board.children[unit.y * b.w + unit.x] } });
    assert.equal(app.bs.mode, 'move');
    await find(root, n => n.classes.has('tsrpg-act') && n.textContent.includes('鼓舞')).listeners.click();
    assert.ok(E.hasStatus(unit, 'atk_up'));
    assert.equal(unit.acted, false);
    assert.equal(app.bs.sel, unit.uid, '仍然选中');
    assert.equal(app.bs.mode, 'move', '回到移动步骤');
    assert.ok(find(root, n => n.classes.has('tsrpg-act') && n.disabled && /鼓舞.*本回合已用/.test(n.textContent)));
    click('原地行动');
    click('待机');
    assert.equal(unit.acted, true);
});

test('移动前可用的技能：移动前就能点，放完移动范围变大，移动后只能待机', async t => {
    const { app, root, context, click } = setup(t);
    const hero = app.data.units.find(u => u.side === 'player' && u.kind !== 'object');
    hero.skills = [makeSkill({ id: 'dash', name: '疾走', kind: 'support', target: 'self', effects: [{ type: 'mov_up', value: 2, turns: 1 }] })];
    app.render();
    click('开始战斗');
    const b = context.chatMetadata[META_KEY], unit = b.units.find(u => u.defId === hero.id);
    const press = (x, y) => { const board = find(root, n => n.classes.has('tsrpg-board')); board.listeners.mousedown({ button: 0, target: { closest: () => board.children[y * b.w + x] } }); };
    press(unit.x, unit.y);
    const before = E.reachable(b, unit).size;
    await find(root, n => n.classes.has('tsrpg-act') && n.textContent.includes('疾走')).listeners.click();
    assert.deepEqual([unit.acted, app.bs.sel, app.bs.mode], [false, unit.uid, 'move']);
    assert.ok(E.reachable(b, unit).size > before);
    assert.ok(root.textContent.includes('还可以移动'));
    press(unit.x, unit.y - 1);
    assert.equal(app.bs.mode, 'action');
    assert.ok(find(root, n => n.classes.has('tsrpg-act') && n.disabled && /攻击.*行动已用/.test(n.textContent)));
    click('撤销移动');
    const now = context.chatMetadata[META_KEY], again = now.units.find(u => u.uid === unit.uid);
    assert.ok(E.isSpent(now, again) && !again.moved);
    click('不移动，结束行动');
    assert.equal(again.acted, true);
});

test('小窗结束战斗需要明确确认，取消保留进度，旧确认不能清除新战斗', t => {
    const { app, root, context, click, saves } = setup(t);
    app.settings.ui.layout = 'compact';
    app.render();
    click('开始战斗');
    const battle = context.chatMetadata[META_KEY];
    const beforeSave = saves();
    assert.ok(!root.textContent.includes('结束战斗'), '结束战斗入口默认收起');
    const dialogClick = label => {
        const node = find(app.panel, n => n.tag === 'button' && n.textContent === label);
        assert.ok(node);
        node.listeners.click();
    };
    click('结束战斗');
    assert.equal(context.chatMetadata[META_KEY], battle);
    assert.equal(saves(), beforeSave);
    assert.equal(document.activeElement.textContent, '继续战斗');
    dialogClick('继续战斗');
    assert.equal(context.chatMetadata[META_KEY], battle);
    assert.equal(app.endBattleDialog, null);
    click('结束战斗');
    const newerBattle = structuredClone(battle);
    context.chatMetadata[META_KEY] = newerBattle;
    dialogClick('确认结束战斗');
    assert.equal(context.chatMetadata[META_KEY], newerBattle);
    click('结束战斗');
    dialogClick('确认结束战斗');
    assert.equal(context.chatMetadata[META_KEY], undefined);
    assert.ok(root.textContent.includes('开始战斗'));
});

test('战斗中的世界书绑定从当前资料卡同步，变更时保存并更新注入', t => {
    const { app, context, click, saves, injections } = setup(t);
    click('开始战斗');
    const battle = context.chatMetadata[META_KEY];
    const def = app.data.units.find(d => battle.units.some(u => u.defId === d.id));
    const units = battle.units.filter(u => u.defId === def.id);
    for (const binding of [{ book: '人物', label: '骑士', keys: ['罗兰'] }, null]) {
        def.wb = binding;
        const beforeSave = saves(), beforeInjection = injections();
        app.render();
        for (const unit of units) {
            assert.deepEqual(unit.wb, binding);
            if (binding) assert.notEqual(unit.wb, binding);
        }
        assert.equal(saves(), beforeSave + 1);
        assert.equal(injections(), beforeInjection + 1);
        app.render();
        assert.equal(saves(), beforeSave + 1, 'unchanged bindings do not save again');
        assert.equal(injections(), beforeInjection + 1);
    }
});

test('战斗小窗只显示地图和操作，仍可行动、结束回合并恢复完整界面', async t => {
    const { app, root, context, click } = setup(t);
    app.settings.ui.layout = 'compact';
    app.settings.send.autoOnEndTurn = false;
    app.render();
    assert.ok(!root.textContent.includes('资料卡：'));
    click('开始战斗');
    const battle = context.chatMetadata[META_KEY];
    assert.ok(!root.textContent.includes('待发送的行动'));
    assert.ok(!find(root, n => n.tag === 'textarea') && !root.textContent.includes('战斗记录'));
    const board = find(root, n => n.classes.has('tsrpg-board'));
    assert.equal(board.children.length, battle.w * battle.h);
    const unit = battle.units.find(u => u.side === 'player');
    const cell = board.children[unit.y * battle.w + unit.x];
    board.listeners.mousedown({ button: 0, target: { closest: () => cell } });
    click('原地行动');
    click('待机');
    assert.equal(unit.acted, true);
    for (const other of battle.units.filter(u => u.side === 'player' && !u.acted && !u.object)) {
        const nextBoard = find(root, n => n.classes.has('tsrpg-board'));
        const nextCell = nextBoard.children[other.y * battle.w + other.x];
        nextBoard.listeners.mousedown({ button: 0, target: { closest: () => nextCell } });
        click('原地行动');
        click('待机');
    }
    await click('结束回合');
    assert.equal(battle.turn, 2);
    assert.ok(find(root, n => n.classes.has('tsrpg-board')));
    app.settings.ui.layout = 'float';
    app.render();
    assert.ok(!find(root, n => n.classes.has('tsrpg-side')), '宽窗口没有右侧面板');
    assert.ok(!root.textContent.includes('待发送的行动'));
    find(root, n => n.tag === 'button' && n.textContent.startsWith('记录')).listeners.click();
    assert.ok(root.textContent.includes('待发送的行动'));
    assert.ok(find(root, n => n.tag === 'textarea'));
    assert.equal(context.chatMetadata[META_KEY], battle);
});

for (const layout of ['float', 'compact']) {
    test(`${layout}：移动与行动过程锁定操作，播放完成后恢复操作`, async t => {
        const { app, root, context, click } = setup(t);
        app.settings.ui.layout = layout;
        app.settings.ui.animate = true;
        const renderedFrames = [];
        const render = app.render.bind(app);
        app.render = () => {
            render();
            if (app.bs.playback) renderedFrames.push(app.bs.playback.label);
        };
        t.mock.method(globalThis, 'setTimeout', callback => { callback(); return 0; });
        app.render();
        click('开始战斗');
        const b = context.chatMetadata[META_KEY];
        const hero = b.units.find(u => u.side === 'player');
        let board = find(root, n => n.classes.has('tsrpg-board'));
        board.listeners.mousedown({ button: 0, target: { closest: () => board.children[hero.y * b.w + hero.x] } });
        const oldX = hero.x;
        board = find(root, n => n.classes.has('tsrpg-board'));
        board.listeners.mousedown({ button: 0, target: { closest: () => board.children[hero.y * b.w + oldX + 1] } });
        assert.ok(app.bs.busy);
        assert.ok(find(root, n => n.tag === 'button' && n.textContent === '跳过过程'));
        assert.ok(!find(root, n => n.classes.has('tsrpg-actions')));
        const undo = find(root, n => n.tag === 'button' && n.textContent === '撤销');
        assert.ok(undo.disabled);
        for (let i = 0; i < 100 && app.bs.busy; i++) await Promise.resolve();
        assert.equal(app.bs.busy, null);
        assert.equal(app.bs.playback, null);
        assert.equal(hero.x, oldX + 1);
        await click('待机');
        assert.ok(renderedFrames.some(label => label.includes('移动')));
        assert.ok(renderedFrames.some(label => label.includes('待机')));
        assert.equal(hero.acted, true);
        assert.equal(app.bs.busy, null);
    });

    test(`${layout}：仅结算回合跳过LLM指挥官和自动发送`, async t => {
        const { app, root, context, click } = setup(t);
        let llmCalls = 0;
        context.generateQuietPrompt = async () => { llmCalls++; return ''; };
        app.settings.ui.layout = layout;
        app.settings.llm.commander.enemy = true;
        app.settings.llm.commander.ally = true;
        app.settings.send.autoOnEndTurn = true;
        app.render();
        click('开始战斗');
        const b = context.chatMetadata[META_KEY];
        for (const u of b.units.filter(u => u.side === 'player')) u.acted = true;
        await click('仅结算回合');
        assert.equal(b.turn, 2);
        assert.ok(b.pending.length > 2, '行动保留待稍后发送');
        assert.equal(app.panel.children.length, 0, '不打开自动发送预览');
        assert.equal(app.bs.busy, null);
        assert.equal(llmCalls, 0, '不能调用后台LLM指挥官');
        assert.ok(find(root, n => n.classes.has('tsrpg-board')));
    });

    test(`${layout}：手动修改HP、放置单位并撤销，资料卡不变`, t => {
        const { app, root, context, click } = setup(t);
        app.settings.ui.layout = layout;
        app.render();
        click('开始战斗');
        const dataBefore = structuredClone(app.data);
        click('手动修改');
        let b = context.chatMetadata[META_KEY];
        const hero = b.units.find(u => u.side === 'player');
        const board = find(root, n => n.classes.has('tsrpg-board'));
        const cell = board.children[hero.y * b.w + hero.x];
        board.listeners.mousedown({ button: 0, target: { closest: () => cell } });
        const hpField = find(root, n => n.tag === 'label' && n.children[0]?.textContent === '当前HP');
        const hpInput = find(hpField, n => n.tag === 'input');
        hpInput.listeners.change({ target: { value: String(hero.hp - 5) } });
        assert.equal(hero.hp, hero.maxHp - 5);
        click('撤销');
        b = context.chatMetadata[META_KEY];
        assert.equal(b.units.find(u => u.uid === hero.uid).hp, hero.maxHp);
        const panel = find(root, n => n.classes.has('tsrpg-manual-panel'));
        find(panel, n => n.tag === 'select').listeners.change({ target: { value: 'spawn' } });
        const newBoard = find(root, n => n.classes.has('tsrpg-board'));
        const count = b.units.length;
        newBoard.listeners.mousedown({ button: 0, target: { closest: () => newBoard.children[b.w * 2] } });
        assert.equal(b.units.length, count + 1);
        click('退出手动修改');
        assert.equal(app.bs.cheat, false);
        assert.deepEqual(app.data, dataBefore);
    });
}

test('玩家移动到致命熔岩后立即判负，不能继续选择攻击或技能', t => {
    const { app, root, context, click } = setup(t);
    click('开始战斗');
    const b = context.chatMetadata[META_KEY];
    const hero = b.units.find(u => u.side === 'player');
    for (const other of b.units.filter(u => u.side === 'player' && u !== hero)) other.hp = 0;
    hero.hp = 1;
    const targetIndex = hero.y * b.w + hero.x + 1;
    b.tiles[targetIndex] = 'lava';
    let board = find(root, n => n.classes.has('tsrpg-board'));
    board.listeners.mousedown({ button: 0, target: { closest: () => board.children[hero.y * b.w + hero.x] } });
    board = find(root, n => n.classes.has('tsrpg-board'));
    board.listeners.mousedown({ button: 0, target: { closest: () => board.children[targetIndex] } });
    assert.equal(hero.hp, 0);
    assert.equal(b.result, 'defeat');
    assert.equal(app.bs.mode, 'idle');
    assert.equal(app.bs.sel, null);
    assert.ok(b.pending.some(e => e.type === 'result' && e.result === 'defeat'));
    assert.ok(!find(root, n => n.classes.has('tsrpg-actions')));
});

function setupExchange(t, range = 1) {
    const env = setup(t);
    const { app, click } = env;
    app.data.units = [
        makeUnit({ id: 'p', name: '勇者', hp: 100, atk: 20, def: 0, mov: 0 }),
        makeUnit({ id: 'e', name: '兽人', side: 'enemy', hp: 100, atk: 20, def: 0, mov: 0, ai: 'stationary', rangeMin: range, rangeMax: range }),
    ];
    app.data.maps = [makeMap({ w: 4, h: 1, placements: [{ unitId: 'p', x: 0, y: 0 }, { unitId: 'e', x: range, y: 0 }] })];
    Object.assign(app.data.rules, { hitEnabled: false, variance: 0, counter: true });
    app.settings.send.autoOnEndTurn = false;
    app.render(); click('开始战斗');
    return env;
}

/** 受击窗口：右侧的一种应对方式；可选时返回按钮 */
const answer = (app, name) => find(app.panel, n => n.tag === 'button' && n.classes.has('tsrpg-way') && n.textContent.startsWith(name));
const canAnswer = (app, name) => !answer(app, name).disabled;
const reply = (app, name) => { answer(app, name).listeners.click(); find(app.panel, n => n['data-key'] === 'fight').listeners.click(); };

async function waitForReaction(app) {
    for (let i = 0; i < 100 && !app.bs.cancelReaction; i++) await Promise.resolve();
    assert.ok(app.bs.cancelReaction, '敌方攻击应暂停等待玩家');
}

test('选择攻击对象只显示预览，取消不结算，确认战斗后才扣血和反击', async t => {
    const { app, root, context, click } = setupExchange(t);
    const b = context.chatMetadata[META_KEY], [hero, foe] = b.units;
    let board = find(root, n => n.classes.has('tsrpg-board'));
    board.listeners.mousedown({ button: 0, target: { closest: () => board.children[0] } });
    click('原地行动');
    board = find(root, n => n.classes.has('tsrpg-board'));
    board.listeners.mousedown({ button: 0, target: { closest: () => board.children[1] } });
    assert.equal(hero.hp, 100); assert.equal(foe.hp, 100);
    // 血条预览：交战双方的 HP 变化与血条上标出的伤害，以及棋盘上闪烁的预计损失
    assert.equal(root.textContent.split('100 → 80').length - 1, 2, '双方各显示 HP 变化');
    assert.equal(root.textContent.split('−20').length - 1, 2, '双方血条上标出将损失的 HP');
    const duel = find(root, n => n.classes.has('tsrpg-duel')).textContent;
    assert.match(duel, /命中 100%.*攻击方式.*命中 100%.*应对方式反击/, '命中和伤害写在出手的一方');
    const ghosts = [];
    find(root, n => { if (n.classes.has('ghost')) ghosts.push(n); return false; });
    assert.equal(ghosts.length, 2, '棋盘上攻击者和目标的血条都标出预计损失');
    click('取消');
    assert.equal(hero.hp, 100); assert.equal(foe.hp, 100);
    board = find(root, n => n.classes.has('tsrpg-board'));
    board.listeners.mousedown({ button: 0, target: { closest: () => board.children[1] } });
    await click('战斗');
    assert.equal(hero.hp, 80); assert.equal(foe.hp, 80);
    assert.equal(app.bs.engagement, null);
});

test('战斗表现 ON：单独描写本次交战，标为已描写；开战信息随这次发送', async t => {
    const { app, root, context, click } = setupExchange(t);
    const sent = [];
    const input = { value: '', dispatchEvent() {} };
    // 与酒馆一致：发送后清空输入框
    document.getElementById = id => id === 'send_textarea' ? input : id === 'send_but' ? { click: () => { sent.push(input.value); input.value = ''; } } : null;
    const b = context.chatMetadata[META_KEY];
    let board = find(root, n => n.classes.has('tsrpg-board'));
    board.listeners.mousedown({ button: 0, target: { closest: () => board.children[0] } });
    click('原地行动');
    board = find(root, n => n.classes.has('tsrpg-board'));
    board.listeners.mousedown({ button: 0, target: { closest: () => board.children[1] } });
    assert.equal(find(root, n => n.role === 'switch')['aria-checked'], 'false', '默认只结算');
    click('ONOFF');
    assert.equal(app.settings.ui.battleScene, true, '记住开关');
    await click('战斗');
    assert.equal(sent.length, 1);
    const focus = sent[0].split('【描写重点】')[1].split('【')[0];
    assert.match(focus, /勇者攻击兽人.*反击/);
    assert.ok(!focus.includes('任务'), '先前的行动不要求详细描写');
    assert.match(sent[0].split('【描写重点】')[0], /任务 歼灭/, '先前的行动作为须知附上');
    assert.ok(!b.pending.some(e => e.type === 'mission'), '开战信息不再重复发送');
    assert.deepEqual(b.pending.filter(e => e.type !== 'phase').map(e => [e.type, e.described]), [['attack', true]], '留着，之后注明已经描写过');
    click('记录');
    assert.match(root.textContent, /【已描写】/);

    // 下次发送只包含之后的行动
    app.settings.send.mode = 'send';
    b.units[0].acted = false; b.units[0].moved = false;
    app.render();
    board = find(root, n => n.classes.has('tsrpg-board'));
    board.listeners.mousedown({ button: 0, target: { closest: () => board.children[0] } });
    click('原地行动');
    click('待机');
    click('发送给 LLM');
    assert.equal(sent.length, 2);
    assert.match(sent[1], /【已经描写过的交战（[^）]*不要重写[^）]*）】\n· 勇者攻击兽人/);
    assert.ok(!sent[1].includes('【描写重点】') && !sent[1].includes('【交战写法】'), '不要求再写一遍');
    assert.deepEqual(b.pending, []);
    assert.ok(!sent[1].includes('任务：'));
    assert.match(sent[1], /本次战场变化无需描写/);
});

for (const response of ['反击', '防御']) {
    test(`敌方普通攻击暂停，玩家选择${response}后继续结算`, async t => {
        const { app, context, click } = setupExchange(t);
        app.settings.ui.confirmDefense = true;
        const b = context.chatMetadata[META_KEY], [hero, foe] = b.units;
        hero.acted = true;
        const run = click('仅结算回合');
        await waitForReaction(app);
        assert.equal(hero.hp, 100); assert.equal(foe.hp, 100);
        assert.ok(app.panel.classes.has('tsrpg-reaction-open'));
        assert.ok(canAnswer(app, '反击'));
        reply(app, response);
        await run;
        assert.equal(hero.hp, response === '防御' ? 90 : 80);
        assert.equal(foe.hp, response === '防御' ? 100 : 80);
        assert.equal(b.turn, 2);
        assert.equal(app.bs.busy, null);
        assert.equal(app.bs.cancelReaction, null);
        assert.equal(app.panel.children.length, 0);
        assert.ok(!app.panel.classes.has('tsrpg-reaction-open'));
    });
}

test('射程不够时只有防御；取消回合恢复原有战场，不留下等待状态', async t => {
    const { app, context, click } = setupExchange(t, 2);
    app.settings.ui.confirmDefense = true;
    const b = context.chatMetadata[META_KEY];
    b.units[0].acted = true;
    const before = structuredClone(b);
    const run = click('仅结算回合');
    await waitForReaction(app);
    assert.ok(!canAnswer(app, '反击') && canAnswer(app, '防御'));
    find(app.panel, n => n.tag === 'button' && n.textContent === '取消本次回合').listeners.click();
    await run;
    const restored = context.chatMetadata[META_KEY];
    assert.equal(restored.turn, before.turn);
    assert.deepEqual(restored.units, before.units);
    assert.equal(app.bs.busy, null);
    assert.equal(app.bs.cancelReaction, null);
});

test('等待防御时切换聊天不能结算到新战场', async t => {
    const { app, context, click } = setupExchange(t);
    app.settings.ui.confirmDefense = true;
    context.chatMetadata[META_KEY].units[0].acted = true;
    const run = click('仅结算回合');
    await waitForReaction(app);
    app.bs.cancelReaction();
    app.bs = newBattleUi();
    const next = { active: true, units: [], turn: 99 };
    context.chatId = 'next-chat'; context.chatMetadata = { [META_KEY]: next };
    app.render = () => {};
    await run;
    assert.equal(context.chatMetadata[META_KEY], next);
    assert.equal(next.turn, 99);
    assert.equal(app.bs.busy, null);
});

test('资料卡多选绑定可同时关联多个角色，解除一个不会影响其他角色', async t => {
    const { app, root, context } = setup(t);
    context.characters.push({ name: '第二角色', avatar: 'second.png' });
    let syncs = 0;
    app.save = () => {};
    app.syncProfileWithChat = async () => { syncs++; };
    app.render = () => renderProfilesTab(app, root);
    app.render();
    const picker = () => find(root, n => n.classes.has('tsrpg-multi-bindings'));
    const check = name => find(picker(), n => n.tag === 'label' && n.textContent.includes(name)).children[0];
    assert.equal(check('测试角色').checked, true);
    assert.equal(check('第二角色').checked, false);
    await check('第二角色').listeners.change({ target: { checked: true } });
    assert.equal(app.settings.bindings['char:test.png'], app.data.id);
    assert.equal(app.settings.bindings['char:second.png'], app.data.id);
    assert.equal(syncs, 0, '绑定另一个角色不切换当前编辑卡');
    await check('测试角色').listeners.change({ target: { checked: false } });
    assert.equal(app.settings.bindings['char:test.png'], undefined);
    assert.equal(app.settings.bindings['char:second.png'], app.data.id);
    assert.equal(syncs, 1);
});

test('单位特质先选择再编辑，模板与自定义组合保存且切换单位不串选', async t => {
    const { app, root } = setup(t);
    window.addEventListener = () => {};
    const { renderUnitsTab, newEditorUi } = await import('../src/ui/editors.js');
    app.ed = newEditorUi();
    let saves = 0;
    app.save = () => { saves++; };
    app.render = () => renderUnitsTab(app, root);
    app.render();
    const click = label => {
        const n = find(root, n => n.tag === 'button' && n.textContent === label);
        assert.ok(n, label); n.listeners.click();
    };
    const u = app.data.units.find(u => u.id === app.ed.unitId);
    click('强壮');
    assert.equal(u.traits[0].name, '强壮');
    assert.deepEqual(u.traits[0].effects, [{ type: 'atk_up', value: 10 }]);
    click('再生');
    assert.equal(app.ed.traitId, u.traits[1].id);
    click('添加特质效果');
    assert.equal(u.traits[1].effects.length, 2);
    assert.equal(find(root, n => n.tag === 'input' && n.value === '强壮'), undefined, '不会展开所有特质表单');
    const picker = find(root, n => n.tag === 'select' && n.value === app.ed.traitId);
    picker.listeners.change({ target: { value: u.traits[0].id } });
    assert.equal(app.ed.traitId, u.traits[0].id);
    click('删除特质');
    assert.equal(u.traits.length, 1);
    assert.equal(app.ed.traitId, u.traits[0].id);
    click('创建新特质');
    assert.equal(u.traits[1].name, '新特质');
    assert.deepEqual(u.traits[1].effects, []);
    app.ed.unitId = app.data.units.find(other => other.id !== u.id).id;
    app.render();
    assert.equal(app.ed.traitId, null);
    assert.ok(saves >= 5);
    await new Promise(resolve => setTimeout(resolve, 0));
});

for (const reaction of ['反击', '防御']) {
    test(`受击选择${reaction}、战斗表现 ON：单独描写这次交战；没有其他要写的就不再问`, async t => {
        const { app, context, click } = setupExchange(t);
        app.settings.ui.confirmDefense = true;
        app.settings.send.autoOnEndTurn = true;
        const sent = [], input = { value: '', dispatchEvent() {} };
        document.getElementById = id => id === 'send_textarea' ? input : id === 'send_but' ? { click: () => sent.push(input.value) } : null;
        const b = context.chatMetadata[META_KEY], oldPending = [...b.pending];
        b.units[0].acted = true;
        const run = click('结束回合');
        await waitForReaction(app);
        find(app.panel, n => n.role === 'switch').listeners.click();
        assert.equal(app.settings.ui.battleScene, true, '和战斗确认共用一个开关');
        reply(app, reaction);
        await run;
        assert.equal(sent.length, 1, '不再额外自动发送整个回合');
        const focus = sent[0].split('【描写重点】')[1].split('【')[0];
        assert.match(focus, /兽人.*勇者/);
        assert.equal(focus.includes('任务'), false);
        assert.ok(oldPending.some(e => e.type === 'mission') && sent[0].includes('· 任务 '));
        assert.equal(b.units[0].hp, reaction === '反击' ? 80 : 90);
        assert.ok(!find(app.panel, n => n.classes.has('tsrpg-ask')));
        assert.deepEqual(b.pending, [], '已描写的行动不会留到下次');
        assert.equal(app.bs.busy, null);
    });
}

test('战斗表现 ON 的单独描写，OFF 的回合结束后照常询问，并注明 ON 的已经描写过', async t => {
    const { app, context, click } = setupExchange(t);
    app.settings.ui.confirmDefense = true;
    Object.assign(app.settings.send, { timing: 'ask', autoOnEndTurn: true });
    const sent = [], input = { value: '', dispatchEvent() {} };
    document.getElementById = id => id === 'send_textarea' ? input : id === 'send_but' ? { click: () => { sent.push(input.value); input.value = ''; } } : null;
    const b = context.chatMetadata[META_KEY], [hero, foe] = b.units;
    hero.maxHp = hero.hp = foe.maxHp = foe.hp = 1000;
    const second = E.makeBattleUnit(makeUnit({ id: 'wolf', name: '野狼', side: 'enemy', hp: 1000 }), 'wolf1', '野狼', 0, 1);
    b.units.push(second);
    hero.acted = true;
    const ask = () => find(app.panel, n => n.classes.has('tsrpg-ask'));
    const run = click('结束回合');
    // 第一次交战 ON，第二次 OFF
    for (const on of [true, false]) {
        await waitForReaction(app);
        const scene = find(app.panel, n => n.role === 'switch');
        if ((scene['aria-checked'] === 'true') !== on) scene.listeners.click();
        reply(app, '承受');
        await new Promise(r => setTimeout(r, 0));
    }
    for (let i = 0; i < 100 && !ask(); i++) await new Promise(r => setTimeout(r, 5));
    assert.equal(sent.length, 1);
    assert.match(sent[0], /兽人攻击勇者/);
    assert.ok(!sent[0].includes('野狼攻击'), 'OFF 的交战不在这次里');
    assert.match(ask().textContent, /其中 1 条已经描写过.*【已描写】/);
    find(ask(), n => n.tag === 'button' && n.textContent === '生成描写').listeners.click();
    await run;
    assert.equal(sent.length, 2);
    const [need, told] = sent[1].split('【已经描写过的交战');
    assert.match(need, /野狼攻击勇者/);
    assert.ok(!need.includes('兽人攻击'));
    assert.match(told, /兽人攻击勇者/);
    assert.deepEqual(b.pending, []);
});

test('有韧性时也可以选择承受：全额伤害、不反击、保留韧性，描写注明主动硬接', async t => {
    const { app, context, click } = setupExchange(t);
    app.settings.ui.confirmDefense = true;
    const b = context.chatMetadata[META_KEY], [hero, foe] = b.units;
    hero.acted = true;
    const run = click('仅结算回合');
    await waitForReaction(app);
    for (const label of ['防御', '反击', '承受']) assert.ok(canAnswer(app, label), label);
    // 切换应对方式时，双方的预测随之更新
    const duel = () => find(app.panel, n => n.classes.has('tsrpg-duel')).textContent;
    assert.match(duel(), /兽人.*战斗表现.*勇者.*命中 100%伤害 10.*攻击方式普通攻击.*应对方式/);
    answer(app, '防御').listeners.click();
    assert.match(duel(), /100 → 90.*不会还手/);
    answer(app, '反击').listeners.click();
    assert.match(duel(), /100 → 80.*100 → 80/);
    assert.ok(answer(app, '反击').classes.has('active') && !answer(app, '防御').classes.has('active'));
    assert.equal(hero.hp, 100, '切换时不结算');
    const toughBefore = E.toughLeft(hero);
    reply(app, '承受');
    await run;
    assert.equal(hero.hp, 80, '全额伤害');
    assert.equal(foe.hp, 100, '没有反击');
    const hit = b.pending.find(e => e.type === 'attack');
    assert.equal(hit.endured, true);
    assert.equal(hit.tough, undefined, '没有消耗韧性');
    assert.equal(toughBefore, 2);
    assert.match(formatEvent(hit), /选择硬接这一击（保留韧性）/);
});

test('队友被援护时，受击窗口由援护者选择，只能防御或承受', async t => {
    const { app, context, click } = setupExchange(t);
    app.settings.ui.confirmDefense = true;
    const b = context.chatMetadata[META_KEY], [hero, foe] = b.units;
    const tank = E.makeBattleUnit(makeUnit({ id: 'tank', name: '格雷', hp: 100, def: 0 }), 'tank1', '格雷', 3, 0);
    b.units.push(tank);
    hero.statuses.push({ type: 'cover', value: 0, turns: 1, srcSide: 'player', by: tank.uid, byName: tank.name });
    hero.acted = true; tank.acted = true;
    const run = click('仅结算回合');
    await waitForReaction(app);
    assert.ok(app.panel.textContent.includes('由格雷援护承受'));
    assert.ok(canAnswer(app, '防御') && canAnswer(app, '承受') && !canAnswer(app, '反击'));
    reply(app, '防御');
    await run;
    assert.equal(hero.hp, 100, '被援护者没有受伤');
    assert.equal(tank.hp, 90, '援护者防御后承受减半伤害');
    assert.equal(foe.hp, 100, '援护者不反击');
});

test('韧性耗尽时受击只能承受；承受不减伤也不反击', async t => {
    const { app, context, click } = setupExchange(t);
    app.settings.ui.confirmDefense = true;
    const b = context.chatMetadata[META_KEY], [hero, foe] = b.units;
    hero.acted = true; hero.tough = 0;
    const run = click('仅结算回合');
    await waitForReaction(app);
    assert.match(answer(app, '防御').textContent, /韧性耗尽/);
    assert.ok(canAnswer(app, '承受') && !canAnswer(app, '防御') && !canAnswer(app, '反击'));
    reply(app, '承受');
    await run;
    assert.equal(hero.hp, 80, '全额伤害');
    assert.equal(foe.hp, 100, '没有反击');
    assert.equal(E.toughLeft(hero), 2, '我方阶段开始时回满');
    assert.ok(b.pending.some(e => e.type === 'attack' && e.exhausted));
});

test('仅结算回合时战斗表现不能打开，也不发送；Tab 只在能用的按钮间移动，Esc 取消', async t => {
    const { app, context, click } = setupExchange(t, 2);
    app.settings.ui.confirmDefense = true;
    app.settings.ui.battleScene = true;
    context.chatMetadata[META_KEY].units[0].acted = true;
    const run = click('仅结算回合');
    await waitForReaction(app);
    const scene = find(app.panel, n => n.role === 'switch');
    assert.deepEqual([scene.disabled, scene['aria-checked']], [true, 'false']);
    const overlay = find(app.panel, n => n.classes.has('tsrpg-overlay')), seen = [];
    const press = key => overlay.listeners.keydown({ key, preventDefault() {} });
    assert.equal(document.activeElement.textContent, '确定', '回车直接采用默认的防御');
    for (let i = 0; i < 4; i++) { press('Tab'); seen.push(document.activeElement.textContent); }
    assert.deepEqual(seen, ['取消本次回合', '防御韧性 −1', '承受保留韧性', '确定']);
    press('Escape');
    await run;
    assert.equal(context.chatMetadata[META_KEY].units[0].hp, 100);
});

for (const layout of ['float', 'compact']) {
    test(`${layout}暂停保留战场，旧操作不生效，重新打开可继续`, async t => {
        const { dispatch, setBattlePaused } = await import('../src/ui/battle.js');
        const { app, context, root, click } = setupExchange(t);
        const b = context.chatMetadata[META_KEY];
        app.settings.ui.layout = layout; app.render();
        app.bs.drawer = 'more'; app.render();
        const end = find(root, n => n.tag === 'button' && n.textContent === '仅结算回合');
        const before = structuredClone(b);
        click('暂停战斗');
        assert.equal(b.paused, true);
        assert.deepEqual(b.units, before.units);
        assert.deepEqual(b.pending, before.pending);
        assert.equal(b.turn, before.turn);
        assert.ok(!find(root, n => n.tag === 'button' && n.textContent === '结束回合'));
        await end.listeners.click();
        dispatch(app, b);
        assert.equal(b.turn, before.turn);
        app.bs = newBattleUi(); app.render(); // 模拟关闭后重新打开
        assert.ok(root.textContent.includes('战斗已暂停'));
        click('继续战斗');
        assert.equal(b.paused, false);
        assert.deepEqual(b.units, before.units);
        app.bs.busy = '等待反应';
        setBattlePaused(app, b, true);
        assert.equal(b.paused, false, '中途不允许损坏尚未完成的回合');
    });
}

test('成长：升级可撤销，结束战斗时确认后写入资料卡，中途放弃默认不写入', async t => {
    const { app, root, context, click } = setup(t);
    app.data.rules.hitEnabled = false;
    const hero = app.data.units.find(u => u.id === 'unit_sample_knight');
    hero.squad = true;
    hero.growth = { enabled: true, baseXp: 80, focus: 'power' };
    const { performEngagement } = await import('../src/ui/battle.js');
    const slay = async () => {
        const b = context.chatMetadata[META_KEY];
        const u = b.units.find(x => x.defId === hero.id), foes = b.units.filter(x => x.side === 'enemy');
        foes.slice(1).forEach(f => { f.hp = 0; });
        foes[0].hp = 1; foes[0].x = u.x + 1; foes[0].y = u.y;
        app.bs.engagement = { unitId: u.uid, targetId: foes[0].uid };
        await performEngagement(app, b);
    };
    const dialogClick = label => find(app.panel, n => n.tag === 'button' && n.textContent === label).listeners.click();
    app.render(); click('开始战斗');
    await slay();
    let b = context.chatMetadata[META_KEY];
    assert.equal(b.result, 'victory');
    assert.equal(b.growth[hero.id].level, 2);
    assert.ok(b.pending.some(e => e.type === 'levelup'));
    assert.ok(root.textContent.includes('本场成长'));
    click('撤销');
    b = context.chatMetadata[META_KEY];
    assert.equal(b.growth[hero.id].earned, 0);
    assert.equal(b.units.find(x => x.defId === hero.id).atk, 12);
    await slay();
    // 分出胜负：默认勾选
    click('结算成长并结束战斗');
    dialogClick('确认结束战斗');
    assert.equal(context.chatMetadata[META_KEY], undefined);
    assert.deepEqual([hero.growth.level, hero.growth.xp, hero.atk, hero.hp], [2, 0, 72, 132]);
    // 中途放弃：默认不写入
    click('开始战斗');
    const next = context.chatMetadata[META_KEY];
    next.growth[hero.id].earned = 30; next.growth[hero.id].xp = 30;
    app.render();
    click('结束战斗');
    dialogClick('确认结束战斗');
    assert.equal(hero.growth.xp, 0);
});

test('单位编辑器：成长开关、时机与自定义侧重点', async t => {
    const { app, root } = setup(t);
    const { renderUnitsTab, newEditorUi } = await import('../src/ui/editors.js');
    app.ed = newEditorUi(); app.save = () => {};
    app.render = () => renderUnitsTab(app, root);
    const u = app.data.units.find(x => x.id === 'unit_sample_knight');
    app.ed.unitId = u.id; app.render();
    const input = label => find(find(root, n => n.tag === 'label' && n.children.some(c => c.textContent === label)), n => ['input', 'select'].includes(n.tag));
    assert.ok(!root.textContent.includes('允许这个角色成长'), '未编入小队时不能开启成长');
    find(root, n => n.tag === 'button' && n.textContent === '编入小队').listeners.click();
    assert.equal(u.squad, true);
    assert.ok(root.textContent.includes('小队（属于玩家的角色）'));
    assert.ok(!root.textContent.includes('侧重点'), '关闭时只显示开关');
    input('允许这个角色成长').listeners.change({ target: { checked: true } });
    assert.ok(root.textContent.includes('侧重点'));
    input('使用辅助技能').listeners.change({ target: { checked: true } });
    input('侧重点').listeners.change({ target: { value: 'guard' } });
    input('侧重点').listeners.change({ target: { value: 'custom' } });
    assert.equal(u.growth.triggers.support.on, true);
    assert.equal(u.growth.custom.hp, 160, '以原侧重点为起点');
    app.ed.unitId = 'unit_sample_goblin'; app.render();
    assert.ok(!root.textContent.includes('允许这个角色成长'));
    assert.ok(!root.textContent.includes('编入小队'), '敌人不能编入小队');
});

test('关键时刻才自动描写：平淡回合累积，补充要求或攒够回合时发送', async t => {
    const { app, context, click } = setupExchange(t);
    app.settings.ui.confirmDefense = false;
    app.settings.send.autoOnEndTurn = true;
    app.settings.send.mode = 'send';
    const sent = [], input = { value: '', dispatchEvent() {} };
    document.getElementById = id => id === 'send_textarea' ? input : id === 'send_but' ? { click: () => { sent.push(input.value); input.value = ''; } } : null;
    const b = context.chatMetadata[META_KEY], [hero, foe] = b.units;
    hero.maxHp = hero.hp = foe.maxHp = foe.hp = 1000;
    const end = async () => { hero.acted = true; await click('结束回合'); };
    await end();
    assert.equal(sent.length, 1, '开战的第一回合会描写');
    assert.match(sent[0], /开战后的第一段/);
    await end();
    assert.equal(sent.length, 1, '普通交锋不触发描写');
    assert.ok(b.pending.length, '行动保留到下一次');
    app.bs.note = '写写勇者的心情';
    await end();
    assert.equal(sent.length, 2, '写了补充要求时发送');
    for (let i = 0; i < 3; i++) await end();
    assert.equal(sent.length, 3, '平淡三回合后描写一次');
    app.settings.send.timing = 'turn';
    await end();
    assert.equal(sent.length, 4, '每回合模式照常发送');
});

test('在我方回合打赢时立即描写，且只发送一次', async t => {
    for (const label of ['OFF', 'ON']) {
        const { app, root, context, click } = setupExchange(t);
        app.settings.send.autoOnEndTurn = true;
        app.settings.send.mode = 'send';
        const sent = [], input = { value: '', dispatchEvent() {} };
        document.getElementById = id => id === 'send_textarea' ? input : id === 'send_but' ? { click: () => { sent.push(input.value); input.value = ''; } } : null;
        const b = context.chatMetadata[META_KEY];
        b.units[1].hp = 1;
        const pick = i => { const board = find(root, n => n.classes.has('tsrpg-board')); board.listeners.mousedown({ button: 0, target: { closest: () => board.children[i] } }); };
        pick(0); click('原地行动'); pick(1);
        if (label === 'ON') click('ONOFF');
        await click('战斗');
        assert.equal(b.result, 'victory');
        assert.equal(sent.length, 1, label);
        assert.match(sent[0], /兽人被击败/);
        assert.match(sent[0], /分出胜负/);
    }
});

test('小窗：角色条可选择单位，状态卡显示状态与技能，悬停临时切换', t => {
    const { app, root, context, click } = setup(t);
    app.settings.ui.layout = 'compact';
    app.render(); click('开始战斗');
    const b = context.chatMetadata[META_KEY];
    const slot = () => find(root, n => n.classes.has('tsrpg-float-card'));
    assert.ok(!find(root, n => n.classes.has('tsrpg-roster') || n.classes.has('tsrpg-mission')), '不展开时只有地图');
    click('战况');
    assert.match(find(root, n => n.classes.has('tsrpg-mission')).textContent, /歼灭战/);
    const [hero] = b.units, foe = b.units.find(u => u.side === 'enemy');
    foe.statuses.push({ type: 'poison', value: 10, turns: 2 });
    app.render();
    const chips = [];
    find(root, n => { if (n.classes.has('tsrpg-roster-chip')) chips.push(n); return false; });
    assert.equal(chips.length, b.units.length);
    chips[0].listeners.click();
    assert.equal(app.bs.sel, hero.uid);
    assert.equal(app.bs.mode, 'move');
    assert.match(slot().textContent, /骑士.*HP 32\/32.*ATK.*DEF.*MDEF/);
    assert.ok(!find(slot(), n => n.tag === 'button'), '会让位的小卡上不放按钮');
    click('状态');
    const sheet = find(app.panel, n => n.classes.has('tsrpg-unit-dialog'));
    assert.match(sheet.textContent, /骑士.*韧性.*冲锋.*冷却/, '完整资料写出技能说明');
    app.bs.showUnit(foe);
    assert.match(slot().textContent, /哥布林A.*中毒10% · 2回合/);
    app.bs.showUnit(null);
    assert.match(slot().textContent, /骑士/);
});

test('立绘：棋子、状态卡和交战确认显示图片；关闭头像后棋子只显示文字', t => {
    const { app, root, context, click } = setup(t);
    const show = faces => usePortraits(u => (u.defId || u.id) === 'unit_sample_knight' ? { url: 'https://example.com/a.png', face: { x: 50, y: 12, zoom: 1 } } : null, faces);
    show(true);
    t.after(() => usePortraits(() => null));
    app.settings.ui.layout = 'compact';
    app.render(); click('开始战斗');
    const b = context.chatMetadata[META_KEY], [hero] = b.units, foe = b.units.find(u => u.side === 'enemy');
    assert.ok(find(root, n => n.classes.has('tsrpg-face')));
    foe.x = hero.x + 1; foe.y = hero.y;
    app.settings.ui.layout = 'float';
    app.bs.sel = hero.uid; app.render();
    const card = find(root, n => n.classes.has('tsrpg-float-card'));
    assert.match(card.textContent, /骑士.*HP.*ATK.*MATK.*DEF.*MDEF.*AGI.*MOV.*射程.*韧性.*冲锋/, '完整窗口的面板列出全部属性和技能');
    const img = find(find(root, n => n.classes.has('tsrpg-float-card')), n => n.tag === 'img');
    assert.equal(img.src, 'https://example.com/a.png');
    app.settings.ui.layout = 'compact'; app.render();
    assert.equal(find(find(root, n => n.classes.has('tsrpg-float-card')), n => n.tag === 'img'), undefined, '小窗的小卡不放立绘');
    app.bs.engagement = { unitId: hero.uid, targetId: foe.uid }; app.render();
    assert.equal(find(find(root, n => n.classes.has('tsrpg-duel')), n => n.tag === 'img').src, 'https://example.com/a.png');
    show(false); app.render();
    assert.equal(find(root, n => n.classes.has('tsrpg-face')), undefined);
});

test('items can be used without selecting a unit, keep the selection and are undoable', async t => {
    const { app, root, context, click } = setup(t);
    const b = () => context.chatMetadata[META_KEY];
    if (!b()?.active) click('开始战斗');
    const unit = b().units.find(u => u.side === 'player');
    unit.hp = 5;
    app.bs.sel = unit.uid; app.bs.mode = 'move';
    renderBattleTab(app, root);
    click('道具');
    const potion = find(root, n => n.tag === 'button' && n.textContent.includes('生命药水'));
    assert.match(potion.textContent, /×3/);
    potion.listeners.click();
    const board = find(root, n => n.classes.has('tsrpg-board'));
    const cell = board.children[unit.y * b().w + unit.x];
    board.listeners.mousedown({ button: 0, target: { closest: () => cell } });
    assert.ok(b().units.find(u => u.uid === unit.uid).hp > 5);
    assert.equal(b().itemsUsed.item_potion, 1);
    assert.deepEqual([app.bs.sel, app.bs.mode, app.bs.itemId], [unit.uid, 'move', null]);
    click('撤销');
    assert.equal(b().units.find(u => u.uid === unit.uid).hp, 5);
    assert.equal(b().itemsUsed, undefined);
});

test('行动菜单每个技能一行，选中后显示完整说明并可返回；不能用时写明原因', t => {
    const { app, root, context, click } = setup(t);
    const hero = app.data.units.find(u => u.side === 'player' && u.kind !== 'object');
    hero.skills = [
        makeSkill({ id: 'a', name: '横扫', kind: 'physical', power: 120, rangeMin: 1, rangeMax: 9, radius: 1, desc: '一刀横扫' }),
        makeSkill({ id: 'b', name: '守势', kind: 'support', target: 'self', effects: [{ type: 'def_up', value: 30, turns: 2 }] }),
    ];
    app.render();
    click('开始战斗');
    const b = context.chatMetadata[META_KEY], unit = b.units.find(u => u.defId === hero.id);
    unit.skills[1].cdLeft = 2;
    app.bs.sel = unit.uid; app.bs.mode = 'action'; app.render();
    assert.match(root.textContent, /攻击.*横扫.*120%.*守势.*第3回合.*待机/);
    assert.match(find(root, n => n.classes.has('tsrpg-act') && n.textContent.includes('横扫')).title, /射程.*1-9[\s\S]*一刀横扫/, '完整说明在悬停提示里');
    find(root, n => n.classes.has('tsrpg-act') && n.textContent.includes('横扫')).listeners.click();
    assert.equal(app.bs.mode, 'skill');
    assert.match(find(root, n => n.classes.has('tsrpg-act-detail')).textContent, /【横扫】点击高亮的格子使用.*一刀横扫/);
    click('返回');
    assert.deepEqual([app.bs.mode, app.bs.skillId], ['action', null]);
});

for (const layout of ['float', 'compact']) {
    test(`${layout}：跳过描写只记入战斗记录，可以撤销`, t => {
        const { app, context, click } = setup(t);
        app.settings.ui.layout = layout;
        app.render();
        click('开始战斗');
        const b = () => context.chatMetadata[META_KEY];
        const count = b().pending.length;
        click('跳过描写');
        assert.deepEqual([b().pending.length, app.panel.children.length], [0, 0]);
        assert.match(b().log.join(), /歼灭/);
        click('撤销');
        assert.deepEqual([b().pending.length, b().log.length], [count, 0]);
    });
}

test('只有走位的回合自动跳过描写，开战信息保留；有补充要求或关闭选项时照常', async t => {
    for (const [skip, note, opens] of [[true, '', false], [true, '描写气氛', true], [false, '', false]]) {
        const { app, context, click } = setup(t);
        app.settings.send.skipMoves = skip;
        if (!skip) app.settings.send.timing = 'ask';
        click('开始战斗');
        const b = context.chatMetadata[META_KEY];
        for (const u of b.units) { if (u.side === 'player') u.acted = true; else { u.ai = 'stationary'; } }
        b.pending.push({ type: 'story', turn: 1, title: '', parts: [{ who: null, text: '风起' }] });
        if (!skip) b.pending.push({ type: 'wait', turn: 1, actor: E.ref(b.units[0]), terrain: '平原' });
        app.bs.note = note;
        const ended = click('结束回合');
        // 每次询问：双方行动结束后各问一次；跳过后提示作废、对话保留
        if (!skip) for (let n = 0; n < 2; n++) {
            for (let i = 0; i < 50 && !app.panel.children.length; i++) await new Promise(r => setTimeout(r, 5));
            if (!n) b.pending.find(e => e.type === 'story').parts.push({ note: true, text: '伏笔' });
            find(app.panel, x => x.tag === 'button' && x.textContent.trim() === '跳过').listeners.click();
        }
        await ended;
        await new Promise(r => setTimeout(r, 5));
        assert.equal(b.turn, 2);
        assert.equal(app.panel.children.length > 0, opens);
        if (!opens) assert.deepEqual(b.pending.filter(e => e.type !== 'phase').map(e => [e.type, e.parts?.length]), [['mission', undefined], ['story', 1]], '播放过的对话留作前情');
        t.mock?.restoreAll?.();
    }
});

for (const layout of ['float', 'compact']) {
    test(`${layout}：行动菜单${layout === 'float' ? '在棋盘上角色旁边' : '在棋盘下方，不遮挡棋盘'}，选目标时收起`, t => {
        const { app, root, context, click } = setup(t);
        app.settings.ui.layout = layout; app.render();
        click('开始战斗');
        const b = context.chatMetadata[META_KEY], u = b.units.find(x => x.side === 'player'), foe = b.units.find(x => x.side === 'enemy');
        foe.x = u.x + 1; foe.y = u.y;
        app.bs.sel = u.uid; app.bs.mode = 'move'; app.render();
        const menu = () => find(root, n => n.classes.has('tsrpg-act-menu'));
        assert.ok(!menu() && find(root, n => n.classes.has('tsrpg-stay')));
        click('原地行动');
        assert.equal(menu().parent.classes.has('tsrpg-board-stage'), layout === 'float');
        assert.match(menu().textContent, /攻击.*待机.*撤销移动/);
        find(menu(), n => n.classes.has('tsrpg-act') && n.textContent.startsWith('攻击')).listeners.click();
        assert.deepEqual([app.bs.mode, !!menu()], ['attack', false]);
        click('返回');
        assert.ok(app.bs.mode === 'action' && menu());
    });
}

test('右键逐步退回：交战确认 → 选目标 → 行动菜单 → 撤销移动 → 取消选择', async t => {
    const { app, root, context, click } = setup(t);
    const hero = app.data.units.find(u => u.side === 'player' && u.kind !== 'object');
    hero.skills = [
        makeSkill({ id: 'far', name: '远击', kind: 'physical', power: 100, rangeMin: 1, rangeMax: 30 }),
        makeSkill({ id: 'rage', name: '鼓舞', kind: 'support', target: 'self', quick: true, effects: [{ type: 'atk_up', value: 30, turns: 2 }] }),
    ];
    app.render(); click('开始战斗');
    const b = () => context.chatMetadata[META_KEY], unit = () => b().units.find(u => u.defId === hero.id), foe = () => b().units.find(u => u.side === 'enemy');
    const board = () => find(root, n => n.classes.has('tsrpg-board'));
    const mouse = (type, x, y) => { const g = board(), cell = g.children[y * b().w + x]; return g.listeners[type]({ button: 0, target: { closest: () => cell }, preventDefault() {} }); };
    const right = () => mouse('contextmenu', 0, 0);
    const { x, y } = unit(), pending = b().pending.length;
    mouse('mousedown', x, y);
    await mouse('mousedown', x + 1, y);
    assert.deepEqual([unit().x, unit().moved, app.bs.mode], [x + 1, true, 'action']);
    find(root, n => n.classes.has('tsrpg-act') && n.textContent.includes('远击')).listeners.click();
    mouse('mousedown', foe().x, foe().y);
    assert.ok(app.bs.engagement);
    right();
    assert.deepEqual([app.bs.engagement, app.bs.mode], [null, 'skill']);
    right();
    assert.equal(app.bs.mode, 'action');
    right();
    assert.deepEqual([unit().x, unit().moved, app.bs.sel, app.bs.mode, b().pending.length], [x, false, unit().uid, 'move', pending], '移动撤销，仍然选中，可以重新选位置');
    right();
    assert.deepEqual([app.bs.sel, app.bs.mode], [null, 'idle']);

    // 移动后用过速攻：右键不会误撤销速攻
    mouse('mousedown', x, y);
    await mouse('mousedown', x + 1, y);
    await find(root, n => n.classes.has('tsrpg-act') && n.textContent.includes('鼓舞')).listeners.click();
    assert.ok(!root.textContent.includes('撤销移动'));
    right();
    assert.deepEqual([unit().x, unit().moved, E.hasStatus(unit(), 'atk_up'), app.bs.mode], [x + 1, true, true, 'idle']);
});

test('角色详情浮在棋盘上，悬停临时切换；确认交战时居中面板盖住棋盘，点外面或 Esc 取消', t => {
    const { app, root, context, click } = setup(t);
    for (const layout of ['float', 'compact']) {
        app.settings.ui.layout = layout; delete context.chatMetadata[META_KEY]; app.bs = newBattleUi(); app.render();
        click('开始战斗');
        const b = context.chatMetadata[META_KEY], u = b.units.find(x => x.side === 'player'), foe = b.units.find(x => x.side === 'enemy');
        const card = () => find(root, n => n.classes.has('tsrpg-float-card'));
        assert.equal(card().hidden, true, '没有选中单位时不挡棋盘');
        foe.x = u.x + 1; foe.y = u.y;
        app.bs.sel = u.uid; app.bs.mode = 'action'; app.render();
        assert.ok(card().parent.classes.has('tsrpg-board-stage') && card().textContent.includes(u.name));
        app.bs.showUnit(foe);
        assert.ok(card().textContent.includes(foe.name) && !card().textContent.includes(u.name));
        app.bs.showUnit(null);
        assert.ok(card().textContent.includes(u.name));

        const shade = () => find(root, n => n.classes.has('tsrpg-engage-shade'));
        const cancels = [
            () => shade().listeners.mousedown({ target: shade(), button: 0 }),
            () => shade().listeners.contextmenu({ preventDefault() {} }),
            () => shade().listeners.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} }),
            () => click('取消'),
        ];
        for (const cancel of cancels) {
            app.bs.engagement = { unitId: u.uid, targetId: foe.uid }; app.render();
            assert.match(shade().textContent, /战斗表现ONOFF.*攻击方式.*应对方式.*战斗取消/);
            assert.equal(card().hidden, true);
            shade().listeners.mousedown({ target: shade().children[0], button: 0 });
            assert.ok(app.bs.engagement, '点面板里面不取消');
            cancel();
            assert.deepEqual([app.bs.engagement, shade(), app.bs.mode], [null, undefined, 'action']);
        }
    }
    // 「状态」固定在右下角，跟着选中的单位；敌人也能看
    const status = () => find(root, n => n.classes.has('tsrpg-pinned'));
    app.settings.ui.layout = 'float';
    const all = context.chatMetadata[META_KEY].units, me = all.find(x => x.side === 'player'), other = all.find(x => x.side === 'enemy');
    app.bs.sel = me.uid; app.bs.mode = 'action'; app.render();
    assert.ok(!status());
    click('状态');
    assert.match(status().textContent, /骑士.*韧性.*冲锋.*冷却/);
    assert.equal(find(root, n => n.classes.has('tsrpg-float-card')).hidden, true, '同一个单位不重复显示');
    app.bs.showUnit(other);
    assert.match(status().textContent, /骑士/, '悬停别处时不变');
    app.bs.sel = other.uid; app.bs.mode = 'idle'; app.render();
    assert.ok(status().textContent.includes(other.name));
    click('状态');
    assert.ok(!status());
    // 棋盘太小放不下时，详情放在棋盘外
    app.cellFor = () => 18; app.bs.sel = context.chatMetadata[META_KEY].units[0].uid; app.render();
    assert.ok(!find(root, n => n.classes.has('tsrpg-float-card')));
    assert.match(find(root, n => n.classes.has('tsrpg-unit-slot')).textContent, /骑士/);
});

test('不展开时只有地图和一排按钮；每次只展开一项，再点收起', t => {
    const { app, root, click } = setup(t);
    for (const mode of ['float', 'narrow', 'compact']) {
        app.panel.classList[mode === 'narrow' ? 'add' : 'remove']('narrow');
        app.settings.ui.layout = mode === 'compact' ? 'compact' : 'float'; app.bs = newBattleUi(); app.render();
        if (find(root, n => n.textContent === '开始战斗' && n.tag === 'button')) click('开始战斗');
        const hidden = /回溯|待发送的行动|战斗记录|歼灭战|跳过描写/;
        assert.doesNotMatch(root.textContent, hidden, mode);
        click('更多');
        assert.match(root.textContent, /仅结算回合.*暂停战斗.*回溯.*手动修改.*战场信息.*结束战斗/);
        click('战况');
        assert.match(root.textContent, /歼灭战/);
        assert.ok(!root.textContent.includes('回溯'));
        click('记录');
        assert.match(root.textContent, /待发送的行动.*跳过描写.*战斗记录/);
        click('记录');
        assert.doesNotMatch(root.textContent, hidden, mode);
    }
});

test('双方行动结束时各问一次生成还是跳过', async t => {
    const { app, context, click } = setupExchange(t);
    app.settings.send.timing = 'ask';
    app.settings.send.autoOnEndTurn = true;
    const sent = [], input = { value: '', dispatchEvent() {} };
    let generating = false;
    document.getElementById = id => id === 'send_textarea' ? input : id === 'mes_stop' ? {}
        : id === 'send_but' ? { click: () => { sent.push(input.value); input.value = ''; generating = true; setTimeout(() => { generating = false; }, 400); } } : null;
    const oldStyle = globalThis.getComputedStyle;
    globalThis.getComputedStyle = () => ({ display: generating ? 'flex' : 'none' });
    t.after(() => { globalThis.getComputedStyle = oldStyle; });
    const b = context.chatMetadata[META_KEY], [hero, foe] = b.units;
    hero.maxHp = hero.hp = foe.maxHp = foe.hp = 1000;
    const attack = { type: 'attack', turn: 1, actor: { uid: hero.uid, name: hero.name, side: 'player' }, target: { uid: foe.uid, name: foe.name, side: 'enemy' }, damage: 5, hpBefore: 1000, hpAfter: 995, hit: true };
    const ask = () => find(app.panel, n => n.classes.has('tsrpg-ask'));
    const press = label => find(ask(), n => n.tag === 'button' && n.textContent === label).listeners.click();
    const until = async test => { for (let i = 0; i < 200 && !test(); i++) await new Promise(r => setTimeout(r, 20)); assert.ok(test()); };

    // 关闭询问：回到棋盘，回合没有结束
    b.pending.push(attack); hero.acted = true;
    let run = click('结束回合');
    assert.match(ask().textContent, /我方行动结束.*生成描写/);
    ask().parent.listeners.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    await run;
    assert.deepEqual([b.turn, sent.length, b.pending.includes(attack), !!ask()], [1, 0, true, false]);

    // 我方行动生成描写：写完之前敌方不行动；之后再问敌方行动，跳过只记入战斗记录
    run = click('结束回合');
    press('生成描写');
    assert.equal(sent.length, 1);
    assert.ok(generating && b.phase === 'player' && hero.hp === 1000, '等 LLM 写完再轮到敌方');
    await run;
    assert.equal(b.turn, 2);
    assert.match(ask().textContent, /第 1 回合 · 敌方行动结束/);
    assert.ok(b.pending.some(e => e.type === 'attack'));
    press('跳过');
    await until(() => !b.pending.length);
    assert.equal(sent.length, 1);

    // 我方跳过：并入敌方行动后的询问，可以先改内容再发送
    b.pending.push({ ...attack, turn: 2 }); hero.acted = true;
    run = click('结束回合');
    press('跳过');
    await run;
    assert.ok(b.pending.filter(e => e.type === 'attack').length >= 2);
    press('编辑内容');
    find(ask(), n => n.tag === 'textarea').value = '改过的内容';
    press('生成描写');
    assert.deepEqual([sent.at(-1), b.pending.length], ['改过的内容', 0]);

    // 仅结算回合不问
    await until(() => !generating);
    hero.acted = true;
    await click('仅结算回合');
    assert.ok(!ask() && b.pending.length);

    // 只填入输入框：停在我方回合，发送后再继续
    app.settings.send.mode = 'fill'; hero.acted = true;
    const turn = b.turn;
    run = click('结束回合');
    press('填入输入框');
    await run;
    assert.deepEqual([b.turn, b.pending.length, !!input.value], [turn, 0, true]);
});

test('战斗确认：切换其他打得到同一目标的攻击方式，显示对手的应对', async t => {
    const { app, root, context, click } = setup(t);
    app.data.rules.hitEnabled = false; app.data.rules.variance = 0;
    const def = app.data.units.find(u => u.id === 'unit_sample_knight');
    def.skills = [
        makeSkill({ id: 'near', name: '重斩', kind: 'physical', power: 150, rangeMin: 1, rangeMax: 1 }),
        makeSkill({ id: 'far', name: '远射', kind: 'physical', power: 100, rangeMin: 3, rangeMax: 5 }),
        makeSkill({ id: 'sweep', name: '横扫', kind: 'physical', power: 80, rangeMin: 1, rangeMax: 2, radius: 1 }),
        makeSkill({ id: 'cheer', name: '鼓舞', kind: 'support', target: 'self', effects: [{ type: 'atk_up', value: 30, turns: 2 }] }),
    ];
    app.render(); click('开始战斗');
    const b = context.chatMetadata[META_KEY], u = b.units.find(x => x.defId === def.id), [foe, other] = b.units.filter(x => x.side === 'enemy');
    foe.x = u.x + 1; foe.y = u.y; foe.maxHp = foe.hp = 1000;
    u.moved = true;
    app.bs.sel = u.uid; app.bs.mode = 'action';
    app.bs.engagement = { unitId: u.uid, targetId: foe.uid }; app.render();
    const ways = () => { const list = []; find(root, n => { if (n.tag === 'button' && n.classes.has('tsrpg-way')) list.push(n); return false; }); return list; };
    const active = () => ways().filter(n => n.classes.has('active')).map(n => n.textContent);
    assert.deepEqual(ways().map(n => n.textContent), ['普通攻击', '重斩150%', '横扫80%'], '够不着的和辅助技能不列出');
    assert.deepEqual(active(), ['普通攻击']);
    const loss = () => find(root, n => n.classes.has('tsrpg-duel')).textContent.match(/1000 → (\d+)/)[1];
    const plain = loss();
    ways()[1].listeners.click();
    assert.deepEqual([active(), Number(loss()) < Number(plain)], [['重斩150%'], true]);

    // 范围技能波及多个目标：逐个列出
    other.x = foe.x; other.y = foe.y + 1;
    ways()[2].listeners.click();
    assert.match(root.textContent, /2 个目标/);
    ways()[1].listeners.click();
    const expected = Number(loss());
    await click('战斗');
    assert.equal(foe.hp, expected);
    assert.equal(u.skills.find(x => x.id === 'near').name, '重斩');
    assert.match(b.pending.map(formatEvent).join(), /重斩/);

    // 没有别的攻击方式时只显示当前这一种；建筑无法应对
    u.acted = false; u.skills = []; foe.object = true;
    app.bs.sel = u.uid; app.bs.mode = 'action';
    app.bs.engagement = { unitId: u.uid, targetId: foe.uid }; app.render();
    assert.equal(ways().length, 0);
    assert.match(root.textContent, /攻击方式普通攻击.*应对方式无法应对/);
});
