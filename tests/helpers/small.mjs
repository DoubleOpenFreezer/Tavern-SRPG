// 小数值版本的默认资料：伤害公式与量级无关，用个位数、十位数写的用例更容易手算。
// 真实的默认数值与旧资料卡的换算在 scale.test.mjs 里检查。
import * as D from '../../src/defaults.js';
import { scaleStats, STAT_SCALE } from '../../src/scale.js';

export * from '../../src/defaults.js';
const small = o => scaleStats(o, 1 / STAT_SCALE);
export const makeUnit = over => ({ ...small(D.makeUnit()), ...D.makeUnit(over), ...Object.fromEntries(['hp', 'atk', 'matk', 'def', 'mdef'].map(k => [k, over?.[k] ?? small(D.makeUnit())[k]])) });
export const defaultRules = () => small(D.defaultRules());
export const DEFAULT_TERRAINS = small(structuredClone(D.DEFAULT_TERRAINS));
export const makeProfile = over => ({ ...small(D.makeProfile()), ...over });
export const sampleProfile = () => small(D.sampleProfile());
export const defaultSettings = () => small(D.defaultSettings());
export const flatDefaults = () => { const d = defaultSettings(); return { ...d, ...d.profiles[0] }; };
