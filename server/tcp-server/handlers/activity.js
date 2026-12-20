'use strict';
// activity.js — activity@* 活动系统（带 DB 持久化）
const { db_get, db_upsert, getPlayerResources } = require('../db');
const { buildPvEMatchData } = require('../match-builder');
const { addCertToInventory, worthGradeName } = require('../game-data');

// 活动 ID 常量
const ACT_SIGN_IN = 1;
const ACT_SC = 3;
const ACT_CZ = 4;
const ACT_JDJJ = 5;
const ACT_XY = 6;
const ACT_DL = 7;
const ACT_XFLJ = 8;
const ACT_HB = 10;
const ACT_VIP = 11;
const ACT_ANSWER = 12;
const ACT_INVITE = 14;
const ACT_TS = 15;
const ACT_QG = 16;
const ACT_TL = 17;
const ACT_TX = 18;
const ACT_XFLJ2 = 19;
const ACT_XFLJ_BAIFU = 20;
const ACT_QX = 21;
const ACT_DQTZS = 23;
const ACT_GQQTL = 24;
const ACT_SINGLES_DAY = 26;
const ACT_ZCHD = 30;
const ACT_XFLJ3 = 39;
const ACT_SDQTL = 40;
const ACT_XFLQ = 43;
const ACT_XFLQX = 48;
const ACT_JJZNQ = 49;
const ACT_OLD_BACK = 36;
const ACT_LEGEND_EQUIP = 34;
const ACT_TX_NEW = 33;
const ACT_COACH = 35;
// 4596fabf 的活动表以 1000 打开 Extreme，09acbf98 随后使用 activityPower@ 系列。
const ACT_EXTREME = 1000;

// 常驻活动列表
const PERMANENT_ACTIVITIES = [
  { id: ACT_SIGN_IN, name: '每日签到' },
  { id: ACT_SC, name: '首充奖励' },
  { id: ACT_CZ, name: '充值回馈' },
  { id: ACT_JDJJ, name: '经典竞技' },
  { id: ACT_XY, name: '幸运转盘' },
  { id: ACT_DL, name: '登录奖励' },
  { id: ACT_XFLJ, name: '消费累计' },
  { id: ACT_VIP, name: 'VIP奖励' },
  { id: ACT_TL, name: '体力活动' },
  { id: ACT_DQTZS, name: '点球挑战' },
  { id: ACT_EXTREME, name: '极限挑战' },
];

// 签到奖励配置（7 天递增）
// 证书（类型 23 = DropItem.credi）来源：官方「在线活动/签到」产出（攻略 19yxw：证书只在活动期间获得）
// 私服取舍：把 E/D/C 证书放进 7 天签到，保证单机也能办证（TODO_VERIFY 经济档位）
const SIGN_REWARDS = [
  { day: 1, items: [{ type: 2, name: '钻石', num: 60 }] },
  { day: 2, items: [{ type: 2, name: '钻石', num: 70 }, { type: 15, name: '名师指点', num: 1 }] },
  { day: 3, items: [{ type: 2, name: '钻石', num: 80 }, { type: 23, name: 'E级证书', num: 1, worthLv: 2 }] },
  { day: 4, items: [{ type: 2, name: '钻石', num: 90 }, { type: 15, name: '名师指点', num: 1 }] },
  { day: 5, items: [{ type: 2, name: '钻石', num: 100 }, { type: 23, name: 'D级证书', num: 1, worthLv: 3 }] },
  { day: 6, items: [{ type: 2, name: '钻石', num: 110 }, { type: 15, name: '名师指点', num: 1 }] },
  { day: 7, items: [{ type: 2, name: '钻石', num: 150 }, { type: 23, name: 'C级证书', num: 1, worthLv: 4 }] },
];

// 体力任务配置
const ENERGY_TASKS = [
  { index: 0, need: 1, drop: [{ type: 1, name: '金币', num: 10000 }] },
  { index: 1, need: 3, drop: [{ type: 2, name: '钻石', num: 50 }] },
  { index: 2, need: 5, drop: [{ type: 2, name: '钻石', num: 100 }] },
];

// 获取或创建玩家活动状态
async function getActivityState(userId) {
  const rows = await db_get('activity_state', { userId });
  if (rows[0]) return rows[0];
  const initial = {
    userId,
    signDays: 0,
    signClaimed: [],
    lastSignDate: '',
    drawTimes: {},
    claimedRewards: [],
    purchases: {},
    energyTasksClaimed: [],
    dianQiuScore: 0,
    dianQiuPlayed: 0,
  };
  await db_upsert('activity_state', { userId }, initial);
  return initial;
}

// 只写本档实际奖励。旧库存损坏时保留原记录和当天领取机会。
async function grantSignIn(userId, items) {
  const [p] = await db_get('players',{userId});
  if (!p) return false;
  const patch = {};
  for (const item of items) {
    if (item.type === 23) {
      let raw = p.certs ?? {};
      if (typeof raw === 'string') {
        try { raw = JSON.parse(raw); } catch { return false; }
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
      const n = unsigned(raw[item.worthLv] ?? 0);
      if (n < 0 || !Number.isSafeInteger(n + item.num)) return false;
      patch.certs = JSON.stringify(addCertToInventory(raw,item.worthLv,item.num));
    } else {
      const key = item.type === 2 ? 'diam' : item.type === 15 ? 'freeSpecialTrain' : null;
      if (!key) return false;
      const n = unsigned(p[key] ?? 0);
      if (n < 0 || !Number.isSafeInteger(n + item.num)) return false;
      patch[key] = n + item.num;
    }
  }
  await db_upsert('players',{userId},patch);
  return true;
}

// 同一个参数可能同时出现在动作模板、HTTP paramN 和位置数组。缺失与冲突分开。
function unsigned(...fields) {
  const values = fields.filter(v => v !== undefined);
  if (!values.length) return undefined;
  const n = Number(values[0]);
  return Number.isSafeInteger(n) && n >= 0 && values.every(v => v === n || v === String(n)) ? n : -1;
}

function nextSignDay(state, today) {
  const count = unsigned(state.signDays ?? 0);
  const claimed = state.signClaimed ?? [];
  if (count < 0 || count >= SIGN_REWARDS.length || state.lastSignDate >= today ||
      !Array.isArray(claimed) || claimed.length !== count ||
      claimed.some((day,i) => unsigned(day) !== i + 1)) return 0;
  return count + 1;
}

function unavailable() {
  return { state: 0, data: { msg: '当前没有可核对的活动或领取记录，未扣款或发奖' } };
}

async function handle(action, params, userId, q) {
  q = q || {};

  // === activity@getList ===
  if (action === 'activity@getList') {
    const state = await getActivityState(userId);
    const today = new Date().toISOString().slice(0, 10);
    const activities = PERMANENT_ACTIVITIES.map(a => ({
      id: a.id,
      startTime: Date.now() - 86400000,
      hasTip: a.id === ACT_SIGN_IN && nextSignDay(state, today) > 0,
      leftTime: -1,
    }));
    return { state: 1, data: { activities } };
  }

  if (action === 'activity@getInfo' || action === 'activity@getReward' || action === 'activity@buy') {
    const id = unsigned(q.activityId, q.param1, params?.[0]);
    if (id === ACT_EXTREME) return { state: 0, data: { msg: '请从极限挑战入口查看进度，未发放奖励' } };
    if (!id || id < 0 || action === 'activity@buy') return unavailable();
    if (action === 'activity@getInfo') {
      if (id === 42) return require('./worldcup').historyPanel(userId);
      return { state: 1, data: _buildActivityInfo(id, await getActivityState(userId)) };
    }
    if (id !== ACT_SIGN_IN) return unavailable();
    const state = await getActivityState(userId);
    const today = new Date().toISOString().slice(0, 10);
    const day = nextSignDay(state, today);
    const supplied = unsigned(q.param, q.param2, params?.[1]);
    if (!day || (supplied !== undefined && supplied !== day)) {
      return { state: 0, data: { msg: '请按签到顺序领取，每天仅可领取一次' } };
    }
    const { items } = SIGN_REWARDS[day - 1];
    if (!await grantSignIn(userId, items)) return unavailable();
    await db_upsert('activity_state', { userId }, {
      signDays: day, signClaimed: [...(state.signClaimed ?? []), day], lastSignDate: today,
    });
    const { gold, diam, energy } = await getPlayerResources(userId);
    return { state: 1, data: { state: 1, rewards: items, drop: items, gold, diam, energy } };
  }

  // 这些旧活动没有服务端发放凭据。不能把缺参数、重复回调或任意礼包号当成资格。
  if (action === 'activity@getJJScoreReward' || action === 'activity@buyFund' ||
      action === 'activity@buyRenQiang' || action === 'activity@makeDream' ||
      action === 'activity@startYQCMGame' || action === 'activity@updateYQCMResult' ||
      action === 'activity@getYQCMFullReward' || action === 'activity@receiveBonus' ||
      action === 'activity@exchangeMidAutumnItem' || action === 'activity@getInviteReward' ||
      action === 'activity@getInviteFinalReward' || action === 'activity@startDianQiuGame' ||
      action === 'activity@startDianQiuGameAgain' || action === 'activity@updateDianQiuResult' ||
      action === 'activity@updateCoachResult') return unavailable();

  // === activity@refresh ===
  if (action === 'activity@refresh') {
    return { state: 1, data: { recmdList: [] } };
  }

  // === 红包系列 ===
  if (action === 'activity@sendBonus') {
    return { state: 1, data: { state: 1, bonusId: 'bonus_' + Date.now() } };
  }
  if (action === 'activity@getBonusHistoryInfo') {
    return { state: 1, data: { history: [] } };
  }
  if (action === 'activity@getBonusRank') {
    return { state: 1, data: { rankList: [] } };
  }

  // === 春节系列 ===
  if (action === 'activity@wish') {
    return { state: 1, data: { state: 1 } };
  }
  if (action === 'activity@sendSpringBonus') {
    return { state: 1, data: { state: 1 } };
  }
  if (action === 'activity@reject') {
    return { state: 1, data: { state: 1 } };
  }
  if (action === 'activity@getWishesInfo') {
    return { state: 1, data: { wishes: [] } };
  }

  // === 点球挑战系列 ===
  if (action === 'activity@getDianQiuRank') {
    const rows = await db_get('activity_state', {});
    const sorted = rows
      .filter(r => r.dianQiuScore > 0)
      .sort((a, b) => b.dianQiuScore - a.dianQiuScore)
      .slice(0, 20)
      .map((r, i) => ({ rank: i + 1, userId: r.userId, score: r.dianQiuScore }));
    return { state: 1, data: { rankList: sorted } };
  }

  // === 答题系列 ===
  if (action === 'activity@answerQuestion') {
    const answer = parseInt(q.answer || q.param1 || '0');
    const questionOrder = parseInt(q.questionOrder || q.param2 || '0');
    // 随机判定对错，70% 概率答对
    const isCorrect = Math.random() < 0.7;
    return { state: 1, data: { questionState: isCorrect ? 1 : 0, result: isCorrect ? answer : (answer % 3) + 1 } };
  }
  if (action === 'activity@signUpAnswer') {
    return { state: 1, data: { state: 1 } };
  }

  // === 教练比赛 ===
  if (action === 'activity@coachPlayGame') {
    const data = await buildPvEMatchData(userId);
    return { state: 1, data };
  }
  // f6acafa4 两种转盘提交的是命中位置和总格数。旧 6 号许愿记录不是抽奖凭证。
  if (action === 'activity@drawPrize' || action === 'activity@drawPrizeV2') return unavailable();
  if (action === 'activity@getDrawPrizeInfo') {
    const state = await getActivityState(userId);
    const used = Math.max(0,unsigned(state.drawTimes?.[ACT_XY] ?? 0));
    return { state: 1, data: { drawInfo: { freeTimes: 0, totalDraw: used } } };
  }

  // === 中秋商店 ===
  if (action === 'activity@getMidAutumnShopInfo') {
    return { state: 1, data: { shopItems: [
      { id: 1, name: '金币包', cost: 100, reward: [{ type: 1, name: '金币', num: 50000 }] },
      { id: 2, name: '体力包', cost: 200, reward: [{ type: 3, name: '体力', num: 100 }] },
    ] } };
  }
  return null;
}

// === 内部函数 ===

function _buildActivityInfo(activityId, state) {
  // 客户端把 leftTime 当秒数换算成「剩余时间: N天」，-1 会直接显示 -1天
  const base = { leftTime: 7 * 86400 * 1000, activityId, preActivity: -1, nextActivity: -1 };

  switch (activityId) {
    case ACT_SIGN_IN: {
      // 客户端 SignInLayer.handlerSignInfo 读的是 **data 顶层** 的 rewards / signTimes / rewardState：
      //   rewards[i] = { reward:[drop...], pic:<VIP 字串>, type:<footer 样式> }
      // signTimes = 已签到天数，rewardState = 1 表示「今天还能领」
      const claimed = Array.isArray(state.signClaimed) ? state.signClaimed.map(day => unsigned(day)) : [];
      const today = new Date().toISOString().slice(0, 10);
      const signTimes = Math.max(0, unsigned(state.signDays ?? 0));
      return {
        ...base,
        signTimes,
        rewardState: nextSignDay(state, today) ? 1 : 0,
        rewards: SIGN_REWARDS.map((r, i) => ({
          reward: r.items.map(it => Object.assign({ pic: 'diam.png', quality: 1 }, it)),
          pic: '',
          type: 0,
          state: claimed.includes(i + 1) ? 1 : 0,
        })),
      };
    }
    case ACT_TL: {
      const claimed = state.energyTasksClaimed || [];
      return {
        ...base,
        nextActivity: -1,
        tasks: ENERGY_TASKS.map(t => ({
          index: t.index,
          state: claimed.includes(t.index) ? 1 : 0,
          curr: 0,
          need: t.need,
          drop: t.drop,
        })),
      };
    }
    // 71fee2a4 的已结束面板。7363e30e 上报每脚结果，并非累计积分。
    case ACT_DQTZS:
      return { ...base, leftTime: 0, zoneId: -1, rewardList: [],
        totalUseTimes: state.dianQiuPlayed ?? 0, totalScore: state.dianQiuScore ?? 0,
        leftTimes: 0, scoreTimes: 0, length: 0, nextTarget: 0 };
    case ACT_CZ: {
      // 球员成长计划走客户端 CampaignCZLayer：读 **data 顶层 reward** 数组，
      // 每项 { id, state(0 进行中/1 可领/2 已领), intro, currNum, needNum, drop.num }
      // 领奖走 activity@getReward&activityId=4&param=<id>
      const claimed = state.claimedRewards || [];
      const goals = [10, 20, 30, 40, 50];
      return {
        ...base,
        reward: goals.map((need, i) => ({
          id: i + 1,
          state: claimed.includes(activityId + '_' + (i + 1)) ? 2 : 0,
          intro: '强化球员到 ' + need + ' 级',
          currNum: 0,
          needNum: need,
          drop: { type: 2, name: '钻石', num: 100 * (i + 1), pic: 'diam.png', quality: 1 },
        })),
      };
    }
    case ACT_SC:
    case ACT_JDJJ:
    case ACT_XY:
    case ACT_DL:
    case ACT_VIP: {
      const purchases = state.purchases || {};
      // 客户端 GeneralActivityLayer 走 createList(data.tasks)：每个 task 需要
      // index / title / state(0 未领 1 可领 2 已领) / curr / need / drop[1]，缺 tasks 会 pairs(nil) 崩
      const _claimed = state.claimedRewards || [];
      const _genTasks = [
        { index: 1, title: '累计登录 1 天', curr: 1, need: 1, drop: [{ type: 2, name: '钻石', num: 100, pic: 'diam.png', quality: 1 }] },
        { index: 2, title: '完成 1 场比赛', curr: 1, need: 1, drop: [{ type: 1, name: '金币', num: 5000, pic: 'gold.png', quality: 1 }] },
        { index: 3, title: '签约 1 名球员', curr: 1, need: 1, drop: [{ type: 2, name: '钻石', num: 150, pic: 'diam.png', quality: 1 }] },
      ].map(task => Object.assign({}, task, {
        state: _claimed.includes(activityId + '_' + task.index) ? 2 : 0,
      }));
      return {
        ...base,
        tasks: _genTasks,
        activity: [{
          reward: _genericRewards(state),
          state: 0,
          buytimes: purchases[activityId] || 0,
          packageCost: 68,
          reward1: _genericRewards(state),
          reward2: _genericRewards(state),
          buyId: 0,
        }],
      };
    }
    default:
      return {
        ...base,
        activity: [{
          reward: _genericRewards(state),
          state: 0,
          buytimes: (state.purchases || {})[activityId] || 0,
        }],
      };
  }
}

function _genericRewards(state) {
  return [
    { state: 0, item: [{ type: 1, name: '金币', num: 50000 }] },
    { state: 0, item: [{ type: 2, name: '钻石', num: 100 }] },
    { state: 0, item: [{ type: 3, name: '体力', num: 50 }] },
  ];
}

module.exports = { handle };
