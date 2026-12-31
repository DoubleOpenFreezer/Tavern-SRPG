import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { THEMES, themeId, applyTheme } from '../src/ui/theme.js';
import { defaultSettings } from '../src/defaults.js';

const element = () => {
    const set = new Set();
    return { set, classList: { toggle: (c, on) => (on ? set.add(c) : set.delete(c)) } };
};

test('外观：默认跟随酒馆，样式只加载一次，切回默认后清除', () => {
    const links = [], before = globalThis.document;
    globalThis.document = { createElement: () => ({}), getElementById: id => links.find(l => l.id === id) || null, head: { append: l => links.push(l) } };
    try {
        const panel = element(), fab = element();
        applyTheme(defaultSettings().ui.theme, panel, fab);
        assert.equal(links.length, 0); assert.equal(panel.set.size, 0);
        applyTheme('fantasy', panel, fab); applyTheme('fantasy', panel, fab, null);
        assert.equal(links.length, 1);
        assert.ok(panel.set.has('theme-fantasy') && fab.set.has('theme-fantasy'));
        applyTheme('来自新版本', panel, fab);
        assert.equal(panel.set.size + fab.set.size, 0);
        assert.equal(themeId('toString'), 'default');
    } finally { globalThis.document = before; }
});

test('外观引用的样式和图片都存在', () => {
    for (const { css } of Object.values(THEMES).filter(t => t.css)) {
        const file = new URL(css, new URL('../src/ui/theme.js', import.meta.url)), images = [...readFileSync(file, 'utf8').matchAll(/url\("([^"]+)"\)/g)];
        assert.ok(images.length);
        for (const [, url] of images) assert.ok(existsSync(new URL(url, file)), url);
    }
});
