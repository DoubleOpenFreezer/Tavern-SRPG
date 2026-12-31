// AI 设计助手（纯逻辑）：生成提示词、解析回复、校验并转换成资料卡数据、导入资料卡
import { setZone, zoneFromRects } from './zone.js';
import { cleanLooks, setRole } from './roles.js';
import { kitIds, mapSkills } from './kit.js';
import { setScript, scriptFrom, scriptRefs, scriptProblems, storyEffects } from './script.js';
import { makeUnit, makeSkill, makeMap, makeWave, makeUnitType, makeTrait, uid } from './defaults.js';
import { actionsOf, MAX_ACTIONS, MATCHUP_EFFECTS, isNeutralMatchup, EFFECTS, TRAIT_EFFECTS, TERRAIN_EFFECTS, terrainEffectSummary, MISSION_NAMES, usesZone, guardSettings, normalizeSkill, enterCost, validateMission, DEFAULT_VISION } from './engine.js';
import { TILES, findTile, tileCatalog, barrierCatalog, terrainFromTile } from './tiles.js';
import { mapAdvice } from './map-check.js';
import { growthConfig, canJoinSquad, isGrowing, canSetLevel, cleanLevel, ENEMY_RATE, GROWTH_FOCUS, XP_TRIGGERS } from './growth.js';
import { experienceLines } from './experience.js';

export const DESIGN_TASKS = {
    story: '根据剧情创建关卡',
    growth: '根据剧情更新单位（成长、新技能、新同伴）',
    battle: '整场战斗（地图＋需要的单位、地形、兵种）',
    map: '地图',
    campaign: '连续战役（多张前后相连的地图）',
    party: '玩家小队（角色、技能与成长方向）',
    tune: '调整玩法体验（修改已有的规则、单位和地图）',
    units: '单位',
    terrains: '地形',
    types: '兵种与克制',
};

const SIDES = ['player', 'enemy', 'ally'];
export const AI_NAMES = { aggressive: '主动出击', defensive: '原地迎击', stationary: '固守不动', ranged: '远程游击', flee: '逃跑' };
export const AIS = Object.keys(AI_NAMES);
const KEYS = ['unitTypes', 'terrains', 'units', 'maps'];
export const DESIGN_LABELS = { unitTypes: '兵种', terrains: '地形', units: '单位', maps: '地图' };

// ---------------------------------------------------------------- 提示词

function effectList(defs) {
    return Object.entries(defs).map(([id, d]) => `${id}（${d.name}${d.noValue ? '' : `，数值单位：${d.unit || ''}`}${d.instant ? '，立即生效' : ''}）`).join('；');
}

function terrainLine(t) {
    const bits = [`移动消耗${t.moveCost ?? 1}`];
    if (t.passable === false) bits.push(t.flyable === false ? '不可通过' : '仅飞行可过');
    if (Number(t.defBonus)) bits.push(`减伤${t.defBonus}%`);
    if (Number(t.avoid)) bits.push(`闪避${t.avoid}%`);
    if (Number(t.healPct)) bits.push(`回复${t.healPct}%`);
    if (Number(t.enterDamage) || Number(t.turnDamagePct)) bits.push('有地形伤害');
    if (terrainEffectSummary(t)) bits.push(`落脚效果：${terrainEffectSummary(t)}`);
    if (Number(t.visionBonus)) bits.push(`视野+${t.visionBonus}`);
    if (Number(t.conceal)) bits.push(`隐蔽${t.conceal}`);
    if (t.blockSight) bits.push('遮挡视线');
    return `- ${t.name}（${bits.join('，')}）${t.desc ? `：${t.desc}` : ''}`;
}

function unitLine(u, types) {
    const type = types.find(t => t.id === u.typeId)?.name;
    const stats = u.kind === 'object' ? `HP${u.hp} DEF${u.def} MDEF${u.mdef}` : `HP${u.hp} ATK${u.atk} MATK${u.matk} DEF${u.def} MDEF${u.mdef} AGI${u.agi} MOV${u.mov} 射程${u.rangeMin}-${u.rangeMax}`;
    const skills = (u.skills || []).map(s => `${s.name}${s.learn ? `（Lv.${s.learn} 学会）` : ''}`).join('、');
    const air = [u.flying && '飞行', u.antiAir && '普通攻击可对空'].filter(Boolean).join('、');
    return `- ${u.name}｜${{ player: '我方', enemy: '敌方', ally: '友军' }[u.side]}${u.kind === 'object' ? '｜建筑' : ''}${type ? `｜兵种：${type}` : ''}${isGrowing(u) ? `｜小队 Lv.${growthConfig(u.growth).level}` : ''}｜${stats}${air ? `｜${air}` : ''}${actionsOf(u) > 1 ? `｜每回合行动${actionsOf(u)}次` : ''}${skills ? `｜技能：${skills}` : ''}${u.looks?.length ? `｜立绘：${u.looks.map(l => l.name).join('、')}` : ''}`;
}

/** 数值的参考范围：按防御基准换算，玩家改过基准的资料卡也适用 */
function statGuide(rules) {
    const r = (a, b) => [a, b].map(v => Math.round(v * (Number(rules.defenseScale) || 600) / 600)).join('–');
    return `- 数值量级（开局强度）：HP 普通敌人 ${r(600, 900)}、我方 ${r(1000, 1500)}、首领 ${r(2000, 3500)}；ATK / MATK ${r(350, 600)}；DEF / MDEF ${r(50, 400)}；AGI 3–11（只影响命中，不随量级放大）；MOV 4–6。资料卡里已有单位时，以它们的数值为准。`;
}

/** 伤害、命中、效果预设、对空等规则说明（设计与成长共用） */
export function designRules(rules = {}) {
    return [
        `- 伤害：${rules.formula === 'diminishing' || !rules.formula ? `攻击 × 威力% × ${rules.defenseScale || 600} ÷ (${rules.defenseScale || 600} + 防御)，物理用 ATK/DEF，魔法用 MATK/MDEF` : rules.formula === 'ratio' ? '比例公式 a²/(a+防御)' : '攻击 − 防御'}。命中率＝${rules.baseHit ?? 95}% + (攻方AGI − 守方AGI) × ${rules.agiFactor ?? 3}% − 地形闪避。`,
        statGuide(rules),
        '- 韧性 tough：每次防御或反击消耗 1 点；视野 vision：战争迷雾中能看到几格（默认 4，侦察兵 6–8，建筑 0）。',
        '- 每回合行动次数 actions：默认 1，可以省略。每次都能移动并攻击，设为 2 相当于战力翻倍；只给需要突出的主角或首领用，不要给普通单位。',
        '- 建筑（kind=object，如城门、水晶）只有 hp / def / mdef，不会行动；keyTarget=true 的是关键目标（守城战、护送战要保护的我方目标，突围战、潜入战必须抵达的我方角色，追击战要拦下的敌人，进攻战要摧毁的敌方目标）。',
        '- 任务 mission.type：annihilate 歼灭（turns 为回合限制，0 不限）；defend 守城（需要我方关键目标，turns 为坚守回合）；assault 进攻（需要敌方关键目标）；escape 突围（need 名我方角色抵达 zone 即胜利，0＝全员）；escort 护送（我方/友军的关键角色抵达 zone，友军会自己走过去）；capture 占领（每回合结束时控制 zone 的全部据点，累计 hold 回合）；chase 追击（敌方的关键角色会逃向 zone，要在逃脱前击败）；stealth 潜入（need 名我方角色不被发现地抵达 zone，0＝全员）。lossLimit：守城、护送、追击中损失或逃脱几个算失败，默认 1。',
        '- 目标区域 zone：只有 escape、escort、capture、chase、stealth 需要（主要任务或 fallback 用到都要写，两者共用），用矩形列表表示，x、y 是左上角（从 1 开始），w、h 是宽高；相连的格子算一处，占领战用分开的矩形做 1–3 处据点。要画在能走到的格子上，不能包含相关角色的起始位置，并与起点隔开足够的距离：突围、护送约 2–4 回合路程；追击时逃跑者离 zone 约 3–5 回合路程，我方要有机会追上或截住。其他任务省略 zone。',
        '- 次要目标 mission.fallback（可省略）：主要任务失败、但我方还有人时，不判负而是转入它，完成了仍算胜利。字段与 mission 相同，turns 从转入时算起；类型要与主要任务不同，且不能是 stealth。适合苛刻的任务，例如潜入被发现后转 annihilate 或 escape，追击让目标逃脱后转 annihilate，守城失守后转 escape。noReward=true 时靠次要目标获胜不发通过奖励。没有合理的后备就省略，不要每关都加。',
        '- 关卡剧情 script（可省略）：when 满足时，do 里的效果依次发生，每个剧情一场只触发一次。只写该类型用到的字段。who 写单位名，或用 player、ally、enemy 代表阵营。',
        '  - when.type：start 战斗开始；turn 第 turn 回合开始；down：who 倒下累计 count 名；hp：who 的 HP 降到 pct% 以下；reach：who 停在 zone 的任一格（show=true 时在战场上标出，埋伏就不要标）；meet：who 与 with 相邻；shift 转入次要目标；victory 胜利；defeat 失败（后两种只能用 talk 和 note）。',
        `  - do.type：talk 台词（who 是说话的单位，省略＝旁白；text 每条一两句；look 可以指定这一句显示的立绘名）；note 只告诉叙述 AI 的提示；spawn 让 unit 在 x、y 登场 count 名；leave 让 who 离场（不算倒下）；side 让 who 改投 side；hp 按最大 HP 的 amount% 增减（负数为受伤，不会致死）；status 给 who 附加 effect（value、turns），可选 ${storyEffects().map(([k, n]) => `${k} ${n}`).join('、')}；look 把 who 的立绘换成 look（单位已有的立绘名，省略＝恢复；没有列出立绘的单位不要用）；boost 给 who 临时强化（name 名称、desc 表现、hp 最大 HP 提高 %、effects 特质效果，turns 0＝到战斗结束），适合觉醒、暴走、受到祝福的时刻，不写回角色资料；skills 改变 who 能用的技能：mode 为 lock 停用、unlock 恢复（skills 写技能名，或 all=true 表示全部，attack=true 连同普通攻击与反击；who 是阵营时只能用 all 和 attack），add 获得新技能（add 写完整的技能，格式同 units[].skills），只在本场战斗有效；terrain 把 zone 变成 terrain；mission 改变任务（turns 从这一回合算起）；end 直接以 result 结束，text 写原因。`,
        '  - 剧情先于胜负判定：最后的敌人倒下时触发的援军会让战斗继续。剧情里登场的单位也要写在 units 里，不必放进 placements。每张地图 2–5 个就够，让开场、转折和结局各有一段，不要打断太多次。',
        '- 关卡角色设定 roles（可省略）：某个单位只在这一关使用的立绘 look（单位已有的立绘名）和临时强化 boost（写法同剧情的 boost），登场时就生效，不影响其他关卡和角色资料。',
        '- 技能限制 roles[].kit（可省略）：角色登场时就不能用某些技能，例如没带武器潜入、被缴械、魔力被封。skills 写停用的技能名，all=true 停用全部原有技能，attack=true 停用普通攻击和反击，reason 写原因（会显示给玩家），add 给这一关临时使用的技能（写完整的技能，格式同 units[].skills，例如徒手格斗、捡来的短棍）。限制要符合处境，并留给玩家能过关的办法：给一两个临时技能，或在剧情里用 skills 效果让角色拿回武器（mode=unlock）。',
        '- 潜入战：被发现之前，敌人不会攻击，只看得见面前 3 格宽、深度等于 vision 的矩形，不看背后和两侧；墙挡住视线，conceal 地形只在近处被看见。placements 里的敌人用 look 写初始朝向，patrol 写行动规律：still 不动，turn 每回合顺时针转 90 度，walk 每回合沿朝向走最多 2 格，走到 leg 格（0＝遇到障碍为止）或被挡住时用一回合掉头。我方行动结束时站在警戒范围里、或攻击敌人却没有击倒就会被发现。设计时用墙和树丛留出能躲的地方，让守卫的范围有空档，起始位置不能在警戒范围内，守卫 vision 3–4 为宜；一般都要写 fallback。被发现并转入 fallback 后警报响起：敌人（包括之后的增援）一直知道我方位置，defensive 也会主动追击，stationary 仍守在原地，所以守卫数量要让我方正面打得过或逃得掉；mission.hunt=false 可以关闭持续追踪，让我方能甩掉追兵。look、patrol、leg 只在潜入战里有效，其他任务省略。',
        '- AI 行为 ai：aggressive 主动出击、defensive 原地迎击、stationary 固守不动、ranged 远程游击、flee 逃跑。',
        '- 技能 kind=support 为辅助，target 决定作用对象（tile＝传送到空地）；伤害技能的 power 为威力百分比。cooldown 为冷却回合。',
        `- 技能效果 type 只能从以下预设中选：${effectList(EFFECTS)}。`,
        `- 特质效果 type 只能从以下预设中选：${effectList(TRAIT_EFFECTS)}；属性类效果 flat=true 时为固定值，否则为百分比。`,
        `- 地形 effects 是单位落脚（移动终点、传送、召回）时获得的效果，type 只能从以下预设中选：${effectList(TERRAIN_EFFECTS)}；例如沼泽「封印防御」、圣泉「临时HP」。没有就省略。`,
        '- noCounter：伤害技能打出后目标无法反击（仍可防御），适合少数威力大或突袭类的招式，不要滥用。',
        `- 对空：单位的 antiAir＝普通攻击可以打到飞行单位（弓箭手等），技能的 antiAir＝该技能可以打到飞行单位（火球、箭雨等）。${rules.airTarget === 'antiAir' ? '当前规则：飞行单位只能被对空攻击或其他飞行单位打到，请给远程、对空类单位和技能设置 antiAir，并确保有飞行敌人时我方有对空手段。' : '当前规则下任何攻击都能打到飞行单位，antiAir 只在以后开启对空规则时生效。'}`,
        '- 兵种克制 vs：dmg 伤害倍率%（100 不变），hit 命中修正%，tough 被攻击方招架时消耗的韧性倍数（默认 1）。还可以加强力效果，都可省略：noCounter 对方无法反击这次攻击；drain 命中后再削减几点韧性；effects 命中后附加的减益（只能用减益类效果 id，例如 break 破防：当场不能反击，下次受到攻击时也不能反击）。克制越强，站位越重要，不要每一组都加。',
        '- 技能的 type：打敌人时改按这个兵种计算克制，省略＝用单位自己的兵种；只影响出手，挨打时仍按单位的兵种。适合让一个角色应对不同的敌人，例如弓兵游侠的匕首技能写刺客的兵种名，用来克制弓兵。少量使用。',
        '- 地图坐标 x、y 从 1 开始（x 列从左到右，y 行从上到下）。rows 的每个字符都必须出现在 legend 里，legend 的值是地形名（已有或本次新建的）。',
        '- 地形属性：moveCost 移动消耗；passable 步行可通过；flyable 飞行可通过；avoid 闪避加成%；defBonus 减伤%；healPct 回合回复%；visionBonus 视野加成；conceal 隐蔽距离（单位只能被这么近的敌人发现）；blockSight 遮挡视线。',
        `- 地形 tile 是格子的像素图，按外观选最接近的 id，没有合适的就省略（只显示颜色和符号）；数值仍要自己写。可选：${tileCatalog().join('；')}。`,
        `- 地图不要做成全图可跑的空旷矩形。先定战场的轮廓，再放单位：用不可通过的自然地形勾出不规则的边界，并向场内伸出山脊、崖角、水面或密林，把战场分成 2–4 块，用 1–3 格宽的隘口、桥、浅滩相连。不可通过的格子一般占全图 15%–35%，成片摆放，不要零星撒点，也不要只沿四边围一圈。可用：${barrierCatalog().join('；')}。`,
        '- 双方之间至少留两条长短或险易不同的路线（例如正面的隘口和绕远的林间小路），要紧处配上高地、掩体。每个地面单位、增援点和目标区域都要走得到；写完 rows 后逐行检查通路没有被封死。岩壁、密林会挡住视线，陡坡、湖泊、深谷不挡，远程单位可以隔着射击；飞行单位能越过它们，但越不过人造的墙和洞窟岩壁。',
        '- 室内地图用墙隔出大小不一的房间和走廊，用门、窗连通，再按房间用途摆家具：柜台、沙发、木箱当掩体，衣柜、石柱、书架挡路又挡视线。家具会自动垫上周围的地板；相邻的同种床、沙发、柜台、桌子会连成一件。',
        '- 单位放在能站立的格子上，不要两个单位放在同一格；我方通常在一侧，敌方在另一侧，留出接敌的空间。',
        '- 玩家本人的单位 aliases 写 {{user}}，角色卡主角的单位写 {{char}}（可以再加其他称呼）：聊天 AI 靠它把棋子和人物对上，头像也会自动使用。hero=true 指定叙述时聚焦的主角，只有主角的 aliases 没写 {{user}} 时才需要，最多一个。',
        ...growthRules(),
        '- wbEntry：如果单位对应世界书里的某个角色或种族条目，写上条目名（与下方世界书标题一致），插件会自动绑定。',
    ];
}

/** 小队与成长的写法（设计助手与创作者工具共用） */
export function growthRules() {
    return [
        '- 技能的 preMove：辅助技能「移动前可用」。还没移动时释放，用掉本次的攻击 / 技能机会，但之后仍能移动；适合起步加速、先给同伴加增益再走位。省略时，提高移动力（mov_up）的己方技能自动为 true，其余为 false。想要完全不消耗行动时用 quick，两者不必同时写。',
        '- 技能的 learn：到几级学会，省略＝一开始就会，例如 "learn": 5。小队成员看成长的等级（要开启 growth），敌人和友军看关卡等级；还没学会的技能不能使用。给会成长的角色安排学习路线时，一开始留 1–2 个技能，其余每隔 3–5 级学会一个，越晚学会的越强，不要超过 maxLevel。只对 units 里的技能有效。',
        '- squad=true 表示编入小队，是属于玩家的角色，只有小队成员能成长；主要伙伴才写，一次性登场的友军不写，敌人和建筑不能编入。',
        `- 关卡等级：地图的 levels 设定本关敌人（enemy）与友军（ally）的等级，placements 与 reinforcements 里的 level 可以单独指定（例如头目高几级）；0 或省略＝使用单位本身的数值（视为 1 级）。每高一级，友军大约 HP +100、攻击 +35、防御 +15，敌人默认是它的 ${ENEMY_RATE}%。后期关卡想让已有的敌人或友军变强时用等级，不要另建一个同类单位；等级参考小队成员现在的等级。对小队成员和建筑无效。`,
        `- growth 成长（需要 squad=true）：战斗中获得经验并升级，全部字段可省略。focus 侧重点：${Object.entries(GROWTH_FOCUS).filter(([k]) => k !== 'custom').map(([k, f]) => `${k}（${f.label}）`).join('、')}；rate 是每级提高属性的倍率 %，xpRate 是经验倍率 %；升到下一级需要 baseXp + stepXp ×（等级 − 1）；triggers 写经验值表示开启、写 false 表示关闭：${Object.entries(XP_TRIGGERS).map(([k, t]) => `${k}（${t.label}，默认${t.on ? ` ${t.xp}` : '关闭'}）`).join('、')}。按角色定位选侧重点和时机，例如治疗者开启 support，前排开启 guard。`,
    ];
}

export const SCHEMA = `{
  "unitTypes": [{ "name": "兵种名", "desc": "说明", "color": "#rrggbb",
    "vs": [{ "target": "被攻击的兵种名", "dmg": 150, "hit": 10, "tough": 2, "noCounter": false, "drain": 0, "effects": [{ "type": "减益效果 id", "value": 30, "turns": 1 }] }] }],
  "terrains": [{ "name": "地形名", "symbol": "一个字符", "color": "#rrggbb", "tile": "地块图 id 或省略", "moveCost": 1, "passable": true, "flyable": true,
    "avoid": 0, "defBonus": 0, "healPct": 0, "enterDamage": 0, "enterDamagePct": 0, "turnDamage": 0, "turnDamagePct": 0, "damageFlying": false,
    "visionBonus": 0, "conceal": 0, "blockSight": false, "effects": [{ "type": "效果 id", "value": 30, "turns": 1 }], "desc": "给叙事用的描述" }],
  "units": [{ "name": "单位名", "side": "player|enemy|ally", "kind": "unit|object", "type": "兵种名或省略", "icon": "棋子上的一个字", "color": "#rrggbb",
    "aliases": "故事中的称呼，逗号分隔", "keyTarget": false, "wbEntry": "对应的世界书条目名（可省略）",
    "hp": 20, "atk": 8, "matk": 4, "def": 4, "mdef": 3, "agi": 5, "mov": 5, "tough": 2, "vision": 4, "actions": 1,
    "rangeMin": 1, "rangeMax": 1, "atkType": "physical|magical", "attackOrder": "normal|last", "weaponName": "", "flying": false, "antiAir": false,
    "ai": "aggressive|defensive|stationary|ranged|flee", "squad": false, "hero": false,
    "growth": { "level": 1, "maxLevel": 20, "baseXp": 100, "stepXp": 20, "xpRate": 100, "rate": 100, "focus": "balanced|power|magic|guard|speed", "triggers": { "kill": 30, "victory": 50 } },
    "traits": [{ "name": "特质名", "desc": "说明", "effects": [{ "type": "特质效果 id", "value": 10, "flat": false }] }],
    "skills": [{ "name": "技能名", "type": "兵种名或省略", "kind": "physical|magical|support", "target": "enemy|ally|self|tile", "power": 150,
      "rangeMin": 1, "rangeMax": 1, "radius": 0, "attackMode": "normal|mapLine|mapArea", "lineLength": 3, "mapTargets": "all|enemy",
      "cooldown": 0, "uses": 0, "hitMod": 0, "sureHit": false, "quick": false, "antiAir": false, "noCounter": false, "learn": 0,
      "effects": [{ "type": "效果 id", "value": 30, "turns": 2 }], "desc": "技能描述" }],
    "notes": "" }],
  "maps": [{ "name": "地图名", "desc": "战场概况", "w": 12, "h": 8,
    "legend": { "字符": "地形名" }, "rows": ["每行正好 w 个字符，共 h 行"],
    "placements": [{ "unit": "单位名", "x": 1, "y": 1, "level": 0, "look": "up|right|down|left", "patrol": "still|turn|walk", "leg": 0 }],
    "levels": { "enemy": 0, "ally": 0 },
    "mission": { "type": "annihilate|defend|assault|escape|escort|capture|chase|stealth", "turns": 0, "lossLimit": 1, "need": 1, "hold": 2, "hunt": true,
      "fallback": { "type": "annihilate|defend|assault|escape|escort|capture|chase", "turns": 0, "lossLimit": 1, "need": 1, "hold": 2, "noReward": false } },
    "zone": [{ "x": 12, "y": 3, "w": 1, "h": 3 }],
    "fog": { "enabled": false, "ai": true },
    "reinforcements": [{ "unit": "单位名", "x": 12, "y": 4, "count": 1, "startTurn": 2, "every": 0, "times": 0, "level": 0 }],
    "roles": [{ "unit": "单位名", "look": "立绘名", "boost": { "name": "强化名", "desc": "说明", "hp": 0, "effects": [{ "type": "特质效果 id", "value": 30, "flat": false }] },
      "kit": { "all": false, "skills": ["停用的技能名"], "attack": false, "reason": "原因", "add": [{ "name": "技能名" }] } }],
    "script": [{ "name": "剧情名",
      "when": { "type": "start|turn|down|hp|reach|meet|shift|victory|defeat", "who": "单位名或阵营", "with": "单位名或阵营", "turn": 2, "count": 1, "pct": 50, "zone": [{ "x": 6, "y": 3, "w": 1, "h": 3 }], "show": false },
      "do": [{ "type": "talk|note|spawn|leave|side|hp|status|look|boost|skills|terrain|mission|end", "who": "单位名或阵营", "text": "台词", "look": "立绘名", "unit": "单位名", "x": 12, "y": 4, "count": 1, "level": 0,
        "side": "player|ally|enemy", "amount": -30, "effect": "状态 id", "value": 30, "turns": 2, "name": "强化名", "desc": "说明", "hp": 0, "effects": [{ "type": "特质效果 id", "value": 30, "flat": false }],
        "mode": "lock|unlock|add", "all": false, "skills": ["技能名"], "attack": false, "reason": "原因", "add": [{ "name": "技能名" }],
        "terrain": "地形名", "zone": [{ "x": 6, "y": 3, "w": 1, "h": 1 }],
        "mission": { "type": "annihilate|defend|assault|escape|escort|capture|chase", "turns": 0, "lossLimit": 1, "need": 1, "hold": 2 }, "result": "victory|defeat" }] }] }]
}`;

const TASK_RULES = {
    story: '根据「最近的剧情」设计一场接下来要发生的战斗：地点、敌人、我方出场角色、任务目标都要与剧情一致（剧情中在场的我方角色才出场）。输出 1 张地图，以及需要的新单位、新地形和兵种；已有的单位和地形直接用名字引用。地图的 name 用剧情中的地点或事件命名，desc 写清战斗的起因与局势，并用 script 安排开场和转折的台词。',
    battle: '设计一场完整的战斗：输出 1 张地图，以及这场战斗需要的新单位（我方、敌方，必要时友军和建筑）、新地形和兵种。已有的单位和地形可以直接用名字引用，不必重复输出。',
    map: '设计 1 张地图（maps 数组只放一张）。',
    campaign: '设计一段连续的战役：输出 {count} 张地图（maps 按先后顺序），以及需要的新单位、新地形和兵种。每张地图的地点、任务类型和玩法要有变化，难度逐步上升，最后一张是高潮；同一批我方角色贯穿始终。每张地图的 name 写成「第一章 地名」的形式，desc 写清与上一场如何衔接，并用 script 写开场、转折和结局，让各章的剧情连起来。为节省篇幅，敌人尽量在多张地图中复用。',
    party: '设计玩家的小队：只输出 units（用到不存在的兵种时可以给出 unitTypes），side 都是 player，squad 都是 true，并按角色定位写 growth。成员定位要互补（前排、输出、辅助、侦察等），每人 2–3 个能互相配合的技能和 1 个体现性格的特质。已有的角色不要重复输出。',
    units: '设计单位，只输出 units；如果用到了不存在的兵种，可以在 unitTypes 里一并给出。不要输出 maps。',
    terrains: '设计地形，只输出 terrains。',
    types: '设计兵种及它们之间的克制关系，只输出 unitTypes。可以把已有兵种作为 vs 的 target。',
};

export const MAP_TASKS = ['battle', 'map', 'story', 'campaign'];

/** 资料卡已有内容的简表 */
export function existingContent(profile) {
    const types = profile.unitTypes || [];
    const out = ['## 资料卡中已有的内容（可以直接用名字引用）'];
    out.push('地形：', ...(profile.terrains || []).map(terrainLine));
    if (types.length) out.push('兵种：', ...types.map(t => `- ${t.name}${t.desc ? `：${t.desc}` : ''}`));
    if ((profile.units || []).length) out.push('单位：', ...profile.units.map(u => unitLine(u, types)));
    if ((profile.maps || []).length) out.push(`地图：${profile.maps.map(m => `${m.name}（${m.w}×${m.h}，${MISSION_NAMES[m.mission?.type] || '歼灭战'}）`).join('、')}`);
    return out;
}

/**
 * @param {object} profile 当前资料卡
 * @param {object} o
 * @param {string} o.task DESIGN_TASKS 的键
 * @param {string} o.request 用户的要求
 * @param {{w:number,h:number}} [o.size] 地图尺寸
 * @param {boolean} [o.allowNew] 地图任务是否允许新建单位 / 地形 / 兵种
 * @param {string} [o.lore] 世界书内容
 * @param {string} [o.character] 角色卡设定
 * @param {string} [o.previous] 上一版设计（JSON 文本），与 feedback 一起用于修改
 * @param {string} [o.feedback]
 * @returns {{system:string, user:string}}
 */
export function buildDesignPrompt(profile, { task = 'battle', request = '', size = null, count = 3, allowNew = true, experience = null, lore = '', character = '', chat = '', previous = '', feedback = '' } = {}) {
    const types = profile.unitTypes || [];
    const rules = profile.rules || {};
    const system = [
        '你是 SRPG（战棋）关卡与单位设计师，为一个 SillyTavern 战棋插件设计游戏内容。',
        '设计必须符合下方提供的世界观设定（世界书与角色设定）：名称、外观、能力、阵营和地形都要贴合这个世界，不要引入设定之外的元素。',
        '数值要和已有内容保持平衡，可参考下方已有单位的数值。',
        '只输出一个 JSON 对象，不要输出任何解释、注释或 Markdown 以外的文字；可以放在 ```json 代码块中。',
        '',
        '## JSON 格式（只输出本次任务需要的字段，其余字段可省略，省略时使用默认值）',
        SCHEMA,
        '',
        '## 规则说明',
        ...designRules(rules),
    ].join('\n');

    const ctx = [];
    if (character) ctx.push('## 角色卡设定', character, '');
    if (lore) ctx.push('## 世界书（世界观设定）', lore, '');
    if (chat) ctx.push('## 最近的剧情（聊天记录，越靠后越新）', chat, '');
    ctx.push(...existingContent(profile));
    ctx.push('', '## 本次任务', (TASK_RULES[task] || TASK_RULES.battle).replace('{count}', count));
    if (['battle', 'map', 'story', 'campaign'].includes(task) && size?.w && size?.h) ctx.push(`地图尺寸：宽 ${size.w} × 高 ${size.h}。`);
    if (task === 'map' && !allowNew) ctx.push('只能使用已有的单位和地形，不要输出 units、terrains、unitTypes。');
    if (task === 'map' && allowNew) ctx.push('如果已有的单位或地形不够用，可以在 units、terrains、unitTypes 中新建。');
    if (MAP_TASKS.includes(task)) ctx.push(`地图可以直接使用这些预设地形的名字，它们自带数值和像素图，不必在 terrains 里定义：${Object.values(TILES).map(t => t.name).filter(n => !(profile.terrains || []).some(t => t.name === n)).join('、')}。`);
    const exp = experienceLines(experience || {});
    if (exp.length) ctx.push('', '## 玩家想要的体验（与用户的要求冲突时，以用户的要求为准；与本次任务无关的忽略）', ...exp);
    if (request.trim()) ctx.push('', '## 用户的要求', request.trim());
    if (previous) {
        ctx.push('', '## 上一版设计', previous);
        ctx.push('', '## 修改意见', feedback.trim() || '请改进上一版设计。', '请输出修改后的完整 JSON（包含所有要保留的内容）。');
    }
    return { system, user: ctx.join('\n') };
}

// ---------------------------------------------------------------- 解析回复

/** 从模型回复中取出 JSON 对象（容忍代码块、思考过程、尾逗号） */
export function parseDesignReply(text) {
    let s = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    const start = s.search(/[{[]/);
    if (start < 0) throw new Error('回复中没有找到 JSON');
    const open = s[start], close = open === '{' ? '}' : ']';
    const end = s.lastIndexOf(close);
    if (end <= start) throw new Error('回复中的 JSON 不完整（可能被截断，请提高最大输出长度）');
    const body = s.slice(start, end + 1);
    let data;
    try {
        data = JSON.parse(body);
    } catch {
        try {
            data = JSON.parse(body.replace(/,\s*([}\]])/g, '$1').replace(/[“”]/g, '"'));
        } catch (err) {
            throw new Error(`JSON 解析失败：${err.message}`);
        }
    }
    if (Array.isArray(data)) data = { units: data };
    if (!data || typeof data !== 'object') throw new Error('回复不是 JSON 对象');
    return data;
}

// ---------------------------------------------------------------- 校验与转换

export const num = (v, def, min = -Infinity, max = Infinity) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};
export const int = (v, def, min, max) => Math.round(num(v, def, min, max));
export const str = (v, def = '') => (v == null ? def : String(v)).trim();
export const bool = (v, def = false) => (typeof v === 'boolean' ? v : v == null ? def : ['true', '1', 'yes', '是'].includes(String(v).toLowerCase()));
const color = (v, def = '') => /^#[0-9a-f]{6}$/i.test(str(v)) ? str(v) : def;
export const pick = (v, list, def) => list.includes(v) ? v : def;
export const arr = v => Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : [];

/** 效果 id：接受 id 或中文名 */
function effectId(defs, v) {
    const s = str(v);
    if (defs[s]) return s;
    return Object.entries(defs).find(([, d]) => d.name === s)?.[0] || null;
}

/** 名称不能与资料卡已有的同类内容重复 */
function uniqueName(name, taken) {
    let n = name, i = 2;
    while (taken.has(n)) n = `${name}（${i++}）`;
    taken.add(n);
    return n;
}

/**
 * 把模型给出的设计转换成资料卡数据。新内容都分配新 id；引用按名字匹配本次新建的内容，其次是资料卡已有的内容。
 * @param {object} raw parseDesignReply 的结果
 * @param {object} profile 当前资料卡
 * @param {{entries?: {book:string, uid:number, label:string, keys:string[]}[]}} [opt] 世界书条目，用于绑定 wbEntry
 * @returns {{unitTypes:object[], terrains:object[], units:object[], maps:object[], warnings:string[], tips:string[]}} tips：布局上的建议，内容没有被改动
 */
export function normalizeDesign(raw, profile, { entries = [] } = {}) {
    const warnings = [];
    const out = { unitTypes: [], terrains: [], units: [], maps: [], warnings, tips: [] };
    const findBy = (list, name) => list.find(x => x.name === name) || list.find(x => str(x.name).toLowerCase() === str(name).toLowerCase());
    // 新内容与已有内容重名时会改名；设计内的引用仍按模型给出的原名优先指向新内容
    const original = new Map();
    const fresh = (list, name) => list.find(x => original.get(x) === name) || findBy(list, name);

    // 兵种（先建好 id，vs 之后再解析，允许互相引用）
    const typeNames = new Set((profile.unitTypes || []).map(t => t.name));
    const rawTypes = arr(raw.unitTypes);
    for (const r of rawTypes) {
        const name = str(r?.name);
        if (!name) { warnings.push('忽略了一个没有名称的兵种'); continue; }
        const t = makeUnitType({ name: uniqueName(name, typeNames), desc: str(r.desc), color: color(r.color) });
        original.set(t, name);
        out.unitTypes.push(t);
    }
    const typeRef = name => name ? fresh(out.unitTypes, str(name)) || findBy(profile.unitTypes || [], str(name)) || null : null;
    rawTypes.filter(r => str(r?.name)).forEach((r, i) => {
        const t = out.unitTypes[i];
        const vs = Array.isArray(r.vs) ? r.vs : Object.entries(r.vs || {}).map(([target, v]) => ({ target, ...(v || {}) }));
        for (const v of vs) {
            const target = typeRef(v?.target);
            if (!target) { warnings.push(`兵种「${t.name}」的克制对象「${str(v?.target)}」不存在，已忽略`); continue; }
            const m = { dmg: int(v.dmg, 100, 0, 1000), hit: int(v.hit, 0, -100, 100), tough: int(v.tough, 1, 0, 10) };
            if (bool(v.noCounter)) m.noCounter = true;
            if (int(v.drain, 0, 0, 10)) m.drain = int(v.drain, 0, 0, 10);
            const effects = arr(v.effects).map(e => {
                const type = effectId(MATCHUP_EFFECTS, e?.type);
                if (!type) { warnings.push(`兵种「${t.name}」克制「${target.name}」的效果「${str(e?.type)}」不是减益类预设效果，已忽略`); return null; }
                const def = EFFECTS[type];
                return { type, value: def.noValue ? 0 : num(e.value, def.value ?? 0, 0, 999), turns: int(e.turns, 1, 1, 99) };
            }).filter(Boolean);
            if (effects.length) m.effects = effects;
            if (!isNeutralMatchup(m)) t.vs[target.id] = m;
        }
    });

    // 地形
    const terrainNames = new Set((profile.terrains || []).map(t => t.name));
    for (const r of arr(raw.terrains)) {
        const name = str(r?.name);
        if (!name) { warnings.push('忽略了一个没有名称的地形'); continue; }
        const tile = findTile(str(r.tile)) || findTile(name);
        original.set(out.terrains[out.terrains.push({}) - 1], name);
        Object.assign(out.terrains.at(-1), {
            id: uid('ter'), name: uniqueName(name, terrainNames), symbol: Array.from(str(r.symbol))[0] || '', color: color(r.color, TILES[tile]?.color || '#a1887f'), tile,
            moveCost: num(r.moveCost, 1, 0.1, 99), passable: bool(r.passable, true), flyable: bool(r.flyable, true),
            avoid: int(r.avoid, 0, -100, 100), defBonus: int(r.defBonus, 0, -100, 100), healPct: int(r.healPct, 0, 0, 100),
            enterDamage: int(r.enterDamage, 0, 0, 99999), enterDamagePct: int(r.enterDamagePct, 0, 0, 100),
            turnDamage: int(r.turnDamage, 0, 0, 99999), turnDamagePct: int(r.turnDamagePct, 0, 0, 100), damageFlying: bool(r.damageFlying),
            visionBonus: int(r.visionBonus, 0, -10, 10), conceal: int(r.conceal, 0, 0, 20), blockSight: bool(r.blockSight), desc: str(r.desc),
            effects: arr(r.effects).map(e => {
                const type = effectId(TERRAIN_EFFECTS, e?.type);
                if (!type) { warnings.push(`地形「${name}」的落脚效果「${str(e?.type)}」不是可用的预设效果，已忽略`); return null; }
                const def = EFFECTS[type];
                return { type, value: def.noValue ? 0 : num(e.value, def.value ?? 0, 0, 999), turns: def.instant ? 0 : int(e.turns, 1, 1, 99) };
            }).filter(Boolean),
        });
    }
    // 没有定义但与像素地块预设同名的地形（沙滩、地牢墙壁…）直接使用预设
    const presetTerrain = name => {
        const tile = Object.values(TILES).find(t => t.name === name)?.id;
        if (!tile) return null;
        const t = terrainFromTile(tile, uid('ter'));
        original.set(t, name);
        out.terrains.push(t);
        return t;
    };
    const terrainRef = name => fresh(out.terrains, str(name)) || findBy(profile.terrains || [], str(name)) || presetTerrain(str(name));

    // 单位
    const unitNames = new Set((profile.units || []).map(u => u.name));
    for (const r of arr(raw.units)) {
        const name = str(r?.name);
        if (!name) { warnings.push('忽略了一个没有名称的单位'); continue; }
        const object = r.kind === 'object';
        const type = typeRef(r.type ?? r.unitType);
        if (str(r.type ?? r.unitType) && !type) warnings.push(`单位「${name}」的兵种「${str(r.type ?? r.unitType)}」不存在，已设为无兵种`);
        const rangeMin = int(r.rangeMin, 1, 1, 20);
        const u = makeUnit({
            name: uniqueName(name, unitNames), side: pick(r.side, SIDES, 'enemy'), kind: object ? 'object' : 'unit', typeId: type?.id || '',
            icon: Array.from(str(r.icon))[0] || '', color: color(r.color), aliases: str(r.aliases), keyTarget: bool(r.keyTarget), notes: str(r.notes),
            hp: int(r.hp, 1000, 1, 999999), atk: int(r.atk, 400, 0, 99999), matk: int(r.matk, 200, 0, 99999), def: int(r.def, 200, 0, 99999), mdef: int(r.mdef, 150, 0, 99999),
            agi: int(r.agi, 5, 0, 999), mov: int(r.mov, 5, 0, 20), tough: int(r.tough, 2, 0, 10), vision: int(r.vision, object ? 0 : DEFAULT_VISION, 0, 20),
            rangeMin, rangeMax: Math.max(rangeMin, int(r.rangeMax, rangeMin, 1, 20)),
            atkType: pick(r.atkType, ['physical', 'magical'], 'physical'), attackOrder: pick(r.attackOrder, ['normal', 'last'], 'normal'),
            weaponName: str(r.weaponName), flying: !object && bool(r.flying), antiAir: !object && bool(r.antiAir), ai: object ? 'stationary' : pick(r.ai, AIS, 'aggressive'),
        });
        const actions = int(r.actions, 1, 1, MAX_ACTIONS);
        if (actions > 1 && !object) u.actions = actions; // 默认值不写进单位，已有角色卡的指纹不变
        if (object) Object.assign(u, { atk: 0, matk: 0, agi: 0, mov: 0, tough: 0 });
        u.traits = arr(r.traits).map(t => traitFrom(t, u, warnings));
        u.skills = object ? [] : arr(r.skills).map(s => skillFrom(s, u, warnings, typeRef)).filter(Boolean);
        const looks = cleanLooks(arr(r.looks).filter(l => str(l?.name)).map(l => ({ name: str(l.name), hidden: bool(l.hidden) }))); // 图片只有写卡工具能提供，见 creator.js
        if (looks.length) u.looks = looks;
        u.mapReckless = bool(r.mapReckless, true);
        if (bool(r.hero) && u.side !== 'enemy' && !object) u.hero = true;
        if (bool(r.squad)) {
            if (canJoinSquad(u)) u.squad = true;
            else warnings.push(`单位「${name}」不能编入小队（squad）：只有我方 / 友军的角色可以`);
        }
        if (r.growth && typeof r.growth === 'object') {
            if (u.squad) u.growth = growthFrom(r.growth);
            else if (canSetLevel(u) && (u.side === 'enemy' || r.growth.enabled === false)) u.growth = { ...growthFrom(r.growth), enabled: false }; // 只用于关卡等级
            else if (bool(r.growth.enabled, true)) warnings.push(`单位「${name}」的 growth 需要同时设置 "squad": true 才会生效，已忽略`);
        }
        const wanted = str(r.wbEntry);
        const entry = wanted ? entries.find(e => e.label === wanted) || entries.find(e => e.keys?.includes(wanted)) : null;
        if (entry) u.wb = { book: entry.book, uid: entry.uid, label: entry.label, keys: entry.keys || [] };
        else if (str(r.wbEntry)) warnings.push(`单位「${u.name}」的世界书条目「${str(r.wbEntry)}」没有找到，未绑定`);
        original.set(u, name);
        out.units.push(u);
    }
    const unitRef = name => fresh(out.units, str(name)) || findBy(profile.units || [], str(name)) || null;

    // 地图
    for (const r of arr(raw.maps)) out.maps.push(mapFrom(r, profile, out, { terrainRef, unitRef, typeRef, warnings }));
    return out;
}

/** 模型给出的特质 → 资料卡特质（只保留预设效果） */
export function traitFrom(t, u, warnings) {
    return makeTrait({
        name: str(t?.name, '特质') || '特质', desc: str(t?.desc),
        effects: arr(t?.effects).map(e => {
            const type = effectId(TRAIT_EFFECTS, e?.type);
            if (!type) { warnings.push(`单位「${u.name}」的特质效果「${str(e?.type)}」不是预设效果，已忽略`); return null; }
            return { type, value: num(e.value, TRAIT_EFFECTS[type].value, 0, 99999), ...(TRAIT_EFFECTS[type].stat && !TRAIT_EFFECTS[type].flat && bool(e.flat) ? { flat: true } : {}) };
        }).filter(Boolean),
    });
}

/** 模型给出的技能 → 资料卡技能（数值校验、只保留预设效果）；无效时返回 null。typeRef：兵种名 → 兵种 */
export function skillFrom(s, u, warnings, typeRef = () => null) {
    const name = str(s?.name);
    if (!name) return null;
    const kind = pick(s.kind, ['physical', 'magical', 'support'], 'physical');
    const sk = makeSkill({
        name, kind, desc: str(s.desc),
        target: kind === 'support' ? pick(s.target, ['ally', 'enemy', 'self', 'tile'], 'ally') : 'enemy',
        power: int(s.power, 150, 0, 1000), rangeMin: int(s.rangeMin, 1, 0, 20), rangeMax: int(s.rangeMax, 1, 0, 20), radius: int(s.radius, 0, 0, 10),
        attackMode: kind === 'support' ? 'normal' : pick(s.attackMode, ['normal', 'mapLine', 'mapArea'], 'normal'), lineLength: int(s.lineLength, 3, 1, 40),
        mapTargets: pick(s.mapTargets, ['all', 'enemy'], 'all'), cooldown: int(s.cooldown, 0, 0, 99), uses: int(s.uses, 0, 0, 99),
        hitMod: int(s.hitMod, 0, -100, 100), sureHit: bool(s.sureHit), quick: kind === 'support' && bool(s.quick), antiAir: bool(s.antiAir), noCounter: bool(s.noCounter), learn: int(s.learn, 0, 0, 999),
    });
    sk.rangeMax = Math.max(sk.rangeMin, sk.rangeMax);
    // 没写 type 时保留原技能的兵种（升级已有技能）；写空字符串表示改回单位自己的兵种
    const typeName = str(s.type), type = typeName ? typeRef(typeName) : null;
    if (typeName && !type) warnings.push(`「${u.name}」的技能「${name}」的兵种「${typeName}」不存在，已忽略`);
    else if (typeName && kind === 'support' && sk.target !== 'enemy') warnings.push(`「${u.name}」的技能「${name}」不是对付敌人的，不能指定兵种，已忽略`);
    sk.typeId = type?.id || (s.type === '' ? '' : str(s.typeId));
    if (sk.attackMode === 'mapArea') sk.radius = Math.max(1, sk.radius);
    sk.effects = arr(s.effects).map(e => {
        const type = effectId(EFFECTS, e?.type);
        if (!type) { warnings.push(`「${u.name}」的技能「${name}」中的效果「${str(e?.type)}」不是预设效果，已忽略`); return null; }
        const def = EFFECTS[type];
        return { type, value: def.noValue ? 0 : num(e.value, def.value ?? 0, 0, 999), turns: def.instant ? 0 : int(e.turns, 2, 1, 99) };
    }).filter(Boolean);
    if (kind === 'support' && sk.target !== 'tile' && !sk.effects.length && !arr(s.gauges).length) {
        warnings.push(`「${u.name}」的辅助技能「${name}」没有有效效果，已忽略`);
        return null;
    }
    if (typeof s.preMove === 'boolean') sk.preMove = s.preMove;
    return normalizeSkill(sk);
}

/** 模型给出的成长设置 → 资料卡格式；base 为已有的设置（只覆盖写了的字段） */
export function growthFrom(g, base = null) {
    const triggers = Object.fromEntries(Object.entries(g.triggers && typeof g.triggers === 'object' ? g.triggers : {}).map(([k, v]) =>
        [k, v === false ? { ...base?.triggers?.[k], on: false } : v === true ? { ...base?.triggers?.[k], on: true } : v && typeof v === 'object' ? v : { on: true, xp: v }]));
    return growthConfig({ enabled: true, ...base, ...g, triggers: { ...base?.triggers, ...triggers } });
}

export function missionFrom(m = {}) {
    const out = goalFrom(m), f = m.fallback;
    // 次要目标：只有一层，类型要与主要任务不同，并且不能是潜入
    if (f && typeof f === 'object' && MISSION_NAMES[f.type] && f.type !== 'stealth' && f.type !== out.type) out.fallback = { ...goalFrom(f), ...(bool(f.noReward) ? { noReward: true } : {}) };
    return out;
}

function goalFrom(m) {
    return { type: pick(m.type, Object.keys(MISSION_NAMES), 'annihilate'), turns: int(m.turns, 0, 0, 99), ...(['defend', 'escort', 'chase'].includes(m.type) ? { lossLimit: int(m.lossLimit, 1, 1, 99) } : {}),
        ...(['escape', 'stealth'].includes(m.type) ? { need: int(m.need, 1, 0, 99) } : {}), ...(m.type === 'stealth' && !bool(m.hunt, true) ? { hunt: false } : {}), ...(m.type === 'capture' ? { hold: int(m.hold, 2, 1, 99) } : {}) };
}

/** 单独指定的关卡等级 */
const levelFrom = (v, unit) => cleanLevel(v?.level) && canSetLevel(unit) ? { level: cleanLevel(v.level) } : {};

/** 地图默认等级 { enemy, ally }；都没有时为 null */
export function levelsFrom(v) {
    const out = Object.fromEntries(['enemy', 'ally'].map(k => [k, cleanLevel(v?.[k])]).filter(([, n]) => n));
    return Object.keys(out).length ? out : null;
}

export function waveFrom(v, unit, { w, h }) {
    return makeWave({ unitId: unit.id, x: int(v.x, w, 1, w) - 1, y: int(v.y, 1, 1, h) - 1,
        count: int(v.count, 1, 1, 20), startTurn: int(v.startTurn, 2, 1, 99), every: int(v.every, 0, 0, 99), times: int(v.times, 0, 0, 99), ...levelFrom(v, unit) });
}

/** 在地图上放置单位：首选格子不能站时，在 2 格内找一个空位；返回 (p, unit) => 放置 | null */
export function placer({ w, h, tiles, placements = [] }, terrains, label, warnings) {
    const probe = { w, h, tiles, terrains };
    const taken = new Set(placements.map(p => `${p.x},${p.y}`));
    const spot = (x, y, unit) => {
        for (let d = 0; d <= 2; d++) {
            for (let dy = -d; dy <= d; dy++) for (let dx = -d; dx <= d; dx++) {
                if (Math.abs(dx) + Math.abs(dy) !== d) continue;
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= w || ny >= h || taken.has(`${nx},${ny}`)) continue;
                if (!Number.isFinite(enterCost(probe, { flying: unit.kind !== 'object' && !!unit.flying }, nx, ny))) continue;
                return [nx, ny];
            }
        }
        return null;
    };
    return (p, unit) => {
        const x = int(p.x, 1, 1, w) - 1, y = int(p.y, 1, 1, h) - 1;
        const at = spot(x, y, unit);
        if (!at) { warnings.push(`${label}中「${unit.name}」(${x + 1},${y + 1}) 附近没有可站立的空格，已跳过`); return null; }
        if (at[0] !== x || at[1] !== y) warnings.push(`${label}中「${unit.name}」的位置 (${x + 1},${y + 1}) 无法站立或已被占用，挪到了 (${at[0] + 1},${at[1] + 1})`);
        taken.add(`${at[0]},${at[1]}`);
        return { unitId: unit.id, x: at[0], y: at[1], ...levelFrom(p, unit), ...(unit.side === 'enemy' ? guardSettings(p) : {}) };
    };
}

function mapFrom(r, profile, out, { terrainRef, unitRef, typeRef, warnings }) {
    const name = str(r?.name, 'AI 地图') || 'AI 地图';
    const label = `地图「${name}」`;
    // 地形网格：rows + legend，或二维地形名数组 tiles
    let grid = [];
    const legend = r.legend && typeof r.legend === 'object' ? r.legend : {};
    if (Array.isArray(r.rows)) grid = r.rows.map(row => Array.from(str(row)).map(ch => legend[ch] ?? ch));
    else if (Array.isArray(r.tiles) && Array.isArray(r.tiles[0])) grid = r.tiles.map(row => row.map(str));
    const h = Math.max(3, Math.min(40, grid.length || int(r.h, 8, 3, 40)));
    const w = Math.max(3, Math.min(40, int(r.w, 0, 0, 40) || Math.max(0, ...grid.map(row => row.length)) || 10));
    if (grid.length && (grid.length !== h || grid.some(row => row.length !== w))) warnings.push(`${label}的网格尺寸不一致，已按 ${w}×${h} 补齐或截断`);
    const fallback = terrainRef('平原') || out.terrains[0] || profile.terrains?.[0];
    const unknown = new Set();
    const tiles = [];
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const cell = grid[y]?.[x];
            const t = cell == null ? fallback : terrainRef(cell);
            if (!t && cell != null) unknown.add(cell);
            tiles.push((t || fallback)?.id || 'plain');
        }
    }
    if (unknown.size) warnings.push(`${label}中的地形「${[...unknown].slice(0, 5).join('、')}」不存在，已替换为「${fallback?.name || '平原'}」`);

    const terrains = Object.fromEntries([...(profile.terrains || []), ...out.terrains].map(t => [t.id, t]));
    const place = placer({ w, h, tiles }, terrains, label, warnings);
    const placements = [], reinforcements = [];
    for (const p of arr(r.placements)) {
        const unit = unitRef(p?.unit ?? p?.name);
        if (!unit) { warnings.push(`${label}中的单位「${str(p?.unit ?? p?.name)}」不存在，已跳过`); continue; }
        const got = place(p, unit);
        if (got) placements.push(got);
    }
    for (const v of arr(r.reinforcements)) {
        const unit = unitRef(v?.unit ?? v?.name);
        if (!unit) { warnings.push(`${label}的增援单位「${str(v?.unit ?? v?.name)}」不存在，已跳过`); continue; }
        reinforcements.push(waveFrom(v, unit, { w, h }));
    }
    const map = makeMap({
        name, desc: str(r.desc), w, h, tiles, placements, reinforcements,
        mission: missionFrom(r.mission || {}),
        fog: { enabled: bool(r.fog?.enabled ?? r.fog), ai: bool(r.fog?.ai, true) },
        ...(levelsFrom(r.levels) ? { levels: levelsFrom(r.levels) } : {}),
    });
    if (usesZone(map.mission)) setZone(map, zoneFromRects(r.zone, w, h));
    for (const v of arr(r.roles)) {
        const unit = unitRef(v?.unit), name = str(v?.look), look = name && unit?.looks?.find(l => l.name === name);
        if (!unit) { warnings.push(`${label}的 roles 中的单位「${str(v?.unit)}」不存在，已跳过`); continue; }
        if (name && !look) warnings.push(`${label}的 roles 中「${unit.name}」没有立绘「${name}」`);
        const boost = v.boost && typeof v.boost === 'object' ? { ...v.boost, effects: traitFrom({ effects: v.boost.effects }, unit, warnings).effects } : null;
        const k = v.kit && typeof v.kit === 'object' ? v.kit : null, add = arr(k?.add).map(s => skillFrom(s, unit, warnings, typeRef)).filter(Boolean);
        const kit = k && { all: bool(k.all), attack: bool(k.attack), reason: str(k.reason), add, skills: kitIds(k.skills, unit.skills || [], n => warnings.push(`${label}的 roles 中「${unit.name}」没有技能「${n}」`)) };
        if (kit && unit.kind === 'object') warnings.push(`${label}的 roles 中「${unit.name}」是建筑，不能设定技能`);
        setRole(map, unit.id, { look: look?.id, boost, kit: unit.kind === 'object' ? null : kit });
    }
    setScript(map, scriptFrom(r.script, { w, h, unitRef, terrainRef, roles: map.roles, skillRef: (s, u) => skillFrom(s, u || { name: '剧情' }, warnings, typeRef), warn: s => warnings.push(`${label}的${s}`) }));
    const units = [...(profile.units || []), ...out.units];
    const problems = [...validateMission(map, units, terrains), ...scriptProblems(map, units, Object.values(terrains))];
    problems.forEach(p => warnings.push(`${label}：${p}`));
    out.tips.push(...mapAdvice(map, units, Object.values(terrains)).map(x => `${label}：${x}`));
    return map;
}

// ---------------------------------------------------------------- 导入

/** 某个设计项依赖的、本次新建的其他设计项（地图 → 单位 / 地形；单位 → 兵种） */
function dependencies(design, item) {
    const ids = new Set();
    if (item.tiles) {
        item.tiles.forEach(id => ids.add(id));
        [...item.placements, ...item.reinforcements].forEach(p => ids.add(p.unitId));
        Object.keys(item.roles || {}).forEach(id => ids.add(id));
        mapSkills(item).forEach(s => s.typeId && ids.add(s.typeId));
        const refs = scriptRefs(item.script);
        [...refs.units, ...refs.terrains].forEach(id => ids.add(id));
    }
    if (item.typeId) ids.add(item.typeId);
    for (const s of item.skills || []) if (s.typeId) ids.add(s.typeId);
    return KEYS.flatMap(k => design[k]).filter(x => ids.has(x.id));
}

/**
 * 把选中的设计项加入资料卡；被选中项依赖的新内容会自动一并加入。
 * @param {Set<string>} chosen 设计项 id
 * @returns {{added: Record<string, number>, auto: string[], ids: string[]}} auto：自动带上的依赖项名称；ids：实际导入的设计项
 */
export function applyDesign(profile, design, chosen) {
    const take = new Set(chosen);
    const auto = [];
    for (let changed = true; changed;) {
        changed = false;
        for (const item of KEYS.flatMap(k => design[k]).filter(x => take.has(x.id))) {
            for (const dep of dependencies(design, item)) {
                if (take.has(dep.id)) continue;
                take.add(dep.id); auto.push(dep.name); changed = true;
            }
        }
    }
    const added = {};
    const importedTypes = new Set([...(profile.unitTypes || []).map(t => t.id), ...design.unitTypes.filter(t => take.has(t.id)).map(t => t.id)]);
    for (const k of KEYS) {
        const items = design[k].filter(x => take.has(x.id)).map(x => structuredClone(x));
        // 克制对象没有导入时，去掉这条克制
        if (k === 'unitTypes') items.forEach(t => { for (const id of Object.keys(t.vs)) if (!importedTypes.has(id)) delete t.vs[id]; });
        (profile[k] ||= []).push(...items);
        added[k] = items.length;
    }
    return { added, auto, ids: [...take] };
}

export function designItems(design) {
    return KEYS.flatMap(k => design[k].map(item => ({ key: k, item })));
}

export function designSummary(design) {
    return KEYS.filter(k => design[k].length).map(k => `${DESIGN_LABELS[k]} ${design[k].length}`).join(' · ') || '没有内容';
}
