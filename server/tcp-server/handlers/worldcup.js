'use strict';
// worldCup@ — 世界杯系统（带 DB 持久化）
const { db_get, db_upsert } = require('../db');

// 可选球队
const TEAMS = [
  { teamId: 1, name: '巴西', pic: 'team_1' },
  { teamId: 2, name: '德国', pic: 'team_2' },
  { teamId: 3, name: '阿根廷', pic: 'team_3' },
  { teamId: 4, name: '法国', pic: 'team_4' },
  { teamId: 5, name: '西班牙', pic: 'team_5' },
  { teamId: 6, name: '意大利', pic: 'team_6' },
  { teamId: 7, name: '英格兰', pic: 'team_7' },
  { teamId: 8, name: '荷兰', pic: 'team_8' },
];

const TEAM_MAP = {};
for (const t of TEAMS) TEAM_MAP[t.teamId] = t;

// 获取或创建世界杯状态
async function getWcState(userId) {
  const rows = await db_get('worldcup_state', { userId });
  if (rows[0]) return rows[0];
  const initial = {
    userId,
    teamId: 0,
    score: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    round: 0,
    groupRank: 0,
    groupUpgraded: false,
    groupRankRewardClaimed: false,
    matchHistory: [],
  };
  await db_upsert('worldcup_state', { userId }, initial);
  return initial;
}

async function handle(action, params, userId, q) {
  q = q || {};

  // ---- worldCup@getTeamsInfo ----
  if (action === 'worldCup@getTeamsInfo') {
    const state = await getWcState(userId);
    // 原包 12a9b638 要求已选时有 myTeam。没有服务端排期时走等待页，历史独立展示。
    const team = Object.hasOwn(TEAM_MAP,state.teamId) ? TEAM_MAP[state.teamId] : null;
    const hasTeam = !!team?.teamId;
    return {
      state: 1,
      data: {
        chooseTeamState: hasTeam ? 1 : 0,
        leftTime: hasTeam ? 86400 : 0,
        resetCost: 0,
        worldCupScore: state.score || 0,
        myTeam: hasTeam ? { ...team, state: 4 } : null,
        groupUpgrageState: 0,
        groupRankRewardState: 0,
        history: Array.isArray(state.matchHistory) ? state.matchHistory : [],
        chinaGroupUpgradeState: 0,
        rankDrop: [],
        teams: hasTeam ? [] : TEAMS,
      },
    };
  }

  // ---- worldCup@chooseTeam ----
  if (action === 'worldCup@chooseTeam') {
    const ids = [q.teamId, q.param1, params[0]].filter(v => v !== undefined);
    const kinds = [q.type, q.param2, params[1]].filter(v => v !== undefined);
    const teamId = Number(ids[0]), difficulty = Number(kinds[0]);
    const matches = (v,n) => v === n || v === String(n);
    if (!Object.hasOwn(TEAM_MAP,teamId) || ids.some(v => !matches(v, teamId)) ||
        ![1,2,3,4,5].includes(difficulty) || kinds.some(v => !matches(v, difficulty))) {
      return { state: 0, data: { msg: '请核对球队和难度' } };
    }
    const state = await getWcState(userId);
    if (state.teamId || state.round || state.score || state.matchHistory?.length ||
        state.groupUpgraded || state.groupRankRewardClaimed || state.wins || state.losses || state.draws) {
      return { state: 0, data: { msg: '已有世界杯记录，无法重新选择' } };
    }
    state.teamId = teamId;
    state.difficulty = difficulty;
    await db_upsert('worldcup_state', { userId }, state);
    return { state: 1, data: { state: 1 } };
  }

  // ---- worldCup@getDynamic ----
  if (action === 'worldCup@getDynamic') {
    const rows = await db_get('worldcup_state', {});
    const dynamics = rows
      .filter(r => r.matchHistory && r.matchHistory.length > 0)
      .slice(-10)
      .reverse()
      .map(r => ({
        userId: r.userId,
        teamId: r.teamId,
        score: r.score,
        msg: `积分 ${r.score}`,
      }));
    return { state: 1, data: { dynamic: dynamics } };
  }

  // ---- worldCup@getMatchSchedule ----
  if (action === 'worldCup@getMatchSchedule') {
    return { state: 1, data: { schedules: [] } };
  }

  // ---- worldCup@getRankInfo ----
  if (action === 'worldCup@getRankInfo') {
    const rows = await db_get('worldcup_state', {});
    const sorted = rows
      .filter(r => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 50)
      .map((r, i) => ({
        rank: i + 1,
        userId: r.userId,
        teamId: r.teamId,
        teamName: (TEAM_MAP[r.teamId] || {}).name || '未知',
        score: r.score,
        wins: r.wins || 0,
      }));
    return { state: 1, data: { rankList: sorted, shootRank: [], assistRank: [], defRank: [], interceptRank: [], keepRank: [] } };
  }

  // 10cec43f 的结果为 matchId + result，不能从场号推导比分。
  // 2018 年 010 公告依赖真实比赛日，存档只有旧成绩，不能证明下一场、重选或领奖资格。
  if (action === 'worldCup@resetTeam' || action === 'worldCup@fight' ||
      action === 'worldCup@updateFightResult' || action === 'worldCup@markGame' ||
      action === 'worldCup@upgradeInGroup' || action === 'worldCup@getGroupRankReward') {
    return { state: 0, data: { msg: '当前没有可核对的世界杯赛程，历史记录已保留' } };
  }

  // ---- worldCup@getGroupRankInfo ----
  if (action === 'worldCup@getGroupRankInfo') {
    const rows = await db_get('worldcup_state', {});
    const sorted = rows
      .filter(r => r.teamId > 0 && r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 20)
      .map((r, i) => ({
        rank: i + 1,
        userId: r.userId,
        teamId: r.teamId,
        score: r.score,
        wins: r.wins || 0,
        draws: r.draws || 0,
        losses: r.losses || 0,
      }));
    return { state: 1, data: { groupRank: sorted, rankInfo: [] } };
  }

  // ---- worldCup@getWorldCupRule ----
  if (action === 'worldCup@getWorldCupRule') {
    return { state: 1, data: { rule: '世界杯随当年的实际赛程开放。当前仅可查看记录，暂不开放正式比赛、重选和领奖。' } };
  }

  return null;
}

// 4596fabf 的 42 是历史活动共用入口。只读已存选择，不向活动页添加新赛季。
async function historyPanel(userId) {
  const [state] = await db_get('worldcup_state',{userId});
  if (!state || !Object.hasOwn(TEAM_MAP,state.teamId)) {
    return {state:0,data:{msg:'暂无可查看的历史选队记录'}};
  }
  const {data} = await handle('worldCup@getTeamsInfo',[],userId,{});
  return {state:1,data:{...data,activityId:42,preActivity:-1,nextActivity:-1,noData:true}};
}

module.exports = { handle, historyPanel };
