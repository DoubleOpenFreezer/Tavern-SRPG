#!/usr/bin/env node
// 创作者命令行工具：检查战棋设计，写进角色卡。用法见 srpg-card.mjs help，写法见 SKILL.md
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildFromDesign, designFromProfile, formatGuide, previewMap } from '../src/creator.js';
import { profilePayload, profileStats, profilesFromPayload, PROFILE_FORMAT } from '../src/profiles.js';
import { normalizeProfile } from '../src/st.js';
import { readCard, writeCard, cardPayload, cardEntries } from './card-file.mjs';
import { embedPortraits, extractPortraits } from './images.mjs';

const HELP = `Tavern-SRPG 创作者工具

  node srpg-card.mjs guide                              输出设计 JSON 的格式、规则和可用的预设
  node srpg-card.mjs check <设计.json> [角色卡]         检查设计并预览地图；给出角色卡时同时检查世界书条目
  node srpg-card.mjs embed <设计.json> <角色卡> -o <输出>  检查后写进角色卡（PNG 或 JSON，V2 / V3）
  node srpg-card.mjs build <设计.json> -o <输出.json>   生成资料卡文件，可在扩展的「资料卡」页导入
  node srpg-card.mjs extract <角色卡或资料卡> -o <输出>   还原成设计 JSON（内嵌立绘存成图片文件），用于继续修改
  node srpg-card.mjs remove <角色卡> -o <输出>          移除角色卡里的战棋数据

选项：
  -o <文件>   输出文件
  --force     覆盖已存在的输出文件；直接更新原角色卡时让 -o 与它相同并加上 --force
有错误时不写文件，退出码为 1。`;

const readJson = f => {
    try { return JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (err) { throw new Error(`${f}：${err.message}`); }
};
/** 读设计并内嵌本地立绘，再检查和转换 */
function build(file, opt) {
    const { design, errors, hints } = embedPortraits(readJson(file), file);
    const res = buildFromDesign(design, opt);
    return [design, { ...res, errors: [...errors, ...res.errors], hints: [...hints, ...res.hints] }];
}
const load = f => { try { return readCard(readFileSync(f)); } catch (err) { throw new Error(`${f}：${err.message}`); } };

function report(raw, { profile, errors, hints }) {
    for (const m of profile.maps) console.log(`${previewMap(raw, m.name)}\n`);
    console.log(`「${profile.name}」：${profileStats(profile)}`);
    for (const h of hints) console.log(`提示：${h}`);
    for (const e of errors) console.log(`错误：${e}`);
    console.log(errors.length ? `共 ${errors.length} 个错误，请修改设计后重试；可用的字段、效果和地形见 guide 命令。` : '检查通过。');
    return !errors.length;
}

function main(argv) {
    const args = [], opt = {};
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--force') opt.force = true;
        else if (argv[i] === '-o') { opt.out = argv[++i]; if (!opt.out) throw new Error('-o 后面需要文件名'); }
        else if (argv[i].startsWith('-') && !['-h', '--help'].includes(argv[i])) throw new Error(`未知选项 ${argv[i]}`);
        else args.push(argv[i]);
    }
    const [cmd, a, b] = args;
    if (!cmd || ['help', '-h', '--help'].includes(cmd)) { console.log(HELP); return 0; }
    const need = (...list) => { if (list.some(x => !x)) throw new Error(`参数不完整。\n\n${HELP}`); };
    const save = data => {
        if (existsSync(opt.out) && !opt.force) throw new Error(`${resolve(opt.out)} 已存在；确认要覆盖时加 --force`);
        writeFileSync(opt.out, data);
        console.log(`已写入 ${resolve(opt.out)}`);
    };
    switch (cmd) {
        case 'guide': console.log(formatGuide()); return 0;
        case 'check': {
            need(a);
            return report(...build(a, { entries: b ? cardEntries(load(b)) : null })) ? 0 : 1;
        }
        case 'build': {
            need(a, opt.out);
            const [raw, res] = build(a);
            if (!report(raw, res)) return 1;
            save(`${JSON.stringify(profilePayload(res.profile), null, 2)}\n`);
            return 0;
        }
        case 'embed': {
            need(a, b, opt.out);
            const card = load(b), old = cardPayload(card);
            const [raw, res] = build(a, { entries: cardEntries(card), id: old?.format === PROFILE_FORMAT ? old.profile?.id : undefined });
            if (!report(raw, res)) return 1;
            save(writeCard(readFileSync(b), profilePayload(res.profile)));
            return 0;
        }
        case 'extract': {
            need(a, opt.out);
            const buf = readFileSync(a);
            let data = null;
            if (buf[0] !== 137) data = readJson(a);
            if (!data || data.spec) data = cardPayload(load(a));
            if (!data) throw new Error(`${a} 里没有战棋数据`);
            const design = designFromProfile(normalizeProfile(profilesFromPayload(data)[0]));
            const files = extractPortraits(design, opt.out).map(([f, body]) => [resolve(dirname(opt.out), f), body]);
            const taken = files.find(([f]) => existsSync(f));
            if (taken && !opt.force) throw new Error(`${taken[0]} 已存在；确认要覆盖时加 --force`);
            save(`${JSON.stringify(design, null, 2)}\n`);
            for (const [f, body] of files) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); }
            if (files.length) console.log(`已导出 ${files.length} 张立绘到 ${dirname(files[0][0])}`);
            return 0;
        }
        case 'remove': {
            need(a, opt.out);
            load(a);
            save(writeCard(readFileSync(a), null));
            return 0;
        }
        default: throw new Error(`未知命令 ${cmd}\n\n${HELP}`);
    }
}

try { process.exitCode = main(process.argv.slice(2)); } catch (err) { console.error(`失败：${err.message}`); process.exitCode = 1; }
