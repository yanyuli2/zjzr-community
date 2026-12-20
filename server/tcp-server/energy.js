'use strict';
// ============================================================
// 体力恢复（自然回复）
// ------------------------------------------------------------
// 客户端顶栏读 player@getPlayerInfo / getMainPageInfo 的 energy，
// 但服务端一直没有回复逻辑：体力 120 用完就永久卡死，成长曲线无法成立。
// 设计口径（docs/progression-90day-design.md §1）：6 分钟 1 点，理论上限 240 点/日。
// 实现：懒结算 —— 请求到达时按 (now - energyUpdatedAt) 补点并落库，不引入定时器。
// ============================================================
const { db_get, db_update } = require('./db');

const ENERGY_REGEN_MS = 6 * 60 * 1000;   // 6 分钟 / 点
const DEFAULT_MAX_ENERGY = 120;

function regenFields(p, now) {
  const maxE = Math.max(DEFAULT_MAX_ENERGY, p.maxEnergy || 0);
  const cur = Math.max(0, Math.floor(p.energy || 0));
  const last = p.energyUpdatedAt || p.lastEnergyAt;
  if (!last) return { energyUpdatedAt: now, maxEnergy: maxE };
  if (cur >= maxE) {
    // 满格读取不反复写库，实际扣费时再从当时开始计时。
    return p.energyUpdatedAt ? null : { energyUpdatedAt: now, maxEnergy: maxE };
  }
  const elapsed = Math.max(0, now - last);
  const gain = Math.floor(elapsed / ENERGY_REGEN_MS);
  if (gain <= 0) return null;
  const next = Math.min(maxE, cur + gain);
  return { energy: next, energyUpdatedAt: next === maxE ? now : last + gain * ENERGY_REGEN_MS, maxEnergy: maxE };
}

// 官网 gl_43:10,17、gl_108:12、2017-03-24 news/513。北京时间两次，过时不补领。
const COFFEE_LEVEL = 10;
function canDrinkCoffee(p, now = Date.now()) {
  const lv = typeof p?.level === 'string' && /^\d+$/.test(p.level) ? Number(p.level) : p?.level;
  if (!Number.isSafeInteger(lv) || lv < COFFEE_LEVEL ||
      Number(p.energy ?? DEFAULT_MAX_ENERGY) >= Math.max(DEFAULT_MAX_ENERGY, p.maxEnergy || 0)) return false;
  const day = 86400000, hour = 3600000;
  const midnight = Math.floor((now + 8 * hour) / day) * day - 8 * hour;
  const start = midnight + (now < midnight + 18 * hour ? 12 : 18) * hour;
  if (now < start || now >= start + 2 * hour) return false;
  return p.lastCoffeeAt === undefined ||
    (Number.isSafeInteger(p.lastCoffeeAt) && p.lastCoffeeAt >= 0 && p.lastCoffeeAt < start);
}

// 53f0020c:493–521，0 星是失败。老存档只有 attacked 时沿用原记录。
function stageCleared(row) {
  if (!row || ![1, '1', true].includes(row.attacked)) return false;
  return row.star === undefined || [1, 2, 3, '1', '2', '3'].includes(row.star);
}

// 贴吧图497。公会共用原始关卡表，只有个人挑战采用此规则。
const attack298 = { mode: 1, cost: 6, banned: [7, 9] };
function personalRule(stage, formationType = 1) {
  return (formationType === 1 || formationType === 4) && stage?.powerId === 29 && stage.armyId === 29008
    ? attack298 : null;
}

// 个人主线的第二章是教程的一部分。首章九胜只有 90 经验。
// 只为门槛检查和界面返回副本，不更改种子、敌方等级或公会进度。
async function personalGate(userId, player, stage, progress) {
  const rule = personalRule(stage);
  if (rule) return { ...stage, cost: rule.cost, banSkills: rule.banned.map(n => ({ pic: String(n) })) };
  if (stage?.powerId !== 2 || stage.openLv !== 2 || ![1,'1'].includes(player?.level)) return stage;
  const rows = progress ?? await db_get('instance_progress', { userId });
  const cleared = id => {
    const list = rows.filter(r => r.powerId === Math.floor(id / 1000) && r.armyId === id);
    return list.length === 1 && stageCleared(list[0]);
  };
  const replay = cleared(stage.armyId);
  const guided = require('./game-data').isTutorialGuideStep(player.guideStep)
    && [1001,1002,1003,1004,1005,1006,1007,1008,1009].every(cleared);
  return replay || guided ? { ...stage, openLv: 1 } : stage;
}

// 5b05f4d9:376–410。主线使用关卡表开放等级，极限挑战仅配置 cost。
function stageLevelError(p, stage) {
  if (!p) return '球队不存在';
  if (!stage) return '关卡资料不完整';
  const need = stage.openLv ?? 1;
  const raw = p.level ?? 1;
  const lv = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
  if (!Number.isSafeInteger(need) || need < 1 || !Number.isSafeInteger(lv) || lv < 1)
    return '请核对球队等级和关卡资料';
  return lv < need ? '球队达到' + need + '级后开放' : '';
}

// 原包 d6456738.onAttack 按本关 cost 检查体力。开场只预检，结算才扣费。
function stageEnergyError(p, stage) {
  if (!stage || !Number.isFinite(stage.cost) || stage.cost < 0) return '关卡资料不完整';
  const error = stageLevelError(p, stage);
  if (error) return error;
  const available = regenFields(p, Date.now())?.energy ?? p.energy ?? 0;
  return available < stage.cost ? '体力不足' : '';
}

// 先 syncEnergy 再结算。满格和溢出期间不积存恢复时间，未满时保留不足一格的余量。
function energyAfterCost(p, cost, now = Date.now()) {
  const energy = p.energy || 0;
  const full = energy >= Math.max(DEFAULT_MAX_ENERGY, p.maxEnergy || 0);
  return { energy: Math.max(0, energy - cost), energyUpdatedAt: full ? now : (p.energyUpdatedAt || p.lastEnergyAt || now) };
}

/**
 * 按需结算体力恢复；返回最新玩家文档（无变化时返回原文档）。
 * @param {string} userId
 */
async function syncEnergy(userId) {
  const rows = await db_get('players', { userId });
  const p = rows[0];
  if (!p) return null;
  const upd = regenFields(p, Date.now());
  if (!upd) return p;
  await db_update('players', { userId }, upd);
  return Object.assign({}, p, upd);
}

module.exports = { stageCleared, personalGate, personalRule, COFFEE_LEVEL, syncEnergy, regenFields, canDrinkCoffee, stageLevelError, stageEnergyError, energyAfterCost, ENERGY_REGEN_MS, DEFAULT_MAX_ENERGY };
