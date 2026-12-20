'use strict';
// ============================================================
// arena@ / kfArena@ — 排位赛 / 跨服PVP
// 客户端消费逻辑见 decompiled_2/07f299201a67ec7141980bb15773a1e8.lua (KfPVPMatchFight)
//                decompiled_2/cb93e5afccf93ebf441c218c804b5870.lua (handlerRankingInfo)
//                decompiled_1/enterArmy_caller_full.lua (enterRankMatch)
// ============================================================
const { matchKits } = require('../match-kits');
const { REPUTATION, reputationBalance, reputationCredit } = require('../progression-config');
const { inventoryCopy, integer, addStudyItem } = require('../equipment-inventory');
const fs = require('fs');
const path = require('path');
const { db_get, db_update, db_upsert, getPlayerResources } = require('../db');
const { buildEngineMember, formationXToCol, formationLineToRow, getFull11Players, getFormationById, assignFormationPositions, getNPCFormation, NPC_FORMATION_ID, getFormationInfo, buildArenaOpponentMembers } = require('../game-data');
const { applyCoachClubBonus, rosterWorth } = require('../game-data');
const { generateMatchTurns, getMS, resetMS, setMatchContext, getMatchContext, clearMatchContext, assignMarking, calcPossession, gearPossession } = require('../match-engine');
const { buildMatchSkillsArray } = require('../skill-config');
const { getCheerDataForMatch } = require('./cheer');
const { buildMatchCheers } = require('../match-builder');
const { getCoachDataForMatch, applyCoachAttrToMembers } = require('./coach');


// ============================================================
// 排位商店：进修道具 / 进修礼包
// ============================================================
const STUDY_ITEM_DEFS = [
  { itemId: 9201, name: '进修礼包', pic: 'icon_gift', type: 24, quality: 3, price: 200 },
  { itemId: 9102, name: '技巧进修', pic: 'jinxiu_jiqiao', type: 19, quality: 3, price: 80 },
  { itemId: 9101, name: '力量进修', pic: 'jinxiu_liliang', type: 19, quality: 3, price: 80 },
  { itemId: 9103, name: '意识进修', pic: 'jinxiu_yishi', type: 19, quality: 3, price: 80 },
  { itemId: 9104, name: '战术进修', pic: 'jinxiu_zhanshu', type: 19, quality: 3, price: 80 },
];

// 每天 21:00 刷新（客户端 rankingMatch.shop.refreshTip：每天晚上21点刷新商店）
function arenaShopBatch() {
  const now = new Date();
  const d = new Date(now.getTime());
  if (now.getHours() < 21) d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// 名次越高可购买格数越多（客户端 rankingMatch.rankTip：再提升X名可额外获得Y件商品）
function arenaShopSlots(rank) {
  if (rank <= 10) return 5;
  if (rank <= 50) return 4;
  if (rank <= 200) return 3;
  if (rank <= 1000) return 2;
  return 1;
}

function readArenaShop(raw) {
  const saved = inventoryCopy(raw);
  if (!saved) return null;
  const batch = arenaShopBatch();
  if (!Object.keys(saved).length) return { batch, bought: {} };
  if (typeof saved.batch !== 'string' || !/^\d{4}-\d{1,2}-\d{1,2}$/.test(saved.batch)) return null;
  if (saved.batch !== batch) return { batch, bought: {} };
  if (!saved.bought || typeof saved.bought !== 'object' || Array.isArray(saved.bought)) return null;
  for (const { itemId } of STUDY_ITEM_DEFS) {
    if (!Object.hasOwn(saved.bought, itemId)) continue;
    const used = integer(saved.bought[itemId]);
    if (used < 0) return null;
    saved.bought[itemId] = used;
  }
  return saved;
}

function buildArenaShopItems(shopState, rank, isKf) {
  const n = arenaShopSlots(rank || 9999);
  const bought = (shopState && shopState.bought) || {};
  return STUDY_ITEM_DEFS.slice(0, n).map(def => {
    const used = bought[def.itemId] || 0;
    // fix117 本地规则。本服进修单件按声望，礼包及跨服仍是原钻价。
    const usePoint = !isKf && def.type === 19;
    const maxNum = def.type === 24 ? 1 : 3; // 礼包每天 1 个，道具每天 3 个
    return {
      itemId: def.itemId,
      info: { id: def.itemId, name: def.name, pic: def.pic, type: def.type, quality: def.quality },
      price: usePoint ? 30 : def.price,
      payType: usePoint ? 6 : 2, // DropItem.score / diamond
      // f632f81b:78 用 Lua 真值控制遮罩，数值 0 也会被当作已买。
      hasBuy: used >= maxNum,
      currNum: Math.max(0, maxNum - used),
      maxNum,
      buyUpgradeItemTimes: 0,
    };
  });
}

const FORMATIONS_ARENA = [
  { id: 1, formationId: 1, formationName: "4-2-2-2", name: "4-2-2-2", structure: "4-2-2-2" },
  { id: 2, formationId: 2, formationName: "4-2-1-3", name: "4-2-1-3", structure: "4-2-1-3" },
  { id: 3, formationId: 3, formationName: "3-3-2-2", name: "3-3-2-2", structure: "3-3-2-2" },
  { id: 4, formationId: 4, formationName: "3-1-3-3", name: "3-1-3-3", structure: "3-1-3-3" },
  { id: 5, formationId: 5, formationName: "5-2-2-1", name: "5-2-2-1", structure: "5-2-2-1" },
  { id: 6, formationId: 6, formationName: "4-2-3-1", name: "4-2-3-1", structure: "4-2-3-1" },
  { id: 7, formationId: 7, formationName: "4-1-4-1", name: "4-1-4-1", structure: "4-1-4-1" },
  { id: 8, formationId: 8, formationName: "3-4-2-1", name: "3-4-2-1", structure: "3-4-2-1" },
];

// ---- 位置技能 fallback ----
// 按位置分组：GK→condition=7, DF→防守型condition=5, MF→传球型condition=3, AM→突破型condition=5, FW→射门型condition=5/6
const FALLBACK_BY_LINE = {
  0: [ // GK — 门将扑救技能 (condition=7)
    { action: 'menqiang', name: '门墙' },
    { action: 'jiguangbi', name: '激光笔' },
    { action: 'yuhuo_chongsheng', name: '浴火重生' },
  ],
  1: [ // DF — 防守型 (condition=5 地面球对抗)
    { action: 'JZQD', name: '精准抢断' },
    { action: 'BLCS_KB', name: '溃败' },
  ],
  2: [ // MF — 传球型 (condition=3 前腰专属) + 对抗型
    { action: 'JZCQ', name: '精准传球' },
    { action: 'CCCD', name: '精准长传' },
    { action: 'CXZR', name: '冲锋钻入' },
  ],
  3: [ // AM — 突破型 (condition=5 地面球对抗)
    { action: 'MSTP', name: '马赛回旋' },
    { action: 'NSTP', name: '牛尾巴' },
    { action: 'GJCL', name: '过人策略' },
  ],
  4: [ // FW — 射门型 (condition=5 地面球 / condition=6 高空球)
    { action: 'JZCS', name: '精准射门' },
    { action: 'TQBK', name: '头球暴扣' },
    { action: 'DGJG', name: '倒挂金钩' },
    { action: 'HWX', name: '蝎子摆尾' },
    { action: 'BLCS_SX', name: '嗜血' },
    { action: 'YDM', name: '远射' },
  ],
};

function makePositionSkills(line, posName, rng) {
  rng = rng || Math.random;
  const numSkill = { action: '4', name: '后场指挥官', level: 5 };
  const pool = FALLBACK_BY_LINE[line || 0] || FALLBACK_BY_LINE[2];
  const as = pool[Math.floor(rng() * pool.length)];
  const activeSkill = { action: as.action, name: as.name, level: 5 };
  const groupSkill  = { action: 'group_all_up', name: '全队羁绊', level: 1 };
  let passiveSkill;
  if (line === 0 || (posName && posName.toUpperCase() === 'GK')) {
    passiveSkill = { action: 'keep_up', name: '守门强化', level: 5 };
  } else if (line === 1) {
    passiveSkill = { action: 'def_up', name: '防守强化', level: 5 };
  } else if (line === 2) {
    passiveSkill = { action: 'pass_up', name: '传球强化', level: 5 };
  } else {
    passiveSkill = { action: 'att_up', name: '突破强化', level: 5 };
  }
  return { num: numSkill, active: activeSkill, passive: passiveSkill, group: groupSkill,
    state: { action: 'first_half_boost', name: '上半场加成', level: 3 },
    ultimate: { action: 'Formation4222', name: '4-4-2阵型强化', level: 1 } };
}

// 后处理：补全阵型/位置数据
// rng: 可选的确定性随机数生成器，用于 AI 对手技能一致性
function fixTeamFormation(team, rng) {
  if (!team) return;
  if (!team.formationEffect) team.formationEffect = '4-2-2-2';
  if (!team.formationName) team.formationName = '4-2-2-2';
  if (!team.coachs) team.coachs = [];
  if (!team.cheers) team.cheers = [];
  if (team.buff === undefined || team.buff === null || (typeof team.buff === 'object' && !Array.isArray(team.buff) && Object.keys(team.buff).length === 0)) {
    team.buff = [];
  }
  // member/members 双向别名
  if (team.member && !team.members) team.members = team.member;
  if (team.members && !team.member) team.member = team.members;
  // 技能注入
  const members = team.member || team.members;
  if (members) {
    for (const m of members) {
      if (!m) continue;
      if (!m.equipSkills) m.equipSkills = [];
      const hasSkills = m.skills && (Array.isArray(m.skills) ? m.skills.length > 0 : Object.keys(m.skills).length > 0);
      if (!hasSkills) {
        m.skills = buildMatchSkillsArray(makePositionSkills(m.line, m.posName, rng));
      }
    }
  }
}

// ---- 加载球员数据库 ----
let ALL_PLAYERS = [];
try {
  const ndjsonPath = path.join(__dirname, '..', 'data', 'members_db.data.json');
  const ndjson = fs.readFileSync(ndjsonPath, 'utf8');
  ndjson.trim().split('\n').filter(Boolean).forEach(line => {
    ALL_PLAYERS.push(JSON.parse(line));
  });
} catch (e) {
  console.log('[ARENA] Could not load members_db:', e.message);
}

// 按位置分组: 0=GK, 1=DF, 2=MF, 3=AM+FW
const PLAYERS_BY_LINE = { 0: [], 1: [], 2: [], 3: [] };
ALL_PLAYERS.forEach(p => {
  const t = p.type || 0;
  const l = t === 0 ? 0 : t === 1 ? 1 : t === 2 ? 2 : 3; // type 3(AM) + 4(FW) → line 3
  PLAYERS_BY_LINE[l].push(p);
});

// 排位赛对手池 / 内存状态拆到共享模块（arena-shared.js）：
// 备战页 formation@getFormation 要按 arenaId 反查对手队名/队徽（见 arena-shared.js 头注），
// 而 handler 之间不允许互相 require，所以两边都只依赖 arena-shared.js。
const { ARENA_TEAM_NAMES, getArenaState, generateOpponents, crossOpponents, crossOpponent, listedOpponent } = require('../arena-shared');
const { normalizeBadge, playerBadge } = require('../badges');

// ---- 确定性 PRNG（mulberry32）----
function mulberry32(seed) {
  return function() {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function hashStr(str) {
  str = String(str);
  var h = 0;
  for (var i = 0; i < str.length; i++) { h = ((h << 5) - h) + str.charCodeAt(i) | 0; }
  return h;
}

// ---- 构建 AI 对手球队（从球员库随机组队）----
// opponentId: 用于确定性种子，同一 ID 永远生成相同球员
// rank: 用于计算对手属性数值，排名越高（数字越小）属性越强
function buildAIOpponentTeam(oppQuality, rank, opponentId) {
  // 1 GK + 4 DF + 3 MF + 3 FW = 11 人
  const lineNeeds = [1, 4, 3, 3];
  const members = [];
  let memberIdCounter = 800000;

  // 根据排名计算 hp：rank=1000→500, rank=1→15000
  const rankNorm = (1000 - (rank || 500)) / 999;
  const baseHp = Math.round(500 + rankNorm * rankNorm * 14500);

  // 确定性随机种子
  const rng = mulberry32(hashStr(opponentId || ('bot_' + rank)));

  for (let line = 0; line < 4; line++) {
    const pool = PLAYERS_BY_LINE[line];
    if (!pool || pool.length === 0) {
      for (let j = 0; j < lineNeeds[line]; j++) {
        memberIdCounter++;
        const stats = calcArenaOpponentStats(baseHp, line);
        members.push({
          memberId: memberIdCounter,
          name: '对手' + memberIdCounter,
          quality: oppQuality,
          star: 0,
          isNpc: true,
          line: line,
          x: 17,
          num: memberIdCounter % 99 + 1,
          posName: ['GK', 'CB', 'CM', 'ST'][line] || 'MF',
          hp: stats.hp, att: stats.att, def: stats.def, keep: stats.keep,
          kick: stats.kick, intercept: stats.intercept, endure: 0,
          pass: stats.pass, resist: stats.resist,
        });
      }
      continue;
    }

    // Fisher-Yates shuffle with seeded RNG
    const shuffled = pool.slice();
    for (let k = shuffled.length - 1; k > 0; k--) {
      const r = Math.floor(rng() * (k + 1));
      const tmp = shuffled[k]; shuffled[k] = shuffled[r]; shuffled[r] = tmp;
    }
    for (let j = 0; j < lineNeeds[line]; j++) {
      const src = shuffled[j % shuffled.length];
      memberIdCounter++;
      const stats = calcArenaOpponentStats(baseHp, line);
      members.push({
        memberId: src.memberId,
        name: src.name || '对手' + memberIdCounter,
        quality: oppQuality,
        star: 0,
        isNpc: true,
        line: line,
        x: 17,
        num: (members.length + 1),
        posName: src.position || ['GK', 'CB', 'CM', 'ST'][line] || 'MF',
        pic: src.pic, foot: src.foot || 'R', height: src.height || 175,
        worthLv: oppQuality, speed: src.speed || 100,
        hp: stats.hp, att: stats.att, def: stats.def, keep: stats.keep,
        kick: stats.kick, intercept: stats.intercept, endure: 0,
        pass: stats.pass, resist: stats.resist,
      });
    }
  }

  return members;
}

// 根据 baseHp 和位置分配对手属性
function calcArenaOpponentStats(baseHp, line) {
  const pct = { 0: { hp:1, att:0.45, kick:0.45, pass:0.45, def:0.70, keep:0.90, intercept:0.70, resist:0.45 },
                1: { hp:1, att:0.45, kick:0.45, pass:0.45, def:0.85, keep:0.60, intercept:0.90, resist:0.55 },
                2: { hp:1, att:0.55, kick:0.55, pass:0.65, def:0.75, keep:0.50, intercept:0.85, resist:0.60 },
                3: { hp:1, att:0.80, kick:0.90, pass:0.85, def:0.45, keep:0,    intercept:0.50, resist:0.65 } };
  const lp = pct[line] || pct[2];
  return {
    hp: Math.round(baseHp * lp.hp),
    att: Math.round(baseHp * lp.att),
    def: Math.round(baseHp * lp.def),
    keep: Math.round(baseHp * lp.keep),
    kick: Math.round(baseHp * lp.kick),
    intercept: Math.round(baseHp * lp.intercept),
    pass: Math.round(baseHp * lp.pass),
    resist: Math.round(baseHp * lp.resist),
  };
}

// ---- 构建排位赛比赛数据 ----
// 保留原场号格式。排位同毫秒连开仍需不同编号，公会和天梯复用组队逻辑时用原时间戳。
let lastArenaStamp = 0;
async function buildArenaMatchData(userId, opponent, isKf, stamp = Date.now(), rosterTarget) {
  const matchId = (isKf ? 'kfArena_' : 'arena_') + userId + '_' + stamp;

  // 获取玩家球队
  const rows = await db_get('members', { userId });
  const rows2 = await db_get('players', { userId });
  const playerStep = ((rows2[0] && rows2[0].guideStep) || 't1').split('|')[0];
  const playerFormationId = Number(rows2[0]?.formationId) || 1;
  const full11 = getFull11Players(playerStep, rows.filter(m => m.isSigned), playerFormationId, (rows2[0] && rows2[0].formationMembers), rows2[0]?.legendEquips);
  const pveFORM = getFormationById(playerFormationId);
  const pveFormPos = assignFormationPositions(pveFORM);
  const playerTeam = full11.map((s, i) => buildEngineMember(Object.assign({}, s, { posName: pveFormPos[i] }), full11));

  const attMembers = playerTeam.map((p, i) => ({
    ...p,
    id: p.memberId, clothes: String((i % 6) + 1),
    y: formationLineToRow(p.line), resistX: p.x,
    isOpen: true, isInMatch: true, isSelf: true, openLv: 1,
    rightFoot: true, rightLine: true, celebrate: '',
    lineInfo: { x: p.x, line: p.line },
  }));

  // 构建 AI 对手球队：按排名强度 + 真实 11 人阵容块（opponent-model），与备战页 formation@getFormation 同一口径
  const opponentId = opponent.kfPlayerId || opponent.playerId || '';
  const npcPositions = getNPCFormation(pveFORM);
  const npcFormPos = assignFormationPositions(npcPositions);
  const defMembers = buildArenaOpponentMembers(opponent.rank, opponentId, npcPositions).map((m, i) => {
    const npcPos = npcPositions[i] || { line: m.line, x: 17 };
    return {
      ...m,
      id: m.memberId,
      isSelf: false,
      clothes: String((i % 6) + 1),
      y: formationLineToRow(npcPos.line),
      resistX: formationXToCol(npcPos.x),
      celebrate: '',
      lineInfo: { x: formationXToCol(npcPos.x), line: npcPos.line },
    };
  });

  // 去掉 lineInfo，防止客户端 resetPlayersInfo 用原始 x 覆盖镜像后的位置
  attMembers.forEach(p => delete p.lineInfo);
  defMembers.forEach(p => delete p.lineInfo);
  // 盯防配对（坐标彻查 §8.C2.3）：双向 assignMarking，markX/resistX=盯防对象 x、
  // markY/enemyLine=盯防对象 line
  assignMarking(attMembers, defMembers);
  assignMarking(defMembers, attMembers);

  const totalTime = 180;
  // 控球率按双方球队属性动态计算（2026-10-31 用户口径「控球率不应该锁死」）
  const { coachs: arenaCoachs, myCoachs, clubBonus, guildTech } = await getCoachDataForMatch(userId);
  applyCoachClubBonus(attMembers, clubBonus);
  applyCoachAttrToMembers(attMembers, arenaCoachs, guildTech);
  const _possRate = calcPossession(attMembers, defMembers).controlRate;
  const turnsArr = generateMatchTurns(_possRate, 3);
  // 原包 e8f7dc2d 用顶层攻次重建回合，半场再读当场快照。公会挑战跟随备战的控球分配。
  const hostTurns = turnsArr.filter(t => t.attSide === 1).length;
  const guestTurns = turnsArr.length - hostTurns;
  const [attTurn, defTurn] = opponent.clubChallenge === true ? [hostTurns, guestTurns] : [3, 2];
  const playerTeamName = (rows2[0] && rows2[0].name) || '本地球队';
  const opponentTeamName = opponent.teamName || '未知球队';
  const matchCheers = buildMatchCheers(await getCheerDataForMatch(userId));

  const pFormInfo = getFormationInfo(playerFormationId);
  const nFormInfo = getFormationInfo(NPC_FORMATION_ID);
  const kits = matchKits(rows2[0]);
  const attTeamObj = {
    ...gearPossession(attMembers),
    score: 0, name: playerTeamName, isSelf: true, teamName: playerTeamName, controlRate: _possRate,
    // 队徽 token：客户端 MatchController 走 editorMgr:getBadge(attTeam.badge)
    // （915a64b9:678/774），空串会拼出不存在的 icon_julebu_.png → 回落通用 FC 徽章
    canChangeNum: 3, badge: playerBadge((rows2[0] && rows2[0].badge), userId), playerId: String(userId),
    member: attMembers, members: attMembers, coach: arenaCoachs, coachs: arenaCoachs, ...matchCheers.att,
    clothes: kits.home,
    formationId: playerFormationId, formationEffect: pFormInfo.structure, formationName: pFormInfo.name,
  };

  const defTeamObj = {
    ...gearPossession(defMembers),
    score: 0, name: opponentTeamName, isSelf: false, teamName: opponentTeamName, controlRate: 1 - _possRate,
    canChangeNum: 0, badge: normalizeBadge(opponent.badge, 'arena:' + (opponentId || opponent.rank)), playerId: '0',
    member: defMembers, members: defMembers, coach: [], coachs: [], ...matchCheers.def,
    clothes: kits.rival,
    formationId: NPC_FORMATION_ID, formationEffect: nFormInfo.structure, formationName: nFormInfo.name,
    arenaId: opponentId,
    ...(isKf ? { kfPlayerId: opponentId } : {}), // 915a64b9:749 跨服回调从 defTeam 读取
  };

  // 确定性 RNG（基于 opponentId，确保备战和比赛技能一致）
  const arenaRng = mulberry32(hashStr(opponentId));

  // 后处理：补全阵型/位置数据
  fixTeamFormation(attTeamObj);
  fixTeamFormation(defTeamObj, arenaRng);


  // 排位赛将空 buff 转成数组，名单按实际开场回包留存。
  matchCheers.att.buff = attTeamObj.buff;
  matchCheers.def.buff = defTeamObj.buff;
  // 本场名单存进 match state：半场重建 / 掉线重进复用同一批人（2026-11-01 问题3）
  {
    const { seedMatchRoster } = require('../match-engine');
    seedMatchRoster(rosterTarget || getMS(userId), {
      formationBase: { frozenGear: require('../game-data').matchLegendSkills(rows,rows2[0]?.legendEquips),
        players: full11, opening: full11, limit: 3, remaining: 3, clubBonus, guildTech,
        arenaId: String(opponentId), matchId, attTurn, defTurn },
      att: attMembers, def: defMembers, coaches: arenaCoachs, matchCheers,
      controlRate: _possRate, mode: 3, turns: turnsArr,
      attName: playerTeamName, defName: opponentTeamName,
      attBadge: attTeamObj.badge, defBadge: defTeamObj.badge,
      formationId: playerFormationId, defFormationId: NPC_FORMATION_ID,
      attFormationEffect: pFormInfo.structure, defFormationEffect: nFormInfo.structure,
    });
  }

  // hostTeam/guestTeam 也做后处理
  const hostAttTeam = { clothes: kits.home, name: playerTeamName, teamName: playerTeamName, formationId: playerFormationId, member: attMembers, members: attMembers, coach: arenaCoachs, coachs: arenaCoachs, ...matchCheers.att };
  const hostDefTeam = { clothes: kits.rival, name: opponentTeamName, teamName: opponentTeamName, formationId: NPC_FORMATION_ID, member: defMembers, members: defMembers, coach: [], ...matchCheers.def };
  if (opponent.clubChallenge === true) {
    for (const [team, source] of [[hostAttTeam,attTeamObj],[hostDefTeam,defTeamObj]]) {
      team.formationName = source.formationName;
      team.formationEffect = source.formationEffect;
    }
  }
  fixTeamFormation(hostAttTeam);
  fixTeamFormation(hostDefTeam, arenaRng);

  // 构建 recordInfos（备战页面球员体力/黄牌/技能状态）
  const recordInfos = { att: {}, def: {} };
  attMembers.forEach(function(m) {
    recordInfos.att[String(m.memberId || m.id)] = {
      hp: m.hp || 100, maxhp: m.maxhp || 100,
      canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0,
    };
  });
  defMembers.forEach(function(m) {
    recordInfos.def[String(m.memberId || m.id)] = {
      hp: m.hp || 100, maxhp: m.maxhp || 100,
      canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0,
    };
  });

  return {
    state: 1,
    data: {
      state: 1,
      matchId,
      totalTime,
      guestRate: 1 - _possRate,
      hostRate: _possRate,
      controlRate: _possRate,
      attType: 0,
      attTeam: attTeamObj,
      defTeam: defTeamObj,
      attTurn, defTurn,
      turns: turnsArr,
      targetId: String(userId),
      arenaId: opponent.kfPlayerId || opponent.playerId || '',
      attCheerSkills: [],
      defCheerSkills: [],
      canChangeNum: 3,
      myCoachs, myFormationList: FORMATIONS_ARENA,
      recordInfos,
      isAttack: true,
      gameState: 0,
      cd: 30,
      formationId: playerFormationId,
      hostTeam: {
        attTeam: hostAttTeam,
        defTeam: hostDefTeam,
        attTurn: hostTurns, defTurn: guestTurns,
      },
      guestTeam: { clothes: kits.rival, name: opponentTeamName, teamName: opponentTeamName, formationId: NPC_FORMATION_ID, member: defMembers, members: defMembers, coach: [], ...matchCheers.def },
    },
  };
}

// ---- 构建 arenaInfo 响应 ----
// fix117 用户确认的本地档位。图集 13 可对照第 7、57 名，不能据图外推原服全表。
const NIGHT_REWARDS = [
  [10,70,820], [50,55,720], [200,41,620], [1000,25,420], [Infinity,10,200],
];
function nightReward(rank) {
  if (integer(rank) <= 0) return [];
  const [, diamonds, points] = NIGHT_REWARDS.find(([max]) => rank <= max);
  return [{ type: 2, num: diamonds }, { type: 6, num: points }];
}

// 北京时间 21 点为 UTC 13 点。本服和跨服共享 rank，须在任何新赛果改名次前锁定。
// 只保留本服上一期已完赛的名次，不从旧战报猜测资格，不滚存多日未领奖。
function rankWindow(st, now) {
  const dayMs = 86400000;
  const cut = Math.floor((now - 13 * 3600000) / dayMs) * dayMs + 13 * 3600000;
  if (st.nightReward?.cut < cut) delete st.nightReward;
  if (!st.nightReward && st.localRankCut === cut && integer(st.rank) > 0) {
    st.nightReward = { cut, rank: integer(st.rank), claimed: false };
  }
  const available = st.nightReward?.cut === cut && st.nightReward.claimed === false &&
    integer(st.nightReward.rank) > 0;
  return { next: cut + dayMs, remaining: cut + dayMs - now,
    day: available ? new Date(cut).toISOString().slice(0,10) : '' };
}

// 3114aa53 本服预览读钻石与声望，07f29920 跨服把同一个 rankReward 当经验书。
// 共用对手记录不改写。本服预览按完整编号索引，不能用可能重复的名次。
function winningRank(rank, target, wins) {
  if (target > 0 && target < rank) return target;
  return wins >= 3 && rank > 1 ? rank - 1 : rank;
}

function winPreview(state, player) {
  const rank = integer(state.rank), wins = integer(state.continueWin);
  const credit = player && reputationCredit(player, REPUTATION.arenaWin);
  const diamonds = integer(player?.diam ?? 0);
  if (!credit || diamonds < 0 || rank <= 0 || wins < 0) return {};
  const offers = [];
  for (const row of state.opponents) {
    const id = row?.arenaId || row?.playerId;
    const target = integer(row?.rank);
    if (target <= 0 || listedOpponent(state.opponents, id) !== row) continue;
    const rewardDiam = 5 + (rank - winningRank(rank, target, wins + 1));
    if (Number.isSafeInteger(diamonds + rewardDiam)) {
      offers.push([id, { rewardDiam, robZan: credit.received }]);
    }
  }
  return Object.fromEntries(offers);
}

// 旧档可缺某项；已有数值必须为非负整数。Lua 端不能拿数字串和 0 比较。
function crossReward({ rankReward = 0, winUpgradeReward = 0 }) {
  const books = integer(rankReward), exp = integer(winUpgradeReward);
  return books < 0 || exp < 0 ? null : { rankReward: books, winUpgradeReward: exp };
}

function buildArenaInfoResponse(state, isKf, window, player) {
  // 如果没有对手列表，自动生成
  if (!state.opponents || state.opponents.length === 0) {
    state.opponents = generateOpponents(state.rank, 30);
  }

  const streak = integer(state.continueWin) >= 3 && !state.streakClaimed;
  const hasNight = !isKf && !!window.day;
  return {
    state: 1,
    data: {
      fightCD: Math.max(0, state.fightCD - (Date.now() - state.lastFightTime)),
      rank: state.rank,
      teamStrength: 5000 + state.score,
      continueWin: state.continueWin,
      times: state.fightTimes,
      maxTimes: state.maxTimes,
      fightCDCost: 10,
      buyFightCost: 20 + state.buyFightTimes * 10,
      opponents: isKf ? crossOpponents(state.opponents).map(row => ({
        ...row, ...(crossReward(row) || { rankReward: 0, winUpgradeReward: 0 }),
      })) : state.opponents,
      // cb93e5af 的空数组分支仍会点亮两处默认 999。三连胜由 hasReward 独立控制。
      ...(isKf ? { rankRewardAvailable: false } : {
        winPreview: winPreview(state, player),
        hasRankReward: hasNight, hasStreakReward: streak, rankRewardDay: window.day, rankRefreshCD: window.remaining,
      }),
      reward: isKf ? [] : nightReward(hasNight ? state.nightReward.rank : state.rank),
      rewardCD: isKf || streak || hasNight ? 0 : window.remaining,
      hasReward: streak || hasNight,
      shopReward: isKf ? null : {}, // 68a2be78:243 会读取 needRank/addItem
    },
  };
}

// 2f4e63fb:149–185 从第 0 页连续拉取，遇空页停止。只读本地已有排位，
// 不用球队身价冒充名次，不为缺位编造球队。各账号名次独立，同名次按账号稳定排序。
async function crossRankInfo(page) {
  if (page < 0 || page >= 5) return { state: 1, data: { rankInfo: [] } };
  const ranks = new Map((await db_get('arena_state', {})).map(s => [String(s.userId), integer(s.rank)]));
  const rank = p => ranks.get(String(p.userId));
  const teams = (await db_get('players', {}))
    .filter(p => p.userId && integer(p.level) >= 150 && rank(p) > 0)
    .sort((a, b) => rank(a) - rank(b) || String(a.userId).localeCompare(String(b.userId)))
    .slice(page * 20, page * 20 + 20);
  const rankInfo = await Promise.all(teams.map(async p => ({
    rank: rank(p), teamName: p.name || '未知球队',
    teamWorth: rosterWorth(await db_get('members', { userId: p.userId }), p.teamWorth),
    lv: Number(p.level), vip: p.vip || 0, badge: normalizeBadge(p.badge, 'rank:' + p.userId),
    playerId: Number(p.userId) || 0, kfPlayerId: Number(p.userId) || 0, serverName: '本地服',
  })));
  return { state: 1, data: { rankInfo } };
}

function isRecordAction(action) {
  return action === 'kfArena@lockRecord' || action === 'kfArena@unlockRecord' ||
    action === 'arena@lockRecord' || action === 'arena@unlockRecord';
}

function validRecordId(value) {
  return typeof value === 'string' ? value.trim().length > 0 : Number.isSafeInteger(value) && value > 0;
}

// ============================================================
// 主处理函数
// ============================================================
async function handle(action, params, userId, q) {
  q = q || {};
  if (!/^(?:kfArena|arena)@/.test(action) && action !== 'power@updateFightResult') return null;
  // 73cad3db 传入已有战报的 id。单独改标记，不触发建档、跨日刷新或裁剪列表。
  if (isRecordAction(action)) {
    const fail = () => ({ state: 0, data: { msg: '未找到唯一的战报' } });
    const values = [q.recordId, q.param1, params[0]].filter(value => value !== undefined);
    if (!values.length || values.some(value => !validRecordId(value) || String(value) !== String(values[0]))) return fail();
    const rows = await db_get('arena_state', { userId });
    if (rows.length !== 1 || !Array.isArray(rows[0].fightRecords)) return fail();
    const records = rows[0].fightRecords;
    const matches = records.filter(r => validRecordId(r?.id) && String(r.id) === String(values[0]));
    if (matches.length !== 1) return fail();
    const lock = action.endsWith('@lockRecord') ? 1 : 0;
    if (matches[0].lock !== lock) {
      const fightRecords = records.map(r => r === matches[0] ? { ...r, lock } : r);
      if (!await db_update('arena_state', { userId }, { fightRecords })) return fail();
    }
    return { state: 1, data: { state: 1 } };
  }
  if (action === 'kfArena@getRankInfo') {
    return crossRankInfo(integer(q.page ?? params[0] ?? q.param1 ?? 0));
  }
  let localPlayer;
  if (action.startsWith('arena@')) {
    [localPlayer] = await db_get('players', { userId });
    const gate = require('./player').funcOpenState(4, localPlayer);
    if (!gate.isOpen) return { state: 0, data: { msg: gate.conditionIntro + '排位赛' } };
  }
  const st = await getArenaState(userId);
  const window = rankWindow(st, Date.now());
  if (action.endsWith('@updateFightResult')) {
    // 旧档数字串若直接 += 会把本场得分拼到总分末尾，并放大三连胜奖金。
    const score = integer(st.score), wins = integer(st.continueWin);
    if (score < 0 || wins < 0 || !Number.isSafeInteger(score + 30 + (wins + 1) * 5)) {
      return { state: 0, data: { msg: '请核对排位积分与连胜记录' } };
    }
    st.score = score;
    st.continueWin = wins;
  }
  const localFinish = action === 'arena@updateFightResult' ||
    (action === 'power@updateFightResult' && getMatchContext(userId).kind === 'arena');
  const response = await handleArena(action, params, userId, q, st, window, localPlayer);
  if (action === 'kfArena@fightRecord') return response;
  if (response?.state === 1 && response.data.state !== 0) {
    if (localFinish) st.localRankCut = window.next;
    if (!st.continueWin) st.streakClaimed = false;
    if (st.fightRecords.length > 20) st.fightRecords.length = 20;
    await db_upsert('arena_state', { userId }, st);
  }
  return response;
}

async function handleArena(action, params, userId, q, st, window, localPlayer) {
  const kfFallback = action === 'power@updateFightResult' && getMatchContext(userId).kind === 'kfArena';
  const isKf = kfFallback || action.startsWith('kfArena@');
  const baseAction = kfFallback ? 'updateFightResult' : action.replace(/^(?:kfArena|arena)@/, '');

  switch (baseAction) {
    // ---- 获取排位赛信息 ----
    case 'getInfo': {
      return buildArenaInfoResponse(st, isKf, window, localPlayer);
    }

    // ---- 刷新对手 ----
    case 'refreshOpponent': {
      // 跨服同毫秒换批也要换掉旧按钮号，不能只靠排名和时间区分。
      const batch = isKf ? require('node:crypto').randomInt(1, 2 ** 47) : undefined;
      st.opponents = generateOpponents(st.rank, 30, batch);
      st.refreshTimes++;
      return buildArenaInfoResponse(st, isKf, window, localPlayer);
    }

    // ---- 开始比赛 ----
    case 'fight': {
      if (st.fightTimes <= 0) return { state: 0, data: { msg: '挑战次数不足' } };
      const arenaId = q.kfPlayerId || q.arenaId || params[0] || q.param1 || '';
      const targetRank = parseInt(q && q.targetRank) || parseInt(params[1]) || 0;

      // 找到对手
      const listed = isKf ? crossOpponent(st.opponents,arenaId) : listedOpponent(st.opponents,arenaId);
      if (!isKf) {
        const ids = [q.kfPlayerId, q.arenaId, q.param1, params[0]].filter(v => v !== undefined);
        // 原包会重复传对手号，旧接口第二项也可能仅是名次。
        ids.push(...[q.param2, params[1]].filter(v => typeof v === 'string' && v.startsWith('arena_bot_')));
        if (ids.some(v => /^arena_bot_/.test(v)) && (!listed || ids.some(v => v !== arenaId))) {
          return { state:0, data:{ msg:'排位对手已刷新，请重新选择' } };
        }
      }
      let opponent = listed;
      if (isKf) {
        // ima 020：跨服排位在球队 150 级开启，奖励只取服务端本轮列出的对手。
        const [player] = await db_get('players', { userId });
        if (integer(player?.level) < 150) return { state: 0, data: { msg: '球队达到150级后开放跨服排位' } };
        const ids = [q.kfPlayerId, q.arenaId, params[0], q.param1].filter(v => v !== undefined);
        if (!opponent || ids.some(v => (typeof v !== 'string' && !Number.isSafeInteger(v)) ||
            String(v) !== String(arenaId))) {
          return { state: 0, data: { msg: '跨服对手已刷新，请重新选择' } };
        }
        if (!crossReward(opponent)) return { state: 0, data: { msg: '跨服奖励异常，请刷新对手' } };
      }
      if (!opponent) {
        // 如果找不到，用 targetRank 生成一个
        opponent = {
          kfPlayerId: arenaId || 'arena_bot_fallback',
          playerId: arenaId || 'arena_bot_fallback',
          rank: targetRank || st.rank + 1,
          teamName: ARENA_TEAM_NAMES[Math.floor(Math.random() * ARENA_TEAM_NAMES.length)],
          strength: 5000,
          badge: normalizeBadge(null, 'arena:fallback:' + (arenaId || targetRank || '')),
          lv: 30,
        };
      }

      // 441ec2bc 实发本服 (arena, arena, rank)，第三位为 1 也只是名次。
      const flags = [q.bindMatchId, isKf ? q.param2 : q.param4, params[isKf ? 1 : 3]]
        .filter(v => v !== undefined);
      const bound = flags.some(v => v === 1 || v === '1');
      if (bound && flags.some(v => v !== 1 && v !== '1')) {
        return { state: 0, data: { msg: '排位场号绑定参数不一致' } };
      }
      // 旧球队仍可恢复首发，但过期请求不得补人。
      if (!isKf && !(await db_get('members', { userId })).length) await require('./auth').initStarterMembers(userId);
      st.fightTimes--;

      // 标记本场为排位赛：先 resetMS，再统一走 setMatchContext 收口分流标记
      resetMS(userId);
      lastArenaStamp = Math.max(Date.now(), lastArenaStamp + 1);
      if (isKf && !(await db_get('members',{userId})).length) await require('./auth').initStarterMembers(userId);
      if (!isKf && listed) opponent = {...listed,kfPlayerId:listed.arenaId || listed.playerId};
      const match = await buildArenaMatchData(userId, opponent, isKf, lastArenaStamp);
      const binding = bound ? { bindMatchId: 1 } : {};
      Object.assign(match.data, binding);
      setMatchContext(userId, isKf ? 'kfArena' : 'arena', {
        arenaPending: {
          matchId: match.data.matchId, ...binding,
          arenaId: opponent.kfPlayerId || opponent.playerId || '',
          targetRank: opponent.rank || targetRank || 0,
          // 只冻结服务端本轮列出的对手，旧包临时生成的 targetRank 不作为夺位奖励凭据。
          ...(listed ? { opponent: listed } : {}),
        },
      });

      return match;
    }

    // ---- 排位赛结果（客户端赛后回调的是 power@updateFightResult）----
    case 'power@updateFightResult': {
      const ctxRes = getMatchContext(userId);
      if (ctxRes.kind !== 'arena') return null;
      const winFlag = parseInt(q && q.param2) || parseInt(params[1]) || 0;
      const isWin = winFlag > 0;
      const pending = ctxRes.arenaPending || {};
      clearMatchContext(userId);
      const prevRank = st.rank;
      if (isWin) {
        st.continueWin++;
        st.score += 30 + st.continueWin * 5;
        if (st.continueWin >= 3 && st.rank > 1) st.rank--;
      } else {
        st.continueWin = 0;
        st.score = Math.max(0, st.score - 10);
        if (st.rank < 100) st.rank++;
      }
      // 战报记录字段必须够客户端 RankingHistoryLayer / KfPVPMatchHistory 的 setupHistoryItem 用：
      // teamName/vip/strength/badge/lv/clubBadge/isHost/lock/spotKick/serverName/result/rankDiff
      // 缺 badge/strength 会在 editorMgr:getBadge(nil)/Number_toString(nil) 处报错或空白
      const _opp = pending.opponent || st.opponents.find(o => (o.kfPlayerId || o.playerId) === pending.arenaId) || {};
      st.fightRecords.unshift({
        id: String(pending.arenaId || '') + '_' + Date.now(),
        time: Date.now(),
        result: isWin ? '2:0' : '0:1',
        hostScore: isWin ? 2 : 0,
        guestScore: isWin ? 0 : 1,
        arenaId: pending.arenaId || '',
        teamName: _opp.teamName || '未知球队',
        serverName: _opp.serverName || '本地服',
        vip: _opp.vip || 0,
        strength: _opp.strength || 5000,
        badge: normalizeBadge(_opp.badge, 'arena:' + (_opp.teamName || '') + ':' + (pending.arenaId || '')),
        lv: _opp.lv || 30,
        clubBadge: _opp.clubBadge || null,
        playerId: _opp.playerId || pending.arenaId || '',
        kfPlayerId: _opp.kfPlayerId || pending.arenaId || '',
        name: _opp.teamName || '未知球队',
        rank: _opp.rank || st.rank,
        winSide: isWin ? 1 : 0,
        rankDiff: isWin ? (prevRank - st.rank) : (st.rank - prevRank),
        isHost: true,
        isRobot: true,
        lock: 0,
        spotKick: '',
        fightReportId: '',
        formationReportId: '',
      });
      // 上方进入排位结算时已 clearMatchContext(userId)
      // 高评分掉落：客户端 tips.res.10「大师联赛、排位赛赛后获得高评分时有机会获得
      // （可不消耗声望进行赛前特训）」。HTTP 桥只带净胜球（param2），拿不到逐人评分 →
      // 用净胜球近似：≥3 球 40%，普通胜利 15%（TODO_VERIFY，等能拿到评分字段再改）
      let drop = [];
      if (isWin && Math.random() < (winFlag >= 3 ? 0.4 : 0.15)) {
        const pDrop = (await db_get('players', { userId }))[0] || {};
        const curFree = pDrop.freeNormalTrain || 0;
        await db_update('players', { userId }, { freeNormalTrain: curFree + 1 });
        drop = [{ id: 28, type: 28, name: '赛前特训', num: 1, quality: 1, pic: 'icon_normal_train.png' }];
        console.log('[ARENA_DROP] userId=' + userId + ' goal=' + winFlag + ' freeNormalTrain=' + (curFree + 1));
      }
      console.log('[ARENA_RESULT] userId=' + userId + ' win=' + isWin + ' rank=' + st.rank + ' score=' + st.score);
      await require('../task-status').recordGoal(userId, 27);
      return { state: 1, data: { state: 1, star: isWin ? 3 : 0, goals: isWin ? 2 : 0, drop, memberScore: [] } };
    }

    // ---- 战斗结果 ----
    case 'updateFightResult': {
      const pending = getMatchContext(userId).arenaPending;
      const sentId = kfFallback ? pending?.arenaId : q.kfPlayerId || q.arenaId || params[0] || q.param1 || '';
      if (!pending || (sentId && String(sentId) !== String(pending.arenaId))) {
        return { state: 0, data: { msg: '排位比赛与当前对手不一致' } };
      }
      // 新客户端第五位带开场原号。旧场允许省略，但不能忽略显式错号或冲突的别名。
      const ids = [q.matchId, q.param5, params[4]].filter(v => v !== undefined);
      if ((pending.bindMatchId === 1 && !ids.length) ||
          ids.some(id => typeof id !== 'string' || !id || id !== pending.matchId)) {
        return { state: 0, data: { msg: '排位场号与当前比赛不一致' } };
      }
      const arenaId = pending.arenaId;
      // 客户端 rankFightResult 的 param2 是比分字符串（含点球，如 "4:5"），不是 1/0
      const resultRaw = String((kfFallback ? q.goal : q.result) ?? params[1] ?? q.param2 ?? '');
      const statStr = (q && q.stat) || params[2] || '{}';
      const memberScoreStr = (q && q.memberScore) || params[3] || '{}';

      let stat = {};
      try { stat = JSON.parse(statStr); } catch (e) {}
      let memberScore = {};
      try { memberScore = JSON.parse(memberScoreStr); } catch (e) {}

      let result;
      let hostScore = 0, guestScore = 0;
      const scoreMatch = resultRaw.match(/^(\d+)\s*[:：]\s*(\d+)$/);
      if (scoreMatch
          ? !scoreMatch.slice(1).every(n => Number.isSafeInteger(Number(n)))
          : !(isKf ? /^-?\d+$/.test(resultRaw) : /^(?:-1|0|1)$/.test(resultRaw))) {
        return { state: 0, data: { msg: '排位赛果无效' } };
      }
      if (scoreMatch) {
        hostScore = parseInt(scoreMatch[1]);
        guestScore = parseInt(scoreMatch[2]);
        result = hostScore > guestScore ? 1 : (hostScore === guestScore ? 0 : -1);
      } else {
        result = kfFallback ? Math.sign(Number(resultRaw)) : parseInt(resultRaw) || 0;
        hostScore = stat.hostScore || stat.attScore || (result === 1 ? 2 : 0);
        guestScore = stat.guestScore || stat.defScore || (result === 1 ? 0 : 1);
      }
      console.log('[ARENA_RESULT] raw=' + resultRaw + ' → result=' + result + ' score=' + hostScore + ':' + guestScore);
      const prevRank = integer(st.rank);
      if (prevRank <= 0) return { state: 0, data: { msg: '排位名次无效' } };
      st.rank = prevRank;
      const oldBestRank = integer(st.bestRank) > 0 ? Math.min(prevRank, Number(st.bestRank)) : prevRank;
      const opp = pending.opponent || st.opponents.find(o => String(o.kfPlayerId || o.playerId) === String(arenaId)) || {};
      const oppRank = Math.max(0, integer(opp.rank));

      // 更新连胜 / 排名：排位赛是「夺位」——赢了自己取代对手的排名
      if (result === 1) {
        st.continueWin++;
        st.score += 30 + st.continueWin * 5;
        st.rank = winningRank(prevRank, oppRank, st.continueWin);
      } else {
        st.continueWin = 0;
        st.score = Math.max(0, st.score - 10);
        if (result === 0 && st.rank < 100) st.rank++;
      }
      const climbed = Math.max(0, prevRank - st.rank);
      if (climbed > 0) {
        console.log('[ARENA_RANK] 夺位成功 ' + prevRank + ' → ' + st.rank + ' (对手 ' + (opp.name || arenaId) + ' 第' + oppRank + ')');
      }

      // 构建完整战斗记录（opp 已在上面取过）
      const winSide = result === 1 ? 1 : 0;
      const rankDiff = result === 1 ? (prevRank - st.rank) : (st.rank - prevRank);
      const resultStr = hostScore + ':' + guestScore;

      st.fightRecords.unshift({
        // 73cad3db 按记录 id 查找对手。同毫秒同人重赛沿用各自唯一开场号。
        id: isKf && pending.matchId ? pending.matchId : arenaId + '_' + Date.now(),
        time: Date.now(),
        result: resultStr,
        hostScore,
        guestScore,
        arenaId,
        teamName: opp.teamName || '未知球队',
        vip: opp.vip || 0,
        strength: opp.strength || 5000,
        badge: normalizeBadge(opp.badge, 'arena:rec:' + (opp.arenaId || opp.teamName || arenaId)),
        lv: opp.lv || 30,
        clubBadge: opp.clubBadge || null,
        playerId: opp.playerId || arenaId,
        kfPlayerId: opp.kfPlayerId || arenaId,
        rank: opp.rank || st.rank,
        winSide,
        rankDiff,
        isHost: true,
        isRobot: true,
        fight: 0,
        fightReportId: '',
        formationReportId: '',
        serverName: opp.serverName || '本地服',
        lock: 0,
        spotKick: '',
      });

      // 历史最佳排名更新
      st.bestRank = Math.min(oldBestRank, st.rank);

      // 奖励计算
      // 07f29920:168–196 分别展示教练经验书与实战经验。9199d239:479 跨服将
      // robZan 换成经验书图标并隐藏钻石，沿用赛前显示的数量，不能套本服夺位奖励。
      const award = isKf && result === 1 ? crossReward(opp) : { rankReward: 0, winUpgradeReward: 0 };
      if (!award) return { state: 0, data: { msg: '跨服奖励异常，未结算本场' } };
      const { rankReward: books, winUpgradeReward: exp } = award;
      let robZan = isKf ? books : 0;
      const rewardDiam = !isKf && result === 1 ? 5 + rankDiff : 0;
      const drops = [];
      if (books || exp) {
        const players = await db_get('players', { userId });
        const [{ coachBook = 0, coachBreakExp = 0 } = {}] = players;
        const balance = integer(coachBook), experience = integer(coachBreakExp);
        if (players.length !== 1 || balance < 0 || experience < 0 ||
            !Number.isSafeInteger(balance + books) || !Number.isSafeInteger(experience + exp)) {
          return { state: 0, data: { msg: '请核对教练经验书和实战经验，未结算本场' } };
        }
        if (!await db_update('players', { userId }, {
          ...(books ? { coachBook: balance + books } : {}),
          ...(exp ? { coachBreakExp: experience + exp } : {}),
        })) throw new Error('跨服奖励保存失败');
        if (books) drops.push({ type: 30, name: '教练经验书', num: books });
        if (exp) drops.push({ type: 57, name: '实战经验', num: exp });
      }
      if (rewardDiam) {
        // 9199d239:444 只展示一次。声望、钻石及本场回执在同一事务内提交。
        const [p] = await db_get('players', { userId });
        const credit = reputationCredit(p, REPUTATION.arenaWin);
        const diam = integer(p.diam ?? 0);
        if (!credit || diam < 0 || !Number.isSafeInteger(diam + rewardDiam)) {
          return { state: 0, data: { msg: '声望或钻石余额异常，未结算本场' } };
        }
        robZan = credit.received;
        if (!await db_update('players', { userId }, {
          diam: diam + rewardDiam, ...credit.patch,
        })) throw new Error('排位奖励保存失败');
      }

      if (!isKf) await require('../task-status').recordGoal(userId, 27);
      clearMatchContext(userId);
      return {
        state: 1,
        data: {
          state: 1,
          rank: st.rank,
          afterRank: st.rank,
          beforeRank: prevRank,
          score: st.score,
          continueWin: st.continueWin,
          oldBestRank,
          newBestRank: st.rank < oldBestRank,
          robZan,
          historyTopReward: robZan,
          rewardDiam,
          ...(isKf ? { rankReward: books, winUpgradeReward: exp, drop: drops, memberScore: [],
            star: result === 1 ? 3 : 0, goals: hostScore } : {}),
        },
      };
    }

    // ---- 标记比赛完成 ----
    case 'markGame': {
      return { state: 1, data: { state: 1 } };
    }

    // ---- 购买战斗次数 ----
    case 'buyFightTimes': {
      const cost = 20 + st.buyFightTimes * 10;
      const res = await getPlayerResources(userId);
      if (res.diam < cost) return { state: 0, data: { msg: '钻石不足' } };
      await db_update('players', { userId }, { diam: res.diam - cost });
      st.fightTimes++;
      st.buyFightTimes++;
      return {
        state: 1,
        data: {
          state: 1,
          times: st.fightTimes,
          maxTimes: st.maxTimes,
          buyFightCost: 20 + st.buyFightTimes * 10,
        },
      };
    }

    // ---- 清除战斗 CD ----
    case 'clearRefightCD': {
      st.fightCD = 0;
      st.lastFightTime = Date.now();
      return { state: 1, data: { state: 1 } };
    }

    // ---- 获取排名奖励 ----
    case 'getRankReward': {
      if (!isKf) {
        // 新包带日期或 streak 防止重试串领。旧包无参优先领取既有三连胜。
        const keys = [q.rewardDay, q.param1, params[0]].filter(v => v !== undefined);
        const requested = keys.length ? keys[0] : integer(st.continueWin) >= 3 && !st.streakClaimed ? 'streak' : window.day;
        if (keys.some(v => v !== requested) || (requested !== 'streak' && (!window.day || requested !== window.day))) {
          return { state: 0, data: { msg: '当前没有该期排名奖励' } };
        }
        if (requested !== 'streak') {
          const rewards = nightReward(st.nightReward.rank);
          const [p] = await db_get('players', { userId });
          const diam = integer(p?.diam);
          const credit = p && reputationCredit(p, rewards[1].num);
          if (!credit || diam < 0 || !Number.isSafeInteger(diam + rewards[0].num)) {
            return { state: 0, data: { msg: '请核对声望及钻石余额' } };
          }
          if (!await db_update('players', { userId }, { diam: diam + rewards[0].num, ...credit.patch })) {
            throw new Error('名次奖励保存失败');
          }
          rewards[1].num = credit.received;
          st.nightReward.claimed = true;
          return { state: 1, data: { rewards, rewardDay: window.day, rank: st.nightReward.rank } };
        }
      }
      if (integer(st.continueWin) < 3 || st.streakClaimed) return { state: 0, data: { msg: '暂无可领取奖励' } };
      const [p] = await db_get('players', { userId });
      const balance = integer(p?.diam), coins = integer(p?.gold);
      const score = integer(st.score), rank = integer(st.rank);
      const diam = 10 + Math.floor(rank / 10);
      const gold = 1000 + score;
      if (rank <= 0 || score < 0 || balance < 0 || coins < 0 ||
          !Number.isSafeInteger(balance + diam) || !Number.isSafeInteger(coins + gold)) {
        return { state: 0, data: { msg: '请核对连胜记录与余额' } };
      }
      if (!await db_update('players', { userId }, { diam: balance + diam, gold: coins + gold })) {
        throw new Error('连胜奖励保存失败');
      }
      st.streakClaimed = true;
      return { state: 1, data: { rewards: [
        { type: 2, num: diam, desc: '排名奖励钻石' },
        { type: 1, num: gold, desc: '排名奖励金币' },
      ] } };
    }

    // ---- 战斗记录 ----
    case 'fightRecord': {
      // 客户端读的是 data.records（RankingHistoryLayer:240 / KfPVPMatchHistory:292），
      // 直接把数组塞进 data 会 pairs(nil) 崩「战报」页签
      // 73cad3db 对旧记录也会判断 kfPlayerId > 0。失效的机器人不能再挑战。
      if (!isKf) return { state: 1, data: { records: st.fightRecords } };
      const list = crossOpponents(st.opponents);
      // 原包 historys[id] 会覆盖同号旧记录。仅唯一战报和唯一在榜对手可反击。
      const counts = new Map();
      for (const r of st.fightRecords) counts.set(String(r.id), (counts.get(String(r.id)) || 0) + 1);
      const records = st.fightRecords.map(r => {
        const key = String(r.kfPlayerId || r.arenaId || '');
        const matches = list.filter((o,i) => String(o.kfPlayerId) === key || String(st.opponents[i].kfPlayerId) === key);
        const unique = validRecordId(r.id) && counts.get(String(r.id)) === 1 && matches.length === 1;
        return {...r, kfPlayerId: unique ? matches[0].kfPlayerId : 0};
      });
      return { state: 1, data: { records } };
    }

    // ---- 排行榜（本地） ----
    case 'rankInfo': {
      // 获取所有玩家数据生成排行榜
      // 客户端 RankingRankLayer.setupRankItem（f9334742:36-97）：
      //   :41 getBadge(slot2.badge)、:43 Label_name = tostring(slot2.teamName)
      //   :47 `if slot2.clubBadge ~= nil then` 显示公会徽章
      //   :74 `if slot2.playerId > 0 then` 把名字换成可点 LinkLabel
      // → playerId 必须是 number（给 'ranker_3' 这类字符串会抛
      //   "attempt to compare string with number"，整行渲染中断 → ListView 只剩
      //   模板行，模板默认文案就是「名字是六个字」）；clubBadge 不要下发。
      const allPlayers = await db_get('players', {});
      const rankedPlayers = allPlayers
        .filter(p => p.userId)
        .map(p => ({
            rank: 0,
            teamName: p.name || '未知球队',
            strength: p.teamWorth || 0,
            lv: p.level || 1,
            vip: p.vip || 0,
            badge: normalizeBadge(p.badge, 'rank:' + p.userId),
            playerId: Number(p.userId) || 0,
            kfPlayerId: Number(p.userId) || 0,
        }))
        .sort((a, b) => b.strength - a.strength)
        .slice(0, 20)
        .map((p, i) => ({ ...p, rank: i + 1 }));

      // 如果不足20人，用假数据补齐
      while (rankedPlayers.length < 20) {
        const i = rankedPlayers.length + 1;
        rankedPlayers.push({
          rank: i,
          teamName: ARENA_TEAM_NAMES[(i - 1) % ARENA_TEAM_NAMES.length] + 'FC',
          strength: 10000 - i * 200 + Math.floor(Math.random() * 500),
          lv: 50 - i,
          vip: Math.max(0, 5 - Math.floor(i / 4)),
          badge: normalizeBadge(null, 'ranker:' + i),
          // NPC 没有真实玩家 id；0 会让客户端走「不可点名字」分支（f9334742:74 的 >0 判定）
          playerId: 0,
          kfPlayerId: 0,
        });
      }
      return { state: 1, data: { ranks: rankedPlayers } };
    }

    // ---- 本服旧别名，跨服 getRankInfo 走上方只读分页 ----
    case 'getRankInfo': {
      // 获取所有玩家数据生成排行榜
      const allPlayers = await db_get('players', {});
      const rankedPlayers = allPlayers
        .filter(p => p.userId)
        .map(p => ({
            rank: 0,
            teamName: p.name || '未知球队',
            teamWorth: p.teamWorth || 0,
            lv: p.level || 1,
            vip: p.vip || 0,
            badge: normalizeBadge(p.badge, 'rank:' + p.userId),
            playerId: Number(p.userId) || 0,
            kfPlayerId: Number(p.userId) || 0,
            serverName: '本地服',
        }))
        .sort((a, b) => b.teamWorth - a.teamWorth)
        .slice(0, 20)
        .map((p, i) => ({ ...p, rank: i + 1 }));

      // 如果不足20人，用假数据补齐
      while (rankedPlayers.length < 20) {
        const i = rankedPlayers.length + 1;
        rankedPlayers.push({
          rank: i,
          teamName: ARENA_TEAM_NAMES[(i - 1) % ARENA_TEAM_NAMES.length] + 'FC',
          teamWorth: 10000 - i * 200 + Math.floor(Math.random() * 500),
          lv: 50 - i,
          vip: Math.max(0, 5 - Math.floor(i / 4)),
          badge: normalizeBadge(null, 'ranker:' + i),
          playerId: 0,
          kfPlayerId: 0,
          serverName: '本地服',
        });
      }
      return { state: 1, data: { rankInfo: rankedPlayers } };
    }

    // ---- 排位商店：进修道具 / 进修礼包 ----
    case 'shopInfo': {
      const pRow = (await db_get('players', { userId }))[0] || {};
      const shopState = readArenaShop(pRow.arenaShop);
      if (!shopState) return { state: 0, data: { msg: '排位商店购买记录异常' } };
      return { state: 1, data: { items: buildArenaShopItems(shopState, st.rank, isKf), refreshCost: 50 } };
    }

    case 'buy': {
      const ids = [q.itemId, q.param1, params[0]].filter(v => v !== undefined).map(integer);
      const itemId = ids[0];
      if (!itemId || ids.some(id => id !== itemId)) return { state: 0, data: { msg: '请重新选择商品' } };
      const pRow = (await db_get('players', { userId }))[0] || {};
      const shopState = readArenaShop(pRow.arenaShop);
      if (!shopState) return { state: 0, data: { msg: '排位商店购买记录异常' } };
      const items = buildArenaShopItems(shopState, st.rank, isKf);
      const slot = items.find(i => i.itemId === itemId);
      // f632f81b:116 对成功回包直接读 drop[1]。
      if (!slot || slot.currNum <= 0) return { state: 0, data: { msg: '商品已售罄或不可购买' } };
      const usePoint = slot.payType === 6;
      const balance = usePoint ? reputationBalance(pRow) : integer(pRow.diam);
      if (balance === null || balance < slot.price) {
        return { state: 0, data: { msg: (usePoint ? '声望' : '钻石') + '不足或余额异常' } };
      }

      // 进修礼包（9201，type=24 skillStudyItem）随机开出一种进修道具（9101~9104，type=19 skillStudy）。
      // 旧实现 `STUDY_ITEM_DEFS[Math.floor(Math.random()*4)]` 取的是前 4 项 —— 含礼包自己、漏 9104，
      // 会「礼包开礼包」，掉落表写错了，这里按 type==19 过滤。
      const studyPool = STUDY_ITEM_DEFS.filter(d => d.type === 19);
      const granted = (itemId === 9201)
        ? studyPool[Math.floor(Math.random() * studyPool.length)]
        : STUDY_ITEM_DEFS.find(d => d.itemId === itemId);

      const bag = inventoryCopy(pRow.equipBag);
      if (!bag || !addStudyItem(bag, granted.itemId, granted.pic, 1)) {
        return { state: 0, data: { msg: '进修物品库存异常，未扣款' } };
      }
      const item = bag[granted.itemId];
      item.name = granted.name;
      item.quality = granted.quality;
      item.state = 0;
      item.equipped = false;
      shopState.bought[itemId] = (shopState.bought[itemId] || 0) + 1;

      if (!await db_update('players', { userId }, {
        ...(usePoint ? { lastPoint: balance, point: balance - slot.price } : { diam: balance - slot.price }),
        equipBag: JSON.stringify(bag),
        arenaShop: JSON.stringify(shopState),
      })) throw new Error('排位购买保存失败');
      const res = await getPlayerResources(userId);
      const after = buildArenaShopItems(shopState, st.rank, isKf).find(i => i.itemId === itemId);
      // drop 结构必须是 [ { drop: [物品] } ]：客户端 handlerBuyItem（decompiled_1apk/hash/
      // f632f81bf77383170e1e962e07910416.lua:113-131）先判 `data.drop[1].drop` 再把 drop[1]（即
      // 这个 wrapper）交给 Equip_playOpenBoxAnim，而后者是按「掉落容器」取 x.drop[1] 当物品
      // （20b5d989:3139-3145）。内层 drop 之前给的是单个对象 → x.drop[1] = nil → 开箱动画 nil 索引。
      return { state: 1, data: {
        state: 1,
        drop: [{ drop: [{ id: granted.itemId, name: granted.name, pic: granted.pic, type: granted.type, quality: granted.quality }], num: 1 }],
        price: slot.price, payType: slot.payType,
        // 购买回执保留旧数值字段，原包进修道具分支按 currNum 更新。
        currNum: after ? after.currNum : 0, hasBuy: after && !after.hasBuy ? 0 : 1,
        buyUpgradeItemTimes: 0,
        gold: res.gold, diam: res.diam,
      }};
    }

    case 'refreshShop': {
      const cost = 50;
      const pRow = (await db_get('players', { userId }))[0] || {};
      if (!readArenaShop(pRow.arenaShop)) return { state: 0, data: { msg: '排位商店购买记录异常' } };
      const diam = integer(pRow.diam);
      if (diam < cost) return { state: 0, data: { msg: '钻石不足或余额异常' } };
      if (!await db_update('players', { userId }, {
        diam: diam - cost,
        arenaShop: JSON.stringify({ batch: arenaShopBatch(), bought: {} }),
      })) throw new Error('排位商店刷新保存失败');
      const res = await getPlayerResources(userId);
      return { state: 1, data: { state: 1, items: buildArenaShopItems({ batch: arenaShopBatch(), bought: {} }, st.rank, isKf), refreshCost: cost, diam: res.diam } };
    }

    default:
      return null;
  }
}

// buildArenaMatchData 也被公会挑战（handlers/club.js）复用：客户端 Match 场景对
// Formation_type.rank 与 Formation_type.unionschellenge 走同一套解码与结算分支
module.exports = { handle, buildArenaMatchData, isRecordAction };
