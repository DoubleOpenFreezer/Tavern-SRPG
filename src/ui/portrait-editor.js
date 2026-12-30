// 单位的立绘与头像：图片来源、上传、自动取景与手动微调
import { h, toast, button, select, field, textInput, renderToken, portraitImg, setFrame, currentFrame } from './dom.js';
import { pickImage, storeImage } from './images.js';
import * as ST from '../st.js';

const KINDS = {
    portrait: { name: '立绘', icon: 'fa-image-portrait', shape: 'tall', frame: 'pose', auto: '自动（别名含 {{user}} / {{char}} 时用对应头像）', help: '用在状态卡、交战确认和技能特写。没有立绘时用头像代替。' },
    avatar: { name: '头像', icon: 'fa-circle-user', shape: 'face', frame: 'face', auto: '自动（从立绘截取）', help: '用在棋子和角色条。' },
};

/** 换图片：旧的手动取景不再适用 */
function setImage(app, u, key, value) {
    if (value || key === 'portrait') u[key] = value; else delete u[key];
    if (key === 'portrait') {
        delete u.pose;
        if (!u.avatar) u.face = null; // 头像是从立绘截取的
    } else u.face = null;
    app.save(); app.render();
}

function imageEditor(app, u, key) {
    const k = KINDS[key], v = u[key] || '';
    const chars = ST.chatCharacters();
    const custom = !['', 'none', 'user', 'char', ...chars.map(([file]) => `char:${file}`)].includes(v);
    const embedded = v.startsWith('data:');
    const image = portraitImg(u, k.shape, () => toast('warning', `「${u.name}」的${k.name}载入失败，请检查图片`));
    const preview = h(`div.tsrpg-portrait-edit.${key}`, image || h('div.tsrpg-portrait.empty', `没有${k.name}`), key === 'avatar' ? renderToken({ ...u, maxHp: 0 }) : null);
    const manual = !!u[k.frame];
    const slider = (prop, label, min, max, step = 1) => field(label, h('input', { type: 'range', min, max, step, value: String(u[k.frame][prop]),
        oninput: e => { u[k.frame][prop] = Number(e.target.value); preview.querySelectorAll('img').forEach(img => setFrame(img, u[k.frame])); },
        onchange: () => { app.save(); app.render(); } }));
    const upload = async () => {
        const file = await pickImage();
        if (!file) return;
        try { setImage(app, u, key, await storeImage(file, key === 'avatar' ? `${u.id}_avatar` : u.id)); } catch (err) { toast('error', `设置${k.name}失败：${err.message || err}`); }
    };
    return h('div.tsrpg-portrait-kind',
        h('b', h(`i.fa-solid.${k.icon}`), ` ${k.name}`),
        h('div.tsrpg-portrait-row', preview, h('div.tsrpg-portrait-fields',
            h('div.tsrpg-row', button('上传图片', upload, { icon: 'fa-upload' }),
                custom ? button('移除', () => setImage(app, u, key, ''), { icon: 'fa-xmark' }) : null),
            field('图片来源', select([['', k.auto], ['none', '不使用'], ['user', '我的头像'], ['char', '当前角色卡的头像'],
                ...(chars.length > 1 || v.startsWith('char:') ? chars.map(([file, name]) => [`char:${file}`, `角色：${name}`]) : []),
                ...(custom ? [['custom', embedded ? '内嵌图片' : '自定义图片']] : [])], custom ? 'custom' : v, x => { if (x !== 'custom') setImage(app, u, key, x); })),
            field('或填写图片地址', textInput(custom && !embedded ? v : '', x => setImage(app, u, key, x.trim()), 'https://…')),
            image ? h('div.tsrpg-row', h('small.tsrpg-muted', manual ? '取景：手动' : '取景：自动'),
                manual ? button('恢复自动', () => { if (key === 'avatar') u.face = null; else delete u.pose; app.save(); app.render(); }, { icon: 'fa-wand-magic-sparkles' })
                    : button('手动调整', () => { u[k.frame] = currentFrame(u, k.shape); app.save(); app.render(); }, { icon: 'fa-crop-simple' })) : null,
            image && manual ? h('div.tsrpg-grid3', slider('x', '左右', 0, 100), slider('y', '上下', 0, 100), slider('zoom', '放大', 1, 5, 0.05)) : null,
            h('small.tsrpg-muted', k.help))));
}

export function portraitSection(app, u) {
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-image-portrait'), ' 立绘与头像'),
        h('div.tsrpg-portrait-kinds', imageEditor(app, u, 'portrait'), imageEditor(app, u, 'avatar')),
        h('small.tsrpg-muted', '只上传立绘就够了，头像会自动截取头部。透明或纯色背景的图片能找出人物的位置；背景复杂的图片按长宽比估计，不准时可以手动调整。上传的图片保存在 SillyTavern 的图片目录；导出资料卡或写入角色卡时会自动内嵌一份较小的。')];
}
