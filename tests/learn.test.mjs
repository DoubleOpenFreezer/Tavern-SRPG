import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeSkill, makeMap, makeProfile } from './helpers/small.mjs';
import * as E from '../src/engine.js';
import { awardGrowth, commitGrowth, giveXp, growthReport, knownSkills, reportLine, syncGrowth, syncLearned } from '../src/growth.js';
import { setRole } from '../src/roles.js';
import { isLocked, learnSkills } from '../src/kit.js';
import { formatEvent } from '../src/narrator.js';
import { buildBattleContext } from '../src/context.js';
import { unitLoreText } from '../src/unit-lore.js';
import { normalizeGrowth, applyGrowth } from '../src/story.js';
import { sameContent } from '../src/embed.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';

function fixture() {
    const skills = [makeSkill({ id: 'cut', name: '斩击' }), makeSkill({ id: 'fire', name: '火剑', learn: 2 }), makeSkill({ id: 'nova', name: '新星', learn: 9 })];
    const hero = makeUnit({ id: 'hero', name: '艾琳', side: 'player', squad: true, hp: 100, skills, growth: { enabled: true, baseXp: 30 } });
    const foe = makeUnit({ id: 'foe', name: '兽人', side: 'enemy', hp: 100, ai: 'stationary', skills: [makeSkill({ id: 'roar', name: '怒吼斩', learn: 5 })] });
    const map = makeMap({ id: 'm', w: 6, h: 3, placements: [{ unitId: 'hero', x: 1, y: 1 }, { unitId: 'foe', x: 5, y: 1 }] });
    const p = makeProfile({ units: [hero, foe], maps: [map] });
    return { p, map, hero, foe, battle: () => { const b = E.createBattle(map, p.units, p.terrains, p.unitTypes); syncGrowth(b, p.units); return b; } };
}
const names = u => u.skills.map(s => s.name);
const kill = b => [{ type: 'attack', actor: E.ref(b.units[0]), target: E.ref(b.units[1]), hit: true, damage: 99, hpAfter: 0, killed: true }];

test('没到等级的技能不能用，也不告诉聊天 AI；战斗中升级立刻学会', () => {
    const { p, hero, battle } = fixture(), b = battle(), [u] = b.units;
    assert.deepEqual([names(u), u.unlearned.map(s => s.name)], [['斩击'], ['火剑', '新星']]);
    assert.doesNotMatch(buildBattleContext(b), /火剑|新星/);
    assert.doesNotMatch(unitLoreText(hero, p), /火剑|新星/);
    const [up] = awardGrowth(b, kill(b), p.units);
    assert.deepEqual([up.to, up.learned, names(u), u.unlearned.length], [2, ['火剑'], ['斩击', '火剑'], 1]);
    assert.match(formatEvent(up), /Lv\.1 → Lv\.2.*学会【火剑】/);
    const [r] = growthReport(b, p.units);
    assert.match(reportLine(r), /学会【火剑】/);
    assert.deepEqual(knownSkills(hero).map(s => s.name), ['斩击'], '结束战斗前不写回');
    commitGrowth(p, b);
    assert.deepEqual(knownSkills(hero).map(s => s.name), ['斩击', '火剑']);
});

test('直接解锁：战斗外与战斗中都生效；没有开启成长的角色也可以', () => {
    const { p, hero, battle } = fixture(), b = battle();
    assert.equal(syncLearned(b, p.units), false);
    hero.skills[2].early = true;
    assert.equal(syncLearned(b, p.units), true);
    assert.deepEqual(names(b.units[0]), ['斩击', '新星']);
    hero.growth.enabled = false;
    assert.deepEqual(names(battle().units[0]), ['斩击', '新星']);
    const other = fixture().p;
    assert.ok(sameContent(p, { ...other, units: [{ ...other.units[0], growth: hero.growth }, other.units[1]] }), '提前解锁不算内容改动');
});

test('战斗外获得经验：返回学会的技能；已提前解锁的不重复提示', () => {
    const { hero } = fixture();
    assert.deepEqual(giveXp(hero, 30).learned, ['火剑']);
    const h2 = fixture().hero; h2.skills[1].early = true;
    assert.deepEqual(giveXp(h2, 30).learned, []);
});

test('敌人按关卡等级学会；技能限制同样管住升级学会的技能', () => {
    const { p, map, battle } = fixture();
    assert.deepEqual(names(battle().units[1]), []);
    map.levels = { enemy: 5 };
    assert.deepEqual(names(battle().units[1]), ['怒吼斩']);
    setRole(map, 'hero', { kit: { all: true, attack: true } });
    const b = battle(), [u] = b.units;
    awardGrowth(b, kill(b), p.units);
    assert.equal(isLocked(u, u.skills.find(s => s.id === 'fire')), true);
    learnSkills(u, [makeSkill({ id: 'gift', name: '神剑', learn: 50 })]);
    assert.equal(E.skillUsable(u.skills.at(-1), u), true);
});

test('剧情同步：学会还没到等级的技能＝提前学会，场上立刻可用', () => {
    const { p, hero, battle } = fixture(), b = battle();
    const g = normalizeGrowth({ updates: [{ unit: '艾琳', addSkills: [{ name: '新星' }, { name: '踢击', learn: 30 }] }] }, p);
    assert.equal(g.updates.length, 1, g.warnings.join());
    const { lines } = applyGrowth(p, g, new Set(g.updates.map(u => u.id)), b);
    assert.ok(lines.some(l => l.includes('提前学会技能【新星】（原定 Lv.9）')), lines.join());
    assert.deepEqual([hero.skills[2].early, hero.skills[2].learn, hero.skills[3].learn], [true, 9, undefined]);
    assert.deepEqual(names(b.units[0]).sort(), ['斩击', '踢击', '新星'].sort());
    assert.deepEqual(b.units[0].unlearned.map(s => s.name), ['火剑']);
});

test('写卡格式：学会等级往返一致，提前解锁不导出，学不会时提醒', () => {
    const raw = { format: DESIGN_FORMAT, name: 'x', units: [{ name: '艾琳', side: 'player', squad: true, growth: { maxLevel: 10 }, skills: [{ name: '斩击' }, { name: '火剑', learn: 5 }] }], maps: [] };
    const { profile, errors } = buildFromDesign(raw);
    assert.deepEqual(errors, []);
    profile.units[0].skills[1].early = true;
    const back = designFromProfile(profile).units[0].skills;
    assert.deepEqual([back[0].learn, back[1].learn, back[1].early], [undefined, 5, undefined]);
    raw.units[0].skills[1].learn = 12;
    assert.ok(buildFromDesign(raw).hints.some(h => h.includes('等级上限是 10，学不会【火剑】')));
    delete raw.units[0].growth;
    assert.ok(buildFromDesign(raw).hints.some(h => h.includes('没有开启成长')));
});
