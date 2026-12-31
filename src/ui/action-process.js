import { learnText } from '../growth.js';
import { kitEventText } from '../kit.js';
import { getBattle } from '../st.js';
import { MISSION_NAMES } from '../engine.js';
import { portraitImg } from './dom.js';
import { storyDialog } from './story-dialog.js';

/** 结算事件的可视化回放；只修改显示副本，不重新掷骰或写回战斗。 */
export function* actionFrames(before, after, events, { cutin } = {}) {
    const state = structuredClone(before);
    const unit = uid => state.units.find(u => u.uid === uid);
    const effect = (u, cls, text = '', extra = {}) => u ? { uid: u.uid, x: u.x, y: u.y, cls, text, ...extra } : null;
    // 攻击者朝目标方向突进
    const lunge = (actor, target) => actor && target
        ? effect(actor, 'm-lunge', '', { lx: Math.sign(target.x - actor.x), ly: Math.sign(target.y - actor.y) })
        : effect(actor, 'm-acting');
    // 扣血 / 回复：血条从原值变化到新值，被击败的单位淡出
    const hpFx = (u, from) => ({ hpFrom: from, ko: from > 0 && u.hp <= 0 });
    // 临时HP记在状态上：按事件里的剩余量更新显示副本
    const setTemp = (u, amount) => {
        if (!u || amount == null) return;
        const st = (u.statuses ||= []).find(s => s.type === 'temp_hp');
        if (st) st.amount = amount;
        else if (amount > 0) u.statuses.push({ type: 'temp_hp', value: 0, turns: 1, amount });
        u.statuses = u.statuses.filter(s => s.type !== 'temp_hp' || s.amount > 0);
    };
    // 落脚效果：同步 HP、临时HP和状态
    const landFx = (u, fx) => {
        if (!u || !fx) return;
        u.hp = fx.hpAfter;
        setTemp(u, fx.tempAfter);
        for (const ef of fx.effects || []) {
            if (ef.failed || ef.heal != null || !ef.turns || ef.type === 'temp_hp') continue;
            u.statuses = (u.statuses || []).filter(s => s.type !== ef.type).concat({ type: ef.type, value: 0, turns: ef.turns });
        }
    };
    // 显示的伤害数字包括被临时HP抵消的部分
    const hpText = r => {
        const delta = r.hpAfter - r.hpBefore - (r.absorbed || 0);
        return delta ? `${delta > 0 ? '+' : '−'}${Math.abs(delta)}` : '';
    };
    // 换立绘、临时强化：先更新显示副本，再播放
    const transform = (u, e) => {
        if (e.cmd === 'skills') { const now = after.units.find(x => x.uid === u.uid); if (now) { u.skills = structuredClone(now.skills); if (now.locks) u.locks = structuredClone(now.locks); else delete u.locks; } return; }
        if (e.cmd === 'look') { if (e.skin) u.skin = e.skin; else delete u.skin; return; }
        const t = after.units.find(x => x.uid === u.uid)?.traits?.find(x => x.temp && x.name === e.label);
        u.maxHp = e.maxHp; u.hp = e.hpAfter;
        if (t) u.traits = [...(u.traits || []).filter(x => !x.temp || x.name !== t.name), structuredClone(t)];
    };
    const frame = (label, effects = [], area = [], duration = 1) => ({ battle: structuredClone(state), label, effects: effects.filter(Boolean), area, duration });
    function* hit(actorId, targetId, result, label) {
        const actor = unit(actorId), target = unit(targetId);
        if (!target || !result) return;
        yield frame(label, [lunge(actor, target), effect(target, 'm-impact')]);
        const from = target.hp;
        target.hp = result.hpAfter;
        setTemp(target, result.tempAfter);
        yield frame(label, [effect(target, result.reaction === 'defend' ? 'm-guard' : 'm-impact', result.hit === false || result.missed ? 'MISS' : hpText(result) || '−0', hpFx(target, from))]);
        const marks = [...(result.effects || []).filter(ef => !ef.failed).map(ef => ef.label), ...(result.drain ? ['韧性削减'] : [])];
        if (marks.length && target.hp > 0) yield frame(`${target.name}：${marks.join('、')}`, [effect(target, 'm-impact', marks[0])]);
    }
    // 技能 / 道具对各目标的结果：更新显示副本，返回要播放的效果
    function land(results) {
        const effects = [];
        for (const r of results) {
            const target = unit(r.target.uid);
            if (!target) continue;
            for (const ef of r.effects || []) {
                if (ef.type === 'recall' && ef.to) { target.x = ef.to.x; target.y = ef.to.y; }
                if (ef.type === 'refresh' && !ef.failed) { target.acted = false; target.moved = false; }
            }
            const from = target.hp;
            target.hp = r.hpAfter;
            setTemp(target, r.tempAfter);
            const gained = (r.effects || []).find(ef => ef.type === 'temp_hp' && ef.temp);
            if (gained) setTemp(target, gained.temp);
            const text = r.missed ? 'MISS' : hpText(r) || (gained ? `+${gained.temp} 临时` : r.damage != null ? '−0' : '效果');
            effects.push(effect(target, r.reaction === 'defend' ? 'm-guard' : 'm-impact', text, hpFx(target, from)));
        }
        return effects;
    }
    // 战争迷雾：攻击暴露双方位置（与引擎一致），我方看不到的行动只更新状态、不播放
    const reveal = (...us) => { if (state.fog?.enabled) us.forEach(u => { if (u) u.revealed = true; }); };
    for (const e of events.filter(Boolean)) {
        const actor = unit(e.actor?.uid);
        if (e.type === 'statusEnd' && e.tempLost) setTemp(actor, 0);
        if (e.type === 'statusEnd' && e.maxHp && actor) { actor.maxHp = e.maxHp; actor.hp = e.hpAfter; actor.traits = (actor.traits || []).filter(t => !t.temp || !e.effects.includes(t.name)); }
        if (e.type === 'plot' && actor && ['look', 'boost', 'skills'].includes(e.cmd)) transform(actor, e);
        if (e.fog) {
            if (e.type === 'plot' && actor) { if (e.cmd === 'side') { actor.side = e.to; Object.assign(actor, e.life); } if (e.cmd === 'retreat') actor.retreated = true; if (e.hpAfter != null) actor.hp = e.hpAfter; }
            if (e.type === 'look' && actor) actor.look = e.look;
            if (e.type === 'escape' && actor) actor.retreated = true;
            if (e.type === 'move' && actor) { actor.x = e.to.x; actor.y = e.to.y; actor.moved = true; if (e.terrainDamage) { actor.hp = e.terrainDamage.hpAfter; setTemp(actor, e.terrainDamage.tempAfter); } landFx(actor, e.terrainEffect); }
            if (['terrainDamage', 'terrainHeal', 'dot'].includes(e.type) && actor) { actor.hp = e.hpAfter; setTemp(actor, e.tempAfter); }
            if (e.type === 'skill') for (const r of e.results) {
                const t = unit(r.target.uid);
                if (!t) continue;
                t.hp = r.hpAfter; setTemp(t, r.tempAfter);
                for (const ef of r.effects || []) if (ef.type === 'temp_hp' && ef.temp) setTemp(t, ef.temp);
            }
            if (['skill', 'wait', 'stunned'].includes(e.type) && actor && !e.skill?.quick && !e.skill?.first) { actor.acted = !e.again; actor.moved = !e.again; }
            continue;
        }
        switch (e.type) {
            case 'move': {
                if (!actor) break;
                if (e.ambush) reveal(unit(e.ambush.uid));
                const path = e.path?.length ? e.path.slice(1) : [e.to];
                for (const point of path) {
                    actor.x = point.x; actor.y = point.y;
                    yield frame(`${actor.name} 移动`, [effect(actor, 'm-acting')], [], 0.65);
                }
                actor.moved = true;
                if (e.terrainDamage) yield* hit(null, actor.uid, e.terrainDamage, `${actor.name} 受到${e.terrain}伤害`);
                if (e.terrainEffect) {
                    landFx(actor, e.terrainEffect);
                    const labels = e.terrainEffect.effects.filter(ef => !ef.failed).map(ef => ef.heal ? `+${ef.heal}` : ef.type === 'temp_hp' ? `+${ef.temp} 临时` : ef.label);
                    yield frame(`${actor.name} 踏入${e.terrain}：${labels.join('、')}`, [effect(actor, 'm-acting', labels[0] || '效果')]);
                }
                break;
            }
            case 'attack':
                reveal(actor, unit(e.target.uid));
                if (e.firstStrike) yield* hit(e.target.uid, e.actor.uid, e.firstStrike, `${e.target.name} 先攻`);
                if (!e.cancelled) yield* hit(e.actor.uid, e.target.uid, e, `${e.actor.name} 攻击 ${e.target.name}${e.reaction === 'defend' ? '（防御）' : ''}`);
                if (e.counter) yield* hit(e.target.uid, e.actor.uid, e.counter, `${e.target.name} 反击`);
                if (actor) { actor.moved = !e.again; actor.acted = !e.again; }
                break;
            case 'skill': {
                if (e.skill.kind !== 'support' || e.skill.target === 'enemy') reveal(actor, ...e.results.filter(r => (r.target.side === 'enemy') !== (e.actor.side === 'enemy')).map(r => unit(r.target.uid)));
                // 有立绘的单位施放技能时插入特写，多停留一会儿
                const cast = frame(`${e.actor.name} 使用 ${e.skill.name}`, [effect(actor, 'm-acting')], e.area || []);
                yield cutin?.(e.actor.uid) ? { ...cast, cutin: { uid: e.actor.uid, text: e.skill.name }, duration: 4 } : cast;
                if (e.teleport && actor) {
                    actor.x = e.teleport.to.x; actor.y = e.teleport.to.y;
                    yield frame(`${e.actor.name} 传送`, [effect(actor, 'm-acting')]);
                }
                const effects = land(e.results);
                if (actor && !e.skill.quick && !e.skill.first) { actor.moved = !e.again; actor.acted = !e.again; }
                yield frame(`${e.skill.name} 命中${e.results.length}个目标`, effects, e.area || []);
                for (const r of e.results) {
                    if (r.counter) yield* hit(r.target.uid, e.actor.uid, r.counter, `${r.target.name} 反击`);
                }
                break;
            }
            case 'item':
                yield frame(`使用 ${e.item.name}`, [], e.area || [], 2);
                reveal(...e.results.filter(r => r.target.side === 'enemy').map(r => unit(r.target.uid)));
                yield frame(`使用 ${e.item.name}`, land(e.results), e.area || [], 2);
                break;
            case 'drop':
                yield frame(`${e.from.name} 掉落 ${e.items.map(i => `${i.icon} ${i.name}`).join('、')}`, [], [[e.from.x, e.from.y]], 2);
                break;
            case 'phase':
                state.phase = e.phase; state.turn = e.turn;
                for (const u of state.units) {
                    if (e.phase === 'player' || u.side === e.phase) { u.moved = false; u.acted = false; }
                    if (u.side === e.phase) u.revealed = false;
                }
                yield frame(`第 ${e.turn} 回合 · ${{ player: '我方', enemy: '敌方', ally: '友军' }[e.phase]}阶段`);
                break;
            case 'terrainDamage': case 'terrainHeal': case 'dot':
                if (actor) yield* hit(null, actor.uid, e, `${actor.name} ${e.type === 'terrainDamage' ? '受到地形伤害' : e.type === 'terrainHeal' ? '地形回复' : e.label || '持续效果'}`);
                break;
            case 'wait': case 'stunned':
                if (actor) { actor.moved = !e.again; actor.acted = !e.again; }
                yield frame(`${e.actor.name} ${e.type === 'wait' ? '待机' : '眩晕，无法行动'}`, [effect(actor, 'm-acting')]);
                break;
            case 'reinforce':
                for (const ref of e.units) {
                    const added = after.units.find(u => u.uid === ref.uid);
                    if (added && !unit(ref.uid)) state.units.push(structuredClone(added));
                }
                yield frame('增援进入战场', e.units.map(ref => effect(unit(ref.uid), 'm-acting')));
                break;
            case 'levelup':
                // 同一资料卡单位的所有棋子一起升级；数值以结算后的战场为准
                for (const u of state.units.filter(x => x.defId === e.actor.defId && !x.object)) {
                    u.maxHp += e.gain.hp;
                    if (u.hp > 0) u.hp += e.gain.hp;
                }
                if (actor?.hp > 0) yield frame(`${actor.name} 升到 Lv.${e.to}${e.learned ? `，${learnText(e.learned)}` : ''}`, [effect(actor, 'm-acting', `Lv.${e.to}`)], [], e.learned ? 4 : 2);
                break;
            case 'escape':
                if (!actor) break;
                yield frame(`${actor.name} 逃离了战场`, [effect(actor, 'm-acting', '逃脱', { ko: true })], [], 2);
                actor.retreated = true;
                break;
            case 'look':
                if (!actor) break;
                actor.look = e.look;
                yield frame(`${actor.name} 转身`, [effect(actor, 'm-acting')], [], 0.8);
                break;
            case 'story':
                yield { ...frame('剧情'), story: e };
                break;
            case 'plot':
                if (e.cmd === 'terrain') {
                    for (const p of e.tiles) state.tiles[p.y * state.w + p.x] = e.terrain;
                    yield frame(`${e.from}变成了${e.to}`, [], e.tiles.map(p => [p.x, p.y]), 2);
                    break;
                }
                if (!actor) break;
                if (e.cmd === 'side') { actor.side = e.to; Object.assign(actor, e.life); delete actor.look; yield frame(`${actor.name} 改变立场`, [effect(actor, 'm-acting', '倒戈')], [], 2); }
                else if (e.cmd === 'retreat') { yield frame(`${actor.name} 离开战场`, [effect(actor, 'm-acting', '离场', { ko: true })], [], 2); actor.retreated = true; }
                else if (e.cmd === 'look' || e.cmd === 'boost') {
                    const label = e.label || '恢复原样', f = frame(`${actor.name}：${label}`, [effect(actor, 'm-acting', label)], [], 2);
                    yield cutin?.(actor.uid) ? { ...f, cutin: { uid: actor.uid, text: label }, duration: 5 } : f;
                }
                else if (e.cmd === 'skills') yield frame(`${actor.name}：${kitEventText(e)}`, [effect(actor, 'm-acting', e.mode === 'add' ? '新技能' : e.mode === 'lock' ? '技能停用' : '技能恢复')], [], 3);
                else if (e.cmd === 'status') yield frame(`${actor.name}：${e.label}`, [effect(actor, 'm-acting', e.label)], [], 2);
                else {
                    const from = actor.hp;
                    actor.hp = e.hpAfter; setTemp(actor, e.tempAfter);
                    yield frame(`${actor.name} ${e.cmd === 'heal' ? '恢复' : '受伤'}`, [effect(actor, e.cmd === 'heal' ? 'm-acting' : 'm-impact', hpText(e), hpFx(actor, from))], [], 2);
                }
                break;
            case 'shift':
                state.mission = structuredClone(after.mission); state.primary = structuredClone(after.primary);
                for (const u of state.units) delete u.look;
                yield frame(e.story ? `任务改变：${MISSION_NAMES[e.to]}` : `${MISSION_NAMES[e.from]}失败！转为${MISSION_NAMES[e.to]}`, [], [], 3);
                break;
            case 'hold':
                state.hold = e.count;
                yield frame(`控制据点 ${e.count}/${e.need}`, [], (state.zone || []).map(p => [p.x, p.y]), 2);
                break;
            case 'result':
                state.result = e.result; state.resultReason = e.reason;
                yield frame(e.result === 'victory' ? '战斗胜利' : '战斗失败');
                break;
        }
    }
}

export async function playBattleEvents(app, battle, before, events) {
    const ui = app.bs;
    events = events.filter(Boolean);
    // 台词总是要播放；关闭动画时只播放台词
    if (app.settings.ui.animate === false) events = events.filter(e => e.type === 'story');
    if (!events.length) return;
    ui.skipPlayback = false;
    try {
        const cutin = uid => app.settings.ui.cutin !== false && !!portraitImg(battle.units.find(u => u.uid === uid) || {});
        for (const frame of actionFrames(before, battle, events, { cutin })) {
            if (getBattle() !== battle || app.bs !== ui || app.isOpen === false) break;
            if (ui.skipPlayback && !frame.story) continue;
            ui.busy = frame.label;
            ui.playback = { ...frame, source: battle };
            app.render();
            if (frame.story) { await storyDialog(app, battle, frame.story); continue; }
            const delay = Math.max(80, Math.min(1000, Number(app.settings.ui.actionDelay) || 260));
            await new Promise(resolve => setTimeout(resolve, delay * frame.duration));
        }
    } finally {
        ui.busy = null; ui.playback = null;
        if (app.bs === ui && getBattle() === battle) app.render();
    }
}
