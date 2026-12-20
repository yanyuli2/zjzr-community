'use strict';
// ============================================================
// arena-shared.js — 排位赛（arena@）对手/状态的共享数据源
//
// 为什么要拆出来：备战页 `formation@getFormation`（handlers/game.js）在排位赛模式下
// 收到的 args 就是 `arenaId`（客户端 441ec2bc:861-862 `getFightArgs` →
// `string.format("%s", slot0.prepareInfo.arena)`，而 prepareInfo.arena 来自
// 3114aa53:208 `arena = slot1.arenaId`），必须能反查出这个对手的队名/队徽/排名。
// handlers/ 之间不允许互相 require（CLAUDE.md「Handler 规则」），所以把
// arena 的对手池与状态放进共享模块，arena.js 与 game.js 都只依赖它。
//
// 客户端消费字段（排位赛对手条目）：
//   3114aa53:106-166 RankingFightLayer.setupOpponent
//     rank / vip / teamName / strength / badge / lv / clubBadge / arenaId / rankReward / robZan
//   f9334742:36-97  RankingRankLayer.setupRankItem
//     rank / badge / vip / teamName / strength / lv / clubBadge / playerId
// ============================================================
const { normalizeBadge } = require('./badges');   // 本文件在 server/tcp-server/ 下，同级 ./badges（原写 ../badges 会解析到 server/badges → 全线 require 失败）

// ---- 排位赛对手名称池 ----
const ARENA_TEAM_NAMES = [
  '银河战舰', '梦之队', '红魔军团', '蓝月亮', '斑马军团',
  '红蓝之魂', '大黄蜂', '枪手之翼', '蓝军铁骑', '床单军团',
  '北方之星', '紫百合', '红狼战队', '黑红军团', '金丝雀',
  '白百合', '红军风暴', '蓝鹰之翼', '雄狮战队', '铁锤帮',
];

async function getArenaState(userId) {
  const saved = (await require('./db').db_get('arena_state', { userId }))[0];
  const st = saved ? structuredClone(saved) : {
    // 初始排名 800（榜尾新手区）。2026-10-31 用户「排位赛对手严重超标」：
    // 旧值 50 在 rankPower 绝对曲线上对应「准满级」对手（实测整队 1937 战力 vs
    // 新号 88 = 21.6×）。新号从榜尾打起，赢一场和附近排名互换、逐级爬升。
    rank: 800,
    score: 1000,
    fightTimes: 5,
    maxTimes: 5,
    buyFightTimes: 0,
    refreshTimes: 0,
    continueWin: 0,
    fightCD: 0,
    lastFightTime: 0,
    opponents: [],
    fightRecords: [],
  };
  const day = new Date().toDateString();
  if (st.day !== day) {
    st.day = day;
    st.fightTimes = st.maxTimes;
    st.buyFightTimes = 0;
    st.refreshTimes = 0;
  }
  return st;
}

// ---- 生成 AI 对手列表 ----
function generateOpponents(playerRank, playerLv, batch) {
  const count = 5;
  const opponents = [];
  const usedNames = new Set();

  for (let i = 0; i < count; i++) {
    // 对手排名在玩家附近分布
    const offset = (i - 2) * 3 + Math.floor(Math.random() * 5) - 2;
    const oppRank = Math.max(1, playerRank + offset);

    // 对手等级随排名递增
    const oppLv = Math.max(1, Math.min(50, Math.floor(playerLv * 0.8 + Math.random() * 10)));

    // 对手球队名
    let name;
    do {
      name = ARENA_TEAM_NAMES[Math.floor(Math.random() * ARENA_TEAM_NAMES.length)];
    } while (usedNames.has(name) && usedNames.size < ARENA_TEAM_NAMES.length);
    usedNames.add(name);

    // 对手战力：与实际出战阵容同口径（opponent-model.rankPower × 11），
    // 2026-10-31 修：旧显示公式（3000+(100-rank)*50）与真实成员强度完全脱节，
    // 新手区也显示几千战力 →「对手数据严重超标」的观感来源。
    const _per = require('./opponent-model').rankPower(oppRank);
    const strength = Math.max(200, Math.round(_per * 11 * (0.95 + Math.random() * 0.1)));

    // 奖励
    const rankReward = oppRank < playerRank ? 5 + Math.floor(Math.random() * 10) : 3 + Math.floor(Math.random() * 5);
    const energyReward = 5 + Math.floor(Math.random() * 10);

    const oppId = 'arena_bot_' + oppRank + '_' + (batch ?? Date.now()) + '_' + i;
    opponents.push({
      // 客户端挑战时读的是 opponent.arenaId（3114aa53:208 / a1ceff6f:142），
      // 缺这个字段 prepareInfo.arena 就是 nil，arena@fight 就变成无参调用
      arenaId: oppId,
      kfPlayerId: oppId,
      playerId: oppId,
      rank: oppRank,
      vip: Math.floor(Math.random() * 6),
      teamName: name,
      strength: strength,
      teamWorth: strength,
      // 队徽：token 必须命中 1.apk 的 badge/icon_julebu_<token>.png（见 badges.js 头注），
      // 旧实现 `String(1 + rand(18))` 只有 '1' 有图，其余全渲染成通用 FC 徽章。
      badge: normalizeBadge(null, 'arena:' + oppId + ':' + name),
      lv: oppLv,
      serverName: '本地服',
      // clubBadge：客户端 3114aa53:119 / f9334742:47 是 `if slot2.clubBadge ~= nil then 显示公会徽章`，
      // 传 null 在 Lua 侧可能是 cjson.null（非 nil）→ 走进 getBadge(垃圾值) 拼出不存在的路径。
      // 这里直接不带该字段（undefined 会被 JSON.stringify 丢掉）→ 客户端隐藏公会徽章。
      continueWin: Math.floor(Math.random() * 5),
      rankReward: rankReward,
      energyReward: energyReward,
      winUpgradeReward: Math.random() > 0.5 ? 1 : 0,
    });
  }

  // 按排名排序
  opponents.sort((a, b) => a.rank - b.rank);
  return opponents;
}

/** 按 arenaId 反查当前对手（备战页 formation@getFormation 排位赛模式用） */
async function findOpponentByArenaId(userId, arenaId) {
  if (!arenaId) return null;
  const st = await getArenaState(userId);
  if (st.opponents && st.opponents.length > 0) {
    const hit = st.opponents.find(o => String(o.arenaId) === String(arenaId) || String(o.playerId) === String(arenaId));
    if (hit) return hit;
  }
  // 对手列表被刷新过 / 进程重启后内存态丢失：从 arenaId 里还原排名（arenaId 形如 arena_bot_<rank>_<ts>_<i>）
  const m = String(arenaId).match(/^arena_bot_(\d+)_/);
  if (m) {
    return {
      arenaId: String(arenaId),
      playerId: String(arenaId),
      kfPlayerId: String(arenaId),
      rank: parseInt(m[1], 10) || 800,
      teamName: ARENA_TEAM_NAMES[(parseInt(m[1], 10) || 0) % ARENA_TEAM_NAMES.length],
      badge: normalizeBadge(null, 'arena:' + arenaId),
      lv: 30,
      strength: Math.max(200, Math.round((require('./opponent-model').rankPower(parseInt(m[1], 10) || 800)) * 11)),
    };
  }
  return null;
}

// 07f29920 的按钮 tag 和 Lua 索引必须是同一个正整数。只投影当前名单，
// 旧对手的本服字符串和跨服历史不原地改写。已有整数优先，冲突在同批内避让。
function crossOpponents(rows = []) {
  const ids = new Set();
  const reserved = rows.map(o => {
    const key = String(o.kfPlayerId);
    const id = Number(key);
    if (!/^[1-9]\d*$/.test(key) || id > 0x7fffffff || ids.has(id)) return 0;
    ids.add(id);
    return id;
  });
  return rows.map((o,i) => {
    let id = reserved[i];
    if (!id) {
      const key = String(o.kfPlayerId || o.arenaId || o.playerId);
      id = require('node:crypto').createHash('sha256').update(key).digest().readUInt32BE(0) & 0x7fffffff;
      while (!id || ids.has(id)) id = (id+1) & 0x7fffffff;
      ids.add(id);
    }
    // 07f29920:168–196 有值才显示。跨服单场只结算教练书与实战经验。
    const { energyReward, ...opponent } = o;
    return {...opponent, kfPlayerId:id, arenaId:id};
  });
}

// 本服每次刷新都可能换掉同名次的对手，按本轮完整编号查找。
function listedOpponent(rows, id) {
  if (!Array.isArray(rows) || !id) return null;
  const matches = rows.filter(row => row && String(row.arenaId || row.playerId) === String(id));
  return matches.length === 1 ? matches[0] : null;
}

function crossOpponent(rows, value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return;
  const id = String(value);
  const list = crossOpponents(rows);
  const found = list.find(o => String(o.kfPlayerId) === id);
  if (found) return found;
  // 旧客户端仍可能从本服页面携带原串，必须是本批真实对手。
  if (!/^arena_bot_/.test(id)) return;
  const legacy = rows.filter(o => o.kfPlayerId === id);
  if (legacy.length === 1) return legacy[0];
}

module.exports = {
  crossOpponents, crossOpponent, listedOpponent,
  ARENA_TEAM_NAMES,
  getArenaState,
  generateOpponents,
  findOpponentByArenaId,
};
