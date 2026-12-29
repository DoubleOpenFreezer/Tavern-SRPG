// 读写角色卡文件（SillyTavern V2 / V3 的 PNG 与 JSON），只改动 data.extensions.tavern_srpg。
import { MODULE_NAME } from '../src/defaults.js';

const SIGN = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = buf => { let c = ~0; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };
const isPng = buf => buf.subarray(0, 8).equals(SIGN);

/** 拆成 PNG 数据块；raw 为原样字节 */
function chunks(buf) {
    const out = [];
    for (let i = 8; i < buf.length;) {
        if (i + 12 > buf.length) throw new Error('PNG 文件不完整');
        const end = i + 12 + buf.readUInt32BE(i);
        if (end > buf.length) throw new Error('PNG 文件不完整');
        const type = buf.toString('latin1', i + 4, i + 8), data = buf.subarray(i + 8, end - 4);
        const zero = data.indexOf(0);
        out.push({ type, raw: buf.subarray(i, end), data, key: type === 'tEXt' && zero > 0 ? data.toString('latin1', 0, zero).toLowerCase() : '', zero });
        i = end;
        if (type === 'IEND') break;
    }
    return out;
}

const decode = c => JSON.parse(Buffer.from(c.data.toString('latin1', c.zero + 1), 'base64').toString('utf8'));

function encode(key, card) {
    const body = Buffer.concat([Buffer.from(`tEXt${key}\0`, 'latin1'), Buffer.from(Buffer.from(JSON.stringify(card), 'utf8').toString('base64'), 'latin1')]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(body.length - 4); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
}

function requireV2(card) {
    if (!card?.spec || !card.data || typeof card.data !== 'object') throw new Error('这张角色卡不是 V2 / V3 格式（缺少 spec 或 data）；V1 角色卡导入时会丢掉扩展数据，请先在 SillyTavern 里导出一次或改成 V2');
    return card;
}

/** @returns {object} 角色卡 JSON（与 SillyTavern 一样优先读取 ccv3） */
export function readCard(buf) {
    if (!isPng(buf)) return requireV2(JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')));
    const list = chunks(buf), c = list.find(x => x.key === 'ccv3') || list.find(x => x.key === 'chara');
    if (!c) throw new Error('这张 PNG 里没有角色卡数据；请先用写卡工具或 SillyTavern 生成角色卡');
    return requireV2(decode(c));
}

const withPayload = (card, payload) => {
    requireV2(card);
    const extensions = { ...card.data.extensions };
    if (payload) extensions[MODULE_NAME] = payload; else delete extensions[MODULE_NAME];
    return { ...card, data: { ...card.data, extensions } };
};

/** 写入（payload 为 null 时移除）战棋数据，返回新文件内容；图片和其他角色卡字段原样保留 */
export function writeCard(buf, payload) {
    if (!isPng(buf)) return Buffer.from(`${JSON.stringify(withPayload(readCard(buf), payload), null, 2)}\n`);
    readCard(buf);
    return Buffer.concat([SIGN, ...chunks(buf).map(c => c.key === 'chara' || c.key === 'ccv3' ? encode(c.key, withPayload(decode(c), payload)) : c.raw)]);
}

export const cardPayload = card => card.data.extensions?.[MODULE_NAME] || null;

/** 内嵌世界书的条目；书名和 uid 与 SillyTavern 导入后的一致 */
export function cardEntries(card) {
    const d = card.data, book = d.extensions?.world || d.character_book?.name || `${d.name}'s Lorebook`;
    return (d.character_book?.entries || []).map((e, i) => ({
        book, uid: e.id ?? i, label: e.comment || e.keys?.[0] || `#${e.id ?? i}`, keys: (e.keys || []).filter(Boolean),
    }));
}
