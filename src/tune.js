// 调整玩法体验（纯逻辑）：让 AI 修改已有的战斗规则、单位和地图；提示词、校验、预览、应用与撤销
import { defaultRules } from './defaults.js';
import { setZone, zoneFromRects, zoneText } from './zone.js';
import { mapSkills, skillsOnMap, kitNames } from './kit.js';
import { setScript, scriptFrom, scriptOut, scriptRefs, scriptProblems } from './script.js';
import { validateMission, MISSION_NAMES, usesZone, TOUGH_MODES, AIR_RULES } from './engine.js';
import { SCHEMA, skillFrom, designRules, existingContent, placer, waveFrom, missionFrom, levelsFrom, arr, str, bool, num } from './designer.js';
import { unitSheet, normalizeGrowth, applyGrowth, revertGrowth, GROWTH_SCHEMA } from './story.js';
import { designFromProfile } from './creator.js';
import { growthConfig } from './growth.js';
import { experienceLines } from './experience.js';

/** 战斗规则：[名称, 取值]；取值为 [最小, 最大]、可选值表或 null（开关） */
export const RULE_FIELDS = {
    formula: ['伤害公式', { diminishing: '递减防御', subtract: '攻击 − 防御', ratio: '比例' }],
    defenseScale: ['防御基准', [1, 99999]],
    defenseReduction: ['防御减伤 %', [0, 100]],
    variance: ['伤害浮动 ±%', [0, 50]],
    minDamage: ['最低伤害', [0, 99999]],
    counter: ['普通攻击触发反击', null],
    hitEnabled: ['命中判定', null],
    baseHit: ['基础命中率 %', [0, 200]],
    agiFactor: ['每点敏捷差影响命中 %', [0, 20]],
    toughness: ['韧性系统', TOUGH_MODES],
    airTarget: ['飞行单位', AIR_RULES],
};

const TUNE_SCHEMA = `{
  "summary": "这次调整的思路（一两句话）",
  "rules": { 只写要改的战斗规则 },
  "units": ${GROWTH_SCHEMA.replace(/\n/g, '\n  ')},
  "maps": [{
    "map": "要修改的已有地图名", "reason": "为什么这样改",
    "mission": { "type": "annihilate|defend|assault|escape|escort|capture|chase|stealth", "turns": 0, "lossLimit": 1, "need": 1, "hold": 2, "hunt": true, "fallback": { 次要目标，格式同下方 maps[].mission.fallback；写 null 取消，不改就省略 } },
    "zone": [ 完整的目标区域，会取代原来的；格式同下方 maps[].zone；不改就省略 ],
    "fog": { "enabled": false, "ai": true },
    "levels": { "enemy": 0, "ally": 0 },
    "reinforcements": [ 完整的增援列表，会取代原来的；格式同下方 maps[].reinforcements；不改就省略 ],
    "script": [ 完整的剧情列表，会取代原来的；格式同下方 maps[].script；不改就省略 ],
    "addUnits": [{ "unit": "单位名", "x": 1, "y": 1 }],
    "removeUnits": [{ "unit": "单位名", "x": 1, "y": 1 }]
  }]
}`;

const ruleValue = (k, v) => { const f = RULE_FIELDS[k][1]; return f === null ? (v ? '开启' : '关闭') : Array.isArray(f) ? String(v) : f[v] || String(v); };

/**
 * @param {object} o
 * @param {string} [o.mapId] 只调整这张地图（会附上完整网格）；空＝全部
 * @param {Record<string,string>} [o.tests] 地图 id → 自动试玩结果
 */
export function buildTunePrompt(profile, { request = '', mapId = '', tests = {}, experience = null, lore = '', character = '', previous = '', feedback = '' } = {}) {
    const rules = { ...defaultRules(), ...profile.rules };
    const system = [
        '你是 SRPG（战棋）的玩法设计师。根据玩家想要的体验，调整资料卡中已有的战斗规则、单位和地图。',
        '只改达成目标所必需的部分，改动越少越好；没有必要改的字段、单位和地图不要输出。',
        '优先用最小范围的办法：只影响一场战斗就改那张地图；某个角色的手感就改那个单位；只有想改变整体手感时才改战斗规则，因为它影响所有战斗。',
        '不要修改角色的名字、阵营和设定；新增内容要符合世界观。角色已经通过成长获得的属性不要削掉。',
        '只输出一个 JSON 对象，不要输出任何解释；可以放在 ```json 代码块中。',
        '', '## 输出格式', TUNE_SCHEMA,
        'units.updates[].changes 写修改后的新数值（不是增量），只写有变化的字段；除上面列出的字段外还可以写 "ai"、"mapReckless"、"squad"（true / false）和 "growth"（格式同下方 units[].growth，只写要改的字段，不要写 level）。建筑只能改 hp、def、mdef。',
        `rules 可用字段：${Object.entries(RULE_FIELDS).map(([k, [label, f]]) => `${k}（${label}：${f === null ? 'true / false' : Array.isArray(f) ? `${f[0]}–${f[1]}` : Object.entries(f).map(([a, b]) => `${a}＝${b}`).join('、')}）`).join('；')}。`,
        '', '## 单位、技能、特质、地图的字段格式', SCHEMA, '', '## 规则说明', ...designRules(rules),
    ].join('\n');
    const types = profile.unitTypes || [], maps = designFromProfile(profile).maps;
    const ctx = [];
    if (character) ctx.push('## 角色卡设定', character, '');
    if (lore) ctx.push('## 世界书（世界观设定）', lore, '');
    ctx.push(...existingContent(profile), '', '## 当前战斗规则', JSON.stringify(rules), '', '## 单位的完整资料', ...(profile.units || []).map(u => unitSheet(u, types, true)), '', '## 地图的完整资料');
    (profile.maps || []).forEach((m, i) => {
        if (mapId && m.id !== mapId) return;
        const { legend, rows, ...rest } = maps[i];
        ctx.push(JSON.stringify(mapId ? { ...rest, legend, rows } : rest));
        if (tests[m.id]) ctx.push(`（${tests[m.id]}。试玩时我方由 AI 操作，真人通常打得更好。）`);
    });
    if (mapId) ctx.push('只调整上面这张地图；单位和规则的改动也会影响其他地图，请谨慎。');
    const exp = experienceLines(experience || {});
    if (exp.length) ctx.push('', '## 玩家想要的体验', ...exp);
    ctx.push('', '## 本次的调整要求', request.trim() || (exp.length ? '让已有内容更符合「玩家想要的体验」。' : '找出影响体验的问题（过难、过易、拖沓、角色没有发挥空间）并做小幅调整。'));
    if (previous) ctx.push('', '## 上一版调整', previous, '', '## 修改意见', feedback.trim() || '请改进上一版。', '请输出修改后的完整 JSON。');
    return { system, user: ctx.join('\n') };
}

// ---------------------------------------------------------------- 校验

function rulesFrom(raw, current, warnings) {
    const out = {};
    for (const [k, v] of Object.entries(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {})) {
        if (!Object.hasOwn(RULE_FIELDS, k)) { warnings.push(`战斗规则没有「${k}」，已忽略`); continue; }
        const f = RULE_FIELDS[k][1];
        let val;
        if (f === null) val = bool(v, current[k]);
        else if (Array.isArray(f)) val = num(v, current[k], ...f);
        else if (Object.hasOwn(f, v)) val = v;
        else { warnings.push(`${RULE_FIELDS[k][0]}的值「${str(v)}」无效，已忽略`); continue; }
        if (val !== current[k]) out[k] = val;
    }
    return out;
}

const waveKey = list => JSON.stringify((list || []).map(w => [w.unitId, w.x, w.y, w.count, w.startTurn, w.every, w.times, w.level].map(v => v || 0)));

function mapUpdate(r, map, profile, design, warnings) {
    const label = `地图「${map.name}」`;
    const units = [...design.units, ...(profile.units || [])];
    const unitRef = v => { const n = str(v?.unit ?? v?.name); const u = design.units.find(x => x.name === n) || units.find(x => x.name === n); if (!u) warnings.push(`${label}中的单位「${n}」不存在，已跳过`); return u; };
    const after = structuredClone(map), lines = [];
    const nameOf = id => units.find(u => u.id === id)?.name || '？';
    const at = p => `${nameOf(p.unitId)}(${p.x + 1},${p.y + 1})`;
    if (r.mission && typeof r.mission === 'object') after.mission = missionFrom({ ...map.mission, ...r.mission });
    if (Array.isArray(r.zone) && usesZone(after.mission)) {
        setZone(after, zoneFromRects(r.zone, map.w, map.h));
        if (zoneText(after.zone) !== zoneText(map.zone)) lines.push(`目标区域：${zoneText(after.zone) || '取消'}`);
    }
    if (r.fog != null) after.fog = { enabled: bool(r.fog?.enabled ?? (typeof r.fog === 'object' ? map.fog?.enabled : r.fog), !!map.fog?.enabled), ai: bool(r.fog?.ai, map.fog?.ai !== false) };
    if (r.levels && typeof r.levels === 'object') {
        const next = levelsFrom({ ...map.levels, ...r.levels });
        if (next) after.levels = next; else delete after.levels;
    }
    for (const p of arr(r.removeUnits)) {
        const u = unitRef(p);
        if (!u) continue;
        const same = after.placements.filter(q => q.unitId === u.id);
        const hit = same.find(q => q.x === Number(p.x) - 1 && q.y === Number(p.y) - 1) || (same.length === 1 ? same[0] : null);
        if (!hit) { warnings.push(`${label}的 (${p.x},${p.y}) 没有「${u.name}」，无法移除`); continue; }
        after.placements.splice(after.placements.indexOf(hit), 1);
        lines.push(`移除 ${at(hit)}`);
    }
    const place = placer(after, Object.fromEntries((profile.terrains || []).map(t => [t.id, t])), label, warnings);
    for (const p of arr(r.addUnits)) {
        const u = unitRef(p), got = u && place(p, u);
        if (got) { after.placements.push(got); lines.push(`加入 ${at(got)}`); }
    }
    if (Array.isArray(r.reinforcements)) {
        after.reinforcements = r.reinforcements.map(v => { const u = unitRef(v); return u && waveFrom(v, u, map); }).filter(Boolean);
        if (waveKey(after.reinforcements) === waveKey(map.reinforcements)) after.reinforcements = structuredClone(map.reinforcements || []);
        else lines.push(`增援：${after.reinforcements.map(w => `第 ${w.startTurn} 回合 ${nameOf(w.unitId)}×${w.count}${w.every ? `，每 ${w.every} 回合${w.times ? `，共 ${w.times} 次` : ''}` : ''}`).join('；') || '取消'}`);
    }
    if (Array.isArray(r.script)) {
        const terrainRef = n => (profile.terrains || []).find(t => t.name === n);
        // 剧情原来给的技能沿用 id 与变量设置
        const skillRef = (s, u) => {
            const sk = skillFrom(s, u || { name: '剧情' }, warnings, n => (profile.unitTypes || []).find(t => t.name === n)), old = sk && mapSkills({ script: map.script }).find(x => x.name === sk.name);
            return old ? { ...sk, id: old.id, ...(old.cost ? { cost: { ...old.cost } } : {}), ...(old.gauges ? { gauges: structuredClone(old.gauges) } : {}) } : sk;
        };
        setScript(after, scriptFrom(r.script, { w: map.w, h: map.h, unitRef: n => unitRef({ unit: n }), terrainRef, roles: map.roles, skillRef, warn: s => warnings.push(`${label}的${s}`) }));
        const key = m => JSON.stringify(scriptOut(m, nameOf, id => (profile.terrains || []).find(t => t.id === id)?.name, (id, look) => units.find(u => u.id === id)?.looks?.find(l => l.id === look)?.name,
            { names: (id, list) => kitNames(list, skillsOnMap(m, units.find(u => u.id === id))), out: s => Object.entries(s).filter(([k]) => k !== 'id').sort() }));
        if (key(after) === key(map)) { if (map.script) after.script = structuredClone(map.script); }
        else {
            lines.push(`剧情：${(after.script || []).map((e, i) => e.name || `第 ${i + 1} 个`).join('、') || '取消'}`);
            scriptProblems(after, units, profile.terrains || []).forEach(p => warnings.push(`${label}：${p}`));
        }
    }
    const goal = m => `${MISSION_NAMES[m?.type] || MISSION_NAMES.annihilate}${Number(m?.turns) ? ` ${m.turns} 回合` : ''}${['defend', 'escort', 'chase'].includes(m?.type) && Number(m.lossLimit) > 1 ? `，${{ defend: '失守', escort: '倒下', chase: '逃脱' }[m.type]} ${m.lossLimit} 个算失败` : ''}${['escape', 'stealth'].includes(m?.type) ? `，${(m.need ?? 1) ? `${m.need ?? 1} 人` : '全员'}抵达` : ''}${m?.type === 'stealth' && m.hunt === false ? '，被发现后可以甩掉追兵' : ''}${m?.type === 'capture' ? `，控制 ${m.hold ?? 2} 回合` : ''}`;
    const mission = m => `${goal(m)}${m?.fallback ? `；失败后转入${goal(m.fallback)}${m.fallback.noReward ? '（不发奖励）' : ''}` : ''}`;
    if (mission(after.mission) !== mission(map.mission)) lines.unshift(`任务：${mission(map.mission)} → ${mission(after.mission)}`);
    else after.mission = structuredClone(map.mission);
    if (!!after.fog?.enabled !== !!map.fog?.enabled) lines.push(`战争迷雾：${after.fog.enabled ? '开启' : '关闭'}`);
    if ((after.fog?.ai !== false) !== (map.fog?.ai !== false)) lines.push(`敌方 AI ${after.fog.ai ? '受迷雾限制' : '知道所有我方单位的位置'}`);
    const lv = (m, k) => m.levels?.[k] ? `Lv.${m.levels[k]}` : '资料卡数值';
    for (const [k, label] of [['enemy', '敌人'], ['ally', '友军']]) if (lv(map, k) !== lv(after, k)) lines.push(`${label}等级：${lv(map, k)} → ${lv(after, k)}`);
    if (!lines.length) return null;
    const old = new Set(validateMission(map, units, profile.terrains));
    const broken = validateMission(after, units, profile.terrains).filter(p => !old.has(p));
    if (broken.length) { warnings.push(`${label}的修改会让地图无法正常开战，已忽略：${broken.join('；')}`); return null; }
    return { id: `map:${map.id}`, mapId: map.id, name: map.name, reason: str(r.reason), lines, after, before: JSON.stringify(map) };
}

/**
 * @returns {{summary:string, rules:object, growth:object, maps:object[], warnings:string[]}}
 *   growth 与剧情成长的结构相同：updates 修改已有单位，design.units 是新单位
 */
export function normalizeTune(raw, profile, { entries = [] } = {}) {
    const g = raw.units && !Array.isArray(raw.units) ? raw.units : { updates: raw.updates, newUnits: raw.newUnits, unitTypes: raw.unitTypes };
    const growth = normalizeGrowth(g, profile, { entries, tune: true });
    const warnings = growth.warnings;
    const rules = rulesFrom(raw.rules, { ...defaultRules(), ...profile.rules }, warnings);
    const maps = new Map();
    for (const r of arr(raw.maps)) {
        const name = str(r?.map ?? r?.name), map = (profile.maps || []).find(m => m.name === name);
        if (!map) { warnings.push(`地图「${name}」不在资料卡中，已忽略`); continue; }
        if (maps.has(map.id)) { warnings.push(`地图「${name}」的修改重复出现，只采用第一条`); continue; }
        const u = mapUpdate(r, map, profile, growth.design, warnings);
        if (u) maps.set(map.id, u);
    }
    return { summary: str(raw.summary), rules, growth, maps: [...maps.values()], warnings };
}

export const ruleLines = (rules, current) => Object.entries(rules).map(([k, v]) => `${RULE_FIELDS[k][0]}：${ruleValue(k, current?.[k] ?? defaultRules()[k])} → ${ruleValue(k, v)}`);

export function tuneIds(t) {
    return [...(Object.keys(t.rules).length ? ['rules'] : []), ...t.growth.updates.map(x => x.id), ...t.growth.design.units.map(x => x.id), ...t.maps.map(x => x.id)];
}

export function tuneSummary(t) {
    const n = Object.keys(t.rules).length, bits = [];
    if (n) bits.push(`${n} 条战斗规则`);
    if (t.growth.updates.length) bits.push(`${t.growth.updates.length} 个单位`);
    if (t.growth.design.units.length) bits.push(`${t.growth.design.units.length} 个新单位`);
    if (t.maps.length) bits.push(`${t.maps.length} 张地图`);
    return bits.join(' · ') || '没有变化';
}

// ---------------------------------------------------------------- 应用与撤销

/**
 * 应用选中的调整；地图用到的新单位会自动带上
 * @returns {{lines:string[], ids:string[], undo:object}}
 */
export function applyTune(profile, t, chosen) {
    const take = new Set(chosen), lines = [];
    const maps = t.maps.filter(m => take.has(m.id));
    for (const m of maps) {
        const now = profile.maps.find(x => x.id === m.mapId);
        if (!now || JSON.stringify(now) !== m.before) throw new Error(`地图「${m.name}」在生成之后被修改过，请点「重新解析」后再应用`);
        for (const p of [...m.after.placements, ...m.after.reinforcements, ...scriptRefs(m.after.script).units.map(unitId => ({ unitId }))]) if (t.growth.design.units.some(u => u.id === p.unitId)) take.add(p.unitId);
    }
    // 之前已经加入过的新单位不重复加入
    for (const u of t.growth.design.units) if (profile.units.some(x => x.id === u.id)) take.delete(u.id);
    const undo = { rules: {}, maps: [], units: [], newIds: [] };
    if (take.has('rules')) {
        lines.push(...ruleLines(t.rules, profile.rules));
        for (const k of Object.keys(t.rules)) undo.rules[k] = profile.rules[k];
        Object.assign(profile.rules, t.rules);
    }
    const res = applyGrowth(profile, t.growth, take, null);
    lines.push(...res.lines);
    Object.assign(undo, { units: res.before, newIds: res.newIds });
    for (const m of maps) {
        const now = profile.maps.find(x => x.id === m.mapId);
        const { mission, fog, placements, reinforcements, levels, zone, script } = now;
        undo.maps.push({ id: now.id, old: structuredClone({ mission, fog, placements, reinforcements, levels, zone, script }) });
        for (const k of ['mission', 'fog', 'placements', 'reinforcements', 'levels', 'zone', 'script']) now[k] = structuredClone(m.after[k]);
        if (!now.levels) delete now.levels;
        if (!now.zone) delete now.zone;
        if (!now.script) delete now.script;
        lines.push(`${m.name}：${m.lines.join('、')}`);
    }
    return { lines, ids: [...take], undo };
}

/** 撤销一次调整；角色之后获得的等级和经验保留 */
export function revertTune(profile, undo) {
    Object.assign(profile.rules, undo.rules);
    for (const { id, old } of undo.maps) { const m = profile.maps.find(x => x.id === id); if (m) { Object.assign(m, structuredClone(old)); if (!m.levels) delete m.levels; if (!m.zone) delete m.zone; if (!m.script) delete m.script; } }
    revertGrowth(profile, undo.units, undo.newIds);
    for (const old of undo.units) {
        const u = profile.units.find(x => x.id === old.id);
        if (!u) continue;
        u.squad = !!old.squad;
        const now = growthConfig(u.growth), earned = now.level > 1 || now.xp > 0;
        u.growth = old.growth ? { ...structuredClone(old.growth), level: now.level, xp: now.xp, carry: now.carry, gained: now.gained } : earned ? { ...now, enabled: false } : null;
    }
}
