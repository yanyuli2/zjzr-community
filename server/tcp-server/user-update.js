'use strict';
// ============================================================
// 资源实时刷新 —— buildUserUpdate(userId)
// ------------------------------------------------------------
// 用户口径（2026-10-31）：「消耗的体力、获得的经验、欧元、声望点等等均不是实时更新的，
// 请像修复钻石的实时更新一样修复」；补充「钻石也不是实时更新的，只有相框奖励领取是实时的」。
//
// 机制：HTTP 桥没有下行 push，push@update 推不下来。服务端把刷新数据搭在普通响应的
// data.update 里，client-patch/Application.lua:452-475 消费它，等价于原版
// PushPlayer.handlerUpdate（decompiled_2/0c37e6db:367-385）：
//   gmgr:updateUser(up, true) + Events.updatePlayer。
//
// 字段名以客户端 User.updateInfo（decompiled_2/a96fe8fac55adac73e0ed29427e6364c.lua:145-243）为准：
//   playerLv → level      exp → exp（经验条）      nextLvExp → maxExp
//   diam → diam（钻石）    gold → gold（欧元）
//   energy → energy（体力） maxEnergy → maxEnergy
//   zan → point（声望）    maxZan → maxPoint        （注意：客户端读 zan/maxZan，不是 point/maxPoint！）
//   teamWorth → teamWorth（球队身价）               vip → vip
// 顶栏刷新在 decompiled_2/71d4b1bb3cdaf39fc9438a5ea66920c6.lua:78-119 updateUserInfo。
//
// route.js 在每个成功响应上统一挂 data.update；handler 自带的 data.update（如
// task@doneTask 的 hasFinishTask）字段优先合并，见 routeAction。
// ============================================================
const { db_get } = require('./db');
const { reputationBalance, reputationLimit } = require('./progression-config');
const { applyTeamExp, rosterWorth } = require('./game-data');

/**
 * 构造 data.update 账号快照。玩家不存在/读库失败返回 null（不挂 update，不影响原响应）。
 * 体力先走 energy.syncEnergy 懒结算自然回复，保证顶栏数字与下次 getPlayerInfo 一致。
 */
async function buildUserUpdate(userId, action, result) {
  try {
    let p = null;
    try {
      p = await require('./energy').syncEnergy(userId);
    } catch (e) { p = null; }
    if (!p) {
      const rows = await db_get('players', { userId });
      p = rows && rows[0];
    }
    if (!p) return null;
    const lv = applyTeamExp(p.level, p.exp, 0);
    // 球队身价与 player@getPlayerInfo 同口径：队员 price 之和（player.js:210-217）
    let ms = [];
    try {
      ms = await db_get('members', { userId });
    } catch (e) { /* 队员读不到就用库里旧值 */ }
    const teamWorth = rosterWorth(ms, p.teamWorth);
    // 140 开入口，主动确认后刷新 51 选秀。a96fe8fa:294 的 updateFunctions 读 bigFunc。
    const refreshFunctions = ['member@openNewLegend', 'member@activeLegend', 'cheer@unlockCheerModel', 'player@addGuide', 'member@increaseStar',
      'member@increaseQuality', 'pve@updateFightResult', 'pve@beginNewSeason'].includes(action) ||
      (action === 'power@updateFightResult' && result?.seasonOver === true) ||
      ([140,150].includes(lv.level) && /^(power@(batchFight|stormFight|updateFightResult)|pve@updateFightResult|club@updateGroupFightResult)$/.test(action));
    const goalEvent = /^(power@updateFightResult|power@batchFight|power@stormFight|pve@updateFightResult|arena@updateFightResult|kfArena@updateFightResult|friends@addFriend|train@upgrade|bag@equipMember|bag@compoundGoods|member@increase(Star|Quality)|member@signMember|member@train|member@trainOneKey|member@learnAdvanceSkill|explore@takeoff|activity@getReward|field@getFieldInfo|field@upgradeSeat|player@addGuide)$/.test(action);
    return {
      ...(goalEvent ? { hasFinishTask: (await require('./task-status').taskState(userId,p,ms)).hasFinishTask } : {}),
      ...(refreshFunctions ? { bigFunc: require('./handlers/player').buildBigFunc({
        ...p, level: lv.level, legend2Opened:(await require('./handlers/legend').hallAccess(userId,p)).opened, ladderOpen: await require('./handlers/pvp').ladderOpen(userId,p),
      }, ms) } : {}),
      playerLv: lv.level,
      exp: lv.exp,
      nextLvExp: lv.nextLvExp,
      diam: p.diam || 0,
      coachBook: Number(p.coachBook) || 0,
      coachBreakExp: Number(p.coachBreakExp) || 0,
      gold: p.gold || 0,
      coffee: require('./energy').canDrinkCoffee(p) ? 1 : 0,
      energy: Math.max(0, Math.floor(p.energy || 0)),
      maxEnergy: p.maxEnergy || require('./energy').DEFAULT_MAX_ENERGY,
      // 客户端 updateInfo 读 zan/maxZan（a96fe8fac:227-235），服务端存 point/maxPoint
      zan: reputationBalance(p) ?? 0,
      maxZan: reputationLimit(p) ?? 0,
      teamWorth,
      vip: p.vip || 0,
    };
  } catch (e) {
    console.log('[USER-UPDATE] build failed user=' + userId + ' err=' + (e && e.message));
    return null;
  }
}

module.exports = { buildUserUpdate };
