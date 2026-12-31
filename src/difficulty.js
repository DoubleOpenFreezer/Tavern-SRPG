// 难度（纯逻辑）：按百分比削弱或加强敌人，对所有资料卡和地图通用，只影响战斗中的棋子，不修改资料卡。
// 玩家的选择保存在全局设置 settings.difficulty = { level, custom: { life, attack, defense } }；开战时算出 b.difficulty，普通难度不留字段。
// 只调整当前属于敌方的单位；建筑不变，避免限时破坏目标的任务打不完。
// 单位的 u.diff 记下每项属性增减了多少，倒戈离开敌方时据此还原。

export const CUSTOM = 'custom';
/** 可以调整的项目（% ，100＝资料卡原本的数值）→ 对应的战斗属性 */
export const DIFFICULTY_STATS = {
    life: { name: 'HP', keys: ['hp'] },
    attack: { name: '攻击', keys: ['atk', 'matk'] },
    defense: { name: '防御', keys: ['def', 'mdef'] },
};
export const DIFFICULTIES = {
    easy: { name: '简单', life: 80, attack: 80, defense: 90 },
    normal: { name: '普通', life: 100, attack: 100, defense: 100 },
    hard: { name: '困难', life: 115, attack: 115, defense: 110 },
    [CUSTOM]: { name: '自定义' },
};
export const MIN_PCT = 10, MAX_PCT = 500;

const own = id => Object.hasOwn(DIFFICULTIES, id);
export const cleanPct = v => {
    const n = v === '' || v == null ? NaN : Number(v);
    return Number.isFinite(n) ? Math.max(MIN_PCT, Math.min(MAX_PCT, Math.round(n))) : 100;
};

export const difficultyId = cfg => own(cfg?.level) ? cfg.level : 'normal';

/** 设置 → 本场战斗使用的难度；没有任何增减时为 null */
export function battleDifficulty(cfg) {
    const id = difficultyId(cfg), from = id === CUSTOM ? cfg.custom : DIFFICULTIES[id];
    const pct = Object.fromEntries(Object.keys(DIFFICULTY_STATS).map(k => [k, cleanPct(from?.[k])]));
    return Object.values(pct).every(v => v === 100) ? null : { level: id, ...pct };
}

export const difficultyName = d => own(d?.level) ? DIFFICULTIES[d.level].name : DIFFICULTIES.normal.name;

/** 「敌人 HP −20%、攻击 −20%、防御 −10%」 */
export function difficultyText(d) {
    const list = Object.entries(DIFFICULTY_STATS).filter(([k]) => d && d[k] !== 100)
        .map(([k, { name }]) => `${name} ${d[k] > 100 ? '+' : '−'}${Math.abs(d[k] - 100)}%`);
    return list.length ? `敌人 ${list.join('、')}` : '敌人使用原本的数值';
}

const pctOf = (d, key) => d[Object.keys(DIFFICULTY_STATS).find(k => DIFFICULTY_STATS[k].keys.includes(key))] ?? 100;

/** 最大 HP 改变时，当前 HP 按比例跟着变；活着的单位至少剩 1 */
function shift(u, key, by) {
    if (!by) return;
    if (key !== 'hp') { u[key] = Math.max(0, (Number(u[key]) || 0) + by); return; }
    const was = u.maxHp;
    u.maxHp = Math.max(1, was + by);
    if (u.hp > 0) u.hp = Math.max(1, Math.min(u.maxHp, Math.round(u.hp * u.maxHp / was)));
}

/** 单位登场或改变阵营后调用：成为敌人时套用难度，不再是敌人时还原。重复调用不会叠加 */
export function fitDifficulty(b, u) {
    const want = !!b.difficulty && u.side === 'enemy' && !u.object;
    if (want === !!u.diff) return u;
    if (!want) {
        for (const [key, by] of Object.entries(u.diff)) shift(u, key, -by);
        delete u.diff;
        return u;
    }
    u.diff = {};
    for (const key of Object.values(DIFFICULTY_STATS).flatMap(s => s.keys)) {
        const base = Number(key === 'hp' ? u.maxHp : u[key]) || 0, to = Math.max(key === 'hp' ? 1 : 0, Math.round(base * pctOf(b.difficulty, key) / 100));
        if (to !== base) u.diff[key] = to - base;
        shift(u, key, to - base);
    }
    return u;
}

/** 资料卡的数值在战斗中途变为 base 时，这个单位因难度应增减多少；同时更新记录 */
export function refitStat(b, u, key, base) {
    if (!u.diff || !b.difficulty || !Object.values(DIFFICULTY_STATS).some(s => s.keys.includes(key))) return 0;
    const by = Math.round(base * pctOf(b.difficulty, key) / 100) - base;
    if (by) u.diff[key] = by; else delete u.diff[key];
    return by;
}
