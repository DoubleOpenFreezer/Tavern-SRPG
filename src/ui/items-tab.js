// 道具页：编辑道具
import { h, add, clear, button, select, field, numInput, textInput, textArea, checkbox, groupSections } from './dom.js';
import { makeItem, defaultItems } from '../defaults.js';
import { ITEM_EFFECTS, ITEM_WHEN, ITEM_TARGETS, ITEM_AFFECTS, DROP_FROM, itemLeft, itemSummary, normalizeItem } from '../items.js';
import { effectRow, listItem, profileNote } from './editors.js';
import { campPanel } from './camp.js';

export function renderItemsTab(app, root) {
    clear(root);
    const items = app.data.items, ed = app.ed;
    const cur = items.find(i => i.id === ed.itemId) || items[0] || null;
    const missing = defaultItems().filter(d => !items.some(i => i.id === d.id));
    const list = h('div.tsrpg-list', { 'data-scroll': 'items-list' },
        button('新建道具', () => { const i = makeItem(); items.push(i); ed.itemId = i.id; app.save(); app.render(); }, { icon: 'fa-plus' }),
        missing.length ? button('补回自带道具', () => { items.push(...missing); app.save(); app.render(); }, { icon: 'fa-rotate-left', title: missing.map(i => i.name).join('、') }) : null,
        items.map(i => listItem(i === cur, () => { ed.itemId = i.id; app.render(); },
            h('span.tsrpg-item-icon', i.icon), h('span', i.name), h('small.tsrpg-muted', `×${itemLeft(i)}${i.when === 'camp' ? ' 战斗外' : ''}`))));
    root.append(profileNote(app));
    root.append(h('div.tsrpg-editor', list, h('div.tsrpg-form', { 'data-scroll': `items-form-${cur?.id || ''}` },
        cur ? itemForm(app, cur) : h('div.tsrpg-empty', '还没有道具。新建一个，或补回自带道具。'))));
}

/** 掉落池：哪些敌人会掉、概率多少 */
function dropEditor(app, i) {
    const save = () => { app.save(); app.render(); };
    const types = app.data.unitTypes, foes = app.data.units.filter(u => u.side === 'enemy' && u.kind !== 'object');
    const row = d => {
        const value = d.id ? `${d.from}:${d.id}` : d.from;
        const options = [...Object.entries(DROP_FROM), ...types.map(t => [`type:${t.id}`, `兵种：${t.name}`]), ...foes.map(u => [`unit:${u.id}`, `单位：${u.name}`])];
        if (!options.some(([v]) => v === value)) options.push([value, '（已删除的兵种或单位）']);
        return h('div.tsrpg-row',
            select(options, value, v => { const [from, ...id] = v.split(':'); d.from = from; d.id = id.join(':'); save(); }),
            h('label.tsrpg-inline', numInput(d.chance, v => { d.chance = Math.max(0, Math.min(100, Math.round(v))); save(); }, { min: 0, max: 100, step: 5 }), h('small', '%')),
            button('', () => { i.drops.splice(i.drops.indexOf(d), 1); save(); }, { icon: 'fa-xmark', cls: 'danger', title: '移除' }));
    };
    return [h('div.tsrpg-section-title', '敌人掉落'),
        h('small.tsrpg-muted', i.drops.length ? '击败符合条件的敌人时有概率获得 1 个；符合多条时取最高概率。强敌＝最大HP 达到敌人平均的 1.5 倍，或关键目标。' : '没有敌人会掉落这个道具。'),
        i.drops.map(row),
        button('添加掉落来源', () => { i.drops.push({ from: 'all', id: '', chance: 10 }); save(); }, { icon: 'fa-plus' })];
}

/** 对自定义变量的影响；只对启用了该变量的角色有效 */
function gaugeEditor(app, i) {
    const gauges = app.data.gauges, list = i.gauges || [];
    if (!gauges.length && !list.length) return null;
    const save = () => { normalizeItem(i); app.save(); app.render(); };
    return [h('div.tsrpg-section-title', '影响变量'),
        h('small.tsrpg-muted', '正数恢复，负数减少；只对启用了该变量的角色有效。'),
        list.map(c => {
            const options = gauges.map(g => [g.id, g.name]);
            if (!gauges.some(g => g.id === c.gauge)) options.push([c.gauge, '（已删除的变量）']);
            return h('div.tsrpg-row', select(options, c.gauge, v => { c.gauge = v; save(); }), numInput(c.value, v => { c.value = v; save(); }),
                button('', () => { list.splice(list.indexOf(c), 1); save(); }, { icon: 'fa-xmark', cls: 'danger', title: '移除' }));
        }),
        gauges.length ? button('添加变量', () => { i.gauges = [...list, { gauge: gauges[0].id, value: Math.ceil(gauges[0].max / 2) }]; save(); }, { icon: 'fa-plus' }) : null];
}

function itemForm(app, i) {
    const set = k => v => { i[k] = v; normalizeItem(i); app.save(); app.render(); };
    const camp = i.when === 'camp', tile = i.target === 'tile';
    const el = h('div',
        h('div.tsrpg-row', h('b.tsrpg-form-title', `${i.icon} ${i.name}`), h('div.tsrpg-spacer'),
            button('删除', () => {
                if (!confirm(`删除道具「${i.name}」？`)) return;
                app.data.items.splice(app.data.items.indexOf(i), 1);
                app.save(); app.render();
            }, { icon: 'fa-trash', cls: 'danger' })),
        h('div.tsrpg-muted', itemSummary(i, app.data.gauges)),
        camp ? campPanel(app, i) : null,
        h('div.tsrpg-section-title', '基本'),
        h('div.tsrpg-grid3',
            field('名称', textInput(i.name, set('name'))),
            field('图标', textInput(i.icon, set('icon')), '一个表情或字'),
            field('使用场合', select(Object.entries(ITEM_WHEN), i.when, v => { i.when = v; i.refill = v === 'battle'; if (v === 'camp' && !i.xp) i.xp = 50; set('when')(v); }))),
        field('描述', textArea(i.desc, set('desc'), 2, '给 AI 描写用的外观与效果')),
        h('div.tsrpg-section-title', '数量'),
        camp ? null : checkbox('每场战斗开始时补满', i.refill, v => { i.left = i.uses; set('refill')(v); }, '关闭后用完为止，结束战斗时扣除'),
        h('div.tsrpg-grid3',
            field('使用次数', numInput(i.uses, v => { const full = i.left >= i.uses; i.uses = Math.max(1, v); if (full) i.left = i.uses; set('uses')(i.uses); }, { min: 1, max: 99 })),
            i.refill ? null : field('剩余次数', numInput(i.left, set('left'), { min: 0, max: i.uses })),
            field('额外库存', h('div.tsrpg-row', button('−1', () => set('extra')(i.extra - 1), { disabled: !i.extra }), numInput(i.extra, set('extra'), { min: 0, max: 999 }), button('＋1', () => set('extra')(i.extra + 1))), '敌人掉落或手动添加的，用掉才减少'),
            i.refill || i.left >= i.uses ? null : field('补充', button('补满', () => set('left')(i.uses), { icon: 'fa-box-open' }))));
    if (camp) {
        add(el, h('div.tsrpg-section-title', '效果'),
            field('增加经验', numInput(i.xp, set('xp'), { min: 0, step: 10 }), '会乘以角色的经验倍率；只对小队中开启成长的角色有效'),
            dropEditor(app, i));
        return groupSections(el);
    }
    add(el,
        h('div.tsrpg-section-title', '目标'),
        h('div.tsrpg-grid3',
            field('选择', select(Object.entries(ITEM_TARGETS), i.target, set('target'))),
            field('距离', numInput(i.range, set('range'), { min: 0 }), '目标离最近的友军几格以内，0＝不限'),
            tile ? field('半径', numInput(i.radius, set('radius'), { min: 0, max: 10 }), '0＝只有选中的格子') : null,
            tile ? field('作用对象', select(Object.entries(ITEM_AFFECTS), i.affects, set('affects'))) : null),
        h('div.tsrpg-section-title', '效果'),
        h('div.tsrpg-grid3',
            field('固定伤害', numInput(i.damage, set('damage'), { min: 0 }), '无视防御，必定命中'),
            field('伤害（最大HP %）', numInput(i.damagePct, set('damagePct'), { min: 0, max: 100, step: 5 }))),
        i.effects.map(e => effectRow(app, i, e, ITEM_EFFECTS)),
        button('添加效果', () => { i.effects.push({ type: 'heal_pct', value: ITEM_EFFECTS.heal_pct.value, turns: 0 }); app.save(); app.render(); }, { icon: 'fa-plus' }),
        gaugeEditor(app, i),
        dropEditor(app, i));
    return groupSections(el);
}
