'use strict';

const { ATTR_LABEL, PASSIVE_SKILLS, GROUP_SKILLS, DUAL_CLUB_ACTION, normalizeGroupSkillConfig } = require('./skill-config');

// recommandAdd 使用客户端的属性顺序，0 是体力。
const ATTRS = ['hp', 'att', 'kick', 'pass', 'def', 'keep', 'intercept', 'resist'];

// 只在生成技能后替换基础加成的属性。action 仍用于判定搭档和进阶树，
// effect 已按当前等级、逐卡关系表算好，不能再做一次等级换算。
function applyRecommendation(member, skills) {
  const idx = member?.recommandAdd;
  if (!Array.isArray(skills) || ![true, 1, '1'].includes(member?.recommandManual) ||
      !['string', 'number'].includes(typeof idx) || !/^[0-7]$/.test(String(idx))) return skills;
  const key = ATTRS[idx];
  const label = ATTR_LABEL[key];
  return skills.map(skill => {
    if (typeof skill?.effect !== 'string' || typeof skill.action !== 'string' ||
        (skill.name != null && typeof skill.name !== 'string')) return skill;
    const pair = /^([a-z]+)(_p)?=(\d+(?:\.\d+)?)$/.exec(skill.effect);
    if (!pair || !ATTRS.includes(pair[1]) || !Number.isFinite(Number(pair[3]))) return skill;
    const type = Number(skill.skillType ?? skill.type);
    const amount = pair[3];
    if (type === 2 && !pair[2] && Object.hasOwn(PASSIVE_SKILLS, skill.action)) {
      const pic = PASSIVE_SKILLS[key === 'resist' ? 'jump_up' : key + '_up'].pic;
      const name = label + '强化' + (skill.name?.endsWith('（满级）') ? '（满级）' : '');
      const result = { ...skill, name, pic, effect: key + '=' + amount };
      if (typeof skill.intro === 'string') {
        const pos = skill.intro.indexOf('。进修另加');
        const suffix = pos < 0 ? '' : skill.intro.slice(pos);
        result.skillName = name;
        result.skillIntro = result.intro = '增加自身' + amount + '点' + label + '值' + suffix;
      }
      return result;
    }
    if (type === 4 && pair[2] && skill.action !== DUAL_CLUB_ACTION &&
        Object.hasOwn(GROUP_SKILLS, skill.action) && !GROUP_SKILLS[skill.action].clubAttr) {
      const effect = key + '_p=' + amount;
      const result = { ...skill, effect };
      if (typeof skill.intro === 'string') {
        const cfg = GROUP_SKILLS[skill.action];
        const { intro } = normalizeGroupSkillConfig({ ...cfg, effect });
        result.skillIntro = result.intro = member.skills?.group?.selfLinked
          ? '自身' + intro.slice(intro.indexOf('，') + 1) : intro;
      }
      return result;
    }
    return skill;
  });
}

module.exports = { applyRecommendation };
