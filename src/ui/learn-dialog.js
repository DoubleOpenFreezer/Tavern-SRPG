// 学习技能：查看角色几级学会哪些技能，玩家可以不等升级、直接解锁
import { h, button, select } from './dom.js';
import { isGrowing, knows, skillLevel } from '../growth.js';
import { skillSummary } from '../narrator.js';
import { battleUnitTypes } from '../engine.js';

export const hasLessons = u => !!u && u.kind !== 'object' && !!u.skills?.some(s => s.learn);

/** 一个技能现在的学习状态 */
export const learnState = (u, s) => !s.learn ? '一开始就会' : s.learn <= skillLevel(u) ? `Lv.${s.learn} 已学会` : s.early ? `已提前解锁（原定 Lv.${s.learn}）` : `Lv.${s.learn} 学会`;

export function setEarly(s, on) { if (on) s.early = true; else delete s.early; }

/** units：可以切换的单位；fighting：战斗中打开，解锁后立刻可用，收回要到下一场 */
export function learnDialog(app, units, current = units[0], fighting = false) {
    const types = battleUnitTypes(app.data.unitTypes), close = () => { overlay.remove(); app.render(); };
    const box = h('div.tsrpg-dialog.tsrpg-skin-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '学习技能' });
    const overlay = h('div.tsrpg-overlay', {
        tabindex: '-1',
        onmousedown: e => { if (e.target === overlay) close(); },
        onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } },
    }, box);
    const change = fn => { fn(); app.save(); app.render(); draw(); };
    const draw = () => {
        const level = skillLevel(current), list = [...current.skills].sort((a, b) => (a.learn || 0) - (b.learn || 0)), waiting = list.filter(s => !knows(s, level));
        box.replaceChildren(...[
            h('div.tsrpg-section-title', h('i.fa-solid.fa-graduation-cap'), ` 学习技能：${current.name} Lv.${level}`),
            units.length > 1 ? select(units.map(u => [u.id, u.name]), current.id, id => { current = units.find(u => u.id === id); draw(); }) : null,
            current.squad && !isGrowing(current) ? h('div.tsrpg-warn', '这个角色没有开启成长，等级不会提高，只能直接解锁。') : null,
            h('div.tsrpg-lessons', list.map(s => h(`div.tsrpg-lesson${knows(s, level) ? '' : '.locked'}`,
                h('div', h('b', s.name), h('small.tsrpg-muted', learnState(current, s)), h('small', skillSummary(s, types)), s.desc ? h('small.tsrpg-muted', s.desc) : null),
                !knows(s, level) ? button('直接解锁', () => change(() => setEarly(s, true)), { icon: 'fa-unlock' })
                    : s.early && s.learn > level ? button('收回', () => change(() => setEarly(s, false)), { icon: 'fa-rotate-left', title: '恢复成到等级才学会' }) : null))),
            h('small.tsrpg-muted', `升级时会自动学会。${fighting ? '直接解锁的技能这场战斗马上能用；收回要到下一场才生效。' : '直接解锁的技能从下一场战斗起可以使用。'}提前解锁只算你自己的进度，不会随「写入角色卡」带给别人。`),
            h('div.tsrpg-row', waiting.length > 1 ? button('全部解锁', () => change(() => waiting.forEach(s => setEarly(s, true))), { icon: 'fa-unlock' }) : null, button('完成', close, { cls: 'primary' })),
        ].filter(Boolean));
    };
    draw();
    app.panel.append(overlay);
    overlay.focus();
}
