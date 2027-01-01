// 创作者工具（纯逻辑，浏览器与 Node 共用）：把按名字引用的「战棋设计」JSON 转成资料卡，或反向导出。
// 校验与转换复用 AI 设计助手（designer.js）；这里额外检查拼写错误的字段、无效取值和被修正的数值，因为写卡的 agent 需要明确的反馈，而不是默默兜底。
import { STAT_SCALE, upgradeDesignStats } from './scale.js';
import { makeProfile, defaultRules, defaultItems, makeItem, DEFAULT_TERRAINS } from './defaults.js';
import { skillFrom, SCHEMA, designRules, existingContent, normalizeDesign, growthFrom, applyDesign, designItems, arr, str } from './designer.js';
import { MAX_ACTIONS, usesZone, guardSettings, actionsOf, GAUGE_EFFECTS, enterCost } from './engine.js';
import { isGrowing, BOOST_STATS, growthConfig, XP_TRIGGERS, GROWTH_FOCUS, GROWTH_STATS, canSetLevel } from './growth.js';
import { ITEM_EFFECTS, ITEM_WHEN, ITEM_TARGETS, ITEM_AFFECTS, DROP_FROM, normalizeItem } from './items.js';
import { LOOK_BY, cleanLookWhen } from './roles.js';
import { BUFF_MODES, GAUGE_START, GAUGE_TRIGGERS, GAUGE_LEVELS, normalizeGauge, canUseGauge, SPECIAL_WHO, SPECIAL_AT } from './gauges.js';
import { kitNames, mapSkills, skillsOnMap } from './kit.js';
import { zoneRects } from './zone.js';
import { WHEN, DO, cleanWhen, cleanDo, scriptOut, scriptRefs } from './script.js';
import { setReward } from './campaign.js';
import { TILES, terrainFromTile } from './tiles.js';
import { mapAdvice } from './map-check.js';
import { SPRITES, SPRITE_GROUPS, spriteId } from './sprites.js';
import { isImageUrl, isLocalImage, faceOf, cleanFrame, cleanArtSize, DEFAULT_FACE } from './portraits.js';

export const DESIGN_FORMAT = 'tavern-srpg-design';

const RULE_ENUMS = { formula: 'diminishing|subtract|ratio', toughness: 'all|player|off', airTarget: 'all|antiAir' };
const RULE_SCHEMA = { ...defaultRules(), ...RULE_ENUMS };

const ITEM_SCHEMA = {
    name: '道具名', icon: '🎒', desc: '说明', when: Object.keys(ITEM_WHEN).join('|'), target: Object.keys(ITEM_TARGETS).join('|'),
    range: 4, radius: 1, affects: Object.keys(ITEM_AFFECTS).join('|'), damage: 0, damagePct: 0,
    effects: [{ type: '效果 id', value: 30, turns: 2 }], xp: 0, stats: Object.fromEntries(Object.keys(BOOST_STATS).map(k => [k, 0])), uses: 1, refill: true,
    drops: [{ from: '来源', chance: 15 }], gauges: [{ gauge: '变量名', value: 50 }],
};

const GAUGE_SCHEMA = {
    name: '变量名', icon: '🔥', color: '#rrggbb', desc: '说明', hint: '告诉 AI 怎么描写', max: 100, start: Object.keys(GAUGE_START).join('|'),
    gains: Object.fromEntries(Object.keys(GAUGE_TRIGGERS).map(k => [k, 0])), units: ['单位名'],
    levels: Object.fromEntries(Object.entries(GAUGE_LEVELS).map(([k, l]) => [k, `${l.name}时的描写`])),
};

/** 字段模板：AI 设计助手的格式 + 只有创作者能写的字段。值的类型即字段类型，a|b|c 为可选值 */
export const CREATOR_SCHEMA = (() => {
    const s = JSON.parse(SCHEMA);
    Object.assign(s.units[0], {
        portrait: '', avatar: '',
        face: { ...DEFAULT_FACE }, pose: { ...DEFAULT_FACE }, artSize: 100,
        looks: [{ name: '立绘名', portrait: '', avatar: '', face: { ...DEFAULT_FACE }, pose: { ...DEFAULT_FACE }, artSize: 100, hidden: false, when: { by: 'hp', op: 'lte|gte', value: 50 }, of: '立绘名' }],
        mapReckless: true,
        growth: {
            enabled: true, level: 1, maxLevel: 20, baseXp: 100, stepXp: 20, xpRate: 100, rate: 100,
            focus: Object.keys(GROWTH_FOCUS).join('|'), custom: { ...GROWTH_FOCUS.balanced.gains },
            triggers: Object.fromEntries(Object.entries(XP_TRIGGERS).map(([k, d]) => [k, d.xp])),
        },
    });
    const special = { who: Object.keys(SPECIAL_WHO).join('|'), at: Object.keys(SPECIAL_AT).join('|'), value: 50, after: 0, units: ['单位名'], skill: structuredClone(s.units[0].skills[0]) };
    s.units[0].skills[0].gauges = special.skill.gauges = [{ gauge: '变量名', value: 30 }];
    s.maps[0].roles[0].kit.add = [s.units[0].skills[0]];
    s.maps[0].script[0].do[0].add = [s.units[0].skills[0]];
    Object.assign(s.maps[0], { free: false, reward: { xp: 200, items: [{ item: '道具名', count: 1 }], text: '', repeat: false } });
    s.units[0].skills[0].cost = { gauge: '变量名', amount: 100 };
    s.units[0].skills[0].preMove = false;
    return { format: DESIGN_FORMAT, name: '资料卡名', desc: '一句话简介', ordered: true, rules: RULE_SCHEMA, ...s, items: [ITEM_SCHEMA], gauges: [{ ...GAUGE_SCHEMA, buffs: [{ type: '效果id', value: 30, mode: Object.keys(BUFF_MODES).join('|'), at: 50, flat: false }], specials: [special] }] };
})();

export const isDesign = data => !!data && typeof data === 'object' && data.format === DESIGN_FORMAT;

// ---------------------------------------------------------------- 格式检查

const isEnum = s => typeof s === 'string' && /^[a-z]\w*(\|\w+)+$/i.test(s);
const typeName = v => v === null ? 'null' : Array.isArray(v) ? '数组' : { object: '对象', string: '字符串', number: '数字', boolean: '布尔值' }[typeof v] || typeof v;
const labelOf = (v, i) => `[${typeof v?.name === 'string' && v.name ? v.name : i + 1}]`;

function lint(v, schema, path, errors) {
    const bad = want => errors.push(`${path || '根'} 应为${want}，实际是${typeName(v)}`);
    if (Array.isArray(schema)) {
        if (!Array.isArray(v)) return bad('数组');
        return v.forEach((x, i) => lint(x, schema[0], `${path}${labelOf(x, i)}`, errors));
    }
    if (schema && typeof schema === 'object') {
        if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('对象');
        if (path.endsWith('.legend')) return;
        for (const [k, x] of Object.entries(v)) {
            const at = path ? `${path}.${k}` : k;
            if (!Object.hasOwn(schema, k)) { errors.push(`${at} 不是可用字段（可用：${Object.keys(schema).join('、')}）`); continue; }
            if (path.endsWith('.growth') && k === 'triggers') lintTriggers(x, at, errors);
            else lint(x, schema[k], at, errors);
        }
        return;
    }
    if (typeof v !== typeof schema || (typeof v === 'number' && !Number.isFinite(v))) return bad(typeName(schema));
    if (isEnum(schema) && !schema.split('|').includes(v)) errors.push(`${path} 的值「${v}」无效（可用：${schema.replaceAll('|', '、')}）`);
    if (schema === '#rrggbb' && v && !/^#[0-9a-f]{6}$/i.test(v)) errors.push(`${path} 的颜色「${v}」应写成 #rrggbb`);
}

function lintTriggers(v, path, errors) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return errors.push(`${path} 应为对象，例如 { "kill": 30, "victory": 50 }`);
    for (const [k, x] of Object.entries(v)) {
        if (!Object.hasOwn(XP_TRIGGERS, k)) errors.push(`${path}.${k} 不是可用的经验时机（可用：${Object.keys(XP_TRIGGERS).join('、')}）`);
        else if (x !== false && !(typeof x === 'number' && x >= 0)) errors.push(`${path}.${k} 应为经验值（数字）或 false`);
    }
}

function lintNames(raw, errors) {
    for (const k of ['unitTypes', 'terrains', 'units', 'maps', 'items', 'gauges']) {
        const seen = new Set();
        arr(raw[k]).forEach((x, i) => {
            const name = str(x?.name);
            if (!name) errors.push(`${k}[${i + 1}] 缺少 name`);
            else if (seen.has(name)) errors.push(`${k} 中有两个「${name}」，名字不能重复`);
            seen.add(name);
        });
    }
}

function lintLevel(v, path, errors) {
    if (typeof v === 'number' && !(Number.isInteger(v) && v >= 0 && v <= 999)) errors.push(`${path} 的等级 ${v} 应为 0–999 的整数`);
}

/** 剧情：类型用不到的字段、超出范围的坐标与数值 */
function lintScript(m, at, w, h, errors) {
    arr(m.script).forEach((e, i) => {
        const where = `${at}.script[${str(e?.name) || i + 1}]`;
        const check = (o, defs, clean, path) => {
            const d = Object.hasOwn(defs, o?.type) && defs[o.type];
            if (!d) { if (!o?.type) errors.push(`${path} 缺少 type`); return; } // 写错的 type 由格式检查报告
            for (const k of Object.keys(o)) if (k !== 'type' && !d.fields.includes(k)) errors.push(`${path}.${k} 对 type「${o.type}」没有作用（可用：${d.fields.join('、') || '无'}）`);
            for (const [k, max] of [['x', w], ['y', h]]) if (d.fields.includes(k) && !(Number.isInteger(o[k]) && o[k] >= 1 && o[k] <= max)) errors.push(`${path}.${k} 应为 1–${max} 的整数`);
            if (d.fields.includes('zone')) arr(o.zone).forEach(z => {
                const { x, y, w: zw = 1, h: zh = 1 } = z || {};
                if (![x, y, zw, zh].every(Number.isInteger) || x < 1 || y < 1 || zw < 1 || zh < 1 || x + zw - 1 > w || y + zh - 1 > h) errors.push(`${path}.zone 超出地图（x、y 是左上角，从 1 开始；地图为 ${w}×${h}）`);
            });
            const { x, y, zone, show, add, ...rest } = o; // add 里的技能由 buildGauges 检查
            if (o.type === 'skills') {
                const wrong = o.mode === 'add' ? ['all', 'skills', 'attack', 'reason'] : o.mode === 'unlock' ? ['add', 'reason'] : ['add'];
                for (const k of wrong) if (k in o) errors.push(`${path}.${k} 对 mode「${o.mode || 'lock'}」没有作用`);
            }
            lintChanged(rest, clean(rest, { w, h }), path, errors);
            if (o.level) lintLevel(o.level, `${path}.level`, errors);
        };
        check(e?.when, WHEN, cleanWhen, `${where}.when`);
        arr(e?.do).forEach((a, j) => check(a, DO, cleanDo, `${where}.do[${j + 1}]`));
    });
}

function lintMaps(raw, errors) {
    for (const m of arr(raw.maps)) {
        const at = `maps[${str(m?.name)}]`;
        const rows = Array.isArray(m?.rows) ? m.rows : [];
        if (!rows.length) { errors.push(`${at} 缺少 rows（地图网格）`); continue; }
        const h = rows.length, w = Array.from(String(rows[0])).length;
        if (w < 3 || h < 3 || w > 40 || h > 40) errors.push(`${at} 的尺寸 ${w}×${h} 超出范围（3–40）`);
        rows.forEach((r, i) => {
            const n = Array.from(String(r)).length;
            if (n !== w) errors.push(`${at}.rows 第 ${i + 1} 行有 ${n} 个字符，第 1 行有 ${w} 个，每行必须一样长`);
            if (/\s/.test(r)) errors.push(`${at}.rows 第 ${i + 1} 行含有空格，请换成别的字符`);
        });
        if (m.w != null && m.w !== w) errors.push(`${at}.w 是 ${m.w}，但 rows 每行有 ${w} 个字符`);
        if (m.h != null && m.h !== h) errors.push(`${at}.h 是 ${m.h}，但 rows 有 ${h} 行`);
        const legend = m.legend && typeof m.legend === 'object' ? m.legend : {};
        for (const [k, v] of Object.entries(legend)) {
            if (Array.from(k).length !== 1) errors.push(`${at}.legend 的键「${k}」必须是单个字符`);
            if (typeof v !== 'string') errors.push(`${at}.legend「${k}」应为地形名`);
        }
        const missing = new Set(rows.flatMap(r => Array.from(String(r))).filter(c => !/\s/.test(c) && !Object.hasOwn(legend, c)));
        if (missing.size) errors.push(`${at}.rows 用到的字符「${[...missing].join('、')}」没有写在 legend 里`);
        for (const [k, v] of Object.entries(m.levels && typeof m.levels === 'object' ? m.levels : {})) lintLevel(v, `${at}.levels.${k}`, errors);
        arr(m.zone).forEach((z, i) => {
            const { x, y, w: zw = 1, h: zh = 1 } = z || {};
            if (![x, y, zw, zh].every(Number.isInteger) || x < 1 || y < 1 || zw < 1 || zh < 1 || x + zw - 1 > w || y + zh - 1 > h) errors.push(`${at}.zone[${i + 1}] 超出地图（x、y 是左上角，从 1 开始；地图为 ${w}×${h}）`);
        });
        lintScript(m, at, w, h, errors);
        const f = m.mission?.fallback;
        for (const [path, g] of [['mission', m.mission], ['mission.fallback', f]]) for (const [k, min] of [['need', 0], ['hold', 1], ['lossLimit', 1]]) {
            const v = g?.[k];
            if (typeof v === 'number' && !(Number.isInteger(v) && v >= min && v <= 99)) errors.push(`${at}.${path}.${k} 应为 ${min}–99 的整数`);
        }
        if (f && !f.type) errors.push(`${at}.mission.fallback 缺少 type`);
        if (f?.type && f.type === (m.mission.type || 'annihilate')) errors.push(`${at}.mission.fallback.type 不能和主要任务相同`);
        arr(m.placements).forEach((p, i) => { if (typeof p?.leg === 'number' && !(Number.isInteger(p.leg) && p.leg >= 0 && p.leg <= 40)) errors.push(`${at}.placements[${str(p?.unit) || i + 1}].leg 应为 0–40 的整数`); });
        for (const [k, list] of [['placements', m.placements], ['reinforcements', m.reinforcements]]) arr(list).forEach((p, i) => {
            const { x, y } = p || {};
            if (p?.level != null) lintLevel(p.level, `${at}.${k}[${str(p?.unit) || i + 1}].level`, errors);
            if (!Number.isInteger(x) || !Number.isInteger(y) || x < 1 || y < 1 || x > w || y > h) errors.push(`${at}.${k}[${str(p?.unit) || i + 1}] 的坐标 (${x},${y}) 不在地图内（x 1–${w}，y 1–${h}）`);
        });
    }
}

/** 数字、布尔和枚举写进去之后变了，说明超出范围或与其他字段冲突 */
function lintChanged(rawItem, item, path, errors, skip = []) {
    for (const [k, v] of Object.entries(rawItem || {})) {
        if (skip.includes(k) || !Object.hasOwn(item, k) || !['number', 'boolean'].includes(typeof v) || typeof item[k] !== typeof v || item[k] === v) continue;
        errors.push(`${path}.${k} 的值 ${v} 超出范围或与其他字段冲突，会变成 ${item[k]}`);
    }
}

// ---------------------------------------------------------------- 设计 → 资料卡

/** 道具 / 技能的「影响变量」；gauges 为 [{ id, name }] */
function changesFrom(r, gauges, at, errors) {
    return arr(r?.gauges).map(c => {
        const g = gauges.find(x => x.name === str(c?.gauge));
        if (!g) errors.push(`${at}.gauges 的变量「${str(c?.gauge)}」没有写在顶层的 gauges 里`);
        else if (!Number(c.value)) errors.push(`${at}.gauges 的 value 应为非零数字`);
        else return { gauge: g.id, value: c.value };
        return null;
    }).filter(Boolean);
}

/** 挑战顺序与通过奖励；奖励里的道具按名字引用，可以是自带道具 */
function buildCampaign(raw, errors, profile) {
    if (raw.ordered === true) profile.ordered = true;
    for (const r of arr(raw.maps)) {
        const m = profile.maps.find(x => x.name === str(r?.name)), at = `maps[${str(r?.name)}].reward`, w = r?.reward;
        if (!m) continue;
        if (r.free === true) m.free = true;
        if (!w || typeof w !== 'object') continue;
        const items = arr(w.items).flatMap((x, i) => {
            const item = profile.items.find(q => q.name === str(x?.item)), count = x?.count ?? 1;
            if (!item) errors.push(`${at}.items 的道具「${str(x?.item)}」不存在（可用：${profile.items.map(q => q.name).join('、') || '无'}）`);
            if (!(Number.isInteger(count) && count >= 1 && count <= 99)) errors.push(`${at}.items[${i + 1}].count 应为 1–99 的整数`);
            return item ? [{ item: item.id, count }] : [];
        });
        if (typeof w.xp === 'number' && !(Number.isInteger(w.xp) && w.xp >= 0 && w.xp <= 99999)) errors.push(`${at}.xp 应为 0–99999 的整数`);
        setReward(m, { ...w, items });
    }
}

/** 省略 items 时使用自带道具；写了就只有写的这些（空数组＝没有道具） */
function buildItems(raw, errors, profile) {
    if (!Array.isArray(raw.items)) return defaultItems();
    return raw.items.filter(r => str(r?.name)).map(r => {
        const at = `items[${str(r.name)}]`;
        for (const e of arr(r.effects)) if (!ITEM_EFFECTS[e?.type]) errors.push(`${at} 的效果「${str(e?.type)}」不能用于道具（可用：${Object.keys(ITEM_EFFECTS).join('、')}）`);
        const effects = arr(r.effects).filter(e => ITEM_EFFECTS[e?.type])
            .map(e => ({ type: e.type, value: e.value ?? ITEM_EFFECTS[e.type].value ?? 0, turns: ITEM_EFFECTS[e.type].instant ? 0 : e.turns ?? 2 }));
        const drops = arr(r.drops).map(d => {
            const from = str(d?.from), chance = d?.chance ?? 10;
            if (typeof chance === 'number' && (chance < 0 || chance > 100)) errors.push(`${at}.drops 的 chance 应在 0–100 之间`);
            if (Object.hasOwn(DROP_FROM, from)) return { from, id: '', chance };
            const unit = profile.units.find(u => u.name === from && u.side === 'enemy' && u.kind !== 'object'), type = profile.unitTypes.find(t => t.name === from);
            if (unit || type) return { from: unit ? 'unit' : 'type', id: (unit || type).id, chance };
            errors.push(`${at}.drops 的来源「${from}」应为 ${Object.keys(DROP_FROM).join('、')}，或敌方单位名、兵种名`);
            return null;
        }).filter(Boolean);
        const gauges = changesFrom(r, profile.gauges, at, errors);
        const item = normalizeItem(makeItem({ ...structuredClone(r), gauges, drops, id: hashId('item', str(r.name)), effects, left: r.uses ?? 1 }));
        if (r.stats && item.when !== 'camp') errors.push(`${at}.stats 只能用于战斗外道具（when: camp）`);
        lintChanged(r.stats, { ...r.stats, ...Object.fromEntries(Object.keys(BOOST_STATS).filter(k => r.stats?.[k]).map(k => [k, item.stats?.[k] ?? 0])) }, `${at}.stats`, errors);
        lintChanged(r, item, at, errors, item.when === 'camp' ? ['refill'] : []);
        if (item.when === 'camp' ? !item.xp && !item.stats : !item.damage && !item.damagePct && !effects.length && !gauges.length) errors.push(`${at} 没有任何效果（战斗外道具写 xp 或 stats，战斗道具写 damage、damagePct、effects 或 gauges）`);
        return item;
    });
}

/** 变量的特殊行动；技能写法同 units[].skills */
function specialsFrom(r, at, unit, errors, known, types) {
    return arr(r.specials).map((s, i) => {
        const where = `${at}.specials[${str(s?.skill?.name) || i}]`, warnings = [];
        const gauges = changesFrom(s?.skill, known, `${where}.skill`, errors);
        if (s?.skill?.kind === 'support' && !arr(s.skill.effects).length && !gauges.length) { errors.push(`${where} 没有任何效果（写 skill.effects，或用 skill.gauges 改变目标的变量）`); return null; }
        if (s?.after && s.who !== 'self') errors.push(`${where}.after 只能用于 who: self；要改变目标的变量请写 skill.gauges`);
        const skill = skillFrom(s?.skill, { name: `${str(r.name)}的特殊行动` }, warnings, n => types.find(t => t.name === n));
        errors.push(...warnings);
        if (!skill) { if (!warnings.length) errors.push(`${where}.skill 缺少 name`); return null; }
        if (gauges.length) skill.gauges = gauges;
        lintChanged(s.skill, skill, `${where}.skill`, errors);
        const max = Number(r.max ?? 100);
        if (['gte', 'lte'].includes(s.at) && !(s.value >= 0 && s.value <= max)) errors.push(`${where}.value 应在 0–${max} 之间`);
        const units = arr(s.units).map(n => { const u = unit(n); if (!u) errors.push(`${where}.units 里的单位「${str(n)}」不存在`); return u?.id; }).filter(Boolean);
        const id = hashId('sp', `${str(r.name)}/${i}/${skill.name}`);
        return { who: s.who, at: s.at, value: s.value, after: s.after, units, id, skill: { ...skill, id } };
    }).filter(Boolean);
}

/** 变量按数值提供的增益 */
function buffsFrom(r, at, errors) {
    const max = Number(r.max ?? 100);
    return arr(r.buffs).filter((e, i) => {
        const where = `${at}.buffs[${i}]`;
        if (!Object.hasOwn(GAUGE_EFFECTS, str(e?.type))) { errors.push(`${where}.type「${str(e?.type)}」无效，可用：${Object.keys(GAUGE_EFFECTS).join('、')}`); return false; }
        if (!(e.value > 0)) errors.push(`${where}.value 应为正数（降低属性请用 _down 类效果）`);
        if (['step', 'gte', 'lte'].includes(e.mode) && !(e.at >= (e.mode === 'step' ? 1 : 0) && e.at <= max)) errors.push(`${where}.at 应在 ${e.mode === 'step' ? 1 : 0}–${max} 之间`);
        return true;
    });
}

/** 自定义变量，以及技能对它们的消耗与影响（直接写到 profile 的技能上） */
function buildGauges(raw, errors, profile) {
    const unit = n => profile.units.find(u => u.name === str(n));
    const list = arr(raw.gauges).filter(r => str(r?.name)), known = list.map(r => ({ id: hashId('gauge', str(r.name)), name: str(r.name) }));
    const gauges = list.map(r => {
        const at = `gauges[${str(r.name)}]`;
        const units = arr(r.units).map(n => {
            const u = unit(n);
            if (!u) errors.push(`${at}.units 里的单位「${str(n)}」不存在`);
            else if (!canUseGauge(u)) errors.push(`${at}.units 里的「${u.name}」不是小队中的我方角色（需要 side: player、squad: true）`);
            else return u.id;
            return null;
        }).filter(Boolean);
        const g = normalizeGauge({ ...structuredClone(r), id: hashId('gauge', str(r.name)), units, buffs: buffsFrom(r, at, errors), specials: specialsFrom(r, at, unit, errors, known, profile.unitTypes) });
        lintChanged(r, g, at, errors);
        lintChanged(r.gains, g.gains, `${at}.gains`, errors);
        return g;
    });
    // 关卡给的技能：写法有误而被跳过时，前面已经报告过
    for (const r of arr(raw.maps)) {
        const m = profile.maps.find(x => x.name === str(r?.name)), built = m ? mapSkills(m) : [];
        const wrote = [...arr(r?.roles).map(x => [arr(x?.kit?.add), `roles[${str(x?.unit)}].kit.add`, str(x?.unit)]),
            ...arr(r?.script).flatMap((e, i) => arr(e?.do).filter(a => a?.type === 'skills' && a.mode === 'add').map(a => [arr(a.add), `script[${str(e.name) || i + 1}].add`, str(a.who)]))].flatMap(([list, at, who]) => list.map(s => [s, at, who]));
        if (wrote.length !== built.length) continue;
        wrote.forEach(([s, at, who], i) => {
            const sk = built[i], where = `maps[${m.name}].${at}[${sk.name}]`, u = unit(who), changes = changesFrom(s, known, where, errors);
            lintChanged(s, sk, where, errors);
            if (changes.length) sk.gauges = changes;
            if (!s.cost) return;
            const g = gauges.find(x => x.name === str(s.cost.gauge)), amount = s.cost.amount ?? g?.max;
            if (!g) errors.push(`${where}.cost 的变量「${str(s.cost.gauge)}」没有写在 gauges 里`);
            else if (u && !g.units.includes(u.id)) errors.push(`${where}.cost：「${u.name}」没有启用「${g.name}」，请加到它的 units 里`);
            else if (!(amount >= 1 && amount <= g.max)) errors.push(`${where}.cost.amount 应在 1–${g.max} 之间`);
            else sk.cost = { gauge: g.id, amount };
        });
    }
    for (const r of arr(raw.units)) for (const s of arr(r?.skills)) {
        const where = `units[${str(r.name)}].skills[${str(s?.name)}]`, at = `${where}.cost`, u = unit(r.name), sk = u?.skills.find(x => x.name === str(s?.name));
        const changes = changesFrom(s, known, where, errors);
        if (sk && changes.length) sk.gauges = changes;
        if (!s?.cost) continue;
        const g = gauges.find(x => x.name === str(s.cost.gauge)), amount = s.cost.amount ?? g?.max;
        if (!g) errors.push(`${at} 的变量「${str(s.cost.gauge)}」没有写在 gauges 里`);
        else if (!u || !g.units.includes(u.id)) errors.push(`${at}：该单位没有启用「${g.name}」，请加到它的 units 里`);
        else if (!(amount >= 1 && amount <= g.max)) errors.push(`${at}.amount 应在 1–${g.max} 之间`);
        else if (sk) sk.cost = { gauge: g.id, amount: Math.round(amount) };
    }
    return gauges;
}

/** 图片地址与取景：单位自己的，或它的某套立绘 */
function picturesFrom(r, to, at, errors) {
    for (const k of ['portrait', 'avatar']) {
        const v = str(r[k]);
        if (k === 'avatar' && !v) continue;
        if (['', 'none', 'user', 'char'].includes(v) || spriteId(v) || (isImageUrl(v) && !isLocalImage(v))) to[k] = v;
        else if (v.startsWith('sprite:')) errors.push(`${at}.${k} 没有自带素材「${v.slice(7)}」，可用：${Object.keys(SPRITES).join('、')}`);
        else errors.push(`${at}.${k} 应为 user、char、none、sprite:素材名，或 http(s) / data:image 图片地址；写本地文件时要用命令行工具处理`);
    }
    if (r.artSize != null) {
        const n = Number(r.artSize);
        if (!(n >= 50 && n <= 300)) errors.push(`${at}.artSize 应在 50–300 之间`);
        else if (cleanArtSize(n)) to.artSize = cleanArtSize(n);
    }
    for (const [k, clean] of [['face', () => faceOf(r)], ['pose', () => cleanFrame(r.pose)]]) if (r[k] && typeof r[k] === 'object') {
        to[k] = clean();
        lintChanged(r[k], to[k], `${at}.${k}`, errors);
    }
}

/** 图片还原成设计；只在本机有效的地址去掉 */
function picturesOut(u, r) {
    for (const k of ['portrait', 'avatar']) if (isLocalImage(r[k]) || r[k]?.startsWith('char:')) delete r[k];
    if ((r.avatar || (r.portrait && !u.avatar)) && u.face) r.face = faceOf(u);
    if (r.portrait && u.pose) r.pose = cleanFrame(u.pose);
    return r;
}

/** 由内容决定的 id：同一份设计反复生成得到相同的 id，更新角色卡时不会打乱已有的绑定和存档 */
function hashId(prefix, text) {
    let a = 0x811c9dc5, b = 0x9e3779b9;
    for (const c of text) { const n = c.codePointAt(0); a = Math.imul(a ^ n, 0x01000193); b = Math.imul(b ^ n, 0x5bd1e995) ^ (b >>> 13); }
    return `${prefix}_${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

function stableIds(profile) {
    const ids = new Map();
    const name = (item, prefix, text) => ids.set(item.id, hashId(prefix, text));
    const builtin = new Set(DEFAULT_TERRAINS.map(t => t.id));
    profile.unitTypes.forEach(t => name(t, 'type', t.name));
    profile.terrains.forEach(t => { if (!builtin.has(t.id)) name(t, 'ter', t.name); });
    profile.units.forEach(u => {
        name(u, 'unit', u.name);
        u.traits.forEach((t, i) => name(t, 'trait', `${u.name}/${i}/${t.name}`));
        u.looks?.forEach(l => name(l, 'look', `${u.name}/${l.name}`));
        u.skills.forEach((s, i) => name(s, 'sk', `${u.name}/${i}/${s.name}`));
    });
    profile.maps.forEach(m => { name(m, 'map', m.name); m.reinforcements.forEach((w, i) => name(w, 'wave', `${m.name}/${i}`)); m.script?.forEach((e, i) => name(e, 'ev', `${m.name}/${i}`)); mapSkills(m).forEach((s, i) => name(s, 'sk', `${m.name}/add/${i}/${s.name}`)); });
    return JSON.parse(JSON.stringify(profile).replace(/"([a-z]+_[a-z0-9]+)"/g, (all, id) => ids.has(id) ? `"${ids.get(id)}"` : all));
}

/**
 * @param {object} raw 设计 JSON
 * @param {{id?:string, entries?:{book:string,uid:number,label:string,keys:string[]}[]|null}} [opt]
 *   id：沿用角色卡里已有资料卡的 id；entries：角色卡内嵌世界书的条目，null 表示没有提供角色卡
 * @returns {{profile:object, errors:string[], hints:string[]}} errors 应当改正；hints 供参考
 */
export function buildFromDesign(raw, { id, entries = null } = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('设计文件应为一个 JSON 对象');
    const errors = [], hints = [];
    const scaled = upgradeDesignStats(raw);
    if (scaled !== raw) { raw = scaled; hints.push(`设计用的是旧版的小数值（HP 几十），已按 ${STAT_SCALE} 倍换算 HP、攻防与固定伤害；建议把设计文件改成新量级`); }
    if (raw.format !== DESIGN_FORMAT) errors.push(`format 应为 "${DESIGN_FORMAT}"`);
    if (!str(raw.name)) errors.push('缺少 name（资料卡名）');
    lint(raw, CREATOR_SCHEMA, '', errors);
    lintNames(raw, errors);
    lintMaps(raw, errors);

    // 与自带地形同名的设计地形会取代自带的；没定义但有同名预设（沙滩、地牢墙壁…）的地形直接用预设
    const own = new Set(arr(raw.terrains).map(t => str(t?.name)));
    const base = makeProfile({ terrains: structuredClone(DEFAULT_TERRAINS).filter(t => !own.has(t.name)) });
    const wanted = new Set(arr(raw.maps).flatMap(m => Object.values(m?.legend || {}).map(v => str(v))));
    for (const t of Object.values(TILES)) {
        if (wanted.has(t.name) && !own.has(t.name) && !base.terrains.some(x => x.name === t.name)) base.terrains.push(terrainFromTile(t.id, `ter_${t.id}`));
    }

    const design = normalizeDesign(raw, base, { entries: entries || [] });
    for (const w of design.warnings) if (entries || !w.includes('的世界书条目「')) errors.push(w);
    if (!entries && arr(raw.units).some(u => str(u?.wbEntry))) hints.push('没有提供角色卡，无法检查 wbEntry 对应的世界书条目');

    const named = k => arr(raw[k]).filter(x => str(x?.name));
    named('terrains').forEach((r, i) => lintChanged(r, design.terrains[i], `terrains[${r.name}]`, errors));
    named('units').forEach((r, i) => {
        const u = design.units[i], at = `units[${r.name}]`;
        lintChanged(r, u, at, errors, ['squad', 'mapReckless', ...(u.kind === 'object' ? ['atk', 'matk', 'agi', 'mov', 'tough', 'flying', 'antiAir', 'actions'] : [])]);
        if (u.kind !== 'object' && r.actions != null && r.actions !== actionsOf(u)) errors.push(`${at}.actions 应为 1–${MAX_ACTIONS} 的整数`);
        if (u.kind !== 'object') for (const sk of arr(r.skills)) { const got = u.skills.find(x => x.name === str(sk?.name)); if (got) lintChanged(sk, got, `${at}.skills[${sk.name}]`, errors); }
        picturesFrom(r, u, at, errors);
        const looks = arr(r.looks), names = looks.map(l => str(l?.name));
        looks.forEach((l, j) => {
            const where = `${at}.looks[${names[j] || j + 1}]`;
            if (!names[j]) return errors.push(`${where} 缺少 name`);
            if (names.indexOf(names[j]) !== j) return errors.push(`${where} 重复，同一单位的立绘不能同名`);
            if (!str(l.portrait) && !str(l.avatar)) errors.push(`${where} 没有图片（写 portrait）`);
            picturesFrom(l, u.looks.find(x => x.name === names[j]), where, errors);
        });
        if (r.growth && typeof r.growth === 'object') lintChanged(r.growth, growthFrom(r.growth), `${at}.growth`, errors); // squad 与 growth 的冲突由 normalizeDesign 报告
    });

    applyDesign(base, design, new Set(designItems(design).map(d => d.item.id)));
    const rules = raw.rules && typeof raw.rules === 'object' ? raw.rules : {};
    Object.assign(base, {
        name: str(raw.name) || '未命名资料卡', desc: str(raw.desc),
        rules: Object.fromEntries(Object.entries(defaultRules()).map(([k, d]) => [k, typeof rules[k] === typeof d ? rules[k] : d])),
    });
    const profile = stableIds(base);
    profile.gauges = buildGauges(raw, errors, profile);
    profile.items = buildItems(raw, errors, profile);
    buildAutoLooks(raw, errors, profile);
    buildCampaign(raw, errors, profile);
    profile.id = id || hashId('profile', profile.name);
    hints.push(...adviceFor(profile));
    return { profile, errors: [...new Set(errors)], hints };
}

/** 战损等差分的条件：变量与配合的立绘按名称引用 */
function buildAutoLooks(raw, errors, profile) {
    for (const r of arr(raw.units)) for (const l of arr(r?.looks)) {
        const u = profile.units.find(x => x.name === str(r.name)), look = u?.looks?.find(x => x.name === str(l?.name)), at = `units[${str(r?.name)}].looks[${str(l?.name)}]`;
        if (!look) continue;
        if (!l.when) { if (l.of) errors.push(`${at}.of 只能和 when 一起写`); continue; }
        const by = str(l.when.by) || 'hp', g = Object.hasOwn(LOOK_BY, by) ? null : profile.gauges.find(x => x.name === by);
        if (!g && !Object.hasOwn(LOOK_BY, by)) { errors.push(`${at}.when.by 应为 ${Object.keys(LOOK_BY).join('、')}，或顶层 gauges 里的变量名`); continue; }
        if (g && !g.units.includes(u.id)) errors.push(`${at}.when.by：「${u.name}」不在变量「${g.name}」的 units 里`);
        look.when = cleanLookWhen({ ...l.when, by: g?.id || by });
        if (l.when.value != null && look.when.value !== l.when.value || g && look.when.value > g.max) errors.push(`${at}.when.value 应为 0–${g ? g.max : by === 'hp' ? 100 : 999999} 的整数`);
        const of = str(l.of) && u.looks.find(x => x.name === str(l.of) && x !== look);
        if (of) look.of = of.id; else if (l.of) errors.push(`${at}.of：「${u.name}」没有立绘「${str(l.of)}」`);
    }
}

/** 不算错误、但很可能不是本意的地方 */
function adviceFor(p) {
    const out = [];
    const defs = new Map(p.units.map(u => [u.id, u]));
    const used = new Set();
    for (const m of p.maps) {
        const at = `地图「${m.name}」`;
        const all = [...m.placements, ...m.reinforcements].map(q => ({ ...q, def: defs.get(q.unitId) }));
        all.forEach(q => used.add(q.unitId));
        scriptRefs(m.script).units.forEach(id => used.add(id));
        for (const q of all) if (q.level && !canSetLevel(q.def)) out.push(`${at}：「${q.def.name}」是小队成员或建筑，关卡等级对它无效`);
        const mine = all.filter(q => q.def.side === 'player' && q.def.kind !== 'object');
        out.push(...mapAdvice(m, p.units, p.terrains).map(x => `${at}：${x}`));
        if (p.rules.airTarget === 'antiAir' && all.some(q => q.def.side === 'enemy' && q.def.flying) && !mine.some(q => q.def.flying || q.def.antiAir || q.def.skills.some(s => s.antiAir))) out.push(`${at}：有飞行敌人，但我方没有对空手段`);
    }
    if (!p.maps.length) out.push('还没有地图，玩家需要自己新建地图才能开战');
    for (const u of p.units) {
        const late = (u.skills || []).filter(s => s.learn), max = u.squad ? growthConfig(u.growth).maxLevel : 0;
        if (late.length && u.squad && !isGrowing(u)) out.push(`「${u.name}」没有开启成长，等级不会提高，学不会${late.map(s => `【${s.name}】`).join('')}（写 growth，或去掉 learn）`);
        else if (max && late.some(s => s.learn > max)) out.push(`「${u.name}」的等级上限是 ${max}，学不会${late.filter(s => s.learn > max).map(s => `【${s.name}】`).join('')}`);
    }
    const idle = p.units.filter(u => !used.has(u.id));
    if (p.maps.length && idle.length) out.push(`没有出现在任何地图上的单位：${idle.map(u => u.name).join('、')}`);
    if (p.units.some(u => u.side === 'player' && u.kind !== 'object') && !p.units.some(u => /\{\{(user|char)\}\}/.test(`${u.name}${u.aliases}`))) out.push('没有单位的 aliases 写了 {{user}} 或 {{char}}；给玩家和角色本人的单位写上，AI 才能把棋子和故事里的人对上');
    return out;
}

// ---------------------------------------------------------------- 预览

const glyphs = '123456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** 文字版地图：地形用设计里的字符，棋子换成编号，方便 agent 自查 */
export function previewMap(raw, name) {
    const m = arr(raw.maps).find(x => str(x?.name) === name);
    if (!m) return '';
    const grid = arr(m.rows).map(r => Array.from(String(r)));
    const taken = new Set(grid.flat()), marks = [...glyphs].filter(c => !taken.has(c));
    const units = new Map(), lines = [];
    for (const p of arr(m.placements)) {
        if (!units.has(p.unit)) units.set(p.unit, { mark: marks[units.size] || '?', at: [] });
        const u = units.get(p.unit);
        u.at.push(`(${p.x},${p.y})`);
        if (grid[p.y - 1]?.[p.x - 1] != null) grid[p.y - 1][p.x - 1] = u.mark;
    }
    lines.push(`【${name}】${grid[0]?.length || 0}×${grid.length}`, ...grid.map((r, y) => `${String(y + 1).padStart(3)} ${r.join('')}`));
    lines.push(`    地形：${Object.entries(m.legend || {}).map(([k, v]) => `${k}=${v}`).join(' ')}`);
    lines.push(`    单位：${[...units].map(([n, u]) => `${u.mark}=${n}${u.at.join('')}`).join(' ') || '无'}`);
    if (arr(m.reinforcements).length) lines.push(`    增援：${arr(m.reinforcements).map(r => `${r.unit}×${r.count ?? 1}(${r.x},${r.y}) 第 ${r.startTurn ?? 2} 回合起${r.level ? ` Lv.${r.level}` : ''}`).join('；')}`);
    if (m.levels) lines.push(`    等级：${[['enemy', '敌人'], ['ally', '友军']].filter(([k]) => m.levels[k]).map(([k, n]) => `${n} Lv.${m.levels[k]}`).join('、') || '无'}`);
    return lines.join('\n');
}

// ---------------------------------------------------------------- 资料卡 → 设计

const pickKeys = (item, schema, defaults = {}) => Object.fromEntries(Object.keys(schema)
    .filter(k => item[k] != null && item[k] !== '' && typeof item[k] !== 'object' && item[k] !== defaults[k]).map(k => [k, item[k]]));
const effectsOut = list => (list || []).map(({ type, value, turns, flat }) => ({ type, ...(value != null ? { value } : {}), ...(turns ? { turns } : {}), ...(flat ? { flat } : {}) }));

/** 把资料卡（例如创作者在界面里调整过的）还原成设计 JSON */
export function designFromProfile(p) {
    const S = CREATOR_SCHEMA, name = (list, id) => list.find(x => x.id === id)?.name;
    const skillOut = (s, usable = () => true) => ({ ...pickKeys(s, S.units[0].skills[0]), ...typeOut(s), ...(typeof s.preMove === 'boolean' ? { preMove: s.preMove } : {}), effects: effectsOut(s.effects), ...changesOut(s), ...(s.cost && name(p.gauges || [], s.cost.gauge) && usable(p.gauges.find(g => g.id === s.cost.gauge)) ? { cost: { gauge: name(p.gauges, s.cost.gauge), amount: s.cost.amount } } : {}) });
    const same = (a, b) => JSON.stringify(pickKeys(a, S.terrains[0])) === JSON.stringify(pickKeys(b, S.terrains[0])) && !(a.effects || []).length;
    const changesOut = x => { const l = (x.gauges || []).map(c => ({ gauge: name(p.gauges || [], c.gauge), value: c.value })).filter(c => c.gauge); return l.length ? { gauges: l } : {}; };
    const typeOut = s => s.typeId && name(p.unitTypes || [], s.typeId) ? { type: name(p.unitTypes, s.typeId) } : {};
    const lookName = (id, look) => look && out.units.find(u => u.name === name(p.units, id))?.looks?.find(l => l.name === name(p.units.find(u => u.id === id).looks || [], look))?.name || '';
    const mapChars = '.#~^=*+%&@oxabcdefghijklmnpqrstuvwyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const out = { format: DESIGN_FORMAT, name: p.name, desc: p.desc || '' };
    const rules = Object.fromEntries(Object.entries(defaultRules()).filter(([k, d]) => p.rules?.[k] != null && p.rules[k] !== d).map(([k]) => [k, p.rules[k]]));
    if (Object.keys(rules).length) out.rules = rules;
    if (p.ordered) out.ordered = true;
    out.unitTypes = (p.unitTypes || []).map(t => ({ ...pickKeys(t, S.unitTypes[0]), vs: Object.entries(t.vs || {}).filter(([id]) => name(p.unitTypes, id)).map(([id, v]) => ({ target: name(p.unitTypes, id), ...v })) }));
    out.terrains = (p.terrains || []).filter(t => !DEFAULT_TERRAINS.some(d => d.name === t.name && same(t, d))).map(t => ({ ...pickKeys(t, S.terrains[0]), ...(t.effects?.length ? { effects: effectsOut(t.effects) } : {}) }));
    out.units = (p.units || []).map(u => {
        const r = pickKeys(u, S.units[0], { mapReckless: true, squad: false, hero: false, actions: 1 });
        if (u.kind === 'object') for (const k of ['atk', 'matk', 'agi', 'mov', 'tough', 'flying', 'antiAir', 'ai']) delete r[k];
        if (u.typeId && name(p.unitTypes || [], u.typeId)) r.type = name(p.unitTypes, u.typeId);
        picturesOut(u, r);
        const whenOut = ({ when: w, of }) => {
            if (!w) return {};
            const by = Object.hasOwn(LOOK_BY, w.by) ? w.by : name((p.gauges || []).filter(g => g.units.includes(u.id)), w.by);
            return by && (!of || name(u.looks, of)) ? { when: { ...w, by }, ...(of ? { of: name(u.looks, of) } : {}) } : { hidden: true }; // 变量或配合的立绘已删除：只留图片
        };
        const looks = (u.looks || []).map(l => picturesOut(l, { ...pickKeys(l, S.units[0].looks[0], { of: l.of }), ...whenOut(l) })).filter(l => l.portrait || l.avatar);
        if (looks.length) r.looks = looks;
        if (u.wb?.label) r.wbEntry = u.wb.label;
        if (u.traits?.length) r.traits = u.traits.map(t => ({ name: t.name, desc: t.desc || '', effects: effectsOut(t.effects) }));
        if (u.skills?.length) r.skills = u.skills.map(s => skillOut(s, g => g.units.includes(u.id)));
        if (u.growth && canSetLevel(u)) {
            const g = growthConfig(u.growth);
            r.growth = { enabled: false, level: g.level, rate: g.rate, focus: g.focus, ...(g.focus === 'custom' ? { custom: { ...g.custom } } : {}) };
        } else if (u.growth?.enabled) {
            const g = growthConfig(u.growth);
            r.growth = { ...pickKeys(g, S.units[0].growth), triggers: Object.fromEntries(Object.entries(g.triggers).map(([k, t]) => [k, t.on ? t.xp : false])) };
            if (g.focus === 'custom') r.growth.custom = Object.fromEntries(Object.keys(GROWTH_STATS).map(k => [k, g.custom[k]]));
        }
        return r;
    });
    out.maps = (p.maps || []).map(m => {
        const ids = [...new Set(m.tiles)], char = new Map(ids.map((id, i) => [id, mapChars[i] || String.fromCodePoint(0x3400 + i)]));
        const spot = q => ({ unit: name(p.units, q.unitId), x: q.x + 1, y: q.y + 1, ...(q.level ? { level: q.level } : {}) });
        const alive = q => name(p.units, q.unitId), { fallback, ...rest } = m.mission || {};
        return {
            name: m.name, desc: m.desc || '',
            legend: Object.fromEntries(ids.map(id => [char.get(id), name(p.terrains, id) || '平原'])),
            rows: Array.from({ length: m.h }, (_, y) => m.tiles.slice(y * m.w, (y + 1) * m.w).map(id => char.get(id)).join('')),
            placements: m.placements.filter(alive).map(q => ({ ...spot(q), ...guardSettings(q) })),
            mission: { ...pickKeys(rest, S.maps[0].mission), ...(fallback ? { fallback: pickKeys(fallback, S.maps[0].mission.fallback) } : {}) },
            ...(m.zone && usesZone(m.mission) ? { zone: zoneRects(m.zone) } : {}),
            ...(m.script ? { script: scriptOut(m, id => name(p.units, id), id => name(p.terrains, id), lookName, { names: (id, list) => kitNames(list, skillsOnMap(m, p.units.find(u => u.id === id))), out: s => skillOut(s) }) } : {}),
            ...(m.roles ? { roles: Object.entries(m.roles).filter(([id]) => name(p.units, id)).map(([id, x]) => ({ unit: name(p.units, id), ...(lookName(id, x.look) ? { look: lookName(id, x.look) } : {}), ...(x.boost ? { boost: structuredClone(x.boost) } : {}), ...(x.kit ? { kit: { ...x.kit, ...(x.kit.skills ? { skills: kitNames(x.kit.skills, p.units.find(u => u.id === id).skills || []) } : {}), ...(x.kit.add ? { add: x.kit.add.map(s => skillOut(s)) } : {}) } } : {}) })) } : {}),
            fog: { enabled: !!m.fog?.enabled, ai: m.fog?.ai !== false },
            ...(m.levels ? { levels: { ...m.levels } } : {}),
            ...(m.free ? { free: true } : {}),
            ...(m.reward ? { reward: { ...m.reward, items: m.reward.items.map(x => ({ item: name(p.items || [], x.item), count: x.count })).filter(x => x.item) } } : {}),
            reinforcements: (m.reinforcements || []).filter(alive).map(q => ({ ...spot(q), count: q.count, startTurn: q.startTurn, every: q.every, times: q.times })),
        };
    });
    if (p.gauges?.length) out.gauges = p.gauges.map(g => ({
        ...pickKeys(g, GAUGE_SCHEMA), ...(g.levels ? { levels: g.levels } : {}), gains: Object.fromEntries(Object.entries(g.gains).filter(([, v]) => v)),
        units: g.units.map(id => p.units.find(u => u.id === id)).filter(u => u && canUseGauge(u)).map(u => u.name),
        ...(g.buffs?.length ? { buffs: structuredClone(g.buffs) } : {}),
        ...(g.specials?.length ? { specials: g.specials.map(s => ({ who: s.who, at: s.at, ...(['gte', 'lte'].includes(s.at) ? { value: s.value } : {}), ...(s.after ? { after: s.after } : {}),
            ...(s.units.some(id => name(p.units, id)) ? { units: s.units.map(id => name(p.units, id)).filter(Boolean) } : {}), skill: { ...pickKeys(s.skill, S.units[0].skills[0]), ...typeOut(s.skill), effects: effectsOut(s.skill.effects), ...changesOut(s.skill) } })) } : {}),
    }));
    const itemOut = i => { const r = pickKeys(i, ITEM_SCHEMA); return { ...r, ...(i.stats ? { stats: { ...i.stats } } : {}), effects: effectsOut(i.effects), ...changesOut(i), ...(i.drops?.length ? { drops: i.drops.map(d => ({ from: d.from === 'unit' ? name(p.units, d.id) : d.from === 'type' ? name(p.unitTypes || [], d.id) : d.from, chance: d.chance })).filter(d => d.from) } : {}) }; };
    if (JSON.stringify((p.items || []).map(itemOut)) !== JSON.stringify(defaultItems().map(itemOut))) out.items = (p.items || []).map(itemOut);
    return out;
}

// ---------------------------------------------------------------- 给 agent 的格式说明

export function formatGuide() {
    const base = makeProfile();
    const presets = Object.values(TILES).filter(t => !base.terrains.some(d => d.name === t.name)).map(t => t.name);
    return [
        '# Tavern-SRPG 战棋设计格式',
        '',
        '一个 JSON 对象，描述角色卡附带的全部战棋内容。单位、地形、兵种之间用**名字**互相引用，不需要写 id。',
        '除 `format`、`name` 和每一项的 `name` 外，字段都可以省略；写错字段名、取值或坐标会在检查时报错。',
        '',
        '```json',
        `{\n  "format": "${DESIGN_FORMAT}",\n  "name": "资料卡名", "desc": "一句话简介",\n  "rules": {},\n${SCHEMA.slice(2)}`,
        '```',
        '',
        '## 内容规则',
        '',
        ...designRules(base.rules),
        '',
        '## 创作者专用字段',
        '',
        '- 单位的 `growth` 还可以写 `enabled` 和 `custom`，默认值：',
        `  \`${JSON.stringify(CREATOR_SCHEMA.units[0].growth).replace(/"triggers":.*$/, '"triggers":{…}}')}\``,
        '  - 敌人也可以写 `growth`（只有 `level`、`focus`、`rate`、`custom` 有用），不在小队的友军要同时写 `"enabled": false`：决定关卡等级每级提高多少，`level` 是该单位数值对应的等级。省略时按攻击类型自动决定，敌人的 rate 默认 80；写了 growth 但省略 rate 时按 100。',
        '  - `focus` 写 `custom` 时，每级提高的属性由 `custom` 决定。',
        `- \`items\` 道具（玩家共用，使用时不消耗角色行动）。**省略时自带${defaultItems().map(i => i.name).join('、')}**；写了就只有写的这些，\`[]\` 表示没有道具。例如：`,
        `  \`{ "name": "炸弹", "icon": "💣", "desc": "投掷后爆炸", "when": "battle", "target": "tile", "range": 4, "radius": 1, "affects": "enemy", "damagePct": 30, "uses": 2 }\``,
        `  - 可选值：when = ${ITEM_SCHEMA.when}（战斗中 / 战斗外）；target = ${ITEM_SCHEMA.target}（我方角色 / 敌人 / 地块）；affects = ${ITEM_SCHEMA.affects}（选择地块时波及谁）。`,
        '  - `range`：目标离最近的友军几格以内，0 为不限；`radius` 只对地块有效。`damage` 是固定伤害，`damagePct` 是目标最大 HP 的百分比，都无视防御。',
        `  - \`effects\` 可用：${Object.keys(ITEM_EFFECTS).join('、')}。`,
        `  - 战斗外道具可以写 \`stats\`（秘药：永久改变一名小队角色的数值，不需要开启成长），例如 \`{ "name": "力量秘药", "icon": "💪", "when": "camp", "stats": { "atk": 30 }, "uses": 1 }\`。可写 ${Object.keys(BOOST_STATS).join('、')}，负数为降低。`,
        '  - 战斗外道具的 `xp` 给小队中开启成长的角色加经验，可以和 `stats` 一起写。战斗外道具都是用完为止。战斗道具默认每场补满 `uses` 次，`refill: false` 则用完为止。',
        `  - \`drops\` 掉落池：\`[{ "from": "all", "chance": 15 }]\`，击败敌人时按概率获得。from 可写 ${Object.entries(DROP_FROM).map(([k, v]) => `${k}（${v}）`).join('、')}，或敌方单位名、兵种名；符合多条时取最高概率。`,
        '- `gauges` 自定义变量（奥义条、MP 等），只能用于小队里的我方角色（side: player、squad: true），通常只给主角或少数角色。例如：',
        '  `{ "name": "奥义条", "icon": "🔥", "color": "#e8833a", "max": 100, "start": "zero", "gains": { "attack": 20, "attacked": 10, "kill": 20 }, "units": ["艾琳"] }`',
        `  - start：${Object.entries(GAUGE_START).map(([k, v]) => `${k}＝${v}`).join('，')}。gains 可写 ${Object.entries(GAUGE_TRIGGERS).map(([k, t]) => `${k}（${t.name}）`).join('、')}，负数为减少；各项分别计算。attacked 没打中也算，想要受伤才变化就只写 hurt（损失 HP 才算）或 hurtPct（按伤势：每损失最大 HP 的 10% 变化这么多）。`,
        '  - 技能写 `"cost": { "gauge": "奥义条", "amount": 100 }` 就会消耗它，不足时不能使用；该单位必须在这个变量的 units 里。',
        `  - hint 告诉 AI 怎么描写；levels 是各阶段的描写，可写 ${Object.entries(GAUGE_LEVELS).map(([k, l]) => `${k}（${l.name}）`).join('、')}，都可以省略。例如 "levels": { "empty": "法力耗尽，面色苍白" }。`,
        '  - buffs 按变量当前的数值给角色常驻增益，数值变化时立即改变。例如怒气越高攻击力越高，也可以用掉怒气放杀招（杀招本身仍按消耗前计算）：`"buffs": [{ "type": "atk_up", "value": 30, "mode": "scale" }]`',
        `  - buffs 的 mode：scale＝按比例，变量满时达到 value（省略时）；step＝每 at 点得到一份 value；gte / lte＝不低于 / 不高于 at 时得到 value。type 可写 ${Object.keys(GAUGE_EFFECTS).join('、')}；属性类写 flat: true 为固定值，否则为百分比。`,
        '  - specials 特殊行动：变量到达条件时才能使用的技能，能用时 AI 优先使用。例如魔剑士 MP 归零、魔法屏障消失时，敌人可以用高威力攻击：',
        '    `"specials": [{ "who": "enemy", "at": "empty", "skill": { "name": "破魔重击", "kind": "physical", "power": 250, "noCounter": true, "gauges": [{ "gauge": "MP", "value": 30 }], "cooldown": 2, "desc": "趁屏障消失全力劈下" } }]`',
        `  - who：${Object.entries(SPECIAL_WHO).map(([k, v]) => `${k}＝${v}`).join('、')}（ally 包括其他我方角色）；at：${Object.entries(SPECIAL_AT).map(([k, v]) => `${k}＝${v}`).join('、')}（gte / lte 要写 value）；after 只用于 self，是使用后变量的增减，例如怒气杀招写 -100；units 限定哪些敌人或友军能用，省略＝全部；skill 写法同单位的技能，不能写 cost。`,
        '  - 道具或技能（包括 specials 里的）写 `"gauges": [{ "gauge": "MP", "value": 50 }]` 就会增减目标的变量，技能要命中才生效；负数为减少；只对启用了它的角色有效。',
        '- 顶层 `ordered: true`：按 maps 的先后顺序逐关挑战，通过前一关才解锁下一关；省略时可以任意选择。地图写 `free: true` 则不受限制（支线、练习关）。',
        '- 地图的 `reward` 通过奖励：`"reward": { "xp": 200, "items": [{ "item": "道具名", "count": 1 }], "text": "王国的信任" }`。xp 给小队里开启成长的每个角色；items 引用道具名（包括自带道具）；text 是没有数值效果的奖励，获胜时告诉 LLM 写进剧情。默认只在首次通过时发放，`"repeat": true` 则每次都发放。',
        '- 单位的 `portrait` 立绘：`http(s)://` 或 `data:image/…;base64,` 图片地址，或相对于设计文件的本地图片路径（如 `images/艾琳.png`，由命令行工具内嵌进角色卡），`char`＝当前角色卡头像，`user`＝用户头像，`none`＝不显示；省略时按 `{{char}}` / `{{user}}` 别名自动使用头像。没有现成图片就省略，不要编造地址。用在状态卡、交战确认和技能特写。',
        `- 自带的像素素材：\`portrait\` 写 \`"sprite:slime"\` 就能直接使用，不占角色卡大小，适合杂兵和怪物；重要角色仍建议用自己的立绘。${SPRITE_GROUPS.map(([g, list]) => `${g}：${Object.entries(list).map(([id, n]) => `${id} ${n}`).join('、')}`).join('。')}。`,
        '- 单位的 `avatar` 头像：写法同 `portrait`，用在棋子上；省略时从立绘自动截取头部，通常不用写。',
        '- 单位的 `face` 头像取景：`x` / `y` 是横向 / 纵向位置（0–100，y 越小越靠上），`zoom` 是放大倍数（1–5）。`pose` 是立绘的取景，写法相同。两者省略时会按图片内容自动取景，通常不用写。',
        '- 单位的 `artSize` 体型（%，50–300，默认 100）：立绘站在战场和对话旁时放大多少。背景透明的立绘会完整显示、不裁剪，巨龙等大型单位配横图并写 150–200；瘦小的角色可以写 70。`looks` 里也可以单独写。',
        '- 单位的 `looks` 其他立绘：`"looks": [{ "name": "黑化", "portrait": "images/艾琳-黑化.png", "hidden": true }]`。图片写法同 `portrait`，也可以写 `avatar`、`face`、`pose`。玩家可以把它当皮肤换上；`hidden: true` 则玩家选不到，只由关卡的 `roles` 和剧情的 look、talk 使用（避免剧透）。没有图片就不要写。',
        '  - 战损等差分写 `when`，数值达到条件时自动换上，恢复后换回：`{ "name": "战损：铠甲碎裂", "portrait": "images/艾琳-战损.png", "when": { "by": "hp", "op": "lte", "value": 50 } }`。`by`：`hp`（最大 HP 的 %）、`hpValue`（HP 数值）或该角色拥有的变量名；`op`：`lte` 不高于、`gte` 不低于。可以写多张，同时满足时用条件最严的。`of` 写另一套立绘的名称时，只在显示那一套时替换；省略＝平时的立绘。',
        '- 单位的 `mapReckless: false`：AI 使用 MAP 攻击时会避免误伤同伴。',
        `- \`rules\` 战斗规则，只写要改的：\`${JSON.stringify(defaultRules())}\`。可选值：${Object.entries(RULE_ENUMS).map(([k, v]) => `${k} = ${v}`).join('；')}。`,
        '- `aliases` 可以写 `{{user}}` 和 `{{char}}`，会替换成真实名字。',
        '',
        '## 可以直接在 legend 里使用的地形',
        '',
        '自带地形（定义同名地形可以取代它）：',
        '',
        ...existingContent(base).filter(l => l.startsWith('- ')),
        '',
        `预设地形（自带数值和像素图，不必在 terrains 里定义）：${presets.join('、')}。`,
        '',
    ].join('\n');
}
