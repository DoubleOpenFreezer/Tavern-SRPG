// 道具：玩家共用、不消耗行动、有次数限制。定义存在资料卡（profile.items），默认道具见 defaults.js 的 defaultItems。
// 战斗中只在战场上记「本场用了几次」（b.itemsUsed），撤销 / 回溯会一并恢复；结束战斗时才从资料卡扣除不会补满的道具。
import { makeItem, defaultItems } from './defaults.js';
import { EFFECTS, alive, team, dist, tilesInRange, unitAt, visibleTo, visibleTiles, fogOn, applyEffects, applyDamage, applyGaugeChanges, reveal, ref, hiddenFromPlayer, terrainAt, effectLabel } from './engine.js';
import { itemGaugeLabels, itemGaugeChanges } from './gauges.js';
import { giveXp, learnText, giveStats, gainText, cleanBoosts, boostText, isGrowing, growthConfig, inSquad } from './growth.js';

// 需要施法者的效果不能用在道具上
const NEEDS_CASTER = new Set(['heal', 'recall', 'cover', 'cover_area']);
export const ITEM_EFFECTS = Object.fromEntries(Object.entries(EFFECTS).filter(([id]) => !NEEDS_CASTER.has(id)));

export const ITEM_WHEN = { battle: '战斗中使用', camp: '战斗外使用' };
export const ITEM_TARGETS = { ally: '我方角色', enemy: '敌人', tile: '地块（范围）' };
export const ITEM_AFFECTS = { enemy: '敌人', ally: '我方与友军', all: '所有单位' };

const int = (v, def, min, max) => {
    const n = v == null || v === '' ? def : Number(v);
    return Math.max(min, Math.min(max, Math.round(Number.isFinite(n) ? n : def)));
};
const oneOf = (map, v, def) => Object.hasOwn(map, v) ? v : def;

/** 掉落池的来源；兵种与单位另外用 id 指定 */
export const DROP_FROM = { all: '所有敌人', magic: '魔法攻击的敌人', elite: '强敌' };
const ELITE_RATIO = 1.5;

/** 战场所属资料卡里的道具 */
export const battleItems = (settings, b, fallback) => (settings.profiles.find(p => p.id === b.profileId) || fallback)?.items || [];

/** 补齐字段并限制范围（直接修改并返回） */
export function normalizeItem(item) {
    const d = makeItem({ id: item.id || undefined, drops: defaultItems().find(x => x.id === item.id)?.drops || [] });
    d.id ||= makeItem().id;
    for (const [k, v] of Object.entries(d)) if (item[k] == null) item[k] = k === 'left' && item.uses != null ? item.uses : v;
    item.name = String(item.name).trim() || '未命名道具';
    item.when = oneOf(ITEM_WHEN, item.when, 'battle');
    item.target = oneOf(ITEM_TARGETS, item.target, 'ally');
    item.affects = oneOf(ITEM_AFFECTS, item.affects, 'enemy');
    item.range = int(item.range, 0, 0, 99);
    item.radius = int(item.radius, 0, 0, 10);
    item.damage = int(item.damage, 0, 0, 99999);
    item.damagePct = int(item.damagePct, 0, 0, 100);
    item.xp = int(item.xp, 0, 0, 99999);
    item.uses = int(item.uses, 1, 1, 99);
    item.left = int(item.left, item.uses, 0, item.uses);
    item.extra = int(item.extra, 0, 0, 999);
    item.drops = (Array.isArray(item.drops) ? item.drops : []).filter(d => d && (DROP_FROM[d.from] || ['type', 'unit'].includes(d.from)))
        .map(d => ({ from: d.from, id: d.id || '', chance: int(d.chance, 10, 0, 100) }));
    item.refill = item.when === 'battle' && item.refill !== false;
    item.effects = (Array.isArray(item.effects) ? item.effects : []).filter(e => ITEM_EFFECTS[e?.type]);
    // 对自定义变量的影响 [{ gauge, value }]；没有时不保留字段，已有角色卡的指纹不变
    item.gauges = (Array.isArray(item.gauges) ? item.gauges : []).filter(c => c && typeof c.gauge === 'string').map(c => ({ gauge: c.gauge, value: int(c.value, 0, -9999, 9999) }));
    if (!item.gauges.length) delete item.gauges;
    // 战斗外：永久改变的数值 { hp, atk, … }；同样只在有内容时保留
    item.stats = cleanBoosts(item.stats);
    if (!item.stats) delete item.stats;
    return item;
}

/** 剩余次数；b 为进行中的战场，战斗外不传 */
export function itemLeft(item, b = null) {
    return Math.max(0, (item.refill ? item.uses : item.left) + item.extra + (b?.itemsGot?.[item.id] || 0) - (b?.itemsUsed?.[item.id] || 0));
}

/** 一句话说明，例如「选择地块 · 4 格内 · 半径 1 的敌人 · 伤害 30% 最大HP」 */
export function itemSummary(item, gauges = []) {
    const out = [];
    if (item.when === 'camp') out.push('战斗外使用', item.xp || !item.stats ? `小队角色获得 ${item.xp} 经验` : '小队角色', ...(item.stats ? [`永久 ${boostText(item.stats)}`] : []));
    else {
        out.push({ ally: '对我方角色使用', enemy: '对敌人使用', tile: '选择地块' }[item.target]);
        if (item.range) out.push(`离最近的友军 ${item.range} 格内`);
        if (item.target === 'tile') out.push(`${item.radius ? `半径 ${item.radius} 格内` : '该格'}的${ITEM_AFFECTS[item.affects]}`);
        const dmg = [item.damage || null, item.damagePct ? `${item.damagePct}% 最大HP` : null].filter(Boolean).join(' + ');
        if (dmg) out.push(`造成 ${dmg} 伤害（无视防御）`);
        for (const e of item.effects) {
            const d = EFFECTS[e.type];
            out.push(e.type === 'heal_pct' ? `恢复 ${e.value}% 最大HP` : e.type === 'temp_hp' ? `临时HP ${e.value}% 最大HP（${e.turns} 回合）` : d.instant ? d.name : `${effectLabel(e)}（${Math.max(1, Number(e.turns) || 1)} 回合）`);
        }
        out.push(...itemGaugeLabels(item, gauges));
    }
    out.push(item.refill ? `每场 ${item.uses} 次` : `共 ${item.uses} 次，用完为止`);
    return out.join(' · ');
}

// ---------------------------------------------------------------- 战斗中

/** 离 (x,y) 最近的我方 / 友军单位有几格 */
function nearest(b, x, y) {
    return Math.min(...alive(b).filter(u => team(u) === 'P' && !u.object).map(u => dist(u.x, u.y, x, y)));
}

const inReach = (b, item, x, y) => !item.range || nearest(b, x, y) <= item.range;

/** 用在这个单位身上不会有任何作用：只恢复生命或只影响变量的道具，而生命已满、变量也不会变化 */
const useless = (item, u) => !item.damage && !item.damagePct && !!(item.effects.length || item.gauges)
    && item.effects.every(e => e.type === 'heal_pct' && u.hp >= u.maxHp) && !itemGaugeChanges(item, u).length;

/** 可以选择的格子（战争迷雾中看不见的敌人不会列出） */
export function itemTiles(b, item) {
    if (item.target === 'tile') {
        const out = [];
        for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) if (inReach(b, item, x, y)) out.push([x, y]);
        return out;
    }
    return alive(b).filter(u => (item.target === 'ally' ? u.side === 'player' && !u.object : team(u) === 'E' && visibleTo(b, 'P', u))
        && !useless(item, u) && inReach(b, item, u.x, u.y)).map(u => [u.x, u.y]);
}

export function itemArea(b, item, x, y) {
    return item.target === 'tile' ? tilesInRange(b, x, y, 0, item.radius) : [[x, y]];
}

/** 会受到影响的单位，包括迷雾里看不见的；用于界面预览时要先过滤 */
export function itemAffected(b, item, x, y) {
    if (item.target !== 'tile') return [unitAt(b, x, y)].filter(Boolean);
    const area = new Set(itemArea(b, item, x, y).map(p => p.join()));
    return alive(b).filter(u => area.has(`${u.x},${u.y}`) && (item.affects === 'all' || (item.affects === 'ally') === (team(u) === 'P')));
}

export function itemDamage(item, t) {
    return item.damage || item.damagePct ? Math.max(1, item.damage + Math.round(t.maxHp * item.damagePct / 100)) : 0;
}

/** 使用道具，返回事件；不消耗任何单位的行动 */
export function useItem(b, item, x, y, rules, rng = Math.random) {
    if (item.when !== 'battle') throw new Error('这个道具只能在战斗外使用');
    if (b.phase !== 'player' || b.result) throw new Error('只能在我方阶段使用道具');
    if (!itemLeft(item, b)) throw new Error(`${item.name}已经用完`);
    if (!itemTiles(b, item).some(([tx, ty]) => tx === x && ty === y)) throw new Error('不能对这里使用');
    const targets = itemAffected(b, item, x, y), area = itemArea(b, item, x, y);
    // 可能打到迷雾里时，没有目标也照常消耗，不泄露迷雾中有没有人
    const blind = item.affects !== 'ally' && fogOn(b, 'P');
    if (!blind && targets.every(t => useless(item, t))) throw new Error('范围内没有可作用的目标');
    // 没有施法者：效果的持续回合按我方阶段计算
    const user = { side: 'player', name: item.name, statuses: [] };
    const results = targets.map(t => {
        const r = { target: ref(t), hpBefore: t.hp, terrain: terrainAt(b, t.x, t.y).name, killed: false };
        if (team(t) === 'E') reveal(b, t);
        const damage = itemDamage(item, t);
        if (damage) {
            const { hpBefore, hpAfter, ...dealt } = applyDamage(t, damage);
            Object.assign(r, { damage, ...dealt });
        }
        if (t.hp > 0 && item.effects.length) {
            r.effects = applyEffects(b, user, t, item.effects, rules, rng);
            if (r.effects.some(e => e.heal != null)) r.heal = r.effects.reduce((n, e) => n + (e.heal || 0), 0);
        }
        if (t.hp > 0 && item.gauges) {
            const changes = applyGaugeChanges(item.gauges, t);
            if (changes.length) r.gauges = changes;
        }
        r.hpAfter = t.hp;
        return r;
    });
    b.itemsUsed = { ...b.itemsUsed, [item.id]: (b.itemsUsed?.[item.id] || 0) + 1 };
    return { type: 'item', turn: b.turn, item: { id: item.id, name: item.name, desc: item.desc || '', target: item.target }, at: { x, y }, area, results };
}

/** 目标区域里有我方看不到的格子 */
export function itemIntoFog(b, item, x, y) {
    if (!fogOn(b, 'P')) return false;
    const seen = visibleTiles(b, 'P');
    return itemArea(b, item, x, y).some(p => !seen.has(p.join()));
}

// ---------------------------------------------------------------- 掉落

/** 0–1 的固定随机数：同一场战斗里同一个敌人的结果不变，撤销或回溯后重打也不能重掷 */
function luck(text) {
    let a = 0x811c9dc5;
    for (const c of text) a = Math.imul(a ^ c.codePointAt(0), 0x01000193);
    a = Math.imul(a ^ (a >>> 15), 0x85ebca6b); a = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
    return ((a ^ (a >>> 16)) >>> 0) / 4294967296;
}

/** 强敌：最大HP 达到场上全部敌人（含已倒下的）平均值的 1.5 倍，或是关键目标 */
export function isElite(b, u) {
    const foes = b.units.filter(x => x.side === 'enemy' && !x.object);
    return !!u.keyTarget || u.maxHp >= ELITE_RATIO * foes.reduce((n, x) => n + x.maxHp, 0) / Math.max(1, foes.length);
}

/** 这个敌人掉落该道具的概率 %：同时符合多条时取最高的 */
export function dropChance(b, item, u) {
    const hit = d => ({ all: true, magic: u.atkType === 'magical', elite: isElite(b, u), type: !!d.id && u.typeId === d.id, unit: u.defId === d.id })[d.from];
    return Math.max(0, ...(item.drops || []).filter(hit).map(d => d.chance));
}

/**
 * 结算新倒下的敌人的掉落，马上可以使用；返回掉落事件。每个敌人只结算一次。
 * 建筑、撤离的单位、手动修改击败的敌人（manual）和迷雾中看不见的敌人不掉落。
 */
export function rollDrops(b, items, { manual = false } = {}) {
    const out = [];
    for (const u of b.units) {
        if (u.side !== 'enemy' || u.hp > 0 || u.looted) continue;
        u.looted = true;
        if (manual || u.object || u.retreated || hiddenFromPlayer(b, u)) continue;
        const got = (items || []).filter(i => luck(`${b.dropSeed}|${u.uid}|${i.id}`) * 100 < dropChance(b, i, u));
        if (!got.length) continue;
        b.itemsGot = { ...b.itemsGot };
        for (const i of got) b.itemsGot[i.id] = (b.itemsGot[i.id] || 0) + 1;
        out.push({ type: 'drop', turn: b.turn, from: { ...ref(u), x: u.x, y: u.y }, items: got.map(i => ({ id: i.id, name: i.name, icon: i.icon })) });
    }
    return out;
}

// ---------------------------------------------------------------- 结束战斗

/**
 * 结束战斗后每种道具的变化。先用自带次数，再用本场掉落，最后用库存；胜利才带走剩下的掉落。
 * @returns {{item:object, left:number, extra:number, used:number, kept:number, lost:number}[]} used：从资料卡扣除的数量
 */
export function settleItems(items, b) {
    return (items || []).map(item => {
        const used = b?.itemsUsed?.[item.id] || 0, got = b?.itemsGot?.[item.id] || 0;
        const base = Math.min(used, item.refill ? item.uses : item.left);
        const fromGot = Math.min(got, used - base), fromExtra = Math.min(item.extra, used - base - fromGot);
        const rest = got - fromGot, win = b?.result === 'victory';
        const fromLeft = item.refill ? 0 : base;
        return { item, left: item.left - fromLeft, extra: item.extra - fromExtra + (win ? rest : 0), used: fromLeft + fromExtra, kept: win ? rest : 0, lost: win ? 0 : rest };
    }).filter(r => r.used || r.kept || r.lost);
}

/** 写回资料卡，返回有变化的道具数 */
export function commitItems(items, b) {
    const list = settleItems(items, b).filter(r => r.used || r.kept);
    for (const { item, left, extra } of list) Object.assign(item, { left, extra });
    return list.length;
}

// ---------------------------------------------------------------- 战斗外

const canGainXp = def => { const g = growthConfig(def.growth); return isGrowing(def) && g.level < g.maxLevel && g.xpRate > 0; };

/** 能对谁使用：只加经验的道具需要开启成长，提高数值的道具只要在小队里 */
export const campTargets = (item, units) => units.filter(item.stats ? inSquad : isGrowing);

/** 战斗外对资料卡里的角色使用，返回结果文字；不能使用时抛出错误且不消耗次数 */
export function useCampItem(item, def) {
    if (item.when !== 'camp') throw new Error('这个道具只能在战斗中使用');
    if (!itemLeft(item)) throw new Error(`${item.name}已经用完`);
    const out = [];
    const stats = item.stats ? giveStats(def, item.stats) : null;
    if (stats) out.push(`永久 ${boostText(stats)}`);
    // 同时提高数值时，没有开启成长或已满级的角色只是得不到经验
    if (!item.stats || (item.xp && canGainXp(def))) {
        const r = giveXp(def, item.xp), gain = gainText(r.gain);
        out.push(`获得 ${r.got} 经验${r.to > r.from ? `，Lv.${r.from} → Lv.${r.to}${gain ? `（${gain}）` : ''}${r.learned.length ? `，${learnText(r.learned)}` : ''}` : ''}`);
    }
    if (!out.length) throw new Error(`${def.name}的数值已经不能再降低`);
    if (item.left > 0) item.left -= 1; else item.extra -= 1;
    return `${def.name}使用${item.name}，${out.join('，')}`;
}
