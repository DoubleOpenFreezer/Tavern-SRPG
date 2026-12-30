// 战斗外使用道具（开战前的战场页与道具页共用）
import { h, toast, button, select } from './dom.js';
import { isGrowing, growthConfig, xpToNext, boostText } from '../growth.js';
import { itemLeft, itemSummary, useCampItem, campTargets } from '../items.js';
import * as ST from '../st.js';

/** 战斗外使用道具；没有战斗外道具时为 null */
export function campPanel(app, only = null) {
    const items = app.data.items.filter(i => i.when === 'camp' && (!only || i === only));
    if (!items.length) return null;
    const title = h('div.tsrpg-section-title', h('i.fa-solid.fa-campground'), ' 战斗外使用');
    if (ST.getBattle()?.active) return h('div.tsrpg-camp', title, h('div.tsrpg-muted', '战斗进行中，结束战斗后才能使用。'));
    const members = app.data.units.filter(u => items.some(i => campTargets(i, [u]).length));
    if (!members.length) return h('div.tsrpg-camp', title, h('div.tsrpg-muted', `${items.map(i => i.name).join('、')}需要小队里有${items.some(i => i.stats) ? '角色' : '开启成长的角色'}，请在「单位」页设置。`));
    const who = members.find(u => u.id === app.campUnit) || members[0];
    const lv = u => { if (!isGrowing(u)) return boostText(u.boosts) || '未开启成长'; const g = growthConfig(u.growth); return g.level >= g.maxLevel ? `Lv.${g.level} 已满级` : `Lv.${g.level}，经验 ${g.xp}/${xpToNext(g, g.level)}`; };
    return h('div.tsrpg-camp', title, h('div.tsrpg-row',
        select(members.map(u => [u.id, `${u.name}（${lv(u)}）`]), who.id, v => { app.campUnit = v; app.render(); }),
        items.map(i => button(`${i.icon} ${i.name} ×${itemLeft(i)}`, () => {
            try {
                const text = useCampItem(i, who);
                app.save();
                toast('success', text);
            } catch (err) { toast('warning', err.message); }
            app.render();
        }, { disabled: !itemLeft(i) || !campTargets(i, [who]).length, title: `${i.desc}\n${itemSummary(i)}${campTargets(i, [who]).length ? '' : '\n这个角色没有开启成长，不能使用'}` }))));
}
