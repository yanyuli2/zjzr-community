'use strict';
// ============================================================
// rank handler — 排行榜系统
// ============================================================
const { db_get } = require('../db');

const PAGE_SIZE = 20;

/**
 * 通用排行榜构建：从 players collection 取数据，按指定字段降序排列，
 * 返回当前页的 rankInfo 数组。
 */
async function _buildRankList(field, page, userId) {
  const players = await db_get('players', {});
  players.sort((a, b) => (b[field] || 0) - (a[field] || 0));

  const start = (page - 1) * PAGE_SIZE;
  const slice = players.slice(start, start + PAGE_SIZE);

  const rankInfo = slice.map((p, i) => ({
    rank: start + i + 1,
    name: p.name || '',
    pic: p.pic || 0,
    points: p[field] || 0,
    // 客户端 LegendRankingLayer 会对 leagueLv 做算术（联赛徽章等级），缺了直接
    // "attempt to perform arithmetic on field 'leagueLv' (a nil value)" → 整个排行榜空白
    leagueLv: p.leagueLv || 1,
    lv: p.level || 1,
    vip: p.vip || 0,
    badge: p.badge || '',
    teamName: p.name || '',
    isSelf: String(p.userId) === String(userId),
  }));

  return rankInfo;
}

async function handle(action, params, userId, q) {
  q = q || {};
  const page = parseInt(q.page, 10) || 1;

  // ---- 联赛排行 ----
  if (action === 'rank@getLeagueRank') {
    // 799af74c 从 0 开始发页号，用 page + 1 < maxPage 判断下一页。
    const raw = q.page ?? q.param1 ?? params[0] ?? 0;
    const leaguePage = Number(raw);
    if (!(typeof raw === 'string' && /^\d+$/.test(raw) || typeof raw === 'number') ||
        !Number.isSafeInteger(leaguePage) || leaguePage < 0)
      return { state: 0, data: { msg:'联赛页码无效' } };
    const start = leaguePage * PAGE_SIZE;
    // 排行榜里的「胜/平/负、进/失球」来自 league_progress（不是 players 文档），
    // 这里按 userId 合并两份数据；缺的字段一律补 0，否则客户端会显示 nil
    const playersAll = await db_get('players', {});
    const progresses = await db_get('league_progress', {});
    const progByUser = {};
    progresses.forEach(lp => { progByUser[String(lp.userId)] = lp; });
    const all = playersAll.map(p => {
      const lp = progByUser[String(p.userId)] || {};
      return Object.assign({}, p, {
        _wins: lp.wins || 0,
        _draws: lp.draws || 0,
        _losses: lp.losses || 0,
        _goals: lp.goals || 0,
        _fumbles: lp.fumbles || 0,
        leagueScore: lp.points || p.leagueScore || 0,
      });
    });
    all.sort((a, b) => (b.leagueScore || 0) - (a.leagueScore || 0));
    // 799af74c:648、1056 用 id 组装查看阵容请求，不是名次或球队名字。
    const teamId = p => /^[1-9]\d*$/.test(p.userId) && Number.isSafeInteger(Number(p.userId)) ? Number(p.userId) : 0;
    const rankInfo = all.slice(start, start + PAGE_SIZE).map((p, i) => ({
      id: teamId(p),
      rank: start + i + 1,
      name: p.name || '',
      pic: p.pic || 0,
      points: p.leagueScore || 0,
      leagueLv: p.leagueLv || 1,
      lv: p.level || 1,
      vip: p.vip || 0,
      badge: p.badge || '',
      teamName: p.name || '',
      wins: p._wins || 0,
      evens: p._draws || 0,
      fails: p._losses || 0,
      goals: p._goals || 0,
      fumbles: p._fumbles || 0,
      isSelf: String(p.userId) === String(userId),
    }));
    const maxRank = all.length;
    const maxPage = Math.max(1, Math.ceil(maxRank / PAGE_SIZE));
    // 客户端 LegendRankingLayer 用 data.maxRank 控制循环次数（缺了就一行都不渲染，只剩模板行），
    // 还会读 page/maxPage/myRankInfo 做翻页和「我的排名」条
    const selfIdx = all.findIndex(x => String(x.userId) === String(userId));
    const myRankInfo = selfIdx >= 0 ? {
      id: teamId(all[selfIdx]),
      rank: selfIdx + 1,
      name: all[selfIdx].name || '',
      pic: all[selfIdx].pic || 0,
      points: all[selfIdx].leagueScore || 0,
      wins: all[selfIdx]._wins || 0,
      evens: all[selfIdx]._draws || 0,
      fails: all[selfIdx]._losses || 0,
      goals: all[selfIdx]._goals || 0,
      fumbles: all[selfIdx]._fumbles || 0,
      leagueLv: all[selfIdx].leagueLv || 1,
      lv: all[selfIdx].level || 1,
      vip: all[selfIdx].vip || 0,
      isSelf: true,
    } : null;
    return { state: 1, data: { rankInfo, page: leaguePage, maxPage, maxRank, myRankInfo } };
  }

  // ---- 跨服实力排行 ----
  if (action === 'rank@getKFRank') {
    const rankInfo = await _buildRankList('ability', page, userId);
    return { state: 1, data: { rankInfo } };
  }

  // ---- 跨服 PVP 排行 ----
  if (action === 'rank@getKFPvpRank') {
    const rankInfo = await _buildRankList('pvpScore', page, userId);
    return { state: 1, data: { rankInfo } };
  }

  // ---- 跨服联赛排行 ----
  if (action === 'rank@getKfLeagueRank') {
    const rankInfo = await _buildRankList('leagueScore', page, userId);
    return { state: 1, data: { rankInfo } };
  }

  // ---- 冠军杯排行 ----
  if (action === 'rank@getChampioncupRank') {
    const rankInfo = await _buildRankList('ability', page, userId);
    return { state: 1, data: { rankInfo } };
  }

  // ---- 公会排行 / 公会挑战列表（客户端 actions.unionsClubRank → rank@getClubRank）----
  //   UnionsChallengeController.handlerInfo（1b4f32d5:26-38）读：
  //     maxPage / page / clubs / chellengeTimes / maxChallengeTimes / buyCost / challengeCD
  //   UnionsChallenge.setupUnionItem（5612cae6:61）每个 club 读：rank / pic(徽章) / name / honor / mergeState
  if (action === 'rank@getClubRank') {
    // Actions.lua:1526-1529  unionsClubRank = { "rank@getClubRank", "page=%s" } → 参数名是 page
    const page = Number(q.page ?? q.param1 ?? params[0] ?? 0);
    if (!Number.isSafeInteger(page) || page < 0) return { state: 0, data: { msg:'公会页码无效' } };
    const all = await require('./club').clubStandings();
    const clubs = all.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    // 挑战次数/购买价必须和 club@getClubInfo / club@buyChallengeTimes 同源（见 ../club-shared.js）：
    //   1b4f32d5:32-35 读 chellengeTimes / maxChallengeTimes / buyCost / challengeCD
    //   5612cae6:228,239 显示「挑战(%s/%s)」；:368-369 次数用完时用 buyCost 弹购买框
    //   若这里写死 3 而 club@getClubInfo 给 0，就会出现「面板显示 3 次、点进去提示没有挑战次数」
    const cs = require('../club-shared');
    return {
      state: 1,
      data: {
        page,
        maxPage: Math.max(1, Math.ceil(all.length / PAGE_SIZE)),
        clubs,
        chellengeTimes: await cs.getChallengeTimes(userId),
        maxChallengeTimes: cs.MAX_CHALLENGE_TIMES,
        buyCost: cs.CHALLENGE_BUY_COST,
        challengeCD: 0,
      },
    };
  }

  // ---- 竞猜排行 ----
  if (action === 'rank@getQuizRank') {
    const quizPlayers = await db_get('quiz_state', {});
    quizPlayers.sort((a, b) => ((b.points1 || 0) + (b.points2 || 0)) - ((a.points1 || 0) + (a.points2 || 0)));

    const maxRank = quizPlayers.length;
    const maxPage = Math.max(1, Math.ceil(maxRank / PAGE_SIZE));
    const start = (page - 1) * PAGE_SIZE;
    const slice = quizPlayers.slice(start, start + PAGE_SIZE);

    const players = slice.map((p, i) => ({
      rank: start + i + 1,
      name: p.name || '',
      pic: p.pic || 0,
      points: (p.points1 || 0) + (p.points2 || 0),
      isSelf: String(p.userId) === String(userId),
    }));

    return { state: 1, data: { page, maxPage, maxRank, players } };
  }

  return null;
}

module.exports = { handle };
