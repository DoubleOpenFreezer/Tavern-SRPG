// 场景式描写：从一批战斗事件里挑出重点、合并琐碎经过，并判断现在是不是值得描写的时机
import { MISSION_NAMES, missionOf, enemyKeyTargets, guardTargets, alive, visibleTo, fogOn, SIDE_NAMES, ref } from './engine.js';
import { formatEvent, missionText, missionBrief, shouldNarrate, who } from './narrator.js';
import { specialWord } from './gauges.js';
import { learnText } from './growth.js';
import { kitEventText } from './kit.js';

export const LENGTHS = {
    free: ['不要求（由预设决定，推荐）', ''],
    short: ['简短（约 150–250 字）', '150–250 字'],
    medium: ['适中（约 300–500 字）', '300–500 字'],
    long: ['细致（约 600–900 字）', '600–900 字'],
};

export const FOCUSES = {
    hero: '聚焦主角：尽量不写其他角色',
    balanced: '均衡：谁的行动重要就写谁',
    global: '聚焦全局：兼顾各处战况',
};

const MAX_FOCUS = 3;
const MAX_GLOBAL = 5;
const DANGER = 0.3; // HP 低于三成视为重伤
const HEAVY = 0.4; // 一击打掉四成视为重击
const DEFAULT_QUIET = 3;

// ---------------------------------------------------------------- 数字 → 伤势

const unitOf = (b, r) => b.units?.find(u => u.uid === r?.uid);
/** 单位已不在场上时，用当时的 HP 估算 */
const maxHpOf = (b, r, hit) => Math.max(1, unitOf(b, r)?.maxHp || 0, hit?.hpBefore || 0, hit?.hpAfter || 0);

function condition(ratio, object) {
    if (object) return ratio <= DANGER ? '摇摇欲坠' : ratio <= 0.6 ? '破损明显' : '仍然稳固';
    return ratio <= 0.15 ? '濒临倒下' : ratio <= DANGER ? '身受重伤' : ratio <= 0.6 ? '已经带伤' : '仍有余力';
}

/** 一次伤害的后果，例如「被重创，身受重伤」 */
function hurt(b, r, hit) {
    if (hit.killed) return r.object ? '被摧毁' : '被击败';
    const lost = hit.hpBefore - hit.hpAfter;
    if (lost <= 0) return hit.absorbed > 0 ? '被护盾挡下，没有受伤' : '几乎毫发无损';
    const max = maxHpOf(b, r, hit), p = lost / max;
    const word = p < 0.1 ? '只受了点擦伤' : p < 0.25 ? '受了轻伤' : p < HEAVY ? '结实地挨了一下' : '被重创';
    return `${word}，${condition(hit.hpAfter / max, r.object)}`;
}

/** 效果名去掉数值：【防御力上升50%】→【防御力上升】 */
const plain = label => String(label).replace(/临时HP/g, '护盾').replace(/[+\-−×]?\d+(\.\d+)?\s*(%|格|点)?/g, '').trim();

function effectWords(effects) {
    const out = [];
    for (const ef of effects || []) {
        if (ef.heal != null || ef.failed) continue;
        if (ef.type === 'cleanse') { if (ef.removed?.length) out.push(`摆脱了${ef.removed.map(x => `【${plain(x)}】`).join('')}`); }
        else if (ef.type === 'cover_area') out.push(`由${ef.holder}护住周围的同伴`);
        else if (ef.type === 'refresh') out.push('重新振作，可以再次行动');
        else if (ef.type === 'recall') out.push(`被召回到${ef.terrain}${landing(ef)}`);
        else if (ef.type === 'temp_hp') out.push('获得护盾');
        else if (ef.type === 'break') out.push('架势被打破，露出破绽');
        else out.push(`${ef.debuff ? '陷入' : '获得'}【${plain(ef.label)}】`);
    }
    return out;
}

/** 兵种克制造成的后果，接在受伤描写后面 */
const edgeWords = r => [...effectWords(r.effects), ...(r.drain ? ['招架的余力被削弱'] : []), ...(r.disarmed ? ['来不及还手'] : r.matchup?.noCounter ? ['被克制得无从还手'] : [])];
const after = r => { const w = r.hit === false || r.missed || r.killed ? [] : edgeWords(r); return w.length ? `，${w.join('，')}` : ''; };

/** 落脚地形的后果（移动、传送、召回） */
function landing(e) {
    const bits = [];
    if (e.terrainDamage) bits.push(e.terrainDamage.killed ? `倒在了${e.terrainDamage.terrain}中` : `被${e.terrainDamage.terrain}所伤`);
    if (e.terrainEffect) bits.push(...effectWords(e.terrainEffect.effects));
    return bits.length ? `，${bits.join('，')}` : '';
}

function bracing(e, name) {
    if (e.reaction === 'defend') return `${name}摆出防御架势，`;
    if (e.exhausted) return `${name}已无力招架，`;
    if (e.endured) return `${name}选择硬接，`;
    if (e.sealed) return `${name}的防御被封住，`;
    // 反击或无法应对：写明没有防御，否则 LLM 会自己补上格挡（未命中时不必说）
    if (['counter', 'none'].includes(e.reaction) && e.hit !== false && !e.target?.object) return `${name}没有防御，`;
    return '';
}

function sceneAttack(b, e) {
    const A = who(e.actor), T = who(e.target);
    const how = e.atkType === 'magical' ? '以魔法攻击' : '攻击';
    const out = [];
    if (e.firstStrike) out.push(e.firstStrike.hit === false ? `${T}抢先出手但落空` : `${T}抢先出手，${A}${hurt(b, e.actor, e.firstStrike)}${after(e.firstStrike)}`);
    if (!e.cancelled) {
        const aim = e.coveredFor ? `${A}${how}${who(e.coveredFor)}，${T}挺身挡在前面` : `${A}${how}${T}`;
        out.push(`${aim}，${bracing(e, e.target.name)}${e.hit === false ? `被${e.target.name}闪开` : `${e.target.name}${hurt(b, e.target, e)}${after(e)}`}`);
        if (e.counter) out.push(e.counter.hit === false ? `${e.target.name}反击落空` : `${e.target.name}${e.hit === false ? '' : '挨了这一下后'}反击，${e.actor.name}没有防御，${hurt(b, e.actor, e.counter)}${after(e.counter)}`);
    }
    return out.join('；');
}

const gaugeWords = r => (r.gauges || []).map(g => `${g.name}${g.to < g.from ? '减少' : g.to >= g.max ? '已满' : '增加'}`);

function sceneSkill(b, e) {
    const parts = [];
    if (e.teleport) parts.push(`瞬移到${e.teleport.terrain}${landing(e.teleport)}`);
    for (const r of e.results) {
        const T = who(r.target);
        const guard = r.coveredFor ? `挺身护住${r.coveredFor.name}，` : '';
        const bits = [];
        if (r.missed) bits.push('闪开了');
        else {
            if (r.damage != null) bits.push(`${bracing(r, '')}${hurt(b, r.target, r)}`);
            if (r.heal > 0) bits.push(`伤势${r.heal / maxHpOf(b, r.target, r) >= HEAVY ? '大为好转' : '有所缓解'}`);
            bits.push(...(r.killed ? [] : edgeWords(r)), ...gaugeWords(r));
        }
        if (r.counter) bits.push(r.counter.hit === false ? '反击落空' : `${r.missed ? '' : '受击后'}反击，${e.actor.name}没有防御，${hurt(b, e.actor, r.counter)}${after(r.counter)}`);
        if (bits.length) parts.push(`${T}${guard}${bits.join('，')}`);
    }
    const sp = e.skill.special;
    const chance = sp ? sp.who === 'self' ? `${specialWord(sp)}，` : `趁${sp.owner.name}${specialWord(sp)}，` : '';
    return `${who(e.actor)}${chance}${e.skill.cost ? `耗费${e.skill.cost.name}，` : ''}施展【${e.skill.name}】${e.skill.desc ? `（${e.skill.desc}）` : ''}${e.skill.noCounter ? '，让人无从反击' : ''}${parts.length ? `：${parts.join('；')}` : '，没有命中任何目标'}`;
}

function sceneItem(b, e) {
    const parts = [];
    for (const r of e.results) {
        const bits = [];
        if (r.damage != null) bits.push(hurt(b, r.target, r));
        if (r.heal > 0) bits.push(`伤势${r.heal / maxHpOf(b, r.target, r) >= HEAVY ? '大为好转' : '有所缓解'}`);
        bits.push(...effectWords(r.effects), ...gaugeWords(r));
        if (bits.length) parts.push(`${who(r.target)}${bits.join('，')}`);
    }
    return `我方使用【${e.item.name}】${e.item.desc ? `（${e.item.desc.replace(/。$/, '')}）` : ''}${parts.length ? `：${parts.join('；')}` : '，没有波及任何目标'}`;
}

/** 不含坐标与数值的一句话；返回空表示不值得一提 */
export function sceneText(b, e) {
    const text = sceneBody(b, e);
    return text && e.intent ? `${text}（意图：${e.intent}）` : text;
}

function sceneBody(b, e) {
    const A = e.actor?.name ? who(e.actor) : '';
    switch (e.type) {
        case 'phase': case 'wait': case 'look': case 'statusEnd': case 'terrainHeal': case 'mission': return '';
        case 'attack': return sceneAttack(b, e);
        case 'skill': return sceneSkill(b, e);
        case 'item': return sceneItem(b, e);
        case 'drop': return `我方从${who(e.from)}身上得到了${e.items.map(i => `【${i.name}】`).join('')}`;
        case 'move':
            if (e.ambush) return `${A}在迷雾中撞上埋伏的${who(e.ambush)}，被迫停在${e.terrain}${landing(e)}`;
            if (e.fogIn) return `${A}从迷雾中现身，出现在${e.terrain}${landing(e)}`;
            if (e.fogOut) return `${A}退入迷雾，失去踪影`;
            return `${A}来到${e.terrain}${landing(e)}`;
        case 'fogActivity': return '迷雾中传来敌军活动的动静，看不清动向';
        case 'levelup': return `${A}在战斗中有所突破，身手更胜从前${e.learned ? `，${learnText(e.learned)}` : ''}`;
        case 'terrainDamage': return e.killed ? `${A}倒在了${e.terrain}中` : `${A}被${e.terrain}所伤`;
        case 'terrainEffect': {
            const bits = [...(e.effects.some(x => x.heal > 0) ? ['伤势有所缓解'] : []), ...effectWords(e.effects)];
            return bits.length ? `${A}踏入${e.terrain}，${bits.join('，')}` : '';
        }
        case 'dot': return e.effect === 'poison' ? `${A}受毒素侵蚀，${hurt(b, e.actor, { ...e, killed: e.hpAfter <= 0 })}` : '';
        case 'stunned': return `${A}眩晕，动弹不得`;
        case 'reinforce': return e.units.length ? `${SIDE_NAMES[e.side]}增援从${e.terrain}赶到：${e.units.map(who).join('、')}` : `${SIDE_NAMES[e.side]}的增援被堵在${e.terrain}外，没能赶到`;
        case 'story': return '';
        case 'plot': return e.cmd === 'terrain' ? `${e.from}变成了${e.to}` : e.cmd === 'side' ? `${A}改变立场，成了${SIDE_NAMES[e.to]}` : e.cmd === 'retreat' ? `${A}离开了战场` : e.cmd === 'look' ? `${A}${e.label ? `的模样变成了「${e.label}」` : '恢复了平时的模样'}` : e.cmd === 'boost' ? `${A}得到了【${e.label}】的力量${e.desc ? `：${e.desc}` : ''}` : e.cmd === 'skills' ? `${A}${kitEventText(e)}${e.reason ? `：${e.reason}` : ''}` : e.cmd === 'status' ? `${A}${e.debuff ? '陷入' : '获得'}【${e.label}】` : e.cmd === 'heal' ? `${A}的伤势有所缓解` : `${A}${hurt(b, e.actor, e)}`;
        case 'shift': if (e.story) return `局势有变，现在的目标是${missionBrief({ type: e.to })}`; return `${e.reason}，${MISSION_NAMES[e.from]}失败；局势急转，现在的目标是${missionBrief({ type: e.to })}`;
        case 'escape': return `${A}冲出战场，逃脱了`;
        case 'hold': return `我方守住了${e.points > 1 ? '全部' : ''}据点`;
        case 'result': return e.result === 'victory' ? `战斗结束，我方胜利（${e.reason || '所有敌人都被击败'}）` : `战斗结束，我方战败${e.reason ? `（${e.reason}）` : ''}`;
        default: return formatEvent(e);
    }
}

// ---------------------------------------------------------------- 重点与时机

/** 事件中每个受伤的单位：[单位引用, 伤害结果] */
function hits(e) {
    const out = [];
    if (e.type === 'attack') {
        if (e.firstStrike && e.firstStrike.hit !== false) out.push([e.actor, e.firstStrike]);
        if (e.hit !== false && !e.cancelled) out.push([e.target, e]);
        if (e.counter && e.counter.hit !== false) out.push([e.actor, e.counter]);
    } else if (e.type === 'skill') {
        for (const r of e.results) {
            if (r.damage != null && !r.missed) out.push([r.target, r]);
            if (r.counter && r.counter.hit !== false) out.push([e.actor, r.counter]);
        }
        if (e.teleport?.terrainDamage) out.push([e.actor, e.teleport.terrainDamage]);
    } else if (e.type === 'item') {
        for (const r of e.results) if (r.damage != null) out.push([r.target, r]);
    } else if (e.type === 'terrainDamage') out.push([e.actor, e]);
    else if (e.type === 'move' && e.terrainDamage) out.push([e.actor, e.terrainDamage]);
    else if (e.type === 'dot' && e.effect === 'poison') out.push([e.actor, { ...e, killed: e.hpAfter <= 0 }]);
    return out;
}

/** 只有台词和旁白的剧情：玩家已经在战场上看过，不必再写；带有「写给 LLM 的提示」的不算 */
export const isPlayedTalk = e => e.type === 'story' && !e.parts.some(p => p.note);

/** 重要程度：3 以上是转折（值得立刻描写），2 是看点，1 是普通交锋，0 是走位等琐事 */
export function eventWeight(b, e) {
    if (e.type === 'result') return 5;
    if (isPlayedTalk(e)) return 0;
    if (['escape', 'shift', 'story'].includes(e.type)) return 4;
    if (e.type === 'plot') return ['side', 'retreat', 'terrain', 'boost', 'skills'].includes(e.cmd) ? 3 : 2;
    if (e.type === 'hold') return 1;
    if (e.type === 'reinforce') return e.units.length ? 3 : 1;
    if (e.type === 'move' && e.ambush) return 3;
    let w = e.type === 'attack' ? (e.coveredFor ? 2 : 1)
        : e.type === 'skill' ? (e.skill.kind === 'support' ? 1 : 2)
        : e.type === 'item' ? (e.results.some(r => r.damage != null) ? 2 : 1) : 0;
    for (const [r, hit] of hits(e)) {
        const ours = r.side !== 'enemy';
        if (hit.killed) w = Math.max(w, (ours && !r.object) || r.keyTarget ? 4 : 3);
        else {
            const max = maxHpOf(b, r, hit);
            const fell = hit.hpBefore / max > DANGER && hit.hpAfter / max <= DANGER;
            if (fell && (r.side === 'player' || r.keyTarget)) w = Math.max(w, 3);
            else if (fell || (hit.hpBefore - hit.hpAfter) / max >= HEAVY) w = Math.max(w, 2);
        }
    }
    return w;
}

// ---------------------------------------------------------------- 叙述聚焦

/** 主角：指定的单位；没有指定时，别名写了 {{user}}（其次 {{char}}）的角色。单位资料与棋子都适用 */
export function findHeroes(units) {
    const list = (units || []).filter(u => u.side !== 'enemy' && u.kind !== 'object' && !u.object);
    const tagged = tag => list.filter(u => [u.name, u.aliases, ...(u.wb?.keys || [])].some(x => String(x || '').toLowerCase().includes(tag)));
    return [list.filter(u => u.hero), tagged('{{user}}'), tagged('{{char}}')].find(x => x.length) || [];
}

/** 事件是否与这些单位直接有关 */
function involves(e, uids) {
    return [e.actor, e.target, e.coveredFor, e.ambush, ...(e.results || []).flatMap(r => [r.target, r.coveredFor])].some(r => r && uids.has(r.uid));
}

/** 聚焦主角时返回 { units, has(e) }；其他模式、没有主角，或主角早已倒下时为 null（按均衡处理） */
export function heroView(b, events, n) {
    if (n.focus !== 'hero') return null;
    const all = findHeroes(b.units), uids = new Set(all.map(u => u.uid));
    const has = e => involves(e, uids);
    const units = all.filter(u => u.hp > 0 || events.some(e => !e.fog && involves(e, new Set([u.uid]))));
    return units.length ? { units, has } : null;
}

/** 一对一的交战：[一方, 另一方]；其他事件为 null */
function duelists(e) {
    if (e.type === 'attack') return [e.actor, e.target];
    return e.type === 'skill' && e.results.length === 1 && e.results[0].damage != null && e.results[0].target.uid !== e.actor.uid ? [e.actor, e.results[0].target] : null;
}

const duelKey = e => duelists(e)?.map(idOf).sort().join('|') || '';

/** 是否造成了交锋（未命中也算） */
export const isClash = e => e.type === 'attack' || (e.type === 'skill' && e.results.some(r => r.damage != null || r.missed));

/** 这次要着重描写的事件 */
function shownEvents(b, events, n, opts) {
    const hero = heroView(b, events, n);
    return n.style === 'detail' ? events.filter(e => !e.fog && !opts.background?.(e) && (opts.force?.(e) || (shouldNarrate(e, n) && (!hero || hero.has(e)))))
        : [...pickFocus(b, events.filter(e => !e.fog), n, opts)];
}

/** 挨打的反应，由轻到重；写什么由伤势决定，怎么写由角色的性格决定 */
const PAIN = [
    '擦伤：皱眉、吸气或下意识缩一下，马上接着打',
    '轻伤：吃痛出声，动作顿一下，伤处火辣辣地疼',
    '挨得结实：痛呼或闷哼，身子被打歪、脚下踉跄，要缓一口气才能接着动',
    '重创：压不住的惨叫或失声，被打退、打翻或跪倒，伤口见血，之后的动作都受伤势拖累',
    '倒下：写出最后这一击落在身上的样子、发出的声音，以及怎样倒下',
];
const MAX_PAIN = 5;

/** 应对方式与受击反应的要求：没有要描写的交战时为空 */
export function clashNote(b, events, n, opts = {}) {
    const shown = shownEvents(b, events, n, opts).filter(isClash);
    if (!shown.length) return [];
    const worst = new Map();
    for (const [r, hit] of shown.flatMap(hits)) {
        const p = (hit.hpBefore - hit.hpAfter) / maxHpOf(b, r, hit);
        if (r.object || (p <= 0 && !hit.killed)) continue;
        const level = hit.killed ? 4 : p < 0.1 ? 0 : p < 0.25 ? 1 : p < HEAVY ? 2 : 3;
        if (level >= (worst.get(idOf(r))?.level ?? 0)) worst.set(idOf(r), { name: r.name, level });
    }
    const hurtList = [...worst.values()].sort((x, y) => y.level - x.level).slice(0, MAX_PAIN);
    return [
        '防御、反击、闪避是三种不同的应对，不能混在一起。只有写明「防御」的人才举盾、格挡或招架，而且同一次交锋里防御了就不会反击。',
        '反击的人没有防御：打中了就是先实打实挨下这一击，再带着痛还手；写明闪开的，才是躲过之后还手。出手后被反击打中的人也没有防御，不要替其补上格挡、招架或卸力。',
        ...(hurtList.length ? [
            '每次打中都要写出打在身上的感觉：击中的部位、冲击和疼痛，以及当场的反应（痛呼、闷哼、咒骂、倒吸冷气、踉跄、脸色变化等），不能挨了打却像没事一样。隐忍的角色可以不喊出声，但要从呼吸、咬牙或发抖里看出疼；非人的敌人按其种类嘶吼、哀鸣或迸裂。反应要有变化，不要每次都是「闷哼一声」。',
            ...hurtList.map(x => `${x.name}——${PAIN[x.level]}`),
        ] : []),
    ];
}

/** 交战的写法要求：没有要描写的交战时为空 */
export function duelNote(b, events, n, opts = {}) {
    if (n.duel === false || !shownEvents(b, events, n, opts).some(isClash)) return '';
    const hero = heroView(b, events, n);
    return `${n.style === 'detail' ? '交战' : '「描写重点」里的交战'}要像回合制机战游戏（如高达、超级机器人大战）的战斗演出那样，写出双方一来一回的过程：逼近与起手 → 出招 → 打中、被防住或落空（以给出的应对为准）→ 挨打一方的痛感与反应 → 写明有反击时才还手，还手打中同样要写对方的反应 → 这一合的结果。双方都要有动作、神情或简短的台词。${hero ? '镜头留在主角参与的交战上，对手写主角看得见、听得见的部分。' : ''}先后顺序、命中、反击与结果以给出的内容为准，没有写到的反击不要补上。`;
}

/** 写进提示词的聚焦要求；均衡时为空 */
export function focusNote(b, events, n) {
    if (n.focus === 'global') return '以整个战场为描写对象：兼顾双方阵势与各处战况，在不同角色之间切换，不要只跟着一个人写。';
    const hero = heroView(b, events, n);
    if (!hero) return '';
    return `紧跟主角${hero.units.map(u => who(ref(u))).join('、')}，写其行动、所见与感受。尽量不描写其他角色，只在他们与主角直接交手、配合，或明显影响主角处境时一句带过；${n.duel !== false ? '正在与主角交手的对手除外，' : ''}列为重点的内容照常写。`;
}

/** 选出要着重描写的事件（保持发生顺序）：最重要的几件；全是琐事时为空 */
export function pickFocus(b, events, n, opts = {}) {
    const picked = pickEvents(b, events, n, opts);
    if (n.duel === false || events.some(e => opts.force?.(e))) return picked;
    // 攻防来回：把同一对单位的其他交锋也算进来，连成一段
    const pairs = new Set([...picked].map(duelKey).filter(Boolean));
    return new Set(events.filter(e => picked.has(e) || (!e.fog && !opts.background?.(e) && shouldNarrate(e, n) && pairs.has(duelKey(e)))));
}

function pickEvents(b, events, n, { force, background } = {}) {
    const forced = events.filter(e => force?.(e));
    if (forced.length) return new Set(forced);
    const hero = heroView(b, events, n);
    const ranked = events
        .filter(e => !e.fog && (!hero || hero.has(e) || ['result', 'shift', 'plot'].includes(e.type)) && !background?.(e) && shouldNarrate(e, n))
        .map((e, i) => ({ e, i, w: eventWeight(b, e) }))
        .filter(x => x.w > 0)
        .sort((a, c) => c.w - a.w || c.i - a.i); // 同样重要时取较晚发生的，离当前局势更近
    if (n.focus === 'global') {
        // 先让不同的角色各占一件，再补其余的
        const notable = ranked.some(x => x.w >= 2) ? ranked.filter(x => x.w >= 2) : ranked.slice(0, MAX_FOCUS);
        const actors = new Set(), first = [], more = [];
        for (const x of notable) {
            const id = x.e.actor?.uid;
            (id && actors.has(id) ? more : first).push(x);
            actors.add(id);
        }
        return new Set([...first, ...more].slice(0, MAX_GLOBAL).map(x => x.e));
    }
    const top = ranked.some(x => x.w >= 2) ? ranked.filter(x => x.w >= 2).slice(0, MAX_FOCUS) : ranked.slice(0, 1);
    return new Set(top.map(x => x.e));
}

/** 只有走位、待命和回合切换：没有值得描写的内容 */
export function onlyMoves(events) {
    return events.every(e => ['phase', 'mission', 'wait', 'fogActivity', 'hold', 'look'].includes(e.type) || isPlayedTalk(e)
        || (e.type === 'move' && !e.ambush && !e.terrainDamage && !e.terrainEffect));
}

/** 结束回合后是否应该发送描写 */
export function isKeyMoment(b, events, settings) {
    if (b.result) return true;
    const seen = events.filter(e => !e.fog);
    // 聚焦主角时，别处的转折要到有人倒下这种程度才立刻描写
    const hero = heroView(b, events, settings.narration);
    const turning = e => eventWeight(b, e) >= (hero && !hero.has(e) ? 4 : 3);
    if (seen.some(e => e.type === 'mission' || (shouldNarrate(e, settings.narration) && turning(e)))) return true;
    // 平淡的回合攒够了也写一段，避免聊天长时间没有动静
    const quiet = Number(settings.send.quietTurns ?? DEFAULT_QUIET);
    const turns = seen.filter(e => !isPlayedTalk(e)).map(e => e.turn).filter(Boolean);
    return quiet > 0 && turns.length > 0 && b.turn - Math.min(...turns) >= quiet;
}

// ---------------------------------------------------------------- 其余经过

const idOf = r => r.uid || r.name;

/** 合并琐碎事件：走位只留最终位置，同一对单位的多次交锋并成一条 */
function summarize(b, events) {
    const lines = [], moves = new Map(), duels = new Map();
    for (const e of events) {
        if (e.type === 'move' && !e.ambush && !e.fogIn && !e.fogOut && !e.terrainDamage && !e.terrainEffect) {
            moves.set(idOf(e.actor), `${who(e.actor)}到了${e.terrain}`);
            continue;
        }
        if (e.type === 'attack' && !e.firstStrike && !e.coveredFor) {
            const key = `${idOf(e.actor)}>${idOf(e.target)}`;
            const known = duels.get(key);
            if (known) { known.list.push(e); continue; }
            const duel = { list: [e] };
            duels.set(key, duel);
            lines.push(duel);
            continue;
        }
        const text = sceneText(b, e);
        if (text && !lines.includes(text)) lines.push(text);
    }
    const out = lines.map(l => typeof l === 'string' ? l : l.list.length === 1 ? sceneText(b, l.list[0]) : duelText(b, l.list));
    if (moves.size) out.push(`走位：${[...moves.values()].join('，')}`);
    return out;
}

function duelText(b, list) {
    const { actor, target } = list[0];
    const total = hs => hs.length ? { hpBefore: hs[0].hpBefore, hpAfter: hs.at(-1).hpAfter, killed: hs.some(h => h.killed), absorbed: hs.reduce((n, h) => n + (h.absorbed || 0), 0) } : null;
    const dealt = total(list.filter(e => e.hit !== false));
    const back = total(list.map(e => e.counter).filter(c => c && c.hit !== false));
    let s = `${who(actor)}接连攻击${who(target)}，${dealt ? `${target.name}${hurt(b, target, dealt)}` : '全部落空'}`;
    if (back) s += `；${target.name}反击，${actor.name}${hurt(b, actor, back)}`;
    return s;
}

/** 重点里同一对单位的多次交锋按先后连成一条：「A 对 B：① … ② …」 */
function exchanges(b, events) {
    const groups = new Map();
    events.forEach((e, i) => {
        const key = duelKey(e) || `#${i}`;
        groups.set(key, [...(groups.get(key) || []), e]);
    });
    return [...groups.values()].map(list => {
        const texts = list.map(e => sceneText(b, e)).filter(Boolean);
        return texts.length < 2 ? texts[0] : `${duelists(list[0]).map(who).join(' 对 ')}，先后 ${texts.length} 次交锋：${texts.map((t, i) => `(${i + 1}) ${t}`).join('。')}`;
    }).filter(Boolean);
}

/** 一两句当前局势：只包含我方看得见的单位 */
function situation(b) {
    if (!b.units?.length || b.result) return [];
    const seen = alive(b).filter(u => visibleTo(b, 'P', u));
    const count = side => seen.filter(u => u.side === side && !u.object).length;
    const sides = [`我方 ${count('player')} 人`, ...(count('ally') ? [`友军 ${count('ally')} 人`] : []), `${fogOn(b, 'P') ? '看得见的敌人' : '敌方'} ${count('enemy')} 人`];
    const keys = new Set([...guardTargets(b), ...enemyKeyTargets(b)]);
    const weak = seen.filter(u => u.hp / u.maxHp <= DANGER || (keys.has(u) && u.hp / u.maxHp <= 0.6));
    const lines = [`仍在场：${sides.join('，')}${weak.length ? `。${weak.map(u => `${u.name}${condition(u.hp / u.maxHp, u.object)}`).join('，')}` : ''}`];
    if (missionOf(b).type !== 'annihilate' || Number(missionOf(b).turns)) lines.push(`任务 ${missionText(b)}`);
    return lines;
}

// ---------------------------------------------------------------- 组装

/** 场景式消息的正文（不含开头指令与战场标题）；没有可写的内容时返回空数组 */
export function sceneSections(b, events, settings, opts = {}) {
    const n = settings.narration;
    const seen = events.filter(e => !e.fog);
    const focus = pickFocus(b, seen, n, opts);
    const NOTICE = ['rewind', 'manual', 'growth'];
    const notice = seen.filter(e => NOTICE.includes(e.type)).map(formatEvent);
    const hero = heroView(b, events, n);
    const others = seen.filter(e => !focus.has(e) && !NOTICE.includes(e.type) && (n.brief || opts.background?.(e) || shouldNarrate(e, n)));
    // 聚焦主角：与主角无关的只留下转折（倒下、重伤、增援等），其余不提
    const rest = hero ? others.filter(hero.has) : others;
    const aside = hero ? others.filter(e => !hero.has(e) && eventWeight(b, e) >= 3) : [];
    const restLines = summarize(b, rest), asideLines = summarize(b, aside);
    const opening = seen.find(e => e.type === 'mission');
    const over = seen.find(e => e.type === 'result');
    const elsewhere = hero && others.some(e => !hero.has(e) && eventWeight(b, e) > 0);
    if (!focus.size && !restLines.length && !notice.length && !opening && !elsewhere) return [];

    const clash = n.duel !== false && [...focus].some(isClash);
    const calm = !over && !opening && !aside.length && !clash && ![...focus].some(e => opts.force?.(e) || eventWeight(b, e) >= 2);
    const size = LENGTHS[n.length]?.[1];
    const ask = [];
    if (opening) ask.push('这是开战后的第一段，先用一两句交代战场与双方的对峙');
    // 决定胜负的那次交战已经单独写过时，只写余波
    const told = over && opts.done?.length && !seen.some(isClash);
    if (over) ask.push(told ? '战斗已经分出胜负，决定胜负的交战已经写过，承接它写随后的余波' : '战斗已经分出胜负，写出决定胜负的一刻和随后的余波');
    if (calm) ask.push(`这段时间没有大的变化，${size ? '用一小段' : ''}写出僵持与试探的气氛即可`);
    if (aside.length && !focus.size && !over) ask.push('主角没有直接交手，写其此刻的处境与反应即可');
    if (size) ask.push(`篇幅 ${calm ? LENGTHS.short[1] : size}`);

    const lines = [];
    const section = (title, list) => { if (list.length) lines.push('', title, ...list.map(s => `· ${s}`)); };
    section('【须知】', [...(opening ? [`任务 ${opening.text}`] : []), ...notice]);
    section('【描写重点】', n.duel === false ? seen.filter(e => focus.has(e)).map(e => sceneText(b, e)).filter(Boolean) : exchanges(b, seen.filter(e => focus.has(e))));
    section('【其余经过（概括带过，不必逐条写）】', restLines);
    section('【主角之外（从主角的角度一句带过，或略去）】', asideLines);
    section('【此刻局势】', situation(b).filter(l => !(opening && l.startsWith('任务'))));
    if (ask.length) lines.push('', `【本段要求】${ask.join('；')}。`);
    return lines;
}
