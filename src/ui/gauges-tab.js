// 变量页：自定义奥义条、MP 等，并选择用于哪些角色
import { h, clear, button, select, field, numInput, textInput, textArea, checkbox, groupSections } from './dom.js';
import { GAUGE_START, GAUGE_TRIGGERS, GAUGE_LEVELS, gaugeWord, GAUGE_PRESETS, makeGauge, normalizeGauge, canUseGauge, gainSummary, removeGauge, SPECIAL_WHO, SPECIAL_AT, SPECIAL_PRESETS, makeSpecial, specialWhen, BUFF_MODES, buffSummary } from '../gauges.js';
import { GAUGE_EFFECTS } from '../engine.js';
import { canJoinSquad } from '../growth.js';
import { makeItem } from '../defaults.js';
import { listItem, profileNote, skillForm } from './editors.js';

export function renderGaugesTab(app, root) {
    clear(root);
    const list = app.data.gauges, ed = app.ed;
    const cur = list.find(g => g.id === ed.gaugeId) || list[0] || null;
    const create = over => { const g = makeGauge(over); list.push(g); ed.gaugeId = g.id; app.save(); app.render(); };
    root.append(profileNote(app));
    root.append(h('div.tsrpg-editor',
        h('div.tsrpg-list', { 'data-scroll': 'gauges-list' },
            button('新建变量', () => create(), { icon: 'fa-plus' }),
            Object.values(GAUGE_PRESETS).map(p => button(`${p.icon} ${p.name}模板`, () => create(p), { title: `上限 ${p.max}，${GAUGE_START[p.start]}` })),
            list.map(g => listItem(g === cur, () => { ed.gaugeId = g.id; app.render(); }, h('span.tsrpg-item-icon', g.icon), h('span', g.name)))),
        h('div.tsrpg-form', { 'data-scroll': `gauges-form-${cur?.id || ''}` },
            cur ? gaugeForm(app, cur) : h('div.tsrpg-empty', '变量是角色的专属数值，例如主角的奥义条或法师的 MP：在战斗中增减，技能可以设定为消耗它。只能用于玩家小队里的角色。新建一个，或从模板开始。'))));
}

function gaugeForm(app, g) {
    const set = k => v => { g[k] = v; normalizeGauge(g); app.save(); app.render(); };
    const mine = app.data.units.filter(u => u.side === 'player' && canJoinSquad(u));
    const users = mine.filter(u => canUseGauge(u) && g.units.includes(u.id));
    const items = app.data.items.filter(i => i.when === 'battle' && i.gauges?.some(c => c.gauge === g.id));
    const costly = users.flatMap(u => u.skills.filter(s => s.cost?.gauge === g.id).map(s => `${u.name}的${s.name}（${s.cost.amount}）`));
    return groupSections(h('div',
        h('div.tsrpg-row', h('b.tsrpg-form-title', `${g.icon} ${g.name}`), h('div.tsrpg-spacer'),
            button('删除', () => {
                if (!confirm(`删除变量「${g.name}」？技能上对它的消耗也会去掉。`)) return;
                removeGauge(app.data, g);
                app.save(); app.render();
            }, { icon: 'fa-trash', cls: 'danger' })),
        h('div.tsrpg-muted', `上限 ${g.max}，${GAUGE_START[g.start]}；${gainSummary(g)}${g.buffs ? `；增益：${buffSummary(g)}` : ''}`),
        h('div.tsrpg-section-title', '基本'),
        h('div.tsrpg-grid3',
            field('名称', textInput(g.name, set('name'))),
            field('图标', textInput(g.icon, set('icon')), '一个表情或字，可留空'),
            field('颜色', h('input', { type: 'color', value: g.color, onchange: e => set('color')(e.target.value) })),
            field('上限', numInput(g.max, set('max'), { min: 1, max: 9999 })),
            field('战斗开始时', select(Object.entries(GAUGE_START), g.start, set('start')))),
        h('div.tsrpg-section-title', '用于哪些角色'),
        mine.length ? mine.map(u => canUseGauge(u)
            ? checkbox(u.name, g.units.includes(u.id), on => set('units')(on ? [...g.units, u.id] : g.units.filter(x => x !== u.id)))
            : h('div.tsrpg-row', h('span.tsrpg-muted', `${u.name}（不在小队）`), button('编入小队', () => { u.squad = true; app.save(); app.render(); }, { icon: 'fa-user-plus' })))
            : h('div.tsrpg-muted', '还没有我方角色，请先在「单位」页创建。'),
        h('small.tsrpg-muted', '只有小队里由玩家操作的角色能使用变量，AI 控制的单位没有。'),
        h('div.tsrpg-section-title', '什么时候变化'),
        h('div.tsrpg-grid3', Object.entries(GAUGE_TRIGGERS).map(([k, t]) => field(t.name, numInput(g.gains[k], v => set('gains')({ ...g.gains, [k]: v })), t.help))),
        h('small.tsrpg-muted', '正数增加，负数减少，0 为不变。填了几项就分别计算几项，例如「被敌人攻击」和「被攻击并受伤」都填时，受伤会加两份；想要受伤才增加，就把「被敌人攻击」设为 0。中毒和地形伤害不算被攻击。'),
        h('div.tsrpg-section-title', '按数值提供增益'),
        buffEditor(app, g),
        h('div.tsrpg-section-title', '特殊行动'),
        specialEditor(app, g),
        h('div.tsrpg-section-title', '告诉 AI 怎么描写'),
        field('这是什么', textArea(g.desc, set('desc'), 2, '例如：施展法术消耗的魔力')),
        field('怎么写', textArea(g.hint || '', set('hint'), 2, '例如：施法时写出魔力的流动，法力不足后不要再额外写出施法')),
        h('div.tsrpg-grid2', Object.entries(GAUGE_LEVELS).map(([k, l]) => field(`${l.name}时`, textInput(g.levels?.[k] || '', v => set('levels')({ ...g.levels, [k]: v }), gaugeWord({ start: g.start, max: 100, value: { full: 100, high: 50, low: 10, empty: 0 }[k] }))))),
        h('small.tsrpg-muted', '每次请 AI 描写时，会附上角色当前处于哪个阶段，以及哪些技能因为不足而放不出来。留空时用灰字的说法。'),
        h('div.tsrpg-section-title', '道具'),
        h('div.tsrpg-row', h('span.tsrpg-muted', items.length ? items.map(i => `${i.icon} ${i.name}（${i.gauges.filter(c => c.gauge === g.id).map(c => `${c.value > 0 ? '+' : ''}${c.value}`).join('、')}）`).join('、') : '还没有道具影响它。'),
            button('新建恢复道具', () => {
                const i = makeItem({ name: `${g.name}药剂`, icon: g.icon || '🧪', desc: `恢复${g.name}的药剂。`, uses: 2, left: 2, gauges: [{ gauge: g.id, value: Math.ceil(g.max / 2) }] });
                app.data.items.push(i); app.ed.itemId = i.id; app.save(); app.setTab('items');
            }, { icon: 'fa-plus' })),
        h('div.tsrpg-section-title', '技能消耗'),
        h('div.tsrpg-muted', costly.length ? costly.join('、') : '还没有技能消耗它。在「单位」页编辑角色的技能时，可以选择「消耗变量」。')));
}

/** 增益：按变量当前的数值给主人的常驻效果 */
function buffEditor(app, g) {
    const list = g.buffs || [], save = () => { normalizeGauge(g); app.save(); app.render(); };
    return h('div',
        h('small.tsrpg-muted', '保持数值就一直有效，用掉后立即减弱。例如怒气越高攻击力越高，需要时再消耗怒气放杀招；杀招本身仍按消耗前的数值计算。选「下降」类效果可以做成代价。'),
        list.map(e => {
            const d = GAUGE_EFFECTS[e.type], set = k => v => { e[k] = v; save(); };
            return h('div.tsrpg-effect.tsrpg-buff',
                select(Object.entries(BUFF_MODES), e.mode, v => { e.mode = v; delete e.at; save(); }),
                e.mode === 'scale' ? null : h('label.tsrpg-inline', numInput(e.at, set('at'), { min: e.mode === 'step' ? 1 : 0, max: g.max }), h('small', e.mode === 'step' ? '点' : '时')),
                select(Object.entries(GAUGE_EFFECTS).map(([id, def]) => [id, def.name]), e.type, v => { e.type = v; e.value = GAUGE_EFFECTS[v].value; delete e.flat; save(); }),
                h('label.tsrpg-inline', numInput(e.value, set('value'), { min: 0 }), h('small', e.flat ? '固定值' : d.unit || '')),
                d.stat && !d.flat ? checkbox('固定数值', !!e.flat, set('flat')) : null,
                button('', () => { g.buffs = list.filter(x => x !== e); save(); }, { icon: 'fa-xmark', cls: 'danger', title: '移除增益' }));
        }),
        h('div.tsrpg-row', button('添加增益', () => { g.buffs = [...list, { type: 'atk_up', value: 30, mode: 'scale' }]; save(); }, { icon: 'fa-plus' })));
}

/** 特殊行动：变量到达某个值时，自己 / 敌人 / 友军可以使用的技能 */
function specialEditor(app, g) {
    const list = g.specials || [], ed = app.ed;
    const cur = list.find(s => s.id === ed.specialId) || list[0];
    const save = () => { normalizeGauge(g); app.save(); app.render(); };
    const set = k => v => { cur[k] = v; save(); };
    const add = k => { const s = makeSpecial(g, k); g.specials = [...list, s]; ed.specialId = s.id; save(); };
    const units = cur && cur.who !== 'self' ? app.data.units.filter(u => u.kind !== 'object' && (u.side === 'enemy') === (cur.who === 'enemy')) : [];
    return h('div',
        h('small.tsrpg-muted', '变量到达某个值时才能使用的技能，例如怒气满了自己能用杀招，MP 归零时敌人能用高威力攻击。能用时 AI 会优先使用，我方的显示在行动菜单最上面。'),
        h('div.tsrpg-row', Object.entries(SPECIAL_PRESETS).map(([k, p]) => button(p.label, () => add(k), { icon: 'fa-plus' }))),
        list.length > 1 ? field('选择特殊行动', select(list.map(s => [s.id, `${SPECIAL_WHO[s.who]}：${s.skill.name}`]), cur.id, v => { ed.specialId = v; app.render(); })) : null,
        cur ? h('div.tsrpg-special',
            h('b', `${specialWhen(g.name, cur)}时，${SPECIAL_WHO[cur.who]}可以使用【${cur.skill.name}】`),
            h('div.tsrpg-grid4',
                field('谁能用', select(Object.entries(SPECIAL_WHO), cur.who, v => { cur.who = v; cur.after = 0; save(); }), cur.who === 'ally' ? '包括友军和其他我方角色' : ''),
                field(`${g.name}什么时候`, select(Object.entries(SPECIAL_AT), cur.at, set('at'))),
                ['gte', 'lte'].includes(cur.at) ? field('数值', numInput(cur.value, set('value'), { min: 0, max: g.max }), `上限 ${g.max}`) : null,
                cur.who === 'self' ? field(`使用后${g.name}变化`, numInput(cur.after, set('after')), '正数增加，负数减少，0 为不变') : null),
            units.length ? h('div', h('span.tsrpg-label', '只给这些单位（都不选＝所有单位）'),
                h('div.tsrpg-row', units.map(u => checkbox(u.name, cur.units.includes(u.id), on => set('units')(on ? [...cur.units, u.id] : cur.units.filter(x => x !== u.id)))))) : null,
            skillForm(app, null, cur.skill, () => { g.specials = list.filter(s => s !== cur); save(); }),
            h('small.tsrpg-muted', cur.who === 'self' ? '' : cur.who === 'enemy' ? '伤害技能和减益只能对处于这个状态的角色使用；想避免每个敌人都连续使用，可以让技能给目标恢复一些变量，或设置冷却、次数。' : '治疗和增益只能对处于这个状态的角色使用；不加效果、只恢复变量也可以。')) : null);
}
