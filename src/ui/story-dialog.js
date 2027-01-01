// 剧情对话框：逐句显示台词与旁白，点击、回车或空格继续，Esc 跳过这一段
import * as ST from '../st.js';
import { h, button, portraitImg } from './dom.js';

/** 显示一条 story 事件；读完、跳过或战场已经更换时结束 */
export function storyDialog(app, battle, story) {
    const parts = story.parts.filter(p => !p.note), ui = app.bs;
    if (!parts.length || !app.panel) return Promise.resolve();
    return new Promise(resolve => {
        let i = 0;
        const close = () => {
            clearInterval(watch); overlay.remove();
            if (ui.cancelReaction === close) ui.cancelReaction = null;
            resolve();
        };
        const next = () => { if (++i >= parts.length) close(); else draw(); };
        const box = h('div.tsrpg-story-box');
        const overlay = h('div.tsrpg-overlay.tsrpg-story', {
            tabindex: '-1', role: 'dialog', 'aria-modal': 'true', 'aria-label': story.title || '剧情',
            onclick: next,
            onkeydown: e => {
                if (!['Enter', ' ', 'Escape'].includes(e.key)) return;
                e.preventDefault(); e.stopPropagation();
                if (e.key === 'Escape') close(); else next();
            },
        }, box);
        const draw = () => {
            const { who, text } = parts[i];
            // 带上现在的 HP 和变量，战损差分在对话里也一样显示
            const now = who && battle.units?.find(u => u.defId === who.defId && u.name === who.name);
            const art = who && portraitImg(now ? { ...who, hp: now.hp, maxHp: now.maxHp, gauges: now.gauges } : who, 'stand');
            box.replaceChildren(...[
                art ? h('div.tsrpg-story-art', art) : null,
                h(`div.tsrpg-story-text${who ? `.side-${who.side}` : '.narrate'}`, { 'aria-live': 'polite' },
                    who ? h('b', who.name) : null,
                    h('p', ST.substitute(text)),
                    h('div.tsrpg-story-foot', story.title ? h('span', story.title) : null, h('div.tsrpg-spacer'), h('span', `${i + 1}/${parts.length} · 点击继续`),
                        parts.length > 1 ? button('跳过', e => { e?.stopPropagation(); close(); }, { cls: 'ghost', title: '跳过这一段对话' }) : null)),
            ].filter(Boolean));
        };
        // 切换聊天或战场后不再等待
        const watch = setInterval(() => { if (ST.getBattle() !== battle || app.bs !== ui) close(); }, 500);
        ui.cancelReaction = close;
        draw();
        app.panel.append(overlay);
        overlay.focus();
    });
}
