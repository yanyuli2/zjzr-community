'use strict';
// 路由模块 — handler 注册 + routeAction，纯逻辑不启动网络
const handlers = [
  require('./handlers/auth').handle,
  require('./handlers/player').handle,
  require('./handlers/player-ext').handle,
  require('./handlers/squad').handle,
  require('./handlers/game').handle,
  require('./handlers/match').handle,
  require('./handlers/train').handle,
  require('./handlers/field').handle,
  require('./handlers/pve').handle,
  require('./handlers/mail').handle,
  require('./handlers/explore').handle,
  require('./handlers/arena').handle,
  require('./handlers/pvp').handle,
  require('./handlers/coach').handle,
  require('./handlers/cheer').handle,
  require('./handlers/legend').handle,
  require('./handlers/honorcup').handle,
  require('./handlers/kfshop').handle,
  require('./handlers/champion').handle,
  require('./handlers/quiz').handle,
  require('./handlers/rank').handle,
  require('./handlers/push').handle,
  require('./handlers/worldcup').handle,
  require('./handlers/activity').handle,
  require('./handlers/activity-power').handle,
  require('./handlers/club-instance').handle,
  require('./handlers/club').handle,
  require('./handlers/friends').handle,
  require('./handlers/misc').handle,
  require('./handlers/stubs').handle,
];

// 资源实时刷新（2026-10-31 用户口径）：每个成功响应统一挂 data.update，
// 客户端 Application 补丁消费后刷新顶栏（体力/经验/欧元/钻石/声望/身价）。
// 机制与字段名见 user-update.js。跳过的 action：
//   - match@*：比赛回合流（高频、不改账号资源）
//   - 登录/建档链路：响应本身就是用户全量数据，且客户端此时可能未初始化 gmgr
//   - player@getPlayerInfo/getMainPageInfo：客户端 handlePlayerInfo 直接走 updateUser
//     （重复挂 update 会二次快照 lastExp/lastGold，导致 +N 漂字不出现）
//   - player@secretInfo：结算前置查询，真正结算在 power@ 系列
const UPDATE_SKIP = /^(match@|user@login|user@createUser|player@createPlayer$|player@getPlayerInfo$|player@getMainPageInfo$|player@secretInfo$)/;

// 本地 SQLite 共用一条连接，结算事务中不能插入另一个请求的读写。
let tail = Promise.resolve();
function routeAction(action, params, userId, q) {
  const request = tail.then(() => dispatchAction(action, params, userId, q));
  tail = request.then(() => {}, () => {});
  return request;
}

async function dispatchAction(action, params, userId, q) {
  // 新账号建档前客户端还没拿到 userId（gmgr.user.userId=0），
  // 这里把 0 映射到最近登录的账号，避免所有新号共用 userId='0' 的角色。
  // 传承、神装及天梯结算必须绑定当前账号，不能回退到上次登录的球员和余额。
  if (/^(?:bag@(?:equipMemberLegend|unEquipMemberLegend)|pvp@getResultInfo|member@teachMember|newLegend@(?:addItem|delItem|awakeScore|inherit)|kfshop@(?:buyEquipEpic|upgradeEquipEpic))$/.test(action) &&
      (!String(userId ?? '').trim() || String(userId).trim() === '0')) {
    return { state: 0, data: { msg: '请先登录再操作' } };
  }
  // 点赞会同时写双方，不能用尚未建档时的最近登录者兜底。
  if (/^friends@(praiseFriend|oneKeyPraise|getPraiseEnergy)$/.test(action) &&
      (!String(userId ?? '').trim() || String(userId).trim() === '0')) {
    return { state: 0, data: { msg: '请先登录再操作好友体力' } };
  }
  userId = require('./uid-resolve').resolveUid(userId);
  const result = await require('./settlement').settle(action, params, userId, q, async () => {
    for (const handler of handlers) {
      const response = await handler(action, params, userId, q);
      if (response != null) return response;
    }
    return { state: 1, data: {} };
  });
  // 挂 data.update：handler 自带的 update 字段（如 task@doneTask 的 hasFinishTask）
  // 优先，undefined 不覆盖实时值。
  if (result.state === 1 && result.data && typeof result.data === 'object' &&
      !Array.isArray(result.data) && !UPDATE_SKIP.test(action)) {
    try {
      const up = await require('./user-update').buildUserUpdate(userId, action, result.data);
      if (up) {
        const merged = up;
        const own = result.data.update;
        if (own && typeof own === 'object') {
          for (const [k, v] of Object.entries(own)) {
            if (v !== undefined) merged[k] = v;
          }
        }
        result.data.update = merged;
      }
    } catch (e) {
      console.log('[ROUTE] attach update failed ' + action + ': ' + (e && e.message));
    }
  }
  // 相框客户端只读 preRewards。事务提交后再推顶栏，HTTP 桥从同一份 update 取值。
  if (action === 'task@doneTask' && result.state === 1 && result.data.update) {
    try {
      require('./tcp-server').pushToUser(userId, 'push@update', { state: 3, data: { update: result.data.update } });
    } catch (e) {
      console.log('[TASK] push@update 失败 userId=' + userId + ': ' + e.message);
    }
  }
  return result;
}

module.exports = { routeAction, handlers };
