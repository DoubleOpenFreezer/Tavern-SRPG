import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUnit, makeSkill, makeMap, makeProfile } from './helpers/small.mjs';
import * as E from '../src/engine.js';
import { setRole, normalizeRoles } from '../src/roles.js';
import { setScript, scriptProblems } from '../src/script.js';
import { lockText, kitText, lockKit, unlockKit, learnSkills, isLocked } from '../src/kit.js';
import { formatEvent } from '../src/narrator.js';
import { buildBattleContext } from '../src/context.js';
import { actionFrames } from '../src/ui/action-process.js';
import { removeGauge } from '../src/gauges.js';
import { buildFromDesign, designFromProfile, DESIGN_FORMAT } from '../src/creator.js';
import { normalizeTune } from '../src/tune.js';

const RULES = { randomness: 0, counter: true, minDamage: 1 };
const slash = () => makeSkill({ id: 'slash', name: '大刀斩' }), taunt = () => makeSkill({ id: 'heal', name: '包扎', kind: 'support', target: 'self', effects: [{ type: 'heal', value: 50, turns: 0 }] });
const fist = () => makeSkill({ id: 'fist', name: '徒手格斗', power: 60, uses: 2 });
function fixture() {
    const hero = makeUnit({ id: 'hero', name: '艾琳', side: 'player', hp: 100, atk: 10, skills: [slash(), taunt()] });
    const foe = makeUnit({ id: 'foe', name: '守卫', side: 'enemy', hp: 100, atk: 5, ai: 'aggressive', skills: [makeSkill({ id: 'stab', name: '突刺' })] });
    const map = makeMap({ id: 'm', w: 6, h: 3, placements: [{ unitId: 'hero', x: 1, y: 1 }, { unitId: 'foe', x: 2, y: 1 }] });
    const p = makeProfile({ units: [hero, foe], maps: [map] });
    return { p, map, battle: () => E.createBattle(map, p.units, p.terrains, p.unitTypes) };
}

test('开局限制：普通攻击、反击和技能都不能用，只剩临时技能；资料卡不变', () => {
    const { p, map, battle } = fixture(), before = structuredClone(p.units);
    setRole(map, 'hero', { kit: { all: true, attack: true, reason: '武器留在营地', add: [fist()] } });
    const b = battle(), [u, foe] = b.units, sk = id => u.skills.find(s => s.id === id);
    assert.deepEqual(['slash', 'heal', 'fist'].map(id => E.skillUsable(sk(id), u)), [false, false, true]);
    assert.equal(sk('fist').usesLeft, 2);
    assert.deepEqual(E.attackTargets(b, u), []);
    assert.throws(() => E.doAttack(b, u, foe, RULES), /不能使用普通攻击：武器留在营地/);
    assert.throws(() => E.doSkill(b, u, sk('slash'), 2, 1, RULES), /不能使用【大刀斩】：武器留在营地/);
    assert.equal(E.canCounter(b, u, foe), false);
    assert.equal(E.canRespond(b, foe, u, RULES), false);
    E.doSkill(b, u, sk('fist'), 2, 1, RULES, () => 0);
    assert.ok(foe.hp < 100);
    assert.equal(lockText(u), '不能使用普通攻击、【大刀斩】【包扎】（武器留在营地）');
    assert.equal(kitText(map.roles.hero.kit, p.units[0]), '不能使用普通攻击、全部原有技能（武器留在营地），获得【徒手格斗】');
    assert.match(buildBattleContext(b), /限制：现在不能使用普通攻击、【大刀斩】【包扎】（武器留在营地）/);
    assert.deepEqual(p.units, before);
});

test('AI 单位也受限制：被缴械的敌人不会攻击，整场不出错', () => {
    const { map, battle } = fixture();
    setRole(map, 'foe', { kit: { all: true, attack: true } });
    const b = battle();
    for (let i = 0; i < 3; i++) E.endPlayerPhase(b, RULES, () => 0);
    assert.equal(b.units[0].hp, 100);
    const open = fixture().battle();
    E.endPlayerPhase(open, RULES, () => 0);
    assert.ok(open.units[0].hp < 100, '没有限制时会攻击');
});

test('停用与恢复：单个、全部、先全部再单独恢复；没有变化时不留字段', () => {
    const u = { skills: [slash(), taunt()] }, off = () => u.skills.filter(s => isLocked(u, s)).map(s => s.id);
    assert.deepEqual(lockKit(u, { skills: ['slash'] }), { skills: ['大刀斩'], attack: false });
    assert.deepEqual(lockKit(u, { skills: ['slash'] }), { skills: [], attack: false });
    lockKit(u, { all: true, attack: true });
    assert.deepEqual(off(), ['slash', 'heal']);
    unlockKit(u, { skills: ['slash'] });
    assert.deepEqual(off(), ['heal']);
    learnSkills(u, [fist()]);
    assert.deepEqual(off(), ['heal'], '获得的技能立刻可用');
    lockKit(u, { skills: ['fist'] });
    assert.deepEqual(off(), ['heal', 'fist']);
    assert.deepEqual(unlockKit(u, { all: true, attack: true }), { skills: ['包扎', '徒手格斗'], attack: true });
    assert.equal('locks' in u, false);
    learnSkills(u, [fist()]);
    assert.equal(u.skills.length, 3, '同一个技能不会重复');
});

test('剧情：中途缴械、夺回武器、获得技能；播放画面与文字一致', () => {
    const { p, map, battle } = fixture();
    setScript(map, [{ name: '被捕', when: { type: 'start' }, do: [
        { type: 'skills', who: 'player', mode: 'lock', all: true, attack: true, reason: '武器被收走' }, { type: 'skills', who: 'hero', mode: 'add', add: [fist()] }] },
    { name: '武器库', when: { type: 'turn', turn: 2 }, do: [{ type: 'skills', who: 'hero', mode: 'unlock', all: true, attack: true, reason: '忽略' }] }]);
    assert.equal('reason' in map.script[1].do[0], false);
    assert.deepEqual(scriptProblems(map, p.units, p.terrains), []);
    const b = battle(), before = structuredClone(b), ev = E.openBattle(b), [u] = b.units, text = ev.map(formatEvent).join('\n');
    assert.match(text, /艾琳.*不能再使用普通攻击、【大刀斩】【包扎】（武器被收走）/);
    assert.match(text, /艾琳.*获得了技能【徒手格斗】/);
    assert.equal(E.attackTargets(b, u).length, 0);
    const last = [...actionFrames(before, b, ev)].at(-1).battle.units[0];
    assert.deepEqual([last.locks, last.skills.length], [u.locks, 3]);
    const next = E.endPlayerPhase(b, RULES, () => 0.5);
    assert.match(next.map(formatEvent).join('\n'), /又可以使用普通攻击、【大刀斩】【包扎】/);
    assert.equal('locks' in u, false);
    setScript(map, [{ when: { type: 'start' }, do: [{ type: 'skills', who: 'hero', mode: 'lock' }, { type: 'skills', who: 'hero', mode: 'lock', skills: ['gone'] }] }]);
    const bad = scriptProblems(map, p.units, p.terrains).join('\n');
    assert.match(bad, /还没有选择技能/); assert.match(bad, /已不存在/);
});

test('补齐字段与删除变量时，关卡给的技能一并处理', () => {
    const { p, map } = fixture(), g = { id: 'g', name: 'MP', specials: [] };
    p.gauges = [g]; p.items = [];
    setRole(map, 'hero', { kit: { skills: [], reason: '' } });
    assert.equal('roles' in map, false, '空设定不留字段');
    map.roles = { hero: { kit: { skills: ['slash', 'slash', 3], add: [{ name: '火球', kind: 'magical', power: 100, cost: { gauge: 'g', amount: 5 } }, null] } } };
    normalizeRoles(p);
    const [added] = map.roles.hero.kit.add;
    assert.deepEqual([map.roles.hero.kit.skills, added.attackMode, !!added.id], [['slash'], 'normal', true]);
    removeGauge(p, g);
    assert.equal('cost' in added, false);
});

const design = () => ({ format: DESIGN_FORMAT, name: 'x', units: [{ name: '艾琳', side: 'player', squad: true, skills: [{ name: '大刀斩', power: 200 }, { name: '飞踢' }] }, { name: '守卫', side: 'enemy' }],
    gauges: [{ name: 'MP', units: ['艾琳'] }],
    maps: [{ name: 'm', legend: { '.': '平原' }, rows: ['.....', '.....', '.....'], placements: [{ unit: '艾琳', x: 1, y: 1 }, { unit: '守卫', x: 5, y: 3 }],
        roles: [{ unit: '艾琳', kit: { skills: ['大刀斩'], attack: true, reason: '没带武器', add: [{ name: '徒手格斗', power: 60, cost: { gauge: 'MP', amount: 10 } }] } }],
        script: [{ name: '武器库', when: { type: 'turn', turn: 2 }, do: [{ type: 'skills', who: '艾琳', mode: 'unlock', skills: ['大刀斩'], attack: true }, { type: 'skills', who: '艾琳', mode: 'add', add: [{ name: '神剑', power: 300 }] },
            { type: 'skills', who: '艾琳', mode: 'lock', skills: ['徒手格斗', '神剑'] }, { type: 'skills', who: 'enemy', mode: 'lock', all: true }] }] }] });

test('写卡格式：技能限制往返一致，写错时报错', () => {
    const { profile, errors } = buildFromDesign(design());
    assert.deepEqual(errors, []);
    const [hero] = profile.units, [m] = profile.maps, kit = m.roles[hero.id].kit, acts = m.script[0].do;
    assert.deepEqual([kit.skills, kit.attack, kit.reason, kit.add[0].cost], [[hero.skills[0].id], true, '没带武器', { gauge: profile.gauges[0].id, amount: 10 }]);
    assert.deepEqual(acts[2].skills, [kit.add[0].id, acts[1].add[0].id], '可以按名字引用临时技能');
    const again = buildFromDesign(designFromProfile(profile));
    assert.deepEqual(again.errors, []);
    assert.deepEqual([again.profile.maps[0].roles, again.profile.maps[0].script], [m.roles, m.script]);
    const raw = design();
    raw.maps[0].roles[0].kit.skills = ['没有']; raw.maps[0].roles[0].kit.add[0].power = 5000;
    raw.maps[0].script[0].do[0].skills = ['也没有']; raw.maps[0].script[0].do[1].reason = 'x'; raw.maps[0].script[0].do[3].skills = ['大刀斩'];
    const bad = buildFromDesign(raw).errors.join('\n');
    for (const re of [/没有技能「没有」/, /徒手格斗\]\.power/, /没有技能「也没有」/, /reason 对 mode「add」没有作用/, /对整个阵营改变技能/]) assert.match(bad, re);
});

test('调整玩法：剧情原样交回时不算改动，新写的技能效果生效', () => {
    const { profile } = buildFromDesign(design()), back = designFromProfile(profile).maps[0];
    const same = normalizeTune({ maps: [{ map: 'm', script: back.script }] }, profile);
    assert.deepEqual([same.maps, same.warnings], [[], []]);
    back.script[0].do.push({ type: 'skills', who: '艾琳', mode: 'lock', skills: ['飞踢'] });
    const [t] = normalizeTune({ maps: [{ map: 'm', script: back.script }] }, profile).maps;
    assert.equal(t.after.script[0].do.length, 5);
    assert.equal(t.after.script[0].do[1].add[0].id, profile.maps[0].script[0].do[1].add[0].id);
});
