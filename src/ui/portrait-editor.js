// 单位的立绘与头像：图片来源、上传、自动取景与手动微调
import { h, toast, button, select, field, textInput, checkbox, renderToken, portraitImg, portraitFit, setFrame, currentFrame } from './dom.js';
import { cleanLooks, makeLook } from '../roles.js';
import { pickImage, storeImage } from './images.js';
import { cleanArtSize } from '../portraits.js';
import { SPRITE_GROUPS, spriteId } from '../sprites.js';
import { lookTile } from './skin-dialog.js';
import * as ST from '../st.js';

const KINDS = {
    portrait: { name: '立绘', icon: 'fa-image-portrait', shape: 'tall', frame: 'pose', auto: '自动（别名含 {{user}} / {{char}} 时用对应头像）', help: '站在战场角落和剧情对话旁时完整显示，不裁剪；背景透明的图片没有方框，巨龙之类可以把体型调大。交战确认、技能特写等固定画框里按取景裁剪。没有立绘时用头像代替。' },
    avatar: { name: '头像', icon: 'fa-circle-user', shape: 'face', frame: 'face', auto: '自动（从立绘截取）', help: '用在棋子和角色条。' },
};

/** 自带素材的选择窗口；选中后立即使用并关闭 */
function spriteDialog(app, current, onpick) {
    const close = () => overlay.remove();
    const overlay = h('div.tsrpg-overlay', {
        tabindex: '-1',
        onmousedown: e => { if (e.target === overlay) close(); },
        onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } },
    }, h('div.tsrpg-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '自带素材' },
        h('div.tsrpg-section-title', '自带素材'),
        SPRITE_GROUPS.map(([group, list]) => [h('div.tsrpg-label', group), h('div.tsrpg-sprite-list', Object.entries(list).map(([id, name]) =>
            h(`button.tsrpg-sprite-tile${id === current ? '.active' : ''}`, { type: 'button', 'aria-pressed': String(id === current), onclick: () => { close(); onpick(`sprite:${id}`); } },
                portraitImg({ portrait: `sprite:${id}` }), h('span', name))))]),
        h('div.tsrpg-row', button('取消', close))));
    app.panel.append(overlay);
    overlay.focus();
}

/** 换图片：旧的手动取景不再适用 */
function setImage(u, key, value, done) {
    if (value || key === 'portrait') u[key] = value; else delete u[key];
    if (key === 'portrait') {
        delete u.pose;
        if (!u.avatar) u.face = null; // 头像是从立绘截取的
    } else u.face = null;
    done();
}

/** base：u 是某个单位的其他立绘时，那个单位（用来画棋子）；done：修改后保存并重画 */
export function imageEditor(app, u, key, { base = null, done = () => { app.save(); app.render(); } } = {}) {
    const k = KINDS[key], v = u[key] || '', auto = base && key === 'portrait' ? '未设置' : k.auto;
    const chars = ST.chatCharacters();
    const custom = !['', 'none', 'user', 'char', ...chars.map(([file]) => `char:${file}`)].includes(v);
    const embedded = v.startsWith('data:'), sprite = v.startsWith('sprite:');
    const onfail = () => toast('warning', `「${u.name}」的${k.name}载入失败，请检查图片`);
    const image = key === 'portrait' && !u[k.frame] ? portraitFit(u, onfail) : portraitImg(u, k.shape, onfail);
    const preview = h(`div.tsrpg-portrait-edit.${key}`, image || h('div.tsrpg-portrait.empty', `没有${k.name}`), key === 'avatar' ? renderToken({ ...(base ? { ...u, name: base.name, side: base.side, icon: base.icon, color: base.color } : u), maxHp: 0 }) : null);
    const manual = !!u[k.frame];
    const slider = (prop, label, min, max, step = 1) => field(label, h('input', { type: 'range', min, max, step, value: String(u[k.frame][prop]),
        oninput: e => { u[k.frame][prop] = Number(e.target.value); preview.querySelectorAll('img').forEach(img => setFrame(img, u[k.frame])); },
        onchange: done }));
    const upload = async () => {
        const file = await pickImage();
        if (!file) return;
        try { setImage(u, key, await storeImage(file, key === 'avatar' ? `${u.id}_avatar` : u.id), done); } catch (err) { toast('error', `设置${k.name}失败：${err.message || err}`); }
    };
    return h('div.tsrpg-portrait-kind',
        h('b', h(`i.fa-solid.${k.icon}`), ` ${k.name}`),
        h('div.tsrpg-portrait-row', preview, h('div.tsrpg-portrait-fields',
            h('div.tsrpg-row', button('上传图片', upload, { icon: 'fa-upload' }),
                button('自带素材', () => spriteDialog(app, spriteId(v), x => setImage(u, key, x, done)), { icon: 'fa-ghost', title: '像素风的怪物、士兵和人物' }),
                custom ? button('移除', () => setImage(u, key, '', done), { icon: 'fa-xmark' }) : null),
            field('图片来源', select([['', auto], ['none', '不使用'], ['user', '我的头像'], ['char', '当前角色卡的头像'],
                ...(chars.length > 1 || v.startsWith('char:') ? chars.map(([file, name]) => [`char:${file}`, `角色：${name}`]) : []),
                ...(custom ? [['custom', sprite ? '自带素材' : embedded ? '内嵌图片' : '自定义图片']] : [])], custom ? 'custom' : v, x => { if (x !== 'custom') setImage(u, key, x, done); })),
            field('或填写图片地址', textInput(custom && !embedded && !sprite ? v : '', x => setImage(u, key, x.trim(), done), 'https://…')),
            image ? h('div.tsrpg-row', h('small.tsrpg-muted', manual ? '取景：手动' : '取景：自动'),
                manual ? button('恢复自动', () => { if (key === 'avatar') u.face = null; else delete u.pose; done(); }, { icon: 'fa-wand-magic-sparkles' })
                    : button('手动调整', () => { u[k.frame] = currentFrame(u, k.shape); done(); }, { icon: 'fa-crop-simple' })) : null,
            image && manual ? h('div.tsrpg-grid3', slider('x', '左右', 0, 100), slider('y', '上下', 0, 100), slider('zoom', '放大', 1, 5, 0.05)) : null,
            image && key === 'portrait' ? field(`体型 ${u.artSize || 100}%`, h('input', { type: 'range', min: 50, max: 300, step: 10, value: String(u.artSize || 100),
                onchange: e => { const n = cleanArtSize(e.target.value); if (n) u.artSize = n; else delete u.artSize; done(); } }), '站在战场角落和剧情对话旁时放大多少；最大不超过棋盘') : null,
            h('small.tsrpg-muted', k.help))));
}

export function portraitSection(app, u) {
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-image-portrait'), ' 立绘与头像'),
        h('div.tsrpg-portrait-kinds', imageEditor(app, u, 'portrait'), imageEditor(app, u, 'avatar')),
        h('small.tsrpg-muted', '只上传立绘就够了，头像会自动截取头部。透明或纯色背景的图片能找出人物的位置；背景复杂的图片按长宽比估计，不准时可以手动调整。上传的图片保存在 SillyTavern 的图片目录；导出资料卡或写入角色卡时会自动内嵌一份较小的。'),
        looksEditor(app, u)];
}

/** 单位的其他立绘：玩家可以当皮肤换，关卡和剧情也可以指定 */
function looksEditor(app, u) {
    const ed = app.ed, looks = u.looks || [], cur = looks.find(l => l.id === ed.lookId);
    const save = list => { const next = cleanLooks(list); if (next.length) u.looks = next; else delete u.looks; app.save(); app.render(); };
    return h('div.tsrpg-looks',
        h('div.tsrpg-label', '其他立绘（皮肤、换装、表情、变身）'),
        h('small.tsrpg-muted', '玩家可以在战场上点「换立绘」当皮肤使用；也可以在「地图」页让某一关使用它，或在剧情里中途切换、给单句台词换表情。'),
        h('div.tsrpg-look-list',
            looks.map(l => lookTile(l, l.name, l === cur, () => { ed.lookId = l === cur ? null : l.id; app.render(); }, l.hidden ? '仅剧情' : '')),
            h('button.tsrpg-look-tile', { type: 'button', onclick: () => { const l = makeLook({ name: `立绘 ${looks.length + 1}` }); ed.lookId = l.id; save([...looks, l]); } },
                h('div.tsrpg-portrait.empty', h('i.fa-solid.fa-plus')), h('span', '添加立绘'))),
        cur ? h('div.tsrpg-look-form',
            h('div.tsrpg-row', textInput(cur.name, v => { cur.name = v.trim() || cur.name; app.save(); app.render(); }, '名称，例如：黑化'),
                checkbox('玩家不能选', cur.hidden, on => { if (on) cur.hidden = true; else delete cur.hidden; app.save(); app.render(); }, '只由关卡和剧情使用，避免剧透'),
                button('删除', () => { if (confirm(`删除立绘「${cur.name}」？用到它的关卡和剧情会改为显示平时的立绘。`)) save(looks.filter(l => l !== cur)); }, { icon: 'fa-trash', cls: 'danger' })),
            h('small.tsrpg-muted', '名称会在切换时显示，也会告诉 LLM。'),
            h('div.tsrpg-portrait-kinds', imageEditor(app, cur, 'portrait', { base: u }), imageEditor(app, cur, 'avatar', { base: u }))) : null);
}
