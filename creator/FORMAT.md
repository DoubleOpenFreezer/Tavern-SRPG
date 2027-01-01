# Tavern-SRPG 战棋设计格式

一个 JSON 对象，描述角色卡附带的全部战棋内容。单位、地形、兵种之间用**名字**互相引用，不需要写 id。
除 `format`、`name` 和每一项的 `name` 外，字段都可以省略；写错字段名、取值或坐标会在检查时报错。

```json
{
  "format": "tavern-srpg-design",
  "name": "资料卡名", "desc": "一句话简介",
  "rules": {},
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
}
```

## 内容规则

- 伤害：攻击 × 威力% × 600 ÷ (600 + 防御)，物理用 ATK/DEF，魔法用 MATK/MDEF。命中率＝95% + (攻方AGI − 守方AGI) × 3% − 地形闪避。
- 数值量级（开局强度）：HP 普通敌人 600–900、我方 1000–1500、首领 2000–3500；ATK / MATK 350–600；DEF / MDEF 50–400；AGI 3–11（只影响命中，不随量级放大）；MOV 4–6。资料卡里已有单位时，以它们的数值为准。
- 韧性 tough：每次防御或反击消耗 1 点；视野 vision：战争迷雾中能看到几格（默认 4，侦察兵 6–8，建筑 0）。
- 每回合行动次数 actions：默认 1，可以省略。每次都能移动并攻击，设为 2 相当于战力翻倍；只给需要突出的主角或首领用，不要给普通单位。
- 建筑（kind=object，如城门、水晶）只有 hp / def / mdef，不会行动；keyTarget=true 的是关键目标（守城战、护送战要保护的我方目标，突围战、潜入战必须抵达的我方角色，追击战要拦下的敌人，进攻战要摧毁的敌方目标）。
- 任务 mission.type：annihilate 歼灭（turns 为回合限制，0 不限）；defend 守城（需要我方关键目标，turns 为坚守回合）；assault 进攻（需要敌方关键目标）；escape 突围（need 名我方角色抵达 zone 即胜利，0＝全员）；escort 护送（我方/友军的关键角色抵达 zone，友军会自己走过去）；capture 占领（每回合结束时控制 zone 的全部据点，累计 hold 回合）；chase 追击（敌方的关键角色会逃向 zone，要在逃脱前击败）；stealth 潜入（need 名我方角色不被发现地抵达 zone，0＝全员）。lossLimit：守城、护送、追击中损失或逃脱几个算失败，默认 1。
- 目标区域 zone：只有 escape、escort、capture、chase、stealth 需要（主要任务或 fallback 用到都要写，两者共用），用矩形列表表示，x、y 是左上角（从 1 开始），w、h 是宽高；相连的格子算一处，占领战用分开的矩形做 1–3 处据点。要画在能走到的格子上，不能包含相关角色的起始位置，并与起点隔开足够的距离：突围、护送约 2–4 回合路程；追击时逃跑者离 zone 约 3–5 回合路程，我方要有机会追上或截住。其他任务省略 zone。
- 次要目标 mission.fallback（可省略）：主要任务失败、但我方还有人时，不判负而是转入它，完成了仍算胜利。字段与 mission 相同，turns 从转入时算起；类型要与主要任务不同，且不能是 stealth。适合苛刻的任务，例如潜入被发现后转 annihilate 或 escape，追击让目标逃脱后转 annihilate，守城失守后转 escape。noReward=true 时靠次要目标获胜不发通过奖励。没有合理的后备就省略，不要每关都加。
- 关卡剧情 script（可省略）：when 满足时，do 里的效果依次发生，每个剧情一场只触发一次。只写该类型用到的字段。who 写单位名，或用 player、ally、enemy 代表阵营。
  - when.type：start 战斗开始；turn 第 turn 回合开始；down：who 倒下累计 count 名；hp：who 的 HP 降到 pct% 以下；reach：who 停在 zone 的任一格（show=true 时在战场上标出，埋伏就不要标）；meet：who 与 with 相邻；shift 转入次要目标；victory 胜利；defeat 失败（后两种只能用 talk 和 note）。
  - do.type：talk 台词（who 是说话的单位，省略＝旁白；text 每条一两句；look 可以指定这一句显示的立绘名）；note 只告诉叙述 AI 的提示；spawn 让 unit 在 x、y 登场 count 名；leave 让 who 离场（不算倒下）；side 让 who 改投 side；hp 按最大 HP 的 amount% 增减（负数为受伤，不会致死）；status 给 who 附加 effect（value、turns），可选 atk_up 攻击力上升、matk_up 魔攻上升、def_up 防御力上升、mdef_up 魔防上升、agi_up 敏捷上升、mov_up 移动力上升、vision_up 视野上升、regen 持续恢复、temp_hp 临时HP、taunt 嘲讽、cover_area 范围援护、atk_down 攻击力下降、matk_down 魔攻下降、def_down 防御力下降、mdef_down 魔防下降、agi_down 敏捷下降、mov_down 移动力下降、vision_down 视野下降、reveal 暴露行踪、poison 中毒、stun 眩晕、seal_defend 封印防御、seal_counter 封印反击、break 破防；look 把 who 的立绘换成 look（单位已有的立绘名，省略＝恢复；没有列出立绘的单位不要用）；boost 给 who 临时强化（name 名称、desc 表现、hp 最大 HP 提高 %、effects 特质效果，turns 0＝到战斗结束），适合觉醒、暴走、受到祝福的时刻，不写回角色资料；skills 改变 who 能用的技能：mode 为 lock 停用、unlock 恢复（skills 写技能名，或 all=true 表示全部，attack=true 连同普通攻击与反击；who 是阵营时只能用 all 和 attack），add 获得新技能（add 写完整的技能，格式同 units[].skills），只在本场战斗有效；terrain 把 zone 变成 terrain；mission 改变任务（turns 从这一回合算起）；end 直接以 result 结束，text 写原因。
  - 剧情先于胜负判定：最后的敌人倒下时触发的援军会让战斗继续。剧情里登场的单位也要写在 units 里，不必放进 placements。每张地图 2–5 个就够，让开场、转折和结局各有一段，不要打断太多次。
- 关卡角色设定 roles（可省略）：某个单位只在这一关使用的立绘 look（单位已有的立绘名）和临时强化 boost（写法同剧情的 boost），登场时就生效，不影响其他关卡和角色资料。
- 技能限制 roles[].kit（可省略）：角色登场时就不能用某些技能，例如没带武器潜入、被缴械、魔力被封。skills 写停用的技能名，all=true 停用全部原有技能，attack=true 停用普通攻击和反击，reason 写原因（会显示给玩家），add 给这一关临时使用的技能（写完整的技能，格式同 units[].skills，例如徒手格斗、捡来的短棍）。限制要符合处境，并留给玩家能过关的办法：给一两个临时技能，或在剧情里用 skills 效果让角色拿回武器（mode=unlock）。
- 潜入战：被发现之前，敌人不会攻击，只看得见面前 3 格宽、深度等于 vision 的矩形，不看背后和两侧；墙挡住视线，conceal 地形只在近处被看见。placements 里的敌人用 look 写初始朝向，patrol 写行动规律：still 不动，turn 每回合顺时针转 90 度，walk 每回合沿朝向走最多 2 格，走到 leg 格（0＝遇到障碍为止）或被挡住时用一回合掉头。我方行动结束时站在警戒范围里、或攻击敌人却没有击倒就会被发现。设计时用墙和树丛留出能躲的地方，让守卫的范围有空档，起始位置不能在警戒范围内，守卫 vision 3–4 为宜；一般都要写 fallback。被发现并转入 fallback 后警报响起：敌人（包括之后的增援）一直知道我方位置，defensive 也会主动追击，stationary 仍守在原地，所以守卫数量要让我方正面打得过或逃得掉；mission.hunt=false 可以关闭持续追踪，让我方能甩掉追兵。look、patrol、leg 只在潜入战里有效，其他任务省略。
- AI 行为 ai：aggressive 主动出击、defensive 原地迎击、stationary 固守不动、ranged 远程游击、flee 逃跑。
- 技能 kind=support 为辅助，target 决定作用对象（tile＝传送到空地）；伤害技能的 power 为威力百分比。cooldown 为冷却回合。
- 技能效果 type 只能从以下预设中选：heal（恢复HP，数值单位：% MATK，立即生效）；heal_pct（恢复HP（按比例），数值单位：% 最大HP，立即生效）；cleanse（驱散减益，立即生效）；refresh（额外行动，立即生效）；recall（召回到身边，立即生效）；atk_up（攻击力上升，数值单位：%）；matk_up（魔攻上升，数值单位：%）；def_up（防御力上升，数值单位：%）；mdef_up（魔防上升，数值单位：%）；agi_up（敏捷上升，数值单位：%）；mov_up（移动力上升，数值单位：格）；vision_up（视野上升，数值单位：格）；regen（持续恢复，数值单位：% 最大HP / 回合）；temp_hp（临时HP，数值单位：% 最大HP）；taunt（嘲讽，数值单位：格（0＝全图））；cover（援护）；cover_area（范围援护，数值单位：格）；atk_down（攻击力下降，数值单位：%）；matk_down（魔攻下降，数值单位：%）；def_down（防御力下降，数值单位：%）；mdef_down（魔防下降，数值单位：%）；agi_down（敏捷下降，数值单位：%）；mov_down（移动力下降，数值单位：格）；vision_down（视野下降，数值单位：格）；reveal（暴露行踪）；poison（中毒，数值单位：% 最大HP / 回合）；stun（眩晕）；seal_defend（封印防御）；seal_counter（封印反击）；break（破防）。
- 特质效果 type 只能从以下预设中选：atk_up（攻击力上升，数值单位：%）；matk_up（魔攻上升，数值单位：%）；def_up（防御力上升，数值单位：%）；mdef_up（魔防上升，数值单位：%）；agi_up（敏捷上升，数值单位：%）；mov_up（移动力上升，数值单位：格）；vision_up（视野上升，数值单位：格）；atk_down（攻击力下降，数值单位：%）；matk_down（魔攻下降，数值单位：%）；def_down（防御力下降，数值单位：%）；mdef_down（魔防下降，数值单位：%）；agi_down（敏捷下降，数值单位：%）；mov_down（移动力下降，数值单位：格）；vision_down（视野下降，数值单位：格）；regen（回合开始恢复HP（比例），数值单位：% 最大HP）；regen_flat（回合开始恢复HP（固定），数值单位：HP）；attract（吸引敌人优先攻击，数值单位：格（0＝全图））；属性类效果 flat=true 时为固定值，否则为百分比。
- 地形 effects 是单位落脚（移动终点、传送、召回）时获得的效果，type 只能从以下预设中选：heal_pct（恢复HP（按比例），数值单位：% 最大HP，立即生效）；cleanse（驱散减益，立即生效）；atk_up（攻击力上升，数值单位：%）；matk_up（魔攻上升，数值单位：%）；def_up（防御力上升，数值单位：%）；mdef_up（魔防上升，数值单位：%）；agi_up（敏捷上升，数值单位：%）；mov_up（移动力上升，数值单位：格）；vision_up（视野上升，数值单位：格）；regen（持续恢复，数值单位：% 最大HP / 回合）；temp_hp（临时HP，数值单位：% 最大HP）；taunt（嘲讽，数值单位：格（0＝全图））；atk_down（攻击力下降，数值单位：%）；matk_down（魔攻下降，数值单位：%）；def_down（防御力下降，数值单位：%）；mdef_down（魔防下降，数值单位：%）；agi_down（敏捷下降，数值单位：%）；mov_down（移动力下降，数值单位：格）；vision_down（视野下降，数值单位：格）；reveal（暴露行踪）；poison（中毒，数值单位：% 最大HP / 回合）；stun（眩晕）；seal_defend（封印防御）；seal_counter（封印反击）；break（破防）；例如沼泽「封印防御」、圣泉「临时HP」。没有就省略。
- noCounter：伤害技能打出后目标无法反击（仍可防御），适合少数威力大或突袭类的招式，不要滥用。
- 对空：单位的 antiAir＝普通攻击可以打到飞行单位（弓箭手等），技能的 antiAir＝该技能可以打到飞行单位（火球、箭雨等）。当前规则下任何攻击都能打到飞行单位，antiAir 只在以后开启对空规则时生效。
- 兵种克制 vs：dmg 伤害倍率%（100 不变），hit 命中修正%，tough 被攻击方招架时消耗的韧性倍数（默认 1）。还可以加强力效果，都可省略：noCounter 对方无法反击这次攻击；drain 命中后再削减几点韧性；effects 命中后附加的减益（只能用减益类效果 id，例如 break 破防：当场不能反击，下次受到攻击时也不能反击）。克制越强，站位越重要，不要每一组都加。
- 技能的 type：打敌人时改按这个兵种计算克制，省略＝用单位自己的兵种；只影响出手，挨打时仍按单位的兵种。适合让一个角色应对不同的敌人，例如弓兵游侠的匕首技能写刺客的兵种名，用来克制弓兵。少量使用。
- 地图坐标 x、y 从 1 开始（x 列从左到右，y 行从上到下）。rows 的每个字符都必须出现在 legend 里，legend 的值是地形名（已有或本次新建的）。
- 地形属性：moveCost 移动消耗；passable 步行可通过；flyable 飞行可通过；avoid 闪避加成%；defBonus 减伤%；healPct 回合回复%；visionBonus 视野加成；conceal 隐蔽距离（单位只能被这么近的敌人发现）；blockSight 遮挡视线。
- 地形 tile 是格子的像素图，按外观选最接近的 id，没有合适的就省略（只显示颜色和符号）；数值仍要自己写。可选：草原：grass（平原）、flowers（花田）、tallgrass（草丛）、dirt（土路）、forest（森林）、mountain（山地）、river（河流）、bridge（桥梁）、canyon（峡谷）、cliff（岩壁）、slope（陡坡）、boulder（巨石）、thicket（密林）、lake（湖泊）；城镇：cobble（石板路）、castle_wall（城墙）、fort（堡垒）、house（民居）、fence（木栅栏）；室内：wood_floor（木地板）、dark_wood_floor（深色木地板）、parquet（拼花地板）、tatami（榻榻米）、marble_floor（大理石地面）、tile_floor（石砖地）、carpet（地毯）、indoor_wall（室内墙壁）、door（门）、window（窗户）、pillar（石柱）、stairs（楼梯）、table（桌子）、bookshelf（书架）、chair（椅子）、sofa（沙发）、bed（床）、counter（柜台）、wardrobe（衣柜）、fireplace（壁炉）、crate（木箱）、barrel（木桶）、plant（盆栽）、throne（王座）；地下城：dungeon_floor（地牢地面）、dungeon_wall（地牢墙壁）、rubble（碎石堆）、spikes（尖刺陷阱）、pit（深坑）、cave_wall（洞窟岩壁）；火山：ash_ground（火山岩地）、ember_crack（灼热裂隙）、lava（熔岩）、volcanic_rock（黑曜岩丘）、volcano（火山口）、basalt_cliff（玄武岩壁）；海滩：beach_sand（沙滩）、shallow（浅水）、sea（海面）、palm（椰树）、reef（礁石）、sea_cliff（海蚀崖）；雪原：snow（雪地）、ice（冰面）、snow_forest（雪松林）、snow_mountain（雪山）、crevasse（冰裂隙）、ice_cliff（冰崖）；沙漠：dune（沙地）、cactus（仙人掌）、oasis（绿洲）、quicksand（流沙）、ruins（沙岩遗迹）、sandstone_cliff（砂岩峭壁）；沼泽：mud（泥地）、bog（泥沼）、reeds（芦苇）、dead_tree（枯树）、poison（毒沼）、bramble（荆棘丛）、mangrove（盘根密林）。
- 地图不要做成全图可跑的空旷矩形。先定战场的轮廓，再放单位：用不可通过的自然地形勾出不规则的边界，并向场内伸出山脊、崖角、水面或密林，把战场分成 2–4 块，用 1–3 格宽的隘口、桥、浅滩相连。不可通过的格子一般占全图 15%–35%，成片摆放，不要零星撒点，也不要只沿四边围一圈。可用：草原：岩壁、陡坡、巨石、密林、湖泊、河流、峡谷；地下城：洞窟岩壁、深坑；火山：玄武岩壁、火山口；海滩：海蚀崖、海面；雪原：冰崖、冰裂隙；沙漠：砂岩峭壁；沼泽：盘根密林、荆棘丛。
- 双方之间至少留两条长短或险易不同的路线（例如正面的隘口和绕远的林间小路），要紧处配上高地、掩体。每个地面单位、增援点和目标区域都要走得到；写完 rows 后逐行检查通路没有被封死。岩壁、密林会挡住视线，陡坡、湖泊、深谷不挡，远程单位可以隔着射击；飞行单位能越过它们，但越不过人造的墙和洞窟岩壁。
- 室内地图用墙隔出大小不一的房间和走廊，用门、窗连通，再按房间用途摆家具：柜台、沙发、木箱当掩体，衣柜、石柱、书架挡路又挡视线。家具会自动垫上周围的地板；相邻的同种床、沙发、柜台、桌子会连成一件。
- 单位放在能站立的格子上，不要两个单位放在同一格；我方通常在一侧，敌方在另一侧，留出接敌的空间。
- 玩家本人的单位 aliases 写 {{user}}，角色卡主角的单位写 {{char}}（可以再加其他称呼）：聊天 AI 靠它把棋子和人物对上，头像也会自动使用。hero=true 指定叙述时聚焦的主角，只有主角的 aliases 没写 {{user}} 时才需要，最多一个。
- 技能的 preMove：辅助技能「移动前可用」。还没移动时释放，用掉本次的攻击 / 技能机会，但之后仍能移动；适合起步加速、先给同伴加增益再走位。省略时，提高移动力（mov_up）的己方技能自动为 true，其余为 false。想要完全不消耗行动时用 quick，两者不必同时写。
- 技能的 learn：到几级学会，省略＝一开始就会，例如 "learn": 5。小队成员看成长的等级（要开启 growth），敌人和友军看关卡等级；还没学会的技能不能使用。给会成长的角色安排学习路线时，一开始留 1–2 个技能，其余每隔 3–5 级学会一个，越晚学会的越强，不要超过 maxLevel。只对 units 里的技能有效。
- squad=true 表示编入小队，是属于玩家的角色，只有小队成员能成长；主要伙伴才写，一次性登场的友军不写，敌人和建筑不能编入。
- 关卡等级：地图的 levels 设定本关敌人（enemy）与友军（ally）的等级，placements 与 reinforcements 里的 level 可以单独指定（例如头目高几级）；0 或省略＝使用单位本身的数值（视为 1 级）。每高一级，友军大约 HP +100、攻击 +35、防御 +15，敌人默认是它的 80%。后期关卡想让已有的敌人或友军变强时用等级，不要另建一个同类单位；等级参考小队成员现在的等级。对小队成员和建筑无效。
- growth 成长（需要 squad=true）：战斗中获得经验并升级，全部字段可省略。focus 侧重点：balanced（均衡）、power（力量（物理攻击））、magic（魔力（魔法攻击））、guard（坚守（生命与防御））、speed（敏捷（命中与闪避））；rate 是每级提高属性的倍率 %，xpRate 是经验倍率 %；升到下一级需要 baseXp + stepXp ×（等级 − 1）；triggers 写经验值表示开启、写 false 表示关闭：kill（击败敌人，默认 30）、hit（攻击命中，默认关闭）、support（使用辅助技能，默认关闭）、guard（承受攻击并存活，默认关闭）、turn（每经过一回合，默认关闭）、victory（战斗胜利，默认 50）、defeat（战斗失败，默认关闭）。按角色定位选侧重点和时机，例如治疗者开启 support，前排开启 guard。
- wbEntry：如果单位对应世界书里的某个角色或种族条目，写上条目名（与下方世界书标题一致），插件会自动绑定。

## 创作者专用字段

- 单位的 `growth` 还可以写 `enabled` 和 `custom`，默认值：
  `{"enabled":true,"level":1,"maxLevel":20,"baseXp":100,"stepXp":20,"xpRate":100,"rate":100,"focus":"balanced|power|magic|guard|speed|custom","custom":{"hp":100,"atk":35,"matk":35,"def":15,"mdef":15,"agi":0.3},"triggers":{…}}`
  - 敌人也可以写 `growth`（只有 `level`、`focus`、`rate`、`custom` 有用），不在小队的友军要同时写 `"enabled": false`：决定关卡等级每级提高多少，`level` 是该单位数值对应的等级。省略时按攻击类型自动决定，敌人的 rate 默认 80；写了 growth 但省略 rate 时按 100。
  - `focus` 写 `custom` 时，每级提高的属性由 `custom` 决定。
- `items` 道具（玩家共用，使用时不消耗角色行动）。**省略时自带生命药水、战斗手册、炸弹、战旗**；写了就只有写的这些，`[]` 表示没有道具。例如：
  `{ "name": "炸弹", "icon": "💣", "desc": "投掷后爆炸", "when": "battle", "target": "tile", "range": 4, "radius": 1, "affects": "enemy", "damagePct": 30, "uses": 2 }`
  - 可选值：when = battle|camp（战斗中 / 战斗外）；target = ally|enemy|tile（我方角色 / 敌人 / 地块）；affects = enemy|ally|all（选择地块时波及谁）。
  - `range`：目标离最近的友军几格以内，0 为不限；`radius` 只对地块有效。`damage` 是固定伤害，`damagePct` 是目标最大 HP 的百分比，都无视防御。
  - `effects` 可用：heal_pct、cleanse、refresh、atk_up、matk_up、def_up、mdef_up、agi_up、mov_up、vision_up、regen、temp_hp、taunt、atk_down、matk_down、def_down、mdef_down、agi_down、mov_down、vision_down、reveal、poison、stun、seal_defend、seal_counter、break。
  - 战斗外道具可以写 `stats`（秘药：永久改变一名小队角色的数值，不需要开启成长），例如 `{ "name": "力量秘药", "icon": "💪", "when": "camp", "stats": { "atk": 30 }, "uses": 1 }`。可写 hp、atk、matk、def、mdef、agi、mov、tough、vision，负数为降低。
  - 战斗外道具的 `xp` 给小队中开启成长的角色加经验，可以和 `stats` 一起写。战斗外道具都是用完为止。战斗道具默认每场补满 `uses` 次，`refill: false` 则用完为止。
  - `drops` 掉落池：`[{ "from": "all", "chance": 15 }]`，击败敌人时按概率获得。from 可写 all（所有敌人）、magic（魔法攻击的敌人）、elite（强敌），或敌方单位名、兵种名；符合多条时取最高概率。
- `gauges` 自定义变量（奥义条、MP 等），只能用于小队里的我方角色（side: player、squad: true），通常只给主角或少数角色。例如：
  `{ "name": "奥义条", "icon": "🔥", "color": "#e8833a", "max": 100, "start": "zero", "gains": { "attack": 20, "attacked": 10, "kill": 20 }, "units": ["艾琳"] }`
  - start：zero＝从 0 开始，full＝一开始就是满的。gains 可写 attack（攻击敌人）、hit（命中敌人）、attacked（被敌人攻击）、hurt（被攻击并受伤）、hurtPct（每损失 10% HP）、dodge（躲开攻击）、kill（消灭敌人）、support（使用辅助技能）、turn（每回合开始），负数为减少；各项分别计算。attacked 没打中也算，想要受伤才变化就只写 hurt（损失 HP 才算）或 hurtPct（按伤势：每损失最大 HP 的 10% 变化这么多）。
  - 技能写 `"cost": { "gauge": "奥义条", "amount": 100 }` 就会消耗它，不足时不能使用；该单位必须在这个变量的 units 里。
  - hint 告诉 AI 怎么描写；levels 是各阶段的描写，可写 full（满）、high（有余（30% 以上））、low（偏低（不足 30%））、empty（空），都可以省略。例如 "levels": { "empty": "法力耗尽，面色苍白" }。
  - buffs 按变量当前的数值给角色常驻增益，数值变化时立即改变。例如怒气越高攻击力越高，也可以用掉怒气放杀招（杀招本身仍按消耗前计算）：`"buffs": [{ "type": "atk_up", "value": 30, "mode": "scale" }]`
  - buffs 的 mode：scale＝按比例，变量满时达到 value（省略时）；step＝每 at 点得到一份 value；gte / lte＝不低于 / 不高于 at 时得到 value。type 可写 atk_up、matk_up、def_up、mdef_up、agi_up、mov_up、vision_up、atk_down、matk_down、def_down、mdef_down、agi_down、mov_down、vision_down、regen、regen_flat；属性类写 flat: true 为固定值，否则为百分比。
  - specials 特殊行动：变量到达条件时才能使用的技能，能用时 AI 优先使用。例如魔剑士 MP 归零、魔法屏障消失时，敌人可以用高威力攻击：
    `"specials": [{ "who": "enemy", "at": "empty", "skill": { "name": "破魔重击", "kind": "physical", "power": 250, "noCounter": true, "gauges": [{ "gauge": "MP", "value": 30 }], "cooldown": 2, "desc": "趁屏障消失全力劈下" } }]`
  - who：self＝自己、enemy＝敌人、ally＝友军（ally 包括其他我方角色）；at：full＝满了、empty＝归零、gte＝不低于、lte＝不高于（gte / lte 要写 value）；after 只用于 self，是使用后变量的增减，例如怒气杀招写 -100；units 限定哪些敌人或友军能用，省略＝全部；skill 写法同单位的技能，不能写 cost。
  - 道具或技能（包括 specials 里的）写 `"gauges": [{ "gauge": "MP", "value": 50 }]` 就会增减目标的变量，技能要命中才生效；负数为减少；只对启用了它的角色有效。
- 顶层 `ordered: true`：按 maps 的先后顺序逐关挑战，通过前一关才解锁下一关；省略时可以任意选择。地图写 `free: true` 则不受限制（支线、练习关）。
- 地图的 `reward` 通过奖励：`"reward": { "xp": 200, "items": [{ "item": "道具名", "count": 1 }], "text": "王国的信任" }`。xp 给小队里开启成长的每个角色；items 引用道具名（包括自带道具）；text 是没有数值效果的奖励，获胜时告诉 LLM 写进剧情。默认只在首次通过时发放，`"repeat": true` 则每次都发放。
- 单位的 `portrait` 立绘：`http(s)://` 或 `data:image/…;base64,` 图片地址，或相对于设计文件的本地图片路径（如 `images/艾琳.png`，由命令行工具内嵌进角色卡），`char`＝当前角色卡头像，`user`＝用户头像，`none`＝不显示；省略时按 `{{char}}` / `{{user}}` 别名自动使用头像。没有现成图片就省略，不要编造地址。用在状态卡、交战确认和技能特写。
- 自带的像素素材：`portrait` 写 `"sprite:slime"` 就能直接使用，不占角色卡大小，适合杂兵和怪物；重要角色仍建议用自己的立绘。怪物：slime 史莱姆、bat 蝙蝠、skeleton 骷髅、zombie 僵尸、goblin 哥布林、orc 兽人、wolf 狼、spider 巨型蜘蛛、ghost 幽灵、mimic 宝箱怪、treant 树人、golem 石魔像、harpy 鹰身女妖、imp 小恶魔、lich 巫妖、dragon 幼龙。士兵与人物：soldier 剑士、spearman 枪兵、archer 弓手、knight 重盾骑士、cavalry 骑兵、crossbowman 弩手、captain 队长、assassin 刺客、mage 法师、priest 牧师、bandit 强盗、cultist 邪教徒、pirate 海盗、barbarian 蛮族战士、villager 村民、king 国王。
- 单位的 `avatar` 头像：写法同 `portrait`，用在棋子上；省略时从立绘自动截取头部，通常不用写。
- 单位的 `face` 头像取景：`x` / `y` 是横向 / 纵向位置（0–100，y 越小越靠上），`zoom` 是放大倍数（1–5）。`pose` 是立绘的取景，写法相同。两者省略时会按图片内容自动取景，通常不用写。
- 单位的 `artSize` 体型（%，50–300，默认 100）：立绘站在战场和对话旁时放大多少。背景透明的立绘会完整显示、不裁剪，巨龙等大型单位配横图并写 150–200；瘦小的角色可以写 70。`looks` 里也可以单独写。
- 单位的 `looks` 其他立绘：`"looks": [{ "name": "黑化", "portrait": "images/艾琳-黑化.png", "hidden": true }]`。图片写法同 `portrait`，也可以写 `avatar`、`face`、`pose`。玩家可以把它当皮肤换上；`hidden: true` 则玩家选不到，只由关卡的 `roles` 和剧情的 look、talk 使用（避免剧透）。没有图片就不要写。
  - 战损等差分写 `when`，数值达到条件时自动换上，恢复后换回：`{ "name": "战损：铠甲碎裂", "portrait": "images/艾琳-战损.png", "when": { "by": "hp", "op": "lte", "value": 50 } }`。`by`：`hp`（最大 HP 的 %）、`hpValue`（HP 数值）或该角色拥有的变量名；`op`：`lte` 不高于、`gte` 不低于。可以写多张，同时满足时用条件最严的。`of` 写另一套立绘的名称时，只在显示那一套时替换；省略＝平时的立绘。
- 单位的 `mapReckless: false`：AI 使用 MAP 攻击时会避免误伤同伴。
- `rules` 战斗规则，只写要改的：`{"formula":"diminishing","defenseScale":600,"defenseReduction":50,"variance":5,"counter":true,"minDamage":50,"hitEnabled":true,"baseHit":95,"agiFactor":3,"toughness":"all","airTarget":"all"}`。可选值：formula = diminishing|subtract|ratio；toughness = all|player|off；airTarget = all|antiAir。
- `aliases` 可以写 `{{user}}` 和 `{{char}}`，会替换成真实名字。

## 可以直接在 legend 里使用的地形

自带地形（定义同名地形可以取代它）：

- 平原（移动消耗1）：开阔的草地，视野良好
- 森林（移动消耗2，减伤20%，闪避15%，隐蔽1）：茂密的树林，便于隐蔽，提高闪避并减少受到的伤害
- 山地（移动消耗3，减伤30%，闪避20%，视野+2）：崎岖的山岭，难以行进但易守难攻，登高望远
- 河流（移动消耗1，仅飞行可过）：湍急的河水，步行无法通过，飞行单位可越过
- 峡谷（移动消耗1，仅飞行可过）：深不见底的裂谷，只有飞行单位能跨越
- 岩壁（移动消耗1，仅飞行可过，遮挡视线）：陡直的岩壁，无法攀登，也挡住视线，只有飞行单位能越过
- 陡坡（移动消耗1，仅飞行可过）：满是碎石的陡峭山坡，站不住脚，步行无法通过，但不挡视线
- 密林（移动消耗1，仅飞行可过，遮挡视线）：树干与灌木纠缠的密林，步行无法穿过，也挡住视线
- 桥梁（移动消耗1）：横跨河流的木桥，兵家必争之地
- 沙地（移动消耗2，闪避-10%）：松软的沙地，拖慢行军，难以闪避
- 堡垒（移动消耗1，减伤30%，闪避10%，回复10%，视野+1）：坚固的据点，回合开始时恢复10%生命
- 城墙（移动消耗1，不可通过，遮挡视线）：高耸的石墙，任何单位都无法通过
- 熔岩（移动消耗2，有地形伤害）：落脚时受到250点伤害；阵营回合开始时损失最大HP的10%，飞行单位免疫

预设地形（自带数值和像素图，不必在 terrains 里定义）：花田、草丛、土路、巨石、湖泊、石板路、民居、木栅栏、木地板、深色木地板、拼花地板、榻榻米、大理石地面、石砖地、地毯、室内墙壁、门、窗户、石柱、楼梯、桌子、书架、椅子、沙发、床、柜台、衣柜、壁炉、木箱、木桶、盆栽、王座、地牢地面、地牢墙壁、碎石堆、尖刺陷阱、深坑、洞窟岩壁、火山岩地、灼热裂隙、黑曜岩丘、火山口、玄武岩壁、沙滩、浅水、海面、椰树、礁石、海蚀崖、雪地、冰面、雪松林、雪山、冰裂隙、冰崖、仙人掌、绿洲、流沙、沙岩遗迹、砂岩峭壁、泥地、泥沼、芦苇、枯树、毒沼、荆棘丛、盘根密林。

