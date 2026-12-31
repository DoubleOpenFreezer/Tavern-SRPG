// 角色卡附带的资料卡：打开聊天时自动启用，同名时询问
import { h, toast } from './dom.js';
import { embeddedProfile, embedStamp, planEmbed, localMatch, sameContent } from '../embed.js';
import { addProfiles, boundOwners, profileStats } from '../profiles.js';
import { adoptImages } from './images.js';
import * as ST from '../st.js';

/** 导入后在后台把内嵌的立绘存成本机文件 */
export function storeImported(app, profiles) {
    return adoptImages(profiles).then(changed => { if (changed) { app.save(); app.render(); } });
}

/** 记下角色卡里的这个版本已经处理过 */
export function markEmbed(app, key, profile) {
    const s = app.settings;
    s.embeds ||= {};
    if (profile) s.embeds[key] = embedStamp(profile);
    else delete s.embeds[key];
}

/** @returns {Promise<'replace'|'keep'|'copy'|null>} */
async function askConflict(app, owner, emb, local) {
    const others = boundOwners(app.settings, local.id).filter(k => k !== owner.key).map(k => ST.ownerName(k)).filter(Boolean);
    const battle = ST.ctx().chatMetadata?.tavern_srpg?.active;
    const lines = [
        `角色卡：${profileStats({ units: emb.units, maps: emb.maps, terrains: emb.terrains })}`,
        `本地：${profileStats(local)}`,
        '覆盖后，本地版本里的修改和角色成长（等级、经验）和通过记录会被角色卡的内容取代，无法撤销。',
        others.length ? `这张资料卡也绑定了：${others.join('、')}，覆盖会同时影响他们。` : '',
        battle ? '进行中的战斗保留原来的单位数值。' : '',
    ].filter(Boolean);
    const title = `「${owner.name}」附带战棋资料卡「${emb.name}」，本地已有${local.name === emb.name ? '同名' : `同一张（${local.name}）`}的资料卡，要覆盖吗？`;
    return ST.choicePopup(h('div', h('h3', title), lines.map(l => h('p', l))), `${title}\n\n${lines.join('\n')}`,
        [['replace', '覆盖'], ['keep', '保留本地版本'], ['copy', '作为副本导入']]);
}

function enable(app, owner, emb, stamp, mode, local) {
    const s = app.settings;
    let profile = local;
    if (mode === 'replace') [profile] = addProfiles(s, [{ ...emb, id: local.id, wardrobe: local.wardrobe }], { replace: true, normalize: ST.normalizeProfile });
    else if (mode !== 'keep') [profile] = addProfiles(s, [emb], { normalize: ST.normalizeProfile });
    s.bindings[owner.key] = profile.id;
    s.embeds ||= {};
    s.embeds[owner.key] = stamp;
    app.save();
    if (mode !== 'keep') storeImported(app, [profile]);
    return profile;
}

/**
 * 检查当前角色卡附带的资料卡
 * @param {{manual?:boolean}} opt manual：用户点了「从角色卡导入」，忽略“已处理”的记录
 * @returns {Promise<boolean>} 绑定或内容是否有变化
 */
export async function checkEmbed(app, { manual = false } = {}) {
    const owner = ST.currentOwner();
    const raw = owner?.kind === 'char' && ST.hasChat() ? embeddedProfile(ST.readCardExtension(owner.character)) : null;
    if (!raw) return false;
    const s = app.settings, stamp = embedStamp(raw);
    if (!manual && s.embeds?.[owner.key] === stamp) return false;
    const { wardrobe, ...shared } = structuredClone(raw); // 皮肤是玩家自己的，不接受角色卡带来的
    const emb = ST.normalizeProfile(shared);
    let { action, local } = planEmbed(s, owner.key, emb, stamp);
    if (manual) {
        local = localMatch(s, emb);
        action = !local ? 'import' : sameContent(local, emb) ? 'bind' : 'ask';
    }
    if (action === 'none') return false;
    if (action === 'record' || action === 'notice') {
        markEmbed(app, owner.key, raw);
        app.save();
        if (action === 'notice') toast('info', `角色卡附带了新的战棋资料卡「${emb.name}」，当前仍使用已绑定的资料卡。需要时可在「资料卡」页从角色卡导入。`);
        return false;
    }
    let mode = action === 'import' ? 'import' : 'keep';
    if (action === 'ask') {
        if (app.embedAsking) return false;
        app.embedAsking = true;
        try { mode = await askConflict(app, owner, emb, local); } finally { app.embedAsking = false; }
        const now = ST.currentOwner();
        if (now?.key !== owner.key) { queueMicrotask(() => app.onChatChanged()); return false; } // 询问期间切换了角色：结果作废，检查新的角色
        if (!mode) return false; // 关闭了询问：不记录，下次打开再问
        if (!s.profiles.includes(local)) mode = 'import'; // 询问期间本地资料卡被删除
    }
    const profile = enable(app, owner, emb, stamp, mode, local);
    const units = mode === 'replace' ? '已用角色卡的版本覆盖并启用' : mode === 'keep' ? '已启用本地的' : '已导入并启用';
    toast('success', `${units}战棋资料卡「${profile.name}」`);
    return true;
}

/** 角色改名后头像文件名会变：绑定跟着走 */
export function ownerRenamed(app, from, to) {
    const s = app.settings;
    for (const map of [s.bindings, s.embeds]) if (map && `char:${from}` in map) { map[`char:${to}`] = map[`char:${from}`]; delete map[`char:${from}`]; }
    app.save();
}

/** 角色删除后清掉绑定：以后导入同名角色卡时重新判断。资料卡本身保留 */
export function ownerDeleted(app, avatar) {
    const s = app.settings, key = `char:${avatar}`;
    if (!(key in s.bindings) && !(key in (s.embeds || {}))) return;
    delete s.bindings[key];
    if (s.embeds) delete s.embeds[key];
    app.save();
}
