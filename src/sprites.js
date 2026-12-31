// 自带的低清单位素材：资料卡里写 "sprite:slime"，不占资料卡的大小；图片在 assets/sprites/，由 tools/make-sprites.mjs 切出
export const SPRITE_GROUPS = [
    ['怪物', {
        slime: '史莱姆', bat: '蝙蝠', skeleton: '骷髅', zombie: '僵尸', goblin: '哥布林', orc: '兽人', wolf: '狼', spider: '巨型蜘蛛',
        ghost: '幽灵', mimic: '宝箱怪', treant: '树人', golem: '石魔像', harpy: '鹰身女妖', imp: '小恶魔', lich: '巫妖', dragon: '幼龙',
    }],
    ['士兵与人物', {
        soldier: '剑士', spearman: '枪兵', archer: '弓手', knight: '重盾骑士', cavalry: '骑兵', crossbowman: '弩手', captain: '队长', assassin: '刺客',
        mage: '法师', priest: '牧师', bandit: '强盗', cultist: '邪教徒', pirate: '海盗', barbarian: '蛮族战士', villager: '村民', king: '国王',
    }],
];
export const SPRITES = Object.assign({}, ...SPRITE_GROUPS.map(([, list]) => list));

/** "sprite:slime" → "slime"；不是自带素材或没有这个素材时为空 */
export const spriteId = v => {
    const id = /^sprite:(\w+)$/.exec(typeof v === 'string' ? v.trim() : '')?.[1];
    return id && Object.hasOwn(SPRITES, id) ? id : '';
};
export const spriteUrl = id => new URL(`../assets/sprites/${id}.png`, import.meta.url).href;
