import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSettings, sampleProfile, MODULE_NAME } from './helpers/small.mjs';
import { embedStamp } from '../src/embed.js';
import { checkEmbed, ownerRenamed, ownerDeleted } from '../src/ui/embed-flow.js';
import * as ST from '../src/st.js';

const node = () => ({ append() {}, setAttribute() {}, addEventListener() {}, classList: { add() {} }, style: {} });
function setup(t, { answer, name = '雾港', id = 'profile_card' } = {}) {
    const settings = defaultSettings();
    const card = { ...structuredClone(sampleProfile()), id, name };
    const asked = [];
    const context = {
        chatId: 'a', characterId: 0, chatMetadata: {}, chat: [], POPUP_TYPE: { CONFIRM: 2 },
        characters: [{ name: 'Alice', avatar: 'alice.png', data: { extensions: { [MODULE_NAME]: { format: 'tavern-srpg-profile', version: 1, profile: card } } } }, { name: 'Bob', avatar: 'bob.png' }],
        extensionSettings: { [MODULE_NAME]: settings }, saveSettingsDebounced() {},
        async callGenericPopup(...args) { asked.push(args); return typeof answer === 'function' ? answer(context) : answer; },
    };
    for (const [key, value] of Object.entries({ SillyTavern: { getContext: () => context }, document: { createElement: node, createTextNode: node }, Node: class {} })) {
        const old = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else delete globalThis[key]; });
    }
    const app = { settings, save() {}, render() {}, chatChanged: 0, onChatChanged() { this.chatChanged++; } };
    return { app, settings, context, card, asked, key: 'char:alice.png' };
}

test('没有同名资料卡：导入并绑定，不询问；解绑后不再自动启用', async t => {
    const { app, settings, asked, key } = setup(t);
    assert.equal(await checkEmbed(app), true);
    assert.equal(settings.bindings[key], 'profile_card');
    assert.ok(ST.isEnabledForChat());
    assert.equal(settings.profiles.length, 2);
    assert.equal(await checkEmbed(app), false);
    delete settings.bindings[key];
    assert.equal(await checkEmbed(app), false);
    assert.equal(ST.isEnabledForChat(), false);
    assert.equal(asked.length, 0);
});

test('同名但 id 不同：覆盖时保留本地 id 和其他角色的绑定', async t => {
    const { app, settings, card, asked, key } = setup(t, { answer: 1 });
    settings.profiles.push({ ...structuredClone(sampleProfile()), id: 'mine', name: '雾港' });
    settings.bindings['char:bob.png'] = 'mine';
    card.units[0].hp = 99;
    assert.equal(await checkEmbed(app), true);
    assert.equal(asked.length, 1);
    assert.equal(settings.bindings[key], 'mine');
    assert.equal(settings.bindings['char:bob.png'], 'mine');
    assert.equal(settings.profiles.length, 2);
    assert.equal(settings.profiles[1].units[0].hp, 99);
});

test('同名时保留本地 / 作为副本导入 / 关闭询问', async t => {
    for (const [answer, count, hp] of [[0, 2, 32], [2, 3, 99]]) {
        const { app, settings, card, key } = setup(t, { answer, id: 'mine' });
        settings.profiles.push({ ...structuredClone(sampleProfile()), id: 'mine', name: '雾港' });
        card.units[0].hp = 99;
        assert.equal(await checkEmbed(app), true);
        assert.equal(settings.profiles.length, count);
        assert.equal(settings.profiles.find(p => p.id === settings.bindings[key]).units[0].hp, hp);
        assert.equal(settings.profiles[1].units[0].hp, 32, '本地版本不变');
        assert.equal(await checkEmbed(app), false);
    }
    const { app, settings, card, asked, key } = setup(t, { answer: null, id: 'mine' });
    settings.profiles.push({ ...structuredClone(sampleProfile()), id: 'mine', name: '雾港' });
    card.units[0].hp = 99;
    assert.equal(await checkEmbed(app), false);
    assert.equal(settings.bindings[key], undefined);
    await checkEmbed(app);
    assert.equal(asked.length, 2, '关闭后下次打开再问');
});

test('内容相同直接启用本地；已有绑定不打扰，角色卡更新后才询问', async t => {
    const { app, settings, card, asked, key } = setup(t, { answer: 1 });
    settings.profiles.push(ST.normalizeProfile(structuredClone(card)));
    await checkEmbed(app);
    assert.equal(settings.bindings[key], 'profile_card');
    assert.equal(settings.profiles.length, 2);
    delete settings.embeds[key]; // 旧版本留下的绑定
    card.units[0].hp = 50;
    assert.equal(await checkEmbed(app), false);
    assert.equal(asked.length, 0);
    card.units[0].hp = 60;
    assert.equal(await checkEmbed(app), true);
    assert.equal(asked.length, 1);
    assert.equal(settings.profiles[1].units[0].hp, 60);
    settings.bindings[key] = settings.profiles[0].id; // 改绑别的资料卡
    card.units[0].hp = 70;
    assert.equal(await checkEmbed(app), false);
    assert.equal(asked.length, 1);
    assert.equal(settings.bindings[key], settings.profiles[0].id);
});

test('询问期间切换角色：结果作废；群组和没有打开聊天时不处理', async t => {
    const { app, settings, card, context } = setup(t, { id: 'mine', answer: c => { c.characterId = 1; return 1; } });
    settings.profiles.push({ ...structuredClone(sampleProfile()), id: 'mine', name: '雾港' });
    card.units[0].hp = 99;
    assert.equal(await checkEmbed(app), false);
    await null;
    assert.equal(app.chatChanged, 1);
    assert.deepEqual(settings.bindings, {});
    assert.equal(settings.profiles[1].units[0].hp, 32);
    context.characterId = 0; context.groupId = 'g';
    assert.equal(await checkEmbed(app), false);
});

test('角色改名时绑定跟随；删除后重新导入会再次判断', async t => {
    const { app, settings, card, key } = setup(t);
    await checkEmbed(app);
    ownerRenamed(app, 'alice.png', 'alicia.png');
    assert.deepEqual(settings.bindings, { 'char:alicia.png': 'profile_card' });
    assert.equal(settings.embeds['char:alicia.png'], embedStamp(card));
    ownerDeleted(app, 'alicia.png');
    assert.deepEqual([settings.bindings, settings.embeds], [{}, {}]);
    assert.equal(await checkEmbed(app), true);
    assert.equal(settings.bindings[key], 'profile_card');
    assert.equal(settings.profiles.length, 2, '沿用已有的资料卡');
});
