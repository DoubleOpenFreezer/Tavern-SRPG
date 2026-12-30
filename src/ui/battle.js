// 战场页：开始战斗、棋盘操作、整理并发送给 LLM
import { h, add, clear, toast, button, select, renderBoard, renderToken, setTokenPreview, tempSegments, textArea, textDialog, field, numInput, checkbox, portraitImg } from './dom.js';
import * as E from '../engine.js';
import { composeMessage, formatEvent, shouldNarrate, missionText, upcomingWaves, skillSummary } from '../narrator.js';
import { isKeyMoment, onlyMoves, pickFocus } from '../scene.js';
import { AI_NAMES } from '../designer.js';
import * as ST from '../st.js';
import { runAiPhases, previewProposals, acceptProposals, rejectProposals } from './llm-flow.js';
import { COMMANDS } from '../commands.js';
import { applyManualChange } from '../manual.js';
import { playBattleEvents } from './action-process.js';
import { exchangePreview, koFate, rangeText, FATE_TEXT } from '../exchange.js';
import { inSquad, syncGrowth, awardGrowth, growthOf, growthReport, reportLine, commitGrowth, levelOf, mapLevel } from '../growth.js';
import { itemLeft, itemTiles, itemArea, itemAffected, itemDamage, itemSummary, itemIntoFog, useItem, battleItems, rollDrops, settleItems, commitItems } from '../items.js';
import { syncGauges, applyGauges, gainSummary, gaugeWord, gaugeNotice, shownSkills, specialWhen, itemGaugeLabels, itemGaugeChanges } from '../gauges.js';
import { campPanel } from './camp.js';
import { recordCheckpoint, rewindBattle, checkpointTitle, onLine } from '../history.js';

/** 战场上的地形；旧版本开始的战斗没有地块图，从资料卡里的同一地形借用 */
function battleTerrain(app, b) {
    return id => {
        const t = b.terrains[id] || { name: id, color: '#999' };
        return t.tile == null ? { ...t, tile: app.data.terrains.find(d => d.id === id && d.name === t.name)?.tile } : t;
    };
}

const PHASE = { player: '我方阶段', enemy: '敌方阶段', ally: '友军阶段' };
const KIND = { physical: '物理', magical: '魔法', support: '辅助' };

/** 战场交互状态（不持久化） */
export function newBattleUi() {
    return { sel: null, mode: 'idle', skillId: null, bag: false, itemId: null, hover: null, undo: [], note: '', setupMap: null, showLog: false, busy: null, keep: null, engagement: null, cancelReaction: null, cheat: false, cheatTool: 'edit', cheatDef: null, cheatTerrain: null };
}

export function renderBattleTab(app, root) {
    clear(root);
    if (!ST.hasChat()) {
        root.append(h('div.tsrpg-empty', '请先打开一个角色或群组聊天。战斗进度会保存在当前聊天中。'));
        return;
    }
    if (!ST.isEnabledForChat()) {
        add(root, h('div.tsrpg-empty', '当前角色 / 群组未绑定资料卡，战棋未启用。'), button('绑定资料卡', () => app.setTab('profiles'), { icon: 'fa-link' }));
        return;
    }
    const b = ST.getBattle();
    if (!b?.active) renderSetup(app, root);
    else if (b.paused) renderPaused(app, root, b);
    else renderActive(app, root, app.bs.playback?.source === b ? app.bs.playback.battle : b);
}

/** 暂停保持战斗数据，不推进阶段，也不向聊天注入战场。 */
export function setBattlePaused(app, b, paused) {
    if (ST.getBattle() !== b || app.bs.busy || b.result) return;
    b.paused = paused;
    app.bs.sel = null; app.bs.mode = 'idle'; app.bs.engagement = null;
    ST.saveBattle();
    ST.setInjection('');
    app.updateInjection(); app.render();
}

function pauseButton(app, b) {
    return button('暂停战斗', () => setBattlePaused(app, b, true), {
        icon: 'fa-pause', disabled: !!app.bs.busy || !!b.result,
        title: '保留进度并停止战场注入；行动结算结束后可暂停',
    });
}

function renderPaused(app, root, b) {
    add(root, h('div.tsrpg-mission', `战斗已暂停：${b.mapName} · 第 ${b.turn} 回合 · ${PHASE[b.phase] || b.phase}`),
        h('div.tsrpg-muted', '棋盘、HP、技能冷却及待发送行动已保留。暂停期间不注入战场信息、不同步战场变化；关闭窗口或刷新后仍可继续。'),
        h('div.tsrpg-row', button('继续战斗', () => setBattlePaused(app, b, false), { icon: 'fa-play', cls: 'primary' })),
        h('div.tsrpg-board-wrap', renderBoard({ w: b.w, h: b.h, tiles: b.tiles, cell: app.cellFor(b.w, 312, b.h), terrain: battleTerrain(app, b), units: E.alive(b).filter(u => E.visibleTo(b, 'P', u)), marks: fogMarks(b) })));
}

// ---------------------------------------------------------------- 开战准备

function renderSetup(app, root) {
    const s = app.settings;
    const ui = app.bs;
    if (!app.data.maps.length) {
        root.append(h('div.tsrpg-empty', `资料卡「${app.data.name}」还没有地图。请先在「地图」页创建地图并放置单位，或在「资料卡」页切换资料卡。`));
        return;
    }
    if (!app.data.maps.some(m => m.id === ui.setupMap)) ui.setupMap = app.data.maps[0].id;
    const map = app.data.maps.find(m => m.id === ui.setupMap);
    const terr = id => app.data.terrains.find(t => t.id === id) || { name: id, color: '#999' };
    const unitDefs = new Map(app.data.units.map(u => [u.id, u]));
    const placed = map.placements.filter(p => unitDefs.has(p.unitId));
    const all = placed.map(p => ({ ...unitDefs.get(p.unitId), x: p.x, y: p.y, badge: mapLevel(map.levels, unitDefs.get(p.unitId), p.level) }));
    const counts = side => all.filter(u => u.side === side && u.kind !== 'object').length;
    const problems = E.validateMission(map, app.data.units);
    // 用一个临时战场生成任务说明与增援预告
    const preview = E.createBattle(map, app.data.units, app.data.terrains, app.data.unitTypes);
    // 战争迷雾：开战前只显示我方视野内的敌人
    const units = preview.fog.enabled ? preview.units.filter(u => E.visibleTo(preview, 'P', u)).map(u => ({ ...u, badge: u.level })) : all;
    const marks = fogMarks(preview);
    for (const w of map.reinforcements || []) (marks.get(`${w.x},${w.y}`) || marks.set(`${w.x},${w.y}`, []).get(`${w.x},${w.y}`)).push('m-spawn');

    if (s.ui.layout === 'compact') {
        add(root,
            h('div.tsrpg-row',
                select(app.data.maps.map(m => [m.id, m.name]), map.id, v => { ui.setupMap = v; app.render(); }),
                button('开始战斗', () => startBattle(app, map), { icon: 'fa-flag', cls: 'primary', disabled: problems.length > 0 })),
            problems.map(p => h('div.tsrpg-warn', p)),
            h('div.tsrpg-board-wrap', renderBoard({ w: map.w, h: map.h, tiles: map.tiles, terrain: terr, units, marks, cell: app.cellFor(map.w) })),
            campPanel(app),
        );
        return;
    }

    add(root,
        h('div.tsrpg-row.tsrpg-muted', h('i.fa-solid.fa-address-card'), ` 资料卡：${app.data.name}`,
            h('a.tsrpg-link', { onclick: () => app.setTab('profiles') }, '切换 / 绑定')),
        h('div.tsrpg-row',
            h('b', '选择地图：'),
            select(app.data.maps.map(m => [m.id, `${m.name}（${m.w}×${m.h}）· ${E.MISSION_NAMES[m.mission?.type || 'annihilate']}`]), map.id, v => { ui.setupMap = v; app.render(); }),
            button('开始战斗', () => startBattle(app, map), { icon: 'fa-flag', cls: 'primary', disabled: problems.length > 0 }),
        ),
        h('div.tsrpg-mission', h('i.fa-solid.fa-bullseye'), ' ', missionText(preview)),
        preview.fog.enabled ? h('div.tsrpg-muted', h('i.fa-solid.fa-smog'), ` 战争迷雾：只能看到我方视野内的敌人${preview.fog.ai ? '，敌人同样只知道看得见的我方单位' : '，敌人知道我方所有单位的位置'}。`) : null,
        upcomingWaves(preview) ? h('div.tsrpg-muted', h('i.fa-solid.fa-people-group'), ` 增援：${upcomingWaves(preview)}`) : null,
        map.desc ? h('div.tsrpg-desc', map.desc) : null,
        h('div.tsrpg-row.tsrpg-muted', `我方 ${counts('player')} · 友军 ${counts('ally')} · 敌方 ${preview.fog.enabled ? '?' : counts('enemy')}`),
        campPanel(app),
        problems.map(p => h('div.tsrpg-warn', h('i.fa-solid.fa-triangle-exclamation'), ` ${p}`)),
        h('div.tsrpg-board-wrap', renderBoard({ w: map.w, h: map.h, tiles: map.tiles, terrain: terr, units, marks, cell: Math.min(app.cellFor(map.w), 32) })),
    );
}

export function startBattle(app, map) {
    if (ST.boundProfile()?.id !== app.data.id) return toast('warning', '请先使用当前聊天绑定的资料卡。');
    const s = app.settings;
    const problems = E.validateMission(map, app.data.units);
    if (problems.length) return toast('warning', problems.join('；'));
    const b = E.createBattle(map, app.data.units, app.data.terrains, app.data.unitTypes);
    b.airRule = app.data.rules.airTarget === 'antiAir';
    b.profileId = app.data.id;
    b.profileName = app.data.name;
    b.dropSeed = Math.random().toString(36).slice(2);
    syncGrowth(b, app.data.units);
    syncGauges(b, app.data);
    b.pending.push({ type: 'mission', turn: 1, text: missionText(b) });
    b.pending.push({ type: 'phase', turn: 1, phase: 'player' });
    recordCheckpoint(b, { chat: ST.chatLength(), kind: 'start' });
    app.bs = newBattleUi();
    ST.setBattle(b);
    app.updateInjection();
    toast('success', `战斗开始：${map.name}`);
    app.render();
}

// ---------------------------------------------------------------- 战斗中

function selUnit(b, ui) {
    return ui.sel ? E.getUnit(b, ui.sel) : null;
}

function canControl(b, u) {
    return u && u.hp > 0 && u.side === 'player' && !u.object && !E.isStunned(u) && !u.acted && b.phase === 'player' && !b.result;
}

/** 玩家是否按战争迷雾看棋盘（手动修改时显示全部） */
function fogView(b, ui) {
    return E.fogOn(b, 'P') && !ui?.cheat;
}

/** 玩家眼中 (x,y) 上的单位 */
function seenAt(b, ui, x, y) {
    return fogView(b, ui) ? E.visibleUnitAt(b, 'P', x, y) : E.unitAt(b, x, y);
}

/** 迷雾中的格子（我方视野之外）变暗 */
function fogMarks(b, ui = null, marks = new Map()) {
    if (!fogView(b, ui)) return marks;
    const seen = E.visibleTiles(b, 'P');
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
        if (seen.has(`${x},${y}`)) continue;
        if (!marks.has(`${x},${y}`)) marks.set(`${x},${y}`, []);
        marks.get(`${x},${y}`).push('m-fog');
    }
    return marks;
}

/** 最后发现敌人的位置：半透明的「?」棋子 */
function ghostTokens(b, ui, shown) {
    if (!fogView(b, ui)) return [];
    const taken = new Set(shown.map(u => `${u.x},${u.y}`));
    return E.lastSeen(b, 'P').filter(g => !taken.has(`${g.x},${g.y}`)).map(g => ({
        uid: `ghost:${g.unit.uid}`, ghost: true, side: g.unit.side, icon: '?', color: g.unit.color, x: g.x, y: g.y,
        name: `${g.unit.name}（第 ${g.turn} 回合最后发现于此）`, maxHp: 0,
    }));
}

/** 战场所属资料卡里的道具 */
function itemsOf(app, b) {
    return battleItems(app.settings, b, app.data);
}

/** 正在选择目标的道具 */
function activeItem(app, b) {
    return app.bs.itemId && b.phase === 'player' && !b.result ? itemsOf(app, b).find(i => i.id === app.bs.itemId) || null : null;
}

function visibleFoeIds(b) {
    return new Set(E.alive(b).filter(u => E.team(u) === 'E' && E.visibleTo(b, 'P', u)).map(u => u.uid));
}

function computeMarks(b, ui, item = null) {
    const marks = fogMarks(b, ui);
    const add = (x, y, cls) => {
        const k = `${x},${y}`;
        if (!marks.has(k)) marks.set(k, []);
        marks.get(k).push(cls);
    };
    // 增援出现点：本回合结束时就会出现的用更醒目的样式
    for (const w of b.reinforcements || []) {
        const t = E.nextWaveTurn(b, w);
        if (t != null) add(w.x, w.y, t === b.turn ? 'm-spawn-soon' : 'm-spawn');
    }
    if (item) {
        for (const [x, y] of itemTiles(b, item)) add(x, y, item.target === 'enemy' || (item.target === 'tile' && item.affects !== 'ally') ? 'm-skill' : 'm-heal');
        return marks;
    }
    const u = selUnit(b, ui);
    if (!u || u.hp <= 0) return marks;
    add(u.x, u.y, 'm-sel');

    if (ui.mode === 'move' || ui.mode === 'inspect') {
        const reach = E.reachable(b, u, undefined, false, ui.mode === 'move' && fogView(b, ui));
        const reachCls = ui.mode === 'move' ? 'm-reach' : 'm-reach-foe';
        const threat = new Set();
        for (const n of reach.values()) {
            add(n.x, n.y, reachCls);
            for (const [tx, ty] of E.tilesInRange(b, n.x, n.y, u.rangeMin, u.rangeMax)) threat.add(`${tx},${ty}`);
        }
        for (const k of threat) {
            if (reach.has(k)) continue;
            const [x, y] = k.split(',').map(Number);
            add(x, y, 'm-threat');
        }
    }
    if (ui.mode === 'action' || ui.mode === 'attack') {
        for (const t of E.attackTargets(b, u)) add(t.x, t.y, 'm-target');
        if (ui.mode === 'attack') {
            for (const [x, y] of E.tilesInRange(b, u.x, u.y, u.rangeMin, u.rangeMax)) add(x, y, 'm-threat');
        }
    }
    if (ui.mode === 'skill') {
        const sk = u.skills.find(s => s.id === ui.skillId);
        if (sk) {
            for (const [x, y] of E.skillTargetTiles(b, u, sk)) add(x, y, E.skillTargetSide(sk) === 'enemy' ? 'm-skill' : 'm-heal');
        }
    }
    if (ui.engagement?.skillId) {
        const skill = u.skills.find(sk => sk.id === ui.engagement.skillId);
        if (skill) for (const [x, y] of E.skillAreaTiles(b, u, skill, ui.engagement.x, ui.engagement.y)) add(x, y, 'm-area');
    }
    if (ui.engagement?.targetId) {
        const target = E.getUnit(b, ui.engagement.targetId);
        if (target) add(target.x, target.y, 'm-target');
    }
    return marks;
}

function pushUndo(app, b) {
    // 回合内的操作不改动回溯存档，撤销快照不必复制它
    const { history, ...rest } = b;
    app.bs.undo.push(structuredClone(rest));
    if (app.bs.undo.length > 30) app.bs.undo.shift();
}

function undo(app) {
    if (app.bs.busy || ST.getBattle()?.paused) return;
    const snap = app.bs.undo.pop();
    if (!snap) return;
    if (!snap.history && ST.getBattle()?.history) snap.history = ST.getBattle().history;
    ST.setBattle(snap);
    app.bs.sel = null; app.bs.mode = 'idle';
    app.bs.engagement = null; app.bs.itemId = null;
    app.updateInjection();
    app.render();
}

/** 结算这批事件带来的经验、升级与掉落，相应事件加入待发送行动；提示由返回的 notify 发出（等动画播完） */
function settleGrowth(app, b, events) {
    const ups = [...awardGrowth(b, events, app.data.units), ...rollDrops(b, itemsOf(app, b), { manual: events.some(e => e.type === 'manual') })];
    b.pending.push(...ups);
    const full = applyGauges(b, events, app.data);
    return { ups, notify: () => {
        ups.forEach(e => toast('success', formatEvent(e)));
        full.forEach(n => toast('info', gaugeNotice(n)));
    } };
}

function afterAction(app, b, events, before) {
    for (const ev of events) if (ev) b.pending.push(ev);
    const results = E.commit(b, null);
    b.pending.push(...results);
    const growth = settleGrowth(app, b, [...events, ...results].filter(Boolean));
    app.bs.sel = null; app.bs.mode = 'idle'; app.bs.skillId = null;
    app.bs.engagement = null;
    ST.saveBattle();
    app.updateInjection();
    const notify = () => {
        if (ST.getBattle() !== b || b.paused) return;
        growth.notify();
        if (b.result) toast(b.result === 'victory' ? 'success' : 'error', b.result === 'victory' ? '战斗胜利！' : '战斗失败……');
        else if (!E.alive(b).some(u => u.side === 'player' && !u.acted)) toast('info', '我方单位均已行动，可以结束回合。');
        // 在我方回合分出胜负后不会再有「结束回合」，这里直接描写；选了「生成描写」时由调用方发送
        if (b.result && !app.bs.narrating) autoNarrate(app, b);
    };
    app.render();
    const completed = [...events, ...results, ...growth.ups].filter(Boolean);
    if (app.settings.ui.animate !== false) return playBattleEvents(app, b, before, completed).then(() => { notify(); return completed; });
    notify();
    return completed;
}

/** 释放辅助技能；速攻技能不消耗行动，结算后保持选中并回到原来的步骤（移动前 / 移动后） */
function castSkill(app, b, u, sk, x, y) {
    const back = u.moved ? 'action' : 'move';
    const done = act(app, b, () => E.doSkill(b, u, sk, x, y, app.data.rules));
    if (!E.isQuick(sk) || !done) return done;
    const restore = events => {
        if (ST.getBattle() === b && !app.bs.busy && canControl(b, u)) {
            app.bs.sel = u.uid; app.bs.mode = back; app.bs.skillBack = null; app.render();
        }
        return events;
    };
    return done.then ? done.then(restore) : restore(done);
}

/** 使用道具：不消耗行动，结算后保持原来选中的单位和步骤 */
function castItem(app, b, item, x, y) {
    const ui = app.bs, u = selUnit(b, ui);
    const seen = visibleFoeIds(b), blind = itemIntoFog(b, item, x, y);
    const done = act(app, b, () => useItem(b, item, x, y, app.data.rules));
    if (!done) return done;
    ui.bag = false; ui.itemId = null;
    // 道具带来了迷雾中的情报后不能撤销，避免用撤销侦察
    if (blind || [...visibleFoeIds(b)].some(id => !seen.has(id))) ui.undo = [];
    const restore = events => {
        if (ST.getBattle() === b && app.bs === ui && !ui.busy) {
            if (u && canControl(b, u)) { ui.sel = u.uid; ui.mode = u.moved ? 'action' : 'move'; ui.skillBack = null; }
            app.render();
        }
        return events;
    };
    return done.then ? done.then(restore) : restore(done);
}

function act(app, b, fn) {
    if (app.bs.busy || b.paused || ST.getBattle() !== b) return;
    try {
        pushUndo(app, b);
        const ev = fn();
        return afterAction(app, b, Array.isArray(ev) ? ev : [ev], app.bs.undo.at(-1));
    } catch (err) {
        app.bs.undo.pop();
        toast('warning', err.message || String(err));
        app.render();
    }
}

function onCell(app, b, x, y) {
    const ui = app.bs;
    if (ui.busy || b.paused || ST.getBattle() !== b) return;
    const u = selUnit(b, ui);
    const at = seenAt(b, ui, x, y);
    const key = `${x},${y}`;

    if (ui.cheat) {
        if (ui.cheatTool === 'spawn') manualChange(app, b, { type: 'spawn', defId: ui.cheatDef, x, y });
        else if (ui.cheatTool === 'terrain') manualChange(app, b, { type: 'terrain', terrainId: ui.cheatTerrain, x, y });
        else if (ui.cheatTool === 'remove' && at) manualChange(app, b, { type: 'remove', uid: at.uid });
        else if (ui.cheatTool === 'move' && u) manualChange(app, b, { type: 'move', uid: u.uid, x, y });
        else { ui.sel = at?.uid || null; app.render(); }
        return;
    }

    const item = activeItem(app, b);
    if (item) {
        if (itemTiles(b, item).some(([tx, ty]) => tx === x && ty === y)) return castItem(app, b, item, x, y);
        ui.itemId = null;
        app.render();
        return;
    }

    if (ui.mode === 'move' && u) {
        const fog = fogView(b, ui);
        const reach = E.reachable(b, u, undefined, false, fog);
        if (reach.has(key)) {
            pushUndo(app, b);
            const snapshot = ui.undo.at(-1);
            const seenBefore = fog ? visibleFoeIds(b) : null;
            const ev = E.doMove(b, u, x, y, { fogView: fog });
            if (ev) b.pending.push(ev);
            // 迷雾中发现了新的敌人（或遭遇伏击）后不能撤销，避免用撤销侦察
            if (fog && (ev?.ambush || [...visibleFoeIds(b)].some(id => !seenBefore.has(id)))) {
                ui.undo = [];
                toast(ev?.ambush ? 'warning' : 'info', ev?.ambush ? `遭遇伏击！${ev.ambush.name}埋伏在迷雾中，${u.name}被迫停下。` : '发现了迷雾中的敌人，本次移动无法撤销。');
            }
            const results = E.commit(b, null);
            b.pending.push(...results);
            const growth = settleGrowth(app, b, results); // 移动本身没有经验，但落脚地形可能分出胜负
            growth.notify();
            ui.mode = u.hp > 0 && !b.result ? 'action' : 'idle';
            if (u.hp <= 0) ui.sel = null;
            ST.saveBattle();
            app.updateInjection();
            app.render();
            if (app.settings.ui.animate !== false) return playBattleEvents(app, b, snapshot, [ev, ...results, ...growth.ups].filter(Boolean));
            return;
        }
    }
    if ((ui.mode === 'action' || ui.mode === 'attack') && u && at && E.isFoe(at, u)) {
        if (E.attackTargets(b, u).includes(at)) {
            ui.engagement = { unitId: u.uid, targetId: at.uid };
            app.render(); return;
        }
    }
    if (ui.mode === 'skill' && u) {
        const sk = u.skills.find(s => s.id === ui.skillId);
        if (sk && E.skillTargetTiles(b, u, sk).some(([tx, ty]) => tx === x && ty === y)) {
            if (sk.kind !== 'support') {
                ui.engagement = { unitId: u.uid, skillId: sk.id, x, y };
                app.render(); return;
            }
            return castSkill(app, b, u, sk, x, y);
        }
        ui.mode = ui.skillBack || 'action'; ui.skillId = null; ui.skillBack = null;
        app.render();
        return;
    }
    if (ui.mode === 'action' || ui.mode === 'attack') {
        // 已移动的单位必须先选择行动（或撤销移动）
        if (ui.mode === 'attack') { ui.mode = 'action'; app.render(); }
        return;
    }
    if (at) {
        ui.sel = at.uid;
        ui.mode = canControl(b, at) ? (at.moved ? 'action' : 'move') : 'inspect';
    } else {
        ui.sel = null; ui.mode = 'idle';
    }
    app.render();
}

function onHover(app, b, x, y, refs) {
    const ui = app.bs;
    if (ui.hover && ui.hover[0] === x && ui.hover[1] === y) return;
    ui.hover = [x, y];
    const u = selUnit(b, ui);
    // 范围技能：高亮影响区域
    refs.board.querySelectorAll('.m-area').forEach(c => c.classList.remove('m-area'));
    let preview = '', hoverMap = null;
    const item = activeItem(app, b);
    if (item && itemTiles(b, item).some(([tx, ty]) => tx === x && ty === y)) {
        for (const [ax, ay] of itemArea(b, item, x, y)) refs.board.querySelector(`[data-x="${ax}"][data-y="${ay}"]`)?.classList.add('m-area');
        const heal = item.effects.filter(e => e.type === 'heal_pct').reduce((n, e) => n + (Number(e.value) || 0), 0);
        const fx = item.effects.filter(e => e.type !== 'heal_pct').map(E.effectLabel);
        hoverMap = new Map();
        const list = shownTargets(b, ui, itemAffected(b, item, x, y)).map(t => {
            const dmg = itemDamage(item, t), hurt = E.hpAfterDamage(t, dmg);
            const after = heal && hurt > 0 ? Math.min(t.maxHp, hurt + Math.max(1, Math.round(t.maxHp * heal / 100))) : hurt;
            if (after !== t.hp) hoverMap.set(t.uid, after);
            return [t.name, dmg ? `-${dmg}` : '', after > hurt ? `+${after - hurt}` : '', ...(hurt > 0 ? itemGaugeChanges(item, t).map(c => `${c.gauge.name} ${c.from}→${c.to}`) : [])].filter(Boolean).join(' ');
        });
        preview = `【${item.name}】${list.join('，') || '范围内看不到目标'}${fx.length ? `；${fx.join('、')}` : ''}`;
    }
    if (!item && u && ui.mode === 'skill') {
        const sk = u.skills.find(s => s.id === ui.skillId);
        if (sk && E.skillTargetTiles(b, u, sk).some(([tx, ty]) => tx === x && ty === y)) {
            for (const [ax, ay] of E.skillAreaTiles(b, u, sk, x, y)) {
                refs.board.querySelector(`[data-x="${ax}"][data-y="${ay}"]`)?.classList.add('m-area');
            }
            const aff = shownTargets(b, ui, E.skillAffected(b, u, sk, x, y));
            const rules = app.data.rules;
            const fx = sk.effects.filter(e => !['heal', 'heal_pct', 'temp_hp'].includes(e.type)).map(e => E.effectLabel(e));
            preview = aff.map(target => {
                const c = E.coverFor(b, u, target, sk), t = c ? c.unit : target; // 被援护时由援护者承受
                const bits = c ? [`援护${target.name}`] : [];
                const hit = E.skillHitChance(b, u, sk, t, rules);
                if (hit < 100) bits.push(`命中${hit}%`);
                if (sk.kind !== 'support') {
                    const p = exchangePreview(b, u, t, rules, sk, E.defaultReaction(b, u, t, rules, sk, !!c)), fate = koFate(p.range, t);
                    bits.push(`-${rangeText(p.range)}（${fate ? `${FATE_TEXT[fate]}，` : ''}期望≈${approx(p.expectedDamage)}）`);
                    if (p.counter) bits.push(`可能反击${rangeText(p.counterRange)}，命中${p.counterHit}%`);
                }
                for (const e of sk.effects) {
                    if (e.type === 'heal') bits.push(`+${E.calcHeal(u, t, Number(e.value) || 0, rules, Math.random, true)}`);
                    if (e.type === 'heal_pct') bits.push(`+${Math.min(t.maxHp - t.hp, Math.round(t.maxHp * (Number(e.value) || 0) / 100))}`);
                    if (e.type === 'temp_hp' && !t.object) bits.push(`临时HP ${Math.max(E.tempHp(t), Math.max(1, Math.round(t.maxHp * (Number(e.value) || 0) / 100)))}`);
                }
                return `${t.name} ${bits.join(' ')}`.trim();
            }).join('，');
            if (preview) preview = `【${sk.name}】预计：${preview}${fx.length ? `；附加 ${fx.join('、')}` : ''}`;
            if (E.skillTargetSide(sk) === 'tile') preview = `【${sk.name}】传送到 (${x + 1},${y + 1})${E.terrainAt(b, x, y).name}${fx.length ? `；附加 ${fx.join('、')}` : ''}`;
        }
    }
    const at = seenAt(b, ui, x, y);
    if (!item && u && at && E.isFoe(at, u) && (ui.mode === 'action' || ui.mode === 'attack') && E.attackTargets(b, u).includes(at)) {
        const rules = app.data.rules, c = E.coverFor(b, u, at), t = c ? c.unit : at; // 被援护时由援护者承受
        const p = exchangePreview(b, u, t, rules, null, E.defaultReaction(b, u, t, rules, null, !!c));
        const fate = koFate(p.range, t);
        preview = `${p.firstStrike ? `${t.name}先攻：命中 ${p.counterHit}%，伤害 ${rangeText(p.counterRange)}${koFate(p.counterRange, u) ? '（可能先被击败，无法出手）' : ''}；存活后` : ''}攻击 ${at.name}${c ? `（由${t.name}援护）` : ''}：命中 ${p.hit}%，伤害 ${rangeText(p.range)}${fate ? `（${FATE_TEXT[fate]}）` : E.tempHp(t) ? `（临时HP先抵消 ${Math.min(p.damage, E.tempHp(t))}）` : ''}`
            + (!p.firstStrike && p.counter ? `；反击${fate ? '（若未击败）' : ''}：命中 ${p.counterHit}%，伤害 ${rangeText(p.counterRange)}` : '');
    }
    refs.preview.textContent = ui.engagement ? '' : preview || '';
    // 悬停在可攻击的目标上：棋子血条闪烁显示预计 HP 变化；离开后恢复战斗确认中的预览
    if (item) { /* 上面已经算好 */ } else if (u && ui.mode === 'skill') {
        const sk = u.skills.find(s => s.id === ui.skillId);
        if (sk && sk.kind !== 'support' && E.skillTargetTiles(b, u, sk).some(([tx, ty]) => tx === x && ty === y)) hoverMap = forecastHp(b, u, sk, shownTargets(b, ui, E.skillAffected(b, u, sk, x, y)), app.data.rules);
    } else if (u && at && E.isFoe(at, u) && (ui.mode === 'action' || ui.mode === 'attack') && E.attackTargets(b, u).includes(at)) {
        hoverMap = forecastHp(b, u, null, [at], app.data.rules);
    }
    const shown = hoverMap || refs.basePreview;
    refs.board.querySelectorAll?.('.tsrpg-token[data-uid]').forEach(tok => {
        const unit = E.getUnit(b, tok.dataset.uid);
        if (unit) setTokenPreview(tok, unit, shown?.get(unit.uid));
    });
    clear(refs.hoverInfo);
    const show = at && at !== u && !refs.slot ? at : null;
    ui.showUnit?.(at);
    if (show) refs.hoverInfo.append(unitCard(b, show, true, app.data.rules));
    else {
        const t = E.terrainAt(b, x, y);
        const fog = fogView(b, ui);
        const sight = b.fog?.enabled ? `${Number(t.visionBonus) ? ` 视野${t.visionBonus > 0 ? '+' : ''}${t.visionBonus}` : ''}${Number(t.conceal) > 0 ? ` 隐蔽(${t.conceal}格内才能发现)` : ''}${E.blocksSight(t) ? ' 遮挡视线' : ''}` : '';
        const landFx = E.terrainEffectSummary(t);
        refs.hoverInfo.append(h('div.tsrpg-muted', `(${x + 1},${y + 1}) ${t.name}${t.defBonus ? ` 减伤${t.defBonus}%` : ''}${Number(t.avoid) ? ` 闪避${t.avoid > 0 ? '+' : ''}${t.avoid}%` : ''}${t.healPct ? ` 回复${t.healPct}%` : ''}${t.passable === false ? ' 不可步行' : ''}${landFx ? ` 落脚获得：${landFx}` : ''}${sight} ${t.desc || ''}`));
        if (fog && !E.visibleTiles(b, 'P').has(`${x},${y}`)) refs.hoverInfo.append(h('div.tsrpg-muted', h('i.fa-solid.fa-smog'), ' 迷雾中：看不到这里有没有敌人'));
        const ghost = fog && E.lastSeen(b, 'P').find(g => g.x === x && g.y === y);
        if (ghost) refs.hoverInfo.append(h('div.tsrpg-warn', `最后发现：${ghost.unit.name}（第 ${ghost.turn} 回合），现在可能已经离开`));
        for (const w of b.reinforcements || []) {
            const turn = E.nextWaveTurn(b, w);
            if (w.x !== x || w.y !== y || turn == null) continue;
            refs.hoverInfo.append(h('div.tsrpg-warn', `增援出现点：第 ${turn} 回合结束时 ${b.unitDefs?.[w.unitId]?.name || '?'}×${w.count || 1}${Number(w.every) ? `，之后每 ${w.every} 回合一次` : ''}`));
        }
    }
}

/** mini：战斗小窗里的固定高度状态卡，立绘在左，其余信息紧凑排列 */
function unitCard(b, u, compact = false, rules = null, mini = false) {
    const t = E.terrainAt(b, u.x, u.y);
    const pct = Math.round((u.hp / u.maxHp) * 100);
    const portrait = portraitImg(u);
    return h(`div.tsrpg-card.side-${u.side}${mini ? '.mini' : ''}${portrait ? '.has-portrait' : ''}`, portrait, h('div.tsrpg-card-body',
        h('div.tsrpg-card-title', renderToken(u), h('b', u.name), h('span.tsrpg-tag', E.SIDE_NAMES[u.side]),
            u.squad ? h('span.tsrpg-tag', { title: '小队成员：属于玩家的角色，可以成长' }, '小队') : null,
            levelOf(b, u) ? h('span.tsrpg-tag', `Lv.${levelOf(b, u)}`) : null,
            E.unitTypeName(b, u) ? h('span.tsrpg-tag', { title: b.unitTypes[u.typeId].desc || '' }, E.unitTypeName(b, u)) : null,
            u.object ? h('span.tsrpg-tag', '建筑') : null,
            u.keyTarget ? h('span.tsrpg-tag.key', '★ 关键目标') : null,
            u.acted && !u.object ? h('span.tsrpg-tag', '已行动') : null,
            E.extraActions(b, u) ? h('span.tsrpg-tag', `额外行动 ×${E.extraActions(b, u)}`) : null,
            u.attackOrder === 'last' ? h('span.tsrpg-tag', `${u.weaponName || '重武器'} · 后手`) : null,
            b.airRule && u.flying ? h('span.tsrpg-tag', { title: '只能被对空攻击或其他飞行单位打到' }, '飞行 · 需对空') : null,
            b.airRule && u.antiAir && !u.flying ? h('span.tsrpg-tag', { title: '普通攻击可以打到飞行单位' }, '对空') : null,
            E.taunters(b, u).length ? h('span.tsrpg-tag.dead', `被嘲讽：只能攻击${E.taunters(b, u).map(t => t.name).join('、')}`) : null,
            u.hp <= 0 ? h('span.tsrpg-tag.dead', u.object ? '已摧毁' : '已击败') : null),
        h('div.tsrpg-hp', h('div', { style: { width: `${pct}%` } }), ...tempSegments(u),
            h('span', `HP ${u.hp}/${u.maxHp}${E.tempHp(u) && u.hp > 0 ? ` + 临时 ${E.tempHp(u)}` : ''}`)),
        (u.gauges || []).map(gaugeBar),
        xpBar(growthOf(b, u)),
        statGrid(u, rules, b),
        (u.traits || []).length ? h('div.tsrpg-statuses', u.traits.map(t =>
            h('span.tsrpg-chip', { title: `${t.desc || ''}\n${E.traitSummary(t)}` }, `特质：${t.name}`))) : null,
        (u.statuses || []).length ? h('div.tsrpg-statuses', u.statuses.map(st => {
            const def = E.EFFECTS[st.type] || {};
            return h(`span.tsrpg-chip${def.debuff ? '.debuff' : ''}`, { title: def.help || '' }, `${E.effectLabel(st)} · ${st.turns}回合`);
        })) : null,
        // 技能只列名字：完整说明在悬停提示和行动菜单里
        shownSkills(b, u).length ? h('div.tsrpg-statuses', shownSkills(b, u).map(sk =>
            h(`span.tsrpg-chip.skill${sk.special ? '.special' : ''}${E.skillUsable(sk, u) && E.specialReady(b, u, sk) ? '' : '.off'}`, { title: `${skillInfo(u, sk)}${sk.desc ? `\n${sk.desc}` : ''}` }, `${sk.name}${sk.cdLeft > 0 ? ` ⏳${E.readyTurn(b, u, sk)}回合` : ''}`))) : null,
        compact ? null : h('div.tsrpg-muted', u.object
            ? `不会行动 · 位于${t.name}(${u.x + 1},${u.y + 1})`
            : `${KIND[u.atkType]}攻击${u.flying ? ' · 飞行' : ''}${u.side !== 'player' ? ` · ${AI_NAMES[u.ai] || u.ai}` : ''} · 位于${t.name}(${u.x + 1},${u.y + 1})`),
        u.wb && !mini ? h('div.tsrpg-muted', h('i.fa-solid.fa-book'), ` ${u.wb.book} › ${u.wb.label}`) : null,
    ));
}

// ---------------------------------------------------------------- 小窗：角色条与状态卡

/** 一排头像：HP、状态、是否已行动一目了然；点击等同于点击棋盘上的棋子 */
function roster(app, b, units) {
    const ui = app.bs;
    const chip = u => h(`div.tsrpg-roster-chip.side-${u.side}${u.uid === ui.sel ? '.active' : ''}`, {
        role: 'button', tabindex: '0', title: `${u.name} HP ${u.hp}/${u.maxHp}`,
        onclick: () => pickUnit(app, b, u),
        onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickUnit(app, b, u); } },
        onmouseenter: () => ui.showUnit?.(u), onmouseleave: () => ui.showUnit?.(null),
    }, renderToken(u), h('small', u.name));
    const group = sides => units.filter(u => sides.includes(u.side) && !u.ghost).map(chip);
    const ours = group(['player', 'ally']), foes = group(['enemy']);
    return h('div.tsrpg-roster', { 'data-scroll': 'roster' }, ours, foes.length ? h('span.tsrpg-roster-vs', '⚔') : null, foes);
}

function pickUnit(app, b, u) {
    const ui = app.bs;
    if (ui.busy || b.paused || ST.getBattle() !== b) return;
    // 选择攻击 / 技能目标，或已移动的单位还没行动时，按点击棋盘处理
    if (['action', 'attack', 'skill'].includes(ui.mode) || ui.cheat || activeItem(app, b)) return onCell(app, b, u.x, u.y);
    ui.sel = u.uid;
    ui.mode = canControl(b, u) ? (u.moved ? 'action' : 'move') : 'inspect';
    app.render();
}

/** 没有选中单位时，状态卡的位置显示任务 */
function missionCard(b) {
    const waves = !b.result && upcomingWaves(b);
    return h('div.tsrpg-card.mini.mission', h('div.tsrpg-card-body',
        h('div.tsrpg-card-title', h('i.fa-solid.fa-bullseye'), h('b', b.mapName)),
        h('div', b.result ? `${b.result === 'victory' ? '胜利' : '战败'}：${b.resultReason || ''}` : missionText(b)),
        waves ? h('div.tsrpg-muted', `增援：${waves}`) : null,
        h('div.tsrpg-muted', '点击头像或棋子查看状态，悬停可快速预览。')));
}

// ---------------------------------------------------------------- 立绘演出

/** 对峙横幅：双方都没有立绘时不显示 */
function versusBanner(left, right) {
    if (!left || !right || (!portraitImg(left) && !portraitImg(right))) return null;
    const half = (u, cls) => h(`div.tsrpg-versus-half.${cls}.side-${u.side}`,
        h('span.tsrpg-versus-letter', u.icon || u.name.slice(0, 1)), portraitImg(u, 'wide'), h('b', u.name));
    return h('div.tsrpg-versus', half(left, 'left'), half(right, 'right'));
}

/** 技能特写：回放到施放技能那一帧时，横幅叠在棋盘上 */
function cutIn(b, ui) {
    const cut = ui.playback?.cutin;
    const u = cut && E.getUnit(b, cut.uid);
    return u ? h(`div.tsrpg-cutin.side-${u.side}`, { 'aria-hidden': 'true' }, portraitImg(u, 'wide'), h('div.tsrpg-cutin-text', h('small', u.name), h('b', cut.text))) : null;
}

/** 自定义变量条 */
function gaugeBar(g) {
    return h('div.tsrpg-xp.tsrpg-gauge', { title: `${gaugeWord(g)}\n${g.desc ? `${g.desc}\n` : ''}${gainSummary(g)}` },
        h('div', { style: { width: `${Math.round(g.value / g.max * 100)}%`, background: g.color } }),
        h('span', `${g.icon ? `${g.icon} ` : ''}${g.name} ${g.value}/${g.max}`));
}

/** 技能说明，附上变量消耗 */
function skillInfo(u, sk) {
    const cost = E.gaugeCost(u, sk);
    const sp = sk.special;
    return `${sp ? `特殊行动（${sp.who === 'enemy' ? '敌对角色的' : sp.who === 'ally' ? '同伴的' : ''}${specialWhen(sp.name, sp)}时可用${sp.after ? `，使用后${sp.name} ${sp.after > 0 ? '+' : ''}${sp.after}` : ''}）` : ''}${skillSummary(sk)}${cost ? ` 消耗${cost.gauge.name} ${cost.amount}` : ''}`;
}

/** 经验条 */
function xpBar(st) {
    if (!st) return null;
    const max = st.level >= st.max;
    return h('div.tsrpg-xp', { title: `本场获得 ${st.earned} 经验；结束战斗时写入资料卡` },
        h('div', { style: { width: `${max ? 100 : Math.min(100, Math.round(st.xp / st.need * 100))}%` } }),
        h('span', max ? `Lv.${st.level} 已满级` : `经验 ${st.xp}/${st.need}`));
}

/** 战斗分出胜负后的成长结算：点击后确认并写入资料卡 */
function growthPanel(app, b) {
    const report = b.result ? growthReport(b, app.data.units) : [];
    if (!report.length) return null;
    return h('div.tsrpg-side-card',
        h('div.tsrpg-section-title', h('i.fa-solid.fa-arrow-trend-up'), ' 本场成长'),
        h('ul.tsrpg-growth-lines', report.map(r => h('li', reportLine(r)))),
        h('div.tsrpg-row', button('结算成长并结束战斗', () => endBattle(app), { icon: 'fa-flag-checkered', cls: 'primary', disabled: !!app.bs.busy })),
        h('small.tsrpg-muted', '结束战斗时才写入资料卡；在那之前撤销或回溯，经验也会一并恢复。'));
}

function statGrid(u, rules, b = null) {
    // 受增益 / 减益影响的属性显示为绿色 / 红色
    const cell = (label, key) => {
        const base = u[key], now = E.stat(u, key);
        return h('div', h('small', label), h(`b${now > base ? '.up' : now < base ? '.down' : ''}`, { title: now !== base ? `基础 ${base}` : '' }, String(now)));
    };
    if (u.object) return h('div.tsrpg-stats', cell('DEF', 'def'), cell('MDEF', 'mdef'));
    return h('div.tsrpg-stats',
        cell('ATK', 'atk'), cell('MATK', 'matk'), cell('DEF', 'def'), cell('MDEF', 'mdef'), cell('AGI', 'agi'), cell('MOV', 'mov'),
        h('div', h('small', '射程'), h('b', String(u.rangeMin === u.rangeMax ? u.rangeMax : `${u.rangeMin}-${u.rangeMax}`))),
        E.toughApplies(u, rules) ? h('div', { title: '每次防御或反击消耗1点，耗尽后只能承受伤害；己方阶段开始时回满' }, h('small', '韧性'),
            h(`b${E.canBrace(u, rules) ? '' : '.down'}`, `${E.toughLeft(u)}/${E.toughMax(u)}`)) : null,
        b?.fog?.enabled ? h('div', { title: '战争迷雾中能看到几格内的敌人（含地形加成）' }, h('small', '视野'), h('b', String(E.visionRange(b, u)))) : null);
}

function actionPanel(app, b, u) {
    const ui = app.bs;
    if (ui.busy || !u || u.side !== 'player' || u.object || b.phase !== 'player' || b.result) return null;
    if (E.isStunned(u)) return h('div.tsrpg-warn', '眩晕中，本回合无法行动。');
    const pick = sk => {
        // 只作用于自身的技能直接释放
        if (E.skillTargetSide(sk) === 'self') return castSkill(app, b, u, sk, u.x, u.y);
        ui.skillBack = ui.mode === 'move' || ui.skillBack === 'move' ? 'move' : 'action';
        ui.mode = 'skill'; ui.skillId = sk.id;
        app.render();
    };
    const card = sk => {
        const block = skillBlock(b, u, sk), cost = E.gaugeCost(u, sk);
        return actionCard({
            icon: skillIcon(sk), title: sk.name, note: skillBrief(sk), tags: block ? [] : [
                cost ? `${cost.gauge.icon || `${cost.gauge.name} `}${cost.amount}` : null, sk.uses ? `剩 ${sk.usesLeft}/${sk.uses}` : null],
            block, special: !!sk.special && !block, active: ui.mode === 'skill' && ui.skillId === sk.id, onClick: () => pick(sk),
            hint: `${skillInfo(u, sk)}${sk.desc ? `\n${sk.desc}` : ''}`,
        });
    };
    const listed = shownSkills(b, u), special = listed.filter(sk => sk.special && !E.isQuick(sk));
    const quick = listed.filter(E.isQuick), slow = listed.filter(sk => !E.isQuick(sk) && !sk.special);
    const groups = [
        ['伤害技能', slow.filter(sk => sk.kind !== 'support')],
        ['辅助技能', slow.filter(sk => sk.kind === 'support')],
        ['速攻', quick, '不消耗行动，每回合一次'],
    ];
    const chosen = ui.mode === 'skill' && u.skills.find(sk => sk.id === ui.skillId);
    const detail = chosen ? actionDetail(`【${chosen.name}】点击高亮的格子使用`, `${skillInfo(u, chosen)}${chosen.desc ? `。${chosen.desc}` : ''}`,
        () => { ui.mode = ui.skillBack || 'action'; ui.skillId = null; ui.skillBack = null; app.render(); }) : null;
    if (ui.mode === 'move' || (ui.mode === 'skill' && ui.skillBack === 'move')) {
        return h('div.tsrpg-actions.tsrpg-command',
            detail || h('div.tsrpg-command-main',
                button('原地行动', () => { pushUndo(app, b); ui.mode = 'action'; ui.skillBack = null; u.moved = true; app.render(); }, { icon: 'fa-hand' }),
                h('span.tsrpg-muted', '点击蓝色格子移动；再点一次角色也是原地行动')),
            actionGroups(groups.slice(2), card));
    }
    if (detail) return h('div.tsrpg-actions.tsrpg-command', detail);
    if (ui.mode === 'attack') {
        return h('div.tsrpg-actions.tsrpg-command', actionDetail('【攻击】点击高亮的敌人', attackBrief(u), () => { ui.mode = 'action'; app.render(); }));
    }
    if (ui.mode !== 'action') return null;
    // 行动菜单显示在棋盘上、角色的旁边（见 boardMenu）
    const targets = E.attackTargets(b, u);
    const plainAct = (icon, title, onClick, hint = '') => h('button.menu_button.tsrpg-btn.tsrpg-menu-item', { type: 'button', onclick: onClick, title: hint }, h(`i.fa-solid.${icon}`), title);
    return h('div.tsrpg-command.tsrpg-act-menu', { role: 'menu', 'aria-label': `${u.name}的行动`, 'data-scroll': 'actions' },
        actionGroups([['特殊行动', special]], card),
        actionCard({ icon: 'fa-khanda', title: '攻击', note: attackBrief(u), tags: [`${targets.length} 个目标`], block: targets.length ? '' : '没有目标',
            onClick: () => { ui.mode = 'attack'; ui.skillId = null; ui.skillBack = null; app.render(); }, hint: targets.length ? '也可以直接点击敌人' : '射程内没有敌人' }),
        actionGroups(groups, card),
        h('div.tsrpg-menu-foot',
            plainAct('fa-hourglass', '待机', () => act(app, b, () => E.doWait(b, u))),
            ui.undo.length ? plainAct('fa-rotate-left', '撤销移动', () => undo(app)) : null));
}

const attackBrief = u => `${u.weaponName ? `${u.weaponName} · ` : ''}${KIND[u.atkType] || '物理'} · 射程 ${u.rangeMin === u.rangeMax ? u.rangeMax : `${u.rangeMin}-${u.rangeMax}`}`;

/**
 * 棋盘和浮在上面的行动菜单：选好位置后，菜单出现在角色旁边；还没移动时只在角色脚下提示「原地」。
 * panel 为 actionPanel 的结果；不是菜单时由调用方放在棋盘外面
 */
function boardStage(app, b, u, board, panel) {
    const ui = app.bs;
    const menu = panel?.classList?.contains('tsrpg-act-menu') ? panel : null;
    const stage = h('div.tsrpg-board-stage', board, menu);
    if (menu) {
        // 先按格子估算位置，画面排好后再微调，避开敌人和边缘
        const right = u.x < b.w / 2, down = u.y < b.h / 2;
        Object.assign(menu.style, {
            [right ? 'left' : 'right']: `${(right ? u.x + 1 : b.w - u.x) / b.w * 100}%`,
            [down ? 'top' : 'bottom']: `${(down ? u.y : b.h - u.y - 1) / b.h * 100}%`,
        });
        globalThis.requestAnimationFrame?.(() => placeMenu(app, b, u, stage, board, menu));
    } else if (panel && ui.mode === 'move') {
        board.children[u.y * b.w + u.x]?.append(h('span.tsrpg-stay', '原地'));
    }
    return stage;
}

function placeMenu(app, b, u, stage, board, menu) {
    if (!menu.isConnected) return;
    const rectOf = v => board.children[v.y * b.w + v.x].getBoundingClientRect();
    const origin = stage.getBoundingClientRect(), wrap = stage.parentElement.getBoundingClientRect(), body = app.body?.getBoundingClientRect?.() || wrap;
    // 能看见的棋盘范围
    const view = { l: Math.max(origin.left, wrap.left, body.left), t: Math.max(origin.top, wrap.top, body.top), r: Math.min(origin.right, wrap.right, body.right), b: Math.min(origin.bottom, wrap.bottom, body.bottom) };
    menu.style.maxHeight = `${Math.max(120, view.b - view.t - 8)}px`;
    const { width: w, height: hgt } = menu.getBoundingClientRect(), own = rectOf(u), gap = 6;
    const targets = E.attackTargets(b, u);
    const avoid = E.alive(b).filter(v => v !== u && v.side === 'enemy' && (!fogView(b, app.bs) || E.visibleTo(b, 'P', v))).map(v => [rectOf(v), targets.includes(v) ? 4 : 1]);
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
    const spots = [[own.right + gap, own.top], [own.left - gap - w, own.top], [own.left + own.width / 2 - w / 2, own.bottom + gap], [own.left + own.width / 2 - w / 2, own.top - gap - hgt]]
        .map(([x, y]) => [clamp(x, view.l + 4, view.r - w - 4), clamp(y, view.t + 4, view.b - hgt - 4)]);
    const over = (x, y, r) => x < r.right && x + w > r.left && y < r.bottom && y + hgt > r.top;
    const cost = ([x, y]) => (over(x, y, own) ? 20 : 0) + avoid.reduce((n, [r, k]) => n + (over(x, y, r) ? k : 0), 0);
    const [x, y] = spots.reduce((best, s) => cost(s) < cost(best) ? s : best);
    Object.assign(menu.style, { left: `${x - origin.left}px`, top: `${y - origin.top}px`, right: 'auto', bottom: 'auto' });
}

/** 技能现在不能用的原因；可以使用时为空 */
function skillBlock(b, u, sk) {
    if (sk.cdLeft > 0) return E.isQuick(sk) && Number(sk.cooldown) <= 1 ? '本回合已用' : `第 ${E.readyTurn(b, u, sk)} 回合可用`;
    if (sk.uses && !(sk.usesLeft > 0)) return '次数用完';
    if (!E.specialReady(b, u, sk)) { const g = u.gauges?.find(x => x.id === sk.special.gauge); return sk.special.at === 'full' && g ? `${g.name} ${g.value}/${g.max}` : `需要${specialWhen(sk.special.name, sk.special)}`; }
    const cost = E.gaugeCost(u, sk);
    if (cost && cost.gauge.value < cost.amount) return `${cost.gauge.name} ${cost.gauge.value}/${cost.amount}`;
    return E.skillTargetTiles(b, u, sk).length ? '' : '没有目标';
}

function skillIcon(sk) {
    const side = E.skillTargetSide(sk);
    return sk.kind === 'physical' ? 'fa-khanda' : sk.kind !== 'support' ? 'fa-wand-sparkles' : side === 'tile' ? 'fa-location-arrow' : side === 'enemy' ? 'fa-skull'
        : sk.effects.some(e => e.type.startsWith('heal')) ? 'fa-heart' : 'fa-shield-heart';
}

/** 技能卡片的第二行：只写最要紧的几项，完整说明在选中后显示 */
function skillBrief(sk) {
    const side = E.skillTargetSide(sk);
    const fx = [...sk.effects.map(effectBrief), ...(sk.gauges || []).filter(c => c.name && c.value).map(c => `${c.name} ${c.value > 0 ? '+' : ''}${c.value}`)];
    if (side === 'self' || side === 'tile') return [side === 'self' ? '自身' : `传送 ${sk.rangeMax} 格`, ...fx].join(' · ');
    const range = sk.attackMode === 'mapLine' ? `直线 ${sk.lineLength || 3}` : `射程 ${sk.rangeMin === sk.rangeMax ? sk.rangeMax : `${sk.rangeMin}-${sk.rangeMax}`}`;
    const radius = sk.attackMode === 'mapArea' ? Math.max(1, Number(sk.radius) || 1) : sk.attackMode === 'mapLine' ? 0 : Number(sk.radius) || 0;
    const what = sk.kind === 'support' ? fx.join('、') : `${KIND[sk.kind]} ${sk.power}%`;
    return [what, range, radius ? `范围 ${radius}` : null].filter(Boolean).join(' · ');
}

/** 效果的简短写法 */
const effectBrief = e => e.type === 'heal_pct' ? `恢复 ${e.value}%HP` : e.type === 'heal' ? `恢复 MATK×${e.value}%` : E.effectLabel(e);

/** 技能 / 道具卡片：名称＋简要，右侧是消耗与次数；不能用时改为写明原因 */
function actionCard({ icon, emoji, title, note, tags = [], block = '', active = false, special = false, onClick, hint }) {
    return h(`button.menu_button.tsrpg-btn.tsrpg-act${special ? '.special' : ''}${active ? '.active' : ''}`, { type: 'button', onclick: onClick, disabled: !!block, title: hint || '', 'aria-pressed': active ? 'true' : 'false' },
        h('span.tsrpg-act-icon', emoji || h(`i.fa-solid.${icon}`)),
        h('span.tsrpg-act-text',
            h('span.tsrpg-act-head', h('b', title), block ? h('small.tsrpg-act-tag.block', block) : tags.filter(Boolean).map(t => h('small.tsrpg-act-tag', t))),
            h('small.tsrpg-act-note', note)));
}

function actionGroups(groups, card) {
    const shown = groups.filter(([, list]) => list.length);
    return shown.length ? h('div.tsrpg-act-groups', { 'data-scroll': 'actions' }, shown.map(([name, list, note]) => [
        h(`div.tsrpg-act-title${note ? '.noted' : ''}`, name, note ? h('small', ` ${note}`) : null),
        h('div.tsrpg-act-grid', list.map(card))])) : null;
}

/** 选中技能 / 道具后的完整说明与返回 */
function actionDetail(title, text, back) {
    return h('div.tsrpg-act-detail', h('div', h('b', title), h('small', text)), button('返回', back, { icon: 'fa-xmark' }));
}

/** 「道具」按钮：道具不属于某个角色，不选单位也能用 */
function bagButton(app, b) {
    const ui = app.bs;
    if (!itemsOf(app, b).some(i => i.when === 'battle')) return null;
    return button('道具', () => { ui.bag = !ui.bag; ui.itemId = null; app.render(); }, {
        icon: 'fa-suitcase', cls: ui.bag ? 'active' : '', title: '使用道具（不消耗行动）',
        disabled: !!ui.busy || !!ui.engagement || ui.cheat || !!b.result || b.phase !== 'player',
    });
}

/** 展开的道具栏；没有展开时为 null，照常显示单位的行动 */
function bagPanel(app, b) {
    const ui = app.bs;
    if (!ui.bag || ui.busy || b.result || b.phase !== 'player') return null;
    const cur = activeItem(app, b);
    const card = i => {
        const left = itemLeft(i, b);
        return actionCard({
            emoji: i.icon || '•', title: i.name, note: itemBrief(i, app.data.gauges), tags: [`×${left}`], block: !left ? '用完' : itemTiles(b, i).length ? '' : '没有目标',
            active: i === cur, onClick: () => { ui.itemId = i === cur ? null : i.id; app.render(); }, hint: `${i.desc}\n${itemSummary(i, app.data.gauges)}`,
        });
    };
    return h('div.tsrpg-actions.tsrpg-command.tsrpg-bag',
        cur ? actionDetail(`【${cur.name}】点击高亮的格子使用`, itemSummary(cur, app.data.gauges), () => { ui.itemId = null; app.render(); })
            : h('div.tsrpg-command-main', h('span.tsrpg-muted', '选择道具，不消耗角色的行动'), h('div.tsrpg-spacer'),
                button('收起', () => { ui.bag = false; app.render(); }, { icon: 'fa-xmark', cls: 'ghost' })),
        actionGroups([['道具', itemsOf(app, b).filter(i => i.when === 'battle')]], card));
}

/** 道具卡片的第二行 */
function itemBrief(i, gauges) {
    const dmg = [i.damage || null, i.damagePct ? `${i.damagePct}%HP` : null].filter(Boolean).join('+');
    const what = [dmg ? `伤害 ${dmg}` : null, ...i.effects.map(effectBrief), ...itemGaugeLabels(i, gauges)].filter(Boolean).join('、');
    return [what, i.range ? `${i.range} 格内` : null, i.target === 'tile' && i.radius ? `范围 ${i.radius}` : null].filter(Boolean).join(' · ');
}

/** 战斗中允许修改世界书绑定：把单位定义里的绑定同步到战场单位 */
function syncBindings(app, b) {
    const defs = new Map(app.data.units.map(u => [u.id, u]));
    let changed = false;
    for (const u of b.units) {
        const d = defs.get(u.defId);
        if (!d) continue;
        if (JSON.stringify(d.wb || null) !== JSON.stringify(u.wb || null)) {
            u.wb = d.wb ? structuredClone(d.wb) : null;
            changed = true;
        }
        // 更新前开始的战斗：单位没有韧性字段时按资料卡补上
        if (u.toughMax == null && !u.object) { u.toughMax = E.unitTough(d); u.tough = u.toughMax; changed = true; }
        // 更新前开始的战斗：补上兵种与视野
        if (u.typeId == null) { u.typeId = d.typeId || ''; changed = true; }
        if (u.vision == null) { u.vision = E.unitVision(d); changed = true; }
        if (u.antiAir == null && !u.object) { u.antiAir = !!d.antiAir; changed = true; }
        // AI 倾向随资料卡更新，已在场的单位也立即生效
        const reckless = d.mapReckless !== false;
        if (!!u.hero !== !!d.hero) { if (d.hero) u.hero = true; else delete u.hero; changed = true; }
        if (!!u.squad !== inSquad(d)) { u.squad = inSquad(d); changed = true; }
        if (u.mapReckless !== reckless) { u.mapReckless = reckless; changed = true; }
    }
    // 成长开关与等级：本场还没有获得经验的单位随资料卡更新
    if (syncGrowth(b, app.data.units)) changed = true;
    if (syncGauges(b, app.data)) changed = true;
    if (!b.unitTypes) { b.unitTypes = E.battleUnitTypes(app.data.unitTypes); changed = true; }
    if (!b.dropSeed) { b.dropSeed = Math.random().toString(36).slice(2); changed = true; }
    if (!b.fog) { b.fog = { enabled: false, ai: true }; changed = true; }
    // 对空规则属于资料卡的战斗规则，修改后对进行中的战斗立即生效
    const airRule = app.data.rules.airTarget === 'antiAir';
    if (!!b.airRule !== airRule) { b.airRule = airRule; changed = true; }
    if (changed) { ST.saveBattle(); }
    return changed;
}

function renderActive(app, root, b) {
    const s = app.settings;
    const ui = app.bs;
    if (!ui.playback && syncBindings(app, b)) app.updateInjection();
    const u = selUnit(b, ui);
    if (u && u.hp <= 0 && !ui.cheat) { ui.sel = null; ui.mode = 'idle'; }

    const status = b.result
        ? h(`span.tsrpg-result.${b.result}`, b.result === 'victory' ? '胜利' : '战败')
        : h('span.tsrpg-tag', PHASE[b.phase] || b.phase);
    const left = E.alive(b).filter(x => x.side === 'player' && !x.object && !x.acted && !E.isStunned(x)).length;

    const refs = {};
    refs.preview = h('div.tsrpg-preview');
    refs.hoverInfo = h('div.tsrpg-hoverinfo');
    // 战斗确认时，在棋子血条上预览这次交战的 HP 变化
    refs.basePreview = ui.engagement && !ui.playback ? engagementForecast(app, b) : null;
    // 回放中被击败的单位在倒下那一帧仍然显示（淡出）；战争迷雾中只显示看得见的单位
    const shown = (ui.playback ? b.units.filter(x => (x.hp > 0 && !x.retreated) || ui.playback.effects?.some(e => e.uid === x.uid && e.ko)) : E.alive(b))
        .filter(x => !fogView(b, ui) || E.visibleTo(b, 'P', x) || ui.playback?.effects?.some(e => e.uid === x.uid && e.ko));
    refs.board = renderBoard({
        w: b.w, h: b.h, tiles: b.tiles, cell: app.cellFor(b.w, 312, b.h),
        terrain: battleTerrain(app, b),
        units: [...shown, ...ghostTokens(b, ui, shown)],
        marks: computeMarks(b, ui, activeItem(app, b)),
        effects: ui.playback?.effects,
        area: ui.playback?.area,
        preview: refs.basePreview,
        selected: ui.sel,
        onCell: (x, y) => onCell(app, b, x, y),
        onHover: (x, y) => onHover(app, b, x, y, refs),
        onContext: () => {
            if (ui.itemId) ui.itemId = null;
            else if (ui.mode === 'attack' || ui.mode === 'skill') { ui.mode = ui.mode === 'skill' && ui.skillBack || 'action'; ui.skillId = null; ui.skillBack = null; }
            else { ui.sel = null; ui.mode = 'idle'; }
            app.render();
        },
        onLeave: () => { ui.hover = null; ui.showUnit?.(null); },
    });
    ui.showUnit = null;
    // 行动菜单浮在棋盘上，其余面板放在棋盘外
    const acts = ui.busy || ui.cheat || ui.engagement ? null : bagPanel(app, b) || actionPanel(app, b, u);
    const stage = boardStage(app, b, u, refs.board, acts);
    const panel = acts?.classList.contains('tsrpg-act-menu') ? null : acts;

    const pending = b.pending.filter(e => e.type !== 'phase' || b.pending.length > 1);
    const focus = s.narration.style === 'detail' ? new Set() : pickFocus(b, pending, s.narration);
    const pendingList = h('div.tsrpg-events', pending.length
        ? pending.map(e => h(`div.tsrpg-event${focus.has(e) ? '.focus' : shouldNarrate(e, s.narration) ? '' : '.muted'}`, formatEvent(e)))
        : h('div.tsrpg-muted', '暂无待发送的行动。'));

    if (s.ui.layout === 'compact') {
        // 状态卡固定高度：选中 > 回放中行动的单位 > 任务；悬停时临时换成看的那个单位
        const acting = ui.playback?.effects?.[0]?.uid;
        const base = acting ? E.getUnit(b, acting) : u;
        const content = v => v ? unitCard(b, v, true, app.data.rules, true) : missionCard(b);
        refs.slot = h('div.tsrpg-unit-slot', content(base));
        ui.showUnit = v => { if (!ui.busy) clear(refs.slot).append(content(v || base)); };
        const noteInput = h('input.text_pole', { type: 'text', value: ui.note, placeholder: '补充要求（可选），会和战斗结果一起发送', oninput: e => { ui.note = e.target.value; } });
        add(root,
            h('div.tsrpg-topbar',
                h('div.tsrpg-topbar-info', h('b', `第 ${b.turn} 回合`), status,
                    b.phase === 'player' && !b.result ? h('span.tsrpg-muted', `待行动 ${left}`) : null),
                h('div.tsrpg-btn-group',
                    button('撤销', () => undo(app), { icon: 'fa-rotate-left', disabled: !ui.undo.length || !!ui.busy, title: '撤销上一步操作' }),
                    button('结束回合', () => endTurn(app, b), { icon: 'fa-forward', cls: 'primary', disabled: !!b.result || b.phase !== 'player' || !!ui.busy }),
                    quietTurnButton(app, b)),
                h('div.tsrpg-btn-group.tools', pauseButton(app, b))),
            roster(app, b, shown),
            h('div.tsrpg-board-wrap', stage, cutIn(b, ui)),
            h('div.tsrpg-item-line', h('div.tsrpg-terrain-line', refs.hoverInfo), bagButton(app, b)),
            processStatus(app),
            growthPanel(app, b),
            ui.engagement && !ui.busy ? null : refs.slot,
            ui.busy ? null : ui.cheat ? manualPanel(app, b) : ui.engagement ? engagementPanel(app, b) : panel,
            refs.preview,
            h('div.tsrpg-row.tsrpg-send-row',
                noteInput,
                button('发送行动', () => dispatch(app, b), { icon: 'fa-paper-plane', disabled: !!ui.busy || (!b.pending.length && !ui.note.trim()) }),
                skipButton(app, b),
                b.llm?.proposals ? button('处理剧情提议', () => { app.setLayout('float'); app.setTab('battle'); }, { icon: 'fa-scroll' }) : null,
                button('取消选择', () => { ui.sel = null; ui.mode = 'idle'; app.render(); }, { disabled: !ui.sel })),
            h('details.tsrpg-battle-management', { open: ui.showPending, ontoggle: e => { ui.showPending = e.target.open; } },
                h('summary', `行动与记录（待描写 ${pending.length}）`),
                pendingList,
                b.log.length ? [h('div.tsrpg-muted', '最近的战斗记录'), h('div.tsrpg-events', b.log.slice(-20).map(l => h('div.tsrpg-event', l)))] : null),
            h('details.tsrpg-battle-management', { open: ui.cheat || ui.showManage, ontoggle: e => { ui.showManage = e.target.open; } },
                h('summary', '战斗管理'),
                manualToggle(app),
                rewindButton(app, b),
                button('结束战斗', () => endBattle(app), { icon: 'fa-flag-checkered', cls: 'danger', disabled: !!ui.busy })),
        );
        return;
    }

    const noteBox = textArea(ui.note, v => { ui.note = v; }, 2, '补充要求（可选）：例如“着重描写骑士的心理”。会和战斗结果一起发送。');
    noteBox.addEventListener('input', e => { ui.note = e.target.value; });

    // 状态卡：悬停时临时换成看的那个单位；确认交战时双方都在交战面板里，不再显示
    const card = v => v && v !== u ? unitCard(b, v, true, app.data.rules) : u ? unitCard(b, u, false, app.data.rules)
        : h('div.tsrpg-side-hint', h('i.fa-solid.fa-hand-pointer'), ' 点击我方单位选择，右键取消。悬停查看地形与敌人。');
    refs.slot = h('div.tsrpg-side-slot', card());
    ui.showUnit = v => { if (!ui.busy) clear(refs.slot).append(card(v)); };
    const fighting = !!ui.engagement && !ui.busy && !ui.cheat;

    const sendLabel = { send: '发送给 LLM', fill: '填入输入框', preview: '预览并发送' }[s.send.mode];

    add(root,
        h('div.tsrpg-topbar',
            h('div.tsrpg-topbar-info',
                h('b.tsrpg-map-name', b.mapName), h('span.tsrpg-turn', `第 ${b.turn} 回合`), status,
                b.fog?.enabled ? h('span.tsrpg-tag', { title: E.fogOn(b, 'E') ? '战争迷雾：双方都只能看到视野内的敌人' : '战争迷雾：我方只能看到视野内的敌人' }, h('i.fa-solid.fa-smog'), ' 迷雾') : null,
                b.phase === 'player' && !b.result ? h('span.tsrpg-muted', `待行动 ${left}`) : null),
            h('div.tsrpg-btn-group',
                button('撤销', () => undo(app), { icon: 'fa-rotate-left', disabled: !ui.undo.length || !!ui.busy, title: '撤销上一步操作' }),
                button('结束回合', () => endTurn(app, b), { icon: 'fa-forward', cls: 'primary', disabled: !!b.result || b.phase !== 'player' || !!ui.busy }),
                quietTurnButton(app, b)),
            // 不常用的操作只显示图标（悬停查看说明）
            h('div.tsrpg-btn-group.tools',
                pauseButton(app, b),
                rewindButton(app, b),
                manualToggle(app),
                button('', () => textDialog(app.panel, 'LLM 看到的战场信息', app.battleContext(), { note: '自动注入与 {{srpg}} 宏的内容。可在「设置 → LLM 读取战场」中调整。' }), { icon: 'fa-eye', title: '查看 LLM 看到的战场信息' }),
                button('', () => endBattle(app), { icon: 'fa-flag-checkered', title: '结束 / 放弃战斗' })),
        ),
        h('div.tsrpg-mission',
            h('i.fa-solid.fa-bullseye'), ' ', b.result ? `${b.result === 'victory' ? '胜利' : '战败'}：${b.resultReason || ''}` : missionText(b),
            !b.result && upcomingWaves(b) ? h('div.tsrpg-muted', h('i.fa-solid.fa-people-group'), ` 增援：${upcomingWaves(b)}`) : null),
        h('div.tsrpg-battle',
            h('div.tsrpg-board-wrap', stage, cutIn(b, ui)),
            // 右栏单独滚动，和棋盘一起留在画面里；换了操作步骤时回到顶端
            h('div.tsrpg-side', { 'data-scroll': `side-${fighting ? 'fight' : ui.mode}-${ui.sel || ''}`, style: { '--side-max': `${Math.max(320, (app.body?.clientHeight || 700) - 24)}px` } },
                processStatus(app),
                growthPanel(app, b),
                ui.busy ? null : proposalPanel(app, b),
                ui.busy ? null : ui.cheat ? manualPanel(app, b) : fighting ? engagementPanel(app, b) : panel,
                refs.preview,
                fighting ? null : refs.slot,
                ui.busy || ui.cheat || fighting || (ui.bag && panel) ? null : h('div.tsrpg-row', bagButton(app, b)),
                refs.hoverInfo,
                h('div.tsrpg-side-card',
                    h('div.tsrpg-section-title', h('i.fa-solid.fa-scroll'), ' 待发送的行动', h('small.tsrpg-muted', `${pending.length ? ` ${pending.length} 条` : ''}（${s.narration.style === 'detail' ? '' : '左侧有竖线＝描写重点，'}灰色＝按设置不描写）`)),
                    pendingList,
                    noteBox,
                    h('div.tsrpg-row',
                        button(sendLabel, () => dispatch(app, b), { icon: 'fa-paper-plane', cls: 'primary' }),
                        skipButton(app, b))),
                h('details.tsrpg-log.tsrpg-side-card', { open: ui.showLog, ontoggle: e => { ui.showLog = e.target.open; } },
                    h('summary', h('i.fa-solid.fa-book'), ` 战斗记录（${b.log.length}）`),
                    h('div.tsrpg-events', b.log.slice(-80).map(l => h('div.tsrpg-event', l)))),
            ),
        ),
    );
}

const approx = value => Number(value.toFixed(1));

/** 预览血条：当前 HP，将损失的部分闪烁（回复为绿色），文字显示变化 */
function hpForecast(u, after, fate = '') {
    const max = Math.max(1, u.maxHp);
    const next = Math.max(0, Math.min(max, after));
    const pct = v => `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
    const lo = Math.min(next, u.hp), hi = Math.max(next, u.hp);
    const ko = next <= 0 && u.hp > 0;
    // 将损失 / 回复的部分直接画在血条上（标出 −伤害；击败时标出「击败」）
    const chunk = hi > lo ? h(`div.tsrpg-fbar-${next < u.hp ? 'loss' : 'gain'}`, { style: { left: pct(lo), width: pct(hi - lo) } },
        h('span', ko ? fate === 'maybe' ? '可能击败' : '击败' : `${next < u.hp ? '−' : '+'}${hi - lo}`)) : null;
    return h(`div.tsrpg-fbar.side-${u.side}${ko ? '.ko' : ''}`, { title: `HP ${u.hp}/${u.maxHp}${next !== u.hp ? ` → ${next}` : ''}` },
        h('div.tsrpg-fbar-keep', { style: { width: pct(lo) } }), ...tempSegments(u, 'tsrpg-fbar-temp'), chunk,
        chunk ? null : h('span.tsrpg-fbar-text', `${u.hp}/${u.maxHp}`));
}

/** 交战预测的一侧：头像、名字、HP 变化，下面是大血条和一个小标签 */
function forecastSide(u, after, tag, rules, cls = '', tempAfter = 0, fate = '') {
    const next = Math.max(0, after);
    const temp = u.hp > 0 ? E.tempHp(u) : 0;
    return h(`div.tsrpg-fc-side${cls}`,
        h('div.tsrpg-fc-name', renderToken(u), h('b', u.name),
            h('small.tsrpg-fc-hp', next === u.hp ? `${u.hp}/${u.maxHp}` : `${u.hp} → ${next}`),
            temp ? h('small.tsrpg-fc-temp', { title: '临时HP：先于HP承受伤害，到期消失' }, `临时 ${tempAfter === temp ? temp : `${temp}→${tempAfter}`}`) : null,
            E.toughApplies(u, rules) ? h('small.tsrpg-fc-tough', { title: '韧性：防御或反击各消耗1点' }, `🛡${E.toughLeft(u)}`) : null),
        hpForecast(u, after, fate),
        tag ? h('div.tsrpg-fc-tag', tag) : null);
}

/** 一次交战的预计 HP（按命中计算；被援护时由援护者承受；反击 / 先攻计入攻击者） */
function forecastHp(b, actor, skill, targets, rules) {
    const map = new Map(), life0 = new Map();
    let actorLife = E.effectiveHp(actor);
    for (const t of targets) {
        const c = E.coverFor(b, actor, t, skill || null);
        const v = c ? c.unit : t;
        const p = exchangePreview(b, actor, v, rules, skill || null, E.defaultReaction(b, actor, v, rules, skill || null, !!c));
        // 先扣临时HP：记录有效生命，再换算成结算后的 HP
        const life = Math.max(0, (life0.get(v.uid) ?? E.effectiveHp(v)) - (p.hit > 0 ? p.damage : 0));
        life0.set(v.uid, life);
        map.set(v.uid, Math.min(v.hp, life));
        if (p.responds && (p.firstStrike || life > 0)) actorLife -= p.counter;
    }
    const actorHp = Math.max(0, Math.min(actor.hp, actorLife));
    if (actorHp !== actor.hp) map.set(actor.uid, actorHp);
    return map;
}

/** 战争迷雾中界面只预览看得见的目标（范围攻击打到迷雾里的敌人时，结算后才知道） */
function shownTargets(b, ui, list) {
    return fogView(b, ui) ? list.filter(t => E.visibleTo(b, 'P', t)) : list;
}

function engagementForecast(app, b) {
    const plan = app.bs.engagement;
    const actor = E.getUnit(b, plan.unitId);
    if (!actor) return null;
    const skill = plan.skillId && actor.skills.find(sk => sk.id === plan.skillId);
    const target = plan.targetId && E.getUnit(b, plan.targetId);
    const targets = skill ? shownTargets(b, app.bs, E.skillAffected(b, actor, skill, plan.x, plan.y)) : target ? [target] : [];
    return forecastHp(b, actor, skill || null, targets, app.data.rules);
}

function previewCard(b, actor, target, rules, skill, reaction, defendingView = false) {
    const p = exchangePreview(b, actor, target, rules, skill, reaction);
    const targetAfter = E.hpAfterDamage(target, p.hit > 0 ? p.damage : 0);
    const tempLeft = (u, dmg) => Math.max(0, E.tempHp(u) - dmg);
    const countered = p.responds && (p.firstStrike || targetAfter > 0);
    const actorAfter = countered ? E.hpAfterDamage(actor, p.counter) : actor.hp;
    // 目标一侧的标签：命中率，以及防御 / 韧性耗尽等状态
    const state = reaction === 'defend' && !target.object ? ' · 防御' : !target.object && E.isFoe(actor, target) && !E.canBrace(target, rules) ? ' · 韧性耗尽' : '';
    const fate = p.hit > 0 ? koFate(p.range, target) : '', counterFate = countered && p.counterHit > 0 ? koFate(p.counterRange, actor) : '';
    const hurt = (range, f) => ` · 伤害 ${rangeText(range)}${f ? ` · ${FATE_TEXT[f]}` : ''}`;
    const hit = forecastSide(target, targetAfter, `命中 ${p.hit}%${state}${hurt(p.range, fate)}`, rules, defendingView ? '' : '.right', tempLeft(target, p.hit > 0 ? p.damage : 0), fate);
    const strikeTag = countered ? `${p.firstStrike ? '先攻' : '反击'} 命中 ${p.counterHit}%${hurt(p.counterRange, counterFate)}` : p.responds ? `击败则无反击（否则反击 ${rangeText(p.counterRange)}）` : '无反击';
    const strike = forecastSide(actor, actorAfter, strikeTag, rules, defendingView ? '.right' : '', tempLeft(actor, countered ? p.counter : 0), counterFate);
    // 兵种克制：进攻方向，以及对方反击时的方向
    const edges = [[actor, target], ...(p.responds ? [[target, actor]] : [])].map(([a, d]) => {
        const label = E.matchupLabel(E.matchup(b, a, d));
        return label ? `${E.unitTypeName(b, a)}→${E.unitTypeName(b, d)}：${label}` : '';
    }).filter(Boolean);
    const changes = E.gaugeChanges(skill?.gauges, target);
    return h('div.tsrpg-exchange-card', { title: `命中伤害 ${rangeText(p.range)}，命中率 ${p.hit}%，期望伤害 ≈${approx(p.expectedDamage)}${p.responds ? `；${p.firstStrike ? '先攻' : '存活后反击'} ${rangeText(p.counterRange)}，命中率 ${p.counterHit}%` : ''}` },
        h('div.tsrpg-forecast', defendingView ? [hit, h('div.tsrpg-fc-vs', '⚔'), strike] : [strike, h('div.tsrpg-fc-vs', '⚔'), hit]),
        edges.length ? h('div.tsrpg-edge', h('i.fa-solid.fa-chess'), ` 兵种克制　${edges.join('；')}`) : null,
        changes.length ? h('div.tsrpg-edge', `命中后${changes.map(c => `${c.gauge.name} ${c.from}→${c.to}`).join('、')}`) : null,
        p.firstStrike && counterFate ? h('div.tsrpg-warn', defendingView ? '我方先攻可能击败对手，使其无法出手。' : '我方存在先被击败、无法出手的风险。') : null);
}

/** 多目标技能：每个目标一行血条预览，攻击者合计反击 */
function multiForecast(b, actor, skill, targets, rules) {
    const map = forecastHp(b, actor, skill, targets, rules);
    return h('div.tsrpg-exchange-card.tsrpg-multi-forecast',
        forecastSide(actor, map.get(actor.uid) ?? actor.hp, map.has(actor.uid) ? '会受到反击' : '无反击', rules),
        targets.map(t => {
            const c = E.coverFor(b, actor, t, skill);
            const v = c ? c.unit : t;
            const p = exchangePreview(b, actor, v, rules, skill, E.defaultReaction(b, actor, v, rules, skill, !!c));
            const fate = p.hit > 0 ? koFate(p.range, v) : '';
            return h('div.tsrpg-fc-row', renderToken(v), h('b', v.name), hpForecast(v, map.get(v.uid) ?? v.hp, fate),
                h('small', `${c ? `援护${t.name} · ` : ''}${E.isFoe(actor, v) ? '' : '误伤 · '}命中 ${p.hit}% · 伤害 ${rangeText(p.range)}${fate ? ` · ${FATE_TEXT[fate]}` : ''}${p.responds ? ` · 反击 ${rangeText(p.counterRange)}` : ''}`));
        }));
}

function engagementPanel(app, b) {
    const plan = app.bs.engagement;
    const actor = E.getUnit(b, plan.unitId);
    const skill = plan.skillId && actor?.skills.find(sk => sk.id === plan.skillId);
    const target = plan.targetId && E.getUnit(b, plan.targetId);
    const targets = actor ? skill ? shownTargets(b, app.bs, E.skillAffected(b, actor, skill, plan.x, plan.y)) : target ? [target] : [] : [];
    const covered = t => actor && E.coverFor(b, actor, t, skill);
    return h('div.tsrpg-engagement',
        h('div.tsrpg-section-title', h('i.fa-solid.fa-khanda'), ' 战斗确认'),
        h('b', { title: skill ? skillInfo(actor, skill) : '' }, `${actor?.name || '单位'} → ${skill ? skill.name : target?.name || '目标'}`),
        targets.length === 1 ? versusBanner(actor, covered(targets[0])?.unit || targets[0]) : null,
        targets.length > 1 ? multiForecast(b, actor, skill, targets, app.data.rules) : targets.map(t => {
            const c = covered(t);
            if (!c) return previewCard(b, actor, t, app.data.rules, skill, E.defaultReaction(b, actor, t, app.data.rules, skill));
            return [h('div.tsrpg-warn', `【援护】${c.unit.name}将替${t.name}承受这次攻击（不反击）`),
                previewCard(b, actor, c.unit, app.data.rules, skill, E.defaultReaction(b, actor, c.unit, app.data.rules, skill, true))];
        }),
        !targets.length ? h('div.tsrpg-warn', fogView(b, app.bs) ? '范围内没有看得见的目标（迷雾中可能有敌人）；执行仍会消耗技能。' : '范围内没有目标；执行仍会消耗技能。') : null,
        h('div.tsrpg-row.tsrpg-engagement-buttons',
            button('战斗', () => performEngagement(app, b, false), { icon: 'fa-khanda', cls: 'primary' }),
            button('战斗并生成描写', () => performEngagement(app, b, true), { icon: 'fa-comment' }),
            button('取消', () => { app.bs.engagement = null; app.render(); })),
    );
}

export async function performEngagement(app, b, narrate = false) {
    if (app.bs.busy || b.paused || ST.getBattle() !== b || !app.bs.engagement) return;
    if (narrate && ST.isGenerating()) return toast('warning', 'LLM正在生成，请稍后再选择生成描写。');
    const plan = app.bs.engagement;
    const actor = E.getUnit(b, plan.unitId);
    const skill = plan.skillId && actor?.skills.find(sk => sk.id === plan.skillId);
    const target = plan.targetId && E.getUnit(b, plan.targetId);
    if (!canControl(b, actor) || (plan.skillId && !skill) || (!skill && !target)) {
        app.bs.engagement = null; app.render(); return toast('warning', '战场已变化，请重新选择攻击。');
    }
    app.bs.engagement = null;
    const ui = app.bs;
    ui.narrating = narrate;
    const events = await Promise.resolve(act(app, b, () => {
        // 对方的反应：被援护时由援护者防御
        const react = t => {
            const c = E.coverFor(b, actor, t, skill || null);
            const v = c ? c.unit : t;
            return [v.uid, E.defaultReaction(b, actor, v, app.data.rules, skill || null, !!c)];
        };
        if (!skill) return E.doAttack(b, actor, target, app.data.rules, Math.random, react(target)[1]);
        const responses = Object.fromEntries(E.skillAffected(b, actor, skill, plan.x, plan.y).map(react));
        return E.doSkill(b, actor, skill, plan.x, plan.y, app.data.rules, Math.random, responses);
    })).finally(() => { ui.narrating = false; });
    if (narrate) sendEngagementNarration(app, b, events);
}

/**
 * 发送「生成描写」：选中的交战必须描写，自上次发送以来的其余行动作为背景信息一并发送，
 * 之后清空待发送列表，避免已经过去的行动在下次发送时被重复要求描写。
 */
function sendEngagementNarration(app, b, events) {
    if (!events?.length || ST.getBattle() !== b || b.paused) return false;
    if (ST.isGenerating()) { toast('warning', 'LLM正在生成，本次战斗已保留在待发送行动中。'); return false; }
    let note = app.bs.note;
    if (app.settings.send.includeInput) note = [note, ST.readMainInput().trim()].filter(Boolean).join('\n');
    const chosen = new Set(events);
    const all = [...b.pending, ...events.filter(e => !b.pending.includes(e))];
    // 用户明确要求描写这次交战：攻击 / 技能不受「描写设置」限制，不能被归为可略过的背景信息
    const text = composeMessage(b, all, app.settings, note, {
        force: e => chosen.has(e) && (e.type === 'attack' || e.type === 'skill'),
        background: e => !chosen.has(e),
    });
    if (ST.sendAsUser(text) === false) return false;
    b.pending = [];
    logEvents(b, all);
    app.bs.note = '';
    ST.saveBattle(); app.render();
    return true;
}

function askReaction(app, b, request) {
    const { attacker, target, skill, cover } = request;
    const fallback = E.defaultReaction(b, attacker, target, app.data.rules, skill, !!cover);
    if (target.side !== 'player' || target.object || !E.isFoe(attacker, target) || app.settings.ui.confirmDefense === false || app.isOpen === false) return fallback;
    return new Promise(resolve => {
        const ui = app.bs;
        let done = false;
        const settle = value => {
            if (done) return;
            done = true; overlay.remove(); ui.cancelReaction = null;
            app.panel.classList.remove('tsrpg-reaction-open');
            ui.busy = '回合结算中……';
            resolve(value);
        };
        // 有韧性时可以防御 / 反击，也可以主动承受以保留韧性；韧性耗尽时只能承受。都可以选择生成描写
        const braced = E.canBrace(target, app.data.rules);
        const guard = braced && E.canDefend(target); // 封印防御时不能防御
        const tough = E.toughApplies(target, app.data.rules);
        const responds = E.canRespond(b, attacker, target, app.data.rules, skill, !!cover);
        const generate = reaction => {
            if (ST.isGenerating()) return toast('warning', 'LLM正在生成，请稍后再选择生成描写。');
            settle({ reaction, narrate: true });
        };
        const defend = guard ? button('防御', () => settle('defend'), { icon: 'fa-shield', cls: 'primary' }) : null;
        const counter = responds ? button('反击', () => settle('counter'), { icon: 'fa-khanda' }) : null;
        const endure = button('承受', () => settle('none'), { icon: 'fa-heart-crack', cls: braced ? '' : 'primary', title: braced && tough ? '不防御也不反击，承受全额伤害，保留韧性' : '' });
        const defendNarrate = guard ? button('防御并生成描写', () => generate('defend'), { icon: 'fa-comment' }) : null;
        const counterNarrate = responds ? button('反击并生成描写', () => generate('counter'), { icon: 'fa-comment' }) : null;
        const endureNarrate = button('承受并生成描写', () => generate('none'), { icon: 'fa-comment' });
        const cancel = button('取消本次回合', () => settle(null));
        const choices = [counter, counterNarrate, defend, defendNarrate, endure, endureNarrate, cancel].filter(Boolean);
        const option = (title, reaction, buttons) => h('div.tsrpg-option',
            h('div.tsrpg-option-head', h('b', title), h('div.tsrpg-option-buttons', buttons)),
            previewCard(b, attacker, target, app.data.rules, skill, reaction, true));
        ui.busy = `等待${target.name}选择${!braced ? '承受' : [responds && '反击', guard && '防御', '承受'].filter(Boolean).join('、')}`;
        const overlay = h('div.tsrpg-overlay', { onkeydown: e => {
            if (e.key === 'Escape') { e.preventDefault(); settle(null); }
            if (e.key === 'Tab') {
                e.preventDefault();
                const index = choices.indexOf(document.activeElement);
                choices[(index + (e.shiftKey ? -1 : 1) + choices.length) % choices.length].focus();
            }
        } }, h('div.tsrpg-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': braced ? '选择反击、防御或承受' : '承受攻击' },
            h('div.tsrpg-section-title', `${attacker.name}即将${skill ? `使用【${skill.name}】攻击` : '攻击'}${cover ? `${cover.name}，由${target.name}援护承受` : target.name}`),
            versusBanner(target, attacker),
            cover ? h('div.tsrpg-muted', `援护：${target.name}替${cover.name}挡下这次攻击，可以防御或承受，不能反击。`) : null,
            !braced ? h('div.tsrpg-warn', `${target.name}韧性耗尽，无法防御或反击，只能承受全额伤害（己方阶段开始时回满）。`)
                : !responds && !cover ? h('small.tsrpg-muted', E.hasStatus(target, 'seal_counter') ? `${target.name}的反击被封印，本次无法反击。` : skill?.noCounter ? '这个技能无法被反击。' : '本次无法反击（射程、眩晕、反击设置或MAP攻击限制）。') : null,
            braced && !guard ? h('div.tsrpg-warn', `${target.name}的防御被封印，不能防御${responds ? '，可以反击或承受' : '，只能承受'}。`) : null,
            // 每个选项一张卡片：标题旁就是按钮，下面是双方血条预览
            responds ? option('选择反击时', 'counter', [counter, counterNarrate]) : null,
            guard ? option('选择防御时', 'defend', [defend, defendNarrate]) : null,
            option('选择承受时', 'none', [endure, endureNarrate]),
            h('small.tsrpg-muted', `${guard ? '防御减伤并放弃反击；' : ''}${braced ? '反击需要受击后存活。' : ''}${braced && tough ? `${guard ? '防御或反击' : '反击'}消耗1点韧性（剩余 ${E.toughLeft(target)}/${E.toughMax(target)}），承受不消耗。` : ''}「…并生成描写」：回合结算后详细描写这次交战。`),
            h('div.tsrpg-row.tsrpg-option-foot', cancel),
        ));
        ui.cancelReaction = () => settle(null);
        app.panel.classList.add('tsrpg-reaction-open');
        app.render(); app.panel.append(overlay); (defend || endure).focus();
    });
}

function processStatus(app) {
    return app.bs.busy ? h('div.tsrpg-busy.tsrpg-process-status', { 'aria-live': 'polite' },
        h('span', app.bs.busy), app.bs.playback ? button('跳过过程', () => { app.bs.skipPlayback = true; }, { icon: 'fa-forward-fast' }) : null) : null;
}

function quietTurnButton(app, b) {
    return button('仅结算回合', () => endTurn(app, b, true), { icon: 'fa-forward-step', disabled: !!b.result || b.phase !== 'player' || !!app.bs.busy, title: '只用内置AI结算，不调用LLM，也不发送提示词；行动保留，可稍后手动发送' });
}

function manualToggle(app) {
    return button(app.bs.cheat ? '退出手动修改' : '手动修改', () => {
        app.bs.cheat = !app.bs.cheat;
        app.bs.engagement = null;
        app.bs.mode = 'idle'; app.bs.sel = null;
        app.render();
    }, { icon: 'fa-wrench', cls: app.bs.cheat ? 'active' : '', disabled: !!app.bs.busy, title: app.bs.cheat ? '退出手动修改' : '手动修改：放置 / 撤除 / 移动单位、调整数值、改地形' });
}

function manualChange(app, b, change) {
    if (app.bs.busy || b.paused || ST.getBattle() !== b) return;
    pushUndo(app, b);
    try {
        const events = applyManualChange(b, change, app.data);
        b.pending.push(...events);
        settleGrowth(app, b, events).notify();
        ST.saveBattle(); app.updateInjection(); app.render();
    } catch (err) {
        app.bs.undo.pop();
        toast('warning', err.message || String(err));
        app.render();
    }
}

function manualPanel(app, b) {
    const ui = app.bs;
    const u = E.getUnit(b, ui.sel);
    if (!app.data.units.some(d => d.id === ui.cheatDef)) ui.cheatDef = app.data.units[0]?.id || null;
    if (!app.data.terrains.some(t => t.id === ui.cheatTerrain)) ui.cheatTerrain = app.data.terrains[0]?.id || null;
    const tools = [['edit', '选中 / 改数值'], ['spawn', '放置单位'], ['remove', '撤除单位'], ['move', '移动所选单位'], ['terrain', '改地形']];
    const hints = { edit: '点击棋子或下拉选择单位，修改立即生效。', spawn: '选择单位类型，然后点击空格放置。', remove: '点击棋子撤除，可用顶部「撤销」恢复。', move: '先选择单位，再点击空格移动，不消耗行动。', terrain: '选择地形，然后点击格子替换。' };
    return h('div.tsrpg-manual-panel',
        h('b', '手动修改（仅当前战斗）'),
        h('div.tsrpg-row', select(tools, ui.cheatTool, v => { ui.cheatTool = v; app.render(); })),
        h('small.tsrpg-muted', hints[ui.cheatTool]),
        ui.cheatTool === 'spawn' ? field('单位类型', select(app.data.units.map(d => [d.id, `${d.name} · ${E.SIDE_NAMES[d.side]}`]), ui.cheatDef, v => { ui.cheatDef = v; })) : null,
        ui.cheatTool === 'terrain' ? field('地形', select(app.data.terrains.map(t => [t.id, t.name]), ui.cheatTerrain, v => { ui.cheatTerrain = v; })) : null,
        field('所选单位', select([['', '— 选择单位 —'], ...b.units.map(unit => [unit.uid, `${unit.name} · ${E.SIDE_NAMES[unit.side]}${unit.retreated ? '（已撤除）' : unit.hp <= 0 ? '（倒下）' : ''}`])], ui.sel || '', v => { ui.sel = v || null; app.render(); })),
        u ? [
            h('div.tsrpg-grid3',
                [['hp', '当前HP'], ['maxHp', '最大HP'], ['atk', 'ATK'], ['matk', 'MATK'], ['def', 'DEF'], ['mdef', 'MDEF'], ['agi', 'AGI'], ['mov', 'MOV'], ['rangeMin', '最小射程'], ['rangeMax', '最大射程'], ['tough', '当前韧性'], ['toughMax', '韧性上限'], ['vision', '视野']].map(([key, label]) => field(label, numInput(key === 'tough' ? E.toughLeft(u) : key === 'toughMax' ? E.toughMax(u) : key === 'vision' ? E.stat({ ...u, statuses: [], traits: [] }, 'vision') : u[key], value => manualChange(app, b, { type: 'stat', uid: u.uid, key, value }), { min: key === 'maxHp' ? 1 : 0 })))),
            field('兵种', select([['', '— 无兵种 —'], ...Object.entries(b.unitTypes || {}).map(([id, t]) => [id, t.name])], u.typeId || '', value => manualChange(app, b, { type: 'stat', uid: u.uid, key: 'typeId', value }))),
            field('阵营', select(Object.entries(E.SIDE_NAMES), u.side, value => manualChange(app, b, { type: 'stat', uid: u.uid, key: 'side', value }))),
            field('普通攻击顺序', select([['normal', '普通'], ['last', '后手 / 大剑']], u.attackOrder || 'normal', value => manualChange(app, b, { type: 'stat', uid: u.uid, key: 'attackOrder', value }))),
            h('div.tsrpg-row', ['flying', 'antiAir', 'acted', 'keyTarget'].map((key, i) => checkbox(['飞行', '普通攻击可对空', '已行动', '关键目标'][i], !!u[key], value => manualChange(app, b, { type: 'stat', uid: u.uid, key, value })))),
            h('div.tsrpg-row',
                button('满血 / 重置行动技能', () => manualChange(app, b, { type: 'restore', uid: u.uid }), { icon: 'fa-heart' }),
                button('撤除所选单位', () => manualChange(app, b, { type: 'remove', uid: u.uid }), { cls: 'danger' })),
            u.gauges?.length ? h('div.tsrpg-grid3', u.gauges.map(g => field(g.name, numInput(g.value, value => manualChange(app, b, { type: 'gauge', uid: u.uid, id: g.id, value }), { min: 0, max: g.max })))) : null,
        ] : null,
        itemsOf(app, b).length ? h('div.tsrpg-row',
            select(itemsOf(app, b).map(i => [i.id, `${i.icon} ${i.name} ×${itemLeft(i, b)}`]), ui.cheatItem ||= itemsOf(app, b)[0].id, v => { ui.cheatItem = v; }),
            button('添加道具', () => {
                const list = itemsOf(app, b), item = list.find(i => i.id === ui.cheatItem) || list[0];
                item.extra += 1; app.save(); app.render();
            }, { icon: 'fa-plus', title: '直接加入资料卡的道具库存，不随撤销恢复' })) : null,
        button('击败场上全部敌人', () => manualChange(app, b, { type: 'defeatEnemies' }), { cls: 'danger' }),
        h('div.tsrpg-row',
            checkbox('战争迷雾', !!b.fog?.enabled, enabled => manualChange(app, b, { type: 'fog', enabled, ai: b.fog?.ai !== false })),
            b.fog?.enabled ? checkbox('敌方 AI 受迷雾限制', b.fog.ai !== false, ai => manualChange(app, b, { type: 'fog', enabled: true, ai })) : null),
        b.fog?.enabled ? h('small.tsrpg-muted', '手动修改期间显示全部单位（含迷雾中的敌人）；退出后恢复迷雾。') : null,
        h('small.tsrpg-muted', '可撤销；除添加道具会直接计入库存外，资料卡不受影响。修改会保存在战斗中，并在下一次发送行动时附带说明。'),
    );
}

async function endTurn(app, b, quiet = false) {
    if (app.bs.busy || b.paused || ST.getBattle() !== b) return;
    const left = E.alive(b).filter(x => x.side === 'player' && !x.object && !x.acted && !E.isStunned(x)).length;
    if (left && !confirm(`还有 ${left} 个我方单位未行动，确定结束回合吗？`)) return;
    const s = app.settings;
    const ui = app.bs;
    const before = structuredClone(b);
    let events;
    const narratedActors = new Set();
    ui.busy = '敌方回合结算中……';
    ui.sel = null; ui.mode = 'idle'; ui.engagement = null; ui.bag = false; ui.itemId = null;
    app.render();
    try {
        events = await runAiPhases(app, b, {
            quiet,
            chooseReaction: async request => {
                const choice = await askReaction(app, b, request);
                if (choice?.narrate) narratedActors.add(request.attacker.uid);
                return choice?.reaction || choice;
            },
            processEvents: async (snapshot, batch) => {
                if (s.ui.animate !== false) await playBattleEvents(app, b, snapshot, batch);
            },
        });
    } catch (err) {
        if (app.bs === ui) { ui.busy = null; ui.playback = null; }
        if (ST.getBattle() === b) { ST.setBattle(before); app.updateInjection(); toast('warning', err.message || String(err)); }
        app.render(); return;
    }
    if (app.bs !== ui || ST.getBattle() !== b) return;
    ui.busy = null;
    b.pending.push(...hideFogEvents(b, events));
    const growth = settleGrowth(app, b, events);
    recordCheckpoint(b, { chat: ST.chatLength() });
    app.bs.undo = [];
    app.bs.sel = null; app.bs.mode = 'idle';
    ST.saveBattle();
    app.updateInjection();
    app.render();
    if (ST.getBattle() !== b || b.paused) return;
    growth.notify();
    if (b.result) toast(b.result === 'victory' ? 'success' : 'error', b.result === 'victory' ? '战斗胜利！' : '战斗失败……');
    if (narratedActors.size) {
        sendEngagementNarration(app, b, events.filter(e => narratedActors.has(e.actor?.uid) && ['attack', 'skill', 'move'].includes(e.type)));
    } else if (!quiet) autoNarrate(app, b);
}

/** 不描写待发送的行动：移入战斗记录，棋盘不变；keep 为继续保留的事件 */
function skipPending(b, keep = []) {
    logEvents(b, b.pending.filter(e => !keep.includes(e)));
    b.pending = keep;
    ST.saveBattle();
}

function logEvents(b, events) {
    b.log.push(...events.map(formatEvent).filter(Boolean));
    if (b.log.length > 300) b.log.splice(0, b.log.length - 300);
}

function skipButton(app, b) {
    return button('跳过描写', () => {
        if (app.bs.busy || b.paused || ST.getBattle() !== b) return;
        pushUndo(app, b);
        skipPending(b);
        app.render();
    }, { icon: 'fa-forward', disabled: !b.pending.length || !!app.bs.busy, title: '不描写这些行动，只记入战斗记录；棋盘不变，可以撤销' });
}

/** 自动描写：按设置每回合发送，或只在关键时刻发送；平淡的回合继续累积 */
function autoNarrate(app, b) {
    const { send } = app.settings;
    if (!send.autoOnEndTurn || !b.pending.length) return;
    const asked = app.bs.note.trim() || (send.includeInput && ST.readMainInput().trim());
    if (send.skipMoves !== false && !asked && onlyMoves(b.pending)) {
        // 开战信息留到第一次真正的描写
        skipPending(b, b.pending.filter(e => e.type === 'mission'));
        app.render();
        return toast('info', '本回合只有走位，已跳过描写。');
    }
    if (send.timing === 'turn' || asked || isKeyMoment(b, b.pending, app.settings)) dispatch(app, b);
    else toast('info', '本回合没有关键变化，已并入下一次描写（可随时手动发送）。');
}

/** 我方看不到的敌方行动不进入待发送列表；只留一句「迷雾中有动静」 */
function hideFogEvents(b, events) {
    const out = [];
    let noted = false;
    for (const e of events) {
        if (!e.fog) { out.push(e); continue; }
        if (!noted && ['move', 'skill', 'wait'].includes(e.type)) {
            out.push({ type: 'fogActivity', turn: e.turn, actor: { side: e.actor?.side || 'enemy', name: '' } });
            noted = true;
        }
    }
    return out;
}

/** 剧情同步提出的战场变化，等待确认 */
function proposalPanel(app, b) {
    const p = b.llm?.proposals;
    if (!p) return null;
    const ui = app.bs;
    const rows = previewProposals(app, b);
    if (!ui.keep || ui.keep.length !== rows.length || ui.keepFor !== p) {
        ui.keep = rows.map(r => r.ok);
        ui.keepFor = p;
    }
    return h('div.tsrpg-proposals',
        h('div.tsrpg-section-title', h('i.fa-solid.fa-scroll'), ` 剧情同步提出的战场变化（读到第 ${p.mesId} 楼）`),
        rows.map((r, i) => h(`label.tsrpg-proposal${r.ok ? '' : '.bad'}`,
            h('input', { type: 'checkbox', checked: ui.keep[i], disabled: !r.ok, onchange: e => { ui.keep[i] = e.target.checked; } }),
            h('span',
                r.ok ? formatEvent(r.event) : `${r.c.raw}`,
                r.ok ? null : h('small.tsrpg-warn', ` ✖ ${r.error}`),
                r.c.cmd ? h('small.tsrpg-muted', ` 〔${COMMANDS[r.c.cmd].label}〕`) : null))),
        h('div.tsrpg-row',
            button('应用勾选的变化', () => acceptProposals(app, b, ui.keep), { icon: 'fa-check', cls: 'primary', disabled: !rows.some(r => r.ok) }),
            button('全部拒绝', () => rejectProposals(app, b), { icon: 'fa-xmark' })),
        h('small.tsrpg-muted', `预览按顺序推演；应用后可以用「撤销」撤回。重新生成或删除第 ${p.mesId} 楼时，已应用的变化会自动撤回。`),
    );
}

function endBattle(app) {
    const battle = ST.getBattle();
    if (!battle || battle.paused || app.bs.busy || app.endBattleDialog) return;
    const dismiss = () => {
        overlay.remove();
        app.endBattleDialog = null;
    };
    // 已分出胜负时默认保留成长，中途放弃时默认不保留
    const report = growthReport(battle, app.data.units);
    let keepGrowth = report.length > 0 && !!battle.result;
    const keepBox = report.length ? h('input', { type: 'checkbox', checked: keepGrowth, onchange: e => { keepGrowth = e.target.checked; } }) : null;
    const items = itemsOf(app, battle), settled = settleItems(items, battle);
    const itemLine = (label, key) => settled.some(r => r[key]) ? h('p.tsrpg-muted', `${label}：${settled.filter(r => r[key]).map(r => `${r.item.name}×${r[key]}`).join('、')}`) : null;
    const cancel = button('继续战斗', dismiss, { cls: 'primary' });
    const confirmEnd = button('确认结束战斗', () => {
        dismiss();
        // 聊天切换或异步结算后，旧确认框不能清除新战斗。
        if (ST.getBattle() !== battle || battle.paused || app.bs.busy) return;
        ST.setBattle(null);
        if (commitItems(items, battle)) app.save?.();
        if (keepGrowth && commitGrowth(app.data, battle)) {
            app.save?.();
            toast('success', `成长已写入资料卡：${report.map(reportLine).join('；')}`);
        }
        app.bs = newBattleUi();
        app.updateInjection();
        app.render();
    }, { icon: 'fa-flag-checkered', cls: 'danger' });
    const overlay = h('div.tsrpg-overlay', {
        onclick: e => { if (e.target === overlay) dismiss(); },
        onkeydown: e => {
            if (e.key === 'Escape') { e.preventDefault(); dismiss(); }
            if (e.key === 'Tab') {
                e.preventDefault();
                const stops = [cancel, confirmEnd, keepBox].filter(Boolean);
                stops[(stops.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
            }
        },
    }, h('div.tsrpg-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '确认结束战斗' },
        h('div.tsrpg-section-title', '结束当前战斗？'),
        h('p', `「${battle.mapName}」第 ${battle.turn} 回合的棋盘进度和未发送行动将被清除，聊天记录会保留。`),
        keepBox ? h('div.tsrpg-growth-settle',
            h('label.tsrpg-check', keepBox, h('span', '把本场获得的经验与升级写入资料卡')),
            h('ul.tsrpg-growth-lines', report.map(r => h('li', reportLine(r))))) : null,
        itemLine('扣除用掉的道具', 'used'), itemLine('带走敌人掉落的道具', 'kept'), itemLine('没有取得胜利，不会带走掉落的道具', 'lost'),
        h('div.tsrpg-row.tsrpg-end-battle-buttons', cancel, confirmEnd)));
    app.endBattleDialog = overlay;
    app.panel.append(overlay);
    cancel.focus();
}

// ---------------------------------------------------------------- 回溯

function rewindButton(app, b) {
    return button('回溯', () => rewindDialog(app, b), {
        icon: 'fa-clock-rotate-left', disabled: !!app.bs.busy,
        title: '回到之前某个回合开始时的战场，补录剧情后继续',
    });
}

const clock = at => {
    const d = new Date(at);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function rewindDialog(app, b) {
    if (app.bs.busy || b.paused || ST.getBattle() !== b || app.rewindDialog) return;
    const dismiss = () => {
        overlay.remove();
        app.rewindDialog = null;
    };
    const list = (b.history || []).slice().reverse();
    const row = cp => h('div.tsrpg-checkpoint',
        h('div',
            h('b', checkpointTitle(cp)),
            h('div.tsrpg-muted', `聊天第 ${cp.chat} 楼 · 我方 ${cp.player} 人 · 敌方 ${cp.enemy} 人 · ${clock(cp.at)}`)),
        button('回到这里', () => { dismiss(); rewindTo(app, b, cp.id); }, { icon: 'fa-clock-rotate-left' }));
    const rows = list.filter(cp => onLine(b, cp)).map(row), others = list.filter(cp => !onLine(b, cp)).map(row);
    const close = button('关闭', dismiss, { cls: 'primary' });
    const overlay = h('div.tsrpg-overlay', {
        onclick: e => { if (e.target === overlay) dismiss(); },
        onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); dismiss(); } },
    }, h('div.tsrpg-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '战斗回溯' },
        h('div.tsrpg-section-title', '战斗回溯'),
        h('p.tsrpg-muted', '回到某个回合开始时的战场：棋盘、HP、技能冷却、状态和增援进度都恢复到那时，聊天记录不会被删除，可以直接补录对话后继续战斗。当前进度会自动保存为「回溯前的进度」，也可以用「撤销」立即返回。'),
        rows.length ? h('div.tsrpg-checkpoints', rows) : h('div.tsrpg-muted', '还没有存档。每个我方阶段开始时会自动保存（更新前开始的战斗从下一回合开始记录）。'),
        others.length ? [h('div.tsrpg-label', '回溯前的旧进度'),
            h('small.tsrpg-muted', '回溯时放弃的那条进度留下的存档，HP、冷却等是当时那条进度的状态，和现在的进度无关。'),
            h('div.tsrpg-checkpoints', others)] : null,
        h('div.tsrpg-row', close)));
    app.rewindDialog = overlay;
    app.panel.append(overlay);
    close.focus();
}

export function rewindTo(app, b, id) {
    // 旧对话框不能改动切换聊天后的战斗
    if (app.bs.busy || b.paused || ST.getBattle() !== b) return false;
    const next = rewindBattle(b, id, { chat: ST.chatLength() });
    if (!next) return false;
    app.bs = newBattleUi();
    app.bs.undo = [structuredClone(b)];
    ST.setBattle(next);
    app.updateInjection();
    toast('success', `已回到第 ${next.turn} 回合，可以补录剧情后继续战斗。`);
    app.render();
    return true;
}

// ---------------------------------------------------------------- 发送

export function dispatch(app, b, forceMode) {
    if (ST.getBattle() !== b || b.paused) return;
    if (app.bs.busy) return toast('info', '请等行动过程结束，或点击「跳过过程」。');
    const s = app.settings;
    if (!b.pending.length && !app.bs.note.trim()) {
        toast('info', '没有需要发送的内容。');
        return;
    }
    let note = app.bs.note;
    if (s.send.includeInput) {
        const main = ST.readMainInput().trim();
        if (main) note = [note.trim(), main].filter(Boolean).join('\n');
    }
    const text = composeMessage(b, b.pending, s, note);
    const mode = forceMode || s.send.mode;
    if (mode === 'preview') return showPreview(app, b, text);
    deliver(app, b, text, mode);
}

function deliver(app, b, text, mode) {
    if (ST.getBattle() !== b || b.paused) return false;
    if (mode === 'send' && ST.isGenerating()) {
        toast('warning', 'LLM 正在生成中，请稍后再发送。');
        return false;
    }
    if (mode === 'send') ST.sendAsUser(text);
    else ST.writeMainInput(text);
    logEvents(b, b.pending);
    b.pending = [];
    app.bs.note = '';
    ST.saveBattle();
    app.render();
    return true;
}

function showPreview(app, b, text) {
    const ta = h('textarea.text_pole.tsrpg-preview-text', { rows: 14, value: text });
    const overlay = h('div.tsrpg-overlay',
        h('div.tsrpg-dialog',
            h('div.tsrpg-section-title', '发送预览（可编辑）'),
            ta,
            h('div.tsrpg-row',
                button('发送', () => { if (deliver(app, b, ta.value, 'send')) overlay.remove(); }, { icon: 'fa-paper-plane', cls: 'primary' }),
                button('填入输入框', () => { deliver(app, b, ta.value, 'fill'); overlay.remove(); }, { icon: 'fa-keyboard' }),
                b.pending.length ? button('跳过描写', () => {
                    if (ST.getBattle() === b && !b.paused) { pushUndo(app, b); skipPending(b); app.render(); }
                    overlay.remove();
                }, { icon: 'fa-forward', title: '不描写这些行动，只记入战斗记录' }) : null,
                button('取消', () => overlay.remove(), { icon: 'fa-xmark' }),
            ),
        ));
    app.panel.append(overlay);
    ta.focus();
}
