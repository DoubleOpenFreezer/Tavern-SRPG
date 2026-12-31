// 角色卡附带的资料卡：判断该自动启用、询问还是什么都不做（纯逻辑，便于测试）
import { PROFILE_KEYS } from './defaults.js';
import { PROFILE_FORMAT, getProfile } from './profiles.js';
import { comparablePortrait } from './portraits.js';

/** 角色卡扩展数据里的资料卡；没有或格式不对时为 null */
export function embeddedProfile(ext) {
    const p = ext?.format === PROFILE_FORMAT ? ext.profile : null;
    return p && typeof p === 'object' && Array.isArray(p.units) && Array.isArray(p.maps) ? p : null;
}

/** 两张资料卡的内容是否相同（忽略 id、时间、道具数量，以及同一张图片的不同存放方式） */
export function sameContent(a, b) {
    const pick = p => JSON.stringify([p.name, p.desc, ...PROFILE_KEYS.map(k => k === 'units'
        ? (p.units || []).map(({ portrait, avatar, face, pose, looks, ...u }) => [{ ...u, ...(u.skills ? { skills: u.skills.map(({ early, ...s }) => s) } : {}) }, comparablePortrait(portrait), comparablePortrait(avatar), face || null, pose || null,
            ...(looks ? [looks.map(l => ({ ...l, portrait: comparablePortrait(l.portrait), avatar: comparablePortrait(l.avatar) }))] : [])])
        : k === 'items' ? (p.items || []).map(({ left, extra, ...i }) => i) : p[k]), !!p.ordered]);
    return pick(a) === pick(b);
}

/** 附带内容的指纹：处理过的版本不再重复询问 */
export function embedStamp(p) {
    // 旧角色卡没有道具与变量字段：不计入指纹，否则更新扩展后会把处理过的版本当成新版本再问一次
    const text = JSON.stringify([p.id, p.name, p.desc, ...PROFILE_KEYS.filter(k => !['items', 'gauges'].includes(k) || p[k]).map(k => p[k]), ...(p.ordered ? ['ordered'] : [])]);
    let a = 0x811c9dc5, b = 5381;
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b, 33) ^ c; }
    return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

/** 本地的同一张资料卡：先按 id，再按名称 */
export function localMatch(settings, emb) {
    const name = String(emb.name || '').trim();
    return getProfile(settings, emb.id) || (name && settings.profiles.find(p => p.name.trim() === name)) || null;
}

/**
 * 打开聊天时如何处理附带的资料卡
 * @param {object} emb 已补齐字段的附带资料卡
 * @param {string} stamp 原始内容的指纹
 * @returns {{action:'none'|'record'|'import'|'bind'|'ask'|'notice', local?:object}}
 *   record：只记下已处理；import：导入并启用；bind：启用内容相同的本地资料卡；ask：同名但内容不同，询问；notice：已绑定别的资料卡，只提示
 */
export function planEmbed(settings, key, emb, stamp) {
    const seen = settings.embeds?.[key];
    if (seen === stamp) return { action: 'none' };
    const bound = getProfile(settings, settings.bindings?.[key]);
    const local = localMatch(settings, emb);
    if (bound) {
        // 更新扩展前就绑定好的，视为用户已经处理过
        if (!seen || (local === bound && sameContent(bound, emb))) return { action: 'record' };
        return local === bound ? { action: 'ask', local } : { action: 'notice' };
    }
    if (!local) return { action: 'import' };
    return sameContent(local, emb) ? { action: 'bind', local } : { action: 'ask', local };
}
