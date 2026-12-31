// 立绘与头像：单位字段 → 图片地址，以及取景（纯逻辑）
//   portrait 立绘：''＝自动（别名含 {{user}} / {{char}} 时用对应头像）| 'none' | 'user' | 'char' | 'char:<头像文件名>' | 图片地址
//            | 'sprite:<id>' 自带的低清素材（src/sprites.js）
//   avatar 头像：''（或没有这个字段）＝从立绘截取，其余写法同上
//   face / pose：{ x, y, zoom } 头像 / 立绘的手动取景：横向、纵向位置（%）与放大倍数；没有时按图片内容自动取景

//   artSize 体型：站在战场和对话旁的立绘放大多少（%）；没有＝100

import { spriteId, spriteUrl } from './sprites.js';

export const DEFAULT_FACE = { x: 50, y: 12, zoom: 1 };
export const IMAGE_FOLDER = 'Tavern-SRPG';

/** 只接受图片地址；资料卡可能来自别人，不放行其他协议 */
export const isImageUrl = v => typeof v === 'string' && /^(https?:\/\/|data:image\/(png|jpe?g|webp|gif|avif);base64,|\/(?!\/)|user\/)/i.test(v.trim());

const num = (v, d, lo, hi) => Number.isFinite(Number(v)) && v !== '' && v != null ? Math.max(lo, Math.min(hi, Number(v))) : d;

export const faceOf = def => cleanFrame(def?.face);

/** 修正缺失或越界的取景 */
export function cleanFrame(f) {
    f ||= {};
    return { x: num(f.x, DEFAULT_FACE.x, 0, 100), y: num(f.y, DEFAULT_FACE.y, 0, 100), zoom: num(f.zoom, DEFAULT_FACE.zoom, 1, 5) };
}

/** 体型（%）；100 或没有设置时为 undefined */
export const cleanArtSize = v => { const n = Math.round(num(v, 100, 50, 300)); return n === 100 ? undefined : n; };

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
    if (v.startsWith('sprite:')) return spriteId(v) ? spriteUrl(spriteId(v)) : '';
    if (v) return isImageUrl(v) ? (v.startsWith('user/') ? `/${v}` : v) : '';
    const text = `${def?.name || ''} ${def?.aliases || ''}`;
    if (/\{\{user\}\}/i.test(text)) return userUrl(who.user);
    if (/\{\{char\}\}/i.test(text)) return charUrl(who.char);
    return '';
}

/** 头像地址：没有单独设置时用立绘 */
export function avatarUrl(def, who = {}) {
    const v = String(def?.avatar || '').trim();
    return portraitUrl(v ? { portrait: v } : def, who);
}

/**
 * 某个用途要显示的图片与手动取景（frame 为 null＝自动）。只设了头像的单位，立绘的位置用头像代替。
 * @param {'face'|'portrait'} kind
 * 自带素材（sprite）显示整只，不截取头部；立绘站在底边。
 */
export function pictureOf(def, kind, who = {}) {
    const p = pictureFrom(def, kind, who), size = kind === 'face' ? undefined : cleanArtSize(def?.artSize);
    return size ? { ...p, size } : p;
}

function pictureFrom(def, kind, who) {
    const own = kind === 'face' ? def?.avatar || def?.portrait : def?.portrait || def?.avatar;
    if (spriteId(own)) {
        const manual = kind === 'face' ? def.face : def.portrait ? def.pose : null;
        return { url: spriteUrl(spriteId(own)), frame: manual ? cleanFrame(manual) : { x: 50, y: kind === 'face' ? 50 : 100, zoom: 1 }, sprite: true };
    }
    if (kind === 'face') return { url: avatarUrl(def, who), frame: def?.face ? cleanFrame(def.face) : null };
    const url = portraitUrl(def, who);
    if (url || def?.portrait === 'none') return { url, frame: def?.pose ? cleanFrame(def.pose) : null };
    return { url: avatarUrl(def, who), frame: null };
}

// ---------------------------------------------------------------- 自动取景

/** 背景是否透明 */
function isClear(px, n) {
    let clear = 0;
    for (let i = 0; i < n; i++) if (px[i * 4 + 3] < 60) clear++;
    return clear > n * 0.05;
}

/** 主体蒙版：透明背景看透明度，纯色背景从边缘填充；背景复杂时返回 null */
function subjectMask(px, w, h) {
    const n = w * h, mask = new Uint8Array(n);
    if (isClear(px, n)) {
        let solid = 0;
        for (let i = 0; i < n; i++) if (px[i * 4 + 3] >= 60) { mask[i] = 1; solid++; }
        return solid > n * 0.005 ? mask : null;
    }
    // 纯色背景：上边缘与左右两侧上半部分的颜色基本一致（人物常常顶到下边缘）
    const edge = [];
    for (let x = 0; x < w; x++) edge.push(x);
    for (let y = 1; y < h / 2; y++) edge.push(y * w, y * w + w - 1);
    const mid = c => edge.map(i => px[i * 4 + c]).sort((a, b) => a - b)[edge.length >> 1];
    const bg = [mid(0), mid(1), mid(2)];
    const near = i => Math.abs(px[i * 4] - bg[0]) + Math.abs(px[i * 4 + 1] - bg[1]) + Math.abs(px[i * 4 + 2] - bg[2]) < 60;
    if (edge.filter(near).length < edge.length * 0.85) return null;
    for (let y = 1; y < h; y++) edge.push(y * w, y * w + w - 1);
    const stack = edge.filter(near);
    mask.fill(1);
    while (stack.length) {
        const i = stack.pop();
        if (!mask[i] || !near(i)) continue;
        mask[i] = 0;
        const x = i % w;
        if (x) stack.push(i - 1);
        if (x < w - 1) stack.push(i + 1);
        if (i >= w) stack.push(i - w);
        if (i < n - w) stack.push(i + w);
    }
    const left = mask.reduce((a, v) => a + v, 0);
    return left > n * 0.03 && left < n * 0.97 ? mask : null;
}

/**
 * 分析一张缩小后的图片：主体范围与头部位置（像素）。
 * @param {ArrayLike<number>|null} px RGBA；读不到像素（跨域图片）时为 null，只按长宽比估计
 * @returns {{w:number, h:number, box:{x:number,y:number,w:number,h:number}, head:{x:number,y:number,s:number}}} head 为头部中心与边长
 */
export function analyzeImage(px, w, h) {
    const mask = px && subjectMask(px, w, h);
    // 立绘不裁剪时要露出的范围：主体的全部，包括翅膀、尾巴和武器尖端。cut＝主体以外是透明的
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    if (mask) for (let i = 0; i < w * h; i++) if (mask[i]) { const x = i % w, y = (i - x) / w; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const bounds = mask ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : { x: 0, y: 0, w, h };
    const cut = !!mask && isClear(px, w * h);
    if (!mask) {
        const r = w / h, full = { x: 0, y: 0, w, h };
        if (r >= 0.85) return { w, h, bounds, cut, box: full, head: { x: w / 2, y: h / 2, s: Math.min(w, h) } }; // 方图多半已经是头像
        if (r >= 0.5) return { w, h, bounds, cut, box: full, head: { x: w / 2, y: h * 0.3, s: w * 0.64 } }; // 角色卡常见的半身像
        return { w, h, bounds, cut, box: full, head: { x: w / 2, y: h * 0.17, s: w * 0.5 } };
    }
    // 每行最长的一段：细长的武器、发梢不算
    const rows = [];
    for (let y = 0; y < h; y++) {
        let best = 0, start = 0, run = 0;
        for (let x = 0; x <= w; x++) {
            if (x < w && mask[y * w + x]) run++;
            else { if (run > best) { best = run; start = x - run; } run = 0; }
        }
        rows.push({ n: best, c: start + best / 2, l: start, r: start + best });
    }
    const widths = rows.map(r => r.n).filter(Boolean).sort((a, b) => a - b);
    const solid = Math.max(2, widths[Math.floor(widths.length * 0.75)] * 0.25);
    let top = rows.findIndex(r => r.n >= solid), bottom = h - 1;
    while (bottom > top && rows[bottom].n < solid) bottom--;
    const body = rows.slice(top, bottom + 1), bh = body.length;
    const l = Math.min(...body.map(r => r.l)), r = Math.max(...body.map(x => x.r)), bw = r - l;
    // 脖子：头部之后明显变窄、随后又变宽的一行
    let peak = 0, neck = 0;
    for (let y = 0; y < bh * 0.5; y++) {
        if (body[y].n > peak) peak = body[y].n;
        else if (y > bh * 0.06 && body[y].n < peak * 0.8) {
            let low = y;
            while (low + 1 < bh * 0.55 && body[low + 1].n <= body[low].n) low++;
            if (Math.max(...body.slice(low, low + Math.ceil(bh * 0.15)).map(x => x.n)) > body[low].n * 1.15) neck = low;
            break;
        }
    }
    const tall = bh / Math.max(1, bw);
    let s = neck ? Math.max(neck, peak) : Math.min(bw, bh * (tall > 2.2 ? 0.24 : tall > 1.4 ? 0.4 : 0.62));
    s = Math.max(4, Math.min(s, bw, bh));
    const part = body.slice(0, Math.max(1, Math.round(neck || s))), sum = part.reduce((a, x) => a + x.n, 0);
    return { w, h, bounds, cut, box: { x: l, y: top, w: bw, h: bh }, head: { x: part.reduce((a, x) => a + x.c * x.n, 0) / sum, y: top + (neck ? neck / 2 : s * 0.55), s } };
}

/**
 * 立绘不裁剪时的显示方式：按主体的长宽比决定画框，图片放大到主体正好占满。
 * 有背景的图片做了手动取景时，仍按取景裁剪（返回 framed）。
 * @returns {{ratio:number, cut:boolean, framed?:boolean, img?:{left:number, top:number, width:number, height:number}}} img 为相对画框的百分比
 */
export function standOf(art, { frame = null, sprite = false } = {}) {
    if (!art || sprite || (frame && !art.cut)) return { ratio: SHAPES.tall, cut: sprite || !!art?.cut, framed: true };
    const { x, y, w, h } = art.bounds;
    return { ratio: w / h, cut: art.cut, img: { left: -x / w * 100, top: -y / h * 100, width: art.w / w * 100, height: art.h / h * 100 } };
}

/**
 * 站在面板上沿的立绘有多大。bust：普通身材露出的高度；room：面板上方的空间；wide / full：棋盘的宽高。
 * 瘦高的人物放大到和竖版画框一样宽，下半身藏到面板后面；宽大的（龙、骑兵）整只显示，不裁剪。
 * @returns {{height:number, above:number, width:number}} 总高度、露出的高度、宽度
 */
export function standBox({ ratio, cut, framed }, { bust, room, wide, full }) {
    if (ratio <= SHAPES.tall && !(framed && cut)) { // framed 且 cut＝自带素材，整只显示
        const shown = Math.min(bust, full, wide / SHAPES.tall), height = shown * Math.min(1.8, SHAPES.tall / ratio);
        return { height, above: Math.min(shown, room), width: height * ratio };
    }
    // 带背景的横图整块盖住棋盘，按面积收小一些
    const height = Math.min(bust * (cut ? 1 : Math.sqrt(SHAPES.tall / ratio)), room, wide / ratio);
    return { height, above: height, width: height * ratio };
}

/** 各用途的长宽比：头像、状态卡里的竖版立绘、对峙横幅与特写 */
export const SHAPES = { face: 1, tall: 0.69, wide: 2.2 };

/** 由分析结果得到某个用途的取景；与 setFrame 的显示方式对应 */
export function autoFrame(art, shape = 'face') {
    const { w, h, box, head } = art, a = SHAPES[shape];
    const cover = Math.min(w, h * a); // 不放大时能看到的宽度
    // 头像只要头部；立绘尽量放下整个人的宽度；横幅放下头和肩
    const want = shape === 'face' ? head.s * 1.25 : shape === 'tall' ? Math.max(box.w * 1.04, head.s * 1.6) : Math.max(box.w, head.s * 1.3 * a);
    const rw = Math.max(cover / 5, Math.min(cover, want)), rh = rw / a;
    const left = (shape === 'tall' && rw >= box.w ? box.x + box.w / 2 : head.x) - rw / 2;
    const upper = shape === 'tall' ? (rh >= box.h ? box.y + box.h / 2 - rh / 2 : head.y - head.s / 2 - rh * 0.05) : Math.min(head.y - rh / 2, rh >= head.s ? head.y - head.s * 0.55 - rh * 0.02 : Infinity);
    const at = (offset, slack) => slack > 0.01 ? Math.round(Math.max(0, Math.min(1, offset / slack)) * 1000) / 10 : 50;
    return { x: at(left, w - rw), y: at(upper, h - rh), zoom: Math.round(cover / rw * 100) / 100 };
}

/** 上传到本机 SillyTavern 的图片：换一台电脑就打不开，分享时需要内嵌 */
export const isLocalImage = v => typeof v === 'string' && /^\/?user\/images\//.test(v);

/** 比较资料卡时，本机文件与内嵌的图片视为同一张 */
export const comparablePortrait = v => isLocalImage(v) || String(v || '').startsWith('data:') ? '#image' : v || '';
