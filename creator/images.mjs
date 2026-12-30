// 立绘文件：设计里写相对路径，写卡时内嵌；还原设计时导出成文件。
import { readFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { isImageUrl } from '../src/portraits.js';

const WARN = 300 * 1024, MAX = 2 * 1024 * 1024;
const kb = n => `${Math.round(n / 1024)} KB`;

/** 按文件头判断格式，不相信扩展名 */
function mimeOf(buf) {
    const at = (i, s) => buf.toString('latin1', i, i + s.length) === s;
    if (at(1, 'PNG')) return 'png';
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpeg';
    if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
    if (at(0, 'GIF8')) return 'gif';
    return at(4, 'ftypavif') ? 'avif' : '';
}

/** 把设计里的本地立绘与头像换成内嵌图片（返回副本）；路径相对于设计文件 */
export function embedPortraits(raw, file) {
    const design = structuredClone(raw), errors = [], hints = [];
    for (const u of Array.isArray(design?.units) ? design.units : []) for (const key of ['portrait', 'avatar']) {
        const v = typeof u?.[key] === 'string' ? u[key].trim() : '';
        if (!v || ['none', 'user', 'char'].includes(v) || isImageUrl(v) && !v.startsWith('/') && !v.startsWith('user/')) continue;
        const at = `units[${u.name}].${key}`;
        delete u[key];
        let buf;
        try { buf = readFileSync(resolve(dirname(file), v)); } catch { errors.push(`${at}：找不到图片「${v}」（路径相对于设计文件）`); continue; }
        const mime = mimeOf(buf);
        if (!mime) errors.push(`${at}：「${v}」不是 PNG / JPEG / WebP / GIF / AVIF 图片`);
        else if (buf.length > MAX) errors.push(`${at}：「${v}」有 ${kb(buf.length)}，请先缩小到 384×576 左右（上限 ${kb(MAX)}）`);
        else {
            if (buf.length > WARN) hints.push(`${at}：「${v}」有 ${kb(buf.length)}，会让角色卡变大；缩小到 384×576 的 WebP / JPEG 通常只要几十 KB`);
            u[key] = `data:image/${mime};base64,${buf.toString('base64')}`;
        }
    }
    return { design, errors, hints };
}

/** 把内嵌立绘与头像拆成文件：直接把设计里的地址改成相对路径，返回要写的 [相对路径, 内容] */
export function extractPortraits(design, out) {
    const dir = `${out.replace(/^.*[\\/]/, '').slice(0, -extname(out).length || undefined)}-images`, used = new Set();
    return design.units.flatMap(u => ['portrait', 'avatar'].map(key => [u, key])).flatMap(([u, key]) => {
        const m = /^data:image\/(\w+);base64,(.+)$/s.exec(u[key] || '');
        if (!m) return [];
        const base = `${u.name.replace(/[\\/:*?"<>|.\s]+/g, '_') || 'unit'}${key === 'avatar' ? '-avatar' : ''}`;
        let name = base;
        for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
        used.add(name);
        u[key] = `${dir}/${name}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
        return [[u[key], Buffer.from(m[2], 'base64')]];
    });
}
