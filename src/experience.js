// 体验偏好：玩家想要什么样的战斗。写进 AI 设计的提示词，对所有设计任务和剧情关卡生效
const O = (label, text) => ({ label, text });

export const EXPERIENCE = {
    difficulty: { label: '难度', options: {
        easy: O('轻松', '难度轻松：敌方总战力明显低于我方（约六成），普通敌人 2 击以内倒下，失误几次也能获胜。'),
        normal: O('普通', '难度普通：敌方总战力略低于我方（约八成），需要合理走位和使用技能，正常操作应能获胜且很少减员。'),
        hard: O('困难', '难度困难：敌方总战力与我方相当或略高，敌人有技能配合与地形优势，失误会导致减员。'),
        brutal: O('极难', '难度极难：敌方总战力高于我方约三成，必须利用地形、克制和技能连携才能获胜；但一定要存在取胜的办法。'),
    } },
    length: { label: '战斗时长', options: {
        short: O('速战（3–5 回合）', '战斗要短：3–5 回合内分出胜负，双方开局相距 3–5 格，敌人 3–4 个，不要多波增援。'),
        standard: O('标准（5–8 回合）', '战斗时长适中：约 5–8 回合。'),
        long: O('持久（8–12 回合）', '战斗较长：约 8–12 回合，用纵深地形、分批增援或阶段性目标支撑节奏，避免靠堆高 HP 拖时间。'),
    } },
    party: { label: '我方出场人数', options: {
        solo: O('1 人', '我方只有 1 名角色出场；敌人的数量和合围能力要相应降低。'),
        small: O('2–3 人', '我方出场 2–3 名角色。'),
        medium: O('4–5 人', '我方出场 4–5 名角色，定位互补。'),
        large: O('6–8 人', '我方出场 6–8 名角色，地图和敌人数量要相应扩大。'),
    } },
    growth: { label: '成长节奏', options: {
        off: O('不要成长', '不使用数值成长：不要给单位写 growth。'),
        slow: O('慢热', '成长节奏慢：小队成员 growth 的 baseXp 约 150、stepXp 约 40，大约两三场战斗升一级。'),
        normal: O('适中', '成长节奏适中：小队成员 growth 的 baseXp 约 100、stepXp 约 20，大约每场战斗升一级。'),
        fast: O('爽快', '成长节奏快：小队成员 growth 的 baseXp 约 60、stepXp 约 10，rate 约 130，每场战斗能升一到两级。'),
    } },
};

/** 玩法重点（可多选） */
export const FOCUS = {
    terrain: O('地形走位', '用狭口、高地、掩体和绕后路线让走位成为胜负关键。'),
    combo: O('技能连携', '我方技能之间要能配合（控制＋爆发、增益＋突进），给出值得思考的释放顺序。'),
    boss: O('首领战', '安排一名有特色的首领：独特技能与特质，HP 较高但有明确弱点，普通敌人数量减少。'),
    stealth: O('迷雾探索', '开启战争迷雾，利用视野、隐蔽和伏击；给我方至少一种侦察手段。'),
    counter: O('兵种克制', '设计清晰的兵种克制关系，让派谁打谁有意义。'),
    protect: O('守护目标', '围绕保护或夺取关键目标展开（守城战、护送战或进攻战），而不是单纯消灭敌人。'),
    mobile: O('机动目标', '用突围战、护送战、占领战、追击战或潜入战，让走位、分兵和取舍比击败多少敌人更重要。'),
    survive: O('绝境求生', '资源紧张、敌众我寡，但有回复点、掩体和可以坚守的位置。'),
    power: O('以一当百', '我方个体很强，敌人多而脆弱，突出范围技能与连续击败的爽快感。'),
    support: O('治疗与辅助', '让治疗、增益、减益角色有充分的发挥空间。'),
    air: O('空中战场', '加入飞行单位与只有飞行能跨越的地形，双方都要有对空手段。'),
};

/** 写进提示词的偏好；没有指定的不输出 */
export function experienceLines(e = {}) {
    const out = [];
    for (const [k, { options }] of Object.entries(EXPERIENCE)) if (Object.hasOwn(options, e[k] || '')) out.push(`- ${options[e[k]].text}`);
    for (const k of Array.isArray(e.focus) ? e.focus : []) if (Object.hasOwn(FOCUS, k)) out.push(`- 玩法重点「${FOCUS[k].label}」：${FOCUS[k].text}`);
    const note = String(e.note || '').trim();
    if (note) out.push(`- 玩家的其他偏好：${note}`);
    return out;
}

export function experienceSummary(e = {}) {
    const bits = Object.entries(EXPERIENCE).map(([k, { options }]) => options[e[k]]?.label).filter(Boolean);
    bits.push(...(Array.isArray(e.focus) ? e.focus : []).map(k => FOCUS[k]?.label).filter(Boolean));
    if (String(e.note || '').trim()) bits.push('有补充说明');
    return bits.join(' · ') || '未指定，由 AI 决定';
}
