// 默认数据：地形、示例单位、示例地图、插件设置
import { STAT_SCALE } from './scale.js';

export const MODULE_NAME = 'tavern_srpg';
export const META_KEY = 'tavern_srpg';

export function uid(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export const DEFAULT_TERRAINS = [
    { id: 'plain', tile: 'grass', name: '平原', symbol: '', color: '#9ccc65', moveCost: 1, passable: true, flyable: true, avoid: 0, defBonus: 0, healPct: 0, desc: '开阔的草地，视野良好' },
    { id: 'forest', tile: 'forest', name: '森林', symbol: '♣', color: '#2e7d32', moveCost: 2, passable: true, flyable: true, avoid: 15, defBonus: 20, healPct: 0, conceal: 1, desc: '茂密的树林，便于隐蔽，提高闪避并减少受到的伤害' },
    { id: 'mountain', tile: 'mountain', name: '山地', symbol: '▲', color: '#8d6e63', moveCost: 3, passable: true, flyable: true, avoid: 20, defBonus: 30, healPct: 0, visionBonus: 2, desc: '崎岖的山岭，难以行进但易守难攻，登高望远' },
    { id: 'river', tile: 'river', name: '河流', symbol: '≈', color: '#42a5f5', moveCost: 1, passable: false, flyable: true, avoid: 0, defBonus: 0, healPct: 0, desc: '湍急的河水，步行无法通过，飞行单位可越过' },
    { id: 'canyon', tile: 'canyon', name: '峡谷', symbol: '▼', color: '#5d4037', moveCost: 1, passable: false, flyable: true, avoid: 0, defBonus: 0, healPct: 0, desc: '深不见底的裂谷，只有飞行单位能跨越' },
    { id: 'cliff', tile: 'cliff', name: '岩壁', symbol: '◣', color: '#8a7a69', moveCost: 1, passable: false, flyable: true, avoid: 0, defBonus: 0, healPct: 0, blockSight: true, desc: '陡直的岩壁，无法攀登，也挡住视线，只有飞行单位能越过' },
    { id: 'slope', tile: 'slope', name: '陡坡', symbol: '◢', color: '#7c7a48', moveCost: 1, passable: false, flyable: true, avoid: 0, defBonus: 0, healPct: 0, desc: '满是碎石的陡峭山坡，站不住脚，步行无法通过，但不挡视线' },
    { id: 'thicket', tile: 'thicket', name: '密林', symbol: '♠', color: '#235c30', moveCost: 1, passable: false, flyable: true, avoid: 0, defBonus: 0, healPct: 0, blockSight: true, desc: '树干与灌木纠缠的密林，步行无法穿过，也挡住视线' },
    { id: 'bridge', tile: 'bridge', name: '桥梁', symbol: '=', color: '#bcaaa4', moveCost: 1, passable: true, flyable: true, avoid: 0, defBonus: 0, healPct: 0, desc: '横跨河流的木桥，兵家必争之地' },
    { id: 'desert', tile: 'dune', name: '沙地', symbol: '∴', color: '#ffe082', moveCost: 2, passable: true, flyable: true, avoid: -10, defBonus: 0, healPct: 0, desc: '松软的沙地，拖慢行军，难以闪避' },
    { id: 'fort', tile: 'fort', name: '堡垒', symbol: '⌂', color: '#b0bec5', moveCost: 1, passable: true, flyable: true, avoid: 10, defBonus: 30, healPct: 10, visionBonus: 1, desc: '坚固的据点，回合开始时恢复10%生命' },
    { id: 'wall', tile: 'castle_wall', name: '城墙', symbol: '█', color: '#455a64', moveCost: 1, passable: false, flyable: false, avoid: 0, defBonus: 0, healPct: 0, blockSight: true, desc: '高耸的石墙，任何单位都无法通过' },
    { id: 'lava', tile: 'lava', name: '熔岩', symbol: '♨', color: '#e64a19', moveCost: 2, passable: true, flyable: true, avoid: 0, defBonus: 0, healPct: 0, enterDamage: 250, enterDamagePct: 0, turnDamage: 0, turnDamagePct: 10, damageFlying: false, desc: '落脚时受到250点伤害；阵营回合开始时损失最大HP的10%，飞行单位免疫' },
];

export function makeUnit(over = {}) {
    return {
        id: uid('unit'),
        name: '新单位',
        kind: 'unit', // unit: 角色 ; object: 建筑物 / 目标物（不会行动）
        keyTarget: false, // 关键目标：守城、护送中需要保护，进攻、追击中需要击败，突围中必须抵达
        side: 'player',
        icon: '',
        color: '',
        portrait: '', // 立绘，见 portraits.js
        face: null, // 头像取景 { x, y, zoom }；null＝默认
        hp: 1000, atk: 400, matk: 200, def: 200, mdef: 150, agi: 5, mov: 5,
        tough: 2, // 韧性：每次防御或反击消耗 1 点，耗尽后只能承受伤害；己方阶段开始时回满
        vision: 4, // 视野（格）：战争迷雾中能看到多远；建筑默认 0
        typeId: '', // 兵种（资料卡 unitTypes 中的 id），用于克制关系
        rangeMin: 1, rangeMax: 1,
        atkType: 'physical',
        weaponName: '',
        attackOrder: 'normal', // last：普通攻击时，对能回击的非后手目标让出先攻
        flying: false,
        antiAir: false, // 普通攻击可以对空：战斗规则开启「对空」时才能打到飞行单位
        ai: 'aggressive',
        mapReckless: true, // 鲁莽使用MAP攻击：AI 不顾误伤友军；关闭后只在打敌人的收益大于误伤时使用
        traits: [], // 常驻特质 [{ id, name, desc, effects }]
        skills: [],
        wb: null,
        aliases: '', // 故事中的名字 / 别名，逗号分隔，可以写 {{user}} {{char}}
        notes: '',
        squad: false, // 编入小队：属于玩家的角色，只有小队成员才能成长
        growth: null, // 数值成长（等级、经验、倍率、侧重点），见 growth.js 的 growthConfig；null＝未设置
        ...over,
    };
}

export function makeTrait(over = {}) {
    return { id: uid('trait'), name: '新特质', desc: '', effects: [], ...over };
}

export function makeSkill(over = {}) {
    return {
        id: uid('sk'),
        name: '新技能',
        kind: 'physical', // physical 物理伤害 | magical 魔法伤害 | support 辅助
        target: 'enemy', // 辅助技能的作用对象：ally 友方（含自己）| enemy 敌方 | self 仅自己
        power: 150, // 伤害技能的百分比倍率
        rangeMin: 1, rangeMax: 1,
        radius: 0, // 0 = 单体，>0 = 以目标格为中心的范围
        attackMode: 'normal', // normal | mapLine | mapArea
        lineLength: 3,
        mapTargets: 'all', // all：除施法者外敌我全部；enemy：仅敌方
        cooldown: 0, // 冷却回合：N = 每 N 回合可用一次，0 = 无冷却
        hitMod: 0, // 命中修正（±%）
        sureHit: false, // 必中
        antiAir: false, // 可以对空：战斗规则开启「对空」时才能打到飞行单位
        uses: 0, // 0 = 无限
        effects: [], // 预设效果 [{ type, value, turns }]，type 见 engine.js 的 EFFECTS
        desc: '',
        ...over,
    };
}

export function makeMap(over = {}) {
    const w = over.w || 10, h = over.h || 8;
    return {
        id: uid('map'),
        name: '新地图',
        w, h,
        tiles: new Array(w * h).fill('plain'),
        desc: '',
        placements: [],
        mission: { type: 'annihilate', turns: 0 }, // annihilate 歼灭 / defend 守城 / assault 进攻 / escape 突围 / escort 护送 / capture 占领 / chase 追击；后四种另有 zone（见 zone.js）
        fog: { enabled: false, ai: true }, // 战争迷雾；ai：敌方 AI 也只知道视野内的单位
        reinforcements: [],
        ...over,
    };
}

/**
 * 兵种：vs[防守方兵种 id] = { dmg 伤害倍率%, hit 命中修正, tough 防守方招架时消耗的韧性倍数 }，未设置的组合视为 100% / 0 / ×1
 */
export function makeUnitType(over = {}) {
    return { id: uid('type'), name: '新兵种', desc: '', color: '', vs: {}, ...over };
}

/** 兵种模板：战士 / 坦克 / 侦察 / 射手 的一套克制关系 */
export function unitTypePreset() {
    const warrior = makeUnitType({ name: '战士', desc: '近战主力，擅长贴身压制射手', color: '#e57373' });
    const tank = makeUnitType({ name: '坦克', desc: '重甲前排，近战难以撼动，但怕远程穿甲', color: '#90a4ae' });
    const scout = makeUnitType({ name: '侦察', desc: '轻装快速、视野开阔，适合突袭射手，正面打不动坦克', color: '#81c784' });
    const archer = makeUnitType({ name: '射手', desc: '远程火力，专克轻装单位，被近身就难以招架', color: '#ffb74d' });
    warrior.vs = { [archer.id]: { dmg: 130, hit: 0, tough: 2 }, [tank.id]: { dmg: 70, hit: 0, tough: 1 } };
    tank.vs = { [warrior.id]: { dmg: 120, hit: 10, tough: 1 }, [scout.id]: { dmg: 120, hit: 0, tough: 2 } };
    scout.vs = { [archer.id]: { dmg: 130, hit: 10, tough: 1 }, [tank.id]: { dmg: 60, hit: 0, tough: 1 } };
    archer.vs = { [scout.id]: { dmg: 130, hit: 15, tough: 1 }, [tank.id]: { dmg: 120, hit: 0, tough: 1 }, [warrior.id]: { dmg: 90, hit: 0, tough: 1 } };
    return [warrior, tank, scout, archer];
}

export function makeWave(over = {}) {
    return {
        id: uid('wave'),
        unitId: null,
        x: 0, y: 0,
        count: 1, // 每次出现的数量
        startTurn: 2, // 第几回合（敌方阶段结束时）出现
        every: 0, // 每隔几回合再次出现，0＝只出现一次
        times: 0, // 最多出现几次，0＝无限（every>0 时）
        ...over,
    };
}

function sampleData() {
    const knight = makeUnit({ id: 'unit_sample_knight', name: '骑士', side: 'player', icon: '骑', hp: 1600, atk: 600, matk: 100, def: 450, mdef: 150, agi: 4, mov: 5,
        skills: [
            makeSkill({ id: 'sk_sample_charge', name: '冲锋', kind: 'physical', power: 160, cooldown: 2, sureHit: true, desc: '全力冲刺后的重击' }),
            makeSkill({ id: 'sk_sample_provoke', name: '挑衅', kind: 'support', target: 'self', rangeMin: 0, rangeMax: 0, cooldown: 3,
                effects: [{ type: 'taunt', value: 0, turns: 1 }, { type: 'def_up', value: 20, turns: 1 }], desc: '高举盾牌大声挑衅，吸引所有敌人的攻击' }),
        ] });
    const mage = makeUnit({ id: 'unit_sample_mage', name: '法师', side: 'player', icon: '法', hp: 1100, atk: 150, matk: 650, def: 150, mdef: 450, agi: 6, mov: 4, rangeMin: 1, rangeMax: 2, atkType: 'magical',
        skills: [
            makeSkill({ id: 'sk_sample_fireball', name: '火球术', kind: 'magical', power: 130, rangeMin: 1, rangeMax: 3, radius: 1, cooldown: 2, hitMod: 10, antiAir: true, desc: '在目标处炸开的火球' }),
            makeSkill({ id: 'sk_sample_heal', name: '治愈', kind: 'support', target: 'ally', rangeMin: 0, rangeMax: 2, cooldown: 1,
                effects: [{ type: 'heal', value: 120, turns: 0 }], desc: '温暖的治愈之光' }),
            makeSkill({ id: 'sk_sample_guard', name: '守护之光', kind: 'support', target: 'ally', rangeMin: 0, rangeMax: 2, radius: 1, cooldown: 3,
                effects: [{ type: 'def_up', value: 30, turns: 2 }, { type: 'mdef_up', value: 30, turns: 2 }], desc: '笼罩同伴的金色光幕' }),
        ] });
    const goblin = makeUnit({ id: 'unit_sample_goblin', name: '哥布林', side: 'enemy', icon: '哥', hp: 900, atk: 450, matk: 0, def: 150, mdef: 50, agi: 8, mov: 5 });
    const archer = makeUnit({ id: 'unit_sample_archer', name: '哥布林弓手', side: 'enemy', icon: '弓', hp: 750, atk: 400, matk: 0, def: 100, mdef: 100, agi: 9, mov: 4, rangeMin: 2, rangeMax: 3, ai: 'defensive', antiAir: true,
        skills: [makeSkill({ id: 'sk_sample_poison', name: '毒箭', kind: 'physical', power: 80, rangeMin: 2, rangeMax: 3, cooldown: 3,
            effects: [{ type: 'poison', value: 10, turns: 2 }], desc: '箭头涂着绿色的毒液' })] });

    const w = 12, h = 8;
    const tiles = new Array(w * h).fill('plain');
    const set = (x, y, t) => { tiles[y * w + x] = t; };
    for (let y = 0; y < h; y++) set(6, y, 'river');
    set(6, 3, 'bridge'); set(6, 4, 'bridge');
    [[2, 1], [3, 1], [2, 2], [8, 6], [9, 6], [9, 5]].forEach(([x, y]) => set(x, y, 'forest'));
    [[9, 1], [10, 1]].forEach(([x, y]) => set(x, y, 'mountain'));
    [[8, 0], [9, 0], [10, 0], [11, 0], [11, 1], [0, 7], [1, 7], [2, 7], [0, 6]].forEach(([x, y]) => set(x, y, 'cliff'));
    [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [10, 7], [11, 7], [11, 6]].forEach(([x, y]) => set(x, y, 'thicket'));
    set(10, 4, 'fort');
    const map = makeMap({ id: 'map_sample', name: '河畔之战', w, h, tiles, desc: '一条河流将平原一分为二，唯一的木桥位于中央。敌人占据了东岸的堡垒。',
        placements: [
            { unitId: knight.id, x: 1, y: 3 },
            { unitId: mage.id, x: 1, y: 5 },
            { unitId: goblin.id, x: 9, y: 3 },
            { unitId: goblin.id, x: 8, y: 5 },
            { unitId: archer.id, x: 10, y: 4 },
        ] });

    // 守城战示例：守住城门 5 回合，敌人每 2 回合从东边增援
    const gate = makeUnit({ id: 'unit_sample_gate', name: '城门', kind: 'object', keyTarget: true, side: 'player', icon: '门', color: '#8d6e63', hp: 3000, def: 400, mdef: 300, mov: 0 });
    const dw = 12, dh = 9;
    const dtiles = new Array(dw * dh).fill('plain');
    const dset = (x, y, t) => { dtiles[y * dw + x] = t; };
    for (let y = 0; y < dh; y++) if (y !== 4) dset(2, y, 'wall');
    dset(2, 4, 'fort');
    [[6, 1], [7, 1], [6, 7], [7, 7], [8, 6]].forEach(([x, y]) => dset(x, y, 'forest'));
    [[8, 0], [9, 0], [10, 0], [11, 0], [10, 1], [11, 1], [11, 2], [9, 8], [10, 8], [11, 8], [11, 7]].forEach(([x, y]) => dset(x, y, 'cliff'));
    const defend = makeMap({ id: 'map_sample_defend', name: '死守城门', w: dw, h: dh, tiles: dtiles,
        desc: '城墙由北向南贯穿战场，唯一的城门是敌人的目标。只要城门不倒，援军就会在第 5 回合后赶到。',
        mission: { type: 'defend', turns: 5 },
        placements: [
            { unitId: gate.id, x: 2, y: 4 },
            { unitId: knight.id, x: 3, y: 4 },
            { unitId: mage.id, x: 1, y: 4 },
            { unitId: goblin.id, x: 9, y: 3 },
            { unitId: goblin.id, x: 10, y: 5 },
        ],
        reinforcements: [makeWave({ id: 'wave_sample_def', unitId: goblin.id, x: 11, y: 4, count: 2, startTurn: 1, every: 2, times: 0 })] });

    // 进攻战示例：破坏敌阵后方的魔法水晶，敌人第 2 回合起每 3 回合增援，最多 2 次
    const crystal = makeUnit({ id: 'unit_sample_crystal', name: '魔法水晶', kind: 'object', keyTarget: true, side: 'enemy', icon: '晶', color: '#7e57c2', hp: 2000, def: 300, mdef: 600, mov: 0 });
    const aw = 12, ah = 8;
    const atiles = new Array(aw * ah).fill('plain');
    const aset = (x, y, t) => { atiles[y * aw + x] = t; };
    [[4, 0], [4, 1], [4, 2], [4, 5], [4, 6], [4, 7]].forEach(([x, y]) => aset(x, y, 'canyon'));
    [[7, 2], [7, 5]].forEach(([x, y]) => aset(x, y, 'mountain'));
    [[8, 2], [8, 5], [9, 0], [10, 0], [11, 0], [11, 1], [9, 7], [10, 7], [11, 7], [11, 6]].forEach(([x, y]) => aset(x, y, 'cliff'));
    aset(10, 3, 'fort'); aset(10, 4, 'fort');
    const assault = makeMap({ id: 'map_sample_assault', name: '破坏水晶', w: aw, h: ah, tiles: atiles,
        desc: '峡谷中间只有一条通路，魔法水晶被安置在敌阵后方的堡垒里，源源不断地召唤着援兵。',
        mission: { type: 'assault', turns: 0 },
        placements: [
            { unitId: knight.id, x: 1, y: 3 },
            { unitId: mage.id, x: 1, y: 4 },
            { unitId: crystal.id, x: 10, y: 3 },
            { unitId: archer.id, x: 9, y: 4 },
            { unitId: goblin.id, x: 6, y: 3 },
        ],
        reinforcements: [makeWave({ id: 'wave_sample_asl', unitId: goblin.id, x: 11, y: 4, count: 1, startTurn: 2, every: 3, times: 2 })] });

    // 战争迷雾示例：森林里埋伏着哥布林，斥候视野开阔，负责探路
    const scout = makeUnit({ id: 'unit_sample_scout', name: '斥候', side: 'player', icon: '斥', hp: 1000, atk: 400, matk: 0, def: 150, mdef: 150, agi: 11, mov: 6, vision: 7, tough: 1,
        skills: [makeSkill({ id: 'sk_sample_flare', name: '照明弹', kind: 'support', target: 'enemy', rangeMin: 1, rangeMax: 5, radius: 1, cooldown: 3, sureHit: true,
            effects: [{ type: 'reveal', value: 0, turns: 2 }], desc: '向夜空打出一枚照明弹，照亮躲在暗处的敌人' })] });
    const fw = 12, fh = 8;
    const ftiles = new Array(fw * fh).fill('plain');
    const fset = (x, y, t) => { ftiles[y * fw + x] = t; };
    [[4, 1], [5, 1], [4, 2], [7, 2], [8, 2], [8, 3], [5, 5], [6, 5], [6, 6], [9, 5], [9, 6], [10, 6], [3, 6]].forEach(([x, y]) => fset(x, y, 'forest'));
    [[10, 1], [11, 1], [11, 2]].forEach(([x, y]) => fset(x, y, 'mountain'));
    [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [6, 3], [6, 4], [7, 4], [5, 7], [6, 7], [7, 7], [0, 7], [1, 7]].forEach(([x, y]) => fset(x, y, 'thicket'));
    [[9, 0], [10, 0], [11, 0]].forEach(([x, y]) => fset(x, y, 'cliff'));
    const fogMap = makeMap({ id: 'map_sample_fog', name: '夜袭森林', w: fw, h: fh, tiles: ftiles,
        desc: '深夜的森林里伸手不见五指，哥布林埋伏在树丛之间，弓手占据了东北的山头。',
        fog: { enabled: true, ai: true },
        placements: [
            { unitId: knight.id, x: 1, y: 3 },
            { unitId: mage.id, x: 1, y: 4 },
            { unitId: scout.id, x: 2, y: 5 },
            { unitId: goblin.id, x: 8, y: 2 },
            { unitId: goblin.id, x: 6, y: 5 },
            { unitId: goblin.id, x: 9, y: 6 },
            { unitId: archer.id, x: 10, y: 1 },
        ] });

    // 突围战示例：身后追兵不断，至少两人冲到东边的谷口就能脱身
    const ew = 14, eh = 7;
    const etiles = new Array(ew * eh).fill('plain');
    const eset = (x, y, t) => { etiles[y * ew + x] = t; };
    for (let x = 0; x < ew; x++) { eset(x, 0, 'cliff'); eset(x, eh - 1, 'cliff'); }
    [[4, 1], [5, 1], [4, 2], [7, 5], [8, 5], [8, 4], [12, 1], [13, 1], [12, 5], [13, 5]].forEach(([x, y]) => eset(x, y, 'cliff'));
    eset(5, 2, 'mountain'); eset(9, 5, 'mountain');
    [[3, 4], [6, 2], [6, 3], [10, 3], [10, 4]].forEach(([x, y]) => eset(x, y, 'forest'));
    const escape = makeMap({ id: 'map_sample_escape', name: '冲出峡谷', w: ew, h: eh, tiles: etiles,
        desc: '小队在峡谷中遭到围堵，追兵正从西边不断涌来。只要冲到东边的谷口就能脱身，不必恋战。',
        mission: { type: 'escape', turns: 8, need: 2 },
        zone: [2, 3, 4].map(y => ({ x: 13, y })),
        placements: [
            { unitId: knight.id, x: 2, y: 3 },
            { unitId: mage.id, x: 1, y: 2 },
            { unitId: scout.id, x: 1, y: 4 },
            { unitId: goblin.id, x: 7, y: 3 },
            { unitId: goblin.id, x: 9, y: 2 },
            { unitId: archer.id, x: 11, y: 3 },
        ],
        reinforcements: [makeWave({ id: 'wave_sample_esc', unitId: goblin.id, x: 0, y: 3, count: 1, startTurn: 2, every: 2, times: 3 })],
        // 关卡剧情示例：开场对话、走到半路遇到伏兵、脱身后的收尾
        script: [
            { id: 'ev_sample_open', name: '前有堵截', when: { type: 'start' }, do: [
                { type: 'talk', who: '', text: '碎石从崖顶滚落，西边的谷道里传来杂乱的脚步声。' },
                { type: 'talk', who: scout.id, text: '追兵不止一拨！东边的谷口还开着，走这边！' },
                { type: 'talk', who: knight.id, text: '别恋战。跟紧我，冲出去！' }] },
            { id: 'ev_sample_ambush', name: '谷口伏兵', when: { type: 'reach', who: 'player', zone: [1, 2, 3, 4, 5].flatMap(y => [9, 10, 11].map(x => ({ x, y }))) }, do: [
                { type: 'talk', who: goblin.id, text: '嘎哈哈！等的就是你们！' },
                { type: 'spawn', unit: goblin.id, x: 12, y: 2, count: 2 }] },
            { id: 'ev_sample_out', name: '脱身', when: { type: 'victory' }, do: [
                { type: 'talk', who: mage.id, text: '呼……暂时甩掉他们了。' },
                { type: 'note', text: '小队虽然脱身，但追兵的数量多得反常，像是早就知道他们会走这条路。' }] },
        ] });

    // 潜入战示例：避开巡逻的守卫摸进营地；被发现就转为歼灭战
    const sw = 13, sh = 8;
    const stiles = new Array(sw * sh).fill('plain');
    const sset = (x, y, t) => { stiles[y * sw + x] = t; };
    [[6, 0], [6, 3], [6, 4], [6, 7], [9, 0], [9, 1]].forEach(([x, y]) => sset(x, y, 'wall'));
    [[2, 2], [2, 5], [5, 2], [5, 5], [7, 2], [7, 5], [10, 6]].forEach(([x, y]) => sset(x, y, 'forest'));
    [[0, 0], [1, 0], [2, 0], [0, 1], [0, 7], [1, 7], [2, 7], [0, 6]].forEach(([x, y]) => sset(x, y, 'thicket'));
    const stealth = makeMap({ id: 'map_sample_stealth', name: '潜入营地', w: sw, h: sh, tiles: stiles,
        desc: '哥布林的营地里只有几名守卫在来回巡逻。趁夜色摸进东北角的仓库，尽量不要惊动他们。',
        mission: { type: 'stealth', turns: 0, need: 2, fallback: { type: 'annihilate', turns: 0 } },
        zone: [{ x: 11, y: 0 }, { x: 12, y: 0 }, { x: 11, y: 1 }, { x: 12, y: 1 }],
        placements: [
            { unitId: scout.id, x: 0, y: 3 },
            { unitId: mage.id, x: 0, y: 4 },
            { unitId: goblin.id, x: 4, y: 1, look: 'down', patrol: 'walk', leg: 5 },
            { unitId: goblin.id, x: 8, y: 6, look: 'up', patrol: 'walk', leg: 4 },
            { unitId: archer.id, x: 11, y: 5, look: 'left', patrol: 'turn' },
        ] });

    return { units: [knight, mage, scout, goblin, archer, gate, crystal], maps: [map, defend, assault, fogMap, escape, stealth] };
}

/** 「逐条描写」的默认开头，也是 v0.31 及更早版本的默认值 */
export const DETAIL_HEADER = '【SRPG 战斗系统】以下行动结果已由战斗系统计算完成，请据此生动地描写战斗过程。严格遵循给出的数值与结果（伤害、击败、位置），不要自行改变或追加判定。';

/** 「场景描写」的默认开头 */
export const DEFAULT_HEADER = `【SRPG 战斗系统】战斗系统已经结算了下面的行动。请据此写一段连贯的战斗场景，不要写成行动记录。
- 笔墨集中在「描写重点」：写动作、声响、痛感，以及人物的神情、念头和只言片语。「其余经过」只用来衔接，合并成一两句或略去，不必逐条交代。
- 不要在正文里写伤害数字、HP、坐标、格数、回合数和系统术语，把它们化成看得见的伤势、距离与气势。
- 命中与否、伤势轻重、谁被击败、谁在哪里，都以下文为准；不要追加新的伤害、击败或行动，没有写明被击败的人仍在战斗。
- 承接上文，换一个切入点：不重复上一段用过的开头、句式和比喻，也不要在结尾总结战况。写到此刻为止，下一步留给用户。`;

/** 实际使用的消息开头：没有自定义过时，跟随描写方式切换默认文案 */
export function headerFor(settings) {
    const text = String(settings.send.header || '').trim();
    if (text !== DEFAULT_HEADER && text !== DETAIL_HEADER) return text;
    return settings.narration.style === 'detail' ? DETAIL_HEADER : DEFAULT_HEADER;
}

export function defaultRules() {
    return {
        formula: 'diminishing', // 攻 × 威力% × 防御基准/(防御基准+防)，保留 subtract / ratio
        defenseScale: 600, // 防御等于此数值时减伤50%
        defenseReduction: 50, // 选择防御时减伤%，且不反击
        variance: 5, // 伤害浮动 ±%
        counter: true, // 普通攻击是否触发反击
        minDamage: 50,
        hitEnabled: true, // 命中判定
        baseHit: 95, // 基础命中率 %
        agiFactor: 3, // 每 1 点敏捷差影响的命中率 %
        toughness: 'all', // 韧性系统：all 所有单位 ; player 仅我方角色 ; off 关闭（不受约束的 AI 单位只反击、不防御）
        airTarget: 'all', // 飞行单位：all 可以被任何攻击打到 ; antiAir 只能被对空的普通攻击 / 技能或其他飞行单位打到
    };
}

/** 道具：玩家共用，不属于某个角色，使用时不消耗行动。字段说明见 items.js */
export function makeItem(over = {}) {
    return {
        id: uid('item'), name: '新道具', icon: '🎒', desc: '',
        when: 'battle', // battle: 战斗中使用 ; camp: 战斗外使用
        target: 'ally', // ally: 我方角色 ; enemy: 敌人 ; tile: 地块
        range: 0, // 离目标最近的我方 / 友军单位在几格以内，0＝不限
        radius: 0, affects: 'enemy', // 选择地块时的作用半径与对象 enemy | ally | all
        damage: 0, damagePct: 0, // 固定伤害 + 最大HP百分比伤害，无视防御
        effects: [], // 预设效果，见 ITEM_EFFECTS
        xp: 0, // 战斗外：增加的经验
        uses: 1, left: 1, // 使用次数上限 ; 剩余次数（refill 时每场重新计算，不看 left）
        refill: true, // 每场战斗开始时补满 ; false: 用完为止
        extra: 0, // 额外库存：敌人掉落或手动添加的，不受次数上限限制，用掉才减少
        drops: [], // 掉落池 [{ from: 'all'|'magic'|'elite'|'type'|'unit', id: 兵种 / 单位 id, chance: % }]
        ...over,
    };
}

/** 自带道具（id 固定，便于补回与比较） */
export function defaultItems() {
    return [
        makeItem({ id: 'item_potion', name: '生命药水', icon: '🧪', desc: '喝下后伤口迅速愈合。', uses: 3, left: 3, effects: [{ type: 'heal_pct', value: 50, turns: 0 }], drops: [{ from: 'all', id: '', chance: 15 }] }),
        makeItem({ id: 'item_manual', name: '战斗手册', icon: '📘', desc: '记载着战斗心得的手册。', when: 'camp', xp: 50, uses: 3, left: 3, refill: false,
            drops: [{ from: 'magic', id: '', chance: 15 }, { from: 'elite', id: '', chance: 25 }] }),
        makeItem({ id: 'item_bomb', name: '炸弹', icon: '💣', desc: '投掷后爆炸，波及周围的敌人。', target: 'tile', range: 4, radius: 1, affects: 'enemy', damagePct: 30, uses: 2, left: 2 }),
        makeItem({ id: 'item_banner', name: '战旗', icon: '🚩', desc: '插下战旗，鼓舞周围的同伴。', target: 'tile', range: 4, radius: 2, affects: 'ally', uses: 1, left: 1, effects: [{ type: 'atk_up', value: 30, turns: 2 }] }),
    ];
}

/** 资料卡：一套完整的游戏内容（单位、地形、地图、战斗规则），可以绑定到角色卡 */
export function makeProfile(over = {}) {
    return {
        id: uid('profile'),
        name: '新资料卡',
        desc: '',
        terrains: structuredClone(DEFAULT_TERRAINS),
        unitTypes: [], // 兵种与克制关系，见 makeUnitType
        units: [],
        maps: [],
        items: defaultItems(),
        gauges: [], // 自定义变量（奥义条、MP……），见 gauges.js
        rules: defaultRules(),
        statScale: STAT_SCALE, // 数值量级，见 scale.js；没有这一项的是 v0.45 及更早的资料卡
        updatedAt: Date.now(),
        ...over,
    };
}

export const SAMPLE_PROFILE_ID = 'profile_sample';

export function sampleProfile() {
    const sample = sampleData();
    return makeProfile({
        id: SAMPLE_PROFILE_ID,
        name: '示例：哥布林战役',
        desc: '内置示例：河畔之战（歼灭）、死守城门（守城）、破坏水晶（进攻）、夜袭森林（战争迷雾）。',
        units: sample.units,
        maps: sample.maps,
    });
}

/** 资料卡里的内容字段 */
export const PROFILE_KEYS = ['terrains', 'unitTypes', 'units', 'maps', 'items', 'gauges', 'rules'];

export function defaultSettings() {
    return {
        version: 9,
        profiles: [sampleProfile()],
        activeProfile: SAMPLE_PROFILE_ID,
        defaultProfile: SAMPLE_PROFILE_ID, // 兼容旧设置，仅作编辑器回退；不启用未绑定聊天
        bindings: {}, // 'char:<头像文件名>' | 'group:<群组 id>' -> 资料卡 id
        embeds: {}, // 角色卡附带资料卡已处理的版本：'char:<头像文件名>' -> 内容指纹
        narration: {
            style: 'scene', // scene: 挑重点写成场景 ; detail: 逐条列出全部行动
            length: 'free', // 场景描写的篇幅，默认不在提示词里要求字数，见 scene.js 的 LENGTHS
            focus: 'balanced', // 叙述聚焦：hero 主角 ; balanced 均衡 ; global 全局，见 scene.js
            duel: true, // 交战按攻防来回写，像回合制机战游戏的战斗演出
            move: true, // 描写移动
            attack: true, // 描写普通攻击
            skill: true, // 描写技能
            enemy: true, // 描写敌方行动
            ally: true, // 描写友军行动
            turn: true, // 描写回合切换/地形恢复
            reinforce: true, // 描写增援出现
            status: true, // 描写状态变化（中毒 / 持续恢复 / 眩晕 / 效果结束）
            brief: true, // 不描写的行动以简要背景告知
        },
        send: {
            mode: 'preview', // send: 直接发送 ; fill: 填入输入框 ; preview: 预览后发送
            autoOnEndTurn: true, // 结束回合 / 战斗分出胜负时自动整理消息
            timing: 'ask', // ask: 双方行动结束时各问一次 ; key: 只在关键时刻 ; turn: 每回合
            skipMoves: true, // 只有走位和待命的回合不描写，也不累积
            quietTurns: 3, // 关键时刻模式下，平淡的回合累积到这么多时也描写一次；0 = 一直等
            header: DEFAULT_HEADER,
            includeInput: true, // 把主输入框已有的文字作为补充要求一起发送
        },
        inject: {
            enabled: true,
            position: 'chat', // chat: 聊天记录中（按深度）; before: 主提示词之前; after: 主提示词之后
            depth: 2,
            role: 'system', // system | user | assistant
            includeWb: false, // 把绑定的世界书条目内容一并注入
            // 注入哪些部分
            map: true, legend: true, stats: true, skills: true, nearest: true,
            logLines: 0, // 附带最近 N 条战斗记录
            // 单位资料：把资料卡中的单位像世界书条目一样提供给聊天 AI（战斗之外也生效）
            units: {
                enabled: false,
                scope: 'party', // party: 我方与友军 ; all: 包括敌人
                trigger: 'keyword', // keyword: 最近的消息提到名字 / 别名 / 绑定的世界书关键词时注入 ; constant: 总是注入
                scanDepth: 4, // 关键词扫描最近几条消息
                skills: true, // 包含技能
            },
        },
        tool: {
            enabled: false, // 注册函数调用工具，让 LLM 主动查询战场（需要支持函数调用的 Chat Completion 接口）
        },
        llm: {
            // ① 战场变化：剧情同步时，插件 LLM 从剧情中读出的战场变化（落石、喝药、援军…）
            commands: false,
            mode: 'confirm', // confirm: 由我确认后应用 ; auto: 自动应用
            allow: { damage: true, heal: true, status: true, unstatus: true, move: true, retreat: true, spawn: true, terrain: true, end: false },
            maxChangePct: 50, // 单条指令的 HP 变化上限（目标最大 HP 的百分比）
            allowKill: false, // 指令能否直接击败单位
            // ② LLM 指挥官：由 LLM 为 AI 单位选择行动
            commander: { enemy: false, ally: false },
            options: 6, // 每个单位最多列出几个选项
            intent: true, // 让 LLM 附带一句意图，写进战斗描写
        },
        // AI 设计助手：生成地图、单位、地形、兵种（不随「导出全部」导出，避免泄露 API Key）
        designer: {
            source: 'st', // st: 当前 SillyTavern 使用的 API ; profile: SillyTavern 的连接配置 ; custom: 自定义 OpenAI 兼容接口
            profileId: '',
            custom: { url: 'https://api.openai.com/v1', key: '', model: '', proxy: false },
            maxTokens: 8000,
            temperature: 0.8,
            books: null, // 读取哪些世界书；null＝自动（当前角色、聊天和全局启用的世界书）
            includeChar: true, // 附带角色卡设定
            loreChars: 24000, // 世界书内容的字数上限
            experience: { difficulty: '', length: '', party: '', growth: '', focus: [], note: '' }, // 体验偏好，见 experience.js
            // 剧情同步：由这里配置的模型（不是聊天 AI）读取聊天记录，找出角色成长、即将开始的战斗和战场变化
            story: {
                enabled: false,
                trigger: 'interval', // interval: 每隔 every 轮 AI 回复自动同步 ; manual: 只在点击时同步
                every: 3,
                grow: 'confirm', // confirm: 生成后由我确认 ; auto: 生成后自动应用（可撤销）
                battle: true, // 允许剧情触发关卡
                chatDepth: 20, // 每次最多读取几楼（以同步到的楼层结尾）
                syncBattle: true, // 成长同时更新进行中战斗里的单位
            },
        },
        // 难度：开战时按百分比调整敌人，见 difficulty.js
        difficulty: { level: 'normal', custom: { life: 100, attack: 100, defense: 100 } },
        ui: {
            layout: 'float', // float: 完整窗口 ; compact: 战斗小窗
            theme: 'default', // 界面外观，见 src/ui/theme.js
            fab: true, // 显示悬浮按钮
            fabPos: { right: 20, bottom: 140 },
            cell: 96, // 格子大小上限（会根据面板大小自动缩小）
            tiles: true, // 棋盘使用像素地块
            faces: true, // 棋子显示头像
            standSize: 100, // 棋盘上立绘的大小（%，50–200）
            cardSize: 100, // 棋盘上角色面板的大小（%，50–200）
            stageLooks: true, // 关卡和剧情指定的立绘优先于玩家选的皮肤
            cutin: true, // 释放技能时显示立绘特写
            animate: true,
            actionDelay: 260,
            confirmDefense: true,
            battleScene: false, // 战斗确认里的「战斗表现」：战斗后立即请 LLM 描写
            left: null, top: null, width: null, height: null, tab: 'battle',
        },
    };
}

/** 测试用：把示例资料卡的内容平铺到设置上（units / terrains / maps / rules + 全局设置） */
export function flatDefaults() {
    const d = defaultSettings();
    return { ...d, ...d.profiles[0] };
}
