// 把战斗事件 / 战场状态翻译成给 LLM 的文本
import { zoneText } from './zone.js';
import { gainText, learnText } from './growth.js';
import { kitEventText } from './kit.js';
import { headerFor } from './defaults.js';
import { gaugeNotes, specialWord } from './gauges.js';
import { sceneSections, sceneText, heroView, focusNote, duelNote, clashNote, isClash } from './scene.js';
import { isPreMove, SIDE_NAMES, MISSION_NAMES, missionOf, guardTargets, enemyKeyTargets, nextWaveTurn, effectLabel, defendLossLimit, matchupLabel, escapeState, LOOK_NAMES, escorts, runners, escapedRunners, pointStates, holdNeed, visibleTo, hunting } from './engine.js';

const pos = p => `(${p.x + 1},${p.y + 1})`;
const KIND = { physical: '物理', magical: '魔法', support: '辅助', heal: '治疗' };

export function who(r) {
    // 附带故事中的名字或世界书关键词，让 LLM 对上号，也方便触发世界书条目
    const alias = r.alias || r.wbKey;
    return alias && alias !== r.name ? `${r.name}〈${alias}〉` : r.name;
}

function hpChange(r) {
    // 临时HP先承受伤害：写明抵消了多少、还剩多少
    const temp = r.absorbed > 0 ? `，临时HP抵消 ${r.absorbed}${r.tempAfter ? `、剩 ${r.tempAfter}` : '、已耗尽'}` : '';
    return `HP ${r.hpBefore}→${r.hpAfter}${temp}`;
}

/** 技能或地形施加的效果，逐条写成短句 */
function effectBits(effects) {
    const bits = [];
    for (const ef of effects || []) {
        if (ef.heal != null) continue;
        if (ef.type === 'cleanse') bits.push(ef.removed?.length ? `被驱散了${ef.removed.map(x => `【${x}】`).join('')}` : '被净化（没有减益）');
        else if (ef.type === 'cover_area') bits.push(`由${ef.holder}以自身为中心展开【${ef.label}】，${ef.holder}周围${ef.value}格内的友军受到的单体攻击都由${ef.holder}承受（${ef.turns} 回合）`);
        else if (ef.type === 'refresh') bits.push(ef.failed ? `额外行动无效（${ef.failed}）` : ef.now ? '立即获得再次行动的机会' : '获得额外行动，本回合可以多行动一次');
        else if (ef.type === 'recall') bits.push(ef.failed ? `召回无效（${ef.failed}）` : `被召回到 ${pos(ef.to)}${ef.terrain}${ef.terrainDamage ? `，${formatEvent(ef.terrainDamage).replace(/。$/, '')}` : ''}${ef.terrainEffect ? `，${formatEvent(ef.terrainEffect).replace(/。$/, '')}` : ''}`);
        else if (ef.type === 'temp_hp') bits.push(ef.failed ? `临时HP无效（${ef.failed}）` : `获得 ${ef.temp} 点临时HP（${ef.turns} 回合后消失${ef.tempBefore >= ef.temp && ef.tempBefore ? '，原有的临时HP更多，只刷新时间' : ''}）`);
        else bits.push(`${ef.debuff ? '陷入' : '获得'}【${ef.label}】（${ef.turns} 回合）`);
    }
    return bits;
}

/** 克制效果的后果：削减韧性、来不及反击、破防解除 */
const edgeBits = r => [...(r.drain ? [`韧性被削减 ${r.drain[0]}→${r.drain[1]}`] : []), ...(r.disarmed ? ['来不及反击'] : []), ...(r.recovered ? ['【破防】解除'] : [])];

/** 事件属于哪个描写类别 */
export function eventCategory(e) {
    switch (e.type) {
        case 'move': case 'wait': case 'fogActivity': case 'look': return 'move';
        case 'attack': return 'attack';
        case 'skill': case 'item': return 'skill';
        case 'phase': case 'terrainHeal': case 'terrainDamage': case 'mission': case 'hold': return 'turn';
        case 'reinforce': return 'reinforce';
        case 'dot': case 'statusEnd': case 'stunned': case 'terrainEffect': return 'status';
        case 'llm': return 'llm';
        case 'result': return 'result';
        default: return 'other';
    }
}

/** 是否按设置需要描写该事件 */
export function shouldNarrate(e, n) {
    if (e.type === 'result' || e.type === 'mission' || e.type === 'rewind' || e.type === 'escape' || ['shift', 'story', 'plot'].includes(e.type)) return true;
    const side = e.actor?.side;
    if (e.type !== 'reinforce' && side === 'enemy' && !n.enemy) return false;
    if (e.type !== 'reinforce' && side === 'ally' && !n.ally) return false;
    if (e.type === 'phase' && e.phase === 'enemy' && !n.enemy) return false;
    if (e.type === 'phase' && e.phase === 'ally' && !n.ally) return false;
    const cat = eventCategory(e);
    return n[cat] !== false;
}

/** 剧情的台词、旁白与提示，逐条列出 */
export const storyLines = e => e.parts.map(p => p.note ? `（剧情提示：${p.text}）` : p.who ? `${p.who.name}：“${p.text}”` : `旁白：${p.text}`);

export function formatEvent(e) {
    const text = formatEventBody(e);
    // LLM 指挥官给出的意图
    return e.intent && text ? text.replace(/。?$/, `（意图：${e.intent}）。`) : text;
}

function formatLlm(e) {
    const why = e.reason ? `——${e.reason}` : '';
    const a = e.actor ? who(e.actor) : '';
    switch (e.cmd) {
        case 'damage': return `【剧情】${a} 受到 ${e.amount} 点伤害（${hpChange(e)}）${e.killed ? '，倒下了' : ''}${e.note || ''}${why}`;
        case 'heal': return `【剧情】${a} 恢复了 ${e.amount} 点生命（${hpChange(e)}）${why}`;
        case 'status': return e.removed
            ? `【剧情】${a} 身上的减益被驱散${e.removed.length ? `：${e.removed.map(x => `【${x}】`).join('')}` : ''}${why}`
            : `【剧情】${a} ${e.debuff ? '陷入' : '获得'}【${e.label}】（${e.turns} 回合）${why}`;
        case 'unstatus': return `【剧情】${a} 身上的${e.removed.map(x => `【${x}】`).join('')}被解除${why}`;
        case 'move': return `【剧情】${a} 从 ${pos(e.from)} 移动到 ${pos(e.to)}${e.terrain}${why}`;
        case 'retreat': return `【剧情】${a} 撤离了战场${why}`;
        case 'spawn': return `【剧情】${a} 出现在 ${pos(e.at)}${e.terrain}${why}`;
        case 'side': return `【剧情】${a} 改变立场，从${SIDE_NAMES[e.from]}变为${SIDE_NAMES[e.to]}${why}`;
        case 'terrain': return `【剧情】${pos(e.at)}${e.tiles?.length > 1 ? `等 ${e.tiles.length} 格` : ''} 的${e.from}变成了${e.to}${why}`;
        case 'look': return `【剧情】${a} ${e.label ? `的模样变成了「${e.label}」` : '恢复了平时的模样'}${why}`;
        case 'boost': return `【剧情】${a} 获得临时强化【${e.label}】${e.summary ? `（${e.summary}${e.turns ? `，持续 ${e.turns} 回合` : ''}）` : ''}${e.desc ? `：${e.desc}` : ''}${why}`;
        case 'skills': return `【剧情】${a} ${kitEventText(e)}${e.reason ? `（${e.reason}）` : ''}${why}`;
        case 'end': return `【剧情】战斗结束：${e.result === 'victory' ? '我方胜利' : '我方战败'}${why}`;
        default: return `【剧情】${e.raw || ''}`;
    }
}

function formatEventBody(e) {
    switch (e.type) {
        case 'llm':
            return formatLlm(e);
        case 'move': {
            const ambush = e.ambush ? `途中在迷雾里撞上埋伏的 ${who(e.ambush)}，被迫停下。` : '';
            if (e.ambush && e.from.x === e.to.x && e.from.y === e.to.y) return `${who(e.actor)} 刚要从 ${pos(e.from)}${e.fromTerrain} 出发，就在迷雾里撞上埋伏的 ${who(e.ambush)}，被迫停下。`;
            const land = `${e.terrainDamage ? formatEvent(e.terrainDamage) : ''}${e.terrainEffect ? formatEvent(e.terrainEffect) : ''}`;
            if (e.fogIn) return `${who(e.actor)} 从迷雾中现身，出现在 ${pos(e.to)}${e.terrain}。${land}`;
            if (e.fogOut) return `${who(e.actor)} 从 ${pos(e.from)}${e.fromTerrain} 离开，消失在迷雾中。`;
            return `${who(e.actor)} 从 ${pos(e.from)}${e.fromTerrain} 移动到 ${pos(e.to)}${e.terrain}。${ambush}${land}`;
        }
        case 'fogActivity':
            return '迷雾中传来敌军活动的动静，但看不清具体动向。';
        case 'manual':
            return `【手动修改】${e.text}`;
        case 'growth':
            return `【剧情成长】${e.text}`;
        case 'levelup': {
            const gain = gainText(e.gain);
            return `${who(e.actor)} 升级了：Lv.${e.from} → Lv.${e.to}${gain ? `，${gain}` : ''}${e.learned ? `，${learnText(e.learned)}` : ''}。`;
        }
        case 'rewind':
            return e.restore
                ? `【战斗回溯】战场恢复到回溯前的进度（第 ${e.toTurn} 回合），之后的战况以当前战场为准。`
                : `【战斗回溯】战场回到第 ${e.toTurn} 回合我方阶段开始时的状态（原进度为第 ${e.fromTurn} 回合），之后的战况以当前战场为准。`;
        case 'terrainEffect': {
            const heal = e.effects.reduce((n, ef) => n + (ef.heal || 0), 0);
            const bits = [...(heal ? [`恢复 ${heal} 点生命（${hpChange(e)}）`] : []), ...effectBits(e.effects)];
            return bits.length ? `${who(e.actor)} 踏入${e.terrain}，${bits.join('，')}。` : '';
        }
        case 'terrainDamage':
            return `${who(e.actor)} ${e.timing === 'turn' ? '回合开始时' : '落脚时'}受到${e.terrain}伤害，损失 ${e.damage} 点生命（${hpChange(e)}）${e.killed ? '，被击败' : ''}。`;
        case 'wait':
            return `${who(e.actor)} 在${e.terrain}原地待命。`;
        case 'attack': {
            let lead = '';
            if (e.reaction === 'defend') lead = `${who(e.target)}选择防御，放弃反击并减轻伤害。`;
            if (e.exhausted) lead = `${who(e.target)}韧性耗尽，无法防御或反击，只能硬接这一击。`;
            if (e.endured) lead = `${who(e.target)}没有防御或反击，选择硬接这一击（保留韧性）。`;
            if (e.sealed) lead = `${who(e.target)}的防御被封印，只能硬接这一击。`;
            if (e.firstStrike) {
                const f = e.firstStrike;
                lead = `${who(e.actor)} 使用后手武器，${who(e.target)}先攻${f.hit === false ? '但未命中' : `造成 ${f.damage} 点伤害（${e.actor.name} ${hpChange(f)}）`}。`;
                if (e.cancelled) return `${lead}${e.actor.name}被击败，未能发动攻击。`;
            }
            // hit 为 false 表示未命中（旧版事件没有该字段，视为命中）
            let s = e.coveredFor
                // 援护：攻击对象是被援护者，实际承受的是援护者
                ? `${who(e.actor)} 对 ${who(e.coveredFor)} 发动${KIND[e.atkType]}普通攻击，${who(e.target)} 挺身援护，${e.hit === false ? `攻击被 ${e.target.name} 闪开了（未命中）` : `替其承受了 ${e.damage} 点伤害（${e.target.name} ${hpChange(e)}）`}`
                : e.hit === false
                ? `${who(e.actor)} 对 ${who(e.target)} 发动${KIND[e.atkType]}普通攻击，但被 ${e.target.name} 闪避了（未命中）`
                : `${who(e.actor)} 对 ${who(e.target)} 发动${KIND[e.atkType]}普通攻击，造成 ${e.damage} 点伤害（${e.target.name} ${hpChange(e)}）`;
            if (e.matchup) s += `（兵种${e.matchup.dmg >= 100 ? '克制' : '劣势'}：${matchupLabel(e.matchup)}）`;
            if (e.killed) s += `，${e.target.name} 被击败`;
            const after = [...effectBits(e.effects), ...edgeBits(e)];
            if (after.length) s += `，${e.target.name} ${after.join('，')}`;
            if (e.counter) {
                s += e.counter.hit === false
                    ? `；${e.target.name} 反击，但被 ${e.actor.name} 躲开了（未命中）`
                    : `；${e.target.name} 反击，造成 ${e.counter.damage} 点${KIND[e.counter.atkType]}伤害（${e.actor.name} ${hpChange(e.counter)}）`;
                if (e.counter.killed) s += `，${e.actor.name} 被击败`;
            }
            const back = e.counter || e.firstStrike, hurt = back ? [...effectBits(back.effects), ...edgeBits(back)] : [];
            if (hurt.length) s += `；${e.actor.name} ${hurt.join('，')}`;
            return lead + s + '。';
        }
        case 'skill': {
            const parts = e.results.map(r => {
                const counter = r.counter ? r.counter.hit === false ? '；反击未命中' : `；反击造成 ${r.counter.damage} 点伤害（${e.actor.name} ${hpChange(r.counter)}）${r.counter.killed ? '，施法者被击败' : ''}${[...effectBits(r.counter.effects), ...edgeBits(r.counter)].map(x => `，施法者${x}`).join('')}` : '';
                const guard = r.coveredFor ? `挺身援护${r.coveredFor.name}，` : '';
                if (r.missed) return `${who(r.target)} ${guard}闪避了（未命中）${edgeBits(r).map(x => `，${x}`).join('')}${counter}`;
                const bits = [];
                if (r.coveredFor) bits.push(`挺身援护${r.coveredFor.name}`);
                if (r.exhausted) bits.push('韧性耗尽，无法防御');
                if (r.endured) bits.push('选择硬接（保留韧性）');
                if (r.sealed) bits.push('防御被封印，只能硬接');
                if (r.reaction === 'defend') bits.push('选择防御');
                if (r.damage != null) bits.push(`受到 ${r.damage} 点伤害${r.matchup ? `（兵种${r.matchup.dmg >= 100 ? '克制' : '劣势'}：${matchupLabel(r.matchup)}）` : ''}`);
                if (r.heal != null) bits.push(`恢复 ${r.heal} 点生命`);
                bits.push(...effectBits(r.effects), ...edgeBits(r), ...gaugeBits(r));
                const hp = r.hpBefore !== r.hpAfter || r.absorbed > 0 ? `（${hpChange(r)}）` : '';
                if (e.teleport && !bits.length && !hp) return ''; // 纯传送：只描述位移
                return `${who(r.target)} ${bits.join('，') || '不受影响'}${hp}${r.killed ? '，被击败' : ''}${counter}`;
            }).filter(Boolean);
            if (e.teleport) {
                const t = e.teleport;
                parts.unshift(`从 ${pos(t.from)} 瞬间传送到 ${pos(t.to)}${t.terrain}${t.terrainDamage ? `，${formatEvent(t.terrainDamage).replace(/。$/, '')}` : ''}${t.terrainEffect ? `，${formatEvent(t.terrainEffect).replace(/。$/, '')}` : ''}`);
            }
            const desc = e.skill.desc ? `（${e.skill.desc}）` : '';
            const mode = e.skill.attackMode === 'mapLine' ? 'MAP直线' : e.skill.attackMode === 'mapArea' ? 'MAP范围' : '';
            const sp = e.skill.special;
            const quick = `${sp ? `（特殊行动：${sp.owner.name}的${specialWord(sp)}${sp.after ? `，之后${sp.name} ${sp.after > 0 ? '+' : ''}${sp.after}` : ''}）` : ''}${e.skill.unitType ? `（按${e.skill.unitType}计算克制）` : ''}${e.skill.noCounter ? '（无法被反击）' : ''}${e.skill.quick ? '（速攻，不消耗行动）' : ''}${e.skill.first ? '（移动前释放，之后仍可移动）' : ''}${e.skill.cost ? `（消耗${e.skill.cost.name} ${e.skill.cost.amount}，剩 ${e.skill.cost.left}/${e.skill.cost.max}）` : ''}`;
            return `${who(e.actor)} 释放${mode}${KIND[e.skill.kind]}技能【${e.skill.name}】${desc}${quick}：${parts.join('；') || '范围内没有目标'}。`;
        }
        case 'item': {
            const parts = e.results.map(r => {
                const bits = [];
                if (r.damage != null) bits.push(`受到 ${r.damage} 点伤害`);
                if (r.heal != null) bits.push(`恢复 ${r.heal} 点生命`);
                bits.push(...effectBits(r.effects), ...gaugeBits(r));
                return `${who(r.target)} ${bits.join('，') || '不受影响'}${r.hpBefore !== r.hpAfter || r.absorbed > 0 ? `（${hpChange(r)}）` : ''}${r.killed ? '，被击败' : ''}`;
            });
            return `我方使用道具【${e.item.name}】${e.item.desc ? `（${e.item.desc}）` : ''}${e.item.target === 'tile' ? `，目标 ${pos(e.at)}` : ''}：${parts.join('；') || '范围内没有目标'}。`;
        }
        case 'drop':
            return `${who(e.from)} 掉落了${e.items.map(i => `【${i.name}】`).join('')}，归我方所有。`;
        case 'dot':
            return e.effect === 'poison'
                ? `${who(e.actor)} 受到毒素侵蚀，损失 ${e.hpBefore - e.hpAfter + (e.absorbed || 0)} 点生命（${hpChange(e)}）。`
                : `${who(e.actor)} 在【${e.label}】效果下恢复了 ${e.hpAfter - e.hpBefore} 点生命（${hpChange(e)}）。`;
        case 'stunned':
            return `${who(e.actor)} 处于眩晕状态，无法行动。`;
        case 'statusEnd':
            return `${who(e.actor)} 身上的${e.effects.map(x => `【${x}】`).join('')}效果结束了${e.tempLost ? `，剩下的 ${e.tempLost} 点临时HP随之消失` : ''}。`;
        case 'phase':
            return e.phase === 'player' ? `—— 第 ${e.turn} 回合 · 我方阶段开始 ——` : `—— 第 ${e.turn} 回合 · ${SIDE_NAMES[e.phase]}阶段 ——`;
        case 'terrainHeal':
            return `${who(e.actor)} 借助${e.terrain}恢复了 ${e.heal} 点生命（${hpChange(e)}）。`;
        case 'reinforce': {
            const where = `${pos(e.at)}${e.terrain}`;
            if (!e.units.length) return `${SIDE_NAMES[e.side]}的增援（${e.actor.name}）试图从 ${where} 赶到，但道路被堵住了。`;
            return `${SIDE_NAMES[e.side]}增援从 ${where} 出现：${e.units.map(who).join('、')}${e.units.length < e.wanted ? `（另有 ${e.wanted - e.units.length} 名被地形堵住）` : ''}。`;
        }
        case 'escape':
            return `${who(e.actor)} 从 ${pos(e.at)}${e.terrain} 逃离了战场！`;
        case 'hold':
            return `我方控制着${e.points > 1 ? `全部 ${e.points} 处` : ''}据点（累计 ${e.count}/${e.need} 回合）。`;
        case 'look':
            return `${who(e.actor)} 转身面向${LOOK_NAMES[e.look]}。`;
        case 'plot':
            return `${formatLlm(e)}。`;
        case 'story':
            return `【剧情】${e.title ? `${e.title}：` : ''}${storyLines(e).join(' ')}`;
        case 'shift':
            if (e.story) return `！任务改变：${missionBrief({ type: e.to, turns: e.turns })}！`;
            return `！${MISSION_NAMES[e.from]}失败：${e.reason}。战斗还没有结束，转入次要目标：${missionBrief({ type: e.to, turns: e.turns })}！${e.hunt ? `${HUNT_TEXT}。` : ''}`;
        case 'mission':
            return `任务：${e.text}`;
        case 'result':
            return e.result === 'victory'
                ? `★ 战斗结束：我方胜利！${e.reason || '所有敌人都被击败了'}。`
                : `✖ 战斗结束：我方战败……${e.reason || ''}。`;
        default:
            return '';
    }
}

/** 一句话简述（用于“无需描写”的背景信息） */
function briefEvent(e) {
    if (e.type === 'phase') return '';
    return formatEvent(e).replace(/（[^）]*）/g, '');
}

/**
 * 组装发送给 LLM 的用户消息。
 * narration.style 为 detail 时逐条列出全部行动；否则只列重点、合并其余经过（见 scene.js）
 * @param {object} battle
 * @param {object[]} events 待发送事件
 * @param {object} settings 插件设置
 * @param {string} note 用户补充说明
 * @param {{force?: (e: object) => boolean, background?: (e: object) => boolean}} opts
 *   force：无视描写设置、必须描写的事件（如用户点了「生成描写」的交战）；
 *   （标有 described 的事件已经用「战斗表现」单独描写过，只列出来提醒 LLM 不要重写）
 *   background：只作为背景信息一句带过的事件（即使关闭了「简要告知」也会附上）
 */
export function composeMessage(battle, events, settings, note = '', { force, background } = {}) {
    const n = settings.narration;
    const all = events, done = events.filter(e => e.described && !e.fog);
    const story = events.filter(e => e.type === 'story' && !e.described);
    events = events.filter(e => !e.described && e.type !== 'story');
    const scene = n.style !== 'detail';
    const hero = scene ? null : heroView(battle, events, n);
    const OTHER = ['attack', 'skill', 'item', 'move', 'wait', 'levelup', 'terrainDamage', 'terrainEffect', 'terrainHeal', 'dot', 'stunned', 'statusEnd'];
    const narrate = [], brief = [];
    // 战争迷雾中我方看不到的行动不告诉 LLM
    if (!scene) for (const e of events.filter(e => !e.fog)) {
        const bg = !force?.(e) && background?.(e);
        const aside = !force?.(e) && hero && OTHER.includes(e.type) && !hero.has(e); // 聚焦主角：其他角色的行动只作背景
        if (!bg && !aside && (force?.(e) || shouldNarrate(e, n))) narrate.push(formatEvent(e));
        else if (n.brief || bg) {
            const s = briefEvent(e);
            if (s) brief.push(s);
        }
    }
    const lines = [];
    const header = headerFor(settings);
    if (header) lines.push(header);
    const first = Math.min(battle.turn, ...(events.length ? events : all).map(e => e.turn || battle.turn));
    lines.push(`〔战场：${battle.mapName}｜${first < battle.turn ? `第 ${first}–${battle.turn} 回合` : `第 ${battle.turn} 回合`}〕`);
    if (narrate.length) {
        lines.push('', '【需要描写的行动】');
        narrate.forEach(s => lines.push(s.startsWith('——') ? s : `· ${s}`));
    }
    if (brief.length) {
        lines.push('', '【背景信息（无需详细描写，一笔带过或略过即可）】');
        brief.forEach(s => lines.push(`· ${s}`));
    }
    const body = scene ? sceneSections(battle, events, settings, { force, background, done }) : [];
    lines.push(...body);
    // 台词和旁白已经在战场上播放过：只让 LLM 知道说过什么；提示玩家看不到，另列
    const played = story.map(e => ({ ...e, parts: e.parts.filter(p => !p.note) })).filter(e => e.parts.length);
    const hints = story.flatMap(e => e.parts.filter(p => p.note));
    if (played.length) {
        lines.push('', '【已经播放过的剧情对话（玩家刚在战场上逐句看过，只供了解前情；不要复述、改写或概括这些台词与旁白，也不要让角色把同样的话再说一遍，直接写对话以外的内容；人物的态度与情绪须与之相符）】');
        for (const e of played) { if (e.title) lines.push(`〈${e.title}〉`); lines.push(...storyLines(e).map(s => `· ${s}`)); }
    }
    if (hints.length) lines.push('', '【剧情提示（玩家没有看到，只用来把握写法，不要照抄）】', ...hints.map(p => `· ${p.text}`));
    if (!narrate.length && !brief.length && !body.length && !hints.length) {
        lines.push('', '（本次战场变化无需描写，请继续推进剧情。）');
    }
    const written = done.filter(isClash).map(e => scene ? sceneText(battle, e) : briefEvent(e)).filter(Boolean);
    if (written.length) lines.push('', '【已经描写过的交战（之前的回复里写过，不要重写，直接跳过或一句承接）】', ...written.map(s => `· ${s}`));
    const view = narrate.length || brief.length || body.length ? focusNote(battle, events, n) : '';
    if (view) lines.push('', '【叙述聚焦】', view);
    const clash = clashNote(battle, events, n, { force, background });
    if (clash.length) lines.push('', '【应对与受击】', ...clash.map(s => `· ${s}`));
    const duel = duelNote(battle, events, n, { force, background });
    if (duel) lines.push('', '【交战写法】', duel);
    if (battle.rewardNote && events.some(e => e.type === 'result' && e.result === 'victory')) {
        lines.push('', '【通过奖励（战后自然地写出如何得到，不要写成系统提示）】', battle.rewardNote);
    }
    const gauges = gaugeNotes(battle);
    if (gauges.length) lines.push('', '【角色状态（上述行动结束后的情况，已经发生的技能照常成立；描写须与此相符，不要写出数值）】', ...gauges.map(s => `· ${s}`));
    if (note && note.trim()) {
        lines.push('', '【用户补充要求】', note.trim());
    }
    return lines.join('\n');
}

const GOALS = { annihilate: '击败所有敌人', defend: '守住关键目标', assault: '摧毁敌方关键目标', escape: '突围到目标区域', escort: '护送关键角色到目标区域', capture: '占领据点', chase: '在目标逃走前击败他' };

/** 潜入失败后敌人持续追踪 */
const HUNT_TEXT = '警报已经响起，敌人知道我方的位置，会一直追击';

/** 次要目标的简短说明 */
export const missionBrief = m => `${MISSION_NAMES[m.type]}（${GOALS[m.type]}${Number(m.turns) ? `，${m.type === 'defend' ? '坚守' : '限'} ${m.turns} 回合` : ''}）`;

export function missionText(battle) {
    const next = battle.mission?.fallback, was = battle.primary;
    return `${was ? `次要目标（${MISSION_NAMES[was.type]}已失败：${was.reason}）· ` : ''}${missionBody(battle)}${hunting(battle) ? `${HUNT_TEXT}。` : ''}${next ? `失败时不会立刻战败，转入次要目标：${missionBrief(next)}。` : ''}`;
}

/** 任务说明，例如“守城战：保护「城门」，坚守到第 5 回合结束（还剩 3 回合）” */
function missionBody(battle) {
    const m = missionOf(battle);
    const n = Number(m.turns) || 0;
    const names = list => list.map(u => `「${u.name}」${u.hp > 0 ? '' : '（已摧毁）'}`).join('');
    const left = n ? `（还剩 ${Math.max(0, n - battle.turn + 1)} 回合）` : '';
    switch (m.type) {
        case 'defend': {
            const guards = guardTargets(battle);
            const limit = defendLossLimit(battle);
            const lost = guards.filter(u => u.hp <= 0).length;
            const rule = guards.length <= 1 ? '，保护它不被摧毁'
                : limit === 1 ? '，任意一个被摧毁即失败'
                : `，${limit >= guards.length ? '全部' : ` ${limit} 个`}被摧毁才算失败（已摧毁 ${lost}/${guards.length}）`;
            return `${MISSION_NAMES.defend}：敌人会直奔${names(guards) || '守卫目标'}${rule}${n ? `，坚守到第 ${n} 回合结束${left}` : '，并击退所有敌人'}。`;
        }
        case 'assault':
            return `${MISSION_NAMES.assault}：破坏敌方关键目标${names(enemyKeyTargets(battle))}${n ? `，需在第 ${n} 回合结束前完成${left}` : ''}。`;
        case 'stealth':
        case 'escape': {
            const { here, mine, need, all, keys } = escapeState(battle);
            const goal = all ? `全员抵达（${here.length}/${mine.length}）` : `至少 ${need} 名我方角色抵达（${here.length}/${need}）`;
            return `${MISSION_NAMES[m.type]}：${m.type === 'stealth' ? '不被发现，' : ''}${goal}目标区域${zoneText(battle.zone)}即可胜利，${m.type === 'stealth' ? '停在敌人面前的警戒范围里、或攻击敌人却没能击倒就会被发现' : '不必击败所有敌人'}${keys.length ? `；${names(keys)}必须抵达，倒下即失败` : ''}${n ? `；需在第 ${n} 回合结束前完成${left}` : ''}。`;
        }
        case 'escort': {
            const list = escorts(battle), limit = defendLossLimit(battle);
            return `${MISSION_NAMES.escort}：护送${list.map(u => `「${u.name}」${u.hp > 0 ? '' : '（已倒下）'}`).join('')}到目标区域${zoneText(battle.zone)}。${list.some(u => u.side === 'ally') ? '友军会自己前进，' : ''}${limit > 1 ? `倒下 ${limit} 人才算失败` : '倒下即失败'}${n ? `；需在第 ${n} 回合结束前完成${left}` : ''}。`;
        }
        case 'capture': {
            const points = pointStates(battle), seen = p => p.units.filter(u => visibleTo(battle, 'P', u));
            const held = points.filter(p => seen(p).some(u => u.side !== 'enemy') && !seen(p).some(u => u.side === 'enemy')).length;
            return `${MISSION_NAMES.capture}：占住${points.length > 1 ? `全部 ${points.length} 处` : ''}据点${zoneText(battle.zone)}，回合结束时有我方或友军在内、没有敌人才算控制。累计控制 ${holdNeed(battle)} 回合即可胜利（已累计 ${battle.hold || 0} 回合，现在控制 ${held}/${points.length} 处）${n ? `；需在第 ${n} 回合结束前完成${left}` : ''}。`;
        }
        case 'chase': {
            const list = runners(battle), gone = escapedRunners(battle), limit = defendLossLimit(battle);
            return `${MISSION_NAMES.chase}：在${list.map(u => `「${u.name}」${gone.includes(u) ? '（已逃脱）' : u.hp > 0 ? '' : '（已击败）'}`).join('')}逃到目标区域${zoneText(battle.zone)}之前击败${list.length > 1 ? '他们' : '目标'}，其他敌人不必理会；${limit > 1 ? `逃脱 ${limit} 名才算失败` : '逃脱即失败'}${n ? `；需在第 ${n} 回合结束前完成${left}` : ''}。`;
        }
        default:
            return `${MISSION_NAMES.annihilate}：击败所有敌人${n ? `，需在第 ${n} 回合结束前完成${left}` : ''}。`;
    }
}

/** 已知的后续增援 */
export function upcomingWaves(battle) {
    return (battle.reinforcements || []).map(w => {
        const t = nextWaveTurn(battle, w);
        if (t == null) return '';
        const name = battle.unitDefs?.[w.unitId]?.name || '?';
        return `第 ${t} 回合 ${SIDE_NAMES[w.side]}${name}${w.level ? ` Lv.${w.level}` : ''}×${Math.max(1, Number(w.count) || 1)} 于${pos(w)}`;
    }).filter(Boolean).join('；');
}

const TARGET_NAMES = { ally: '友方', enemy: '敌方', self: '自身', tile: '传送自身到空地' };

const gaugeBits = r => (r.gauges || []).map(g => `${g.name} ${g.from}→${g.to}/${g.max}`);

/** types：兵种列表或战场的 unitTypes，用来写出技能指定的兵种。技能的一行说明，例如「辅助·友方 射程0-2 范围1 冷却3回合｜防御力上升30%（2回合）」 */
export function skillSummary(sk, types = null) {
    const side = sk.kind === 'support' ? (sk.target || 'ally') : 'enemy';
    const parts = [sk.kind === 'support' ? `辅助·${TARGET_NAMES[side]}` : `${KIND[sk.kind]} ${sk.power}%`];
    if (side !== 'self' && sk.attackMode !== 'mapLine') parts.push(`射程${sk.rangeMin}-${sk.rangeMax}`);
    if (side !== 'self' && Number(sk.radius) && !['mapLine', 'mapArea'].includes(sk.attackMode)) parts.push(`范围${sk.radius}`);
    if (sk.kind === 'support' && sk.quick) parts.push('速攻（不消耗行动，每回合一次）');
    if (isPreMove(sk)) parts.push('移动前可用（用完还能移动）');
    if (Number(sk.cooldown) > 1) parts.push(`冷却${sk.cooldown}回合`);
    const type = sk.typeId && (Array.isArray(types) ? types.find(t => t.id === sk.typeId) : types?.[sk.typeId]);
    if (type) parts.push(`按${type.name}计算克制`);
    if (sk.antiAir && side === 'enemy') parts.push('可对空');
    if (side === 'enemy' && sk.sureHit) parts.push('必中');
    else if (side === 'enemy' && Number(sk.hitMod)) parts.push(`命中${sk.hitMod > 0 ? '+' : ''}${sk.hitMod}%`);
    if (sk.noCounter) parts.push('无法被反击');
    if (sk.uses) parts.push(`剩余${sk.usesLeft ?? sk.uses}/${sk.uses}次`);
    const fx = (sk.effects || []).map(e => {
        const label = effectLabel(e);
        return e.type === 'heal' ? `恢复HP（MATK×${e.value}%）` : e.type === 'heal_pct' ? `恢复HP（最大HP×${e.value}%）` : e.turns && !['cleanse'].includes(e.type) ? `${label}（${e.turns}回合）` : label;
    });
    for (const c of sk.gauges || []) if (c.name && c.value) fx.push(`${c.name} ${c.value > 0 ? '+' : ''}${c.value}`);
    const map = sk.attackMode === 'mapLine' ? `MAP直线${sk.lineLength || 3}格，不反击` : sk.attackMode === 'mapArea' ? `MAP范围半径${Math.max(1, sk.radius || 1)}格，不反击` : '';
    if (map) parts.push(map, sk.mapTargets === 'enemy' ? '仅敌方' : '敌我全部（不伤害自己）');
    return parts.join(' ') + (fx.length ? `｜${fx.join('、')}` : '');
}
