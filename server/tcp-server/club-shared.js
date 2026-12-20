'use strict';
// ============================================================
// 公会挑战次数 / 购买价 —— 共享逻辑
//
// 为什么要单独一个模块：同一个「挑战次数」有三个下发点，同一个「购买价」有两个下发点，
// 以前散在 handlers/club.js 和 handlers/rank.js 里各写一份常量，结果
//   * rank@getClubRank  显示「挑战(3/3)」、buyCost=100
//   * club@getClubInfo  显示 challengeTimes=0（写死）→ 客户端 66667e03:60
//     `if gmgr.user.challengeTimes <= 0 then showTip("unions.tip.cannotfight")` 直接拦住挑战入口
//   * club@buyChallengeTimes 实扣 50 钻，但客户端弹窗显示的是 100 钻
// 三处必须同源，否则「面板能点、比赛进不去」「显示一个价、扣另一个价」。
//
// 客户端依据（decompiled_1apk/hash）：
//   66667e03:36-37,60-63   gmgr.user.challengeTimes / challengeCD 来自 club@getClubInfo 的
//                          data.challengeTimes / data.challengeCD；<=0 提示「unions.tip.cannotfight」
//   70755db0:28-29,104-106 同上（另一处公会详情入口）
//   1b4f32d5:32-35         rank@getClubRank 的 data.chellengeTimes / maxChallengeTimes /
//                          buyCost / challengeCD（注意客户端拼写就是 chellengeTimes）
//   5612cae6:228,239       显示 langMgr:get("unions.title.fight1", chellengeTimes, maxChallengeTimes)
//                          =「挑战(%s/%s)」
//   5612cae6:363,368-369   次数用完 → 弹「unions.tip.challenge」(buyCost) 购买确认 →
//                          actions.unionsChellengeBuy；回调读 data.currTimes 写回 chellengeTimes
//   5612cae6:216-220       slot2.isSelf（打自己公会成员）时 needTip=false，客户端不检查次数
// ============================================================
const { db_get, db_upsert } = require('./db');

// 每日免费挑战次数。客户端只做「挑战(%s/%s)」展示，1/3/4.4 APK 语料里查不到原值 → TODO_VERIFY
const MAX_CHALLENGE_TIMES = 3; // TODO_VERIFY

// 购买一次挑战次数的钻石价。客户端弹窗显示的是 rank@getClubRank 下发的 buyCost
// （5612cae6:369 → langMgr:get("unions.tip.challenge", controller.buyCost)，
//  lang a1a602dd:1079「挑战次数已用完,购买一次需花费 <res_icon_2> %s」，res_icon_2 = 钻石图标）。
// 真实原值语料里查不到 → TODO_VERIFY；但「显示价」和「实扣价」必须是同一个常量。
const CHALLENGE_BUY_COST = 100; // TODO_VERIFY

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

// 挑战次数状态：{ userId, date, used, bought }
// used   = 今日已用掉的免费次数
// bought = 今日已购买的次数（每次购买 +1 上限）
async function getChallengeState(userId) {
  const uid = String(userId);
  const rows = await db_get('club_challenge', { userId: uid });
  let st = rows[0];
  const today = todayStr();
  if (!st) {
    st = { userId: uid, date: today, used: 0, bought: 0 };
    await db_upsert('club_challenge', { userId: uid }, st);
    return st;
  }
  if (st.date !== today) {
    st.date = today;
    st.used = 0;
    st.bought = 0;
    await db_upsert('club_challenge', { userId: uid }, st);
  }
  return st;
}

// 剩余可挑战次数 = 免费上限 + 已购买 - 已用
async function getChallengeTimes(userId) {
  const st = await getChallengeState(userId);
  return Math.max(0, MAX_CHALLENGE_TIMES + (st.bought || 0) - (st.used || 0));
}

// 发起一次挑战，扣一次。返回 { ok, left }
async function consumeChallenge(userId) {
  const st = await getChallengeState(userId);
  const left = Math.max(0, MAX_CHALLENGE_TIMES + (st.bought || 0) - (st.used || 0));
  if (left <= 0) return { ok: false, left: 0 };
  st.used = (st.used || 0) + 1;
  await db_upsert('club_challenge', { userId: String(userId) }, st);
  return { ok: true, left: left - 1 };
}

// 购买一次挑战次数。返回新的剩余次数（客户端 5612cae6:357 直接把 data.currTimes 当 chellengeTimes 用）
async function buyChallenge(userId) {
  const st = await getChallengeState(userId);
  st.bought = (st.bought || 0) + 1;
  await db_upsert('club_challenge', { userId: String(userId) }, st);
  return Math.max(0, MAX_CHALLENGE_TIMES + st.bought - (st.used || 0));
}

module.exports = {
  MAX_CHALLENGE_TIMES,
  CHALLENGE_BUY_COST,
  getChallengeState,
  getChallengeTimes,
  consumeChallenge,
  buyChallenge,
};
