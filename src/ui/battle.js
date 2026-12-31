// 战场页：开始战斗、棋盘操作、整理并发送给 LLM
import { h, add, clear, toast, button, select, renderBoard, renderToken, setTokenPreview, tempSegments, textArea, textDialog, field, numInput, checkbox, portraitImg } from './dom.js';
import { boardZoom, zoomedCell } from './board-zoom.js';
import * as E from '../engine.js';
import { composeMessage, formatEvent, shouldNarrate, missionText, upcomingWaves, skillSummary } from '../narrator.js';
import { isKeyMoment, isPlayedTalk, onlyMoves, pickFocus } from '../scene.js';
import { AI_NAMES } from '../designer.js';
import * as ST from '../st.js';
import { runAiPhases, previewProposals, acceptProposals, rejectProposals } from './llm-flow.js';
import { COMMANDS } from '../commands.js';
import { applyManualChange } from '../manual.js';
import { playBattleEvents } from './action-process.js';
import { exchangePreview, koFate, rangeText, FATE_TEXT } from '../exchange.js';
import { standBox } from '../portraits.js';
import { inSquad, syncLearned, syncGrowth, awardGrowth, growthOf, growthReport, reportLine, commitGrowth, levelOf, mapLevel } from '../growth.js';
import { itemLeft, itemTiles, itemArea, itemAffected, itemDamage, itemSummary, itemIntoFog, useItem, battleItems, rollDrops, settleItems, commitItems } from '../items.js';
import { gaugeBuffText, buffSummary, syncGauges, applyGauges, gainSummary, gaugeWord, gaugeNotice, shownSkills, specialWhen, itemGaugeLabels, itemGaugeChanges } from '../gauges.js';
import { campPanel } from './camp.js';
import { stageLabel, lockedBy, nextMap, clearOf, clearedCount, isSkipped, skippedCount, skipTo, stageAfter, unskip, rewardFor, rewardLines, rewardNote, clearReport, commitClear } from '../campaign.js';
import { hasLessons, learnDialog } from './learn-dialog.js';
import { skinDialog } from './skin-dialog.js';
import { attackLocked, isLocked, kitText, lockText } from '../kit.js';
import { shownPlaces } from '../script.js';
import { DIFFICULTIES, battleDifficulty, difficultyId, difficultyName, difficultyText } from '../difficulty.js';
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
    return { sel: null, mode: 'idle', skillId: null, bag: false, itemId: null, hover: null, undo: [], note: '', setupMap: null, showLog: false, busy: null, keep: null, engagement: null, cancelReaction: null, drawer: null, status: null, cheatLeft: false, zoom: 1, scroll: null, focused: null, cheat: false, cheatTool: 'edit', cheatDef: null, cheatTerrain: null };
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
        h('div.tsrpg-board-wrap', renderBoard({ w: b.w, h: b.h, tiles: b.tiles, cell: app.cellFor(b.w, 0, b.h, 60), terrain: battleTerrain(app, b), units: E.alive(b).filter(u => E.visibleTo(b, 'P', u)), marks: fogMarks(b) })));
}

// ---------------------------------------------------------------- 开战准备

function renderSetup(app, root) {
    const s = app.settings;
    const ui = app.bs;
    if (!app.data.maps.length) {
        root.append(h('div.tsrpg-empty', `资料卡「${app.data.name}」还没有地图。请先在「地图」页创建地图并放置单位，或在「资料卡」页切换资料卡。`));
        return;
    }
    if (!app.data.maps.some(m => m.id === ui.setupMap)) ui.setupMap = nextMap(app.data).id;
    const map = app.data.maps.find(m => m.id === ui.setupMap);
    const terr = id => app.data.terrains.find(t => t.id === id) || { name: id, color: '#999' };
    const unitDefs = new Map(app.data.units.map(u => [u.id, u]));
    const placed = map.placements.filter(p => unitDefs.has(p.unitId));
    const all = placed.map(p => ({ ...unitDefs.get(p.unitId), defId: p.unitId, skin: map.roles?.[p.unitId]?.look, x: p.x, y: p.y, badge: mapLevel(map.levels, unitDefs.get(p.unitId), p.level) }));
    const counts = side => all.filter(u => u.side === side && u.kind !== 'object').length;
    const problems = E.validateMission(map, app.data.units, app.data.terrains);
    const lock = lockedBy(app.data, map), clear = clearOf(app.data, map), reward = rewardLines(app.data, rewardFor(app.data, map));
    if (lock) problems.unshift(`还没有解锁：需要先通过「${lock.name}」`);
    const progress = app.data.ordered || clearedCount(app.data) ? `已通过 ${clearedCount(app.data)}/${app.data.maps.length}${skippedCount(app.data) ? `，跳过 ${skippedCount(app.data)}` : ''}` : '';
    const skips = skipRow(app, map, lock);
    const clearText = clear ? `✓ 已通过${clear.minor ? '（次要目标）' : ''}${clear.times > 1 ? ` ${clear.times} 次` : ''}${clear.turn ? `，最快 ${clear.turn} 回合` : ''}` : '';
    const boosts = Object.entries(map.roles || {}).filter(([id, r]) => r.boost && placed.some(p => p.unitId === id) && !(map.fog?.enabled && unitDefs.get(id).side === 'enemy'));
    const boostText = boosts.map(([id, r]) => `${unitDefs.get(id).name}【${r.boost.name || '临时强化'}】${E.traitSummary(r.boost)}`).join('；');
    const kits = Object.entries(map.roles || {}).filter(([id, r]) => r.kit && placed.some(p => p.unitId === id) && !(map.fog?.enabled && unitDefs.get(id).side === 'enemy'))
        .map(([id, r]) => [unitDefs.get(id), kitText(r.kit, unitDefs.get(id))]).filter(([, t]) => t).map(([u, t]) => `${u.name}${t}`).join('；');
    const ours = [...new Set(placed.map(p => unitDefs.get(p.unitId)))].filter(u => u.side !== 'enemy' && u.kind !== 'object');
    const skinBtn = ours.length ? button('换立绘', () => skinDialog(app, ours), { icon: 'fa-shirt', title: '给角色换皮肤，或使用自己的图片' }) : null;
    const pupils = ours.filter(hasLessons), learnBtn = pupils.length ? button('学习技能', () => learnDialog(app, pupils), { icon: 'fa-graduation-cap', title: '几级学会哪些技能，也可以直接解锁' }) : null;
    const rewardText = reward.length ? `${clear ? '再次通过' : '通过'}奖励：${reward.join('、')}` : clear && map.reward ? '通过奖励已领取' : '';
    // 用一个临时战场生成任务说明与增援预告
    const preview = E.createBattle(map, app.data.units, app.data.terrains, app.data.unitTypes, battleDifficulty(s.difficulty));
    // 战争迷雾：开战前只显示我方视野内的敌人
    const units = preview.fog.enabled ? preview.units.filter(u => E.visibleTo(preview, 'P', u)).map(u => ({ ...u, badge: u.level })) : all.map((u, i) => ({ ...u, look: preview.units[i].look }));
    const marks = fogMarks(preview);
    for (const w of map.reinforcements || []) (marks.get(`${w.x},${w.y}`) || marks.set(`${w.x},${w.y}`, []).get(`${w.x},${w.y}`)).push('m-spawn');
    zoneMarks(preview, (x, y, cls) => { const k = `${x},${y}`; marks.set(k, [...(marks.get(k) || []), cls]); });

    if (s.ui.layout === 'compact') {
        add(root,
            h('div.tsrpg-row',
                select(app.data.maps.map(m => [m.id, stageLabel(app.data, m)]), map.id, v => { ui.setupMap = v; app.render(); }),
                button('开始战斗', () => startBattle(app, map), { icon: 'fa-flag', cls: 'primary', disabled: problems.length > 0 }), skinBtn, learnBtn),
            problems.map(p => h('div.tsrpg-warn', p)),
            difficultyRow(app),
            skips,
            kits ? h('div', h('i.fa-solid.fa-ban'), ` 本关技能：${kits}`) : null,
            clearText || rewardText ? h('div.tsrpg-muted', [clearText, rewardText].filter(Boolean).join('　')) : null,
            h('div.tsrpg-board-wrap', renderBoard({ w: map.w, h: map.h, tiles: map.tiles, terrain: terr, units, marks, cell: Math.min(48, app.cellFor(map.w)) })),
            campPanel(app),
        );
        return;
    }

    add(root,
        h('div.tsrpg-row.tsrpg-muted', h('i.fa-solid.fa-address-card'), ` 资料卡：${app.data.name}`,
            h('a.tsrpg-link', { onclick: () => app.setTab('profiles') }, '切换 / 绑定')),
        h('div.tsrpg-row.tsrpg-map-pick',
            h('b', '选择地图：'),
            select(app.data.maps.map(m => [m.id, `${stageLabel(app.data, m)}（${m.w}×${m.h}）· ${E.MISSION_NAMES[m.mission?.type || 'annihilate']}`]), map.id, v => { ui.setupMap = v; app.render(); }),
            button('开始战斗', () => startBattle(app, map), { icon: 'fa-flag', cls: 'primary', disabled: problems.length > 0 }),
            skinBtn, learnBtn,
            progress ? h('span.tsrpg-muted', progress) : null,
        ),
        difficultyRow(app),
        clearText ? h('div.tsrpg-cleared', clearText) : null,
        skips,
        rewardText ? h('div', h('i.fa-solid.fa-gift'), ` ${rewardText}`) : null,
        boostText ? h('div', h('i.fa-solid.fa-bolt'), ` 本关强化：${boostText}`) : null,
        kits ? h('div', h('i.fa-solid.fa-ban'), ` 本关技能：${kits}`) : null,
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

/** 选择难度；自定义的百分比在「设置」页调整 */
function difficultyRow(app) {
    const cfg = app.settings.difficulty;
    return h('div.tsrpg-row.tsrpg-difficulty',
        h('b', '难度：'),
        select(Object.entries(DIFFICULTIES).map(([id, d]) => [id, d.name]), difficultyId(cfg), v => { cfg.level = v; app.save(); app.render(); }),
        h('small.tsrpg-muted', difficultyText(battleDifficulty(cfg))),
        difficultyId(cfg) === 'custom' ? button('调整', () => app.setTab('settings'), { icon: 'fa-sliders', title: '在「设置 → 难度」里填写百分比' }) : null);
}

/** 按顺序挑战时的跳关：跳到还没解锁的关、跳过当前这关，或取消跳过 */
function skipRow(app, map, lock) {
    const p = app.data, go = m => { app.bs.setupMap = m.id; app.save(); app.render(); };
    if (lock) return h('div.tsrpg-row', button('跳到这一关', () => { skipTo(p, map); go(map); }, { icon: 'fa-forward', title: '前面没通过的关标记为跳过' }),
        h('small.tsrpg-muted', '前面没打的关算作跳过：不发奖励，之后还可以回来打。'));
    if (isSkipped(p, map)) return h('div.tsrpg-row', button('取消跳过', () => { unskip(p, map); go(map); }, { icon: 'fa-rotate-left', title: '后面没通过的关会重新锁上' }),
        h('small.tsrpg-muted', '这一关被跳过了，现在打通仍算首次通过，奖励照发。'));
    const next = !clearOf(p, map) && stageAfter(p, map);
    return next ? h('div.tsrpg-row', button('跳过这一关', () => { skipTo(p, next); go(next); }, { icon: 'fa-forward', title: `不打这一关，直接解锁「${next.name}」` })) : null;
}

export function startBattle(app, map) {
    if (ST.boundProfile()?.id !== app.data.id) return toast('warning', '请先使用当前聊天绑定的资料卡。');
    const s = app.settings;
    const problems = E.validateMission(map, app.data.units, app.data.terrains);
    if (problems.length) return toast('warning', problems.join('；'));
    const b = E.createBattle(map, app.data.units, app.data.terrains, app.data.unitTypes, battleDifficulty(s.difficulty));
    b.airRule = app.data.rules.airTarget === 'antiAir';
    b.profileId = app.data.id;
    b.profileName = app.data.name;
    b.dropSeed = Math.random().toString(36).slice(2);
    syncGrowth(b, app.data.units);
    syncGauges(b, app.data);
    if (rewardNote(app.data, map)) b.rewardNote = rewardNote(app.data, map);
    b.pending.push({ type: 'mission', turn: 1, text: missionText(b) });
    b.pending.push({ type: 'phase', turn: 1, phase: 'player' });
    const before = structuredClone(b), opening = E.openBattle(b);
    b.pending.push(...opening);
    recordCheckpoint(b, { chat: ST.chatLength(), kind: 'start' });
    app.bs = newBattleUi();
    ST.setBattle(b);
    app.updateInjection();
    toast('success', `战斗开始：${map.name}`);
    app.render();
    if (opening.length) return playBattleEvents(app, b, before, opening);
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

/** 目标区域与潜入战的警戒范围；占领战用颜色区分据点现在由谁控制（迷雾中的敌人不透露） */
function zoneMarks(b, add) {
    for (const p of shownPlaces(b)) add(p.x, p.y, 'm-story');
    for (const [x, y, cls] of E.watchMarks(b, u => E.visibleTo(b, 'P', u))) add(x, y, cls);
    if (!b.zone || !E.ZONE_MISSIONS.has(E.missionOf(b).type)) return;
    if (E.missionOf(b).type !== 'capture') { for (const p of b.zone) add(p.x, p.y, 'm-zone'); return; }
    for (const { tiles, units } of E.pointStates(b)) {
        const seen = units.filter(u => E.visibleTo(b, 'P', u)), ours = seen.some(u => u.side !== 'enemy'), foes = seen.some(u => u.side === 'enemy');
        for (const p of tiles) { add(p.x, p.y, 'm-zone'); if (ours !== foes) add(p.x, p.y, ours ? 'm-zone-ours' : 'm-zone-foe'); }
    }
}

function computeMarks(b, ui, item = null) {
    const marks = fogMarks(b, ui);
    const add = (x, y, cls) => {
        const k = `${x},${y}`;
        if (!marks.has(k)) marks.set(k, []);
        marks.get(k).push(cls);
    };
    zoneMarks(b, add);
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
        const threat = new Set(), spent = E.isSpent(b, u);
        for (const n of reach.values()) {
            add(n.x, n.y, reachCls);
            if (!spent) for (const [tx, ty] of E.tilesInRange(b, n.x, n.y, u.rangeMin, u.rangeMax)) threat.add(`${tx},${ty}`);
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

/** 上一步操作是否就是这个单位的移动（或原地行动）；移动后又用过速攻、道具，或发现了迷雾中的敌人时不能单独撤销移动 */
function canUndoMove(ui, u) {
    const was = u?.moved && !u.acted && ui.undo.at(-1)?.units.find(x => x.uid === u.uid);
    return !!was && !was.moved;
}

/** 撤销移动，并保持选中，可以马上重新选择位置 */
function undoMove(app, uid) {
    undo(app);
    const b = ST.getBattle();
    if (!canControl(b, E.getUnit(b, uid))) return;
    app.bs.sel = uid; app.bs.mode = 'move';
    app.render();
}

/** 右键：每次退回一步。交战确认 → 选目标 → 行动菜单 → 撤销移动 → 取消选择 */
function stepBack(app, b) {
    const ui = app.bs;
    if (ui.busy || b.paused || ST.getBattle() !== b) return;
    const u = selUnit(b, ui);
    if (ui.itemId) ui.itemId = null;
    else if (ui.engagement) ui.engagement = null;
    else if (ui.mode === 'attack' || ui.mode === 'skill') { ui.mode = ui.mode === 'skill' && ui.skillBack || 'action'; ui.skillId = null; ui.skillBack = null; }
    else if (ui.mode === 'action' && !ui.cheat && canUndoMove(ui, u)) return undoMove(app, u.uid);
    else { ui.sel = null; ui.mode = 'idle'; }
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

/** 提示任务已经转入次要目标 */
function notifyShift(events) {
    for (const e of events) if (e?.type === 'shift') toast('warning', formatEvent(e));
}

function afterAction(app, b, events, before) {
    for (const ev of events) if (ev) b.pending.push(ev);
    const results = E.commit(b, null);
    b.pending.push(...results);
    const growth = settleGrowth(app, b, [...events, ...results].filter(Boolean));
    // 还有行动次数的角色保持选中，可以直接接着移动
    const again = !b.result && events.some(e => e?.again && e.actor?.uid === app.bs.sel) && canControl(b, E.getUnit(b, app.bs.sel));
    if (!again) app.bs.sel = null;
    app.bs.mode = again ? 'move' : 'idle'; app.bs.skillId = null;
    app.bs.engagement = null;
    ST.saveBattle();
    app.updateInjection();
    const notify = () => {
        if (ST.getBattle() !== b || b.paused) return;
        growth.notify();
        notifyShift(completed);
        if (b.result) toast(b.result === 'victory' ? 'success' : 'error', b.result === 'victory' ? '战斗胜利！' : '战斗失败……');
        else if (!E.alive(b).some(u => u.side === 'player' && !u.acted)) toast('info', '我方单位均已行动，可以结束回合。');
        // 在我方回合分出胜负后不会再有「结束回合」，这里直接描写；选了「生成描写」时由调用方发送
        if (b.result && !app.bs.narrating) autoNarrate(app, b);
    };
    app.render();
    const completed = [...events, ...results, ...growth.ups].filter(Boolean);
    if (app.settings.ui.animate !== false || completed.some(e => e.type === 'story')) return playBattleEvents(app, b, before, completed).then(() => { notify(); return completed; });
    notify();
    return completed;
}

/** 释放辅助技能；速攻技能不消耗行动，移动前可用的技能放完还能移动：结算后保持选中并回到原来的步骤（移动前 / 移动后） */
function castSkill(app, b, u, sk, x, y) {
    const back = u.moved ? 'action' : 'move';
    const done = act(app, b, () => E.doSkill(b, u, sk, x, y, app.data.rules));
    if (!done || (!E.isQuick(sk) && !E.isSpent(b, u))) return done;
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
            notifyShift(results);
            return playBattleEvents(app, b, snapshot, [ev, ...results, ...growth.ups].filter(Boolean));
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
    ui.showUnit?.(at, [x, y]);
    const t = E.terrainAt(b, x, y);
    const fog = fogView(b, ui);
    const sight = b.fog?.enabled ? `${Number(t.visionBonus) ? ` 视野${t.visionBonus > 0 ? '+' : ''}${t.visionBonus}` : ''}${Number(t.conceal) > 0 ? ` 隐蔽(${t.conceal}格内才能发现)` : ''}${E.blocksSight(t) ? ' 遮挡视线' : ''}` : '';
    const landFx = E.terrainEffectSummary(t);
    const gains = `${t.defBonus ? ` 减伤${t.defBonus}%` : ''}${Number(t.avoid) ? ` 闪避${t.avoid > 0 ? '+' : ''}${t.avoid}%` : ''}${t.healPct ? ` 回复${t.healPct}%` : ''}${t.passable === false ? ' 不可步行' : ''}${landFx ? ` 落脚获得：${landFx}` : ''}${sight}`.trim();
    refs.hoverInfo.append(h('div.tsrpg-terrain-name', h('b', t.name), h('small', ` (${x + 1},${y + 1})`)), ...[gains ? h('div', ` ${gains}`) : null, t.desc ? h('div.tsrpg-muted', ` ${t.desc}`) : null].filter(Boolean));
    if (fog && !E.visibleTiles(b, 'P').has(`${x},${y}`)) refs.hoverInfo.append(h('div.tsrpg-muted', h('i.fa-solid.fa-smog'), ' 迷雾中：看不到这里有没有敌人'));
    const ghost = fog && E.lastSeen(b, 'P').find(g => g.x === x && g.y === y);
    if (ghost) refs.hoverInfo.append(h('div.tsrpg-warn', `最后发现：${ghost.unit.name}（第 ${ghost.turn} 回合），现在可能已经离开`));
    for (const w of b.reinforcements || []) {
        const turn = E.nextWaveTurn(b, w);
        if (w.x !== x || w.y !== y || turn == null) continue;
        refs.hoverInfo.append(h('div.tsrpg-warn', `增援出现点：第 ${turn} 回合结束时 ${b.unitDefs?.[w.unitId]?.name || '?'}×${w.count || 1}${Number(w.every) ? `，之后每 ${w.every} 回合一次` : ''}`));
    }
}

/** 一回合能行动多次时：自己的阶段写还剩几次，其他时候写每回合几次；只有一次时为空 */
function actionsText(b, u) {
    if (b.phase !== u.side) return E.actionsOf(u) > 1 ? `每回合行动 ${E.actionsOf(u)} 次` : '';
    const more = E.extraActions(b, u);
    return more || (E.actionsOf(u) > 1 && !u.acted) ? `还可行动 ${more + 1} 次` : '';
}

/** 临时强化后面标出剩余回合 */
const boostName = t => t.temp ? `⚡${t.name}${t.turns ? ` · ${t.turns}回合` : ''}` : t.name;

/** 棋盘右下角的角色面板：横向的一块，立绘站在上沿；左边 HP 和变量，右边属性，下面是状态、特质和技能；技能说明在「状态」里 */
function infoCard(b, u, rules) {
    const portrait = portraitImg(u, 'stand'), pct = Math.round((u.hp / u.maxHp) * 100), taunt = E.taunters(b, u), skills = shownSkills(b, u);
    const level = levelOf(b, u), type = E.unitTypeName(b, u), acts = u.object ? '' : u.acted ? '已行动' : actionsText(b, u);
    const role = u.object ? '建筑' : [attackBrief(u), u.attackOrder === 'last' ? '后手' : '', u.flying ? '飞行' : '', u.side !== 'player' ? AI_NAMES[u.ai] || '' : ''].filter(Boolean).join(' · ');
    const chips = (cls, ...list) => list.flat().length ? h(`div.tsrpg-statuses${cls}`, list) : null;
    return [portrait ? h('div.tsrpg-stand', portrait) : null, h(`div.tsrpg-card.glance.info.side-${u.side}`, h('div.tsrpg-card-body',
        h('div.tsrpg-info-head', portrait ? null : renderToken(u),
            h('b.tsrpg-info-name', { title: u.name }, u.name),
            h('div.tsrpg-info-tags', h(`span.tsrpg-info-side.side-${u.side}`, E.SIDE_NAMES[u.side]), type ? h('span', type) : null,
                u.keyTarget ? h('span.key', '★ 关键目标') : null, acts ? h('span', acts) : null, h('small.tsrpg-info-role', role)),
            level ? h('span.tsrpg-info-lv', h('small', 'Lv.'), String(level)) : null),
        h('div.tsrpg-info-cols',
            h('div.tsrpg-info-bars',
                h('div.tsrpg-hp', h('div', { style: { width: `${pct}%` } }), ...tempSegments(u),
                    h('span', h('small', 'HP'), ` ${u.hp} / ${u.maxHp}${E.tempHp(u) && u.hp > 0 ? ` + 临时 ${E.tempHp(u)}` : ''}`)),
                (u.gauges || []).map(gaugeBar),
                xpBar(growthOf(b, u))),
            statGrid(u, rules, b)),
        taunt.length ? h('small.tsrpg-warn', `被嘲讽：只能攻击${taunt.map(t => t.name).join('、')}`) : null,
        lockText(u) ? h('small.tsrpg-warn', lockText(u)) : null,
        gaugeChips(u),
        chips('', (u.statuses || []).map(st => h(`span.tsrpg-chip${E.EFFECTS[st.type]?.debuff ? '.debuff' : ''}`, `${E.effectLabel(st)} · ${st.turns}回合`))),
        chips('.tsrpg-info-extra', (u.traits || []).map(t => h(`span.tsrpg-chip.trait${t.temp ? '.temp' : ''}`, boostName(t))),
            skills.map(sk => h(`span.tsrpg-chip.skill${sk.special ? '.special' : ''}${E.skillUsable(sk, u) && E.specialReady(b, u, sk) ? '' : '.off'}`, `${sk.name}${sk.cdLeft > 0 ? ` ⏳${E.readyTurn(b, u, sk)}回合` : ''}`)))))];
}

/** 小窗和手机上的角色小卡：只放一眼要看的东西，其余在「状态」里 */
function glanceCard(b, u) {
    const portrait = portraitImg(u), pct = Math.round((u.hp / u.maxHp) * 100), magic = u.atkType === 'magical';
    const sub = [levelOf(b, u) ? `Lv.${levelOf(b, u)}` : '', E.unitTypeName(b, u) || E.SIDE_NAMES[u.side], u.keyTarget ? '★ 关键目标' : '', u.acted && !u.object ? '已行动' : actionsText(b, u)].filter(Boolean).join(' · ');
    const taunt = E.taunters(b, u);
    const nums = u.object ? [['DEF', 'def'], ['MDEF', 'mdef']] : [magic ? ['MATK', 'matk'] : ['ATK', 'atk'], ['DEF', 'def'], ['MDEF', 'mdef']];
    return [h(`div.tsrpg-card.glance.side-${u.side}`, portrait ? null : renderToken(u), h('div.tsrpg-card-body',
        h('div.tsrpg-card-title', h('b', { title: u.name }, u.name)),
        h('small.tsrpg-muted', sub),
        h('div.tsrpg-hp', h('div', { style: { width: `${pct}%` } }), ...tempSegments(u),
            h('span', `HP ${u.hp}/${u.maxHp}${E.tempHp(u) && u.hp > 0 ? ` + 临时 ${E.tempHp(u)}` : ''}`)),
        h('div.tsrpg-glance-stats', nums.map(([label, key]) => h('span', h('small', label), ` ${E.stat(u, key)}`))),
        taunt.length ? h('small.tsrpg-warn', `被嘲讽：只能攻击${taunt.map(t => t.name).join('、')}`) : null,
        gaugeChips(u),
        (u.statuses || []).length ? h('div.tsrpg-statuses', u.statuses.map(st =>
            h(`span.tsrpg-chip${E.EFFECTS[st.type]?.debuff ? '.debuff' : ''}`, `${E.effectLabel(st)} · ${st.turns}回合`))) : null))];
}

/** mini：战斗小窗里的固定高度状态卡，立绘在左，其余信息紧凑排列 */
function unitCard(b, u, compact = false, rules = null, mini = false, art = true) {
    const t = E.terrainAt(b, u.x, u.y);
    const pct = Math.round((u.hp / u.maxHp) * 100);
    const portrait = art ? portraitImg(u) : null;
    return h(`div.tsrpg-card.side-${u.side}${mini ? '.mini' : ''}${portrait ? '.has-portrait' : ''}`, portrait, h('div.tsrpg-card-body',
        h('div.tsrpg-card-title', renderToken(u), h('b', u.name), h('span.tsrpg-tag', E.SIDE_NAMES[u.side]),
            u.squad ? h('span.tsrpg-tag', { title: '小队成员：属于玩家的角色，可以成长' }, '小队') : null,
            levelOf(b, u) ? h('span.tsrpg-tag', `Lv.${levelOf(b, u)}`) : null,
            E.unitTypeName(b, u) ? h('span.tsrpg-tag', { title: b.unitTypes[u.typeId].desc || '' }, E.unitTypeName(b, u)) : null,
            u.object ? h('span.tsrpg-tag', '建筑') : null,
            u.keyTarget ? h('span.tsrpg-tag.key', '★ 关键目标') : null,
            u.acted && !u.object ? h('span.tsrpg-tag', '已行动') : null,
            actionsText(b, u) ? h('span.tsrpg-tag', actionsText(b, u)) : null,
            u.attackOrder === 'last' ? h('span.tsrpg-tag', `${u.weaponName || '重武器'} · 后手`) : null,
            b.airRule && u.flying ? h('span.tsrpg-tag', { title: '只能被对空攻击或其他飞行单位打到' }, '飞行 · 需对空') : null,
            b.airRule && u.antiAir && !u.flying ? h('span.tsrpg-tag', { title: '普通攻击可以打到飞行单位' }, '对空') : null,
            E.taunters(b, u).length ? h('span.tsrpg-tag.dead', `被嘲讽：只能攻击${E.taunters(b, u).map(t => t.name).join('、')}`) : null,
            u.hp <= 0 ? h('span.tsrpg-tag.dead', u.object ? '已摧毁' : '已击败') : null),
        h('div.tsrpg-hp', h('div', { style: { width: `${pct}%` } }), ...tempSegments(u),
            h('span', `HP ${u.hp}/${u.maxHp}${E.tempHp(u) && u.hp > 0 ? ` + 临时 ${E.tempHp(u)}` : ''}`)),
        (u.gauges || []).map(gaugeBar),
        lockText(u) ? h('small.tsrpg-warn', lockText(u)) : null,
        gaugeChips(u),
        xpBar(growthOf(b, u)),
        statGrid(u, rules, b),
        (u.traits || []).length ? h('div.tsrpg-statuses', u.traits.map(t =>
            h(`span.tsrpg-chip${t.temp ? '.temp' : ''}`, { title: `${t.desc || ''}\n${E.traitSummary(t)}` }, t.temp ? boostName(t) : `特质：${t.name}`))) : null,
        (u.statuses || []).length ? h('div.tsrpg-statuses', u.statuses.map(st => {
            const def = E.EFFECTS[st.type] || {};
            return h(`span.tsrpg-chip${def.debuff ? '.debuff' : ''}`, { title: def.help || '' }, `${E.effectLabel(st)} · ${st.turns}回合`);
        })) : null,
        // 技能只列名字：完整说明在悬停提示和行动菜单里
        shownSkills(b, u).length ? h('div.tsrpg-statuses', shownSkills(b, u).map(sk =>
            h(`span.tsrpg-chip.skill${sk.special ? '.special' : ''}${E.skillUsable(sk, u) && E.specialReady(b, u, sk) ? '' : '.off'}`, { title: `${skillInfo(b, u, sk)}${sk.desc ? `\n${sk.desc}` : ''}` }, `${sk.name}${sk.cdLeft > 0 ? ` ⏳${E.readyTurn(b, u, sk)}回合` : ''}`))) : null,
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

// ---------------------------------------------------------------- 立绘演出

/** 技能特写：回放到施放技能那一帧时，横幅叠在棋盘上 */
function cutIn(b, ui) {
    const cut = ui.playback?.cutin;
    const u = cut && E.getUnit(b, cut.uid);
    return u ? h(`div.tsrpg-cutin.side-${u.side}`, { 'aria-hidden': 'true' }, portraitImg(u, 'wide'), h('div.tsrpg-cutin-text', h('small', u.name), h('b', cut.text))) : null;
}

/** 自定义变量条 */
function gaugeBar(g) {
    return h('div.tsrpg-xp.tsrpg-gauge', { title: `${gaugeWord(g)}\n${g.desc ? `${g.desc}\n` : ''}${gainSummary(g)}${g.buffs ? `\n增益：${buffSummary(g)}` : ''}` },
        h('div', { style: { width: `${Math.round(g.value / g.max * 100)}%`, background: g.color } }),
        h('span', `${g.icon ? `${g.icon} ` : ''}${g.name} ${g.value}/${g.max}`));
}

/** 变量此刻提供的增益 */
function gaugeChips(u) {
    const chips = (u.gauges || []).map(g => [g, gaugeBuffText(g)]).filter(([, text]) => text);
    return chips.length ? h('div.tsrpg-statuses', chips.map(([g, text]) => h('span.tsrpg-chip', { title: `增益：${buffSummary(g)}` }, `${g.name}：${text}`))) : null;
}

/** 使用后变量增益的变化：「使用后增益 ATK+30% → 无」 */
function buffShiftText(u, sk) {
    const s = sk && E.gaugeBuffShift(u, sk);
    return s ? `使用后变量增益 ${s.before || '无'} → ${s.after || '无'}` : '';
}

/** 技能说明，附上变量消耗 */
function skillInfo(b, u, sk) {
    const cost = E.gaugeCost(u, sk);
    const sp = sk.special;
    return `${sp ? `特殊行动（${sp.who === 'enemy' ? '敌对角色的' : sp.who === 'ally' ? '同伴的' : ''}${specialWhen(sp.name, sp)}时可用${sp.after ? `，使用后${sp.name} ${sp.after > 0 ? '+' : ''}${sp.after}` : ''}）` : ''}${skillSummary(sk, b.unitTypes)}${cost ? ` 消耗${cost.gauge.name} ${cost.amount}` : ''}${buffShiftText(u, sk) ? `（${buffShiftText(u, sk)}）` : ''}`;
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
    const clear = clearReport(app.data, b);
    if (!report.length && !clear) return null;
    return h('div.tsrpg-side-card',
        clear ? [h('div.tsrpg-section-title', h('i.fa-solid.fa-flag-checkered'), ` 通过「${clear.map.name}」`),
            clear.lines.length ? h('ul.tsrpg-growth-lines', clear.lines.map(l => h('li', l))) : null] : null,
        report.length ? [h('div.tsrpg-section-title', h('i.fa-solid.fa-arrow-trend-up'), ' 本场成长'),
            h('ul.tsrpg-growth-lines', report.map(r => h('li', reportLine(r))))] : null,
        h('div.tsrpg-row', button(report.length ? '结算成长并结束战斗' : '结算并结束战斗', () => endBattle(app), { icon: 'fa-flag-checkered', cls: 'primary', disabled: !!app.bs.busy })),
        h('small.tsrpg-muted', '结束战斗时才写入资料卡；在那之前撤销或回溯，经验、奖励和通过记录也会一并恢复。'));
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
            icon: skillIcon(sk), title: sk.name, note: [skillType(b, sk), skillBrief(sk)].filter(Boolean).join(' · '), tags: block ? [] : [
                cost ? `${cost.gauge.icon || `${cost.gauge.name} `}${cost.amount}` : null, sk.uses ? `剩 ${sk.usesLeft}/${sk.uses}` : null],
            block, special: !!sk.special && !block, active: ui.mode === 'skill' && ui.skillId === sk.id, onClick: () => pick(sk),
            hint: `${skillInfo(b, u, sk)}${sk.desc ? `\n${sk.desc}` : ''}`,
        });
    };
    const listed = shownSkills(b, u), special = listed.filter(sk => sk.special && !E.isQuick(sk));
    const quick = listed.filter(E.isQuick), slow = listed.filter(sk => !E.isQuick(sk) && !sk.special);
    const groups = [
        ['伤害技能', slow.filter(sk => sk.kind !== 'support')],
        ['辅助技能', slow.filter(sk => sk.kind === 'support')],
        ['速攻', quick, '不消耗行动，每回合一次'],
    ];
    const spent = E.isSpent(b, u);
    const before = [['移动前可用', spent ? [] : listed.filter(E.isPreMove), '用掉本次行动，但之后还能移动'], groups[2]];
    const chosen = ui.mode === 'skill' && u.skills.find(sk => sk.id === ui.skillId);
    const detail = chosen ? actionDetail(`【${chosen.name}】点击高亮的格子使用`, `${skillInfo(b, u, chosen)}${chosen.desc ? `。${chosen.desc}` : ''}`,
        () => { ui.mode = ui.skillBack || 'action'; ui.skillId = null; ui.skillBack = null; app.render(); }) : null;
    if (ui.mode === 'move' || (ui.mode === 'skill' && ui.skillBack === 'move')) {
        return h('div.tsrpg-actions.tsrpg-command',
            detail || h('div.tsrpg-command-main',
                spent ? button('不移动，结束行动', () => act(app, b, () => E.doWait(b, u)), { icon: 'fa-hourglass' }) : button('原地行动', () => { pushUndo(app, b); ui.mode = 'action'; ui.skillBack = null; u.moved = true; app.render(); }, { icon: 'fa-hand' }),
                statusButton(app, b, u),
                h('span.tsrpg-muted', spent ? '技能已释放，还可以移动：点击蓝色格子' : '点击蓝色格子移动；再点一次角色也是原地行动')),
            actionGroups(before, card));
    }
    if (detail) return h('div.tsrpg-actions.tsrpg-command', detail);
    if (ui.mode === 'attack') {
        return h('div.tsrpg-actions.tsrpg-command', actionDetail('【攻击】点击高亮的敌人', attackBrief(u), () => { ui.mode = 'action'; app.render(); }));
    }
    if (ui.mode !== 'action') return null;
    // 行动菜单显示在棋盘上、角色的旁边（见 boardMenu）
    const targets = E.attackTargets(b, u);
    const plainAct = (icon, title, onClick, hint = '') => h('button.menu_button.tsrpg-btn.tsrpg-menu-item', { type: 'button', onclick: onClick, title: hint }, h(`i.fa-solid.${icon}`), title);
    // 每个技能只占一行：名称、威力或主要效果；不能用时写原因。完整说明在悬停提示和选中后显示
    const row = sk => {
        const block = skillBlock(b, u, sk).replace(/^第 (\d+) 回合可用$/, '第$1回合'), cost = E.gaugeCost(u, sk);
        return actionCard({
            icon: E.isQuick(sk) ? 'fa-bolt' : skillIcon(sk), title: sk.name, note: block ? '' : skillShort(b, sk), block, special: !!sk.special && !block, onClick: () => pick(sk),
            tags: [cost ? `${cost.gauge.icon || `${cost.gauge.name} `}${cost.amount}` : null, sk.uses ? `×${sk.usesLeft}` : null],
            hint: isLocked(u, sk) ? lockText(u) : `${E.isQuick(sk) ? '速攻：不消耗行动，每回合一次\n' : ''}${skillInfo(b, u, sk)}${sk.desc ? `\n${sk.desc}` : ''}`,
        });
    };
    const rows = [...special, ...groups.flatMap(([, list]) => list)];
    return h('div.tsrpg-command.tsrpg-act-menu', { role: 'menu', 'aria-label': `${u.name}的行动`, 'data-scroll': 'actions', oncontextmenu: e => { e.preventDefault(); stepBack(app, b); } },
        actionCard({ icon: 'fa-khanda', title: '攻击', note: '', tags: [`${targets.length} 个目标`], block: attackLocked(u) ? '无法使用' : spent ? '行动已用' : targets.length ? '' : '没有目标',
            onClick: () => { ui.mode = 'attack'; ui.skillId = null; ui.skillBack = null; app.render(); }, hint: attackLocked(u) ? lockText(u) : `${attackBrief(u)}\n${targets.length ? '也可以直接点击敌人' : '射程内没有敌人'}` }),
        rows.length ? h('div.tsrpg-act-grid', rows.map(row)) : null,
        h('div.tsrpg-menu-foot',
            plainAct('fa-hourglass', '待机', () => act(app, b, () => E.doWait(b, u))),
            plainAct('fa-address-card', '状态', () => showStatus(app, b, u), '属性、技能、特质和状态的说明'),
            canUndoMove(ui, u) ? plainAct('fa-rotate-left', '撤销移动', () => undoMove(app, u.uid), '也可以在棋盘上点右键') : null));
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

const ART_LEFT = 12;
const percent = v => Math.min(200, Math.max(50, Number(v) || 100)) / 100;

/** 角色面板的字号：随棋盘大小变化，再乘以设置里的「角色面板大小」；宽度和间距都跟着字号走 */
const panelFont = (app, view) => Math.min(17, Math.max(12, (view.r - view.l) / 64)) * percent(app.settings.ui.cardSize);

/**
 * 立绘的大小：露出的部分默认是面板高度的 2.8 倍，再乘以设置里的「立绘大小」；面板内容很少时按常见高度算，免得立绘忽大忽小。
 * 再乘以这套立绘的体型。返回露出的高度、总高度和宽度；露得太少时为 null
 */
function standSize(app, view, cardHeight, font, art, limit = Infinity) {
    const full = view.b - view.t - 8, room = full - cardHeight;
    const stand = art.firstElementChild?.stand || { ratio: 0.69, cut: true, size: 1 };
    const bust = Math.min(2.8 * Math.max(cardHeight, font * 13), full * 0.92) * percent(app.settings.ui.standSize) * stand.size;
    const size = standBox(stand, { bust, room, full, wide: Math.min(limit, (view.r - view.l - 8) * Math.min(1, 0.6 * percent(app.settings.ui.standSize) * stand.size)) });
    return size.above < 60 ? null : size;
}

/** 立绘的样式：藏在面板后面的下半身裁掉，免得从面板下沿露出来 */
const standStyle = ({ width, height, above }, cardHeight) => ({ width: `${width}px`, height: `${height}px`, bottom: `${cardHeight - (height - above)}px`,
    clipPath: height - above > 8 ? `inset(-40px -40px ${height - above - 8}px)` : '' });

/** 固定面板：同样按角色的位置选左右；立绘用同样的大小规则，站在面板上沿，不超出棋盘外侧 */
function placePinned(app, map, cell) {
    const art = map.querySelector('.tsrpg-pinned-art'), box = map.querySelector('.tsrpg-pinned-box');
    if (!box?.isConnected) return;
    const r = map.getBoundingClientRect(), view = { l: r.left, r: r.right, t: r.top + 8, b: r.bottom - 8 };
    const font = panelFont(app, view);
    map.style.setProperty('--tsrpg-pin-font', `${font}px`);
    const left = onRight(cell?.getBoundingClientRect(), view);
    box.parentElement.classList.toggle('at-left', left);
    const card = box.getBoundingClientRect(), size = art && standSize(app, view, card.height, font, art);
    if (!art) return;
    art.firstElementChild.onart = () => placePinned(app, map, cell);
    art.hidden = !size;
    if (size) Object.assign(art.style, { ...standStyle(size, card.height), left: `${left ? 0 : size.width + ART_LEFT > card.width ? card.width - size.width : ART_LEFT}px` });
}

/** 棋盘现在看得见的范围 */
function boardView(app, stage) {
    const origin = stage.getBoundingClientRect(), wrap = stage.parentElement.getBoundingClientRect(), body = app.body?.getBoundingClientRect?.() || wrap;
    return { origin, l: Math.max(origin.left, wrap.left, body.left), t: Math.max(origin.top, wrap.top, body.top), r: Math.min(origin.right, wrap.right, body.right), b: Math.min(origin.bottom, wrap.bottom, body.bottom) };
}
const overlaps = (a, r) => a.left < r.right && a.right > r.left && a.top < r.bottom && a.bottom > r.top;

/** 角色站在看得见的范围的右半边时，面板和立绘放左侧；否则放右侧。只看角色的位置，与鼠标无关 */
const onRight = (cell, view) => !!cell && (cell.left + cell.right) / 2 > (view.l + view.r) / 2;

/**
 * 完整窗口的角色面板：平时在右下角，显示的角色站在右半边时整个换到左下角，不会变半透明。
 * 角色离中间很近时收窄面板和立绘，不盖住他；固定的状态面板或展开的栏目占着同一侧时排在它们旁边。
 */
function dockCard(app, b, stage, board, card, u) {
    if (!card.isConnected || card.hidden || !u) return;
    const view = boardView(app, stage), { origin } = view, map = stage.closest('.tsrpg-map'), g = 4;
    const font = panelFont(app, view), full = Math.min(font * 36, view.r - view.l - g * 2);
    const cell = board.children[u.y * b.w + u.x]?.getBoundingClientRect();
    Object.assign(card.style, { fontSize: `${font}px`, width: `${full}px`, maxHeight: `${view.b - view.t - g * 2}px`, right: 'auto', top: 'auto', bottom: `${origin.bottom - view.b + g}px` });
    // 棋盘很矮时先收起特质和技能
    const measure = () => {
        card.classList.remove('brief');
        if (card.getBoundingClientRect().height > (view.b - view.t) * 0.55) card.classList.add('brief');
        return view.b - g - card.getBoundingClientRect().height;
    };
    let top = measure();
    const taken = [...map?.querySelectorAll('.tsrpg-map-float, .tsrpg-pinned-box') || []].filter(el => el.children.length).map(el => el.getBoundingClientRect()).filter(r => r.bottom > top);
    const middle = (view.l + view.r) / 2, isLeft = r => (r.left + r.right) / 2 < middle;
    const from = Math.max(view.l, ...taken.filter(isLeft).map(r => r.right)) + g, to = Math.min(view.r, ...taken.filter(r => !isLeft(r)).map(r => r.left)) - g;
    // 这一侧到角色为止有多宽
    const room = left => left ? Math.min(to, cell ? cell.left - g : to) - from : to - Math.max(from, cell ? cell.right + g : from);
    let left = onRight(cell, view);
    if (room(left) < font * 20 && room(!left) > room(left)) left = !left; // 被其他面板占满时换到另一侧
    let width = full;
    if (cell && cell.bottom > top && room(left) < full && room(left) >= font * 20) {
        width = room(left);
        card.style.width = `${width}px`;
        top = measure();
    }
    const x = Math.max(view.l + g, left ? Math.min(from, view.r - g - width) : to - width);
    card.style.left = `${x - origin.left}px`;
    card.classList.toggle('at-left', left);
    const box = card.getBoundingClientRect(), art = card.querySelector('.tsrpg-stand');
    if (art) {
        const at = size => { const l = left ? x : Math.max(view.l + g, x + width - size.width); return { left: l, right: l + size.width, top: box.top - size.above, bottom: box.top }; };
        let size = standSize(app, view, box.height, font, art);
        if (size && cell && overlaps(at(size), cell)) size = standSize(app, view, box.height, font, art, left ? cell.left - g - x : x + width - cell.right - g);
        art.hidden = !size;
        art.firstElementChild.onart = () => dockCard(app, b, stage, board, card, u);
        if (size) Object.assign(art.style, { ...standStyle(size, box.height), left: `${at(size).left - x}px` });
    }
    // 底部的操作提示让到面板另一边
    const m = map?.getBoundingClientRect();
    map?.classList.toggle('dock-left', left);
    if (m) map.style.setProperty('--tsrpg-dock', `${Math.max(0, left ? x + width - m.left : m.right - x)}px`);
}

/** 小窗和手机上的小卡：放在棋盘边缘的空位，避开选中与查看的单位和可操作的格子，不跟着鼠标走；放不下时只留名字和 HP */
function placeCard(app, b, stage, board, card, keep) {
    if (!card.isConnected || card.hidden) return;
    const view = boardView(app, stage), { origin } = view;
    const index = v => v.y * b.w + v.x, weights = new Map();
    const weigh = (i, k) => weights.set(i, Math.max(k, weights.get(i) || 0));
    [...board.children].forEach((c, i) => {
        if (['m-target', 'm-skill', 'm-heal'].some(m => c.classList.contains(m))) weigh(i, 3);
        else if (c.classList.contains('m-reach')) weigh(i, 1);
        if (c.querySelector('.tsrpg-token')) weigh(i, 3);
    });
    keep.filter(Boolean).forEach(v => weigh(index(v), 40));
    const avoid = [...weights].map(([i, k]) => [board.children[i].getBoundingClientRect(), k]);
    const best = () => {
        const { width: w, height: hgt } = card.getBoundingClientRect(), g = 4;
        const xs = [view.r - w - g, view.l + g, (view.l + view.r - w) / 2], ys = [view.b - hgt - g, view.t + g, (view.t + g + view.b - hgt) / 2];
        return ys.flatMap(y => xs.map(x => ({ x, y }))).slice(0, 8)
            .map(p => ({ ...p, cost: avoid.reduce((n, [r, k]) => n + (overlaps({ left: p.x, right: p.x + w, top: p.y, bottom: p.y + hgt }, r) ? k : 0), 0) }))
            .reduce((m, p) => p.cost < m.cost ? p : m);
    };
    card.style.maxHeight = `${Math.max(60, view.b - view.t - 8)}px`;
    card.classList.remove('slim');
    let spot = best();
    if (spot.cost > 12) { card.classList.add('slim'); spot = best(); }
    Object.assign(card.style, { left: `${spot.x - origin.left}px`, top: `${spot.y - origin.top}px`, right: 'auto' });
}

/** 地形小框：放在详情卡对面的角落，鼠标所在格和行动菜单占着时换一个角 */
function placeTerrain(view, stage, card, box, cell) {
    const { width: w, height: hgt } = box.getBoundingClientRect(), g = 8;
    const avoid = [cell, card.hidden ? null : card, stage.querySelector('.tsrpg-act-menu'), ...stage.closest('.tsrpg-map').querySelectorAll('.tsrpg-map-float, .tsrpg-map-bar > *, .tsrpg-pinned > *')].filter(Boolean).map(el => el.getBoundingClientRect());
    const spots = [[view.l + g, view.t + g], [view.r - w - g, view.t + g], [view.l + g, view.b - hgt - g], [view.r - w - g, view.b - hgt - g]];
    const cost = ([x, y]) => avoid.filter(r => r.width && x < r.right && x + w > r.left && y < r.bottom && y + hgt > r.top).length;
    const [x, y] = spots.reduce((best, s) => cost(s) < cost(best) ? s : best);
    Object.assign(box.style, { left: `${x - view.origin.left}px`, top: `${y - view.origin.top}px` });
}

/** 「状态」：宽窗口里固定在棋盘下角，再点一次收起；小窗和手机上打开对话框 */
function showStatus(app, b, u) {
    if (app.settings.ui.layout === 'compact' || app.panel?.classList.contains('narrow')) return unitDialog(app, b, u);
    app.bs.status = app.bs.status === u.uid ? null : u.uid;
    app.render();
}

const statusButton = (app, b, u) => button('状态', () => showStatus(app, b, u), { icon: 'fa-address-card', cls: app.bs.status === u.uid ? 'active' : '', title: '属性、技能、特质和状态的说明' });

/** 固定在棋盘下角的角色详情（角色在右半边时放左侧）：立绘站在上沿，内容可以滚动，不会随鼠标移动 */
function statusPanel(app, b, u) {
    const art = portraitImg(u, 'stand'), notes = unitNotes(b, u);
    return h(`div.tsrpg-pinned${u.x >= b.w / 2 ? '.at-left' : ''}`, art ? h('div.tsrpg-pinned-art', art) : null,
        h('div.tsrpg-pinned-box', { 'data-scroll': `status-${u.uid}`, role: 'region', 'aria-label': `${u.name}的状态` },
            button('', () => { app.bs.status = null; app.render(); }, { icon: 'fa-xmark', cls: 'tsrpg-card-more', title: '收起' }),
            unitCard(b, u, false, app.data.rules, false, false), skinButton(app, u), notes));
}

/** 给场上的单位换立绘 */
function skinButton(app, u, before) {
    const def = app.data.units.find(x => x.id === u.defId);
    return def ? h('div.tsrpg-row.tsrpg-skin-row', button('换立绘', () => { before?.(); skinDialog(app, [def], def, u.skinName || ''); }, { icon: 'fa-shirt' }),
        u.side !== 'enemy' && hasLessons(def) ? button('学习技能', () => { before?.(); learnDialog(app, [def], def, true); }, { icon: 'fa-graduation-cap' }) : null) : null;
}

/** 技能、特质、状态的说明直接写出来，手机上也能看 */
function unitNotes(b, u) {
    const lines = [
        ...(u.traits || []).map(t => [t.temp ? `临时强化：${boostName(t)}` : `特质：${t.name}`, [t.desc, E.traitSummary(t)].filter(Boolean).join('　')]),
        ...(u.statuses || []).map(st => [`${E.effectLabel(st)} · ${st.turns}回合`, E.EFFECTS[st.type]?.help || '']),
        ...shownSkills(b, u).map(sk => [sk.name, [skillInfo(b, u, sk), sk.desc].filter(Boolean).join('　')]),
        ...(u.side === 'enemy' ? [] : u.unlearned || []).map(sk => [`${sk.name}（未学会）`, `Lv.${sk.learn} 学会　${skillSummary(sk, b.unitTypes)}`]),
    ];
    return lines.length ? h('dl.tsrpg-unit-notes', lines.map(([name, text]) => [h('dt', name), h('dd', text)])) : null;
}

function unitDialog(app, b, u) {
    const close = () => overlay.remove();
    const done = button('关闭', close, { cls: 'primary' });
    const overlay = h('div.tsrpg-overlay', {
        onmousedown: e => { if (e.target === overlay) close(); },
        onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } },
    }, h('div.tsrpg-dialog.tsrpg-unit-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': `${u.name}的资料` },
        h('div.tsrpg-unit-sheet', unitCard(b, u, false, app.data.rules), skinButton(app, u, close), unitNotes(b, u)),
        h('div.tsrpg-row', done)));
    app.panel.append(overlay);
    done.focus();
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
    if (isLocked(u, sk)) return '无法使用';
    if (E.isSpent(b, u) && !E.isQuick(sk)) return '行动已用';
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

/** 技能指定的兵种名；没有指定时为空 */
const skillType = (b, sk) => b.unitTypes?.[sk.typeId]?.name || '';

/** 行动菜单里的一行说明：伤害技能写威力，辅助技能写第一个效果 */
const skillShort = (b, sk) => sk.kind !== 'support' ? `${skillType(b, sk) ? `${skillType(b, sk)} ` : ''}${sk.power}%` : sk.effects.length ? effectBrief(sk.effects[0]) : E.skillTargetSide(sk) === 'tile' ? '传送' : '';

/** 效果的简短写法 */
const effectBrief = e => e.type === 'heal_pct' ? `恢复 ${e.value}%HP` : e.type === 'heal' ? `恢复 MATK×${e.value}%` : E.effectLabel(e);

/** 技能 / 道具卡片：名称＋简要，右侧是消耗与次数；不能用时改为写明原因 */
function actionCard({ icon, emoji, title, note, tags = [], block = '', active = false, special = false, onClick, hint }) {
    return h(`button.menu_button.tsrpg-btn.tsrpg-act${special ? '.special' : ''}${active ? '.active' : ''}`, { type: 'button', onclick: onClick, disabled: !!block, title: hint || '', 'aria-pressed': active ? 'true' : 'false' },
        h('span.tsrpg-act-icon', emoji || h(`i.fa-solid.${icon}`)),
        h('span.tsrpg-act-text',
            h('span.tsrpg-act-head', h('b', title), block ? h('small.tsrpg-act-tag.block', block) : tags.filter(Boolean).map(t => h('small.tsrpg-act-tag', t))),
            note ? h('small.tsrpg-act-note', note) : null));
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
        // 每回合行动次数随资料卡更新
        if (E.actionsOf(u) !== E.actionsOf(d)) { if (E.actionsOf(d) > 1) u.actions = E.actionsOf(d); else delete u.actions; changed = true; }
        // AI 倾向随资料卡更新，已在场的单位也立即生效
        const reckless = d.mapReckless !== false;
        if (!!u.hero !== !!d.hero) { if (d.hero) u.hero = true; else delete u.hero; changed = true; }
        if (!!u.squad !== inSquad(d)) { u.squad = inSquad(d); changed = true; }
        if (u.mapReckless !== reckless) { u.mapReckless = reckless; changed = true; }
    }
    // 成长开关与等级：本场还没有获得经验的单位随资料卡更新
    if (syncGrowth(b, app.data.units)) changed = true;
    if (syncLearned(b, app.data.units)) changed = true;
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
    const small = s.ui.layout === 'compact' || !!app.panel?.classList.contains('narrow');
    // 宽窗口：标题栏右侧就是操作按钮，下面只有地图
    if (!small) app.panel?.classList.add('in-battle');
    app.body?.style.removeProperty('--tsrpg-need');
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
    const cell = app.cellFor(b.w, 0, b.h, 44); // 刚好放进窗口的格子大小，再乘以缩放倍数
    refs.board = renderBoard({
        w: b.w, h: b.h, tiles: b.tiles, cell: zoomedCell(cell, ui.zoom),
        terrain: battleTerrain(app, b),
        units: [...shown, ...ghostTokens(b, ui, shown)],
        marks: computeMarks(b, ui, activeItem(app, b)),
        effects: ui.playback?.effects,
        area: ui.playback?.area,
        preview: refs.basePreview,
        selected: ui.sel,
        onCell: (x, y) => onCell(app, b, x, y),
        onHover: (x, y) => onHover(app, b, x, y, refs),
        onContext: () => stepBack(app, b),
        onLeave: () => { ui.hover = null; ui.showUnit?.(null); },
    });
    ui.showUnit = null;
    // 宽窗口里行动菜单浮在棋盘上；小窗和窄窗口棋盘太小，会被盖住，改为放在棋盘下方
    const own = ui.busy || ui.cheat || ui.engagement ? null : bagPanel(app, b) || actionPanel(app, b, u);
    // 敌人、友军和不能行动的角色没有行动菜单，仍可以查看状态
    const acts = u && !ui.busy && !ui.cheat && !ui.engagement && (!own || own.classList.contains('tsrpg-warn')) ? h('div.tsrpg-actions.tsrpg-command', own, statusButton(app, b, u)) : own;
    // 固定的状态面板跟着选中的单位走；取消选择后保留，直到收起或该单位离场
    if (ui.status && u) ui.status = u.uid;
    const watched = ui.status && shown.find(x => x.uid === ui.status);
    if (ui.status && !watched && !ui.playback) ui.status = null;
    const pinned = !small && watched && !ui.busy && !ui.engagement ? watched : null;
    const stage = boardStage(app, b, u, refs.board, small && acts?.classList.contains('tsrpg-act-menu') ? null : acts);
    const panel = !small && acts?.classList.contains('tsrpg-act-menu') ? null : acts;

    // 角色详情浮在棋盘空位上：平时是选中的单位，悬停时临时换成看的那个；棋盘太小放不下时退回棋盘外
    const roomy = b.w * cell >= 260 && b.h * cell >= 180;
    refs.slot = h(`div.${roomy ? 'tsrpg-float-card' : 'tsrpg-unit-slot'}${small ? '.small' : ''}`);
    if (roomy) stage.append(refs.slot);
    // 宽窗口：地形小框和详情卡分在左右两个角落
    if (roomy && !small) stage.append(h('div.tsrpg-terrain-box', refs.hoverInfo));
    ui.mapEl = null;
    const place = v => small ? placeCard(app, b, stage, refs.board, refs.slot, [v, u]) : dockCard(app, b, stage, refs.board, refs.slot, v);
    let current = null, pointer = null;
    const showCard = v => {
        current = v;
        const hidden = !v || ui.busy || ui.engagement || v === pinned;
        refs.slot.hidden = !!hidden;
        ui.mapEl?.classList[hidden ? 'remove' : 'add']('docked');
        clear(refs.slot);
        if (hidden) return;
        // 浮动的卡片不拦截点击，所以上面不放按钮；详情从「状态」打开
        add(refs.slot, roomy ? small ? glanceCard(b, v) : infoCard(b, v, app.data.rules) : [unitCard(b, v, true, app.data.rules, true),
            button('', () => unitDialog(app, b, v), { icon: 'fa-circle-info', cls: 'tsrpg-card-more', title: '查看完整资料' })]);
        if (roomy) place(v);
    };
    // 操作提示贴在选中单位对面的边上，伤害预测贴在鼠标对面的边上，都不挡正在看的格子
    const upper = h('div.tsrpg-map-bar.top'), lower = h('div.tsrpg-map-bar.bottom');
    ui.showUnit = (v, at) => {
        if (!small && at) (at[1] >= b.h / 2 ? upper : lower).append(refs.preview);
        showCard(v || u);
        pointer = at;
        if (!roomy || small || !at) return;
        globalThis.requestAnimationFrame?.(() => {
            if (v || u) place(v || u);
            terrainBox(at);
        });
    };
    const terrainBox = at => {
        const box = stage.querySelector('.tsrpg-terrain-box');
        if (at && box?.isConnected) placeTerrain(boardView(app, stage), stage, refs.slot, box, refs.board.children[at[1] * b.w + at[0]]);
    };
    showCard(u);
    if (roomy && !refs.slot.hidden) globalThis.requestAnimationFrame?.(() => place(u));

    // 确认交战：面板浮在画面中间，盖住棋盘
    if (ui.engagement && !ui.busy && !ui.cheat) engagementLayer(app, b, root);

    // 一排按钮：平时只有它和地图，其余内容点开才显示；一次只开一个
    const pending = b.pending.filter(e => e.type !== 'phase' || b.pending.length > 1);
    const toggle = (id, label, icon, title, cls = '') => button(label, () => { ui.drawer = ui.drawer === id ? null : id; app.render(); },
        { icon, title, cls: `${cls} ${ui.drawer === id ? 'active' : ''}`.trim() });
    const wrap = h('div.tsrpg-board-wrap.view', stage);
    refs.zoomLabel = h('button.menu_button.tsrpg-btn.tsrpg-zoom', { type: 'button', title: '恢复到适合窗口的大小', onclick: () => zoom.step(0) });
    const cellOf = v => v && refs.board.children[v.y * b.w + v.x];
    const zoom = boardZoom({
        ui, wrap, board: refs.board, w: b.w, fit: cell, small, label: refs.zoomLabel, anchor: () => cellOf(u),
        onTap: (x, y) => onCell(app, b, x, y),
        relayout: () => {
            const menu = stage.querySelector('.tsrpg-act-menu');
            if (menu && u) placeMenu(app, b, u, stage, refs.board, menu);
            if (pinned && ui.mapEl) placePinned(app, ui.mapEl, cellOf(pinned));
            if (roomy && current && !refs.slot.hidden) place(current);
            if (!small) terrainBox(pointer);
        },
    });
    // 放大时保证看得见：回放中正在行动的单位，或刚刚换选的单位
    const restoreView = () => {
        const act = ui.playback?.effects?.find(e => e.x != null && e.y != null), key = act ? null : u?.uid || null;
        zoom.restore(act ? cellOf(act) : key && key !== ui.focused ? cellOf(u) : null);
        ui.focused = key;
    };
    const hud = [
        h('div.tsrpg-topbar-info', ui.busy ? processStatus(app) : [
            h('b.tsrpg-turn', `第 ${b.turn} 回合`), status,
            b.phase === 'player' && !b.result ? h('span.tsrpg-muted', `待行动 ${left}`) : null]),
        h('div.tsrpg-btn-group',
            button('撤销', () => undo(app), { icon: 'fa-rotate-left', cls: 'icon', disabled: !ui.undo.length || !!ui.busy, title: '撤销上一步操作' }),
            button('结束回合', () => endTurn(app, b), { icon: 'fa-forward', cls: 'primary', disabled: !!b.result || b.phase !== 'player' || !!ui.busy })),
        h('div.tsrpg-btn-group.zoom', { role: 'group', 'aria-label': '地图缩放' },
            button('缩小', () => zoom.step(-1), { icon: 'fa-magnifying-glass-minus', cls: 'icon', title: `缩小地图${small ? '' : '（也可以用滚轮）'}` }),
            refs.zoomLabel,
            button('放大', () => zoom.step(1), { icon: 'fa-magnifying-glass-plus', cls: 'icon', title: `放大地图${small ? '（也可以用双指缩放）' : '（也可以用滚轮）'}；放大后按住地图拖动` })),
        h('div.tsrpg-btn-group.tools',
            b.llm?.proposals ? toggle('proposals', '剧情提议', 'fa-book-open-reader', '剧情同步提出的战场变化，等待确认', 'notice') : null,
            toggle('info', '战况', 'fa-bullseye', '任务、增援和双方角色'),
            bagButton(app, b),
            toggle('records', '记录', 'fa-scroll', `行动与记录：待描写 ${pending.length} 条，发送、补充要求和战斗记录`),
            toggle('more', '更多', 'fa-ellipsis', '仅结算回合、暂停、回溯、手动修改、战场信息、结束战斗')),
    ];
    const drawer = drawerPanel(app, b, shown, pending);
    if (small || !app.hud) add(root, h('div.tsrpg-topbar', hud));
    else add(app.hud, hud);

    if (small) {
        add(root,
            drawer ? h('div.tsrpg-drawer', { 'data-scroll': 'drawer' }, drawer) : null,
            h('div.tsrpg-battle',
                wrap,
                h('div.tsrpg-side',
                    growthPanel(app, b),
                    ui.busy ? null : ui.cheat ? manualPanel(app, b) : panel,
                    refs.preview,
                    roomy ? null : refs.slot,
                    refs.hoverInfo)));
        restoreView();
        const cut = cutIn(b, ui);
        if (cut) { // 棋盘可能滚动过：横幅放在看得见的范围中间
            if (ui.zoom > 1) Object.assign(cut.style, { left: `${wrap.scrollLeft}px`, right: 'auto', width: `${wrap.clientWidth}px`, top: `${wrap.scrollTop + wrap.clientHeight / 2}px` });
            wrap.append(cut);
        }
        return;
    }
    const cheatFloat = () => h('div.tsrpg-float-box', h('div.tsrpg-row', h('div.tsrpg-spacer'),
        button(ui.cheatLeft ? '移到右边' : '移到左边', () => { ui.cheatLeft = !ui.cheatLeft; app.render(); }, { icon: ui.cheatLeft ? 'fa-arrow-right' : 'fa-arrow-left', cls: 'ghost', title: '挡住要点的格子时换一边' }),
        manualToggle(app)), manualPanel(app, b));
    const cheating = !ui.busy && ui.cheat;
    const edge = u && u.y >= b.h / 2 ? upper : lower;
    add(edge, ui.busy || ui.cheat ? null : panel);
    add(lower, refs.preview, roomy ? null : [refs.slot, h('div.tsrpg-terrain-line', refs.hoverInfo)]);
    const map = h(`div.tsrpg-map${roomy && !refs.slot.hidden ? '.docked' : ''}`,
        wrap, cutIn(b, ui),
        upper, lower,
        pinned ? statusPanel(app, b, pinned) : null,
        h('div.tsrpg-map-float.left', { 'data-scroll': 'map-left' }, growthPanel(app, b), cheating && ui.cheatLeft ? cheatFloat() : null),
        h('div.tsrpg-map-float.right', { 'data-scroll': 'map-right' }, cheating && !ui.cheatLeft ? cheatFloat() : null, drawer));
    ui.mapEl = roomy ? map : null;
    add(root, map);
    restoreView();
    if (pinned) globalThis.requestAnimationFrame?.(() => {
        placePinned(app, map, refs.board.children[pinned.y * b.w + pinned.x]);
        if (roomy && u && !refs.slot.hidden) place(u); // 固定面板换边后，再排一次旁边的面板
    });
}

/** 从右上角按钮展开的内容；没有展开时返回 null */
function drawerPanel(app, b, shown, pending) {
    const s = app.settings, ui = app.bs;
    const box = (id, label, ...content) => h(`div.tsrpg-drawer-box.${id}`, { role: 'region', 'aria-label': label }, content);
    if (ui.drawer === 'proposals') return ui.busy || !b.llm?.proposals ? null : box('proposals', '剧情提议', proposalPanel(app, b));
    if (ui.drawer === 'info') {
        const waves = !b.result && upcomingWaves(b);
        return box('info', '战况',
            h('b.tsrpg-map-name', b.mapName),
            h('div.tsrpg-mission.slim',
                h('i.fa-solid.fa-bullseye'), ' ', b.result ? `${b.result === 'victory' ? '胜利' : '战败'}：${b.resultReason || ''}` : missionText(b),
                waves ? h('div.tsrpg-muted', h('i.fa-solid.fa-people-group'), ` 增援：${waves}`) : null,
                b.difficulty ? h('div.tsrpg-muted', h('i.fa-solid.fa-gauge-high'), ` 难度：${difficultyName(b.difficulty)}（${difficultyText(b.difficulty)}）`) : null,
                b.fog?.enabled ? h('div.tsrpg-muted', h('i.fa-solid.fa-smog'), E.fogOn(b, 'E') ? ' 战争迷雾：双方都只能看到视野内的敌人' : ' 战争迷雾：我方只能看到视野内的敌人') : null),
            roster(app, b, shown));
    }
    if (ui.drawer === 'more') {
        return box('more', '更多操作',
            quietTurnButton(app, b), pauseButton(app, b), rewindButton(app, b), manualToggle(app),
            button('战场信息', () => textDialog(app.panel, 'LLM 看到的战场信息', app.battleContext(), { note: '自动注入与 {{srpg}} 宏的内容。可在「设置 → LLM 读取战场」中调整。' }), { icon: 'fa-eye', title: '查看 LLM 看到的战场信息' }),
            button('结束战斗', () => endBattle(app), { icon: 'fa-flag-checkered', title: '结束 / 放弃战斗', disabled: !!ui.busy }));
    }
    if (ui.drawer !== 'records') return null;
    const focus = s.narration.style === 'detail' ? new Set() : pickFocus(b, pending.filter(e => !e.described), s.narration);
    const noteBox = textArea(ui.note, v => { ui.note = v; }, 2, '补充要求（可选）：例如“着重描写骑士的心理”。会和战斗结果一起发送。');
    noteBox.addEventListener('input', e => { ui.note = e.target.value; });
    const sendLabel = { send: '发送给 LLM', fill: '填入输入框', preview: '预览并发送' }[s.send.mode];
    return box('records', '行动与记录',
        h('div.tsrpg-side-card',
            h('div.tsrpg-section-title', h('i.fa-solid.fa-scroll'), ' 待发送的行动', h('small.tsrpg-muted', `${pending.length ? ` ${pending.length} 条` : ''}（${s.narration.style === 'detail' ? '' : '左侧有竖线＝描写重点，'}灰色＝按设置不描写）`)),
            h('div.tsrpg-events', pending.length
                ? pending.map(e => h(`div.tsrpg-event${focus.has(e) ? '.focus' : !e.described && shouldNarrate(e, s.narration) ? '' : '.muted'}`, eventLine(e)))
                : h('div.tsrpg-muted', '暂无待发送的行动。')),
            noteBox,
            h('div.tsrpg-row',
                button(sendLabel, () => dispatch(app, b), { icon: 'fa-paper-plane', cls: 'primary', disabled: !!ui.busy }),
                skipButton(app, b))),
        h('details.tsrpg-log.tsrpg-side-card', { open: ui.showLog, ontoggle: e => { ui.showLog = e.target.open; } },
            h('summary', h('i.fa-solid.fa-book'), ` 战斗记录（${b.log.length}）`),
            h('div.tsrpg-events', b.log.slice(-80).map(l => h('div.tsrpg-event', l)))));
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
    const chunk = hi > lo ? h(`div.tsrpg-fbar-${next < u.hp ? 'loss' : 'gain'}`, { style: { left: pct(lo), width: pct(hi - lo) } }) : null;
    // 数字单独一层，不受损失段宽度限制：段够宽时居中，太窄时从段的一端向血条中间延伸
    const at = (hi - lo) / max >= 0.45 ? { left: pct(lo), width: pct(hi - lo), textAlign: 'center' } : hi / max >= 0.5 ? { right: pct(max - hi) } : { left: pct(lo) };
    const label = chunk ? h('span.tsrpg-fbar-num', { style: at }, ko ? fate === 'maybe' ? '可能击败' : '击败' : `${next < u.hp ? '−' : '+'}${hi - lo}`) : null;
    return h(`div.tsrpg-fbar.side-${u.side}${ko ? '.ko' : ''}`, { title: `HP ${u.hp}/${u.maxHp}${next !== u.hp ? ` → ${next}` : ''}` },
        h('div.tsrpg-fbar-keep', { style: { width: pct(lo) } }), ...tempSegments(u, 'tsrpg-fbar-temp'), chunk, label,
        chunk ? null : h('span.tsrpg-fbar-text', `${u.hp}/${u.maxHp}`));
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

/** 多目标技能：每个目标一行血条预览 */
function targetRows(b, actor, skill, targets, rules, map) {
    return h('div.tsrpg-exchange-card.tsrpg-multi-forecast', targets.map(t => {
        const c = E.coverFor(b, actor, t, skill);
        const v = c ? c.unit : t;
        const p = exchangePreview(b, actor, v, rules, skill, E.defaultReaction(b, actor, v, rules, skill, !!c));
        const fate = p.hit > 0 ? koFate(p.range, v) : '';
        const answer = p.responds ? `反击 ${rangeText(p.counterRange)}` : p.reaction === 'defend' && !v.object ? '防御' : '';
        return h('div.tsrpg-fc-row', renderToken(v), h('b', v.name), hpForecast(v, map.get(v.uid) ?? v.hp, fate),
            h('small', `${c ? `援护${t.name} · ` : ''}${E.isFoe(actor, v) ? '' : '误伤 · '}命中 ${p.hit}% · 伤害 ${rangeText(p.range)}${fate ? ` · ${FATE_TEXT[fate]}` : ''}${answer ? ` · ${answer}` : ''}`));
    }));
}

/** 从现在的位置能打到同一个目标的攻击方式：普通攻击和伤害技能。换回最初选的技能时，沿用当时瞄准的格子 */
function attackWays(b, ui, actor, plan) {
    if (!canControl(b, actor)) return [];
    plan.first ||= { skillId: plan.skillId, x: plan.x, y: plan.y };
    if (!plan.aim) {
        const skill = plan.skillId && actor.skills.find(sk => sk.id === plan.skillId);
        const foes = skill ? shownTargets(b, ui, E.skillAffected(b, actor, skill, plan.x, plan.y)).filter(t => E.isFoe(actor, t)) : [];
        plan.aim = plan.targetId || (foes.find(t => t.x === plan.x && t.y === plan.y) || foes[0])?.uid || null;
    }
    const foe = plan.aim && E.getUnit(b, plan.aim), ways = [];
    if (foe && E.attackTargets(b, actor).includes(foe)) ways.push({ skill: null, plan: { skillId: undefined, targetId: foe.uid, x: undefined, y: undefined } });
    for (const skill of shownSkills(b, actor)) {
        if (skill.kind === 'support' || skillBlock(b, actor, skill)) continue;
        const [x, y] = plan.first.skillId === skill.id ? [plan.first.x, plan.first.y] : foe ? [foe.x, foe.y] : [];
        if (!E.skillTargetTiles(b, actor, skill).some(([tx, ty]) => tx === x && ty === y)) continue;
        if (plan.first.skillId !== skill.id && !E.skillAffected(b, actor, skill, x, y).includes(foe)) continue;
        ways.push({ skill, plan: { skillId: skill.id, targetId: undefined, x, y } });
    }
    return ways;
}

/** 交战确认浮层：始终在可见区域中间，不随页面滚动；点面板外、右键或 Esc 取消 */
const focusedPlans = new WeakSet();
function engagementLayer(app, b, root) {
    const plan = app.bs.engagement, panel = engagementPanel(app, b);
    const shade = h('div.tsrpg-engage-shade', {
        style: { height: `${app.body?.clientHeight || 600}px` },
        onmousedown: e => { if (e.target === shade && e.button === 0) stepBack(app, b); },
        oncontextmenu: e => { e.preventDefault(); stepBack(app, b); },
        onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stepBack(app, b); } },
    }, panel);
    add(root, h('div.tsrpg-engage-layer', shade));
    // 小窗高度随内容变化，平时只有地图那么高：确认时临时加高，放得下整个面板
    if (app.settings.ui.layout === 'compact' && app.body?.clientHeight) {
        app.body.style.setProperty('--tsrpg-need', `${panel.scrollHeight + 26}px`);
        shade.style.height = `${app.body.clientHeight}px`;
    }
    // 内容排好后再量一次高度；只在刚打开时把焦点放到「战斗」上，之后的重绘不抢焦点
    // 等鼠标按下的默认行为结束，否则浏览器会把焦点移走，回车和 Esc 就不起作用
    setTimeout(() => {
        if (!shade.isConnected) return;
        if (app.body?.clientHeight) shade.style.height = `${app.body.clientHeight}px`;
        // 切换攻击方式或开关后会重画，焦点留在刚点的按钮上
        const key = focusedPlans.has(plan) ? plan.focus : 'fight';
        focusedPlans.add(plan); plan.focus = null;
        if (key) panel.querySelector?.(`[data-key="${key}"]`)?.focus({ preventScroll: true });
    }, 0);
}

/** 一次一对一交战的预测：双方结算后的 HP、能否击败、兵种克制和计量变化 */
function duelForecast(b, actor, foe, skill, reaction, rules) {
    const p = exchangePreview(b, actor, foe, rules, skill, reaction);
    const dealt = p.hit > 0 ? p.damage : 0, foeAfter = E.hpAfterDamage(foe, dealt);
    const countered = p.responds && (p.firstStrike || foeAfter > 0), taken = countered ? p.counter : 0;
    const edges = [[actor, foe, skill], ...(p.responds ? [[foe, actor]] : [])].map(([x, d, sk]) => {
        const label = E.matchupLabel(E.matchup(b, x, d, sk));
        return label ? `${b.unitTypes[E.strikeType(b, x, sk)].name}${sk && b.unitTypes[sk.typeId] ? `（${sk.name}）` : ''}→${E.unitTypeName(b, d)}：${label}` : '';
    }).filter(Boolean);
    const changes = E.gaugeChanges(skill?.gauges, foe);
    return {
        ...p, countered, foeAfter, actorAfter: taken ? E.hpAfterDamage(actor, taken) : actor.hp,
        foeTemp: Math.max(0, E.tempHp(foe) - dealt), actorTemp: Math.max(0, E.tempHp(actor) - taken),
        fate: p.hit > 0 ? koFate(p.range, foe) : '', counterFate: countered && p.counterHit > 0 ? koFate(p.counterRange, actor) : '',
        notes: [
            edges.length ? h('div.tsrpg-edge', h('i.fa-solid.fa-chess'), ` 兵种克制　${edges.join('；')}`) : null,
            p.disarmed ? h('div.tsrpg-edge', h('i.fa-solid.fa-burst'), ` 命中后${foe.name}来不及反击${p.hit < 100 ? '；没打中时仍会反击' : ''}`) : null,
            changes.length ? h('div.tsrpg-edge', `命中后${changes.map(c => `${c.gauge.name} ${c.from}→${c.to}`).join('、')}`) : null],
    };
}

/** 对阵画面的零件：立绘、HP 与血条、命中与伤害、一种攻击或应对方式、「战斗表现」开关 */
const duelPicture = (u, cls) => h(`div.tsrpg-versus-half.${cls}.side-${u.side}`,
    h('span.tsrpg-versus-letter', u.icon || u.name.slice(0, 1)), portraitImg(u, 'wide'), h('b', { title: u.name }, u.name));
const duelLife = (u, after, fate, tempAfter, rules) => [
    h('div.tsrpg-duel-hp',
        h('small.tsrpg-fc-hp', after === u.hp ? `${u.hp}/${u.maxHp}` : `${u.hp} → ${after}`),
        E.tempHp(u) ? h('small.tsrpg-fc-temp', { title: '临时HP：先于HP承受伤害，到期消失' }, `临时 ${tempAfter === E.tempHp(u) ? tempAfter : `${E.tempHp(u)}→${tempAfter}`}`) : null,
        E.toughApplies(u, rules) ? h('small.tsrpg-fc-tough', { title: '韧性：防御或反击各消耗1点' }, `🛡${E.toughLeft(u)}`) : null),
    hpForecast(u, after, fate)];
const duelStrike = (hit, range, fate) => h('div.tsrpg-duel-strike', h('span', `命中 ${hit}%`), h('span', `伤害 ${rangeText(range)}`), fate ? h('b', FATE_TEXT[fate]) : null);
const duelNoStrike = () => h('div.tsrpg-duel-strike', h('span', '不会还手'));
function duelWay({ icon, title, note, hint, key, active, disabled, onClick }) {
    const attrs = { title: hint, ...(onClick ? { type: 'button', 'aria-pressed': String(!!active), 'data-key': key, disabled: !!disabled, onclick: onClick } : {}) };
    return h(`${onClick ? 'button.menu_button.tsrpg-btn' : 'div'}.tsrpg-way${active ? '.active' : ''}`, attrs,
        h(`i.fa-solid.${icon}`), h('span.tsrpg-way-name', title), note ? h('small', note) : null);
}
const attackWay = (b, u, sk, extra) => duelWay({
    icon: sk ? skillIcon(sk) : 'fa-khanda', title: sk ? sk.name : u.weaponName || '普通攻击', note: sk ? skillShort(b, sk) : '',
    hint: sk ? skillInfo(b, u, sk) : attackBrief(u), ...extra });
const duelWays = (label, ways) => h('div.tsrpg-ways', { role: 'group', 'aria-label': label, 'data-scroll': 'ways' }, ways);
/** 中间一栏；off 为不能打开的原因 */
function duelMiddle(app, onChange, off = '') {
    const prefs = app.settings.ui, on = !!prefs.battleScene && !off;
    return h('div.tsrpg-duel-mid',
        h('small', '战斗表现'),
        h('button.menu_button.tsrpg-btn.tsrpg-switch', {
            type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': '战斗表现', 'data-key': 'scene', disabled: !!off,
            title: off || 'ON：结算后请 LLM 描写这次交战\nOFF：只结算',
            onclick: () => { prefs.battleScene = !on; app.save?.(); onChange(); },
        }, h(`span${on ? '.on' : ''}`, 'ON'), h(`span${on ? '' : '.on'}`, 'OFF')),
        h('div.tsrpg-fc-vs', '⚔'));
}
const duelSide = (cls, title, ...content) => {
    const [top, ways] = content;
    return h(`div.tsrpg-duel-side${cls}`, top, h('small.tsrpg-duel-title', title), ways);
};

/**
 * 战斗确认：左边是攻击方和攻击方式，右边是对手和它的应对方式，中间是「战斗表现」开关。
 * 命中和伤害写在出手的一方下面，血条显示这一方会损失多少。
 */
function engagementPanel(app, b) {
    const plan = app.bs.engagement, rules = app.data.rules;
    const actor = E.getUnit(b, plan.unitId);
    const skill = plan.skillId && actor?.skills.find(sk => sk.id === plan.skillId) || null;
    const target = plan.targetId && E.getUnit(b, plan.targetId);
    const targets = actor ? skill ? shownTargets(b, app.bs, E.skillAffected(b, actor, skill, plan.x, plan.y)) : target ? [target] : [] : [];
    const change = (key, apply) => () => { apply?.(); plan.focus = key; app.render(); };

    // 只有一个目标时，右边是实际承受攻击的单位（被援护时是援护者）
    const cover = targets.length === 1 ? E.coverFor(b, actor, targets[0], skill) : null;
    const foe = targets.length === 1 ? cover?.unit || targets[0] : null;
    const p = foe && duelForecast(b, actor, foe, skill, E.defaultReaction(b, actor, foe, rules, skill, !!cover), rules);
    const hp = targets.length > 1 ? forecastHp(b, actor, skill, targets, rules) : new Map();

    const current = way => (way.skill?.id || '') === (plan.skillId || '');
    const ways = actor ? attackWays(b, app.bs, actor, plan) : [];
    // 对手的应对由 AI 决定，这里只显示
    const response = !p ? null
        : foe.object ? ['fa-ban', '无法应对', '']
        : !E.isFoe(actor, foe) ? ['fa-triangle-exclamation', '误伤我方', '']
        : p.responds ? [p.firstStrike ? 'fa-bolt' : 'fa-reply', p.firstStrike ? '先攻' : '反击', p.countered ? '' : '被击败则无法反击']
        : p.disarmed ? ['fa-reply', '反击', '被命中则来不及']
        : p.reaction === 'defend' ? ['fa-shield', cover ? '援护防御' : '防御', '伤害已减少']
        : ['fa-heart-crack', '承受', E.hasStatus(foe, 'break') ? '破防中' : E.canBrace(foe, rules) ? '无法反击' : '韧性耗尽'];

    return h('div.tsrpg-engagement', { role: 'dialog', 'aria-label': '战斗确认' },
        actor ? h('div.tsrpg-duel',
            duelPicture(actor, 'left'),
            duelMiddle(app, change('scene')),
            foe ? duelPicture(foe, 'right') : h('div.tsrpg-versus-half.right.side-enemy.many', h('div.tsrpg-duel-crowd', targets.slice(0, 5).map(t => renderToken(t))), h('b', targets.length ? `${targets.length} 个目标` : '没有目标')),
            duelSide('', '攻击方式',
                [duelLife(actor, p ? p.actorAfter : hp.get(actor.uid) ?? actor.hp, p?.counterFate, p ? p.actorTemp : E.tempHp(actor), rules), p ? duelStrike(p.hit, p.range, p.fate) : null],
                ways.length > 1
                    ? duelWays('攻击方式', ways.map(way => {
                        const key = `way-${way.skill?.id || 'attack'}`;
                        return attackWay(b, actor, way.skill, { key, active: current(way), onClick: change(key, () => Object.assign(plan, way.plan)) });
                    }))
                    : attackWay(b, actor, skill)),
            foe ? duelSide('.right', '应对方式',
                [duelLife(foe, p.foeAfter, p.fate, p.foeTemp, rules), p.countered ? duelStrike(p.counterHit, p.counterRange, p.counterFate) : duelNoStrike()],
                duelWay({ icon: response[0], title: response[1], note: response[2], hint: '由对手自动选择' })) : null) : null,
        cover ? h('div.tsrpg-warn', `【援护】${foe.name}将替${targets[0].name}承受这次攻击（不反击）`) : null,
        targets.length > 1 ? targetRows(b, actor, skill, targets, rules, hp) : null,
        p?.notes,
        actor && buffShiftText(actor, skill) ? h('div.tsrpg-edge', buffShiftText(actor, skill)) : null,
        p?.firstStrike && p.counterFate ? h('div.tsrpg-warn', '我方存在先被击败、无法出手的风险。') : null,
        !targets.length ? h('div.tsrpg-warn', fogView(b, app.bs) ? '范围内没有看得见的目标（迷雾中可能有敌人）；执行仍会消耗技能。' : '范围内没有目标；执行仍会消耗技能。') : null,
        h('div.tsrpg-row.tsrpg-engagement-buttons',
            duelConfirm('战斗', () => performEngagement(app, b, !!app.settings.ui.battleScene)),
            button('取消', () => { app.bs.engagement = null; app.render(); })),
    );
}
const duelConfirm = (label, onClick) => h('button.menu_button.tsrpg-btn.primary', { type: 'button', 'data-key': 'fight', onclick: onClick }, h('i.fa-solid.fa-khanda'), h('span', label));

export async function performEngagement(app, b, narrate = false) {
    if (app.bs.busy || b.paused || ST.getBattle() !== b || !app.bs.engagement) return;
    if (narrate && ST.isGenerating()) return toast('warning', 'LLM 正在生成，请等它写完，或先把「战斗表现」设为 OFF。');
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
    if (!narrate) return;
    sendEngagementNarration(app, b, events?.filter(e => e.type !== 'result'));
    // 在我方回合分出胜负后不会再有「结束回合」：其余行动和战斗的结局在这里问
    if (b.result && app.bs === ui && ST.getBattle() === b) await narrateRest(app, b);
}

/** 还没描写过的待发送行动（「战斗表现」为 ON 的交战已经单独描写过） */
const fresh = b => b.pending.filter(e => !e.described);

/**
 * 「战斗表现」为 ON：单独请 LLM 描写选中的交战。其他行动不在这里提，留到回合结束时再问；
 * 写过的交战标上 described 留在待发送列表里，之后的消息会注明已经描写过。
 */
function sendEngagementNarration(app, b, events) {
    if (!events?.length || ST.getBattle() !== b || b.paused) return false;
    if (ST.isGenerating()) { toast('warning', 'LLM正在生成，本次战斗已保留在待发送行动中。'); return false; }
    let note = app.bs.note;
    if (app.settings.send.includeInput) note = [note, ST.readMainInput().trim()].filter(Boolean).join('\n');
    // 没有别的行动等着写时，战斗的结局也放进这一次，不为它再写一段
    const others = fresh(b).filter(e => !events.includes(e) && e.type !== 'result');
    if (onlyMoves(others)) events = [...events, ...fresh(b).filter(e => e.type === 'result')];
    const chosen = new Set(events);
    // 开战信息、剧情对话、回溯和手动修改等说明随第一次描写告诉 LLM，不必再等
    const notices = fresh(b).filter(e => ['mission', 'story', 'rewind', 'manual', 'growth'].includes(e.type) && !chosen.has(e));
    // 用户明确要求描写这次交战：攻击 / 技能不受「描写设置」限制，不能被归为可略过的背景信息
    const text = composeMessage(b, [...notices, ...events], app.settings, note, {
        force: e => chosen.has(e) && (e.type === 'attack' || e.type === 'skill'),
        background: e => !chosen.has(e),
    });
    if (ST.sendAsUser(text) === false) return false;
    logEvents(b, notices);
    b.pending = b.pending.filter(e => !notices.includes(e));
    for (const e of events) e.described = true;
    app.bs.note = '';
    ST.saveBattle(); app.render();
    return true;
}

/** 单独的描写写完后，照常处理其余行动（询问生成还是跳过）；没有其余行动时不用等 */
async function narrateRest(app, b) {
    const ui = app.bs, { send } = app.settings;
    if (worthNarrating(app, b) && (send.timing !== 'key' || extraNote(app) || isKeyMoment(b, fresh(b), app.settings))) {
        ui.busy = '等 LLM 写完这场交战……'; app.render();
        await ST.waitGeneration();
        if (app.bs !== ui) return;
        ui.busy = null; app.render();
    }
    if (ST.getBattle() === b && !b.paused) await autoNarrate(app, b);
}

/**
 * 敌人打过来时，和「战斗确认」同样的对阵画面：左边是来袭的敌人和它的攻击方式，右边是我方，选怎么回应。
 * 不能用的回应也列出来，写明原因。quiet＝仅结算回合，不请 LLM 描写
 */
function askReaction(app, b, request, quiet = false) {
    const { attacker, target, skill, cover } = request, rules = app.data.rules;
    const fallback = E.defaultReaction(b, attacker, target, rules, skill, !!cover);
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
        // 有韧性时可以防御 / 反击，也可以主动承受以保留韧性；韧性耗尽时只能承受
        const braced = E.canBrace(target, rules), tough = E.toughApplies(target, rules);
        const guard = braced && E.canDefend(target); // 封印防御时不能防御
        const responds = E.canRespond(b, attacker, target, rules, skill, !!cover);
        const cost = tough ? '韧性 −1' : '';
        const pressed = E.matchup(b, attacker, target, skill).noCounter, late = responds && exchangePreview(b, attacker, target, rules, skill || null, 'counter').disarmed;
        const first = responds && exchangePreview(b, attacker, target, rules, skill || null, 'counter').firstStrike;
        const options = [
            { id: 'counter', icon: first ? 'fa-bolt' : 'fa-reply', title: '反击', ok: responds, hint: first ? '后手武器：我方先攻一次' : late ? '被命中就来不及反击，只有对手打空时才能还手' : '受击后存活才能还手',
                note: responds ? [first ? '先攻' : late ? '被命中则来不及' : '', cost].filter(Boolean).join(' · ') : !braced ? '韧性耗尽' : cover ? '援护时不能' : E.hasStatus(target, 'break') ? '破防中' : E.hasStatus(target, 'seal_counter') ? '被封印' : pressed ? '兵种被克制' : skill?.noCounter ? '此技不可反击' : '无法反击' },
            { id: 'defend', icon: 'fa-shield', title: '防御', ok: guard, hint: '放弃反击，减少受到的伤害', note: guard ? cost : !braced ? '韧性耗尽' : '被封印' },
            { id: 'none', icon: 'fa-heart-crack', title: '承受', ok: true, hint: '不防御也不反击，承受全额伤害', note: braced && tough ? '保留韧性' : '' },
        ];
        let choice = guard ? 'defend' : 'none', stops = [];
        const confirm = () => settle(app.settings.ui.battleScene && !quiet ? { reaction: choice, narrate: true } : choice);
        const dialog = h('div.tsrpg-dialog.tsrpg-engagement', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '选择应对方式' });
        const draw = focus => {
            const p = duelForecast(b, attacker, target, skill || null, choice, rules);
            const picks = options.map(o => duelWay({ ...o, key: `react-${o.id}`, active: o.id === choice, disabled: !o.ok, onClick: () => { choice = o.id; draw(`react-${o.id}`); } }));
            const middle = duelMiddle(app, () => draw('scene'), quiet ? '仅结算回合，不请 LLM 描写' : '');
            const go = duelConfirm('确定', confirm), cancel = button('取消本次回合', () => settle(null));
            add(clear(dialog),
                h('b', `${attacker.name}即将${skill ? `使用【${skill.name}】攻击` : '攻击'}${cover ? `${cover.name}，由${target.name}援护承受` : target.name}`),
                h('div.tsrpg-duel',
                    duelPicture(attacker, 'left'), middle, duelPicture(target, 'right'),
                    duelSide('', '攻击方式', [duelLife(attacker, p.actorAfter, p.counterFate, p.actorTemp, rules), duelStrike(p.hit, p.range, p.fate)], attackWay(b, attacker, skill)),
                    duelSide('.right', '应对方式', [duelLife(target, p.foeAfter, p.fate, p.foeTemp, rules), p.countered ? duelStrike(p.counterHit, p.counterRange, p.counterFate) : duelNoStrike()], duelWays('应对方式', picks))),
                p.notes,
                p.responds && !p.countered ? h('div.tsrpg-warn', `${target.name}预计会先被击败，来不及还手。`) : null,
                p.firstStrike && p.counterFate ? h('div.tsrpg-edge', '我方先攻可能击败对手，使其无法出手。') : null,
                h('div.tsrpg-row.tsrpg-engagement-buttons', go, cancel));
            const scene = middle.children[1];
            stops = [scene, ...picks, go, cancel].filter(el => !el.disabled);
            ({ scene, fight: go, ...Object.fromEntries(options.map((o, i) => [`react-${o.id}`, picks[i]])) })[focus]?.focus();
        };
        const overlay = h('div.tsrpg-overlay', { onkeydown: e => {
            if (e.key === 'Escape') { e.preventDefault(); settle(null); }
            if (e.key === 'Tab') {
                e.preventDefault();
                const index = stops.indexOf(document.activeElement);
                stops[(index + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
            }
        } }, dialog);
        ui.busy = `等待${target.name}选择应对方式`;
        ui.cancelReaction = () => settle(null);
        app.panel.classList.add('tsrpg-reaction-open');
        app.render(); app.panel.append(overlay); draw('fight');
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
        app.bs.engagement = null; app.bs.drawer = null;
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
        notifyShift(events);
        ST.saveBattle(); app.updateInjection(); app.render();
        playBattleEvents(app, b, structuredClone(b), events.filter(e => e.type === 'story'));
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
    // 敌方行动前先问我方这一轮要不要描写
    if (!quiet && asksNarration(app, b)) {
        const choice = await askNarration(app, b, `第 ${b.turn} 回合 · 我方行动结束`, '跳过后，这些行动会和敌方的行动一起再问一次。');
        if (app.bs !== ui || ST.getBattle() !== b || b.paused || choice === null) return;
        if (choice === 'fill') return toast('info', '已填入输入框，发送后再点「结束回合」继续。');
        if (choice === 'send') {
            // 等这段写完再让敌方行动，免得描写里提前出现之后的战况
            ui.busy = '等 LLM 写完我方行动，再轮到敌方……';
            app.render();
            await ST.waitGeneration();
            if (app.bs !== ui) return;
            ui.busy = null;
            if (ST.getBattle() !== b || b.paused) return app.render();
        }
    }
    const before = structuredClone(b);
    let events;
    const narratedActors = new Set();
    ui.busy = '敌方回合结算中……';
    ui.sel = null; ui.mode = 'idle'; ui.engagement = null; ui.bag = false; ui.drawer = null; ui.itemId = null;
    app.render();
    try {
        events = await runAiPhases(app, b, {
            quiet,
            chooseReaction: async request => {
                const choice = await askReaction(app, b, request, quiet);
                if (choice?.narrate) narratedActors.add(request.attacker.uid);
                return choice?.reaction || choice;
            },
            processEvents: async (snapshot, batch) => {
                await playBattleEvents(app, b, snapshot, batch);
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
    notifyShift(events);
    if (b.result) toast(b.result === 'victory' ? 'success' : 'error', b.result === 'victory' ? '战斗胜利！' : '战斗失败……');
    if (narratedActors.size) {
        // 上一段还没写完时先等一下，不丢掉这次描写
        if (ST.isGenerating()) {
            ui.busy = '等 LLM 写完上一段……'; app.render();
            await ST.waitGeneration();
            if (app.bs !== ui) return;
            ui.busy = null; app.render();
            if (ST.getBattle() !== b || b.paused) return;
        }
        const told = events.filter(e => narratedActors.has(e.actor?.uid) && ['attack', 'skill', 'move'].includes(e.type));
        // 所有交战都单独描写了：由此得到的升级和掉落也一起写，不为它们再问一次
        const rest = events.some(e => ['attack', 'skill'].includes(e.type) && !told.includes(e));
        sendEngagementNarration(app, b, rest ? told : [...told, ...growth.ups]);
        await narrateRest(app, b);
    } else if (!quiet) autoNarrate(app, b);
}

/** 自动跳过或选了「跳过」时留到下次的前情：开战信息与播放过的对话；剧情里的提示随这次跳过作废，不会因此再问 */
function untold(b) {
    for (const e of b.pending) if (e.type === 'story') e.parts = e.parts.filter(p => !p.note);
    return b.pending.filter(e => e.type === 'mission' || (e.type === 'story' && e.parts.length));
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

/** 待发送列表里的一条 */
const eventLine = e => `${e.described ? '【已描写】' : ''}${formatEvent(e)}`;

const extraNote = app => app.bs.note.trim() || (app.settings.send.includeInput && ST.readMainInput().trim());

/** 「每次询问」时，回合结束要不要问 */
const asksNarration = (app, b) => app.settings.send.timing === 'ask' && worthNarrating(app, b);

/** 自动描写打开时，有没有值得描写的行动：已经描写过的不算，只有走位时按设置略过 */
function worthNarrating(app, b) {
    const { send } = app.settings;
    if (!send.autoOnEndTurn || !fresh(b).some(e => !['phase', 'mission'].includes(e.type) && !isPlayedTalk(e))) return false;
    return send.skipMoves === false || !!extraNote(app) || !onlyMoves(fresh(b));
}

/**
 * 回合结束时问要不要描写。返回 'send' 已发送、'fill' 已填入输入框、'skip' 跳过、null 关闭（什么都不做）
 */
function askNarration(app, b, title, tip) {
    const ui = app.bs, fill = app.settings.send.mode === 'fill';
    const pending = b.pending.filter(e => e.type !== 'phase'), told = pending.filter(e => e.described).length;
    return new Promise(resolve => {
        let done = false, draft = null;
        const settle = value => {
            if (done) return;
            done = true; overlay.remove();
            if (ui.cancelReaction === cancel) ui.cancelReaction = null;
            resolve(value);
        };
        const cancel = () => settle(null);
        const go = button(fill ? '填入输入框' : '生成描写', () => {
            if (ST.getBattle() !== b || b.paused) return cancel();
            if (deliver(app, b, draft ? draft.value : pendingText(app, b), fill ? 'fill' : 'send')) settle(fill ? 'fill' : 'send');
        }, { icon: fill ? 'fa-keyboard' : 'fa-feather', cls: 'primary' });
        const skip = button('跳过', () => settle('skip'), { icon: 'fa-forward' });
        const note = h('textarea.text_pole', { rows: 2, value: ui.note, placeholder: '补充要求（可选）：例如“着重描写骑士的心理”', oninput: e => { ui.note = e.target.value; } });
        const content = h('div.tsrpg-ask-body',
            h('details', h('summary', `${pending.length} 条行动${told ? `，其中 ${told} 条已经描写过` : ''}`), h('div.tsrpg-events', pending.map(e => h(`div.tsrpg-event${e.described ? '.muted' : ''}`, eventLine(e))))),
            note);
        const edit = button('编辑内容', () => {
            draft = h('textarea.text_pole.tsrpg-preview-text', { rows: 12, value: pendingText(app, b) });
            clear(content).append(draft);
            edit.remove(); draft.focus();
        }, { icon: 'fa-pen', cls: 'ghost', title: '查看并修改要发给 LLM 的完整内容' });
        const overlay = h('div.tsrpg-overlay', {
            onclick: e => { if (e.target === overlay) cancel(); },
            onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); } },
        }, h('div.tsrpg-dialog.tsrpg-ask', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '是否生成描写' },
            h('div.tsrpg-section-title', title),
            h('div', told ? '要让 LLM 描写其余的行动吗？已经描写过的交战会注明，不会重写。' : '要让 LLM 描写这些行动吗？'),
            content,
            tip ? h('small.tsrpg-muted', tip) : null,
            h('div.tsrpg-row', edit, h('div.tsrpg-spacer'), skip, go)));
        ui.cancelReaction = cancel;
        app.panel.append(overlay);
        go.focus();
    });
}

/** 自动描写：按设置每次询问、每回合发送，或只在关键时刻发送；平淡的回合继续累积 */
async function autoNarrate(app, b) {
    const { send } = app.settings;
    if (!send.autoOnEndTurn || !b.pending.length) return;
    const asked = extraNote(app), left = fresh(b);
    const told = left.length < b.pending.length;
    // 都单独描写过了：不看补充要求（刚发出的文字可能还留在输入框里）
    const nothing = told && left.every(e => ['phase', 'mission'].includes(e.type) || isPlayedTalk(e));
    if (nothing || (send.skipMoves !== false && !asked && onlyMoves(left))) {
        // 开战信息和剧情对话留到下一次真正的描写，让 LLM 知道前情
        skipPending(b, untold(b));
        app.render();
        return told ? undefined : toast('info', '本回合只有走位，已跳过描写。');
    }
    if (send.timing === 'ask') {
        if (!asksNarration(app, b)) return;
        const title = b.result ? (b.result === 'victory' ? '战斗胜利' : '战斗失败') : `第 ${Math.max(1, b.turn - 1)} 回合 · 敌方行动结束`;
        const choice = await askNarration(app, b, title, '跳过的行动只记入战斗记录。');
        if (choice !== 'skip' || ST.getBattle() !== b || b.paused) return;
        skipPending(b, untold(b));
        return app.render();
    }
    if (send.timing === 'turn' || asked || isKeyMoment(b, left, app.settings)) dispatch(app, b);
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
    const clear = clearReport(app.data, battle);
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
        const passed = commitClear(app.data, battle);
        if (passed) {
            app.save?.();
            toast('success', `通过「${passed.map.name}」${passed.got.length ? `，获得奖励：${passed.got.join('；')}` : ''}`);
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
        clear ? h('p', `✓ 记录为已通过${clear.lines.length ? `，获得奖励：${clear.lines.join('、')}` : clear.map.reward ? '（奖励之前已经领取）' : ''}`) : null,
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

/** 待发送行动整理成的消息，带上补充要求 */
function pendingText(app, b) {
    const s = app.settings;
    let note = app.bs.note;
    if (s.send.includeInput) {
        const main = ST.readMainInput().trim();
        if (main) note = [note.trim(), main].filter(Boolean).join('\n');
    }
    return composeMessage(b, b.pending, s, note);
}

export function dispatch(app, b, forceMode) {
    if (ST.getBattle() !== b || b.paused) return;
    if (app.bs.busy) return toast('info', '请等行动过程结束，或点击「跳过过程」。');
    const s = app.settings;
    if (!fresh(b).length && !app.bs.note.trim()) {
        toast('info', b.pending.length ? '这些交战都已经描写过了。' : '没有需要发送的内容。');
        return;
    }
    const text = pendingText(app, b);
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
