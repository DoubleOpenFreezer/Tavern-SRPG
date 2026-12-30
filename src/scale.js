// 数值量级（纯逻辑）：v0.46 起 HP 与伤害以百、千计。旧资料卡、设计文件和进行中的战斗按固定倍数放大一次，胜负平衡不变。
// 只放大 HP、攻防和固定伤害；敏捷直接换算命中率，移动、射程、韧性、百分比和经验也都保持原样。
export const STAT_SCALE = 50;

/** 中位数达到这个 HP 就认为已经是新量级（例如玩家自己早就用了大数值），不再放大 */
const LARGE_HP = 150;
const LARGE_ATK = 60;
const LARGE_DEFENSE_SCALE = 100;

const ABSOLUTE = new Set([
    'hp', 'maxHp', 'atk', 'matk', 'def', 'mdef', 'enterDamage', 'turnDamage', 'damage', 'defenseScale', 'minDamage', // 资料卡
    'hpBefore', 'hpAfter', 'heal', 'temp', 'absorbed', 'tempBefore', 'tempAfter', 'tempLost', // 战斗事件
]);
const FLAT_STATS = /^m?(atk|def)_(up|down)$/;
const isNum = v => typeof v === 'number' && Number.isFinite(v);

/** 把对象里所有 HP / 攻防 / 固定伤害乘以 k（直接修改并返回） */
export function scaleStats(o, k = STAT_SCALE) {
    if (!o || typeof o !== 'object') return o;
    if (Array.isArray(o)) { for (const v of o) scaleStats(v, k); return o; }
    const times = v => Math.round(v * k * 1000) / 1000;
    if (isNum(o.enterDamage) && o.enterDamage > 0 && typeof o.desc === 'string') {
        o.desc = o.desc.replace(new RegExp(`(?<!\\d)${o.enterDamage}(?= ?点伤害)`), times(o.enterDamage));
    }
    // 固定值的特质；临时HP的余量；剧情指令的伤害 / 回复量（技能消耗的 amount 是自定义变量，不放大）
    if (isNum(o.value) && (o.type === 'regen_flat' || (o.flat && FLAT_STATS.test(o.type)))) o.value = times(o.value);
    if (isNum(o.amount) && (o.type === 'temp_hp' || o.type === 'llm')) o.amount = times(o.amount);
    for (const [key, v] of Object.entries(o)) {
        if (isNum(v)) { if (ABSOLUTE.has(key)) o[key] = times(v); }
        else if (v && typeof v === 'object') scaleStats(v, k);
    }
    return o;
}

const median = list => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];

/** 是不是旧量级；没有任何依据时返回 fallback */
function isSmall(units, defenseScale, fallback, hpKey = 'hp') {
    const pick = key => (Array.isArray(units) ? units : []).map(u => u?.[key]).filter(v => isNum(v) && v > 0);
    const hp = pick(hpKey);
    if (hp.length) return median(hp) < LARGE_HP;
    const atk = [...pick('atk'), ...pick('matk')];
    if (atk.length) return median(atk) < LARGE_ATK;
    return isNum(defenseScale) ? defenseScale < LARGE_DEFENSE_SCALE : fallback;
}

/** 升级旧资料卡，只做一次；要在补齐默认值之前调用 */
export function upgradeProfileStats(p) {
    if (p.statScale) return false;
    p.statScale = STAT_SCALE;
    if (!isSmall(p.units, p.rules?.defenseScale, true)) return false;
    scaleStats(p);
    return true;
}

/** 升级进行中的旧战斗，连同回溯存档 */
export function upgradeBattleStats(b) {
    if (!b || b.statScale) return false;
    const small = isSmall(b.units, null, false, 'maxHp');
    if (small) scaleStats(b);
    b.statScale = STAT_SCALE;
    for (const cp of b.history || []) if (cp.state) cp.state.statScale = STAT_SCALE;
    return small;
}

/** 旧的设计文件：返回放大后的副本；已经是新量级时返回原对象 */
export function upgradeDesignStats(raw) {
    return isSmall(raw.units, raw.rules?.defenseScale, false) ? scaleStats(structuredClone(raw)) : raw;
}
