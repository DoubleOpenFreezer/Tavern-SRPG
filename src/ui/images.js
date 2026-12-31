// 图片的选择、缩小、上传与内嵌（需要浏览器）
import { h } from './dom.js';
import { IMAGE_FOLDER, isLocalImage } from '../portraits.js';
import * as ST from '../st.js';

const STORED = { w: 768, h: 1152, quality: 0.88 }; // 存到 SillyTavern 图片目录
const EMBEDDED = { w: 384, h: 576, quality: 0.8 }; // 写进资料卡文件 / 角色卡

const readUrl = blob => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('读取图片失败'));
    r.readAsDataURL(blob);
});

/** 缩小到指定尺寸以内，保留透明背景；横图（例如展开翅膀的龙）按横过来的尺寸算 */
async function shrink(blob, { w, h: hh, quality }) {
    const bmp = await createImageBitmap(blob).catch(() => { throw new Error('这个文件不是可用的图片'); });
    if (bmp.width > bmp.height) [w, hh] = [hh, w];
    const k = Math.min(1, w / bmp.width, hh / bmp.height);
    const canvas = h('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * k));
    canvas.height = Math.max(1, Math.round(bmp.height * k));
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    // 不支持 WebP 编码的浏览器会得到 PNG
    return new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('图片转换失败')), 'image/webp', quality));
}

/** 保存图片并返回地址；SillyTavern 不能上传时退回为较小的内嵌图片 */
export async function storeImage(blob, name) {
    const small = await shrink(blob, STORED);
    try {
        const url = await readUrl(small);
        return await ST.uploadImage(url.slice(url.indexOf(',') + 1), small.type === 'image/webp' ? 'webp' : 'png', IMAGE_FOLDER, `${name}_${Date.now()}`);
    } catch (err) {
        console.warn('[Tavern-SRPG] 图片上传失败，改为内嵌', err);
        return readUrl(await shrink(blob, EMBEDDED));
    }
}

/** 让用户选择一张图片；取消时返回 null */
export function pickImage() {
    return new Promise(resolve => {
        const input = h('input', { type: 'file', accept: 'image/*' });
        input.addEventListener('change', () => resolve(input.files?.[0] || null));
        input.addEventListener('cancel', () => resolve(null));
        input.click();
    });
}

/** 存放图片地址的字段：单位、单位的其他立绘、玩家自己的皮肤。返回 [对象, 字段, 单位名] */
const eachImage = profiles => profiles.flatMap(p => (p.units || []).flatMap(u => [u, ...(u.looks || []), ...(p.wardrobe?.[u.id]?.own || [])].map(o => [o, u.name])))
    .flatMap(([o, name]) => ['portrait', 'avatar'].filter(k => o[k]).map(k => [o, k, name]));

/** 分享前：把本机图片换成内嵌图片（直接修改传入的资料卡副本）。返回没能读取的单位名 */
export async function inlineImages(profiles) {
    const failed = new Set();
    for (const [u, k, name] of eachImage(profiles)) {
        if (!isLocalImage(u[k])) continue;
        try {
            const res = await fetch(u[k].replace(/^\/?/, '/'));
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            u[k] = await readUrl(await shrink(await res.blob(), EMBEDDED));
        } catch {
            if (k === 'portrait') u[k] = ''; else delete u[k];
            failed.add(name);
        }
    }
    return [...failed];
}

/** 导入后：把内嵌图片存成本机文件，避免设置文件变大。失败时保留内嵌 */
export async function adoptImages(profiles) {
    let changed = false;
    for (const [u, k] of eachImage(profiles)) {
        if (!u[k].startsWith?.('data:image/')) continue;
        try {
            const path = await storeImage(await (await fetch(u[k])).blob(), k === 'avatar' ? `${u.id}_avatar` : u.id);
            if (!path.startsWith('data:')) { u[k] = path; changed = true; }
        } catch (err) {
            console.warn('[Tavern-SRPG] 导入图片失败', err);
        }
    }
    return changed;
}
