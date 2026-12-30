// 道具：玩家共用、不消耗行动、有次数限制。定义存在资料卡（profile.items），默认道具见 defaults.js 的 defaultItems。
// 战斗中只在战场上记「本场用了几次」（b.itemsUsed），撤销 / 回溯会一并恢复；结束战斗时才从资料卡扣除不会补满的道具。
import { makeItem } from './defaults.js';
import { EFFECTS, alive, team, dist, tilesInRange, unitAt, visibleTo, visibleTiles, fogOn, applyEffects, applyDamage, reveal, ref, terrainAt, effectLabel } from './engine.js';
import { giveXp, gainText } from './growth.js';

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

/** 补齐字段并限制范围（直接修改并返回） */
export function normalizeItem(item) {
    const d = makeItem({ id: item.id || undefined });
    d.id ||= makeItem().id;
    for (const [k, v] of Object.entries(d)) if (item[k] == null) item[k] = k === 'left' && item.uses != null ? item.uses : v;
    item.name = String(item.name).trim() || '未命名道具';
    item.when = oneOf(ITEM_WHEN, item.when, 'battle');
    item.target = oneOf(ITEM_TARGETS, item.target, 'ally');
    item.affects = oneOf(ITEM_AFFECTS, item.affects, 'enemy');
    item.range = int(item.range, 0, 0, 99);
    item.radius = int(item.radius, 0, 0, 10);
    item.damage = int(item.damage, 0, 0, 9999);
    item.damagePct = int(item.damagePct, 0, 0, 100);
    item.xp = int(item.xp, 0, 0, 99999);
    item.uses = int(item.uses, 1, 1, 99);
    item.left = int(item.left, item.uses, 0, item.uses);
    item.refill = item.when === 'battle' && item.refill !== false;
    item.effects = (Array.isArray(item.effects) ? item.effects : []).filter(e => ITEM_EFFECTS[e?.type]);
    return item;
}

/** 剩余次数；b 为进行中的战场，战斗外不传 */
export function itemLeft(item, b = null) {
    return Math.max(0, (item.refill && b ? item.uses : item.left) - (b?.itemsUsed?.[item.id] || 0));
}

/** 一句话说明，例如「选择地块 · 4 格内 · 半径 1 的敌人 · 伤害 30% 最大HP」 */
export function itemSummary(item) {
    const out = [];
    if (item.when === 'camp') out.push('战斗外使用', `小队角色获得 ${item.xp} 经验`);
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

/** 只会恢复生命的道具，对满血的单位无效 */
const healOnly = item => !item.damage && !item.damagePct && item.effects.length > 0 && item.effects.every(e => e.type === 'heal_pct');

/** 可以选择的格子（战争迷雾中看不见的敌人不会列出） */
export function itemTiles(b, item) {
    if (item.target === 'tile') {
        const out = [];
        for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) if (inReach(b, item, x, y)) out.push([x, y]);
        return out;
    }
    return alive(b).filter(u => (item.target === 'ally' ? u.side === 'player' && !u.object : team(u) === 'E' && visibleTo(b, 'P', u))
        && !(healOnly(item) && u.hp >= u.maxHp) && inReach(b, item, u.x, u.y)).map(u => [u.x, u.y]);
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
    if (!targets.length && !blind) throw new Error('范围内没有可作用的目标');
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

/** 本场用掉的、不会补满的道具：[{ item, used }] */
export function spentItems(items, b) {
    return (items || []).filter(i => !i.refill && b?.itemsUsed?.[i.id]).map(item => ({ item, used: Math.min(item.left, b.itemsUsed[item.id]) }));
}

/** 结束战斗：从资料卡扣除 */
export function commitItems(items, b) {
    const spent = spentItems(items, b);
    for (const { item, used } of spent) item.left -= used;
    return spent.length;
}

// ---------------------------------------------------------------- 战斗外

/** 战斗外对资料卡里的角色使用，返回结果文字；不能使用时抛出错误且不消耗次数 */
export function useCampItem(item, def) {
    if (item.when !== 'camp') throw new Error('这个道具只能在战斗中使用');
    if (!itemLeft(item)) throw new Error(`${item.name}已经用完`);
    const r = giveXp(def, item.xp);
    item.left -= 1;
    const gain = gainText(r.gain);
    return `${def.name}使用${item.name}，获得 ${r.got} 经验${r.to > r.from ? `，Lv.${r.from} → Lv.${r.to}${gain ? `（${gain}）` : ''}` : ''}`;
}
