// 地图页的「剧情」部分：触发时机 + 依次发生的效果；地点与位置在地图上点选
import { h, button, select, field, numInput, textInput, textArea, checkbox } from './dom.js';
import { WHEN, DO, SIDE_WORDS, cleanWhen, cleanDo, setScript, scriptProblems, storyEffects, whenText } from '../script.js';
import { EFFECTS, MISSION_NAMES } from '../engine.js';
import { boostFields, newBoost, lockFields, giftFields } from './roles-editor.js';
import { KIT_MODES, skillsOnMap } from '../kit.js';
import { zoneText } from '../zone.js';
import { uid } from '../defaults.js';

const SIDE_NAME = { player: '我方', ally: '友军', enemy: '敌方' };
const types = defs => Object.entries(defs).map(([k, d]) => [k, d.name]);
const WHEN_HELP = {
    start: '开战后立刻发生。', turn: '该回合我方行动开始时发生。',
    down: '选择阵营并把数量设为 2 以上，就是「累计倒下几名」。', hp: '伤害过大、直接倒下时不会触发，可以另外添加「单位倒下」。',
    reach: '停在任一格就算到达；我方要在行动结束后才算，所以移动仍可以撤销。', meet: '两人站在上下左右相邻的格子；我方要在行动结束后才算。',
    shift: '例如潜入被发现、转入歼灭战时。', victory: '只能播放台词、旁白和提示。', defeat: '只能播放台词、旁白和提示。',
};

/** 正在地图上点选的那一项：{ event, part }；part 为 'when' 或效果；已经不存在时返回 null */
export function storyTarget(m, pick) {
    const e = (m.script || []).find(x => x.id === pick?.id);
    const part = e && (pick.part === 'when' ? e.when : e.do[pick.part]);
    return part && (part.zone || part.type === 'spawn') ? { event: e, part } : null;
}

export function scriptEditor(app, m) {
    const ed = app.ed, list = m.script || [], units = app.data.units, terrains = app.data.terrains;
    const done = () => { app.save(); app.render(); };
    const save = next => { setScript(m, next); ed.story = null; if (ed.tool === 'story') ed.tool = 'paint'; done(); };
    const nameOf = id => units.find(u => u.id === id)?.name;
    const unitOpts = units.map(u => [u.id, `${u.name}（${SIDE_NAME[u.side]}）`]);
    const pickUnit = (o, k, extra) => {
        const opts = [...extra, ...unitOpts];
        if (!opts.some(([id]) => id === o[k])) opts.unshift([o[k], o[k] ? '（已删除的单位）' : '— 选择单位 —']);
        return select(opts, o[k], v => { o[k] = v; if (o.type === 'skills' && o.skills) o.skills = []; done(); });
    };
    const point = (e, part) => {
        ed.tool = 'story'; ed.story = { id: e.id, part };
        app.render();
        app.panel.querySelector('.tsrpg-form .tsrpg-board-wrap')?.scrollIntoView({ block: 'center' });
    };
    const drawing = (e, part) => ed.tool === 'story' && ed.story?.id === e.id && ed.story.part === part;

    /** 一个触发时机或效果的全部字段 */
    const fields = (e, o, part, isWhen) => {
        const num = (k, label, min, max, hint) => field(label, numInput(o[k], v => { o[k] = Math.max(min, Math.min(max, Math.round(v))); done(); }, { min, max }), hint);
        const sides = Object.entries(SIDE_WORDS);
        const has = k => k in o, out = [];
        const spot = label => button(drawing(e, part) ? '正在地图上点选' : label, () => point(e, part), { icon: 'fa-location-crosshairs', cls: drawing(e, part) ? 'active' : '' });
        const looksOf = units.find(u => u.id === o.who)?.looks || [];
        const pickLook = empty => select([['', empty], ...(o.look && !looksOf.some(l => l.id === o.look) ? [[o.look, '（已删除的立绘）']] : []), ...looksOf.map(l => [l.id, l.name])], o.look || '', v => { if (v || o.type === 'look') o.look = v; else delete o.look; done(); });
        if (has('who')) out.push(o.type === 'look' ? field('单位', pickUnit(o, 'who', [])) : o.type === 'talk' ? field('说话的人', pickUnit(o, 'who', [['', '旁白']])) : field('单位', pickUnit(o, 'who', isWhen ? sides : sides.map(([k, v]) => [k, v.replace('任一', '全部')]))));
        if (o.type === 'look') out.push(field('换成', pickLook('平时的立绘'), looksOf.length ? '持续到战斗结束或再次切换' : '这个单位还没有其他立绘，请先在「单位」页添加'));
        if (o.type === 'talk' && (looksOf.length || o.look)) out.push(field('这句台词的立绘', pickLook('跟随当前'), '例如换成惊讶的表情，只影响这一句'));
        if (has('with')) out.push(field('与谁相邻', pickUnit(o, 'with', sides)));
        if (o.type === 'turn') out.push(num('turn', '第几回合', 1, 99));
        if (isWhen && has('count')) out.push(num('count', '倒下几名', 1, 20));
        if (has('pct')) out.push(num('pct', 'HP 低于（%）', 1, 99));
        if (o.type === 'spawn') out.push(field('登场的单位', pickUnit(o, 'unit', [])), num('count', '人数', 1, 20), num('level', '等级', 0, 999, '0＝地图的默认等级'),
            field('位置', h('div.tsrpg-row', h('span', `(${o.x + 1}, ${o.y + 1})`), spot('在地图上选'))));
        if (o.type === 'side') out.push(field('改为', select(Object.entries(SIDE_NAME), o.side, v => { o.side = v; done(); })));
        if (o.type === 'hp') out.push(num('amount', '最大 HP 的百分比', -100, 100, '负数＝受伤（最多剩 1 点），正数＝恢复'));
        if (o.type === 'status') {
            out.push(field('状态', select(storyEffects(), o.effect, v => { o.effect = v; o.value = EFFECTS[v].value ?? 0; done(); })));
            if (!EFFECTS[o.effect]?.noValue) out.push(num('value', '数值', -999, 999));
            out.push(num('turns', '持续回合', 1, 20));
        }
        if (has('terrain')) out.push(field('变成', select(terrains.some(t => t.id === o.terrain) ? terrains.map(t => [t.id, t.name]) : [[o.terrain, '— 选择地形 —'], ...terrains.map(t => [t.id, t.name])], o.terrain, v => { o.terrain = v; done(); })));
        if (has('zone')) out.push(field(isWhen ? '地点' : '范围', h('div.tsrpg-row', h('span', { class: o.zone.length ? '' : 'tsrpg-warn' }, zoneText(o.zone) || '还没有画'), spot('在地图上画'))));
        if (has('mission')) {
            const ms = o.mission;
            out.push(field('新任务', select(Object.entries(MISSION_NAMES).filter(([k]) => k !== 'stealth'), ms.type, v => { o.mission = { type: v, turns: 0 }; done(); }), '需要目标区域的任务使用地图的目标区域'),
                field('回合限制 / 坚守回合', numInput(ms.turns, v => { ms.turns = Math.max(0, Math.round(v)); done(); }, { min: 0, max: 99 }), '从这一回合算起，0＝不限'));
        }
        if (has('result')) out.push(field('结果', select([['victory', '我方胜利'], ['defeat', '我方失败']], o.result, v => { o.result = v; done(); })),
            field('原因', textInput(o.text, v => { o.text = v; done(); }, '例如：敌将下令撤军')));
        if (o.type === 'skills') {
            const unit = units.find(u => u.id === o.who) || null;
            out.push(field('做什么', select(Object.entries(KIT_MODES), o.mode, v => { e.do[part] = cleanDo({ type: 'skills', who: o.who, mode: v }, m); done(); }), '只在这场战斗里有效'));
            if (o.mode === 'lock') out.push(field('原因', textInput(o.reason || '', v => { o.reason = v; done(); }, '例如：武器被收走了'), '显示给玩家，也会告诉 LLM'));
            return [h('div.tsrpg-grid3', out), o.mode === 'add' ? giftFields(app, unit, o.add, done) : [lockFields(o, skillsOnMap(m, unit), done, KIT_MODES[o.mode]), unit ? null : h('small.tsrpg-muted', '选择具体的单位后，可以只选其中几个技能。')]];
        }
        if (o.type === 'boost') return [h('div.tsrpg-grid3', out), boostFields(o, done, num('turns', '持续回合', 0, 20, '0＝到战斗结束。每到我方阶段开始算一回合'))];
        return [
            out.length ? h('div.tsrpg-grid3', out) : null,
            isWhen && o.type === 'reach' ? checkbox('在战场上标出这个地点', o.show, on => { if (on) o.show = true; else delete o.show; done(); }, '不勾选时玩家看不到，适合埋伏') : null,
            ['talk', 'note'].includes(o.type) ? textArea(o.text, v => { o.text = v; done(); }, 2, o.type === 'talk' ? '台词或旁白，可写 {{user}} {{char}}' : '不在对话框里显示，只告诉 LLM，例如：骑士认出了对方是旧友，但没有说破') : null,
        ];
    };

    const move = (arr, i, d, then) => { arr.splice(i + d, 0, arr.splice(i, 1)[0]); then(); };
    const reorder = () => { ed.story = null; if (ed.tool === 'story') ed.tool = 'paint'; done(); };
    const arrows = (arr, i, then) => [
        button('', () => move(arr, i, -1, then), { icon: 'fa-arrow-up', cls: 'ghost', title: '上移', disabled: i === 0 }),
        button('', () => move(arr, i, 1, then), { icon: 'fa-arrow-down', cls: 'ghost', title: '下移', disabled: i === arr.length - 1 })];

    const card = (e, i) => h('div.tsrpg-skill.tsrpg-story-card',
        h('div.tsrpg-row',
            textInput(e.name, v => { e.name = v; done(); }, `剧情 ${i + 1}：${whenText(e.when, nameOf)}`),
            arrows(list, i, reorder),
            button('', () => save([...list, { ...structuredClone(e), id: uid('ev'), name: e.name ? `${e.name}·副本` : '' }]), { icon: 'fa-copy', cls: 'ghost', title: '复制' }),
            button('', () => { if (!e.do.length || confirm('删除这个剧情？')) save(list.filter(x => x !== e)); }, { icon: 'fa-trash', cls: 'danger', title: '删除' })),
        h('div.tsrpg-story-when',
            field('什么时候发生', select(types(WHEN), e.when.type, v => { e.when = cleanWhen({ type: v, who: e.when.who, zone: e.when.zone }, m); reorder(); }), WHEN_HELP[e.when.type]),
            fields(e, e.when, 'when', true)),
        e.do.map((a, j) => h('div.tsrpg-story-act',
            h('div.tsrpg-row',
                h('b.tsrpg-muted', `${j + 1}.`),
                select(types(DO), a.type, v => { e.do[j] = cleanDo({ ...(v === 'boost' ? newBoost() : {}), type: v, who: a.who, text: a.text }, m); reorder(); }),
                h('div.tsrpg-spacer'), arrows(e.do, j, reorder),
                button('', () => { e.do.splice(j, 1); reorder(); }, { icon: 'fa-xmark', cls: 'danger', title: '移除这个效果' })),
            fields(e, a, j, false))),
        h('div.tsrpg-row', ['talk', 'spawn', 'note'].map(t => button(DO[t].name, () => {
            const enemy = units.find(u => u.side === 'enemy' && u.kind !== 'object') || units[0];
            const at = e.when.zone?.[0] || { x: m.w - 1, y: Math.floor(m.h / 2) };
            e.do.push(cleanDo({ type: t, unit: enemy?.id, ...at }, m)); done();
        }, { icon: 'fa-plus' })), select([['', '添加其他效果…'], ...types(DO).filter(([k]) => !['talk', 'spawn', 'note'].includes(k))], '', v => { if (v) { e.do.push(cleanDo({ ...(v === 'boost' ? newBoost() : {}), type: v, who: v === 'end' || v === 'look' ? undefined : ['boost', 'skills'].includes(v) ? 'player' : 'enemy' }, m)); done(); } })));

    const problems = scriptProblems(m, units, terrains);
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-masks-theater'), ' 剧情', h('div.tsrpg-spacer'),
            button('添加剧情', () => save([...list, { name: '', when: { type: list.length ? 'turn' : 'start' }, do: [{ type: 'talk' }] }]), { icon: 'fa-plus' })),
        h('div.tsrpg-muted', '满足时机后，效果从上到下依次发生，每个剧情一场战斗只发生一次。台词会显示在战场上；LLM 只会知道说过什么，不会在正文里复述。'),
        problems.map(p => h('small.tsrpg-warn', p)),
        list.map(card),
    ];
}
