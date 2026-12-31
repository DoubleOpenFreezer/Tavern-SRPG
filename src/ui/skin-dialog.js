// 玩家的皮肤：在单位已有的立绘里选一套，或添加自己的图片。只改变显示，不影响数值，也不会写进角色卡
import { h, button, textInput, checkbox, portraitImg, select } from './dom.js';
import { choices, setWardrobe, wardrobeOf, makeLook } from '../roles.js';
import { imageEditor } from './portrait-editor.js';

/** 一套立绘的缩略图 */
export const lookTile = (look, name, active, onclick, badge = '') => h(`button.tsrpg-look-tile${active ? '.active' : ''}`, { type: 'button', onclick, 'aria-pressed': String(!!active), title: name },
    portraitImg(look, 'tall') || h('div.tsrpg-portrait.empty', '没有图片'), h('span', name), badge ? h('small', badge) : null);

/** units：可以切换的单位（资料卡里的）；current：先显示哪一个；stage：战斗中关卡指定的立绘名 */
export function skinDialog(app, units, current = units[0], stage = '') {
    const p = app.data, close = () => { overlay.remove(); app.render(); };
    const box = h('div.tsrpg-dialog.tsrpg-skin-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '换立绘' });
    const overlay = h('div.tsrpg-overlay', {
        tabindex: '-1',
        onmousedown: e => { if (e.target === overlay) close(); },
        onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } },
    }, box);
    const update = next => { if (next) setWardrobe(p, current.id, next); app.save(); app.render(); draw(); };
    const draw = () => {
        const w = wardrobeOf(p, current.id), list = choices(p, current), pick = list.some(l => l.id === w.pick) ? w.pick : '', mine = w.own.find(l => l.id === pick);
        box.replaceChildren(...[
            h('div.tsrpg-section-title', h('i.fa-solid.fa-shirt'), ` 换立绘：${current.name}`),
            units.length > 1 ? select(units.map(u => [u.id, u.name]), current.id, id => { current = units.find(u => u.id === id); stage = ''; draw(); }) : null,
            h('div.tsrpg-look-list',
                lookTile(current, '默认', !pick, () => update({ ...w, pick: '' })),
                list.map(l => lookTile(l, l.name, l.id === pick, () => update({ ...w, pick: l.id }), w.own.includes(l) ? '自己添加' : '')),
                h('button.tsrpg-look-tile', { type: 'button', onclick: () => { const l = makeLook({ name: `我的立绘 ${w.own.length + 1}` }); update({ pick: l.id, own: [...w.own, l] }); } },
                    h('div.tsrpg-portrait.empty', h('i.fa-solid.fa-plus')), h('span', '添加自己的'))),
            mine ? h('div.tsrpg-look-form',
                h('div.tsrpg-row', textInput(mine.name, v => { mine.name = v.trim() || mine.name; update(); }, '名称'),
                    button('删除', () => { if (confirm(`删除「${mine.name}」？`)) update({ pick: '', own: w.own.filter(l => l !== mine) }); }, { icon: 'fa-trash', cls: 'danger' })),
                imageEditor(app, mine, 'portrait', { base: current, done: () => update() })) : null,
            stage ? h('div.tsrpg-warn', `这一关为「${current.name}」指定了立绘「${stage}」${app.settings.ui.stageLooks !== false ? '，现在显示的是它，选好的皮肤在其他关卡生效。' : '，已改为优先显示你选的皮肤。'}`) : null,
            checkbox('关卡和剧情指定的立绘优先', app.settings.ui.stageLooks !== false, on => { app.settings.ui.stageLooks = on; update(); }, '关闭后始终显示你选的皮肤，看不到作者安排的立绘变化'),
            h('small.tsrpg-muted', '只改变显示，不影响数值，也不会随「写入角色卡」带给别人。'),
            h('div.tsrpg-row', button('完成', close, { cls: 'primary' })),
        ].filter(Boolean));
    };
    draw();
    app.panel.append(overlay);
    overlay.focus();
}
