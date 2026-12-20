'use strict';
const { isHallKing } = require('../hall-roster');
// auth.js — user@login, user@createUser, player@getPlayerList
const { db_get, db_add, db_upsert, nextUserId, getMemberDB } = require('../db');
const { pickRecommandAdd, incomingJersey, getPlayerPic } = require('../game-data');
const { noteLogin } = require('../uid-resolve');

async function handle(action, params, userId, q) {
  q = q || {};

  // === user@login ===
  if (action === 'user@login') {
    const userName = String(q.userName || q.param1 || params[0] || 'guest');
    if (!/^[A-Za-z0-9_]{1,20}$/.test(userName)) return { state: 0, data: { msg: '存档名格式不符' } };

    // 查找已有用户
    const existing = await db_get('users', { username: userName });
    if (existing.length > 0) {
      const uid = existing[0]._id;
      noteLogin(uid);
      return { state: 1, data: { userId: uid, sessionId: 'sess_' + uid } };
    }

    // 新用户：只建 user，**不预建 player**
    // 客户端 LoginTestLayer.handlePlayerList 只有在 playerList 为空时才进入「创建角色 + 新手引导」：
    // 主席给 1000 万 → 填队名 → 主界面 → guideInfo=t1 开始 t1..t23 教程。
    // 之前登录时顺手 _initNewPlayer，playerList 非空 → 直接进主界面，新手教程永远不出现。
    const uid = String(nextUserId());
    await db_add('users', { _id: uid, username: userName });
    noteLogin(uid);
    return { state: 1, data: { userId: uid, sessionId: 'sess_' + uid } };
  }

  // === user@createUser ===
  if (action === 'user@createUser') {
    const userName = String(q.userName || q.param1 || params[0] || 'guest');
    if (!/^[A-Za-z0-9_]{1,20}$/.test(userName)) return { state: 0, data: { msg: '存档名格式不符' } };

    const existing = await db_get('users', { username: userName });
    if (existing.length > 0) {
      const uid = existing[0]._id;
      noteLogin(uid);
      return { state: 1, data: { userId: uid, sessionId: 'sess_' + uid } };
    }

    // 同上：注册只建 user，player 交给客户端的「创建角色」流程
    const uid = String(nextUserId());
    await db_add('users', { _id: uid, username: userName });
    noteLogin(uid);
    return { state: 1, data: { userId: uid, sessionId: 'sess_' + uid } };
  }

  // === player@createPlayer ===
  // 客户端「创建角色」：名字确定后发这里（Actions.playerSetTeamName），
  // 随后 selectPlayer → player@getPlayerInfo → 主界面 → 新手引导从 t1 开始。
  if (action === 'player@createPlayer') {
    const playerName = q.playerName || q.param1 || params[0] || '经理';
    const teamId = parseInt(q.teamId || q.param2 || params[1]) || 1;
    const uid = String(userId);

    // 检查是否已有 player
    const existing = await db_get('players', { userId: uid });
    if (existing.length > 0) {
      // 已有 → 更新名称和球队
      await db_upsert('players', { userId: uid }, { name: playerName, teamId });
      return { state: 1, data: { playerId: uid } };
    }

    // 没有 → 创建（guideStep 从这里开始，getPlayerInfo 会把 t1|No_Guide 回给客户端）
    await _initNewPlayer(uid, playerName);
    await db_upsert('players', { userId: uid }, { guideStep: 't1|No_Guide' });
    return { state: 1, data: { playerId: uid } };
  }

  // === player@getPlayerList ===
  if (action === 'player@getPlayerList') {
    const rows = await db_get('players', { userId: String(userId) });
    if (rows.length === 0) {
      // **不要**在这里自动建号：返回空列表，客户端才会走「创建角色 + 新手教程」
      return { state: 1, data: { playerList: [] } };
    }
    const list = rows.map(p => ({ playerId: p.userId || p._id }));
    return { state: 1, data: { playerList: list } };
  }

  return null;
}

// 新账号初始化：只发一套能打第 1 关的初始阵容（不再下发全部球员）
// 口径见 progression-config.STARTER_TEMPLATE 与 docs/progression-90day-design.md：
//   入门 1-3 天要靠「初始 11 人 + 强化 + 掉落」建立循环，开局给全卡池会直接摧毁成长曲线。
const STARTER_WANT = [
  { type: 0, n: 1, q: 1 }, { type: 0, n: 0, q: 2 },
  { type: 1, n: 4, q: 1 }, { type: 1, n: 0, q: 2 },
  { type: 2, n: 3, q: 1 }, { type: 2, n: 1, q: 2 },
  { type: 3, n: 1, q: 1 }, { type: 3, n: 0, q: 2 },
  { type: 4, n: 2, q: 1 }, { type: 4, n: 1, q: 2 },
];

function pickStarterRows(pool) {
  const { hashStr } = require('../progression-config');
  const byKey = new Map();
  for (const m of pool) {
    const k = m.type + '|' + m.quality;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(m);
  }
  // 按确定性哈希排序：同一批初始球员永远一样，且在卡池里分散分布
  for (const [k, arr] of byKey) {
    arr.sort((a, b) => (hashStr(String(a.memberId) + ':starter') - hashStr(String(b.memberId) + ':starter')) || (a.memberId - b.memberId));
  }
  const used = new Set();
  const picked = [];
  for (const w of STARTER_WANT) {
    const arr = byKey.get(w.type + '|' + w.q) || [];
    let added = 0;
    for (const cand of arr) {
      if (added >= w.n) break;
      if (!cand || used.has(cand.memberId)) continue;
      used.add(cand.memberId);
      picked.push(cand);
      added++;
    }
  }
  return picked;
}

async function _initNewPlayer(uid, name) {
  const ST = require('../progression-config').STARTER_TEMPLATE;

  // 1. 创建 player 记录（成长曲线起点：1 级、无 VIP、有限资源）
  await db_add('players', {
    userId: uid, name, level: ST.level, exp: 0,
    gold: ST.gold, diam: ST.diam, energy: ST.energy, maxEnergy: ST.maxEnergy,
    point: ST.point, vip: ST.vip, teamWorth: ST.teamWorth,
    // 默认队徽：真实球队徽章（按 userId 确定性选），不用通用 FC 占位图。
    // 用户问题6：各模式球队图标全是默认图，根因之一就是新号 badge 落的是 "1"。
    badge: require('../badges').normalizeBadge(null, 'player:' + uid),
    // 初始阵型 4-2-2-2（用户口径 2026-10-31：教程初始双方都要 4222，别再是 5-3-1-1）。
    // FORMATION_INFOS[4] = '4-2-2-2'，且 FORMATION_UNLOCKS[4]=initial（开局就解锁）。
    formationId: 4,
    guideStep: 'No_Guide',
    // 2026-11-01 用户「教程中提前解锁了教练，教练不应该在此时解锁」：建号不再送默认教练。
    // 旧实现开号即送 10301/10302/10303 → 教程比赛的备战/战报教练面板直接出现教练。
    // 首个教练席按 75 级开放。由 coach.js 在开放后为新队初始化默认教练。
    coaches: [],
    cheerDating: [
      { cheerId: 1001, girlId: 1001, relation: 2, score: 30, maxScore: 100, memberId: 0, awakeState: 0, awakePiece: 0 },
    ],
    // 教程装备：客户端主线目标 5/6 要求 6420003 穿 120101/120102（185e05b6:33-45）。
    // 不放背包的话 t12/t13 的「给球员穿装备」步骤没有可点条目。
    // 数值与 game-data.js 的 120101/120102 定义一致（1 星档：单条词条 10-13，见
    // progression-config.EQUIP_STAR_BAND；强化时这些数值会被并进球员基础属性）。
    equipBag: JSON.stringify({
      120101: {
        id: 120101, name: '新手球鞋', pic: '110001', type: 5, quality: 1, pos: 1,
        posGroup: 'fw', starLevel: 1, state: 0, num: 1, maxNum: 1,
        att: 10, def: 10, hp: 100, keep: 10, pass: 13, shoot: 13, kick: 13,
        intercept: 10, endure: 10, resist: 10, userlv: 1,
        intro: '体力+100;传球+13;射门+13;进攻+10;防守+10;守门+10;拦截+10;耐力+10;对抗+10',
        equipIntro: '前场球员专用新手球鞋（教程）',
      },
      120102: {
        id: 120102, name: '新手球衣', pic: '110002', type: 5, quality: 1, pos: 2,
        posGroup: 'fw', starLevel: 1, state: 0, num: 1, maxNum: 1,
        att: 13, def: 10, hp: 130, keep: 10, pass: 10, shoot: 10, kick: 10,
        intercept: 10, endure: 10, resist: 13, userlv: 1,
        intro: '体力+130;进攻+13;对抗+13;防守+10;守门+10;传球+10;射门+10;拦截+10;耐力+10',
        equipIntro: '前场球员专用新手球衣（教程）',
      },
    }), legendEquips: '[]', fullReward: [],
    kfShopCurrency: 0, kfShopPurchased: {},
    // 办证证书（DropItem.credi=23）：起手给 1 张 E 证书，够把一项关键属性拉到 100
    certs: JSON.stringify({ 2: 1 }),
    giftBag: { 1: 5, 2: 2 },
  });

  // 2. 教程初始 4 人（青训C罗/青训梅西/特里格罗/多梅内克，全部绿色 Q2 = 教程演示球员），
  //    其余靠「收集11人」目标去市场签（市场/教程送的都是白色 Q1，见 player-ext.js 注释）。
  //    原版开局只有 C罗，主席给 1000 万启动资金（见 opening 支票），
  //    goal 40001 必须处于「进行中」-> Photo 页按钮才是「去完成」-> 跳市场（关掉 Photo），
  //    教程 t3 的 Button_goTo 才能按原版路径走；给满 11 人会变成「领取」并留在 Photo，
  //    t5 就点不到底部「比赛」。
  const n = await initTutorialCore(uid);
  console.log(`[AUTH] Added ${n} tutorial core members for userId=${uid}`);
}

// 教程核心球员（绿色 Q2 = 教程演示球员）：只发这几张，其余球员由「收集11人」目标去市场签。
// 2026-10-31 追加 6020001 多梅内克（GK）：客户端 CustomFunc_A（badgeType=1 实际使用的那套
// 引导脚本，060a02b5:66-112）在**副本失败引导**里写死了
//   「防守不力？强化下{6020001@多梅内克}吧！」→ 找到对象 Player_list_6020001
// （1-7/1-8/1-9、2-2001/2-2004/2-2007/2-2009 失败后触发）。
// 球员不在阵容里 → 引导按名字找不到卡片 → 遮罩卡死。
// 这 4 个人同时也是「球员强化」列表里品质最高的（Q2，其余全是白色 Q1），
// 保证教程 t12~t15 的 targetPlayer=6420003 永远排在列表最前面、cell 一定被创建。
const TUTORIAL_CORE_IDS = [6420003, 6420004, 6220001, 6020001];

async function initTutorialCore(uid) {
  const jerseyRows = await db_get('members',{userId:uid});
  const memberDB = getMemberDB();
  if (!memberDB || !memberDB.memberById) return 0;
  const { getPotentialPerStarDistribution } = require('../game-data');
  let added = 0;
  for (const mid of TUTORIAL_CORE_IDS) {
    const dbEntry = memberDB.memberById[mid];
    if (!dbEntry) continue;
    const line = ({ 0: 0, 1: 1, 2: 2, 3: 3, 4: 4 })[dbEntry.type] ?? 2;
    const ba = dbEntry.baseAttr || {};
    const jerseyNum = incomingJersey(jerseyRows,added + 1,dbEntry);
    jerseyRows.push({jerseyNum});
    await db_add('members', {
      userId: uid, memberId: mid,
      name: dbEntry.name || '球员', pic: getPlayerPic(mid),
      quality: dbEntry.quality || 1, type: dbEntry.type,
      line, posX: 17, posName: dbEntry.position || 'CM',
      star: 0, maxStar: dbEntry.maxStar || 1,
      level: 1, exp: 0,
      // 入队只给普通号码（≠ 签名号 numberSkill）：号码技能要玩家在「球衣分配」授予
      // 签名号后才激活（2026-10-31 问题4「没有…分配球衣时不应该显示号码技能」）
      jerseyNum, foot: dbEntry.foot || 'R',
      speed: dbEntry.speed || 70, height: dbEntry.height || 175,
      skills: dbEntry.skills || {},
      hp: ba.hp || 0, att: ba.att || 0, def: ba.def || 0,
      keep: ba.keep || 0, kick: ba.kick || 0,
      intercept: ba.intercept || 0, endure: ba.endure || 0,
      pass: ba.pass || 0, resist: ba.resist || 0,
      ability: dbEntry.ability || 0,
      talentAttribute: getPotentialPerStarDistribution(dbEntry.quality || 1).map(() => 0).join(','),
      isSigned: true, equip: '{}',
      skillPoint: 0, worthLv: 1,
      recommandAdd: pickRecommandAdd(dbEntry),
      wake: null, girlFriend: { zsFlag: 0 }, zsFlag: 0,
    });
    added++;
  }
  return added;
}

// ============================================================
// 新手教程固定阵容（2026-10-30）
// 客户端 GuideLine_A（badgeType=1 实际使用，decompiled_2/7bb31448…）写死了：
//   t6/t9/t17  showKeeper.playerId = 6420003（青训C罗，第一次进攻必须是他持球）
//   t12~t15    球员详情 targetPlayer = 6420003（穿装备、升星）
//   t21        changeSubstitute.memberId = 6220001（特里格罗，必须能从替补席换上场）
// 客户端主线目标表 185e05b6:33-45 还要求 6420003 穿 120101/120102 两件新手装备。
// 旧 starter 随机抽 11 人，这三个 id 一个都不在，教程从 t6 起就接不到事件。
// ============================================================
const TUTORIAL_FW_ID = 6420003;      // 青训C罗
const TUTORIAL_FW2_ID = 6420004;     // 青训梅西
const TUTORIAL_SUB_ID = 6220001;     // 特里格罗（替补，t21 换人用）

// 从卡池里按 type+quality 确定性取 n 个（跳过被占用的 id）
function pickTutorialFillers(pool, want, used) {
  const { hashStr } = require('../progression-config');
  const out = [];
  for (const w of want) {
    const arr = pool.filter(m => m && m.type === w.type && (m.quality || 1) === w.q && !used.has(m.memberId));
    arr.sort((a, b) => (hashStr(String(a.memberId) + ':tutorial') - hashStr(String(b.memberId) + ':tutorial')) || (a.memberId - b.memberId));
    for (const cand of arr) {
      if (out.filter(x => x.type === w.type).length >= w.n) break;
      if (used.has(cand.memberId)) continue;
      used.add(cand.memberId);
      out.push(cand);
    }
  }
  return out;
}

async function initTutorialSquad(uid) {
  const jerseyRows = await db_get('members',{userId:uid});
  const memberDB = getMemberDB();
  if (!memberDB || !memberDB.memberById) return 0;
  const byId = memberDB.memberById;
  const fw = byId[TUTORIAL_FW_ID];
  const fw2 = byId[TUTORIAL_FW2_ID];
  const sub = byId[TUTORIAL_SUB_ID];
  if (!fw || !sub) {
    // 卡池缺教程球员（数据被裁剪）→ 退回原来的随机 starter，避免开号直接失败
    console.warn('[AUTH] tutorial players missing in member DB, fallback to starter pool');
    return await initStarterMembers(uid);
  }

  const used = new Set([TUTORIAL_FW_ID, TUTORIAL_FW2_ID, TUTORIAL_SUB_ID]);
  const pool = Object.values(byId).filter(m => m && !m.hide && m.obtainable !== false && !isHallKing(m.memberId));
  // 首发：1 GK + 4 DF + 3 CM + 1 AM，另两个位置给青训C罗 / 青训梅西
  const fillers = pickTutorialFillers(pool, [
    { type: 0, q: 1, n: 1 },
    { type: 1, q: 1, n: 4 },
    { type: 2, q: 1, n: 3 },
    { type: 3, q: 1, n: 1 },
  ], used);
  const benchFiller = pickTutorialFillers(pool, [{ type: 1, q: 1, n: 1 }], used)[0];

  // 阵型 1 的槽位顺序：GK / DF×4 / CM×3 / AM×2 / FW
  // 6420003 放最后一个 FW 槽（自然位置），6420004 放第 2 个 AM 槽；
  // 具体谁在哪个槽不影响 t6（服务端会强制第一次进攻由 6420003 持球）。
  const starters = [
    fillers[0], fillers[1], fillers[2], fillers[3], fillers[4],
    fillers[5], fillers[6], fillers[7],
    fw2, fillers[8], fw,
  ].filter(Boolean);
  const bench = [sub, benchFiller].filter(Boolean);
  if (starters.length < 11) {
    console.warn('[AUTH] tutorial squad incomplete (' + starters.length + '/11), fallback to starter pool');
    return await initStarterMembers(uid);
  }

  const { getPotentialPerStarDistribution } = require('../game-data');
  const all = starters.concat(bench);
  let idx = 0;
  for (const dbEntry of all) {
    const mid = dbEntry.memberId;
    const line = ({ 0: 0, 1: 1, 2: 2, 3: 3, 4: 4 })[dbEntry.type] ?? 2;
    const ba = dbEntry.baseAttr || {};
    const isTutorialStar = (mid === TUTORIAL_FW_ID || mid === TUTORIAL_FW2_ID || mid === TUTORIAL_SUB_ID);
    const isStarter = idx < starters.length;
    // 教程球员星级必须从 0 开始：t15 要玩家把 6420003 从 0 强化到 1；
    // 其他人沿用 1 星（解锁主动技能槽，保证第一场能正常打）。
    const startStar = isTutorialStar ? 0 : (isStarter ? 1 : 0);
    const grant = getPotentialPerStarDistribution(dbEntry.quality || 1);
    const talentInit = grant.map(v => v * startStar).join(',');
    const jerseyNum = incomingJersey(jerseyRows,idx + 1,dbEntry);
    jerseyRows.push({jerseyNum});
    await db_add('members', {
      userId: uid, memberId: mid,
      name: dbEntry.name || '球员', pic: getPlayerPic(mid),
      quality: dbEntry.quality || 1, type: dbEntry.type,
      line, posX: 17, posName: dbEntry.position || 'CM',
      star: startStar, maxStar: dbEntry.maxStar || 1,
      level: 1, exp: 0,
      jerseyNum, foot: dbEntry.foot || 'R',
      speed: dbEntry.speed || 70, height: dbEntry.height || 175,
      skills: dbEntry.skills || {},
      hp: ba.hp || 0, att: ba.att || 0, def: ba.def || 0,
      keep: ba.keep || 0, kick: ba.kick || 0,
      intercept: ba.intercept || 0, endure: ba.endure || 0,
      pass: ba.pass || 0, resist: ba.resist || 0,
      ability: dbEntry.ability || 0,
      talentAttribute: talentInit,
      isSigned: true, equip: '{}',
      skillPoint: isStarter ? 1 : 0, worthLv: 1,
      recommandAdd: pickRecommandAdd(dbEntry),
      wake: null, girlFriend: { zsFlag: 0 }, zsFlag: 0,
    });
    idx++;
  }

  // 固化首发顺序（否则 getFull11Players 会按 quality 重排，6220001 可能挤进首发，
  // t21 就没有“从替补席换人”的对象了）。
  const formationMembers = starters.map(m => ({ memberId: m.memberId }));
  await db_upsert('players', { userId: uid }, { formationMembers });
  console.log('[AUTH] tutorial squad: ' + starters.map(m => m.memberId).join(',') + ' | bench=' + bench.map(m => m.memberId).join(','));
  return all.length;
}

// 只补初始阵容（player 记录已存在时的兜底；player@getPlayerInfo 会用到）
async function initStarterMembers(uid) {
  const jerseyRows = await db_get('members',{userId:uid});
  const memberDB = getMemberDB();
  if (!memberDB || !memberDB.memberById) return 0;
  const pool = Object.values(memberDB.memberById).filter(m => m && !m.hide && m.obtainable !== false && !isHallKing(m.memberId));
  const starters = pickStarterRows(pool);
  const { getPotentialPerStarDistribution } = require('../game-data');
  let idx = 0;
  for (const dbEntry of starters) {
    const mid = dbEntry.memberId;
    const line = ({ 0: 0, 1: 1, 2: 2, 3: 3, 4: 4 })[dbEntry.type] ?? 2;
    const ba = dbEntry.baseAttr || {};
    const isStarter = idx < 11;
    const startStar = isStarter ? 1 : 0;
    // 初始星级也是「强化」出来的：按官方每级激发口径补上培养点（体力×10）
    const grant = getPotentialPerStarDistribution(dbEntry.quality || 1);
    const talentInit = grant.map(v => v * startStar).join(',');
    const jerseyNum = incomingJersey(jerseyRows,idx + 1,dbEntry);
    jerseyRows.push({jerseyNum});
    await db_add('members', {
      userId: uid, memberId: mid,
      name: dbEntry.name || '球员', pic: getPlayerPic(mid),
      quality: dbEntry.quality || 1, type: dbEntry.type,
      line, posX: 17, posName: dbEntry.position || 'CM',
      star: startStar, maxStar: dbEntry.maxStar || 1,
      level: 1, exp: 0,
      // 球衣号只给普通号（≠ 号码技能签名号）：「号码技能」要在「球衣分配」授予签名号
      // 后才激活（2026-10-31 问题4 口径，覆盖旧的「出生自带签名号」写法）
      jerseyNum, foot: dbEntry.foot || 'R',
      speed: dbEntry.speed || 70, height: dbEntry.height || 175,
      skills: dbEntry.skills || {},
      hp: ba.hp || 0, att: ba.att || 0, def: ba.def || 0,
      keep: ba.keep || 0, kick: ba.kick || 0,
      intercept: ba.intercept || 0, endure: ba.endure || 0,
      pass: ba.pass || 0, resist: ba.resist || 0,
      ability: dbEntry.ability || 0,
      talentAttribute: talentInit,
      isSigned: true, equip: '{}',
      skillPoint: isStarter ? 1 : 0, worthLv: 1,
      recommandAdd: pickRecommandAdd(dbEntry),
      wake: null, girlFriend: { zsFlag: 0 }, zsFlag: 0,
    });
    idx++;
  }
  return starters.length;
}

module.exports = { handle, _initNewPlayer, initStarterMembers, pickStarterRows };
