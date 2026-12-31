// 特质效果的编辑行、临时强化的字段，以及地图页的「本关角色设定」
import { h, button, select, field, numInput, textInput, checkbox, renderToken } from './dom.js';
import { TRAIT_EFFECTS, traitSummary } from '../engine.js';
import { setRole, cleanBoost } from '../roles.js';
import { scriptRefs } from '../script.js';

/** 特质与临时强化共用：每行一个效果，直接修改 owner.effects */
export function effectRows(owner, save, redraw, note = '常驻') {
    return (owner.effects || []).map(e => {
        const d = TRAIT_EFFECTS[e.type] || {};
        return h('div.tsrpg-effect',
            select(Object.entries(TRAIT_EFFECTS).map(([id, def]) => [id, def.name]), e.type, type => {
                e.type = type; e.value = TRAIT_EFFECTS[type].value; e.flat = false; redraw();
            }),
            h('label.tsrpg-inline', numInput(e.value, v => { e.value = v; save(); }, { min: 0 }),
                h('small', d.stat && e.flat ? '固定值' : d.unit || '')),
            d.stat && !d.flat ? checkbox('固定数值加成', e.flat, v => { e.flat = v; redraw(); }) : h('small.tsrpg-muted', e.type === 'attract' ? '优先攻击，无法攻击时可选其他目标' : d.stat ? note : '自己阵营回合开始触发'),
            button('', () => { owner.effects.splice(owner.effects.indexOf(e), 1); redraw(); }, { icon: 'fa-xmark', cls: 'danger', title: '移除效果' }));
    });
}

export const newBoost = () => cleanBoost({ name: '觉醒', effects: [{ type: 'atk_up', value: 30 }] });

/** 临时强化的名称、说明、最大 HP 与效果；more 放在同一行的其他字段 */
export function boostFields(b, done, more = null) {
    return [
        h('div.tsrpg-grid3',
            field('强化名称', textInput(b.name, v => { b.name = v; done(); }, '例如：觉醒'), '同名的强化不叠加，后来的取代之前的'),
            field('最大 HP 提高 %', numInput(b.hp, v => { b.hp = Math.max(0, Math.min(500, Math.round(v))); done(); }, { min: 0, max: 500 }), '当前 HP 也增加同样多'),
            more),
        field('说明（会告诉 LLM）', textInput(b.desc, v => { b.desc = v; done(); }, '例如：双眼泛起金光，动作快得看不清')),
        effectRows(b, done, done, '强化期间'),
        h('div.tsrpg-row', button('添加强化效果', () => { b.effects.push({ type: 'atk_up', value: 30 }); done(); }, { icon: 'fa-plus' }),
            h('small.tsrpg-muted', traitSummary(b) || '还没有效果'))];
}

/** 本关角色设定：在这张地图登场的单位各自使用的立绘与强化 */
export function rolesEditor(app, m) {
    const ids = new Set([...m.placements, ...(m.reinforcements || [])].map(p => p.unitId).concat(scriptRefs(m.script).units, Object.keys(m.roles || {})));
    const units = app.data.units.filter(u => ids.has(u.id)), order = { player: 0, ally: 1, enemy: 2 };
    units.sort((a, b) => order[a.side] - order[b.side]);
    const row = u => {
        const role = m.roles?.[u.id] || {}, looks = u.looks || [];
        const set = over => { setRole(m, u.id, { ...role, ...over }); app.save(); app.render(); };
        const missing = role.look && !looks.some(l => l.id === role.look);
        return h('div.tsrpg-role',
            h('div.tsrpg-guard-row', renderToken({ ...u, defId: u.id, skin: role.look, maxHp: 0 }), h('span', u.name),
                looks.length || missing ? select([['', '平时的立绘'], ...(missing ? [[role.look, '（已删除的立绘）']] : []), ...looks.map(l => [l.id, `立绘：${l.name}`])], role.look || '', look => set({ look }))
                    : h('a.tsrpg-link', { onclick: () => { app.ed.unitId = u.id; app.setTab('units'); } }, '添加其他立绘'),
                role.boost ? button('取消强化', () => set({ boost: null }), { icon: 'fa-xmark' }) : button('本关强化', () => set({ boost: newBoost() }), { icon: 'fa-bolt' })),
            role.boost ? h('div.tsrpg-story-act', boostFields(role.boost, () => set({}))) : null);
    };
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-masks-theater'), ' 本关角色设定'),
        h('small.tsrpg-muted', '某个角色只在这一关使用的立绘和强化，登场时就生效，战斗结束后不保留。想在战斗中途变化，请在下方「剧情」里用「切换立绘」「临时强化」。'),
        units.length ? h('details.tsrpg-details', { open: !!m.roles || !!app.ed.rolesOpen, ontoggle: e => { app.ed.rolesOpen = e.target.open; } },
            h('summary', '设定角色的立绘与强化'), h('div.tsrpg-roles', units.map(row))) : h('div.tsrpg-muted', '还没有放置单位。')];
}
