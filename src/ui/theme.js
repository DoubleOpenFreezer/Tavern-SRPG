// 界面外观：每套外观是 themes/ 下的一个 CSS 文件，选用时才加载；图片在 assets/ui/
export const THEMES = {
    default: { name: '跟随酒馆主题' },
    fantasy: { name: '奇幻 · 王家秘典', css: '../../themes/fantasy.css' },
};

/** 不认识的外观（例如来自更新版本的设置）按默认处理 */
export const themeId = id => (Object.hasOwn(THEMES, id) ? id : 'default');

/** 给面板和悬浮按钮换上外观；聊天消息不受影响 */
export function applyTheme(id, ...elements) {
    const current = themeId(id), { css } = THEMES[current];
    if (css && !document.getElementById(`tsrpg-theme-${current}`)) {
        const link = document.createElement('link');
        link.id = `tsrpg-theme-${current}`;
        link.rel = 'stylesheet';
        link.href = new URL(css, import.meta.url).href;
        document.head.append(link);
    }
    for (const el of elements) for (const t of Object.keys(THEMES)) el?.classList.toggle(`theme-${t}`, t === current && t !== 'default');
}
