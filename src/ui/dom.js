// DOM 小工具 + 棋盘渲染
import { analyzeImage, autoFrame, standOf, DEFAULT_FACE } from '../portraits.js';
import { createBattle, usesZone, watchMarks, tempHp, terrainEffectSummary } from '../engine.js';
import { TILES, isTile, tileFrame, tileUrl, tileBase, tileBlends, edgeUrl } from '../tiles.js';

/**
 * h('div.cls#id', {onclick, style:{}, ...attrs}, ...children)
 */
export function h(sel, attrs, ...children) {
    if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) {
        children.unshift(attrs);
        attrs = {};
    }
    const [, tag = 'div', rest = ''] = sel.match(/^([a-z0-9]*)(.*)$/i);
    const el = document.createElement(tag || 'div');
    for (const part of rest.match(/[.#][^.#]+/g) || []) {
        if (part[0] === '.') el.classList.add(part.slice(1));
        else el.id = part.slice(1);
    }
    for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'class') el.className += ` ${v}`;
        else if (k === 'value') el.value = v;
        else if (k in el && typeof v !== 'string') el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat(Infinity)) {
        if (c == null || c === false) continue;
        el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
}

/** 在面板内弹出一个文本框对话框 */
export function textDialog(container, title, text, { note, buttons = [] } = {}) {
    const ta = h('textarea.text_pole.tsrpg-preview-text', { rows: 18, readOnly: true, value: text });
    const overlay = h('div.tsrpg-overlay',
        h('div.tsrpg-dialog',
            h('div.tsrpg-section-title', title),
            note ? h('div.tsrpg-muted', note) : null,
            ta,
            h('div.tsrpg-row',
                buttons,
                button('复制', () => { navigator.clipboard?.writeText(ta.value); toast('success', '已复制'); }, { icon: 'fa-copy' }),
                button('关闭', () => overlay.remove(), { icon: 'fa-xmark' })),
        ));
    container.append(overlay);
    return overlay;
}

/** append 的安全版本：跳过 null / false，展开数组（直接 append(null) 会显示出 "null" 文字） */
export function add(parent, ...children) {
    for (const c of children.flat(Infinity)) {
        if (c == null || c === false) continue;
        parent.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return parent;
}

/**
 * 把「分节标题 + 后面的内容」包成卡片（.tsrpg-group），表单不必逐个改结构。
 * 自带标题的子块（第一个子元素就是分节标题）本身作为一张卡片。
 */
export function groupSections(el) {
    let group = null;
    for (const child of [...el.children]) {
        if (child.classList.contains('tsrpg-section-title')) {
            group = h('section.tsrpg-group');
            el.insertBefore(group, child);
            group.append(child);
        } else if (child.firstElementChild?.classList.contains('tsrpg-section-title')) {
            child.classList.add('tsrpg-group');
            group = null;
        } else if (group) {
            group.append(child);
        }
    }
    return el;
}

export function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
}

export function toast(type, msg) {
    const toastr = globalThis.window?.toastr;
    if (toastr?.[type]) toastr[type](msg, 'Tavern-SRPG');
    else console.log(`[Tavern-SRPG] ${msg}`);
}

/** 带标签的表单行 */
export function field(label, input, hint) {
    return h('label.tsrpg-field', h('span.tsrpg-label', label), input, hint ? h('small.tsrpg-hint', hint) : null);
}

export function numInput(value, onchange, { min, max, step = 1 } = {}) {
    return h('input.text_pole', {
        type: 'number', value: String(value ?? 0), min, max, step,
        onchange: e => onchange(Number(e.target.value) || 0),
    });
}

export function textInput(value, onchange, placeholder = '') {
    return h('input.text_pole', { type: 'text', value: value ?? '', placeholder, onchange: e => onchange(e.target.value) });
}

export function textArea(value, onchange, rows = 3, placeholder = '') {
    return h('textarea.text_pole', { rows, placeholder, value: value ?? '', onchange: e => onchange(e.target.value) });
}

export function checkbox(label, checked, onchange, hint) {
    return h('label.tsrpg-check', { title: hint || '' },
        h('input', { type: 'checkbox', checked: !!checked, onchange: e => onchange(e.target.checked) }),
        h('span', label));
}

export function select(options, value, onchange) {
    const el = h('select.text_pole', { onchange: e => onchange(e.target.value) },
        options.map(([v, label]) => h('option', { value: v }, label)));
    el.value = value ?? '';
    return el;
}

export function button(label, onclick, { icon, cls = '', title, disabled } = {}) {
    return h(`button.menu_button.tsrpg-btn${cls ? '.' + cls.split(' ').join('.') : ''}`, { onclick, title: title || '', disabled: !!disabled, type: 'button' },
        icon ? h(`i.fa-solid.${icon}`) : null, label ? h('span', label) : null);
}

/** 根据背景色选择可读的文字颜色 */
export function contrast(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return '#000';
    const n = parseInt(m[1], 16);
    const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return (r * 299 + g * 587 + b * 114) / 1000 > 140 ? '#111' : '#f5f5f5';
}

const SIDE_COLORS = { player: '#2f6fd6', enemy: '#c62828', ally: '#2e9d4a' };

let portraitFor = () => null, facesOn = true;
const arts = new Map(); // 图片地址 → 自动取景用的分析结果
/** 设置图片来源：(单位, 'face' | 'portrait') → { url, frame } 或 null；faces＝棋子上是否显示头像 */
export function usePortraits(fn, faces = true) { portraitFor = fn; facesOn = faces; }

/** 缩小后分析图片内容；跨域图片读不到像素，只按长宽比估计 */
function artOf(img) {
    const k = Math.min(1, 128 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)), rows = Math.max(1, Math.round(img.naturalHeight * k));
    let px = null;
    try {
        const canvas = h('canvas');
        canvas.width = w; canvas.height = rows;
        const g = canvas.getContext('2d');
        g.drawImage(img, 0, 0, w, rows);
        px = g.getImageData(0, 0, w, rows).data;
    } catch { /* 跨域 */ }
    return analyzeImage(px, w, rows);
}

/** 单位的图片（按取景裁剪）；没有图片或加载失败时返回 / 变成空。shape：face 头像 | tall 竖版立绘 | wide 横幅
 * | stand 不裁剪的立绘：画框按主体的长宽比，写在 --ratio；box.stand 供排版使用，图片第一次分析完时调用 box.onart */
export function portraitImg(u, shape = 'tall', onfail) {
    const p = portraitFor(u, shape === 'face' ? 'face' : 'portrait'), cls = shape === 'face' ? 'tsrpg-face' : 'tsrpg-portrait';
    if (!p?.url) return null;
    const box = h(`div.${cls}${p.sprite ? '.sprite' : ''}`);
    const img = h('img', { alt: '', draggable: 'false', decoding: 'sync', onerror: () => { box.remove(); onfail?.(); } });
    const fit = () => shape === 'stand' ? fitStand(box, img, p) : setFrame(img, p.frame || (arts.has(p.url) ? autoFrame(arts.get(p.url), shape) : DEFAULT_FACE));
    if (!p.frame && !arts.has(p.url)) img.onload = () => {
        if (!arts.has(p.url)) arts.set(p.url, artOf(img));
        fit();
        box.onart?.();
    };
    if (shape === 'stand' && p.frame && !p.sprite && !arts.has(p.url)) img.onload = () => { arts.set(p.url, artOf(img)); fit(); box.onart?.(); };
    fit();
    img.src = p.url;
    box.append(img);
    return box;
}

function fitStand(box, img, p) {
    const s = standOf(arts.get(p.url), p);
    box.stand = { ...s, size: (p.size || 100) / 100 };
    box.classList.add('stand');
    box.classList[s.cut ? 'remove' : 'add']('backed');
    box.classList[s.framed ? 'remove' : 'add']('whole');
    box.style.setProperty?.('--ratio', String(s.ratio));
    box.style.setProperty?.('--size', String(box.stand.size));
    if (s.framed) setFrame(img, p.frame || DEFAULT_FACE);
    else Object.assign(img.style, { transform: '', ...Object.fromEntries(Object.entries(s.img).map(([k, v]) => [k, `${v}%`])) });
}

/** 固定大小的预览框里放下整张立绘 */
export function portraitFit(u, onfail) {
    const art = portraitImg(u, 'stand', onfail);
    return art && h('div.tsrpg-portrait.fit', art);
}

/** 图片现在的取景：手动设置的，或自动算出来的 */
export function currentFrame(u, shape) {
    const p = portraitFor(u, shape === 'face' ? 'face' : 'portrait');
    return { ...(p?.frame || (arts.has(p?.url) ? autoFrame(arts.get(p.url), shape) : DEFAULT_FACE)) };
}

export function setFrame(img, { x, y, zoom }) {
    Object.assign(img.style, { objectPosition: `${x}% ${y}%`, transformOrigin: `${x}% ${y}%`, transform: zoom === 1 ? '' : `scale(${zoom})` });
}

let tilesOn = true;
/** 是否用像素地块（关闭时用颜色＋符号） */
export function useTiles(on) { tilesOn = on; }

/** 按坐标取地形；越界为 undefined（供地块拼接判断相邻格） */
export function terrainAt({ w, h: rows, tiles, terrain }) {
    return (x, y) => x >= 0 && y >= 0 && x < w && y < rows ? terrain(tiles[y * w + x]) : undefined;
}

/** 给格子或色块涂上地形：有地块图用图，否则用颜色＋符号。可以重复调用 */
export function paintTerrain(el, t, x = 0, y = 0, at = () => undefined) {
    const pixel = tilesOn && isTile(t.tile);
    el.style.backgroundColor = t.color;
    el.style.color = contrast(t.color);
    el.classList[pixel ? 'add' : 'remove']('has-tile');
    if (pixel) {
        // 底图在最下层，上面叠邻格换过来的像素；家具是透明底，最下面再垫一层地板
        const base = tileBase(t, x, y, at);
        const layers = [...tileBlends(t, x, y, at).map(b => [edgeUrl(b.ground), 4, b.side]), [tileUrl(t.tile), TILES[t.tile].frames, tileFrame(t, x, y, at)], ...(base ? [[tileUrl(base), TILES[base].frames, tileFrame({ tile: base }, x, y, at)]] : [])];
        el.style.setProperty?.('--tile', layers.map(([url]) => `url("${url}")`).join(', '));
        el.style.setProperty?.('--tile-size', layers.map(([, n]) => `${n * 100}% 100%`).join(', '));
        el.style.setProperty?.('--tile-pos', layers.map(([, n, i]) => `${i * 100 / (n - 1)}% 0`).join(', '));
    }
    el.querySelector?.('.tsrpg-sym')?.remove();
    if (!pixel && t.symbol) el.prepend(h('span.tsrpg-sym', t.symbol));
    return el;
}

/** 列表里的地形小图 */
export const terrainSwatch = t => paintTerrain(h('span.tsrpg-swatch'), t, 0, 0, () => ({}));

/**
 * 渲染棋盘
 * @param {object} o
 * @param {number} o.w
 * @param {number} o.h
 * @param {string[]} o.tiles
 * @param {(id:string)=>object} o.terrain
 * @param {object[]} o.units {x,y,icon,color,side,hp,maxHp,acted,uid,name}
 * @param {Map<string,string[]>} [o.marks] "x,y" -> class 列表
 * @param {number} o.cell
 * @param {(x:number,y:number,e:MouseEvent)=>void} [o.onCell]
 * @param {(x:number,y:number,e:MouseEvent)=>void} [o.onHover]
 * @param {(x:number,y:number,e:MouseEvent)=>void} [o.onContext]
 * @param {()=>void} [o.onLeave] 鼠标离开棋盘
 * @param {string} [o.selected] 选中单位 uid
 * @param {Map<string,number>} [o.preview] 预计 HP（uid -> 结算后 HP），在棋子血条上闪烁显示损失
 */
/** 开战前的地图标记：增援点、目标区域、潜入战的警戒范围；looks 是各个放置单位的朝向 */
export function previewMarks(map, units, terrains) {
    const marks = new Map(), add = (x, y, cls) => marks.set(`${x},${y}`, [...(marks.get(`${x},${y}`) || []), cls]);
    for (const w of map.reinforcements || []) add(w.x, w.y, 'm-spawn');
    if (usesZone(map.mission)) for (const p of map.zone || []) add(p.x, p.y, 'm-zone');
    if (map.mission?.type !== 'stealth') return { marks, looks: [] };
    const b = createBattle(map, units, terrains);
    watchMarks(b).forEach(m => add(...m));
    return { marks, looks: b.units.map(u => u.look) };
}

export function renderBoard(o) {
    const grid = h(`div.tsrpg-board${tilesOn ? '.pixel' : ''}`, {
        style: { gridTemplateColumns: `repeat(${o.w}, ${o.cell}px)`, gridAutoRows: `${o.cell}px`, '--cell': `${o.cell}px` },
    });
    const byPos = new Map((o.units || []).map(u => [`${u.x},${u.y}`, u]));
    for (const effect of o.effects || []) {
        if (effect.cls !== 'm-acting' && effect.cls !== 'm-lunge') continue;
        const actor = (o.units || []).find(u => u.uid === effect.uid);
        if (actor) byPos.set(`${actor.x},${actor.y}`, actor);
    }
    const at = terrainAt(o);
    for (let y = 0; y < o.h; y++) {
        for (let x = 0; x < o.w; x++) {
            const t = o.terrain(o.tiles[y * o.w + x]);
            const key = `${x},${y}`;
            const cell = h('div.tsrpg-cell', {
                'data-x': x, 'data-y': y,
                title: `(${x + 1},${y + 1}) ${t.name}${Number(t.enterDamage) || Number(t.enterDamagePct) ? ` · 落脚伤害 ${Number(t.enterDamage) || 0} + ${Number(t.enterDamagePct) || 0}%最大HP` : ''}${Number(t.turnDamage) || Number(t.turnDamagePct) ? ` · 回合伤害 ${Number(t.turnDamage) || 0} + ${Number(t.turnDamagePct) || 0}%最大HP` : ''}${terrainEffectSummary(t) ? ` · 落脚效果 ${terrainEffectSummary(t)}` : ''}`,
            });
            paintTerrain(cell, t, x, y, at);
            for (const m of o.marks?.get(key) || []) cell.classList.add(m);
            if (o.area?.some(([ax, ay]) => ax === x && ay === y)) cell.classList.add('m-area');
            let drainFrom = null;
            for (const effect of o.effects || []) {
                if (effect.x !== x || effect.y !== y) continue;
                if (effect.cls) cell.classList.add(effect.cls);
                if (effect.ko) cell.classList.add('m-ko');
                if (effect.lx != null) { cell.style.setProperty?.('--lx', effect.lx); cell.style.setProperty?.('--ly', effect.ly); }
                if (effect.hpFrom != null) drainFrom = effect.hpFrom;
                if (effect.text) cell.append(h(`span.tsrpg-damage-number.${numberKind(effect.text)}`, effect.text));
            }
            const u = byPos.get(key);
            if (u) cell.append(renderToken(u, u.uid && u.uid === o.selected, { drainFrom, previewHp: o.preview?.get(u.uid) }));
            grid.append(cell);
        }
    }
    const pick = (e) => {
        const c = e.target.closest('.tsrpg-cell');
        return c ? [Number(c.dataset.x), Number(c.dataset.y)] : null;
    };
    if (o.onCell) grid.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        const p = pick(e); if (p) o.onCell(p[0], p[1], e);
    });
    if (o.onHover) grid.addEventListener('mouseover', e => {
        const p = pick(e); if (p) o.onHover(p[0], p[1], e);
    });
    if (o.onLeave) grid.addEventListener('mouseleave', () => o.onLeave());
    if (o.onContext) grid.addEventListener('contextmenu', e => {
        const p = pick(e); if (p) { e.preventDefault(); o.onContext(p[0], p[1], e); }
    });
    return grid;
}

/** 伤害数字的样式：伤害 / 回复 / 未命中 / 其他 */
function numberKind(text) {
    return text.startsWith('+') ? 'heal' : text.startsWith('−') ? 'dmg' : text === 'MISS' ? 'miss' : 'info';
}

const hpPct = (u, hp) => `${Math.max(0, Math.min(100, (hp / Math.max(1, u.maxHp)) * 100))}%`;

/** 临时HP画在血条 HP 之后；超出最大HP的部分从左端叠在 HP 上面 */
export function tempSegments(u, cls = 'temp') {
    const temp = u.hp > 0 ? tempHp(u) : 0;
    if (!temp) return [];
    const max = Math.max(1, u.maxHp), room = Math.max(0, max - u.hp), over = Math.min(max, temp - room);
    return [
        room > 0 ? h(`div.${cls}`, { style: { left: hpPct(u, u.hp), width: hpPct(u, Math.min(temp, room)) } }) : null,
        over > 0 ? h(`div.${cls}.over`, { style: { left: '0%', width: hpPct(u, over) } }) : null,
    ].filter(Boolean);
}

/**
 * @param {{drainFrom?: number|null, previewHp?: number}} [fx]
 *   drainFrom：回放时扣血前的 HP，血条显示掉血动画；previewHp：预计结算后的 HP，闪烁显示将损失的部分
 */
export function renderToken(u, selected = false, fx = {}) {
    const color = u.color || SIDE_COLORS[u.side] || '#666';
    const el = h(`div.tsrpg-token.side-${u.side}`, {
        'data-uid': u.uid || '',
        style: { background: color, color: contrast(color) },
        title: u.name + (u.maxHp ? ` HP ${u.hp}/${u.maxHp}${tempHp(u) && u.hp > 0 ? ` + 临时HP ${tempHp(u)}` : ''}` : ''),
    }, h('span.tsrpg-token-icon', u.icon || (u.name || '?').slice(0, 1)), facesOn ? portraitImg(u, 'face') : null);
    if (u.maxHp) {
        const bar = h('div.tsrpg-hpbar', h('div.fill', { style: { width: hpPct(u, u.hp) } }), ...tempSegments(u));
        const from = fx.drainFrom;
        if (from != null && from > u.hp) bar.append(h('div.trail', { style: { left: hpPct(u, u.hp), width: hpPct(u, from - u.hp) } }));
        if (from != null && from < u.hp) bar.append(h('div.gain', { style: { left: hpPct(u, from), width: hpPct(u, u.hp - from) } }));
        el.append(bar);
        setTokenPreview(el, u, fx.previewHp);
    }
    if (u.kind === 'object' || u.object) el.classList.add('object');
    if (u.ghost) el.classList.add('ghost');
    if (u.keyTarget) el.append(h('span.tsrpg-key', { title: '关键目标' }, '★'));
    if (u.look) el.append(h(`span.tsrpg-look.${u.look}`, { title: '朝向：只看得见面前 3 格宽的范围' }));
    if (u.badge) el.append(h('span.tsrpg-lv', { title: `等级 ${u.badge}` }, String(u.badge)));
    const st = u.statuses || [];
    if (st.length) {
        const icons = [];
        if (st.some(x => x.type === 'taunt')) icons.push(h('i.fa-solid.fa-bullhorn', { title: '嘲讽' }));
        if (st.some(x => x.type === 'stun')) icons.push(h('i.fa-solid.fa-face-dizzy', { title: '眩晕' }));
        if (st.some(x => x.type === 'poison')) icons.push(h('i.fa-solid.fa-skull-crossbones', { title: '中毒' }));
        if (st.some(x => x.type === 'seal_defend' || x.type === 'seal_counter')) icons.push(h('i.fa-solid.fa-lock', { title: st.filter(x => x.type.startsWith('seal_')).map(x => x.type === 'seal_defend' ? '封印防御' : '封印反击').join('、') }));
        if (st.some(x => x.type === 'break')) icons.push(h('i.fa-solid.fa-burst', { title: '破防：不能反击' }));
        if (st.some(x => /_up$|regen|temp_hp/.test(x.type))) icons.push(h('span.up', '▲'));
        if (st.some(x => /_down$/.test(x.type))) icons.push(h('span.down', '▼'));
        el.append(h('span.tsrpg-status', icons));
    }
    if (u.acted) el.classList.add('acted');
    if (selected) el.classList.add('selected');
    return el;
}

/** 在棋子血条上标出预计损失 / 回复（闪烁）；hp 为 null 时清除。预计被击败的棋子会发出红光 */
export function setTokenPreview(token, u, hp) {
    const bar = token.querySelector?.('.tsrpg-hpbar') ?? token.children?.find?.(c => c.classes?.has('tsrpg-hpbar'));
    bar?.querySelectorAll?.('.ghost').forEach(g => g.remove());
    token.classList.remove('preview-ko');
    if (!bar || hp == null || hp === u.hp) return;
    const next = Math.max(0, Math.min(u.maxHp, hp));
    const lo = Math.min(next, u.hp), hi = Math.max(next, u.hp);
    bar.append(h(`div.ghost.${next < u.hp ? 'loss' : 'gain'}`, { style: { left: hpPct(u, lo), width: hpPct(u, hi - lo) } }));
    if (next <= 0) token.classList.add('preview-ko');
}
