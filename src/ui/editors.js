// 单位 / 地形 / 地图 编辑器
import { previewMarks, h, clear, toast, button, select, field, numInput, textInput, textArea, checkbox, renderBoard, renderToken, paintTerrain, terrainAt, terrainSwatch, contrast, groupSections } from './dom.js';
import { makeUnit, makeTrait, makeSkill, makeMap, makeWave, makeUnitType, unitTypePreset, uid } from '../defaults.js';
import { isPreMove, actionsOf, MAX_ACTIONS, MISSION_NAMES, ZONE_MISSIONS, LOOKS, LOOK_NAMES, usesZone, guardSettings, EFFECTS, TERRAIN_EFFECTS, traitSummary, normalizeSkill, MATCHUP_EFFECTS, matchup, matchupLabel, isNeutralMatchup, battleUnitTypes, blocksSight, DEFAULT_VISION } from '../engine.js';
import { GROWTH_STATS, GROWTH_FOCUS, XP_TRIGGERS, growthConfig, canJoinSquad, inSquad, isGrowing, knows, skillLevel, gainsPerLevel, projectStats, xpToNext, resetGrowth, gainText, canSetLevel, boostText, removeBoosts, cleanLevel, levelConfig, levelBonus, mapLevel } from '../growth.js';
import { TILES, TILE_REGIONS, addRegionTerrains } from '../tiles.js';
import { setRole, setWardrobe } from '../roles.js';
import { hasLessons, learnDialog, learnState, setEarly } from './learn-dialog.js';
import { mapSkills } from '../kit.js';
import { gaugesFor } from '../gauges.js';
import { portraitSection } from './portrait-editor.js';
import { stageLabel, stageNo, lockedBy, clearOf, clearedCount, isSkipped, skippedCount, markCleared, resetCleared, setReward, rewardLines } from '../campaign.js';
import { zoneParts, setZone } from '../zone.js';
import { effectRows, rolesEditor } from './roles-editor.js';
import { scriptEditor, storyTarget } from './script-editor.js';
import { cleanDo, setScript } from '../script.js';
import * as ST from '../st.js';

const SIDES = [['player', '我方'], ['ally', '友军'], ['enemy', '敌方']];
const AIS = [['aggressive', '主动出击（会接近目标）'], ['defensive', '原地迎击（只攻击可触及的目标）'], ['stationary', '固守不动（不移动）'],
    ['ranged', '远程游击（从安全位置攻击，不踏入敌人射程）'], ['flee', '逃跑（敌人接近时逃开，不攻击）']];
const KINDS = [['physical', '物理伤害（ATK vs DEF）'], ['magical', '魔法伤害（MATK vs MDEF）'], ['support', '辅助（治疗 / 增益 / 减益）']];
const TARGETS = [['ally', '友方（含自己）'], ['enemy', '敌方'], ['self', '仅自己'], ['tile', '空地（传送自身）']];

export function newEditorUi() {
    return { unitId: null, skillUnitId: null, skillId: null, typeId: null, terrainId: null, mapId: null, itemId: null, gaugeId: null, tool: 'paint', brush: 'plain', placeUnit: null, wbBook: null };
}

/** 编辑器顶部：提示正在编辑哪张资料卡 */
export function profileNote(app) {
    return h('div.tsrpg-row.tsrpg-muted.tsrpg-profile-note', h('i.fa-solid.fa-address-card'), ` 正在编辑资料卡：${app.data.name}`,
        h('a.tsrpg-link', { onclick: () => app.setTab('profiles') }, '切换'));
}

export function listItem(active, onclick, ...content) {
    return h(`div.tsrpg-list-item${active ? '.active' : ''}`, { onclick }, ...content);
}

// ================================================================ 单位

export function renderUnitsTab(app, root) {
    clear(root);
    const s = app.settings, ed = app.ed;
    if (!app.data.units.some(u => u.id === ed.unitId)) ed.unitId = app.data.units[0]?.id || null;
    const cur = app.data.units.find(u => u.id === ed.unitId);

    const add = side => {
        const u = makeUnit({ side, name: side === 'enemy' ? '新敌人' : side === 'ally' ? '新友军' : '新角色' });
        app.data.units.push(u); ed.unitId = u.id; app.save(); app.render();
    };
    const list = h('div.tsrpg-list', { 'data-scroll': 'units-list' },
        h('div.tsrpg-row',
            button('我方', () => add('player'), { icon: 'fa-plus' }),
            button('敌方', () => add('enemy'), { icon: 'fa-plus' }),
            button('友军', () => add('ally'), { icon: 'fa-plus' })),
        // 小队成员单独列在最前面，其余按阵营分组
        [['squad', '小队（属于玩家的角色）'], ...SIDES].map(([side, label]) => {
            const us = app.data.units.filter(u => (inSquad(u) ? 'squad' : u.side) === side);
            if (!us.length) return null;
            return [h('div.tsrpg-list-group', label), us.map(u => listItem(u.id === ed.unitId, () => { ed.unitId = u.id; ed.wbBook = null; app.render(); },
                renderToken({ ...u, maxHp: 0 }), h('span', u.name), isGrowing(u) ? h('small.tsrpg-muted', `Lv.${growthConfig(u.growth).level}`) : null, typeBadge(typeOf(app, u.typeId)), u.wb ? h('i.fa-solid.fa-book.tsrpg-muted', { title: `${u.wb.book} › ${u.wb.label}` }) : null))];
        }),
    );
    root.append(profileNote(app));
    root.append(h('div.tsrpg-editor', list, h('div.tsrpg-form', { 'data-scroll': `units-form-${cur?.id || ''}` }, cur ? unitForm(app, cur) : h('div.tsrpg-empty', '新建一个单位开始吧。'))));
}

function unitForm(app, u) {
    const s = app.settings;
    const set = (k, rerender = false) => v => { u[k] = v; app.save(); if (rerender) app.render(); };
    const stat = (k, label, opts) => field(label, numInput(u[k], set(k), { min: 0, ...opts }));

    return groupSections(h('div',
        h('div.tsrpg-row',
            h('b.tsrpg-form-title', u.name),
            h('div.tsrpg-spacer'),
            button('复制', () => {
                const c = structuredClone(u); c.id = uid('unit'); c.name += '·副本'; c.squad = false; delete c.hero;
                c.skills.forEach(sk => { sk.id = uid('sk'); });
                app.data.units.push(c); app.ed.unitId = c.id; app.save(); app.render();
            }, { icon: 'fa-copy' }),
            button('删除', () => {
                if (!confirm(`删除单位「${u.name}」？地图上它的放置、增援和剧情里登场的援军也会被移除。`)) return;
                app.data.units.splice(app.data.units.indexOf(u), 1);
                app.data.maps.forEach(m => {
                    m.placements = m.placements.filter(p => p.unitId !== u.id);
                    m.reinforcements = (m.reinforcements || []).filter(w => w.unitId !== u.id);
                    for (const e of m.script || []) e.do = e.do.filter(a => a.unit !== u.id);
                    setRole(m, u.id, null);
                });
                setWardrobe(app.data, u.id, {});
                app.save(); app.render();
            }, { icon: 'fa-trash', cls: 'danger' }),
        ),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-id-card'), ' 基本信息'),
        h('div.tsrpg-grid3',
            field('名称', textInput(u.name, set('name', true))),
            field('阵营', select(SIDES, u.side, set('side', true))),
            field('类型', select([['unit', '角色（会行动）'], ['object', '建筑 / 目标物（不会行动）']], u.kind || 'unit', set('kind', true)),
                '建筑物只有 HP / DEF / MDEF，例如城门、水晶、旗帜'),
            field('故事中的名字 / 别名', textInput(u.aliases, set('aliases'), '逗号分隔，可写 {{user}} {{char}}'),
                'LLM 在故事里怎么称呼这个单位；会写进战场信息，让两边对上号'),
            field('棋子文字', textInput(u.icon, set('icon', true), '默认取名称首字')),
            field('棋子颜色', h('div.tsrpg-row',
                h('input', { type: 'color', value: u.color || '#2f6fd6', onchange: e => set('color', true)(e.target.value) }),
                button('', () => set('color', true)(''), { icon: 'fa-rotate-left', title: '使用阵营默认色' }))),
        ),
        h('div.tsrpg-grid2',
            field('兵种', select([['', '— 无兵种 —'], ...(app.data.unitTypes || []).map(t => [t.id, t.name])], u.typeId || '', set('typeId', true)),
                '兵种之间的克制关系（伤害、命中、韧性消耗）在「兵种」页设置'),
            h('div.tsrpg-row', button('编辑兵种', () => { if (u.typeId) app.ed.typeId = u.typeId; app.setTab('types'); }, { icon: 'fa-chess' }))),
        canJoinSquad(u) ? h('div.tsrpg-row',
            checkbox('编入小队', !!u.squad, set('squad', true), '小队成员才是属于玩家的角色；其他友军和可操作角色只是临时参战'),
            h('small.tsrpg-muted', '小队成员是属于玩家的角色，只有他们能成长；其他我方 / 友军角色照常参战，但不获得经验')) : null,
        h('div.tsrpg-row',
            checkbox('★ 关键目标', u.keyTarget, set('keyTarget', true), '守城战、护送战：我方/友军的关键目标需要保护；突围战：必须抵达目标区域；追击战：敌方的关键目标会逃跑，要在逃脱前击败；进攻战：敌方的关键目标全部被摧毁即胜利'),
            h('small.tsrpg-muted', u.side === 'enemy' ? '敌方关键目标：进攻战中需要破坏它，追击战中他会逃跑' : '我方关键目标：守城战、护送战中敌人会直奔它，倒下即失败；突围战中必须抵达'),
        ),
        portraitSection(app, u),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-chart-simple'), ' ', '基础数值'),
        u.kind === 'object' ? [h('div.tsrpg-grid7', stat('hp', 'HP', { min: 1 }), stat('def', 'DEF'), stat('mdef', 'MDEF'), field('视野', numInput(u.vision ?? 0, set('vision'), { min: 0 }))),
            h('small.tsrpg-muted', '建筑的视野默认 0；设为大于 0 可以当作瞭望塔，在战争迷雾中为己方提供视野。')] : [
            h('div.tsrpg-grid7',
                stat('hp', 'HP', { min: 1 }), stat('atk', 'ATK'), stat('matk', 'MATK'),
                stat('def', 'DEF'), stat('mdef', 'MDEF'), stat('agi', 'AGI'), stat('mov', 'MOV'),
            ),
            h('small.tsrpg-muted', 'AGI（敏捷）影响命中与闪避：命中率＝基础命中 ＋（攻方AGI − 守方AGI）× 系数 − 地形闪避。'),
            h('div.tsrpg-grid3', stat('tough', '韧性', { min: 0 }), field('视野', numInput(u.vision ?? DEFAULT_VISION, set('vision'), { min: 0 })),
                field('每回合行动次数', numInput(actionsOf(u), v => { u.actions = v; if (actionsOf(u) > 1) u.actions = actionsOf(u); else delete u.actions; app.save(); app.render(); }, { min: 1, max: MAX_ACTIONS }))),
            h('small.tsrpg-muted', '每回合行动次数：一般为 1。设为 2 以上时，每次行动结束后可以再移动、再行动，直到次数用完，适合以主角为中心的玩法或首领。待机也算一次；有冷却的技能不会因此提前恢复。'),
            h('small.tsrpg-muted', '韧性：受到攻击时每次防御或反击消耗 1 点（兵种克制可以改变消耗），耗尽后只能承受全额伤害；己方阶段开始时回满。集中攻击同一目标可以打穿它的韧性。视野：战争迷雾中能看到几格内的敌人，侦察兵可以设得更高。'),
            h('div.tsrpg-grid3',
                field('普通攻击类型', select(KINDS.slice(0, 2), u.atkType, set('atkType'))),
                field('攻击射程（最小）', numInput(u.rangeMin, set('rangeMin'), { min: 1 })),
                field('攻击射程（最大）', numInput(u.rangeMax, set('rangeMax'), { min: 1 })),
            ),
            h('div.tsrpg-grid2',
                field('武器名称', textInput(u.weaponName || '', set('weaponName'), '例如：大剑、长枪')),
                field('普通攻击顺序', select([['normal', '普通：主动攻击时先出手'], ['last', '后手：大剑 / 重武器']], u.attackOrder || 'normal', set('attackOrder')))),
            h('small.tsrpg-muted', '后手角色主动普通攻击时，可回击且非后手的目标先攻击；若先被击败则无法出手。双方都是后手时仍由主动方先攻。目标无法回击、眩晕或是建筑时不抢先；MAP技能不触发这一规则。'),
            h('div.tsrpg-row',
                checkbox('飞行单位', u.flying, set('flying'), '飞行单位无视地形移动消耗，可越过河流、峡谷等'),
                checkbox('普通攻击可对空', u.antiAir, set('antiAir'), '例如弓箭手：战斗规则中「飞行单位」设为「只能被对空攻击打到」时，只有对空的普通攻击能攻击和反击飞行单位'),
                app.data.rules.airTarget === 'antiAir' ? null : h('small.tsrpg-muted', '（对空只在「设置 → 战斗规则 → 飞行单位」开启限制后生效）'),
            ),
            u.side !== 'player' ? field('AI 行为', select(AIS, u.ai, set('ai'))) : null,
            u.side !== 'player' && u.skills?.some(sk => ['mapLine', 'mapArea'].includes(sk.attackMode))
                ? checkbox('鲁莽使用MAP攻击', u.mapReckless !== false, set('mapReckless'), '开启：只要能打到敌人就发射，不顾误伤友军，可以引诱它轰击自己人；关闭：误伤友军的损失大于收益时不使用')
                : null,
        ],
        u.boosts ? h('div.tsrpg-row',
            h('small.tsrpg-muted', `道具累计改变（已计入上面的数值）：${boostText(u.boosts)}`),
            button('撤回', () => {
                if (!confirm(`撤回「${u.name}」由道具改变的数值（${boostText(u.boosts)}）？用掉的道具不会退回。`)) return;
                removeBoosts(u); app.save(); app.render();
            }, { icon: 'fa-rotate-left' })) : null,
        growthEditor(app, u),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-book'), ' ', '世界书绑定'),
        wbBinder(app, u),
        traitEditor(app, u),
        u.kind === 'object' ? null : skillEditor(app, u),
        field('备注', textArea(u.notes, set('notes'), 2, '仅自己可见的备注')),
    ));
}

/** 侧重点、倍率与自定义每级提高的属性（小队成长与关卡等级共用） */
function gainsEditor(g, save) {
    const per = gainsPerLevel(g);
    return [
        h('div.tsrpg-grid2',
            field('侧重点', select(Object.entries(GROWTH_FOCUS).map(([id, f]) => [id, f.label]), g.focus,
                // 切到自定义时，以原来的侧重点为起点
                focus => save({ focus, custom: focus === 'custom' ? { ...(GROWTH_FOCUS[g.focus].gains || g.custom) } : g.custom }))),
            field('成长倍率 %', numInput(g.rate, rate => save({ rate }), { min: 0, step: 10 }), '每级提高的属性乘以此倍率')),
        g.focus === 'custom' ? [h('div.tsrpg-label', '每级提高（可以填小数）'),
            h('div.tsrpg-grid7', Object.entries(GROWTH_STATS).map(([k, label]) =>
                field(label, numInput(g.custom[k], v => save({ custom: { ...g.custom, [k]: v } }), { min: 0, step: 0.1 }))))] : null,
        h('div.tsrpg-muted', `每级：${Object.keys(GROWTH_STATS).filter(k => per[k]).map(k => `${GROWTH_STATS[k]} +${per[k]}`).join('　') || '没有提高'}（小数会累积，满 1 才提高）`)];
}

/** 不在小队的角色：地图设定等级时怎样变强 */
function levelEditor(app, u) {
    if (!canSetLevel(u)) return null;
    const g = levelConfig(u);
    const save = patch => { u.growth = growthConfig({ ...g, ...patch }); app.save(); app.render(); };
    return h('div.tsrpg-growth',
        h('div.tsrpg-section-title', h('i.fa-solid.fa-layer-group'), ' 关卡等级'),
        h('small.tsrpg-muted', '在「地图」页可以给这个单位设定等级，同一个单位在后期关卡里会更强，不用另建一个。这里决定每级提高多少；不改就按攻击类型自动决定。'),
        h('div.tsrpg-grid2', field('上面的数值是几级', numInput(g.level, level => save({ level }), { min: 1, max: 999 }), '地图设定的等级比它高多少级，就提高多少级')),
        gainsEditor(g, save),
        h('div.tsrpg-row', h('small.tsrpg-muted', `Lv.${g.level + 10}：${gainText(levelBonus(u, g.level + 10)) || '没有提高'}`),
            u.growth ? button('恢复默认', () => { u.growth = null; app.save(); app.render(); }, { icon: 'fa-rotate-left' }) : null));
}

/** 数值成长：开关、等级经验、获得经验的时机、倍率与侧重点 */
function growthEditor(app, u) {
    if (!canJoinSquad(u)) return levelEditor(app, u);
    const g = growthConfig(u.growth);
    const save = patch => { u.growth = growthConfig({ ...g, ...patch }); app.save(); app.render(); };
    const num = (k, label, opts, hint) => field(label, numInput(g[k], v => save({ [k]: v }), { min: 0, ...opts }), hint);
    const title = h('div.tsrpg-section-title', h('i.fa-solid.fa-arrow-trend-up'), ' ', '数值成长');
    if (!inSquad(u)) return [h('div.tsrpg-growth', title, h('div.tsrpg-row',
        button('编入小队', () => { u.squad = true; app.save(); app.render(); }, { icon: 'fa-user-plus' }),
        h('small.tsrpg-muted', `只有小队成员可以成长。${g.enabled ? '这个角色已有的等级和成长设置会保留，编入小队后继续生效。' : ''}`))), levelEditor(app, u)];
    const toggle = h('div.tsrpg-row', checkbox('允许这个角色成长', g.enabled, enabled => save({ enabled })),
        h('small.tsrpg-muted', '在战斗中获得经验并升级，提高属性；结束战斗时写入资料卡。'));
    if (!g.enabled) return h('div.tsrpg-growth', title, toggle);
    const goal = Math.min(g.maxLevel, g.level + 10);
    const at = projectStats(u, goal);
    return h('div.tsrpg-growth', title, toggle,
        h('div.tsrpg-grid3',
            num('level', '当前等级', { min: 1 }), num('xp', '当前经验', {}), num('maxLevel', '等级上限', { min: 1 }),
            num('baseXp', '首次升级所需经验', { min: 1 }), num('stepXp', '之后每级增加', {}), num('xpRate', '经验倍率 %', { step: 10 }, '获得的经验乘以此倍率')),
        h('small.tsrpg-muted', `${g.level >= g.maxLevel ? '已达到等级上限。' : `升到 Lv.${g.level + 1} 需要 ${xpToNext(g, g.level)} 经验。`}直接修改等级不会改变属性。`),
        h('div.tsrpg-label', '获得经验的时机（可多选）'),
        h('div.tsrpg-xp-triggers', Object.entries(XP_TRIGGERS).map(([k, d]) => {
            const t = g.triggers[k];
            const set = patch => save({ triggers: { ...g.triggers, [k]: { ...t, ...patch } } });
            return h('div.tsrpg-xp-trigger', checkbox(d.label, t.on, on => set({ on }), d.help),
                t.on ? h('label.tsrpg-inline', numInput(t.xp, xp => set({ xp }), { min: 0, step: 5 }), h('small', '经验')) : null,
                h('small.tsrpg-muted', d.help));
        })),
        gainsEditor(g, save),
        goal > g.level ? h('div.tsrpg-muted', `预计 Lv.${goal}：${Object.entries(GROWTH_STATS).map(([k, label]) => `${label} ${at[k]}`).join('　')}`) : null,
        h('div.tsrpg-row',
            button('重置成长', () => {
                if (!confirm(`把「${u.name}」重置到 Lv.1？${gainText(g.gained) ? `将扣除升级提高的属性：${gainText(g.gained)}。` : ''}成长设置会保留。`)) return;
                resetGrowth(u); app.save(); app.render();
            }, { icon: 'fa-rotate-left' }),
            gainText(g.gained) ? h('small.tsrpg-muted', `升级累计提高：${gainText(g.gained)}`) : null));
}

/** 选择一个特质编辑；同一特质可组合任意多个效果。 */
function traitEditor(app, u) {
    u.traits ||= [];
    const ed = app.ed;
    if (ed.traitUnitId !== u.id || !u.traits.some(t => t.id === ed.traitId)) {
        ed.traitUnitId = u.id;
        ed.traitId = u.traits[0]?.id || null;
    }
    const t = u.traits.find(t => t.id === ed.traitId);
    const save = () => app.save();
    const add = (over = {}) => {
        const t = makeTrait(over); u.traits.push(t); ed.traitId = t.id; save(); app.render();
    };
    return h('div.tsrpg-skill-editor',
        h('div.tsrpg-section-title', h('i.fa-solid.fa-star'), ' ', '特质'),
        h('small.tsrpg-muted', '常驻生效，不消耗行动、不被驱散。多个特质的属性加成相加；描述用于战斗描写，实际效果由下面的组合决定。修改后在新战斗或新摆放的单位上生效。'),
        h('div.tsrpg-row.tsrpg-skill-picker',
            u.traits.length ? field('选择已有特质', select(u.traits.map(t => [t.id, t.name || '未命名特质']), ed.traitId, id => { ed.traitId = id; app.render(); })) : null,
            button('创建新特质', () => add(), { icon: 'fa-plus' }),
            button('强壮', () => add({ name: '强壮', desc: '体格强健，攻击力常驻提高10%。', effects: [{ type: 'atk_up', value: 10 }] })),
            button('再生', () => add({ name: '再生', desc: '每次自己阵营回合开始恢复生命。', effects: [{ type: 'regen', value: 10 }] })),
            button('欠揍', () => add({ name: '欠揍', desc: '容易吸引周围敌人的注意。', effects: [{ type: 'attract', value: 3 }] }))),
        t ? h('div.tsrpg-skill',
            field('特质名称', textInput(t.name, v => { t.name = v; save(); })),
            field('特质描述', textArea(t.desc, v => { t.desc = v; save(); }, 2, '写下特质的表现与设定')),
            h('div.tsrpg-muted', traitSummary(t) || '尚未配置效果'),
            effectRows(t, save, () => { save(); app.render(); }),
            h('div.tsrpg-row',
                button('添加特质效果', () => { (t.effects ||= []).push({ type: 'atk_up', value: 10 }); save(); app.render(); }, { icon: 'fa-plus' }),
                button('删除特质', () => { u.traits.splice(u.traits.indexOf(t), 1); save(); app.render(); }, { icon: 'fa-trash', cls: 'danger' })))
            : h('div.tsrpg-muted', '先选择已有特质，或创建一个新特质。'));
}

/** 先选择技能，再编辑；切换单位或删除技能时修正当前选择。 */
function skillEditor(app, u) {
    const ed = app.ed;
    if (ed.skillUnitId !== u.id || !u.skills.some(sk => sk.id === ed.skillId)) {
        ed.skillUnitId = u.id;
        ed.skillId = u.skills[0]?.id || null;
    }
    const selected = u.skills.find(sk => sk.id === ed.skillId);
    return h('div.tsrpg-skill-editor',
        h('div.tsrpg-section-title', h('i.fa-solid.fa-wand-sparkles'), ' ', '技能'),
        h('div.tsrpg-row.tsrpg-skill-picker',
            u.skills.length ? field('选择已有技能', select(
                u.skills.map(sk => [sk.id, `${sk.name || '未命名技能'}${sk.learn ? `（Lv.${sk.learn}）` : ''}`]), ed.skillId,
                id => { ed.skillId = id; app.render(); },
            )) : null,
            button('创建新技能', () => {
                const sk = makeSkill();
                u.skills.push(sk);
                ed.skillId = sk.id;
                app.save(); app.render();
            }, { icon: 'fa-plus' }),
            hasLessons(u) ? button('学习进度', () => learnDialog(app, [u]), { icon: 'fa-graduation-cap', title: '几级学会哪些技能，也可以直接解锁' }) : null,
        ),
        selected ? skillForm(app, u, selected) : h('div.tsrpg-muted', '还没有技能，点击「创建新技能」开始编辑。'),
    );
}

/** 预设效果下拉框（按 立即 / 增益 / 减益 分组），效果类型只能从预设中选择 */
function effectSelect(value, onchange, defs = EFFECTS) {
    const groups = {};
    for (const [id, def] of Object.entries(defs)) (groups[def.group] ||= []).push([id, def.name]);
    const el = h('select.text_pole', { onchange: e => onchange(e.target.value) },
        Object.entries(groups).map(([g, opts]) => h('optgroup', { label: g }, opts.map(([id, name]) => h('option', { value: id }, name)))));
    el.value = value;
    return el;
}

export function effectRow(app, sk, e, defs = EFFECTS) {
    const def = EFFECTS[e.type] || {};
    const save = () => { app.save(); };
    return h('div.tsrpg-effect',
        effectSelect(e.type, v => {
            // 换类型时套用该预设的默认数值
            e.type = v;
            e.value = EFFECTS[v].value ?? 0;
            e.turns = EFFECTS[v].instant ? 0 : (e.turns || 2);
            app.save(); app.render();
        }, defs),
        def.noValue ? h('span.tsrpg-muted', '—') : h('label.tsrpg-inline',
            numInput(e.value, v => { e.value = v; save(); }, { min: e.type === 'taunt' ? 0 : 1 }), h('small', def.unit || '')),
        def.instant ? h('small.tsrpg-muted', '立即生效') : h('label.tsrpg-inline',
            numInput(e.turns, v => { e.turns = Math.max(1, v); save(); }, { min: 1 }), h('small', '回合')),
        h('small.tsrpg-muted.tsrpg-effect-help', def.help || ''),
        button('', () => { sk.effects.splice(sk.effects.indexOf(e), 1); app.save(); app.render(); }, { icon: 'fa-xmark', cls: 'danger', title: '移除效果' }),
    );
}

/** 技能 / 道具对自定义变量的影响；只对启用了该变量的角色有效 */
export function gaugeRows(app, owner, save, title) {
    const gauges = app.data.gauges, list = owner.gauges || [];
    if (!gauges.length && !list.length) return null;
    return [title,
        list.map(c => {
            const options = gauges.map(g => [g.id, g.name]);
            if (!gauges.some(g => g.id === c.gauge)) options.push([c.gauge, '（已删除的变量）']);
            return h('div.tsrpg-row', select(options, c.gauge, v => { c.gauge = v; save(); }), numInput(c.value, v => { c.value = v; save(); }),
                button('', () => { list.splice(list.indexOf(c), 1); save(); }, { icon: 'fa-xmark', cls: 'danger', title: '移除' }));
        }),
        gauges.length ? button('添加变量', () => { owner.gauges = [...list, { gauge: gauges[0].id, value: Math.ceil(gauges[0].max / 2) }]; save(); }, { icon: 'fa-plus' }) : null];
}

/** onRemove：删除技能的方式；特殊行动没有所属单位（u 为 null） */
/** 技能按哪个兵种计算克制，并列出它克制谁 */
function skillTypeRow(app, u, sk, set) {
    const types = app.data.unitTypes || [];
    if (!types.length) return null;
    const own = typeOf(app, u?.typeId), cur = typeOf(app, sk.typeId) || own, snapshot = { unitTypes: battleUnitTypes(types) };
    const edges = cur ? types.map(d => [d, matchupLabel(matchup(snapshot, { typeId: cur.id }, { typeId: d.id }))]).filter(([, l]) => l).map(([d, l]) => `对${d.name} ${l}`) : [];
    return h('div.tsrpg-row',
        h('span.tsrpg-label', '克制按'),
        select([['', u ? `单位的兵种（${own?.name || '无'}）` : '使用者的兵种'], ...types.map(t => [t.id, t.name])], typeOf(app, sk.typeId) ? sk.typeId : '', set),
        h('small.tsrpg-muted', `${edges.join('；') || (cur ? `${cur.name}没有设置克制` : '没有克制')}。只影响用这个技能出手，挨打时仍按单位的兵种`));
}

export function skillForm(app, u, sk, onRemove = () => u.skills.splice(u.skills.indexOf(sk), 1)) {
    normalizeSkill(sk);
    const set = (k, rerender = false) => v => { sk[k] = v; app.save(); if (rerender) app.render(); };
    const support = sk.kind === 'support';
    const self = support && sk.target === 'self';
    const tile = support && sk.target === 'tile';
    const map = ['mapLine', 'mapArea'].includes(sk.attackMode);
    const gauges = u ? gaugesFor(app.data, u) : [], cost = gauges.find(g => g.id === sk.cost?.gauge);
    return h('div.tsrpg-skill',
        h('div.tsrpg-grid3',
            field('技能名', textInput(sk.name, set('name', true))),
            field('类型', select(KINDS, sk.kind, v => {
                sk.kind = v;
                sk.target = v === 'support' ? 'ally' : 'enemy';
                if (v === 'support') sk.attackMode = 'normal';
                app.save(); app.render();
            })),
            support
                ? field('作用对象', select(TARGETS, sk.target, set('target', true)))
                : field('威力 %', numInput(sk.power, set('power'), { min: 0, step: 10 })),
        ),
        u?.skills?.includes(sk) ? h('div.tsrpg-row',
            h('span.tsrpg-label', '学会等级'),
            h('div', { style: { width: '90px' } }, numInput(sk.learn || 0, v => { sk.learn = v; normalizeSkill(sk); app.save(); app.render(); }, { min: 0, max: 999 })),
            sk.learn > skillLevel(u) ? checkbox('提前解锁', !!sk.early, on => { setEarly(sk, on); app.save(); app.render(); }, '不等升级，现在就能使用') : null,
            h('small', { class: sk.learn && u.squad && !isGrowing(u) && !knows(sk, skillLevel(u)) ? 'tsrpg-warn' : 'tsrpg-muted' }, !sk.learn ? '0＝一开始就会' : u.squad && !isGrowing(u) && !knows(sk, skillLevel(u)) ? '这个角色没有开启成长，等级不会提高，只能提前解锁' : `${learnState(u, sk)}；${u.squad ? '按成长的等级计算' : '按关卡等级计算'}`)) : null,
        support ? null : h('div.tsrpg-grid2',
            field('攻击方式', select([['normal', '普通技能'], ['mapLine', 'MAP：直线路径攻击'], ['mapArea', 'MAP：指定地块范围攻击']], sk.attackMode, v => {
                sk.attackMode = v;
                if (v === 'mapArea') sk.radius = Math.max(1, Number(sk.radius) || 1);
                app.save(); app.render();
            })),
            map ? field('MAP作用对象', select([['all', '敌我全部（不伤害自己）'], ['enemy', '仅敌方']], sk.mapTargets, set('mapTargets', true))) : null),
        map ? h('small.tsrpg-muted', 'MAP不触发反击或后手交换；同时攻击所有覆盖目标。默认会误伤友军，可切换为仅敌方。') : null,
        tile ? h('small.tsrpg-muted', '传送：点击射程内的空地，施法者瞬间移动过去，无视路径和移动消耗（落脚地形伤害照常）。下方的效果作用于施法者自己，可以不添加。') : null,
        support ? h('div.tsrpg-row',
            checkbox('速攻', !!sk.quick, set('quick', true), '选中角色后随时使用（移动前后都可以），不消耗行动；每回合最多使用一次'),
            sk.quick ? null : checkbox('移动前可用', isPreMove(sk), v => { sk.preMove = v; normalizeSkill(sk); app.save(); app.render(); }, '还没移动时释放，会用掉本次的攻击 / 技能机会，但之后仍能移动；提高移动力的技能默认开启'),
            h('small.tsrpg-muted', sk.quick ? '速攻：不消耗行动和攻击机会，每回合一次；敌方 AI 会在行动前使用' : isPreMove(sk) ? '移动前可用：用完还能移动，但不能再攻击或使用其他技能；移动后再用则直接结束行动' : '用完就结束行动，不能再移动')) : null,
        h('div.tsrpg-grid5',
            self || sk.attackMode === 'mapLine' ? null : field('射程最小', numInput(sk.rangeMin, set('rangeMin'), { min: 0 }), '0＝可以对自己所在格使用'),
            self || sk.attackMode === 'mapLine' ? null : field('射程最大', numInput(sk.rangeMax, set('rangeMax'), { min: 0 })),
            sk.attackMode === 'mapLine' ? field('直线长度', numInput(sk.lineLength, set('lineLength'), { min: 1, max: 100 }), '从自己向上下左右延伸；点击方向上的任一格') : self || tile ? null : field('范围半径', numInput(sk.radius, set('radius'), { min: sk.attackMode === 'mapArea' ? 1 : 0 }), '按格子距离计算菱形范围；普通技能0＝单体'),
            field('冷却回合', numInput(sk.cooldown, set('cooldown'), { min: 0 }), '每 N 回合可用一次；0 或 1＝每回合可用'),
            field('次数', numInput(sk.uses, set('uses'), { min: 0 }), '每场战斗；0＝无限'),
        ),
        support && sk.target !== 'enemy' ? null : skillTypeRow(app, u, sk, set('typeId', true)),
        gauges.length ? h('div.tsrpg-row',
            h('span.tsrpg-label', '消耗变量'),
            select([['', '不消耗'], ...gauges.map(g => [g.id, g.name])], cost?.id || '', v => {
                const g = gauges.find(x => x.id === v);
                if (g) sk.cost = { gauge: g.id, amount: sk.cost?.amount || g.max }; else delete sk.cost;
                app.save(); app.render();
            }),
            cost ? h('label.tsrpg-inline', numInput(sk.cost.amount, v => { sk.cost.amount = Math.max(1, Math.min(cost.max, Math.round(v))); app.save(); app.render(); }, { min: 1, max: cost.max }), h('small', `/ ${cost.max}`)) : null) : null,
        support && sk.target !== 'enemy' ? null : h('div.tsrpg-row',
            h('span.tsrpg-label', '命中修正 %'),
            h('div', { style: { width: '90px' } }, numInput(sk.hitMod, set('hitMod'), { min: -100, max: 100, step: 5 })),
            checkbox('必中（无视闪避）', sk.sureHit, set('sureHit', true)),
            checkbox('可以对空', sk.antiAir, set('antiAir', true), '例如火球：战斗规则中「飞行单位」设为「只能被对空攻击打到」时，只有对空的技能能打到飞行单位（范围技能也只波及对空能打到的单位）'),
            support || map ? null : checkbox('无法被反击', !!sk.noCounter, set('noCounter', true), '目标不能反击这个技能，仍可以防御'),
            h('small.tsrpg-muted', '对友方的技能必定命中'),
        ),
        h('div.tsrpg-label', support ? '效果' : '附加效果（命中且未被击败的目标获得）'),
        sk.effects.map(e => effectRow(app, sk, e)),
        h('div.tsrpg-row',
            button('添加效果', () => {
                const type = support ? (sk.target === 'enemy' ? 'atk_down' : 'heal') : 'def_down';
                sk.effects.push({ type, value: EFFECTS[type].value, turns: EFFECTS[type].instant ? 0 : 2 });
                app.save(); app.render();
            }, { icon: 'fa-plus' }),
            support && !tile && !sk.effects.length && !sk.gauges?.length ? h('small.tsrpg-warn', '辅助技能至少需要一个效果') : null,
        ),
        gaugeRows(app, sk, () => { app.save(); app.render(); }, h('div.tsrpg-label', '影响目标的变量（正数恢复，负数减少；只对启用了该变量的角色有效）')),
        h('div.tsrpg-row',
            textInput(sk.desc, set('desc'), '技能描述（会告诉 LLM，用于描写）'),
            button('', () => { onRemove(); app.save(); app.render(); }, { icon: 'fa-trash', cls: 'danger', title: '删除技能' }),
        ),
    );
}

function wbBinder(app, u) {
    const ed = app.ed;
    const book = ed.wbBook ?? u.wb?.book ?? '';
    const bookSel = select([['', '— 选择世界书 —']], '', v => { ed.wbBook = v; app.render(); });
    const entrySel = select([['', '— 选择条目 —']], '', async v => {
        if (!v) return;
        const entries = await ST.loadBookEntries(book);
        const e = entries.find(x => String(x.uid) === v);
        if (!e) return;
        u.wb = { book, uid: e.uid, label: e.label, keys: e.keys };
        ed.wbBook = null;
        app.save(); app.render();
    });
    const status = h('div.tsrpg-muted');

    ST.listWorldBooks().then(names => {
        names.forEach(n => bookSel.append(h('option', { value: n }, n)));
        bookSel.value = book;
        if (book && !names.includes(book)) status.textContent = `⚠ 世界书「${book}」不存在或未加载`;
    }).catch(() => { status.textContent = '无法读取世界书列表'; });

    if (book) {
        ST.loadBookEntries(book, true).then(entries => {
            entries.forEach(e => entrySel.append(h('option', { value: String(e.uid) }, `${e.label}${e.keys.length ? `  [${e.keys.slice(0, 3).join(', ')}]` : ''}${e.disabled ? '（已禁用）' : ''}`)));
            if (u.wb?.book === book) entrySel.value = String(u.wb.uid);
            if (u.wb?.book === book && !entries.some(e => e.uid === u.wb.uid)) status.textContent = '⚠ 绑定的条目已不存在';
        }).catch(err => { status.textContent = `读取条目失败：${err.message || err}`; });
    }

    return h('div',
        h('div.tsrpg-grid2', field('世界书', bookSel), field('条目', entrySel)),
        u.wb ? h('div.tsrpg-row',
            h('span', h('i.fa-solid.fa-link'), ` 已绑定：${u.wb.book} › ${u.wb.label}`, u.wb.keys?.length ? h('small.tsrpg-muted', `  关键词：${u.wb.keys.join(', ')}`) : null),
            h('div.tsrpg-spacer'),
            button('用条目名命名', () => { u.name = u.wb.label; app.save(); app.render(); }, { icon: 'fa-signature' }),
            button('刷新', async () => {
                const e = (await ST.loadBookEntries(u.wb.book, true)).find(x => x.uid === u.wb.uid);
                if (!e) return toast('warning', '条目已不存在');
                Object.assign(u.wb, { label: e.label, keys: e.keys }); app.save(); app.render();
            }, { icon: 'fa-rotate', title: '重新读取条目名称与关键词' }),
            button('解除', () => { u.wb = null; app.save(); app.render(); }, { icon: 'fa-link-slash', cls: 'danger' }),
        ) : h('div.tsrpg-muted', '绑定后，发送战斗描写时会带上条目的第一个关键词，从而触发该世界书条目；也可在设置中选择把条目内容注入战场状态。'),
        status,
    );
}

// ================================================================ 兵种

function typeOf(app, id) {
    return id ? (app.data.unitTypes || []).find(t => t.id === id) || null : null;
}

function typeBadge(t) {
    if (!t) return null;
    const color = t.color || '#78909c';
    return h('span.tsrpg-type-badge', { style: { background: color, color: contrast(color) }, title: t.desc || t.name }, t.name);
}

export function renderTypesTab(app, root) {
    clear(root);
    const ed = app.ed;
    const types = app.data.unitTypes ||= [];
    if (!types.some(t => t.id === ed.typeId)) ed.typeId = types[0]?.id || null;
    const cur = types.find(t => t.id === ed.typeId);
    const list = h('div.tsrpg-list', { 'data-scroll': 'types-list' },
        button('新建兵种', () => {
            const t = makeUnitType(); types.push(t); ed.typeId = t.id; app.save(); app.render();
        }, { icon: 'fa-plus' }),
        button('添加模板', () => {
            const preset = unitTypePreset();
            if (!confirm(`添加 ${preset.map(t => `「${t.name}」`).join('')} 四个兵种和它们之间的克制关系？已有兵种不受影响。`)) return;
            types.push(...preset); ed.typeId = preset[0].id; app.save(); app.render();
        }, { icon: 'fa-wand-magic-sparkles', title: '战士 / 坦克 / 侦察 / 射手' }),
        types.map(t => listItem(t.id === ed.typeId, () => { ed.typeId = t.id; app.render(); },
            typeBadge(t), h('small.tsrpg-muted', ` ${app.data.units.filter(u => u.typeId === t.id).length} 个单位`))),
    );
    root.append(profileNote(app));
    root.append(h('div.tsrpg-editor', list, h('div.tsrpg-form', { 'data-scroll': `types-form-${cur?.id || ''}` },
        cur ? typeForm(app, cur) : h('div.tsrpg-empty', '兵种是单位的分类（如侦察、坦克、战士），可以设置兵种之间的克制关系。新建一个兵种，或点「添加模板」。'),
        types.length ? matchupMatrix(app) : null)));
}

const VS_FIELDS = [['dmg', '伤害倍率 %', 100, { min: 0, step: 10 }], ['hit', '命中修正 %', 0, { min: -100, max: 100, step: 5 }], ['tough', '韧性消耗倍数', 1, { min: 0, max: 10 }]];

function typeForm(app, t) {
    const types = app.data.unitTypes;
    const set = (k, rerender = false) => v => { t[k] = v; app.save(); if (rerender) app.render(); };
    const snapshot = { unitTypes: battleUnitTypes(types) };
    const edit = (d, key) => v => {
        const vs = t.vs[d.id] = { dmg: 100, hit: 0, tough: 1, ...(t.vs[d.id] || {}), [key]: v };
        if (isNeutralMatchup(matchup({ unitTypes: battleUnitTypes([t]) }, { typeId: t.id }, { typeId: d.id }))) delete t.vs[d.id];
        else t.vs[d.id] = vs;
        app.save(); app.render();
    };
    // 没有内容的强力效果不留字段
    const tidy = d => {
        const vs = t.vs[d.id];
        if (!vs) return;
        if (!vs.noCounter) delete vs.noCounter;
        if (!(vs.drain > 0)) delete vs.drain;
        if (!vs.effects?.length) delete vs.effects;
        if (isNeutralMatchup(matchup({ unitTypes: battleUnitTypes([t]) }, { typeId: t.id }, { typeId: d.id }))) delete t.vs[d.id];
    };
    const change = (d, key) => v => { edit(d, key)(v); tidy(d); app.save(); app.render(); };
    /** 更强的克制效果：无法反击、削减韧性、命中附加减益 */
    const strong = (d, m) => {
        const list = t.vs[d.id]?.effects || [], add = type => change(d, 'effects')([...list, { type, value: EFFECTS[type].value ?? 0, turns: 1 }]);
        const has = type => list.some(e => e.type === type);
        return h('div.tsrpg-vs-more',
            h('div.tsrpg-row',
                checkbox('对方无法反击', !!m.noCounter, change(d, 'noCounter'), '攻击它时，对方只能防御或承受；后手武器也不会被它先攻'),
                h('label.tsrpg-inline', '命中后削减韧性', numInput(m.drain || 0, change(d, 'drain'), { min: 0, max: 10 }), h('small', '点'))),
            h('small.tsrpg-muted', '削减韧性不管对方有没有防御都生效；韧性归零后只能承受攻击，直到它的下一回合。'),
            list.map(e => effectRow({ ...app, save: () => { tidy(d); app.save(); }, render: () => app.render() }, { effects: list }, e, MATCHUP_EFFECTS)),
            h('div.tsrpg-row',
                has('break') ? null : button('破防', () => add('break'), { icon: 'fa-burst', title: EFFECTS.break.help }),
                button('添加命中效果', () => add(['def_down', 'atk_down', 'mov_down', 'poison'].find(x => !has(x)) || 'def_down'), { icon: 'fa-plus' }),
                h('small.tsrpg-muted', '攻击命中且没有击败对方时附加，反击命中也算。')));
    };
    const users = app.data.units.filter(u => u.typeId === t.id);
    return groupSections(h('div',
        h('div.tsrpg-row', h('b.tsrpg-form-title', t.name), h('div.tsrpg-spacer'),
            button('删除', () => {
                if (!confirm(`删除兵种「${t.name}」？使用它的 ${users.length} 个单位会变为无兵种，按它计算克制的技能改回单位自己的兵种。`)) return;
                types.splice(types.indexOf(t), 1);
                for (const o of types) delete o.vs?.[t.id];
                for (const u of users) u.typeId = '';
                for (const s of [...app.data.units.flatMap(u => u.skills || []), ...app.data.maps.flatMap(mapSkills), ...app.data.gauges.flatMap(g => (g.specials || []).map(x => x.skill))]) if (s.typeId === t.id) delete s.typeId;
                app.save(); app.render();
            }, { icon: 'fa-trash', cls: 'danger' })),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-id-card'), ' 基本信息'),
        h('div.tsrpg-grid2',
            field('名称', textInput(t.name, set('name', true))),
            field('标签颜色', h('div.tsrpg-row',
                h('input', { type: 'color', value: t.color || '#78909c', onchange: e => set('color', true)(e.target.value) }),
                button('', () => set('color', true)(''), { icon: 'fa-rotate-left', title: '默认颜色' })))),
        field('描述（会告诉 LLM）', textArea(t.desc, set('desc'), 2, '例如：轻装快速、视野开阔，擅长突袭射手')),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-crosshairs'), ` 「${t.name}」攻击其他兵种时`),
        h('small.tsrpg-muted', '伤害倍率：100＝不变，150＝伤害×1.5；命中修正：加在命中率上；韧性消耗倍数：对方每次防御或反击消耗的韧性（默认 1，0＝招架不消耗，2＝一次耗两点）。点每行右边的「效果」可以加上无法反击、破防、削减韧性等更强的克制。普通攻击、技能和反击都适用，未设置的组合不受影响。'),
        h('div.tsrpg-vs-table',
            h('div.tsrpg-vs-row.head', h('span', '防守方'), VS_FIELDS.map(([, label]) => h('span', label)), h('span', '')),
            types.map(d => {
                const m = matchup(snapshot, { typeId: t.id }, { typeId: d.id });
                const open = app.ed.vsOpen === `${t.id}/${d.id}`, extra = m.noCounter || m.drain || m.effects;
                return [h(`div.tsrpg-vs-row${isNeutralMatchup(m) ? '' : '.set'}`,
                    h('span', typeBadge(d)),
                    VS_FIELDS.map(([key, , , opts]) => numInput(m[key], edit(d, key), opts)),
                    h('div.tsrpg-vs-tools',
                        button(open ? '收起' : '效果', () => { app.ed.vsOpen = open ? null : `${t.id}/${d.id}`; app.render(); }, { cls: extra ? 'primary' : '', title: '更强的克制效果：无法反击、破防、削减韧性等' }),
                        isNeutralMatchup(m) ? null : button('', () => { delete t.vs[d.id]; app.save(); app.render(); }, { icon: 'fa-rotate-left', title: '恢复为无克制' }))),
                    open ? strong(d, m) : extra ? h('small.tsrpg-vs-note', matchupLabel({ ...m, dmg: 100, hit: 0, tough: 1 })) : null];
            })),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-shield-halved'), ` 其他兵种攻击「${t.name}」时`),
        types.map(a => {
            const label = matchupLabel(matchup(snapshot, { typeId: a.id }, { typeId: t.id }));
            return label ? h('div.tsrpg-row', typeBadge(a), h('span', `→ ${t.name}：${label}`)) : null;
        }),
        types.some(a => !isNeutralMatchup(matchup(snapshot, { typeId: a.id }, { typeId: t.id }))) ? null : h('div.tsrpg-muted', '没有兵种克制它。'),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-users'), ' 使用这个兵种的单位'),
        users.length ? h('div.tsrpg-row', users.map(u => h('a.tsrpg-link.tsrpg-type-user', { onclick: () => { app.ed.unitId = u.id; app.setTab('units'); } }, renderToken({ ...u, maxHp: 0 }), ` ${u.name}`)))
            : h('div.tsrpg-muted', '还没有单位使用。在「单位」页选择兵种。'),
    ));
}

/** 克制总览：行＝攻击方，列＝防守方，格子显示伤害倍率（悬停看完整设置） */
function matchupMatrix(app) {
    const types = app.data.unitTypes;
    const snapshot = { unitTypes: battleUnitTypes(types) };
    return h('div.tsrpg-matrix-wrap',
        h('div.tsrpg-section-title', '克制总览', h('small.tsrpg-muted', '（行＝攻击方，列＝防守方；★＝有无法反击、破防等效果；点击切换编辑的兵种）')),
        h('table.tsrpg-matrix',
            h('tr', h('th', '攻 \ 守'), types.map(d => h('th', typeBadge(d)))),
            types.map(a => h('tr',
                h('th', typeBadge(a)),
                types.map(d => {
                    const m = matchup(snapshot, { typeId: a.id }, { typeId: d.id });
                    const cls = m.dmg > 100 ? '.adv' : m.dmg < 100 ? '.dis' : '';
                    return h(`td${cls}${a.id === app.ed.typeId ? '.cur' : ''}`, { title: matchupLabel(m) || '无克制', onclick: () => { app.ed.typeId = a.id; app.render(); } },
                        isNeutralMatchup(m) ? '·' : `${m.dmg}%${m.hit ? ` ${m.hit > 0 ? '+' : ''}${m.hit}` : ''}${m.tough !== 1 ? ` 🛡×${m.tough}` : ''}${m.noCounter || m.drain || m.effects ? ' ★' : ''}`);
                })))));
}

// ================================================================ 地形

export function renderTerrainsTab(app, root) {
    clear(root);
    const s = app.settings, ed = app.ed;
    if (!app.data.terrains.some(t => t.id === ed.terrainId)) ed.terrainId = app.data.terrains[0]?.id || null;
    const cur = app.data.terrains.find(t => t.id === ed.terrainId);
    const list = h('div.tsrpg-list',
        button('新建地形', () => {
            const t = { id: uid('ter'), name: '新地形', symbol: '', color: '#a1887f', moveCost: 1, passable: true, flyable: true, defBonus: 0, healPct: 0, desc: '' };
            app.data.terrains.push(t); ed.terrainId = t.id; app.save(); app.render();
        }, { icon: 'fa-plus' }),
        select([['', '＋ 按区域添加…'], ...Object.entries(TILE_REGIONS).map(([id, r]) => [id, `${r.name}（${r.tiles.length} 种）`])], '', region => {
            if (!region) return;
            const added = addRegionTerrains(app.data.terrains, region, () => uid('ter'));
            if (added.length) { ed.terrainId = added[0].id; app.save(); }
            toast(added.length ? 'success' : 'info', added.length ? `已添加${TILE_REGIONS[region].name}地形：${added.map(t => t.name).join('、')}` : `${TILE_REGIONS[region].name}的地形都已经有了`);
            app.render();
        }),
        app.data.terrains.map(t => listItem(t.id === ed.terrainId, () => { ed.terrainId = t.id; app.render(); },
            terrainSwatch(t), h('span', t.name))),
    );
    root.append(profileNote(app));
    list.setAttribute('data-scroll', 'terrains-list');
    root.append(h('div.tsrpg-editor', list, h('div.tsrpg-form', { 'data-scroll': `terrains-form-${cur?.id || ''}` }, cur ? terrainForm(app, cur) : null)));
}

function tilePicker(app, t) {
    const pick = id => { t.tile = id; app.save(); app.render(); };
    const item = (id, look, name) => h(`div.tsrpg-tile-option${(t.tile || '') === id ? '.active' : ''}`, { onclick: () => pick(id), title: name }, terrainSwatch(look), h('small', name));
    return h('details.tsrpg-tile-picker', { open: !!app.ed.tilesOpen, ontoggle: e => { app.ed.tilesOpen = e.target.open; } },
        h('summary', '地块图：', terrainSwatch(t), ` ${TILES[t.tile] ? `${TILE_REGIONS[TILES[t.tile].region].name} · ${TILES[t.tile].name}` : '无（颜色＋符号）'}`, h('small.tsrpg-muted', ' 点击更换；只改变外观，不影响数值')),
        h('div.tsrpg-tile-options', item('', { ...t, tile: '' }, '无')),
        Object.values(TILE_REGIONS).map(r => [h('small.tsrpg-muted', r.name),
            h('div.tsrpg-tile-options', r.tiles.map(id => item(id, { color: TILES[id].color, symbol: TILES[id].symbol, tile: id }, TILES[id].name)))]));
}

function terrainForm(app, t) {
    const s = app.settings;
    const set = (k, rerender = false) => v => { t[k] = v; app.save(); if (rerender) app.render(); };
    return groupSections(h('div',
        h('div.tsrpg-row', h('b.tsrpg-form-title', t.name), h('div.tsrpg-spacer'),
            button('删除', () => {
                if (app.data.terrains.length <= 1) return toast('warning', '至少保留一种地形');
                const fallback = app.data.terrains.find(x => x !== t);
                if (!confirm(`删除地形「${t.name}」？地图上使用它的格子会变为「${fallback.name}」。`)) return;
                app.data.terrains.splice(app.data.terrains.indexOf(t), 1);
                app.data.maps.forEach(m => { m.tiles = m.tiles.map(id => id === t.id ? fallback.id : id); });
                app.save(); app.render();
            }, { icon: 'fa-trash', cls: 'danger' })),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-mountain-sun'), ' 基本属性'),
        h('div.tsrpg-grid3',
            field('名称', textInput(t.name, set('name', true))),
            field('符号', textInput(t.symbol, set('symbol', true), '如 ♣ ≈ ▲'), '没有地块图时显示在格子上'),
            field('颜色', h('input', { type: 'color', value: t.color, onchange: e => set('color', true)(e.target.value) })),
        ),
        tilePicker(app, t),
        h('div.tsrpg-grid4',
            field('移动消耗', numInput(t.moveCost, set('moveCost'), { min: 0.1, step: 0.1 }), '进入此格消耗的移动力；可以是小数，0.5＝在此地形上移动距离翻倍'),
            field('减伤 %', numInput(t.defBonus, set('defBonus'), { min: -100, max: 100 }), '站在此格时受到伤害的减免（可为负）'),
            field('闪避加成 %', numInput(t.avoid ?? 0, set('avoid'), { min: -100, max: 100 }), '站在此格时，敌人对它的命中率降低（可为负）'),
            field('回合回复 %', numInput(t.healPct, set('healPct'), { min: 0, max: 100 }), '回合开始时恢复最大 HP 的比例'),
        ),
        h('div.tsrpg-row',
            checkbox('步行可通过', t.passable, set('passable')),
            checkbox('飞行可通过', t.flyable, set('flyable')),
        ),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-fire'), ' ', '地形伤害'),
        h('div.tsrpg-grid4',
            field('落脚扣血', numInput(t.enterDamage ?? 0, set('enterDamage'), { min: 0 }), '移动终点落在此格时扣除固定HP'),
            field('落脚扣血 %', numInput(t.enterDamagePct ?? 0, set('enterDamagePct'), { min: 0, max: 100 }), '按最大HP计算，与固定伤害相加'),
            field('回合扣血', numInput(t.turnDamage ?? 0, set('turnDamage'), { min: 0 }), '该单位所属阵营阶段开始时扣血'),
            field('回合扣血 %', numInput(t.turnDamagePct ?? 0, set('turnDamagePct'), { min: 0, max: 100 }), '按最大HP计算，与固定伤害相加'),
        ),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-wand-magic-sparkles'), ' ', '落脚效果'),
        (t.effects ||= []).length ? t.effects.map(e => effectRow(app, t, e, TERRAIN_EFFECTS)) : h('small.tsrpg-muted', '单位落在此格时（移动终点、传送、召回）获得的效果，例如沼泽「封印防御」、毒雾「中毒」、圣泉「临时HP」。'),
        h('div.tsrpg-row', button('添加落脚效果', () => { t.effects.push({ type: 'seal_defend', value: 0, turns: 1 }); app.save(); app.render(); }, { icon: 'fa-plus' })),
        checkbox('地形伤害和落脚效果也影响飞行单位', t.damageFlying ?? false, set('damageFlying')),
        h('small.tsrpg-muted', '地形伤害可致死，不受防御减免；伤害和落脚效果只结算落脚格，不计算沿途经过的格子。落脚效果的回合数在该单位自己阵营的阶段开始时减 1。'),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-eye'), ' ', '视野（战争迷雾）'),
        h('div.tsrpg-grid3',
            field('视野加成', numInput(t.visionBonus ?? 0, set('visionBonus'), { min: -10, max: 10 }), '站在此格的单位视野增减（格），例如山地 +2'),
            field('隐蔽距离', numInput(t.conceal ?? 0, set('conceal'), { min: 0, max: 20 }), '站在此格的单位只能被这么近的敌人发现；0＝不隐蔽，1＝只有相邻才能发现。飞行单位不受隐蔽'),
            h('div', checkbox('遮挡视线', blocksSight(t), set('blockSight'), '视线无法穿过此格（例如城墙）'))),
        h('small.tsrpg-muted', '只在开启了战争迷雾的地图上生效。'),
        field('描述（会告诉 LLM）', textArea(t.desc, set('desc'), 2, '例如：湍急的河流，水声隆隆')),
    ));
}

// ================================================================ 地图

let painting = false;
let afterPaint = null; // 松开鼠标后要做的事（目标区域画完后刷新下方的格数）
let lastPaint = null;
window.addEventListener('mouseup', () => { painting = false; lastPaint = null; const done = afterPaint; afterPaint = null; done?.(); });

export function renderMapsTab(app, root) {
    clear(root);
    const s = app.settings, ed = app.ed;
    if (!app.data.maps.some(m => m.id === ed.mapId)) ed.mapId = app.data.maps[0]?.id || null;
    const cur = app.data.maps.find(m => m.id === ed.mapId);
    const list = h('div.tsrpg-list',
        button('新建地图', () => {
            const m = makeMap({ tiles: undefined });
            m.tiles = new Array(m.w * m.h).fill(app.data.terrains[0]?.id || 'plain');
            app.data.maps.push(m); ed.mapId = m.id; app.save(); app.render();
        }, { icon: 'fa-plus' }),
        app.data.maps.map(m => listItem(m.id === ed.mapId, () => { ed.mapId = m.id; app.render(); }, h('span', stageLabel(app.data, m)), h('small.tsrpg-muted', ` ${m.w}×${m.h}`))),
    );
    root.append(profileNote(app));
    list.setAttribute('data-scroll', 'maps-list');
    root.append(h('div.tsrpg-editor.wide', list, h('div.tsrpg-form', { 'data-scroll': `maps-form-${cur?.id || ''}` }, cur ? mapForm(app, cur) : h('div.tsrpg-empty', '新建一张地图吧。'))));
}

function resizeMap(m, w, h2, fill) {
    w = Math.max(3, Math.min(40, w | 0)); h2 = Math.max(3, Math.min(40, h2 | 0));
    const tiles = new Array(w * h2).fill(fill);
    for (let y = 0; y < Math.min(h2, m.h); y++) for (let x = 0; x < Math.min(w, m.w); x++) tiles[y * w + x] = m.tiles[y * m.w + x];
    m.tiles = tiles; m.w = w; m.h = h2;
    m.placements = m.placements.filter(p => p.x < w && p.y < h2);
    m.reinforcements = (m.reinforcements || []).filter(r => r.x < w && r.y < h2);
    if (m.zone) setZone(m, m.zone);
    if (m.script) setScript(m, m.script); // 超出的地点裁掉，援军挪到边缘
}

const TURNS_LABEL = {
    annihilate: ['回合限制', '0＝不限；超过回合数仍未歼灭敌人即失败'],
    defend: ['坚守回合数', '坚守到该回合结束即胜利；0＝必须击退所有敌人'],
    assault: ['回合限制', '0＝不限；超过回合数仍未摧毁关键目标即失败'],
    escape: ['回合限制', '0＝不限；超过回合数仍未抵达即失败'],
    stealth: ['回合限制', '0＝不限；超过回合数仍未抵达即失败'],
    escort: ['回合限制', '0＝不限；超过回合数仍未送到即失败'],
    capture: ['回合限制', '0＝不限；超过回合数仍未占满即失败'],
    chase: ['回合限制', '0＝不限；超过回合数仍未击败目标即失败'],
};
const MISSION_HELP = {
    annihilate: '击败所有敌人（包括后续增援）。敌人会寻找最近的角色攻击。',
    defend: '放置我方/友军的「★ 关键目标」（如城门、平民）。敌人会朝它们前进并攻击，只在被挡住时攻击挡路的角色。被摧毁的数量达到下方设置即失败。',
    assault: '放置至少一个敌方「★ 关键目标」（如水晶、旗帜），全部摧毁即胜利。可配合增援让敌人源源不断。',
    escape: '我方角色停在目标区域里（行动结束后）算抵达，人数够了就胜利，不必击败所有敌人。勾选了「★ 关键目标」的我方角色必须抵达，倒下即失败。可配合增援制造追兵。',
    stealth: '不被发现地让我方角色停进目标区域。被发现之前，敌人不会攻击，只按固定规律巡逻，并且只看得见面前 3 格宽、深度等于「视野」的矩形；墙会挡住视线，树丛等隐蔽地形只在近处被看见。我方行动结束时站在警戒范围里，或攻击敌人却没有击倒，就算被发现。',
    escort: '放置一名我方/友军的「★ 关键目标」角色，全部送到目标区域即胜利。友军会自己前进，敌人会优先攻击他们；AI 行为设为「逃跑」或「远程游击」时会先躲开危险，前面安全了才走，其他行为会直接往前走。',
    capture: '每回合结束时，全部据点里都有我方或友军、并且没有敌人，就累计一回合，中断后不清零。相连的格子算一处，画成分开的几块就是多处据点。敌人也会分人来抢。',
    chase: '放置一名敌方的「★ 关键目标」角色，他会朝目标区域逃跑，进入就算逃脱。全部击败即胜利，其他敌人不必理会。站在他的路上可以挡住去路。',
};

const ZONE_HELP = '在地图上方选「目标区域」工具，点击或拖动画出格子，再点一次取消。';
const LOSS_LABEL = { defend: '被摧毁几个算失败', escort: '倒下几人算失败', chase: '逃脱几人算失败' };

function guardCount(app, m, ms) {
    const chase = ms.type === 'chase';
    const defs = new Map(app.data.units.map(u => [u.id, u]));
    return (m.placements || []).filter(p => { const d = defs.get(p.unitId); return d && (d.side === 'enemy') === chase && d.keyTarget; }).length;
}

function fogEditor(app, m) {
    m.fog ||= { enabled: false, ai: true };
    const set = k => v => { m.fog[k] = v; app.save(); app.render(); };
    // 返回数组：由外层表单分组成卡片
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-smog'), ' 战争迷雾'),
        h('div.tsrpg-row',
            checkbox('开启战争迷雾', m.fog.enabled, set('enabled')),
            m.fog.enabled ? checkbox('敌方 AI 也受迷雾限制', m.fog.ai !== false, set('ai'), '开启：敌人只追踪看得见的我方单位，看不到时前往最后发现的位置，并在附近搜索几回合；关闭：敌人知道所有我方单位的位置') : null),
        h('small.tsrpg-muted', m.fog.enabled
            ? '我方与友军共享视野，只能看到视野内的敌人（单位的「视野」属性、地形的视野加成 / 隐蔽 / 遮挡视线）。地形始终可见。看不见的敌人不能被选为攻击或单体技能目标，移动途中撞上会遭遇伏击；攻击会暴露位置直到对方下一阶段开始。LLM 也只会读到我方看得见的敌人。'
            : '开启后，只能看到己方视野内的敌人，侦察、埋伏和照明会变得重要。')];
}

/** 等级输入框：0 显示为空，表示不单独设定 */
function levelInput(value, placeholder, onchange) {
    const el = numInput(value || '', v => onchange(cleanLevel(v)), { min: 0, max: 999 });
    el.placeholder = placeholder;
    return el;
}

const setLevel = (o, k, v) => { if (v) o[k] = v; else delete o[k]; };

/** 敌人与友军的等级：整张地图的默认值，以及单独设定 */
function levelsEditor(app, m) {
    const defs = new Map(app.data.units.map(u => [u.id, u]));
    const placed = m.placements.map(p => ({ p, d: defs.get(p.unitId) })).filter(x => canSetLevel(x.d));
    const save = () => { app.save(); app.render(); };
    const side = (k, label) => field(label, levelInput(m.levels?.[k], '资料卡数值', v => {
        m.levels = { ...m.levels };
        setLevel(m.levels, k, v);
        if (!Object.keys(m.levels).length) delete m.levels;
        save();
    }), '留空＝使用资料卡的数值');
    const squad = app.data.units.filter(isGrowing).map(u => growthConfig(u.growth).level);
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-layer-group'), ' 敌人与友军的等级'),
        h('div.tsrpg-grid2', side('enemy', '敌人等级'), side('ally', '友军等级')),
        h('small.tsrpg-muted', `同一个单位可以在不同地图里有不同等级，增援也使用这里的等级。小队成员按自己的成长，建筑不受影响。${squad.length ? `小队现在是 Lv.${[...new Set([Math.min(...squad), Math.max(...squad)])].join('–')}。` : ''}每级提高多少在「单位」页的「关卡等级」里设置。`),
        placed.length ? h('details.tsrpg-details', { open: placed.some(x => x.p.level) || !!app.ed.levelsOpen, ontoggle: e => { app.ed.levelsOpen = e.target.open; } },
            h('summary', '单独设定某个单位的等级'),
            h('div.tsrpg-levels', placed.map(({ p, d }) => {
                const lv = mapLevel(m.levels, d, p.level), gain = gainText(levelBonus(d, lv));
                return h('label.tsrpg-level-row', renderToken({ ...d, maxHp: 0 }),
                    h('span', `${d.name} (${p.x + 1},${p.y + 1})`, h('br'), h('small.tsrpg-muted', lv ? `Lv.${lv}${gain ? ` ${gain}` : ''}` : '资料卡数值')),
                    levelInput(p.level, cleanLevel(m.levels?.[d.side]) ? String(cleanLevel(m.levels[d.side])) : '—', v => { setLevel(p, 'level', v); save(); }));
            }))) : null];
}

/** 任务的目标与数值；主要任务和次要目标共用 */
function goalFields(app, m, ms, types, pickType, main = true) {
    const [label, hint] = TURNS_LABEL[ms.type] || TURNS_LABEL.annihilate;
    return h('div.tsrpg-grid3',
            field(main ? '任务类型' : '失败后转入', select(types, ms.type, pickType)),
            field(label, numInput(ms.turns, v => { ms.turns = Math.max(0, v); app.save(); }, { min: 0 }), main ? hint : `从转入时算起。${hint}`),
            ['escape', 'stealth'].includes(ms.type) ? field('需要抵达的人数', numInput(ms.need ?? 1, v => { ms.need = Math.max(0, Math.floor(v) || 0); app.save(); app.render(); }, { min: 0 }), '0＝所有还活着的我方角色') : null,
            ms.type === 'capture' ? field('需要控制几回合', numInput(ms.hold ?? 2, v => { ms.hold = Math.max(1, Math.floor(v) || 1); app.save(); app.render(); }, { min: 1 }), '累计计算，中断后不清零') : null,
            LOSS_LABEL[ms.type] ? field(LOSS_LABEL[ms.type], numInput(Math.max(1, Number(ms.lossLimit) || 1), v => { ms.lossLimit = Math.max(1, Math.floor(v) || 1); app.save(); }, { min: 1 }),
                `1＝任意一个就失败；大于等于关键目标数量时，全部才算失败。当前地图有 ${guardCount(app, m, ms)} 个${ms.type === 'chase' ? '敌方' : '我方/友军'}关键目标`) : null,
        );
}

/** 主要任务失败后转入的次要目标 */
function fallbackEditor(app, m) {
    const ms = m.mission, f = ms.fallback, save = () => { app.save(); app.render(); };
    const types = Object.entries(MISSION_NAMES).filter(([k]) => k !== ms.type && k !== 'stealth');
    const pickType = v => {
        if (v) ms.fallback = { type: v, turns: Number(f?.turns) || 0, ...(f?.noReward ? { noReward: true } : {}) }; else delete ms.fallback;
        if (ZONE_MISSIONS.has(v) && !m.zone) app.ed.tool = 'zone';
        save();
    };
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-code-branch'), ' 次要目标'),
        h('div.tsrpg-muted', '主要任务失败时不判负，而是转入这里的目标，完成了仍算胜利。我方全灭时照常战败。'),
        f ? goalFields(app, m, f, [['', '不设置'], ...types], pickType, false)
            : h('div.tsrpg-grid3', field('失败后转入', select([['', '不设置（直接战败）'], ...types], '', pickType))),
        f ? h('div.tsrpg-muted', MISSION_HELP[f.type]) : null,
        f && ms.type === 'stealth' ? checkbox('被发现后敌人持续追踪', ms.hunt !== false, on => { if (on) delete ms.hunt; else ms.hunt = false; save(); }, '开启：敌人和之后的增援一直知道我方位置，「原地迎击」的敌人也会主动追击，「固守不动」的仍守在原地。关闭：敌人保持原来的 AI 行为；战争迷雾中跑出视野可以甩掉他们') : null,
        f && m.reward ? checkbox('靠次要目标获胜时不发放通过奖励', f.noReward, on => { if (on) f.noReward = true; else delete f.noReward; save(); }, '仍会标记为已通过；之后完成主要任务可以再领取') : null];
}

const PATROLS = [['still', '原地不动'], ['turn', '每回合顺时针转身'], ['walk', '来回巡逻']];

/** 潜入战：每个敌人的朝向与巡逻规律 */
function guardEditor(app, m) {
    if (m.mission.type !== 'stealth') return null;
    const defs = new Map(app.data.units.map(u => [u.id, u]));
    const placed = m.placements.map(p => ({ p, d: defs.get(p.unitId) })).filter(x => x.d?.side === 'enemy');
    const change = (p, over) => {
        const next = guardSettings({ ...p, ...over });
        for (const k of ['look', 'patrol', 'leg']) delete p[k];
        Object.assign(p, next); app.save(); app.render();
    };
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-eye'), ' 敌人的朝向与巡逻'),
        h('div.tsrpg-muted', '红色斜纹是现在的警戒范围，橙色圆点是下一回合的警戒范围，箭头是下一步的去向。巡逻的敌人每回合沿朝向走最多 2 格，走完路线或被挡住时用一回合掉头。增援的敌人面向地图中央，原地不动。'),
        placed.length ? h('div.tsrpg-levels', placed.map(({ p, d }) => h('div.tsrpg-guard-row', renderToken({ ...d, maxHp: 0 }),
            h('span', `${d.name} (${p.x + 1},${p.y + 1})`),
            select([...(p.look ? [] : [['', '自动朝向']]), ...Object.keys(LOOKS).map(k => [k, LOOK_NAMES[k]])], p.look || '', v => change(p, { look: v })),
            d.kind === 'object' ? null : select(PATROLS, p.patrol || 'still', v => change(p, { patrol: v })),
            p.patrol === 'walk' ? h('label.tsrpg-muted', { title: '从起点往前走几格后回头，0＝走到被挡住为止' }, '路线 ', numInput(p.leg || 0, v => change(p, { leg: v }), { min: 0, max: 40 }), ' 格') : null)))
            : h('div.tsrpg-muted', '还没有放置敌人。')];
}

function missionEditor(app, m) {
    const s = app.settings;
    const ms = m.mission;
    const pickType = v => {
        ms.type = v;
        if (v === 'stealth') ms.fallback ||= { type: 'annihilate', turns: 0 }; // 被发现后默认转入歼灭战
        if (ms.fallback?.type === v) delete ms.fallback;
        if (ZONE_MISSIONS.has(v) && !m.zone) app.ed.tool = 'zone';
        app.save(); app.render();
    };
    const unitOpts = app.data.units.map(u => [u.id, `${u.name}（${SIDES.find(x => x[0] === u.side)?.[1]}）`]);
    const num = (w, k, min = 0, offset = 0) => numInput((Number(w[k]) || 0) + offset, v => { w[k] = Math.max(min, v - offset); app.save(); app.render(); }, { min: min + offset });
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-bullseye'), ' 任务'),
        goalFields(app, m, ms, Object.entries(MISSION_NAMES), pickType),
        h('div.tsrpg-muted', MISSION_HELP[ms.type]),
        usesZone(ms) ? h('div.tsrpg-row',
            h('span', { class: m.zone ? 'tsrpg-muted' : 'tsrpg-warn' }, m.zone ? `目标区域：${m.zone.length} 格${ms.type === 'capture' ? `，${zoneParts(m.zone).length} 处据点` : ''}。` : `还没有目标区域。${ZONE_HELP}`),
            m.zone ? button('清除目标区域', () => { setZone(m, null); app.save(); app.render(); }, { icon: 'fa-eraser' }) : null) : null,
        guardEditor(app, m),
        fallbackEditor(app, m),
        levelsEditor(app, m),
        fogEditor(app, m),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-people-group'), ' 增援', h('div.tsrpg-spacer'),
            button('添加增援', () => {
                m.reinforcements.push(makeWave({ unitId: app.data.units.find(u => u.side === 'enemy')?.id || app.data.units[0]?.id, x: m.w - 1, y: Math.floor(m.h / 2) }));
                app.save(); app.render();
            }, { icon: 'fa-plus' })),
        m.reinforcements.length ? m.reinforcements.map(w => h('div.tsrpg-skill',
            h('div.tsrpg-grid4',
                field('单位', select(unitOpts, w.unitId, v => { w.unitId = v; app.save(); app.render(); })),
                field('出现位置 X', num(w, 'x', 0, 1)),
                field('出现位置 Y', num(w, 'y', 0, 1)),
                field('每次数量', num(w, 'count', 1)),
            ),
            h('div.tsrpg-grid4',
                field('首次出现回合', num(w, 'startTurn', 1), '该回合的敌方/友军阶段结束时出现'),
                field('间隔回合', num(w, 'every', 0), '0＝只出现一次'),
                field('最多次数', num(w, 'times', 0), '0＝无限（间隔 > 0 时）'),
                canSetLevel(app.data.units.find(u => u.id === w.unitId)) ? field('等级', levelInput(w.level, '同上', v => { setLevel(w, 'level', v); app.save(); app.render(); }), '留空＝地图的默认等级') : null,
                h('div.tsrpg-row', button('删除', () => { m.reinforcements.splice(m.reinforcements.indexOf(w), 1); app.save(); app.render(); }, { icon: 'fa-trash', cls: 'danger' })),
            ),
        )) : h('div.tsrpg-muted', '没有增援。可以点「添加增援」，或用上方的「增援点」工具直接在地图上点选位置。'),
    ];
}

/** 挑战顺序、通过记录与通过奖励 */
function campaignEditor(app, m) {
    const p = app.data, done = () => { app.save(); app.render(); };
    const i = p.maps.indexOf(m), lock = lockedBy(p, m), clear = clearOf(p, m), no = stageNo(p, m);
    const move = d => () => { p.maps.splice(i, 1); p.maps.splice(i + d, 0, m); done(); };
    const r = m.reward || { xp: 0, items: [], text: '', repeat: false };
    const reward = change => { setReward(m, { ...r, ...change }); done(); };
    const names = p.items.map(x => [x.id, `${x.icon} ${x.name}`]);
    const swap = (x, next) => reward({ items: r.items.flatMap(y => y === x ? next ? [next] : [] : [y]) });
    return [
        h('div.tsrpg-section-title', h('i.fa-solid.fa-list-ol'), ' 挑战顺序'),
        h('div.tsrpg-row',
            checkbox('按顺序挑战（整张资料卡）', p.ordered, on => { if (on) p.ordered = true; else delete p.ordered; done(); }, '通过前一关才能挑战下一关'),
            p.ordered ? checkbox('这张地图不受顺序限制', m.free, on => { if (on) m.free = true; else delete m.free; done(); }, '例如支线或练习关：随时可以挑战，也不影响后面的关卡') : null),
        h('div.tsrpg-row',
            button('上移', move(-1), { icon: 'fa-arrow-up', disabled: i <= 0 }), button('下移', move(1), { icon: 'fa-arrow-down', disabled: i >= p.maps.length - 1 }),
            h('span.tsrpg-muted', !p.ordered ? '目前可以任意选择地图；开启后按地图列表的顺序逐关解锁。' : no ? `第 ${no} 关${lock ? `，通过「${lock.name}」后解锁` : isSkipped(p, m) ? '，已跳过' : ''}` : '随时可以挑战')),
        h('div.tsrpg-row',
            checkbox('已通过', clear, on => { markCleared(p, m.id, on); done(); }, '获胜并结束战斗后自动标记；手动勾选不会发放奖励'),
            clear?.turn ? h('span.tsrpg-muted', `${clear.minor ? '靠次要目标' : ''}通过 ${clear.times} 次，最快 ${clear.turn} 回合`) : null,
            clearedCount(p) || skippedCount(p) ? button('重置全部通过记录', () => { if (!confirm('清除所有地图的通过记录和跳关？已经得到的经验和道具不会收回，首次通过奖励可以再次领取。')) return; resetCleared(p); done(); }, { icon: 'fa-rotate-left' }) : null),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-gift'), ' 通过奖励'),
        h('div.tsrpg-muted', m.reward ? `${rewardLines(p, m.reward).join('、') || '（奖励的道具已删除）'}${r.repeat ? '；每次通过都发放' : '；只在首次通过时发放'}` : '还没有奖励。获胜并结束战斗时发放。'),
        h('div.tsrpg-grid3', field('经验值', numInput(r.xp, v => reward({ xp: v }), { min: 0 }), '小队里开启成长的角色每人获得，计入各自的经验倍率')),
        r.xp && !p.units.some(isGrowing) ? h('small.tsrpg-warn', '小队里还没有开启成长的角色，经验值不会生效。') : null,
        r.items.map(x => h('div.tsrpg-row',
            select(names.some(([id]) => id === x.item) ? names : [...names, [x.item, '（已删除的道具）']], x.item, v => swap(x, { ...x, item: v })),
            '×', numInput(x.count, v => swap(x, { ...x, count: v }), { min: 1, max: 99 }),
            button('', () => swap(x, null), { icon: 'fa-xmark', cls: 'danger', title: '移除这个道具' }))),
        names.length ? h('div.tsrpg-row', button('添加道具', () => reward({ items: [...r.items, { item: (p.items.find(x => !r.items.some(y => y.item === x.id)) || p.items[0]).id, count: 1 }] }), { icon: 'fa-plus' }),
            h('small.tsrpg-muted', '放进道具库存，用完为止。')) : h('small.tsrpg-muted', '还没有道具，可以先在「道具」页创建。'),
        field('其他奖励（文字）', textInput(r.text, v => reward({ text: v }), '例如：王国的信任、一枚古老的钥匙'), '没有数值效果，获胜时和道具一起告诉 LLM 写进剧情'),
        m.reward ? checkbox('每次通过都发放', r.repeat, on => reward({ repeat: on }), '不勾选时只有首次通过发放') : null,
    ];
}

function mapForm(app, m) {
    const s = app.settings, ed = app.ed;
    const set = (k, rerender = false) => v => { m[k] = v; app.save(); if (rerender) app.render(); };
    m.mission ||= { type: 'annihilate', turns: 0 };
    m.reinforcements ||= [];
    if (!app.data.terrains.some(t => t.id === ed.brush)) ed.brush = app.data.terrains[0]?.id;
    const zoned = usesZone(m.mission);
    const story = ed.tool === 'story' ? storyTarget(m, ed.story) : null; // 正在为哪个剧情点选地点
    if ((ed.tool === 'zone' && !zoned) || (ed.tool === 'story' && !story)) ed.tool = 'paint';
    let zoneAdd = true; // 目标区域工具：这次拖动是画上还是擦掉
    if (!app.data.units.some(u => u.id === ed.placeUnit)) ed.placeUnit = app.data.units[0]?.id || null;
    const terrains = new Map(app.data.terrains.map(t => [t.id, t]));
    const terr = id => terrains.get(id) || { name: id, color: '#999' };
    const unitDefs = new Map(app.data.units.map(u => [u.id, u]));

    const apply = (x, y, cell) => {
        if (ed.tool === 'paint') {
            m.tiles[y * m.w + x] = ed.brush;
            const t = terr(ed.brush);
            if (cell) {
                cell.title = `(${x + 1},${y + 1}) ${t.name}`;
                // 墙、悬崖、桥的样子取决于相邻格，家具脚下的地板取决于周围两格，一并重画
                const at = terrainAt({ w: m.w, h: m.h, tiles: m.tiles, terrain: terr });
                for (let i = 0; i < 25; i++) {
                    const px = x - 2 + i % 5, py = y - 2 + Math.floor(i / 5);
                    const el = at(px, py) && board.querySelector(`[data-x="${px}"][data-y="${py}"]`);
                    if (el) paintTerrain(el, at(px, py), px, py, at);
                }
            }
            app.save();
            return false;
        }
        if (ed.tool === 'zone') {
            const rest = (m.zone || []).filter(p => p.x !== x || p.y !== y);
            setZone(m, zoneAdd ? [...rest, { x, y }] : rest);
            afterPaint = () => app.render();
            cell?.classList[zoneAdd ? 'add' : 'remove']('m-zone');
            app.save();
            return false;
        }
        if (story) {
            if (!story.part.zone) { Object.assign(story.part, { x, y }); app.save(); return true; }
            story.part.zone = cleanDo({ type: 'terrain', zone: zoneAdd ? [...story.part.zone, { x, y }] : story.part.zone.filter(p => p.x !== x || p.y !== y) }, m).zone;
            afterPaint = () => app.render();
            cell?.classList[zoneAdd ? 'add' : 'remove']('m-story-on');
            app.save();
            return false;
        }
        if (ed.tool === 'spawn') {
            if (ed.placeUnit) m.reinforcements.push(makeWave({ unitId: ed.placeUnit, x, y }));
            app.save();
            return true;
        }
        m.placements = m.placements.filter(p => p.x !== x || p.y !== y);
        if (ed.tool === 'place' && ed.placeUnit) m.placements.push({ unitId: ed.placeUnit, x, y });
        app.save();
        return true;
    };
    const { marks, looks } = previewMarks(m, app.data.units, app.data.terrains);
    for (const e of m.script || []) for (const part of [e.when, ...e.do]) {
        const cls = part === story?.part ? 'm-story-on' : 'm-story';
        for (const p of part.type === 'spawn' ? [part] : part.type === 'reach' || part === story?.part ? part.zone : []) marks.set(`${p.x},${p.y}`, [...(marks.get(`${p.x},${p.y}`) || []), cls]);
    }
    const drags = ['paint', 'zone'].includes(ed.tool) || !!story?.part.zone;

    const board = renderBoard({
        w: m.w, h: m.h, tiles: m.tiles, terrain: terr, cell: Math.min(48, app.cellFor(m.w, 192)), marks,
        units: m.placements.filter(p => unitDefs.has(p.unitId)).map((p, i) => ({ ...unitDefs.get(p.unitId), defId: p.unitId, skin: m.roles?.[p.unitId]?.look, x: p.x, y: p.y, maxHp: 0, look: looks[i], badge: mapLevel(m.levels, unitDefs.get(p.unitId), p.level) })),
        onCell: (x, y, e) => {
            painting = drags;
            zoneAdd = !((story ? story.part.zone : m.zone) || []).some(p => p.x === x && p.y === y);
            lastPaint = [x, y];
            if (apply(x, y, e.target.closest('.tsrpg-cell'))) app.render();
        },
        onHover: (x, y, e) => {
            if (!painting || !drags) return;
            // 鼠标移动过快时补齐中间跳过的格子
            const [lx, ly] = lastPaint || [x, y];
            const steps = Math.max(Math.abs(x - lx), Math.abs(y - ly));
            for (let i = 1; i <= steps; i++) {
                const px = Math.round(lx + ((x - lx) * i) / steps), py = Math.round(ly + ((y - ly) * i) / steps);
                apply(px, py, board.querySelector(`[data-x="${px}"][data-y="${py}"]`));
            }
            lastPaint = [x, y];
        },
        onContext: (x, y) => {
            if (story) return;
            const key = ed.tool === 'spawn' ? 'reinforcements' : 'placements';
            const before = m[key].length;
            m[key] = m[key].filter(p => p.x !== x || p.y !== y);
            if (m[key].length !== before) { app.save(); app.render(); }
        },
    });

    const toolBtn = (tool, label, icon) => button(label, () => { ed.tool = tool; app.render(); }, { icon, cls: ed.tool === tool ? 'active' : '' });
    const sizeW = numInput(m.w, () => {}, { min: 3, max: 40 });
    const sizeH = numInput(m.h, () => {}, { min: 3, max: 40 });

    return groupSections(h('div',
        h('div.tsrpg-row', h('b.tsrpg-form-title', m.name), h('div.tsrpg-spacer'),
            button('复制', () => {
                const c = structuredClone(m); c.id = uid('map'); c.name += '·副本';
                app.data.maps.push(c); ed.mapId = c.id; app.save(); app.render();
            }, { icon: 'fa-copy' }),
            button('删除', () => {
                if (!confirm(`删除地图「${m.name}」？`)) return;
                app.data.maps.splice(app.data.maps.indexOf(m), 1); markCleared(app.data, m.id, false); app.save(); app.render();
            }, { icon: 'fa-trash', cls: 'danger' })),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-id-card'), ' 基本信息'),
        h('div.tsrpg-grid3',
            field('名称', textInput(m.name, set('name', true))),
            field('尺寸（宽×高）', h('div.tsrpg-row', sizeW, '×', sizeH,
                button('应用', () => { resizeMap(m, +sizeW.value, +sizeH.value, ed.brush); app.save(); app.render(); }, { icon: 'fa-check' }))),
        ),
        field('地图描述（会告诉 LLM）', textArea(m.desc, set('desc'), 2, '例如：一条河流将平原一分为二……')),
        campaignEditor(app, m),
        h('div.tsrpg-section-title', h('i.fa-solid.fa-chess-board'), ' 地形与单位'),
        h('div.tsrpg-row.tsrpg-toolbar',
            toolBtn('paint', '画地形', 'fa-paintbrush'),
            toolBtn('place', '放置单位', 'fa-chess-pawn'),
            toolBtn('erase', '移除单位', 'fa-eraser'),
            toolBtn('spawn', '增援点', 'fa-flag'),
            zoned ? toolBtn('zone', '目标区域', 'fa-location-crosshairs') : null,
            story ? toolBtn('story', '剧情地点', 'fa-masks-theater') : null,
            ed.tool === 'paint' ? button('全图填充', () => {
                if (!confirm(`用「${terr(ed.brush).name}」填满整张地图？`)) return;
                m.tiles.fill(ed.brush); app.save(); app.render();
            }, { icon: 'fa-fill-drip' }) : null,
        ),
        ed.tool === 'paint' ? h('div.tsrpg-palette', app.data.terrains.map(t =>
            h(`div.tsrpg-palette-item${t.id === ed.brush ? '.active' : ''}`, { onclick: () => { ed.brush = t.id; app.render(); }, title: t.desc },
                terrainSwatch(t), t.name))) : null,
        ['place', 'spawn'].includes(ed.tool) ? h('div.tsrpg-palette', app.data.units.map(u =>
            h(`div.tsrpg-palette-item${u.id === ed.placeUnit ? '.active' : ''}`, { onclick: () => { ed.placeUnit = u.id; app.render(); } },
                renderToken({ ...u, maxHp: 0 }), u.name))) : null,
        story ? h('div.tsrpg-row', h('span.tsrpg-muted', `${story.part.zone ? '点击或拖动画出格子，从已画的格子开始则是擦除' : '点击地图选择登场位置，被占用时会站到附近'}。正在设置剧情「${story.event.name || `第 ${m.script.indexOf(story.event) + 1} 个`}」。`),
            button('完成', () => { ed.tool = 'paint'; app.render(); app.panel.querySelectorAll('.tsrpg-story-card')[m.script.indexOf(story.event)]?.scrollIntoView({ block: 'center' }); }, { icon: 'fa-check', cls: 'primary' })) : null,
        story ? null : h('div.tsrpg-muted', ed.tool === 'zone' ? '点击或拖动画出目标区域，从已画的格子开始则是擦除。金色格子就是目标区域。' : ed.tool === 'spawn'
            ? '点击地图添加一个增援点（使用上面选中的单位），右键删除该格的增援点。红色虚线 ⚑ 为增援出现点，详细设置在地图下方。'
            : '提示：按住鼠标拖动可连续绘制地形；右键格子可移除单位。同一单位可放置多次（自动编号 A、B、C…）。'),
        h('div.tsrpg-board-wrap', board),
        missionEditor(app, m),
        rolesEditor(app, m),
        scriptEditor(app, m),
    ));
}
