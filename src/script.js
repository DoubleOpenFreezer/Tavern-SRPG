// 关卡剧情（纯逻辑）：map.script = [{ id, name, when: { type, … }, do: [{ type, … }] }]，每个事件一场战斗触发一次。
// 触发时机见 WHEN，事件效果见 DO；没有剧情时不保留字段，已有角色卡的指纹不变。
// 战斗中 b.script 是开战时的副本，b.scriptDone 记录已触发的事件 id，所以撤销和回溯会一并恢复。
import {
    EFFECTS, MISSION_NAMES, dist, effectLabel, enterCost, fogTag, grantTempHp, guardFields, loseHp, ref, settled, sneaking,
    spawnWave, changeMission, terrainAt, traitSummary, unitAt,
} from './engine.js';
import { fitDifficulty } from './difficulty.js';
import { cleanBoost, cleanEffects, grantBoost, wear } from './roles.js';
import { cleanKitAct, kitIds, learnSkills, lockKit, skillsOnMap, unlockKit } from './kit.js';
import { cleanZone, inZone, zoneRects, zoneFromRects, zoneText } from './zone.js';
import { uid } from './defaults.js';

/** 触发时机：名称与用到的字段 */
export const WHEN = {
    start: { name: '战斗开始', fields: [] },
    turn: { name: '到第几回合', fields: ['turn'] },
    down: { name: '单位倒下', fields: ['who', 'count'] },
    hp: { name: 'HP 低于', fields: ['who', 'pct'] },
    reach: { name: '到达地点', fields: ['who', 'zone', 'show'] },
    meet: { name: '两人相邻', fields: ['who', 'with'] },
    shift: { name: '转入次要目标', fields: [] },
    victory: { name: '战斗胜利', fields: [] },
    defeat: { name: '战斗失败', fields: [] },
};

/** 事件效果：名称与用到的字段 */
export const DO = {
    talk: { name: '台词 / 旁白', fields: ['who', 'text', 'look'] },
    note: { name: '写给 LLM 的提示', fields: ['text'] },
    spawn: { name: '援军登场', fields: ['unit', 'x', 'y', 'count', 'level'] },
    leave: { name: '单位离场', fields: ['who'] },
    side: { name: '改变阵营', fields: ['who', 'side'] },
    hp: { name: '增减 HP', fields: ['who', 'amount'] },
    status: { name: '附加状态', fields: ['who', 'effect', 'value', 'turns'] },
    look: { name: '切换立绘', fields: ['who', 'look'] },
    boost: { name: '临时强化', fields: ['who', 'name', 'desc', 'hp', 'effects', 'turns'] },
    skills: { name: '改变技能', fields: ['who', 'mode', 'all', 'skills', 'attack', 'reason', 'add'] },
    terrain: { name: '改变地形', fields: ['terrain', 'zone'] },
    mission: { name: '改变任务', fields: ['mission'] },
    end: { name: '结束战斗', fields: ['result', 'text'] },
};

const ENDINGS = ['victory', 'defeat'], QUIET = ['talk', 'note'];
/** 可以代替具体单位的阵营 */
export const SIDE_WORDS = { player: '任一我方角色', ally: '任一友军', enemy: '任一敌人' };
const SIDES = Object.keys(SIDE_WORDS);

/** 可以直接附加的状态 */
export const storyEffects = () => Object.entries(EFFECTS).filter(([k, d]) => !d.instant && k !== 'cover').map(([k, d]) => [k, d.name]);

const int = (v, def, min, max) => {
    const n = Number(v);
    return Math.max(min, Math.min(max, Math.round(v != null && v !== '' && Number.isFinite(n) ? n : def)));
};

const goal = m => ({ type: m.type, turns: int(m.turns, 0, 0, 99), ...Object.fromEntries([['need', 0], ['hold', 1], ['lossLimit', 1]].filter(([k]) => m[k] != null).map(([k, min]) => [k, int(m[k], 1, min, 99)])) });

/** 只保留该类型用到的字段，并补上默认值 */
function clean(raw, defs, w, h) {
    if (!raw || !Object.hasOwn(defs, raw.type)) return null;
    const out = { type: raw.type }, text = v => typeof v === 'string' ? v : '';
    if (raw.type === 'skills') return { ...out, who: text(raw.who), ...cleanKitAct(raw) };
    for (const f of defs[raw.type].fields) {
        const v = raw[f];
        if (['who', 'with', 'unit', 'terrain', 'text', 'name', 'desc'].includes(f)) out[f] = ['talk', 'look'].includes(raw.type) && SIDES.includes(v) ? '' : text(v);
        else if (f === 'turn') out[f] = int(v, 2, 1, 99);
        else if (f === 'count') out[f] = int(v, 1, 1, 20);
        else if (f === 'pct') out[f] = int(v, 50, 1, 99);
        else if (f === 'amount') out[f] = int(v, -30, -100, 100);
        else if (f === 'look') { if (raw.type === 'look' || text(v)) out[f] = text(v); }
        else if (f === 'hp') out[f] = cleanBoost({ hp: v }).hp;
        else if (f === 'effects') out[f] = cleanEffects(v);
        else if (f === 'turns' && raw.type === 'boost') out[f] = int(v, 0, 0, 20);
        else if (f === 'turns') out[f] = int(v, 2, 1, 20);
        else if (f === 'value') out[f] = int(v, EFFECTS[raw.effect]?.value ?? 0, -999, 999);
        else if (f === 'x') out[f] = int(v, 0, 0, w - 1);
        else if (f === 'y') out[f] = int(v, 0, 0, h - 1);
        else if (f === 'level') { if (int(v, 0, 0, 999)) out[f] = int(v, 0, 0, 999); }
        else if (f === 'show') { if (v) out[f] = true; }
        else if (f === 'zone') out[f] = cleanZone(v, w, h) || [];
        else if (f === 'side') out[f] = SIDES.includes(v) ? v : 'ally';
        else if (f === 'effect') out[f] = EFFECTS[v] ? v : 'atk_up';
        else if (f === 'result') out[f] = v === 'defeat' ? 'defeat' : 'victory';
        else if (f === 'mission') out[f] = goal(v && MISSION_NAMES[v.type] && v.type !== 'stealth' ? v : { type: 'annihilate' });
    }
    return out;
}

export const cleanWhen = (when, m) => clean(when, WHEN, m.w, m.h);
export const cleanDo = (act, m) => clean(act, DO, m.w, m.h);

/** 写入地图；没有剧情时去掉字段 */
export function setScript(map, list) {
    const out = [];
    for (const e of Array.isArray(list) ? list : []) {
        const when = cleanWhen(e?.when, map);
        if (!when) continue;
        const id = typeof e.id === 'string' && e.id && !out.some(x => x.id === e.id) ? e.id : uid('ev');
        out.push({ id, name: String(e.name || ''), when, do: (Array.isArray(e.do) ? e.do : []).map(a => cleanDo(a, map)).filter(Boolean) });
    }
    if (out.length) map.script = out; else delete map.script;
}

/** 剧情里引用的单位与地形 id */
export function scriptRefs(script) {
    const units = new Set(), terrains = new Set();
    for (const e of script || []) for (const x of [e.when, ...e.do]) {
        for (const k of ['who', 'with', 'unit']) if (x[k] && !SIDES.includes(x[k])) units.add(x[k]);
        if (x.terrain) terrains.add(x.terrain);
    }
    return { units: [...units], terrains: [...terrains] };
}

// ---------------------------------------------------------------- 说明与检查

const whoText = (id, nameOf) => SIDE_WORDS[id] || (id ? `「${nameOf(id) || '已删除的单位'}」` : '（未选择）');

/** 「『骑士』的 HP 低于 50%」 */
export function whenText(w, nameOf) {
    const who = whoText(w.who, nameOf);
    return {
        start: () => '战斗开始', turn: () => `第 ${w.turn} 回合开始`, down: () => `${who}倒下${w.count > 1 ? `达到 ${w.count} 名` : ''}`,
        hp: () => `${who}的 HP 降到 ${w.pct}% 以下`, reach: () => `${who}到达${zoneText(w.zone) || '（未画出地点）'}`,
        meet: () => `${who}与${whoText(w.with, nameOf)}相邻`, shift: () => '转入次要目标', victory: () => '战斗胜利', defeat: () => '战斗失败',
    }[w.type]();
}

/** 剧情里写错或没写完的地方；不影响开战，出错的效果会跳过 */
export function scriptProblems(map, units, terrains) {
    const out = [], has = (list, id) => list.some(x => x.id === id);
    (map.script || []).forEach((e, i) => {
        const at = `剧情「${e.name || `第 ${i + 1} 个`}」`, ends = ENDINGS.includes(e.when.type);
        const who = (id, what) => { if (!id) out.push(`${at}：${what}还没有选择单位`); else if (!SIDES.includes(id) && !has(units, id)) out.push(`${at}：${what}的单位不存在`); };
        if ('who' in e.when) who(e.when.who, '触发时机');
        if ('with' in e.when) who(e.when.with, '触发时机');
        if (e.when.type === 'reach' && !e.when.zone.length) out.push(`${at}：还没有画出地点`);
        if (e.when.type === 'shift' && !map.mission?.fallback) out.push(`${at}：地图没有设置次要目标，不会触发`);
        if (!e.do.length) out.push(`${at}：还没有添加效果`);
        for (const a of e.do) {
            const name = DO[a.type].name;
            if (ends && !QUIET.includes(a.type)) out.push(`${at}：战斗已经结束，「${name}」不会生效`);
            if (a.type === 'talk' && a.who && !has(units, a.who)) out.push(`${at}：说话的单位不存在`);
            else if ('who' in a && a.type !== 'talk') who(a.who, `「${name}」`);
            if (QUIET.includes(a.type) && !a.text.trim()) out.push(`${at}：「${name}」还没有内容`);
            if (a.look && has(units, a.who) && !units.find(u => u.id === a.who).looks?.some(l => l.id === a.look)) out.push(`${at}：「${name}」选的立绘不存在，会显示原来的立绘`);
            if (a.type === 'boost' && !a.hp && !a.effects.length) out.push(`${at}：「${name}」还没有设置效果`);
            if (a.type === 'skills') {
                const known = skillsOnMap(map, units.find(u => u.id === a.who));
                if (a.mode === 'add' ? !a.add.length : !a.all && !a.attack && !a.skills?.length) out.push(`${at}：「${name}」还没有选择技能`);
                if (a.skills?.some(id => !known.some(s => s.id === id)) && (SIDES.includes(a.who) || has(units, a.who))) out.push(`${at}：「${name}」选的技能已不存在，会跳过`);
                for (const s of a.add || []) if (s.kind === 'support' && s.target !== 'tile' && !s.effects.length && !s.gauges?.length) out.push(`${at}：获得的技能「${s.name}」没有效果`);
            }
            if (a.type === 'spawn' && !has(units, a.unit)) out.push(`${at}：登场的单位不存在或还没有选择`);
            if (a.type === 'terrain' && !has(terrains, a.terrain)) out.push(`${at}：地形不存在或还没有选择`);
            if (a.type === 'terrain' && !a.zone.length) out.push(`${at}：「${name}」还没有画出范围`);
        }
    });
    return [...new Set(out)];
}

// ---------------------------------------------------------------- 设计格式：单位、地形写名字，坐标从 1 开始，范围写成矩形

/** skill.names(单位 id, 技能 id 列表)、skill.out(技能) 把「改变技能」写成名字与设计格式 */
export function scriptOut(map, unitName, terrainName, lookName = () => '', skill = {}) {
    const conv = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k,
        k === 'skills' ? skill.names?.(o.who, v) || [] : k === 'add' ? v.map(s => skill.out?.(s) || s) : ['who', 'with', 'unit'].includes(k) ? SIDES.includes(v) ? v : unitName(v) || '' : k === 'terrain' ? terrainName(v) || '' : k === 'look' ? lookName(o.who, v) || '' : k === 'zone' ? zoneRects(v) : k === 'x' || k === 'y' ? v + 1 : v]));
    return (map.script || []).map(e => ({ name: e.name, when: conv(e.when), do: e.do.map(conv) }));
}

/** 名字对不上时写进 warnings，并去掉那一项 */
export function scriptFrom(list, { w, h, unitRef, terrainRef, skillRef = () => null, roles = null, warn }) {
    const out = [], given = new Map();
    // 先取出剧情给的技能，停用、恢复可以按名字引用它们
    const gifts = (Array.isArray(list) ? list : []).flatMap(e => (Array.isArray(e?.do) ? e.do : []).filter(a => a?.type === 'skills' && a.mode === 'add').map(a => {
        const who = String(a.who || '').trim(), unit = SIDES.includes(who) ? null : unitRef(who);
        given.set(a, (Array.isArray(a.add) ? a.add : []).map(s => skillRef(s, unit)).filter(Boolean));
        return { type: 'skills', who: unit?.id || who, add: given.get(a) };
    }));
    for (const [i, e] of (Array.isArray(list) ? list : []).entries()) {
        const at = `剧情「${e?.name || `第 ${i + 1} 个`}」`;
        const conv = (o, defs) => {
            if (!o || !Object.hasOwn(defs, o.type)) { warn(`${at}的类型「${o?.type ?? ''}」无效，已跳过`); return null; }
            const r = { ...o };
            if (o.type === 'skills' && o.mode === 'add') { r.add = given.get(o); if (!r.add.length) { warn(`${at}的「改变技能」没有写有效的 add，已跳过`); return null; } }
            for (const k of defs[o.type].fields) {
                if (['who', 'with', 'unit'].includes(k)) {
                    const v = String(o[k] || '').trim();
                    if (k !== 'unit' && SIDES.includes(v)) { if (o.type === 'talk') r[k] = ''; continue; }
                    r[k] = v ? unitRef(v)?.id || '' : '';
                    if (!r[k] && (v || o.type !== 'talk')) { warn(`${at}中的单位「${v}」不存在，已跳过这一项`); return null; }
                } else if (k === 'look') {
                    const n = String(o[k] || '').trim();
                    r[k] = n ? unitRef(String(o.who || '').trim())?.looks?.find(l => l.name === n)?.id || '' : '';
                    if (n && !r[k]) { warn(`${at}中「${o.who || '旁白'}」没有立绘「${n}」`); if (o.type === 'look') return null; }
                } else if (k === 'skills' && o.mode !== 'add') {
                    const who = String(o.who || '').trim(), unit = SIDES.includes(who) ? null : unitRef(who);
                    if (!unit && o.skills?.length) warn(`${at}：对整个阵营改变技能时不能指定技能名，请写 all: true`);
                    r[k] = unit ? kitIds(o[k], skillsOnMap({ roles, script: [{ do: gifts }] }, unit), n => warn(`${at}中「${who}」没有技能「${n}」`)) : [];
                    if (!o.all && !o.attack && !r[k].length) { warn(`${at}的「改变技能」没有写要改变什么（skills、all 或 attack），已跳过`); return null; }
                } else if (k === 'terrain') {
                    r[k] = terrainRef(String(o[k] || ''))?.id || '';
                    if (!r[k]) { warn(`${at}中的地形「${o[k] || ''}」不存在，已跳过这一项`); return null; }
                } else if (k === 'zone') {
                    r[k] = zoneFromRects(o[k], w, h) || [];
                    if (!r[k].length) { warn(`${at}的 zone 没有写或超出地图，已跳过这一项`); return null; }
                } else if (k === 'x' || k === 'y') r[k] = Number(o[k]) - 1;
                else if (k === 'effect' && !storyEffects().some(([id]) => id === o[k])) { warn(`${at}的状态「${o[k] || ''}」不可用，已跳过这一项`); return null; }
            }
            return r;
        };
        const when = conv(e?.when, WHEN);
        if (when) out.push({ name: String(e.name || ''), when, do: (Array.isArray(e.do) ? e.do : []).map(a => conv(a, DO)).filter(Boolean) });
    }
    return out;
}

// ---------------------------------------------------------------- 战斗中

const matches = (b, who) => b.units.filter(u => SIDES.includes(who) ? u.side === who && !u.object : !!who && u.defId === who);
const present = (b, who) => matches(b, who).filter(u => u.hp > 0 && !u.retreated);

function fires(b, w) {
    switch (w.type) {
        case 'start': return true;
        case 'turn': return b.turn >= w.turn;
        case 'down': return matches(b, w.who).filter(u => u.hp <= 0).length >= w.count;
        case 'hp': return present(b, w.who).some(u => u.hp / u.maxHp * 100 <= w.pct);
        case 'reach': return present(b, w.who).some(u => settled(b, u) && inZone(w.zone, u));
        case 'meet': return present(b, w.who).some(u => settled(b, u) && present(b, w.with).some(t => t !== u && settled(b, t) && dist(u.x, u.y, t.x, t.y) === 1));
        case 'shift': return !!b.primary;
        default: return b.result === w.type;
    }
}

/** 执行一个效果，返回事件列表 */
function perform(b, a) {
    const plot = (cmd, u, more) => fogTag(b, u, { type: 'plot', cmd, turn: b.turn, actor: ref(u), ...more });
    switch (a.type) {
        case 'spawn': {
            const ev = spawnWave(b, { unitId: a.unit, x: a.x, y: a.y, count: a.count, level: a.level }, true);
            return ev ? [ev] : [];
        }
        case 'leave': return present(b, a.who).map(u => { const ev = plot('retreat', u, {}); u.retreated = true; return ev; });
        case 'side': return present(b, a.who).filter(u => u.side !== a.side).map(u => {
            const from = u.side;
            u.side = a.side;
            fitDifficulty(b, u);
            u.acted = !(a.side === 'player' && b.phase === 'player'); u.moved = u.acted; delete u.spentTurn;
            for (const k of ['look', 'patrol', 'leg', 'post', 'alarmed']) delete u[k];
            if (a.side === 'enemy' && sneaking(b) && !u.object) Object.assign(u, guardFields(u, b.w));
            return plot('side', u, { from, to: a.side, ...(b.difficulty ? { life: { hp: u.hp, maxHp: u.maxHp } } : {}) });
        });
        case 'hp': return present(b, a.who).flatMap(u => {
            const before = u.hp, n = Math.max(1, Math.round(u.maxHp * Math.abs(a.amount) / 100));
            if (!a.amount) return [];
            if (a.amount > 0) { u.hp = Math.min(u.maxHp, u.hp + n); return u.hp > before ? [plot('heal', u, { amount: u.hp - before, hpBefore: before, hpAfter: u.hp })] : []; }
            const t = loseHp(u, n, 1); // 剧情伤害不会直接击倒
            return [plot('damage', u, { amount: before - u.hp + t.absorbed, hpBefore: before, hpAfter: u.hp, ...(t.absorbed ? { absorbed: t.absorbed, tempAfter: t.tempAfter } : {}) })];
        });
        case 'status': return present(b, a.who).filter(u => !u.object).map(u => {
            const value = EFFECTS[a.effect].noValue ? EFFECTS[a.effect].value ?? 0 : a.value;
            let label = effectLabel({ type: a.effect, value });
            if (a.effect === 'temp_hp') label = effectLabel({ type: a.effect, amount: grantTempHp(u, Math.max(1, Math.round(u.maxHp * value / 100)), a.turns, 'player', value).after });
            else u.statuses = [...(u.statuses || []).filter(s => s.type !== a.effect), { type: a.effect, value, turns: a.turns, srcSide: 'player' }];
            return plot('status', u, { label, turns: a.turns, debuff: !!EFFECTS[a.effect].debuff });
        });
        case 'look': return present(b, a.who).flatMap(u => {
            const name = b.unitDefs?.[a.who]?.looks?.find(l => l.id === a.look)?.name || '';
            return wear(u, a.look, name) ? [plot('look', u, { skin: a.look, label: name })] : [];
        });
        case 'boost': return present(b, a.who).map(u => {
            const before = u.hp, t = grantBoost(u, a, a.turns);
            return plot('boost', u, { label: t.name, summary: traitSummary(t), ...(t.desc ? { desc: t.desc } : {}), turns: a.turns, hpBefore: before, hpAfter: u.hp, maxHp: u.maxHp });
        });
        case 'skills': return present(b, a.who).filter(u => !u.object).flatMap(u => {
            const got = a.mode === 'add' ? { skills: learnSkills(u, a.add), attack: false } : (a.mode === 'unlock' ? unlockKit : lockKit)(u, a);
            return got.skills.length || got.attack ? [plot('skills', u, { mode: a.mode, skills: got.skills, ...(got.attack ? { attack: true } : {}), ...(a.reason ? { reason: a.reason } : {}) })] : [];
        });
        case 'terrain': {
            const to = b.terrains[a.terrain], tiles = [];
            if (!to) return [];
            const from = a.zone[0] && terrainAt(b, a.zone[0].x, a.zone[0].y).name;
            for (const { x, y } of a.zone) {
                const i = y * b.w + x, old = b.tiles[i], u = unitAt(b, x, y);
                b.tiles[i] = a.terrain;
                if (u && !u.object && !isFinite(enterCost(b, u, x, y))) b.tiles[i] = old; // 有人站着、站不住的格子不变
                else if (old !== a.terrain) tiles.push({ x, y });
            }
            return tiles.length ? [{ type: 'plot', cmd: 'terrain', turn: b.turn, at: tiles[0], tiles, terrain: a.terrain, from, to: to.name }] : [];
        }
        case 'mission': { const events = []; changeMission(b, a.mission, events); return events; }
        case 'end':
            b.result = a.result; b.resultReason = a.text || '剧情发展';
            return [{ type: 'result', turn: b.turn, result: b.result, reason: b.resultReason }];
        default: return [];
    }
}

/** 触发满足条件的剧情，返回触发了几个。连续的台词与提示合成一条 story 事件 */
export function runScript(b, events) {
    let n = 0;
    for (const e of b.script || []) {
        if (b.scriptDone?.includes(e.id) || !!b.result !== ENDINGS.includes(e.when.type) || !fires(b, e.when)) continue;
        b.scriptDone = [...(b.scriptDone || []), e.id];
        n++;
        let story = null;
        for (const a of e.do) {
            if (!QUIET.includes(a.type)) {
                if (ENDINGS.includes(e.when.type) || b.result) continue;
                story = null;
                events.push(...perform(b, a));
                continue;
            }
            if (!a.text.trim()) continue;
            if (!story) events.push(story = { type: 'story', turn: b.turn, title: e.name, parts: [] });
            const u = a.who && (present(b, a.who)[0] || matches(b, a.who)[0]), def = a.who && b.unitDefs?.[a.who];
            const skin = a.look || u?.skin;
            story.parts.push(a.type === 'note' ? { note: true, text: a.text } : { who: u ? { name: u.name, side: u.side, defId: a.who, ...(skin ? { skin } : {}) } : def ? { name: def.name, side: def.side, defId: a.who, ...(skin ? { skin } : {}) } : null, text: a.text });
        }
    }
    return n;
}

/** 之后的回合里还会有该阵营的援军登场 */
export const spawnsLater = (b, side) => (b.script || []).some(e => e.when.type === 'turn' && !b.scriptDone?.includes(e.id) && e.do.some(a => a.type === 'spawn' && b.unitDefs?.[a.unit]?.side === side));

/** 要在棋盘上标出、还没触发的地点 */
export const shownPlaces = b => (b.script || []).filter(e => e.when.show && !b.scriptDone?.includes(e.id)).flatMap(e => e.when.zone);
