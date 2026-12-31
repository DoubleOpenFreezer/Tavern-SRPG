// 把 4×4 的素材图集（透明背景 PNG）切成 64×64 的低清素材：
//   node tools/make-sprites.mjs 图集.png slime,bat,…（从左到右、从上到下 16 个 id，见 src/sprites.js）
// 按连通区域归到最近的格子，略微越过格线的武器、翅膀不会被切断；再缩小、去掉半透明边缘、减到 31 色。
import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const SIZE = 64, GRID = 4, COLORS = 31, SOLID = 128;

/** 只支持 8 位 RGBA、非隔行的 PNG */
function decode(file) {
    const b = readFileSync(file), parts = [];
    let w, h;
    for (let p = 8; p < b.length;) {
        const n = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n);
        if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); if (d[8] !== 8 || d[9] !== 6 || d[12]) throw new Error('需要 8 位 RGBA 的 PNG'); }
        if (type === 'IDAT') parts.push(d);
        p += 12 + n;
    }
    const raw = inflateSync(Buffer.concat(parts)), s = w * 4, px = Buffer.alloc(s * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < s; x++) {
        const a = x >= 4 ? px[y * s + x - 4] : 0, u = y ? px[(y - 1) * s + x] : 0, c = x >= 4 && y ? px[(y - 1) * s + x - 4] : 0;
        const pa = Math.abs(u - c), pb = Math.abs(a - c), pc = Math.abs(a + u - 2 * c);
        px[y * s + x] = raw[y * (s + 1) + 1 + x] + [0, a, u, (a + u) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? u : c][raw[y * (s + 1)]];
    }
    return { w, h, px };
}

/** 每个像素属于哪一格（-1＝透明） */
function split({ w, h, px }) {
    const owner = new Int8Array(w * h).fill(-1), seen = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
        if (seen[i] || px[i * 4 + 3] < SOLID) continue;
        const list = [i]; seen[i] = 1;
        let sx = 0, sy = 0;
        for (let k = 0; k < list.length; k++) {
            const j = list[k], x = j % w, y = (j / w) | 0;
            sx += x; sy += y;
            for (const [n, ok] of [[j - 1, x > 0], [j + 1, x < w - 1], [j - w, y > 0], [j + w, y < h - 1]]) if (ok && !seen[n] && px[n * 4 + 3] >= SOLID) { seen[n] = 1; list.push(n); }
        }
        if (list.length < 40) continue; // 杂点
        const cell = Math.floor(sy / list.length / h * GRID) * GRID + Math.floor(sx / list.length / w * GRID);
        for (const j of list) owner[j] = cell;
    }
    return owner;
}

function shrink({ w, px }, owner, cell) {
    let l = Infinity, t = Infinity, r = -1, b = -1;
    owner.forEach((o, i) => { if (o === cell) { const x = i % w, y = (i / w) | 0; l = Math.min(l, x); r = Math.max(r, x + 1); t = Math.min(t, y); b = Math.max(b, y + 1); } });
    if (r < 0) throw new Error(`第 ${cell + 1} 格是空的`);
    const k = Math.max(r - l, b - t) / SIZE, ox = (l + r) / 2 - SIZE * k / 2, oy = b - SIZE * k, out = []; // 左右居中，脚踩底边
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
        let n = 0, all = 0; const sum = [0, 0, 0];
        for (let v = Math.floor(oy + y * k); v < oy + (y + 1) * k; v++) for (let u = Math.floor(ox + x * k); u < ox + (x + 1) * k; u++) {
            all++;
            const i = v * w + u;
            if (u < 0 || v < 0 || u >= w || owner[i] !== cell) continue;
            n++; for (let c = 0; c < 3; c++) sum[c] += px[i * 4 + c];
        }
        out.push(n * 2 >= all && n ? sum.map(c => c / n) : null);
    }
    return out;
}

/** 减色：最远点取初始色，再做几轮 k-means */
function palette(pixels) {
    const list = pixels.filter(Boolean), dist = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    const nearest = (c, set) => set.reduce((m, p, i) => dist(c, p) < dist(c, set[m]) ? i : m, 0);
    let set = [list[0]];
    while (set.length < COLORS) set.push(list.reduce((m, c) => { const d = dist(c, set[nearest(c, set)]); return d > m[0] ? [d, c] : m; }, [-1, list[0]])[1]);
    for (let round = 0; round < 8; round++) {
        const sums = set.map(() => [0, 0, 0, 0]);
        for (const c of list) { const s = sums[nearest(c, set)]; for (let i = 0; i < 3; i++) s[i] += c[i]; s[3]++; }
        set = set.map((p, i) => sums[i][3] ? sums[i].slice(0, 3).map(v => v / sums[i][3]) : p);
    }
    return { set, index: pixels.map(c => c ? nearest(c, set) + 1 : 0) };
}

/** 索引色 PNG；0 号色为透明 */
function encode({ set, index }) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
        return out;
    };
    const head = Buffer.alloc(13), raw = Buffer.alloc(SIZE * (SIZE + 1));
    head.writeUInt32BE(SIZE); head.writeUInt32BE(SIZE, 4); head[8] = 8; head[9] = 3;
    index.forEach((v, i) => { raw[((i / SIZE) | 0) * (SIZE + 1) + 1 + i % SIZE] = v; });
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('PLTE', Buffer.from([0, 0, 0, ...set.flat().map(Math.round)])),
        chunk('tRNS', Buffer.from([0])), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const [file, names = ''] = process.argv.slice(2), ids = names.split(',').filter(Boolean);
if (!file || ids.length !== GRID * GRID || ids.some(id => !/^\w+$/.test(id))) { console.error('用法：node tools/make-sprites.mjs 图集.png id1,id2,…（共 16 个）'); process.exit(1); }
const sheet = decode(file), owner = split(sheet), dir = new URL('../assets/sprites/', import.meta.url);
mkdirSync(dir, { recursive: true });
let total = 0;
ids.forEach((id, i) => { const png = encode(palette(shrink(sheet, owner, i))); total += png.length; writeFileSync(new URL(`${id}.png`, dir), png); });
console.log(`${ids.length} 张，共 ${(total / 1024).toFixed(1)} KB`);
