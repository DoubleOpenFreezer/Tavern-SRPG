// 立绘：单位的 portrait 字段 → 图片地址，以及头像裁剪参数（纯逻辑）
//   portrait：''＝自动（别名含 {{user}} / {{char}} 时用对应头像）| 'none' | 'user' | 'char' | 'char:<头像文件名>' | 图片地址
//   face：{ x, y, zoom } 头像取景：横向 / 纵向位置（%）与放大倍数

export const DEFAULT_FACE = { x: 50, y: 12, zoom: 1 };
export const IMAGE_FOLDER = 'Tavern-SRPG';

/** 只接受图片地址；资料卡可能来自别人，不放行其他协议 */
export const isImageUrl = v => typeof v === 'string' && /^(https?:\/\/|data:image\/(png|jpe?g|webp|gif|avif);base64,|\/(?!\/)|user\/)/i.test(v.trim());

const num = (v, d, lo, hi) => Number.isFinite(Number(v)) && v !== '' && v != null ? Math.max(lo, Math.min(hi, Number(v))) : d;

export function faceOf(def) {
    const f = def?.face || {};
    return { x: num(f.x, DEFAULT_FACE.x, 0, 100), y: num(f.y, DEFAULT_FACE.y, 0, 100), zoom: num(f.zoom, DEFAULT_FACE.zoom, 1, 5) };
}

const charUrl = file => file ? `/characters/${encodeURIComponent(file)}` : '';
const userUrl = file => file ? `/User Avatars/${encodeURIComponent(file)}` : '';

/**
 * @param {object} def 资料卡里的单位
 * @param {{user?:string, char?:string}} who 用户头像与当前角色卡的文件名
 * @returns {string} 图片地址；没有立绘时为空
 */
export function portraitUrl(def, who = {}) {
    const v = String(def?.portrait || '').trim();
    if (v === 'none') return '';
    if (v === 'user') return userUrl(who.user);
    if (v === 'char') return charUrl(who.char);
    if (v.startsWith('char:')) return charUrl(v.slice(5));
    if (v) return isImageUrl(v) ? (v.startsWith('user/') ? `/${v}` : v) : '';
    const text = `${def?.name || ''} ${def?.aliases || ''}`;
    if (/\{\{user\}\}/i.test(text)) return userUrl(who.user);
    if (/\{\{char\}\}/i.test(text)) return charUrl(who.char);
    return '';
}

/** 上传到本机 SillyTavern 的图片：换一台电脑就打不开，分享时需要内嵌 */
export const isLocalImage = v => typeof v === 'string' && /^\/?user\/images\//.test(v);

/** 比较资料卡时，本机文件与内嵌的图片视为同一张 */
export const comparablePortrait = v => isLocalImage(v) || String(v || '').startsWith('data:') ? '#image' : v || '';
