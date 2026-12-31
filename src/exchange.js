import { disarms, gaugeChanges, effectiveHp, canDefend, calcDamage, skillHitChance, defaultReaction, canRespond, previewAttack, defenseDamage, hitChance } from './engine.js';

/** 计入伤害浮动后，命中时的最低与最高伤害 */
function damageRange(b, actor, target, kind, power, rules, defending = false, skill = null) {
    return [0, 1].map(r => {
        const n = calcDamage(b, actor, target, kind, power, rules, () => r, false, skill);
        return defending && !target.object ? defenseDamage(n, rules) : n;
    });
}

/** 命中后能否击败：sure 必定；maybe 要看伤害浮动；空字符串＝不能 */
export const koFate = ([min, max], unit) => min >= effectiveHp(unit) ? 'sure' : max >= effectiveHp(unit) ? 'maybe' : '';

export const FATE_TEXT = { sure: '命中即击败', maybe: '可能击败' };

/** 「513–567」；没有浮动时只写一个数 */
export const rangeText = ([min, max]) => min === max ? `${min}` : `${min}–${max}`;

/** UI和实际结算共用的交换预览；不掷骰、不修改单位。 */
export function exchangePreview(b, actor, target, rules, skill = null, reaction = defaultReaction(b, actor, target, rules, skill)) {
    if (reaction === 'defend' && !canDefend(target)) reaction = 'none'; // 封印防御
    const range = damageRange(b, actor, target, skill ? skill.kind : actor.atkType, skill ? skill.power : 100, rules, reaction === 'defend', skill);
    // 这一击会先改变对手的变量，变量提供的增益随之变化，再轮到对手反击
    const changes = skill ? gaugeChanges(skill.gauges, target) : [];
    const after = changes.length ? { ...target, gauges: target.gauges.map(g => ({ ...g, value: changes.find(c => c.gauge === g)?.to ?? g.value })) } : target;
    const counterRange = responds => responds ? damageRange(b, after, actor, target.atkType, 100, rules) : [0, 0];
    if (!skill) {
        const p = previewAttack(b, actor, target, rules, reaction);
        return { ...p, reaction, range, counterRange: counterRange(p.responds) };
    }
    let damage = calcDamage(b, actor, target, skill.kind, skill.power, rules, Math.random, true, skill);
    if (reaction === 'defend' && !target.object) damage = defenseDamage(damage, rules);
    const hit = skillHitChance(b, actor, skill, target, rules);
    const able = reaction === 'counter' && canRespond(b, actor, target, rules, skill);
    // 命中就会让对手来不及反击：只有打空时才会被反击
    const disarmed = able && hit > 0 && disarms(b, actor, target, skill), responds = able && !disarmed;
    const counter = able ? calcDamage(b, after, actor, target.atkType, 100, rules, Math.random, true) : 0;
    const counterHit = able ? hitChance(b, after, actor, rules) : 0;
    const survives = disarmed || damage >= effectiveHp(target) ? 1 - hit / 100 : 1;
    return { damage, hit, counter: responds ? counter : 0, counterHit: responds ? counterHit : 0, responds, ...(disarmed ? { disarmed } : {}), expectedDamage: damage * hit / 100, expectedCounter: counter * counterHit / 100 * survives, reaction, firstStrike: false, range, counterRange: counterRange(responds) };
}
