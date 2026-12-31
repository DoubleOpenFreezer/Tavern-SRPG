// 战场地图的缩放与拖动：滚轮、按钮、双指缩放；棋盘比窗口大时可以拖着看。
// 直接改格子大小，不重新渲染；倍数和位置记在 ui.zoom / ui.scroll，重新渲染后恢复。

export const ZOOM_MAX = 4;
const STEP = 1.2, DRAG = 6;
export const cleanZoom = v => { const z = Math.min(ZOOM_MAX, Math.max(1, Number(v) || 1)); return z < 1.02 ? 1 : z; };
/** 放大后的格子大小；fit 是刚好放进窗口的大小 */
export const zoomedCell = (fit, zoom) => Math.round(fit * cleanZoom(zoom));

const canPan = el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;

/**
 * @param {object} o ui：战场状态；wrap：滚动容器；board：棋盘；w：列数；fit：适合窗口的格子大小；
 *   small：小窗与手机（滚轮留给页面滚动，按住 Ctrl 才缩放）；label：显示倍数的按钮；
 *   anchor()：按钮缩放时对准的格子；onTap(x, y)：没有拖动的点击；relayout()：大小或位置变化后重排浮动面板
 */
export function boardZoom({ ui, wrap, board, w, fit, small, label, anchor, onTap, relayout }) {
    let queued = false;
    const later = () => {
        if (queued) return;
        queued = true;
        globalThis.requestAnimationFrame?.(() => { queued = false; if (wrap.isConnected) relayout(); });
    };
    const show = () => {
        if (label) label.textContent = `${Math.round(cleanZoom(ui.zoom) * 100)}%`;
        wrap.classList[cleanZoom(ui.zoom) > 1 ? 'add' : 'remove']('zoomed');
    };
    /** 屏幕上的一点对应棋盘的哪个位置（比例）；一次手势里只取一次，免得边缘留白消失时越缩越偏 */
    const pin = (cx, cy) => { const r = board.getBoundingClientRect(); return [(cx - r.left) / r.width, (cy - r.top) / r.height]; };
    /** 缩放到 z 倍，让棋盘上的 [fx, fy] 停在屏幕的 (cx, cy) */
    const zoomTo = (z, cx, cy, [fx, fy] = pin(cx, cy)) => {
        const next = cleanZoom(z);
        // 小窗：放大后仍占原来的高度，在里面滚动
        if (small && !wrap.style.maxHeight) wrap.style.maxHeight = `${wrap.getBoundingClientRect().height}px`;
        ui.zoom = next;
        const cell = zoomedCell(fit, next);
        Object.assign(board.style, { gridTemplateColumns: `repeat(${w}, ${cell}px)`, gridAutoRows: `${cell}px` });
        board.style.setProperty('--cell', `${cell}px`);
        const now = board.getBoundingClientRect();
        wrap.scrollLeft += now.left + fx * now.width - cx;
        wrap.scrollTop += now.top + fy * now.height - cy;
        show(); keep(); later();
    };
    const keep = () => { ui.scroll = [wrap.scrollLeft, wrap.scrollTop]; };
    const step = k => {
        const v = wrap.getBoundingClientRect(), r = anchor()?.getBoundingClientRect();
        const at = r ? [(r.left + r.right) / 2, (r.top + r.bottom) / 2] : null;
        const [x, y] = at && at[0] > v.left && at[0] < v.right && at[1] > v.top && at[1] < v.bottom ? at : [(v.left + v.right) / 2, (v.top + v.bottom) / 2];
        zoomTo(k ? cleanZoom(ui.zoom) * STEP ** k : 1, x, y);
    };

    wrap.addEventListener('scroll', () => { keep(); later(); });
    let hold = null;
    wrap.addEventListener('wheel', e => {
        if ((small && !e.ctrlKey) || !e.deltaY || e.target.closest('.tsrpg-act-menu')) return;
        e.preventDefault();
        if (!hold || e.timeStamp - hold.t > 700 || Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 3) hold = { x: e.clientX, y: e.clientY, at: pin(e.clientX, e.clientY) };
        hold.t = e.timeStamp;
        const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
        zoomTo(cleanZoom(ui.zoom) * Math.exp(-Math.max(-150, Math.min(150, px)) * (e.ctrlKey && Math.abs(px) < 50 ? 0.01 : 0.0018)), hold.x, hold.y, hold.at);
    }, { passive: false });

    // 拖动：左键（棋盘比窗口大时）或中键。按下先不当作点击，松开时没有移动才算
    wrap.addEventListener('mousedown', e => {
        if ((e.button !== 0 && e.button !== 1) || !canPan(wrap) || !board.contains(e.target)) return;
        const cell = e.target.closest('.tsrpg-cell'), from = { x: e.clientX, y: e.clientY, l: wrap.scrollLeft, t: wrap.scrollTop };
        e.stopPropagation(); e.preventDefault();
        hold = null;
        let moved = false;
        const move = m => {
            const dx = m.clientX - from.x, dy = m.clientY - from.y;
            if (!moved && Math.hypot(dx, dy) < DRAG) return;
            moved = true;
            wrap.classList.add('panning');
            wrap.scrollLeft = from.l - dx; wrap.scrollTop = from.t - dy;
        };
        const up = u => {
            if (u.button !== e.button) return;
            window.removeEventListener('mousemove', move);
            window.removeEventListener('mouseup', up);
            wrap.classList.remove('panning');
            if (!moved && e.button === 0 && cell && board.isConnected) onTap(Number(cell.dataset.x), Number(cell.dataset.y));
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
    }, true);

    // 双指缩放；单指拖动由浏览器滚动
    let pinch = null;
    const spread = t => ({ d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY), x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    wrap.addEventListener('touchstart', e => {
        const s = e.touches.length === 2 ? spread(e.touches) : null;
        pinch = s && { d: s.d, z: cleanZoom(ui.zoom), at: pin(s.x, s.y) };
    }, { passive: true });
    wrap.addEventListener('touchmove', e => {
        if (!pinch || e.touches.length !== 2) return;
        if (e.cancelable) e.preventDefault();
        const s = spread(e.touches);
        zoomTo(pinch.z * s.d / Math.max(1, pinch.d), s.x, s.y, pinch.at); // 两指一起移动时跟着平移
    }, { passive: false });
    wrap.addEventListener('touchend', () => { pinch = null; });

    return {
        step,
        /** 渲染后恢复位置；focus 是要保证看得见的格子（刚选中的单位、回放中行动的单位） */
        restore(focus) {
            show();
            if (!wrap.isConnected) return;
            if (small && cleanZoom(ui.zoom) > 1) wrap.style.maxHeight = `${board.getBoundingClientRect().height * fit / zoomedCell(fit, ui.zoom) + 4}px`;
            if (ui.scroll) [wrap.scrollLeft, wrap.scrollTop] = ui.scroll;
            const r = focus?.getBoundingClientRect();
            if (r && canPan(wrap)) {
                const v = wrap.getBoundingClientRect(), gap = Math.min(r.width, v.width / 4, v.height / 4);
                const shift = (a, b, lo, hi) => a < lo + gap ? a - lo - gap : b > hi - gap ? b - hi + gap : 0;
                wrap.scrollLeft += shift(r.left, r.right, v.left, v.right);
                wrap.scrollTop += shift(r.top, r.bottom, v.top, v.bottom);
            }
            keep();
        },
    };
}
