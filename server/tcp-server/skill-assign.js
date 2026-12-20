'use strict';
// ============================================================
// 技能分配（球员模板 + NPC 共用）
// ------------------------------------------------------------
// 两层：
//   1) **官方数据层**：data/skill_overrides.json（由 37 站《球员最全资料》241 人表生成，
//      见 scripts/design/build-skill-overrides.js）。命中姓名的球员用真实六槽。
//      依据：官网 14 人 vs 37 表在「号码 14/14、主动 14/14、阵型 14/14」上完全一致
//      （docs/关键信息汇总_2026-10-29.md §1/§2），可以放心当重建依据。
//   2) **规则层**：没被官方表覆盖的球员，按 241 人表的**位置分布**抽样，
//      而不是「一个位置一个技能」。分布来自统计（见下方注释里的百分比）。
// 这样整个卡池的技能组合从「4 种主动 + 4 种被动」变成「十几种 × 位置相关」，
// 且同一位置的球员会因属性/风格不同拿到不同技能。
// ============================================================
const fs = require('fs');
const path = require('path');
const PC = require('./progression-config');
const SC = require('./skill-config');

const OVERRIDE_FILE = path.join(__dirname, 'data', 'skill_overrides.json');
let _ov = null;
function loadOverrides() {
  if (_ov) return _ov;
  try { _ov = JSON.parse(fs.readFileSync(OVERRIDE_FILE, 'utf8')); }
  catch (e) { _ov = {}; }
  return _ov;
}

// ---- 位置分布（来源：241 人表统计，见 docs/关键信息汇总_2026-10-29.md §3 与 build-skill-overrides.js 输出）----
// 数值是该技能在该位置出现的次数，按权重抽取。
const ACTIVE_BY_POS = {
  // 门将 31 人：门墙11 浴火重生10 激光笔8 蓝雪奶爸2（未收录→并入门墙）
  0: { menqiang: 11, yuhuo_chongsheng: 10, HWX: 8, YDM: 2 },
  // 后卫 67 人：抢断67（100%）
  1: { JZQD: 100 },
  // 中场（后腰35/前腰48）：后腰抢断35、前腰长传28+直塞17+暴力突破3
  // 由风格细分，见 resolveActives()
  2: { JZQD: 35 },   // 后腰：官方 35 人全是抢断
  // 前腰：长传28 直塞17 暴力突破3
  3: { JZCQ: 28, CCCD: 17, MSTP: 3 },   // 前腰：长传28 / 直塞17 / 暴力突破3
  // 前锋 60 人：头球13 暴力抽射12 假摔11 倒钩9 精准抽射9 暴力突破5
  4: { TQBK: 13, BLCS: 12, JS: 11, DGJG: 9, JZCS: 9, MSTP: 5 },
};
// 被动：按「该位置最看重的属性」抽（统计：前锋弹跳27/射门19；后卫抢断30/拦截23/体力13）
const PASSIVE_BY_POS = {
  0: { keep_up: 9, hp_up: 21 },
  1: { def_up: 30, intercept_up: 23, hp_up: 13 },
  2: { def_up: 16, intercept_up: 8, hp_up: 8 },   // 后腰：抢断16/拦截8/体力8（官方无传球）
  3: { hp_up: 22, att_up: 13, pass_up: 9, kick_up: 2 },
  4: { jump_up: 27, kick_up: 19, hp_up: 6, att_up: 4 },
};
// 号码：统计该位置最常用的号码（只保留 NUM_SKILLS 里有配置的号码；7 走 7_1 回退）
const NUM_BY_POS = {
  0: ['22', '1', '23'],
  1: ['2', '3', '4', '5', '6', '8', '15', '17'],
  2: ['8', '16', '6', '13', '12', '15', '17', '21', '5'],
  3: ['11', '7', '10', '21', '12', '15', '17'],
  4: ['9', '14', '18', '10', '7', '20', '11', '17', '19'],
};
// 状态：统计里 后卫/后腰/前腰 以「全神贯注」为主，前锋/门将四种均分
const STATE_BY_POS = {
  0: { SUDZ: 9, JIESHA: 6, QZGS: 5, SUDJ: 4 },
  1: { QZGS: 29, SUDJ: 8, SUDZ: 3, JIESHA: 2 },
  2: { QZGS: 17, SUDJ: 4, SUDZ: 2, JIESHA: 1 },
  3: { QZGS: 22, SUDJ: 4, SUDZ: 3, JIESHA: 2 },
  4: { SUDZ: 11, JIESHA: 10, SUDJ: 9, QZGS: 8 },
};

function weightedPick(map, seed, key) {
  const entries = Object.entries(map).filter(([k, v]) => v > 0 && k);
  const total = entries.reduce((s, [, v]) => s + v, 0);
  if (!total) return null;
  let r = PC.hashStr(String(seed) + ':' + key) % total;
  for (const [k, v] of entries) {
    if (r < v) return k;
    r -= v;
  }
  return entries[entries.length - 1][0];
}

// 中场/前腰按风格细化：后腰偏抢断、组织核心偏长传、突破型偏直塞/暴力突破
function resolveActives(type, style) {
  if (type === 2) return { JZQD: 35 };   // 后腰：官方 35 人 100% 精准抢断，不再按风格分
  if (type === 3) {
    if (style === 'am_dribbler') return { CCCD: 17, MSTP: 8 };
    return { JZCQ: 28, CCCD: 17 };
  }
  return ACTIVE_BY_POS[type] || ACTIVE_BY_POS[2];
}

// 被动 = 官方位置比例 × 球员属性倾斜（属性名就是被动名，天然对应）
const PASSIVE_ATTR = {
  hp_up: 'hp', keep_up: 'keep', kick_up: 'kick', jump_up: 'resist',
  att_up: 'att', pass_up: 'pass', def_up: 'def', intercept_up: 'intercept',
};
function resolvePassive(type, attrs) {
  const a = attrs || {};
  const base = PASSIVE_BY_POS[type] || PASSIVE_BY_POS[2];
  const keys = Object.keys(base);
  let maxAttr = 1;
  for (const k of keys) maxAttr = Math.max(maxAttr, a[PASSIVE_ATTR[k]] || 0);
  const out = {};
  for (const k of keys) {
    const rel = (a[PASSIVE_ATTR[k]] || 0) / maxAttr;   // 0..1
    out[k] = base[k] * (0.5 + 1.0 * rel);              // 官方比例 0.5x ~ 1.5x
  }
  return out;
}

// ---- 位置兼容校验 ----
// 官方覆盖表是按「姓名」建的，同一个球员在卡池里可能有多个位置版本
// （例：胡安弗兰有 DF 卡也有 FW 卡；241 人表里他是 DF，于是 FW 卡也被塞了「坚定信心 JZQD」）。
// 这里把覆盖值限制在「该位置允许的技能家族」内：位置不匹配就退回规则层重新抽。
const ACTIVE_FAMILY_BY_POS = {
  0: ['menqiang', 'yuhuo_chongsheng', 'HWX', 'YDM'],
  1: ['JZQD'],
  2: ['JZQD'],
  3: ['JZCQ', 'CCCD', 'MSTP'],
  4: ['TQBK', 'BLCS', 'JS', 'DGJG', 'JZCS', 'MSTP'],
};
function _skillFamily(action) {
  const s = String(action || '');
  // 分支码（JZCS_CD / JZQD_JD / 7_1 …）取前缀；拼音别名走 ACTION_REMAP
  const mapped = SC.ACTION_REMAP[s] || s;
  return String(mapped).split('_')[0];
}
function _fitsPosition(slot, type, action) {
  if (!action) return true;
  if (slot === 'active') {
    const allowed = ACTIVE_FAMILY_BY_POS[type] || [];
    const mapped = SC.ACTION_REMAP[action] || action;
    const fam = String(mapped).split('_')[0];
    if (allowed.indexOf(action) >= 0 || allowed.indexOf(fam) >= 0) return true;
    return allowed.some(a => String(action).startsWith(a + '_') || String(mapped).startsWith(a + '_'));
  }
  if (slot === 'passive') return Object.prototype.hasOwnProperty.call(PASSIVE_BY_POS[type] || {}, action);
  if (slot === 'state') return Object.prototype.hasOwnProperty.call(STATE_BY_POS[type] || {}, action);
  if (slot === 'num') {
    const pool = NUM_BY_POS[type] || [];
    return pool.indexOf(String(action)) >= 0 || pool.indexOf(String(action).split('_')[0]) >= 0;
  }
  return true;
}

/**
 * 给一名球员分配六槽技能动作（不含名称/等级，调用方自己补）
 * @param {object} o
 *  - name: 球员中文名（用于官方覆盖表匹配）
 *  - type: 0..4
 *  - style: 风格（可选）
 *  - attrs: baseAttr（用于被动/主动的属性相关选择）
 *  - seed: 确定性种子（一般用 memberId）
 */
function assignSkillActions(o) {
  const opts = o || {};
  const type = Math.max(0, Math.min(4, Number(opts.type) || 0));
  const seed = opts.seed !== undefined ? opts.seed : (opts.name || 'x');
  const ov = opts.name ? loadOverrides()[opts.name] : null;
  const out = {
    active: null, passive: null, num: null, state: null, ultimate: 'formation_1',
    source: 'rule',
  };
  if (ov) {
    // 主动技能和本卡位置强相关：位置不匹配（同名球员的 DF/FW 不同卡）就退回规则层重抽。
    // 被动/号码/状态不按位置过滤：官方表里这些是球员本人的，位置跨版本不影响。
    if (_fitsPosition('active', type, ov.active)) out.active = ov.active || null;
    out.passive = ov.passive || null;
    out.num = ov.num || null;
    out.state = ov.state || null;
    out.source = 'official';
  }
  if (!out.active) out.active = weightedPick(resolveActives(type, opts.style), seed, 'active') || 'CCCD';
  if (!out.passive) out.passive = weightedPick(resolvePassive(type, opts.attrs), seed, 'passive') || 'pass_up';
  if (!out.num) {
    const pool = NUM_BY_POS[type] || NUM_BY_POS[2];
    const usable = pool.filter(n => SC.NUM_SKILLS[n] || SC.NUM_SKILLS[n + '_1']);
    out.num = usable.length ? usable[PC.hashStr(String(seed) + ':num') % usable.length] : null;
  }
  if (!out.state) out.state = weightedPick(STATE_BY_POS[type] || STATE_BY_POS[2], seed, 'state') || 'QZGS';
  // 校验并回退（保证生成的数据一定能被 skill-config 解析）
  const check = (slot, action) => {
    if (!action) return null;
    // 7 号技能在配置里拆成了 7_1(前锋·乱中取胜)/7_2(前腰·出其不意) 两个分支
    if (slot === 'num' && String(action) === '7') action = (type === 3 ? '7_2' : '7_1');
    const cfg = SC.getSkillConfig(slot, SC.evolveAction(slot, action, 0));
    return cfg ? action : null;
  };
  out.active = check('active', out.active) || 'CCCD';
  out.passive = check('passive', out.passive) || 'pass_up';
  out.num = check('num', out.num) || null;
  out.state = check('state', out.state) || 'QZGS';
  out.ultimate = 'formation_1';
  return out;
}

module.exports = { assignSkillActions, loadOverrides, ACTIVE_BY_POS, PASSIVE_BY_POS, NUM_BY_POS, STATE_BY_POS, _fitsPosition, ACTIVE_FAMILY_BY_POS };
