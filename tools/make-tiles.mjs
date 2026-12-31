// 生成像素地块：node tools/make-tiles.mjs
// 全部是正俯视：光从左上来，树只见树冠，墙只见墙顶。
// 每个地块输出一张横排的 PNG（4 或 16 格，每格 16×16）到 assets/tiles/；各格的用途见 src/tiles.js 的 mode。
// 想换成自己画的图，直接替换同名 PNG 即可（保持格数，任意整数倍分辨率）。
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { TILES, BLEND_GROUNDS } from '../src/tiles.js';

const N = 16;

// ---------------------------------------------------------------- PNG

const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = buf => { let c = ~0; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };
function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
}
function png(w, h, at) {
    const raw = Buffer.alloc(h * (w * 4 + 1)); // 空像素为透明
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const c = at(x, y);
        if (c) raw.writeUInt32BE(parseInt(`${c.slice(1)}ff`.slice(0, 8), 16), y * (w * 4 + 1) + 1 + x * 4);
    }
    const head = Buffer.alloc(13);
    head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---------------------------------------------------------------- 画笔

function rngFor(seed) {
    let a = [...seed].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
    return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const SHAPES = {
    dot: [[0, 0]], dash: [[0, 0], [1, 0]], long: [[0, 0], [1, 0], [2, 0]], pebble: [[0, 0], [1, 0], [0, 1], [1, 1]],
    tuft: [[0, 0], [1, 1], [2, 0]], blob: [[1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [3, 1], [1, 2], [2, 2]],
    wave: [[0, 1], [1, 0], [2, 0], [3, 1]], ripple: [[0, 0], [1, 1], [2, 1], [3, 0]],
};

class Tile {
    constructor(seed, frame) { this.rnd = rngFor(`${seed}:${frame}`); this.frame = frame; this.px = new Array(N * N).fill('#000000'); }
    get alt() { return this.frame % 2 === 1; } // 桥、门：奇数格是另一个方向
    /** 按相邻格拼接的地块：这一侧（n/e/s/w）是否露出边缘 */
    open(side) { return !!(this.frame >> 'nesw'.indexOf(side) & 1); }
    int(a, b) { return a + Math.floor(this.rnd() * (b - a + 1)); }
    set(x, y, c) { x = Math.round(x); y = Math.round(y); if (c && x >= 0 && y >= 0 && x < N && y < N) this.px[y * N + x] = c; return this; }
    get(x, y) { return this.px[y * N + x]; }
    rect(x, y, w, h, c) { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.set(i, j, c); return this; }
    /** 清空成透明（家具、门：底下的地板由界面垫上） */
    clear() { this.px.fill(null); return this; }
    fill(c) { return this.rect(0, 0, N, N, c); }
    stamp(shape, x, y, c) { for (const [i, j] of SHAPES[shape]) this.set(x + i, y + j, c); return this; }
    /** 不重叠地撒一些小图案（不越过边缘，相邻地块不会出现断开的图案） */
    scatter(shape, count, c, c2 = null) {
        this.used ||= [];
        const w = Math.max(...SHAPES[shape].map(p => p[0])), h = Math.max(...SHAPES[shape].map(p => p[1]));
        for (let i = 0, tries = 0; i < count && tries < 60; tries++) {
            const x = this.int(0, N - 1 - w), y = this.int(0, N - 1 - h - (c2 ? 1 : 0));
            if (this.used.some(u => Math.abs(u[0] - x) < 4 && Math.abs(u[1] - y) < 3)) continue;
            this.used.push([x, y]); i++;
            if (c2) this.stamp(shape, x, y + 1, c2);
            this.stamp(shape, x, y, c);
        }
        return this;
    }
    /** 字符画：每个字符对应 pal 中的颜色，空格与 . 为透明 */
    sprite(rows, pal, ox = 0, oy = 0) { rows.forEach((r, y) => [...r].forEach((ch, x) => this.set(ox + x, oy + y, pal[ch]))); return this; }
    /** 有明暗的圆团（树冠、岩石）；ramp：描边、暗、中、亮、高光 */
    ball(cx, cy, rx, ry, [line, dark, mid, light, hi]) {
        for (let y = Math.floor(cy - ry); y <= cy + ry; y++) for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
            const dx = (x - cx) / rx, dy = (y - cy) / ry, d = dx * dx + dy * dy;
            if (d > 1) continue;
            const lit = -dx * 0.6 - dy * 0.8 + ((x + y) % 2 ? 0.08 : -0.08);
            this.set(x, y, d > 0.74 && lit < 0.55 ? line : lit > 0.62 ? hi : lit > 0.22 ? light : lit > -0.3 ? mid : dark);
        }
        return this;
    }
    shadow(cx, cy, rx, ry, c) {
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) this.set(x, y, c);
        return this;
    }
    /** 从正上方看的山：按高度算坡面朝向，朝左上的坡亮、朝右下的坡暗；top(d,x,y) 可以改画山顶 */
    hill(cx, cy, r, ramp, { ridges = 5, phase = 0, top } = {}) {
        const dist = (x, y) => { const a = Math.atan2(y - cy, x - cx); return Math.hypot(x - cx, y - cy) / (r * (1 + 0.13 * Math.sin(a * ridges + phase))); };
        const high = (x, y) => { const a = Math.atan2(y - cy, x - cx), d = dist(x, y); return -d * (1 + 0.32 * Math.cos(a * ridges + phase + d * 1.5)); };
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
            const d = dist(x, y);
            if (d > 1) continue;
            const lit = (high(x + 0.5, y) - high(x - 0.5, y) + high(x, y + 0.5) - high(x, y - 0.5)) * r * 0.5;
            const tone = d > 0.9 && lit < 0 ? 0 : lit < -0.45 ? 1 : lit < 0.05 ? 2 : lit < 0.55 ? 3 : 4;
            this.set(x, y, top?.(d, x, y, lit) || ramp[tone]);
        }
        return this;
    }
    /** 从中心向外的放射线（树枝、椰叶、针叶） */
    rays(cx, cy, count, len, color, phase = 0) {
        for (let i = 0; i < count; i++) {
            const a = phase + (i / count) * Math.PI * 2;
            for (let d = 0; d <= len; d += 0.5) this.set(cx + Math.cos(a) * d, cy + Math.sin(a) * d, typeof color === 'function' ? color(d / len, i) : color);
        }
        return this;
    }
    /** 沿露出的边画 depth 圈；tone(i, side) 返回第 i 圈的颜色 */
    rim(depth, tone) {
        for (let i = depth - 1; i >= 0; i--) for (const side of 'eswn') {
            if (!this.open(side)) continue;
            const a = side === 'n' || side === 's' ? (this.open('w') ? i : 0) : (this.open('n') ? i : 0), b = N - (side === 'n' || side === 's' ? (this.open('e') ? i : 0) : (this.open('s') ? i : 0));
            for (let k = a; k < b; k++) {
                const c = tone(i, side, k);
                if (side === 'n') this.set(k, i, c); else if (side === 's') this.set(k, N - 1 - i, c); else if (side === 'w') this.set(i, k, c); else this.set(N - 1 - i, k, c);
            }
        }
        return this;
    }
    crack(x, y, steps, c, glow = null) {
        for (let i = 0; i < steps; i++) {
            if (glow) this.set(x, y + 1, glow);
            this.set(x, y, c);
            if (this.rnd() < 0.7) x += 1; if (this.rnd() < 0.55) y += this.rnd() < 0.75 ? 1 : -1;
        }
        return this;
    }
    /** 顺时针转 n 个 90° */
    turn(n) { for (; n > 0; n--) { const old = [...this.px]; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) this.px[y * N + x] = old[(N - 1 - x) * N + y]; } return this; }
    transpose() { const old = [...this.px]; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) this.px[y * N + x] = old[x * N + y]; return this; }
}

// ---------------------------------------------------------------- 共用的地面与物件

const GREEN = ['#1d4a2a', '#2c6b35', '#3c8841', '#58a84c', '#86c95c'];
const OLIVE = ['#26331f', '#3a4a29', '#4d5f33', '#647840', '#7f9350'];
const ROCK = ['#4a4038', '#6b5d51', '#8a7a69', '#a89983', '#c7baa2'];
const GREY = ['#3a3f48', '#565d68', '#767e89', '#979fa8', '#bcc3c9'];
const BASALT = ['#2a1718', '#452628', '#633639', '#854a48', '#ab6558'];

const ground = {
    grass: t => t.fill('#79b64a').scatter('tuft', 3, '#5f9c3d').scatter('dash', 3, '#92c95d').scatter('dot', 3, '#6aa742'),
    sand: t => t.fill('#efdca0').scatter('dash', 4, '#dfc586').scatter('dot', 5, '#fbeec0').scatter('dot', 3, '#cdb074'),
    dune: t => { t.fill('#e3bd6d'); for (const y0 of [3, 8, 13]) for (let x = 0; x < N; x++) { const y = y0 + Math.round(Math.sin((x / N) * Math.PI * 2 + y0 + t.frame * 0) * 1.3); t.set(x, y, '#cba052').set(x, y - 1, '#f2d48c'); } return t.scatter('dot', 3, '#d6ad5c'); },
    snow: t => t.fill('#edf3f9').scatter('long', 2, '#d3e0ec').scatter('dash', 3, '#dde8f2').scatter('dot', 4, '#ffffff').scatter('dot', 2, '#c3d3e2'),
    ash: t => t.fill('#7d4841').scatter('blob', 2, '#6d3c37').scatter('dash', 3, '#955a4e').scatter('pebble', 1, '#a56a59', '#57302e').scatter('dot', 4, '#5e3431'),
    mud: t => t.fill('#6c6340').scatter('blob', 2, '#5b5335').scatter('dash', 3, '#80764d').scatter('dot', 4, '#4d472d').scatter('tuft', 1, '#7c8a45'),
    sea: t => t.fill('#2b6cb8').scatter('wave', 2, '#4b8fd6').scatter('ripple', 2, '#1f579b').scatter('dash', 1, '#8fc3ee'),
    river: t => t.fill('#3f8fdb').scatter('wave', 2, '#6fb4ee').scatter('ripple', 2, '#2f78c0').scatter('long', 1, '#b9e0fa'),
    shallow: t => t.fill('#66c5cf').scatter('wave', 3, '#94e0df').scatter('ripple', 2, '#4fadbf').scatter('dash', 1, '#d4f6ee'),
    bog: t => t.fill('#46572f').scatter('blob', 2, '#394827').scatter('ripple', 2, '#5e7139').scatter('dash', 2, '#7d9047'),
    cobble: t => {
        t.fill('#6f6a68');
        [[0, 0, 5], [6, 0, 4], [11, 0, 5], [0, 4, 3], [4, 4, 6], [11, 4, 5], [0, 8, 6], [7, 8, 4], [12, 8, 4], [0, 12, 4], [5, 12, 5], [11, 12, 5]].forEach(([x, y, w]) => {
            const c = ['#a39c94', '#968f88', '#b0a99f'][t.int(0, 2)];
            t.rect(x, y, w - 1 || 1, 3, c); t.rect(x, y, w - 1, 1, '#c3bcb0');
        });
        return t;
    },
    dungeon: t => {
        t.fill('#2f323c');
        for (const [x, y, w, h] of t.frame % 2 ? [[0, 0, 9, 7], [10, 0, 6, 7], [0, 8, 6, 8], [7, 8, 9, 8]] : [[0, 0, 7, 7], [8, 0, 8, 7], [0, 8, 10, 8], [11, 8, 5, 8]]) {
            t.rect(x, y, w - 1, h - 1, ['#525766', '#4a4f5d', '#595f6e'][t.int(0, 2)]); t.rect(x, y, w - 1, 1, '#6b7182');
        }
        return t.scatter('dot', 4, '#3d414d');
    },
    planks: (t, [a, b, light, line, nail, grain] = ['#b07a45', '#a8713e', '#c48f57', '#7c4f2b', '#8f5d33', '#9a6637']) => {
        for (let r = 0; r < 4; r++) {
            t.rect(0, r * 4, N, 4, r % 2 ? a : b); t.rect(0, r * 4, N, 1, light); t.rect(0, r * 4 + 3, N, 1, line);
            const j = [4, 12, 7, 14][(r + t.frame) % 4]; t.rect(j, r * 4, 1, 3, line); t.set(j + 1, r * 4 + 1, nail);
            t.rect(t.int(0, 11), r * 4 + 2, 3, 1, grain);
        }
        return t;
    },
    tiles: t => {
        for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
            const a = (i + j) % 2, x = i * 8, y = j * 8;
            t.rect(x, y, 8, 8, a ? '#c9c1b2' : '#e2dccf'); t.rect(x, y, 8, 1, a ? '#d9d2c4' : '#f3efe5'); t.rect(x, y, 1, 8, a ? '#d9d2c4' : '#f3efe5');
            t.rect(x, y + 7, 8, 1, '#a59c8c'); t.rect(x + 7, y, 1, 8, '#a59c8c');
        }
        return t.scatter('dash', t.frame, '#b9b0a0');
    },
};

/** 树冠：外圈叶团 + 中间受光的叶团 */
function tree(t, cx, cy, r, ramp = GREEN, shade = '#4f8a36') {
    t.shadow(cx + 1.2, cy + 1.4, r + 0.3, r + 0.3, shade);
    const lobes = 7, turn = t.rnd() * 6;
    for (let i = 0; i < lobes; i++) { const a = turn + (i / lobes) * Math.PI * 2; t.ball(cx + Math.cos(a) * r * 0.58, cy + Math.sin(a) * r * 0.58, r * 0.46, r * 0.46, [ramp[0], ramp[1], ramp[1], ramp[2], ramp[2]]); }
    t.ball(cx - 0.4, cy - 0.4, r * 0.66, r * 0.66, [ramp[1], ramp[1], ramp[2], ramp[3], ramp[4]]);
    for (let i = 0; i < r; i++) t.set(cx + t.int(-2, 1), cy + t.int(-2, 1), i % 2 ? ramp[4] : ramp[2]);
    return t;
}
/** 针叶树：层层放射的枝叶，中心是树尖（积雪） */
function pine(t, cx, cy, r, ramp, tip) {
    t.shadow(cx + 1.2, cy + 1.4, r, r, '#bccddd');
    t.shadow(cx, cy, r * 0.8, r * 0.8, ramp[0]).rays(cx, cy, 8, r, ramp[1], 0.2).shadow(cx, cy, r * 0.62, r * 0.62, ramp[1]);
    t.rays(cx, cy, 8, r * 0.72, (d, i) => i > 3 && i < 7 ? ramp[3] : ramp[2], 0.6);
    t.rays(cx, cy, 5, r * 0.5, d => d > 0.6 ? null : tip, 0.4);
    return t.set(cx - 2, cy - 2, tip).set(cx + 2, cy - 3, tip).set(cx - 3, cy + 1, tip).set(cx + 1, cy + 3, tip);
}
/** 墙顶：砌块纹理铺满整格，露出的边有描边，左上亮、右下暗 */
function wallTop(t, { base, light, joint, line, dark, bricks = true }) {
    t.fill(base);
    if (bricks) for (let r = 0; r < 4; r++) { t.rect(0, r * 4 + 3, N, 1, joint); for (const x of r % 2 ? [3, 11] : [7, 15]) t.rect(x, r * 4, 1, 3, joint); for (const x of r % 2 ? [4, 12] : [0, 8]) t.set(x, r * 4, light).set(x + 1, r * 4, light); }
    else t.scatter('dash', 3, light).scatter('dash', 2, joint);
    return t.rim(3, (i, side) => i === 0 ? line : side === 'n' || side === 'w' ? (i === 1 ? light : base) : i === 1 ? dark : joint);
}
/** 向下看的深坑：tones 由外到内；左上的壁背光，右下的壁受光 */
function hole(t, floor, speck, tones, lit) {
    t.fill(floor).scatter('dash', 2, speck).scatter('dot', 3, speck);
    return t.rim(tones.length, (i, side, k) => { const j = Math.min(tones.length - 1, i + (i && t.rnd() < 0.3 ? 1 : 0)); return j === 0 ? tones[0] : side === 's' || side === 'e' ? lit[j] : tones[j]; });
}

/** 露出的边不走直线：每侧 16 个凹凸量，首尾相同，与邻格接得上 */
const WOBBLE = { n: [1, 1, 2, 2, 1, 0, 0, 1, 1, 2, 1, 1, 0, 0, 1, 1], e: [1, 2, 2, 1, 1, 1, 2, 3, 2, 1, 1, 2, 2, 1, 1, 1], s: [2, 2, 1, 1, 2, 3, 3, 2, 2, 1, 1, 2, 2, 3, 2, 2], w: [1, 0, 0, 1, 1, 2, 1, 1, 0, 0, 1, 2, 2, 1, 1, 1] };
/**
 * 天然的大块地形（崖、坡、湖）：中间画 top，露出的边缘不规则并磨圆拐角，外面是原来的地面。
 * sides：左上（受光）与右下（背光）从外到内的颜色；streak：岩面的竖纹；shade：投在地上的影子
 */
function mass(t, floor, top, { lit, dark, streak = [], shade }) {
    floor(t); const under = [...t.px]; t.used = [];
    top(t); const R = 5, wet = [...t.px];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const dist = { n: y - WOBBLE.n[x], e: N - 1 - x - WOBBLE.e[y], s: N - 1 - y - WOBBLE.s[x], w: x - WOBBLE.w[y] };
        const open = 'nesw'.split('').filter(k => t.open(k)).sort((a, b) => dist[a] - dist[b]);
        if (!open.length) continue;
        let d = dist[open[0]];
        const a = open.find(k => k === 'n' || k === 's'), b = open.find(k => k === 'e' || k === 'w');
        if (a && b && dist[a] < R && dist[b] < R) d = R - Math.hypot(R - dist[a], R - dist[b]);
        d = Math.floor(d);
        const back = open[0] === 's' || open[0] === 'e', tones = back ? dark : lit, k = open[0] === 'n' || open[0] === 's' ? x : y;
        const c = d < 0 ? (back && d >= -2 && shade) || under[y * N + x] : d >= tones.length ? wet[y * N + x] : d && streak.includes((k * 7 + 3) % 16) ? tones[d - 1] : tones[d];
        t.set(x, y, c);
    }
    return t;
}
const SHADE = '#0000004d'; // 家具投在地板上的影子
const WOOD = { line: '#4a2d18', base: '#a8713e', light: '#dcae74', dark: '#7c4f2b' };
/** 俯视的方形物件：描边，左上亮、右下暗 */
function box(t, x, y, w, h, { line, base, light, dark }) {
    if (!t.boxed) { t.clear(); t.boxed = true; }
    return t.rect(x + 1, y + 1, w, h, SHADE).rect(x, y, w, h, line).rect(x + 1, y + 1, w - 2, h - 2, base)
        .rect(x + 1, y + h - 2, w - 2, 1, dark).rect(x + w - 2, y + 1, 1, h - 2, dark).rect(x + 1, y + 1, w - 2, 1, light).rect(x + 1, y + 1, 1, h - 2, light);
}
/** 沿一个方向延长的家具：上下相连时把横放的样子转过来 */
function lying(t, draw) {
    t.clear();
    const down = (!t.open('n') || !t.open('s')) && t.open('e') && t.open('w');
    draw(t, down ? { w: t.open('n'), e: t.open('s') } : { w: t.open('w'), e: t.open('e') });
    return down ? t.transpose() : t;
}
/** 崖顶：成块的岩面，块与块之间是裂缝；左上边亮 */
function crag(t, [line, dark, mid, light, hi]) {
    const seeds = [[2, 3], [9, 1], [14, 6], [6, 8], [1, 12], [11, 12]];
    const own = (x, y) => { let best = 99, id = 0; seeds.forEach(([sx, sy], i) => { const dx = Math.abs(((x - sx + 24) % 16) - 8), dy = Math.abs(((y - sy + 24) % 16) - 8), d = dx + dy * 1.25 + ((x * 5 + y * 3) % 4) * 0.12; if (d < best) { best = d; id = i; } }); return id; };
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const i = own(x, y), edge = own(x + 1, y) !== i || own(x, y + 1) !== i, up = own(x - 1, y) !== i || own(x, y - 1) !== i;
        t.set(x, y, edge ? dark : up ? hi : i % 3 === 1 ? light : mid);
    }
    return t.scatter('dot', 3, dark).scatter('dash', 2, light).scatter('dot', 1, line);
}
/** 走不进去的密林：树冠挤满整格，边缘参差 */
const grove = (floor, ramp, gap, shade, root) => t => mass(t, floor, u => {
    u.fill(gap);
    for (const [x, y, r] of [[11.6, 3.8, 3.8], [3.8, 5.4, 3.9], [11.4, 11.6, 4], [4.4, 12.6, 3], [8, 8, 2.6]]) { if (root) u.rays(x, y, 7, r + 2, root, x); tree(u, x, y, r, ramp, gap); }
}, { lit: [ramp[0], ramp[2], ramp[3]], dark: [ramp[0], ramp[0], ramp[1]], streak: [2, 3, 7, 12], shade });
const cliff = (floor, ramp, shade) => t => mass(t, floor, u => crag(u, ramp), { lit: [ramp[0], ramp[3], ramp[2], ramp[4]], dark: [ramp[0], ramp[1], ramp[1], ramp[2], ramp[4]], streak: [1, 5, 6, 11, 14], shade });

// ---------------------------------------------------------------- 各地块

const DRAW = {
    // 草原
    grass: ground.grass,
    flowers: t => {
        ground.grass(t);
        [['#ffffff', 3, 3], ['#f5a3c0', 10, 5], ['#fff2a6', 5, 11], ['#f5a3c0', 12, 12]].forEach(([c, x, y], i) => {
            x += t.int(-1, 1); y += t.int(-1, 1); if (i === t.frame) return;
            t.set(x - 1, y, c).set(x + 1, y, c).set(x, y - 1, c).set(x, y + 1, c).set(x, y, '#e8a32c').set(x + 1, y + 1, '#5f9c3d');
        });
        return t;
    },
    tallgrass: t => {
        t.fill('#4f8f38');
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
            const x = i * 4 + (j % 2 ? 0 : 2) + t.int(-1, 0), y = j * 4 + 1 + t.int(0, 1);
            t.set(x + 1, y + 1, '#356f2b').set(x, y + 1, '#356f2b').set(x - 1, y, '#6fb044').set(x + 1, y, '#6fb044').set(x, y - 1, '#8cc957').set(x, y, '#a9da6e');
        }
        return t;
    },
    dirt: t => t.fill('#bf935c').scatter('blob', 1, '#b08450').scatter('dash', 3, '#d3aa73').scatter('pebble', 1, '#d9bd92', '#8f6a3f').scatter('dot', 4, '#9d7444'),
    forest: t => {
        ground.grass(t);
        const f = t.frame;
        if (f === 0) { tree(t, 11.5, 11.5, 3.6); return tree(t, 5.5, 5.5, 5); }
        if (f === 1) return tree(t, 7.2, 7.2, 6.6);
        if (f === 2) { tree(t, 11, 4, 3.6); return tree(t, 6, 9, 5.2); }
        tree(t, 4, 4, 3.7); tree(t, 11.5, 5.5, 3.6); return tree(t, 6.5, 11, 3.8);
    },
    mountain: t => ground.grass(t).shadow(8.6, 8.8, 7.2, 7, '#4f8a36').hill(7.4, 7.4, 7, ROCK, { ridges: 5, phase: t.frame * 1.7, top: (d, x, y, lit) => d < 0.24 ? (lit > -0.2 ? '#ffffff' : '#d5dde4') : null }),
    river: ground.river,
    bridge: t => {
        ground.river(t).rect(0, 1, N, 14, '#25629f').rect(0, 2, N, 12, '#a8713e');
        for (let x = 0; x < N; x += 4) { t.rect(x, 2, 1, 12, '#6e4526').rect(x + 1, 2, 1, 12, '#c48f57'); t.set(x + 2, 5, '#6e4526').set(x + 2, 10, '#6e4526'); }
        for (const y of [2, 12]) t.rect(0, y, N, 1, '#d9aa6e').rect(0, y + 1, N, 1, '#7c4f2b');
        return t.alt ? t.transpose() : t;
    },
    canyon: t => hole(t, '#2a1c1a', '#36251f', ['#b08a5c', '#694a34', '#523829', '#3d2a22'], ['#b08a5c', '#94704a', '#75543a', '#4e362a']),
    cliff: cliff(ground.grass, ROCK, '#4f8a36'),
    slope: t => mass(t, ground.grass, u => {
        u.fill('#86794a');
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const k = (y + [0, 0, 1, 1, 2, 2, 1, 1, 0, 0, 1, 2, 2, 1, 1, 0][x]) % 4; if (k === 0) u.set(x, y, '#a5975f'); if (k === 3) u.set(x, y, (x * 5 + y) % 7 < 5 ? '#625a38' : '#86794a'); }
        return u.scatter('tuft', 2, '#5f9c3d').scatter('pebble', 2, '#c7baa2', '#4a4038').scatter('dot', 3, '#4f8a36');
    }, { lit: ['#4f7a33', '#92a955', '#a5975f'], dark: ['#38502a', '#4d4a2e', '#625a38'], shade: '#5f9c3d' }),
    boulder: t => {
        ground.grass(t);
        const rock = (x, y, r, q = r) => t.shadow(x + 1.3, y + 1.5, r, q, '#4f8a36').ball(x, y, r, q, ROCK);
        if (t.frame % 2) { rock(12, 12, 2.7); rock(6.6, 6.8, 6.2, 5.8); } else { rock(12.6, 3.4, 2.2); rock(7, 8.2, 6.6, 6); }
        const y = t.frame % 2 ? 5 : 7; t.crack(4, y, 7, ROCK[1]).set(5, y - 2, ROCK[4]).set(6, y - 2, ROCK[4]);
        return t.frame > 1 ? t.stamp('dash', 8, y + 3, '#5f9c3d').set(9, y + 2, '#86c95c') : t;
    },
    thicket: grove(ground.grass, ['#12301c', '#1d4a2a', '#286236', '#377d3c', '#55984a'], '#12301c', '#4f8a36'),
    lake: t => mass(t, ground.grass, u => u.fill('#3a86cf').scatter('long', 2, '#5b9fdd').scatter('dash', 3, '#3279c0').scatter('dash', 1, '#a9d3f3'), { lit: ['#8a7444', '#2a6099', '#3279c0'], dark: ['#c9b27a', '#7dbbe8', '#4b93d8'] }),
    // 室内
    wood_floor: t => ground.planks(t),
    dark_wood_floor: t => ground.planks(t, ['#5f3d2c', '#573627', '#74503a', '#3b2319', '#49291c', '#4e3022']),
    parquet: t => {
        for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) for (let k = 0; k < 8; k++) for (let l = 0; l < 8; l++) {
            const across = (i + j) % 2, slat = Math.floor(l / 4), c = l % 4 === 3 ? '#8f5d33' : l % 4 === 0 ? '#d9aa6e' : (slat + i + t.frame) % 2 ? '#c48f57' : '#b98550';
            t.set(i * 8 + (across ? l : k), j * 8 + (across ? k : l), k === 7 ? '#8f5d33' : c);
        }
        return t.scatter('dot', 3, '#a87443');
    },
    tatami: t => {
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) t.set(x, y, y % 2 ? '#b3b16a' : x % 4 === (y % 4 ? 3 : 1) ? '#aeab64' : '#c6c582');
        for (const y of [0, 8]) t.rect(0, y, N, 1, '#4a6238').rect(0, y + 7, N, 1, '#3c5030');
        return t.rect(0, 0, 1, 8, '#8c8b50').rect(8, 8, 1, 8, '#8c8b50').scatter('dash', t.frame, '#d3d294');
    },
    marble_floor: t => {
        t.fill('#e4e4e8').scatter('long', 2, '#eeeef2').scatter('dash', 2, '#d9dae0');
        t.crack(0, t.int(3, 11), 12, '#c3c6d0'); t.crack(t.int(4, 10), t.int(2, 8), 6, '#d0d2da');
        return t.rect(0, 0, N, 1, '#f7f7fa').rect(0, 0, 1, N, '#f7f7fa').rect(0, N - 1, N, 1, '#bfc2cc').rect(N - 1, 0, 1, N, '#bfc2cc');
    },
    tile_floor: ground.tiles,
    carpet: t => {
        t.fill('#a2303f');
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const d = Math.abs(x % 8 - 3.5) + Math.abs(y % 8 - 3.5); if (d === 4) t.set(x, y, '#84232f'); if (d === 1) t.set(x, y, '#e0b25a'); if (d === 2) t.set(x, y, '#b94553'); }
        return t.rim(3, i => ['#6d1a26', '#e0b25a', '#84232f'][i]);
    },
    indoor_wall: t => wallTop(t, { base: '#8a7462', light: '#a68e78', joint: '#7c6756', line: '#382823', dark: '#5f4c40', bricks: false }),
    door: t => {
        t.clear().rect(0, 4, N, 8, '#8f6035').rect(0, 4, N, 1, '#6b4526').rect(0, 11, N, 1, '#6b4526');
        t.rect(0, 5, 2, 6, '#382823').rect(14, 5, 2, 6, '#382823').rect(2, 6, 12, 4, '#4a2d18').rect(2, 6, 12, 3, '#c98d50').rect(2, 6, 12, 1, '#e6b27a').rect(7, 6, 1, 4, '#4a2d18').rect(5, 7, 1, 1, '#f0cf6a').rect(9, 7, 1, 1, '#f0cf6a');
        return t.alt ? t : t.transpose();
    },
    table: t => {
        t.clear();
        const a = t.open('w') ? 2 : 0, b = N - (t.open('e') ? 2 : 0), c = t.open('n') ? 2 : 0, d = N - (t.open('s') ? 2 : 0);
        if (t.open('s')) t.rect(a + 1, d, b - a, 1, '#6f4524'); if (t.open('e')) t.rect(b, c + 1, 1, d - c, '#6f4524');
        t.rect(a, c, b - a, d - c, '#d19a5d');
        for (let y = 5; y < N; y += 5) t.rect(a, y, b - a, 1, '#bb8449');
        if (t.open('n')) t.rect(a, c, b - a, 1, '#efc38a'); if (t.open('w')) t.rect(a, c, 1, d - c, '#efc38a');
        if (t.open('s')) t.rect(a, d - 1, b - a, 1, '#8a5a32'); if (t.open('e')) t.rect(b - 1, c, 1, d - c, '#8a5a32');
        if (t.frame % 3 === 0) t.shadow(7, 8, 2.6, 2.6, '#aeb7bf').shadow(7, 8, 2, 2, '#ffffff').set(7, 8, '#dfe5ea').set(8, 8, '#dfe5ea').set(11, 5, '#6fb7b0').set(11, 4, '#a5ded8');
        return t;
    },
    bookshelf: t => {
        t.clear().rect(0, 2, N, 13, '#3b2414').rect(0, 2, N, 12, '#8a5a32').rect(0, 2, N, 1, '#b98550').rect(0, 13, N, 1, '#5a371d');
        const c = ['#b8434a', '#3f74b0', '#4f9a57', '#d9a441', '#7d58a6', '#d8cbb0'];
        for (const y of [4, 9]) { t.rect(1, y, 14, 4, '#2f1c10'); for (let x = 1; x < 15;) { const w = t.int(1, 2), k = c[t.int(0, 5)]; if (t.rnd() < 0.88) { t.rect(x, y + t.int(0, 1), Math.min(w, 15 - x), 3, k); if (w > 1 && x < 14) t.set(x, y + 1, '#f1e7cf'); } x += w; } }
        return t;
    },
    window: t => {
        t.clear().rect(0, 4, N, 8, '#8a7462').rect(0, 4, N, 1, '#382823').rect(0, 11, N, 1, '#382823').rect(0, 5, N, 1, '#a68e78');
        t.rect(2, 6, 12, 4, '#382823').rect(3, 6, 10, 3, '#7fb4d6').rect(3, 6, 10, 1, '#c9e6f5').rect(7, 6, 2, 4, '#5f4c40').stamp('dash', 4, 7, '#e8f6fd').stamp('dash', 10, 8, '#e8f6fd');
        return t.alt ? t : t.transpose();
    },
    pillar: t => {
        const c = (r, k, d = 0) => t.shadow(7.5 + d, 7.5 + d, r, r, k);
        t.clear(); c(6.6, SHADE, 1.4); c(6.8, '#5a564f'); c(6, '#9d988e'); c(5, '#7b766d'); c(4.4, '#d6d1c6', -0.2); c(3.4, '#b9b4aa', 0.3);
        return t.frame > 1 ? t.crack(5, 8, 4, '#8a857b') : t;
    },
    stairs: t => {
        t.clear().rect(0, 1, N, 14, '#4a2d18');
        for (let i = 0; i < 4; i++) t.rect(i * 4, 2, 4, 12, ['#7c4f2b', '#94643a', '#ad7a4a', '#c8955f'][i]).rect(i * 4, 2, 1, 12, ['#94643a', '#ad7a4a', '#c8955f', '#e6b984'][i]).rect(i * 4 + 3, 2, 1, 12, '#5a371d');
        for (const y of [1, 13]) t.rect(0, y, N, 2, '#5a371d').rect(0, y, N, 1, '#b98550');
        return t.alt ? t.transpose() : t;
    },
    chair: t => {
        box(t, 4, 5, 8, 8, WOOD).rect(5, 6, 6, 5, '#b98550').rect(5, 6, 6, 1, '#d9aa6e');
        t.rect(3, 2, 10, 3, '#4a2d18').rect(4, 2, 8, 2, '#a8713e').rect(4, 2, 8, 1, '#dcae74');
        return t.turn((t.frame + 2) % 4);
    },
    sofa: t => lying(t, (t, open) => {
        const a = open.w ? 1 : 0, b = N - (open.e ? 2 : 0);
        t.rect(a + 1, 3, b - a, 12, SHADE).rect(a, 1, b - a, 13, '#263b50').rect(a + (open.w ? 1 : 0), 2, b - a - (open.w ? 1 : 0) - (open.e ? 1 : 0), 11, '#5d82a6');
        t.rect(a, 2, b - a, 3, '#466687').rect(a, 2, b - a, 1, '#86a9c9').rect(a, 5, b - a, 1, '#263b50').rect(a, 6, b - a, 1, '#7a9dbe').rect(a, 12, b - a, 1, '#466687');
        if (open.w) t.rect(a, 1, 1, 13, '#263b50').rect(a + 1, 2, 2, 11, '#6f93b5').rect(a + 1, 2, 1, 11, '#9bbad4').rect(a + 3, 5, 1, 8, '#35506c');
        if (open.e) t.rect(b - 1, 1, 1, 13, '#263b50').rect(b - 3, 2, 2, 11, '#4f7293').rect(b - 4, 5, 1, 8, '#35506c');
        if (!open.e || !open.w) t.rect(open.e ? 0 : N - 1, 6, 1, 7, '#35506c');
        return open.w ? t.rect(a + 5, 6, 4, 4, '#a2303f').rect(a + 5, 6, 4, 1, '#d8636f') : t;
    }),
    bed: t => {
        t.clear();
        const flat = (!t.open('e') || !t.open('w')) && t.open('n') && t.open('s'), open = k => t.open(flat ? { n: 'w', s: 'e', w: 'n', e: 's' }[k] : k); // 左右相连的两格是一张横放的床
        const a = open('w') ? 1 : 0, b = N - (open('e') ? 2 : 0), c = open('n') ? 1 : 0, d = N - (open('s') ? 2 : 0);
        if (open('s')) t.rect(a + 1, d, b - a, 1, SHADE); if (open('e')) t.rect(b, c + 1, 1, d - c, SHADE);
        t.rect(a, c, b - a, d - c, '#5a371d');
        const x = a + (open('w') ? 1 : 0), w = b - (open('e') ? 1 : 0) - x, y = c + (open('n') ? 2 : 0), h = d - (open('s') ? 1 : 0) - y, top = open('n') ? 6 : 0;
        if (open('n')) t.rect(a, c, b - a, 1, '#b98550').rect(x, y, w, 6, '#e9edf3').rect(x + 1, y + 1, w - 2, 3, '#c2ccd9').rect(x + 1, y + 1, w - 2, 2, '#ffffff');
        t.rect(x, y + top, w, h - top, '#5c86b6');
        if (top) t.rect(x, y + top, w, 1, '#c6d8ea').rect(x, y + top + 1, w, 1, '#416795');
        for (let j = y + top + 3; j < y + h; j += 4) for (let i = x + 1 + (j % 8 < 4 ? 0 : 2); i < x + w; i += 4) t.set(i, j, '#86a9d0');
        if (open('s')) t.rect(x, d - 2, w, 1, '#416795'); if (open('e')) t.rect(x + w - 1, y + top, 1, h - top, '#416795');
        return flat ? t.transpose() : t;
    },
    counter: t => {
        t.clear();
        const a = t.open('w') ? 1 : 0, b = N - (t.open('e') ? 2 : 0), c = t.open('n') ? 2 : 0, d = N - (t.open('s') ? 3 : 0);
        if (t.open('s')) t.rect(a + 1, d + 2, b - a, 1, SHADE).rect(a, d, b - a, 2, '#4a2d18'); if (t.open('e')) t.rect(b, c + 1, 1, d - c + 1, SHADE);
        t.rect(a, c, b - a, d - c, '#7c4f2b');
        for (let y = 6; y < N; y += 5) t.rect(a, y, b - a, 1, '#6e4526');
        if (t.open('n')) t.rect(a, c, b - a, 1, '#c48f57'); if (t.open('w')) t.rect(a, c, 1, d - c, '#c48f57');
        if (t.open('s')) t.rect(a, d - 1, b - a, 1, '#e0b25a'); if (t.open('e')) t.rect(b - 1, c, 1, d - c, '#5a371d');
        if (t.frame === 5) t.ball(7, 6, 2, 2, ['#4a2d18', '#8f642f', '#d9a441', '#f0cf6a', '#fff2a6']);
        return t;
    },
    wardrobe: t => {
        t.clear().rect(1, 2, 15, 13, SHADE).rect(0, 0, 15, 14, '#382214').rect(1, 1, 13, 12, '#7c4f2b').rect(1, 1, 13, 1, '#b98550').rect(1, 1, 1, 9, '#a06a3c');
        return t.rect(3, 3, 9, 5, '#6b4526').rect(3, 3, 9, 1, '#5a371d').rect(1, 10, 13, 3, '#94643a').rect(1, 10, 13, 1, '#4a2d18').rect(7, 10, 1, 3, '#382214').set(5, 12, '#f0cf6a').set(9, 12, '#f0cf6a').turn((t.frame + 2) % 4);
    },
    fireplace: t => {
        t.clear().rect(0, 0, N, 11, '#3b2220');
        for (let r = 0; r < 3; r++) for (let x = r % 2 ? -2 : 0; x < N; x += 4) t.rect(x, r * 3, 3, 2, (x + r) % 3 ? '#8a4a3a' : '#a05a46');
        t.rect(0, 9, N, 2, '#b9b4aa').rect(0, 9, N, 1, '#e0dbd0').rect(3, 3, 10, 8, '#1a0f0c').rect(4, 7, 8, 2, '#5a371d');
        t.rect(5, 5, 6, 4, '#df4a18').rect(6, 5, 4, 3, '#f58a22').rect(7, 6, 2, 2, '#ffe884').set(5, 4, '#f58a22').set(9, 4, '#ffc23d');
        return t.rect(2, 11, 12, 3, '#6f6a68').rect(2, 11, 12, 1, '#c9793c').rect(4, 12, 8, 1, '#a0643c').rect(2, 13, 12, 1, '#4a4644').turn((t.frame + 2) % 4);
    },
    crate: t => {
        t.clear();
        const c = (x, y, s) => { box(t, x, y, s, s, WOOD); t.rect(x + 2, y + 2, s - 4, s - 4, '#a8713e'); for (let i = 2; i < s - 2; i++) t.set(x + i, y + i, '#dcae74').set(x + i, y + i - 1, '#6e4526'); for (const [i, j] of [[1, 1], [s - 2, 1], [1, s - 2], [s - 2, s - 2]]) t.set(x + i, y + j, '#4a2d18'); };
        if (t.frame % 2) { c(0, 5, 9); c(8, 0, 7); c(10, 9, 5); } else c(1, 1, 13);
        return t;
    },
    barrel: t => {
        t.clear();
        const c = (x, y, r) => { t.shadow(x + 1.2, y + 1.2, r, r, SHADE).shadow(x, y, r, r, '#3b2414').shadow(x, y, r - 0.8, r - 0.8, '#8d95a0').shadow(x, y, r - 1.6, r - 1.6, '#8a5a32'); for (let i = -Math.floor(r - 2); i <= r - 2; i += 2) for (let j = -r; j <= r; j++) if (Math.hypot(i, j) < r - 1.7) t.set(x + i, y + j, '#6e4526'); return t.set(x - 1, y - r + 2.4, '#c48f57').set(x - r + 2.4, y - 1, '#c48f57').set(x + 1, y, '#2f1c10'); };
        if (t.frame % 2) { c(4, 5, 4); c(11, 4, 3.8); c(8, 11, 4); } else c(7, 7, 6.4);
        return t;
    },
    plant: t => {
        t.clear().shadow(8.6, 8.8, 5.6, 5.4, SHADE).shadow(7.5, 7.5, 4, 4, '#7a3f2a').shadow(7.3, 7.3, 3.2, 3.2, '#c0704a');
        const p = t.frame * 0.4; t.rays(7.5, 7.5, 8, 6.8, '#1d4a2a', p + 0.12).rays(7.5, 7.5, 8, 6.4, (d, i) => i > 3 && i < 7 ? '#86c95c' : '#3c8841', p).rays(7.5, 7.5, 6, 3.4, '#58a84c', p + 0.5);
        return t.set(7, 7, '#a9da6e');
    },
    throne: t => {
        box(t, 1, 1, 13, 13, { line: '#5e3f12', base: '#c08a2e', light: '#f0cf6a', dark: '#8f642f' }).rect(3, 5, 9, 7, '#6d1a26').rect(4, 5, 7, 6, '#a2303f').rect(4, 5, 7, 1, '#d8636f');
        t.rect(1, 4, 13, 1, '#5e3f12').rect(2, 2, 11, 2, '#e0b25a').rect(2, 2, 11, 1, '#fff2a6');
        for (const x of [2, 7, 12]) t.set(x, 1, '#fff2a6').set(x, 2, x === 7 ? '#d0453f' : '#6fb7b0').set(x, 0, '#c08a2e');
        return t.turn((t.frame + 2) % 4);
    },
    // 火山
    ash_ground: ground.ash,
    ember_crack: t => { ground.ash(t); t.crack(0, t.int(3, 6), 14, '#ffb23e', '#d4481e'); return t.crack(t.int(2, 6), 11, 9, '#ff8a2a', '#a83318'); },
    lava: t => t.fill('#df4a18').scatter('blob', 2, '#f58a22').scatter('ripple', 2, '#b2300f').scatter('wave', 2, '#ffc23d').scatter('dash', 2, '#ffe884').scatter('pebble', 1, '#6b2318', '#8f2a12'),
    volcanic_rock: t => { ground.ash(t); const k = t.frame % 2; t.shadow(9, 9.4, 6.6, 6.2, '#4a2826'); if (k) { t.ball(11.5, 11, 3.6, 3.4, BASALT); return t.hill(6, 6, 5.4, BASALT, { ridges: 4, phase: t.frame }); } return t.hill(7.5, 7.5, 6.8, BASALT, { ridges: 5, phase: t.frame }); },
    volcano: t => ground.ash(t).shadow(8.6, 8.8, 7.4, 7.2, '#4a2826').hill(7.5, 7.5, 7.6, BASALT, { ridges: 6, phase: t.frame, top: (d, x, y) => d < 0.2 ? '#ffe884' : d < 0.34 ? '#f58a22' : d < 0.44 ? '#b2300f' : d < 0.54 ? '#2a1718' : null }).crack(10, 10, 5, '#f58a22'),
    basalt_cliff: cliff(ground.ash, ['#1a0e10', '#2f1a1d', '#4a2a2d', '#643c3d', '#8d5a55'], '#4a2826'),
    // 海滩
    beach_sand: t => { ground.sand(t); if (t.frame === 3) t.sprite([' p ', 'pPp', 'PpP', ' d '], { p: '#f7b7a3', P: '#e58d7c', d: '#cdb074' }, 9, 8); if (t.frame === 3) t.sprite(['  o  ', 'ooOoo', ' oOo ', ' o o '], { o: '#e8794e', O: '#f7a57b' }, 3, 6); return t; },
    shallow: ground.shallow,
    sea: ground.sea,
    palm: t => {
        ground.sand(t).shadow(8.8, 9.2, 5.6, 5.4, '#d3b675');
        const p = 0.3 + t.frame * 0.35, leaf = (c, len, off) => t.rays(7.5, 7.5, 7, len, c, p + off);
        leaf('#1f5a30', 7, 0.16); leaf('#2f7d3c', 7.4, 0); leaf((d, i) => d < 0.8 ? (i > 2 && i < 6 ? '#86cf66' : '#5fb24d') : null, 6.4, -0.06);
        return t.rect(7, 7, 2, 2, '#7a4c29').set(6, 8, '#a8743f').set(8, 6, '#a8743f').set(7, 7, '#c48f57');
    },
    reef: t => { ground.sea(t); t.shadow(5.5, 6, 5.4, 5, '#8fc3ee').shadow(11, 11, 4.6, 4.2, '#8fc3ee'); t.ball(5.5, 6, 4.3, 3.9, GREY); t.ball(11, 11, 3.5, 3.1, GREY); return t.ball(12, 4, 1.6, 1.6, GREY); },
    sea_cliff: cliff(ground.sand, ['#5e4c3a', '#8a7358', '#b7a184', '#cfbc9d', '#ece0c6'], '#cdb074'),
    // 雪原
    snow: ground.snow,
    ice: t => { t.fill('#a5d6ee').scatter('dash', 3, '#93c7e3'); for (let i = 0; i < 3; i++) { const x = t.int(1, 9), y = t.int(4, 14), n = t.int(3, 5); for (let k = 0; k < n; k++) t.set(x + k, y - k, '#e6f7ff').set(x + k + 1, y - k, '#c6e8f7'); } return t.crack(t.int(0, 7), t.int(8, 13), 5, '#78b2d3'); },
    snow_forest: t => {
        ground.snow(t); const g = ['#1d4141', '#28585a', '#35706d', '#4b8c84'], w = '#ffffff';
        if (t.frame % 2) { pine(t, 11, 11, 4, g, w); return pine(t, 5, 5, 4.8, g, w); }
        return t.frame ? pine(t, 7, 7, 6.8, g, w) : pine(pine(t, 11, 4, 4, g, w), 5, 10, 4.8, g, w);
    },
    snow_mountain: t => ground.snow(t).shadow(8.6, 8.8, 7.2, 7, '#c3d3e2').hill(7.4, 7.4, 7.2, ['#43536b', '#5f738e', '#7d93ad', '#a3b7cc', '#c6d5e3'], { ridges: 5, phase: t.frame * 1.7, top: (d, x, y, lit) => d < 0.56 ? (lit > 0 ? '#ffffff' : '#cfdce9') : null }),
    crevasse: t => hole(t, '#16304f', '#1d3c61', ['#ffffff', '#4a7ca8', '#345f8c', '#234a72'], ['#ffffff', '#a5d6ee', '#6a9fc6', '#345f8c']),
    ice_cliff: cliff(ground.snow, ['#35597a', '#5c8db2', '#8fb6d2', '#b9d8ea', '#f4fbff'], '#bccddd'),
    // 沙漠
    dune: ground.dune,
    cactus: t => {
        ground.dune(t);
        const c = (x, y, r) => { t.shadow(x + 1, y + 1.2, r, r, '#c4994c').ball(x, y, r, r, ['#235238', '#2f6b42', '#3f8a50', '#4f9c5d', '#74bd68']); t.rays(x, y, 8, r, d => d > 0.45 ? '#235238' : null, 0.4); t.rays(x, y, 8, r + 0.6, d => d > 0.93 ? '#f6ecc4' : null, 0); t.set(x, y, '#f08ca0').set(x - 1, y, '#ffd0d8'); };
        if (t.frame % 2) { c(5, 5, 4); c(11, 11, 3.6); } else { c(6, 7, 5); c(12, 12, 2.6); }
        return t;
    },
    oasis: t => { ground.dune(t).shadow(8, 8, 7.6, 7.2, '#7fae4b').shadow(8, 8, 6.2, 5.8, '#2f78c0').shadow(8.4, 8.4, 5.2, 4.8, '#4fb0dc').stamp('wave', 5, 6, '#a9e3f5').stamp('long', 8, 11, '#a9e3f5'); tree(t, 3, 3, 2.6); return tree(t, 13, 12.5, 2.4); },
    quicksand: t => { ground.dune(t); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const d = Math.hypot((x - 7.5) / 1.15, y - 7.5), a = Math.atan2(y - 7.5, x - 7.5); if (d < 7) t.set(x, y, Math.sin(d * 1.9 - a) > 0.25 ? '#b3833c' : d < 2 ? '#8f6428' : '#d1a654'); } return t; },
    ruins: t => {
        ground.dune(t);
        const c = (x, y, r) => t.shadow(x + 1, y + 1.2, r, r, '#c4994c').shadow(x, y, r, r, '#8f6f42').shadow(x - 0.3, y - 0.3, r - 0.7, r - 0.7, '#e8cc92').shadow(x, y, r - 1.7, r - 1.7, '#cfae72');
        c(4, 4, 3.4); c(12, t.frame % 2 ? 4 : 12, 3.4);
        t.rect(t.frame % 2 ? 3 : 2, 10, 6, 4, '#8f6f42').rect(t.frame % 2 ? 3 : 2, 10, 5, 3, '#e8cc92').rect(t.frame % 2 ? 5 : 4, 10, 1, 3, '#cfae72');
        return t.frame % 2 ? t.rect(11, 11, 3, 3, '#cfae72').rect(11, 11, 3, 1, '#f3dfae') : t.rect(10, 3, 3, 2, '#cfae72').rect(10, 3, 3, 1, '#f3dfae');
    },
    sandstone_cliff: cliff(ground.dune, ['#62381e', '#8f5a30', '#c08850', '#d6a368', '#f0cb92'], '#c4994c'),
    // 地下城
    dungeon_floor: ground.dungeon,
    dungeon_wall: t => { wallTop(t, { base: '#383c49', light: '#4c5162', joint: '#2b2e39', line: '#12131a', dark: '#24262f' }); for (let i = 0; i < 4; i++) { const x = t.int(3, 11), y = t.int(3, 12); t.set(x, y, '#5d7a4a').set(x + 1, y, '#4a663c'); } return t; },
    rubble: t => { ground.dungeon(t); for (const [x, y, r] of t.frame % 2 ? [[4, 4, 3.4], [11, 6, 3.8], [6, 11.5, 3.2], [13, 13, 1.8]] : [[10.5, 4, 3.2], [5, 7.5, 4], [11.5, 11.5, 3.2], [4, 14, 1.6]]) t.shadow(x + 1, y + 1, r, r, '#262932').ball(x, y, r, r, GREY); return t; },
    spikes: t => { ground.dungeon(t); for (const x of [3, 8, 13]) for (const y of [3, 8, 13]) t.shadow(x, y, 2.2, 2.2, '#1c1e26').set(x - 1, y, '#a9b2bd').set(x, y - 1, '#e6ecf2').set(x + 1, y, '#6b7480').set(x, y + 1, '#6b7480').set(x, y, '#ffffff'); return t; },
    pit: t => hole(t, '#0d0e14', '#161821', ['#6b7182', '#2a2d38', '#1f212a', '#15171e'], ['#6b7182', '#4a4f5d', '#343845', '#1f212a']),
    cave_wall: cliff(ground.dungeon, ['#15130f', '#2a2723', '#413c36', '#564f47', '#7a7064'], '#262932'),
    // 沼泽
    mud: ground.mud,
    bog: t => { ground.bog(t); for (let i = 0; i < 2; i++) { const x = t.int(2, 12), y = t.int(3, 12); t.set(x, y, '#c0d06c').set(x + 1, y, '#93a850').set(x, y + 1, '#93a850'); } return t; },
    reeds: t => {
        ground.bog(t);
        for (const [x, y] of t.frame % 2 ? [[4, 4], [11, 3], [7, 9], [13, 11], [3, 13]] : [[3, 5], [9, 3], [13, 8], [7, 11], [12, 14]]) t.shadow(x + 1, y + 1, 2.4, 2.2, '#2c3a1f').shadow(x, y, 2.2, 2, '#7f8f45').set(x - 1, y - 1, '#b9c566').set(x, y - 2, '#a3b257').set(x - 2, y, '#a3b257').set(x + 1, y, '#5e6d35').set(x, y, '#7b4b28').set(x + 1, y - 1, '#a06a3c');
        return t;
    },
    dead_tree: t => {
        ground.mud(t);
        const p = t.frame * 0.7 + 0.4, limb = (ox, oy, c) => { for (let i = 0; i < 6; i++) { const a = p + i * 1.047 + (i % 2) * 0.25, len = i % 2 ? 5.5 : 7; for (let d = 0; d < len; d += 0.5) { const b = a + Math.sin(d * 0.9 + i) * 0.16; t.set(7.5 + ox + Math.cos(b) * d, 7.5 + oy + Math.sin(b) * d, c); if (d > 3.4) t.set(7.5 + ox + Math.cos(b + (d - 3.4) * 0.22) * d, 7.5 + oy + Math.sin(b + (d - 3.4) * 0.22) * d, c); } } };
        limb(1, 1, '#4d472d'); limb(0, 0, '#2f241c');
        return t.shadow(7.5, 7.5, 2.4, 2.4, '#2f241c').shadow(7.2, 7.2, 1.6, 1.6, '#6d5a48').set(7, 7, '#a08a70');
    },
    poison: t => t.fill('#6b3f86').scatter('blob', 2, '#583170').scatter('wave', 2, '#8d5cab').scatter('dash', 2, '#b583d0').scatter('dot', 3, '#a7e06a'),
    bramble: t => {
        ground.mud(t).shadow(8.4, 8.6, 7.6, 7.4, '#3f3a25');
        const p = t.frame * 0.9;
        for (const [c, off] of [['#2b2219', 0.5], ['#6a5138', 0]]) for (let i = 0; i < 5; i++) for (let a = 0; a < 6.3; a += 0.08) {
            const cx = 7.5 + Math.cos(p + i * 1.26) * 3, cy = 7.5 + Math.sin(p + i * 1.26) * 3; t.set(cx + Math.cos(a) * 3.8 + off, cy + Math.sin(a) * 3.5 + off, c);
        }
        for (let i = 0; i < 12; i++) { const a = p + i * 0.52, r = i % 2 ? 6.4 : 3.6; t.set(7.5 + Math.cos(a) * r, 7.5 + Math.sin(a) * r, i % 3 ? '#d8c9a0' : '#7c8a45'); }
        return t.set(5, 6, '#a2303f').set(10, 9, '#a2303f');
    },
    mangrove: grove(ground.mud, OLIVE, '#1a2114', '#4d472d', '#6d5a48'),
    // 城镇
    cobble: ground.cobble,
    castle_wall: t => wallTop(t, { base: '#979fa8', light: '#bcc3c9', joint: '#7b828c', line: '#363b44', dark: '#646b76' }),
    fort: t => {
        ground.grass(t).rect(2, 2, 14, 14, '#4f8a36').rect(1, 1, 14, 14, '#3a3f48').rect(2, 2, 12, 12, '#a3abb5').rect(4, 4, 8, 8, '#3a3f48').rect(5, 5, 7, 7, '#a39c94').rect(5, 5, 7, 1, '#6f6a68').rect(5, 5, 1, 7, '#6f6a68');
        for (const i of [6, 9]) t.set(i, 2, '#5a616c').set(i, 13, '#5a616c').set(2, i, '#5a616c').set(13, i, '#5a616c');
        for (const x of [0, 11]) for (const y of [0, 11]) t.rect(x, y, 5, 5, '#3a3f48').rect(x + 1, y + 1, 3, 3, '#ccd2d8').rect(x + 2, y + 2, 2, 2, '#979fa8');
        return t.rect(7, 13, 2, 2, '#8a5a32').rect(7, 12, 2, 1, '#6e4526').rect(8, 7, 3, 2, '#d0453f').set(8, 7, '#f07a70').rect(7, 7, 1, 3, '#f1e7cf');
    },
    house: t => {
        const [l, m, d, k] = t.frame % 2 ? ['#7fa5cf', '#5c86b6', '#416795', '#25405f'] : ['#de7c60', '#c25a45', '#983f33', '#5a221d'];
        ground.cobble(t).rect(2, 2, 14, 14, '#57524f').rect(1, 1, 14, 14, k);
        for (let y = 2; y < 14; y++) for (let x = 2; x < 14; x++) {
            const e = Math.min(x - 2, 13 - x), n = y < 8 ? y - 2 : 13 - y, side = e < n; // 四坡屋顶：两侧三角坡 + 上下梯形坡
            const c = side ? (x < 8 ? m : d) : y < 8 ? l : d;
            t.set(x, y, e === n ? k : (side ? x : y) % 2 ? c : side ? (x < 8 ? l : m) : y < 8 ? m : m);
        }
        t.rect(7, 7, 2, 2, '#f1e7cf');
        return t.rect(10, 3, 3, 3, '#3b2a26').rect(10, 3, 2, 2, '#a39c94').set(11, 4, '#1c1412');
    },
    fence: t => {
        ground.grass(t);
        const n = !t.open('n'), e = !t.open('e'), u = !t.open('s'), w = !t.open('w'), solo = !n && !e && !u && !w;
        const h = (x, len) => t.rect(x, 9, len, 1, '#5f9c3d').rect(x, 6, len, 3, '#6e4526').rect(x, 6, len, 2, '#b98550').rect(x, 6, len, 1, '#dcae74');
        const v = (y, len) => t.rect(9, y, 1, len, '#5f9c3d').rect(6, y, 3, len, '#6e4526').rect(6, y, 2, len, '#b98550').rect(6, y, 1, len, '#dcae74');
        if (n) v(0, 8); if (u) v(8, 8); if (w || solo) h(0, 8); if (e || solo) h(8, 8);
        return t.rect(5, 5, 6, 6, '#5a3a22').rect(5, 5, 5, 5, '#cf9c62').rect(6, 6, 3, 3, '#a8713e').set(7, 7, '#e6bd84');
    },
};

// ---------------------------------------------------------------- 输出

const dir = new URL('../assets/tiles/', import.meta.url);
mkdirSync(new URL('edge/', dir), { recursive: true });
const ids = Object.keys(TILES);
const missing = [...ids.filter(id => !DRAW[id]), ...Object.keys(DRAW).filter(id => !TILES[id])];
if (missing.length) throw new Error(`tiles.js 与画法不一致：${missing.join('、')}`);
for (const id of ids) {
    const fr = Array.from({ length: TILES[id].frames }, (_, f) => DRAW[id](new Tile(id, f)));
    writeFileSync(new URL(`${id}.png`, dir), png(N * fr.length, N, (x, y) => fr[x >> 4].get(x & 15, y)));
}
// 融合边缘：两格沿边界在相同位置互换像素。邻格最靠近边界的那一排，搬到本格的边上
const SWAP = [1, 3, 4, 7, 9, 12, 14];
for (const id of BLEND_GROUNDS) {
    const t = DRAW[id](new Tile(id, 0)), L = N - 1;
    const edges = [(x, y) => y === 0 && SWAP.includes(x) && t.get(x, L), (x, y) => x === L && SWAP.includes(y) && t.get(0, y),
        (x, y) => y === L && SWAP.includes(x) && t.get(x, 0), (x, y) => x === 0 && SWAP.includes(y) && t.get(L, y)];
    writeFileSync(new URL(`edge/${id}.png`, dir), png(N * 4, N, (x, y) => edges[x >> 4](x & 15, y)));
}
console.log(`${ids.length} 个地块 → assets/tiles/`);
