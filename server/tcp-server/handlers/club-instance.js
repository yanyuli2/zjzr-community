'use strict';
// ============================================================
// club@ — 公会副本 + 公会极限挑战
// 复用 instance_stages 种子数据。公会的普通与团体成绩分开记录。
// ============================================================
const { randomInt } = require('node:crypto');
const { energyAfterCost, regenFields } = require('../energy');
const { clubRound, ordinaryStars } = require('../club-round');
const { matchKits } = require('../match-kits');
const { inventoryCopy, addWhole, addBreakMaterial, inventoryConflict } = require('../equipment-inventory');
const fs = require('fs');
const path = require('path');
const { db_get, db_update, db_upsert, getPlayerResources } = require('../db');
const { guildDrops, personalGear } = require('../equip-stage-map');
const { equipPieceByTargetId, equipPieceCount, addEquipPieceToBag, getFull11Players, buildEngineMember, applyTeamExp, formationXToCol, formationLineToRow, getNPCFormation, NPC_FORMATION_ID, getFormationById, assignFormationPositions, generateOpponent, BREAKTHROUGH_EQUIPS } = require('../game-data');
const { stageExpForPlayer } = require('../progression-config');
const { applyCoachClubBonus } = require('../game-data');
const { generateMatchTurns, calcPossession, resetMS, assignMarking, seedMatchRoster } = require('../match-engine');
const { playerBadge, stageBadgeToken } = require('../badges');
const { getCheerDataForMatch } = require('./cheer');
const { getCoachDataForMatch, applyCoachAttrToMembers } = require('./coach');

// ---- 章节定义 ----
const CHAPTERS = {
  1: { name: "红色征程", pic: "china" }, 2: { name: "名将远征", pic: "asia" },
  3: { name: "初步发展", pic: "europe" }, 4: { name: "星月北欧", pic: "laliga" },
  5: { name: "征战南美", pic: "america" }, 6: { name: "冲向欧洲", pic: "europe2" },
  7: { name: "白雪世界杯", pic: "worldcup" }, 8: { name: "欧洲冠军杯", pic: "champions" },
  9: { name: "银河战舰", pic: "galaxy" }, 10: { name: "王朝崛起", pic: "dynasty" },
  11: { name: "传奇之路", pic: "legend" }, 12: { name: "巅峰对决", pic: "summit" },
  13: { name: "世界之巅", pic: "worldtop" }, 14: { name: "宇宙杯", pic: "universe" },
  15: { name: "全明星挑战", pic: "allstar" }, 16: { name: "永恒传说", pic: "eternal" },
  17: { name: "神话时代", pic: "china" }, 18: { name: "星际征途", pic: "asia" },
  19: { name: "远古觉醒", pic: "europe" }, 20: { name: "诸神黄昏", pic: "galaxy" },
  21: { name: "混沌纪元", pic: "universe" }, 22: { name: "创世纪元", pic: "eternal" },
};
const { FORMATIONS, getFormationInfo, buildMatchCheers } = require('../match-builder');

// ---- 装备定义（复用 game-data.js 的 allEquipDefs）----
const { allEquipDefs, equipPositions, EQUIP_POS_NAMES, equipQualityNames } = require('../game-data');

// 玩家已拥有装备 id 集合（背包 ∪ 已穿戴），掉落预览「已获得」计数用（2026-10-31 问题2）
async function ownEquipIds(userId) {
  const ids = new Set();
  try {
    const p = (await db_get('players', { userId }))[0] || {};
    const bag = p.equipBag ? (typeof p.equipBag === 'string' ? JSON.parse(p.equipBag) : p.equipBag) : {};
    for (const k of Object.keys(bag || {})) ids.add(Number(k));
    for (const mr of (await db_get('members', { userId }))) {
      let me = {};
      try { me = typeof mr.equip === 'string' ? JSON.parse(mr.equip || '{}') : (mr.equip || {}); } catch (e) { me = {}; }
      for (const v of Object.values(me)) { if (v && v.id) ids.add(Number(v.id)); }
    }
  } catch (e) { /* ignore */ }
  return ids;
}

const ITEM_INTROS = { 1: "用于购买物品和升级", 3: "提升球队等级", 15: "用于球员训练", 18: "用于探索球员", 36: "用于球员突破", 37: "品质突破道具，满级时消耗", 50: "随机获得一件装备" };
// ownIds（可选 Set）：玩家已拥有装备 id → 「已获得」计数。2026-10-31 问题2 修：
// 旧实现非碎片一律 currNum=num||1 + maxNum=1 → 公会副本掉落恒显示「已获得」且触发
// 「满」角标（20b5d989:1204），与个人副本口径相反。现与 game.js.enrichDropItems 同口径。
function enrichDropItems(drops, ownIds) {
  return (drops || []).map(d => {
    const item = { ...d };
    if (item.isPiece) { item.currNum = item.currNum || item.num || 1; item.maxNum = item.maxNum || 1; }
    if (item.type === 5 && !item.isPiece) {
      item.dropType = 26; // client DropTypes.Equip
      // 按 posGroup + starLevel 匹配，或按 pos + quality 兜底
      const candidates = allEquipDefs.filter(eq => {
        if (item.posGroup && item.starLevel) return eq.posGroup === item.posGroup && eq.starLevel === item.starLevel && eq.pos === (item.pos || eq.pos);
        if (item.pos && item.quality) return eq.pos === item.pos && eq.quality === item.quality;
        return eq.quality === item.quality;
      });
      if (candidates.length > 0) { const pick = candidates[0]; Object.assign(item, { id: pick.id, name: pick.name, pic: pick.pic, quality: pick.quality, pos: pick.pos, posGroup: pick.posGroup, starLevel: pick.starLevel, lv: 1, star: 0, breakLv: 0, numFlag: pick.num || 0, att: pick.att, def: pick.def, hp: pick.hp, keep: pick.keep, pass: pick.pass, shoot: pick.shoot, intercept: pick.intercept, endure: pick.endure, resist: pick.resist, kick: pick.kick, intro: pick.intro, equipIntro: pick.equipIntro, intro2: pick.intro2 || pick.equipIntro }); }
      if (ownIds) item.currNum = ownIds.has(item.id) ? 1 : 0;
      delete item.maxNum;
    }
    // 资源条目：数值角标 + intro 带数值（2026-10-31 问题2「长按获取具体数值」）
    if (!item.isPiece && item.type !== 5 && item.type !== 37 && item.type !== 3 && item.type !== 12) {
      item.num = item.num || 1;
      item.currNum = 1;
      delete item.maxNum;
      item.intro = (item.name || '') + ' ×' + item.num + (ITEM_INTROS[item.type] ? '，' + ITEM_INTROS[item.type] : '，副本掉落资源');
    }
    // 突破装备（type=37）：按 breakId 匹配 BREAKTHROUGH_EQUIPS
    if (item.type === 37 && item.breakId) {
      item.dropType = 72; // client DropTypes.equipBreak
      const be = BREAKTHROUGH_EQUIPS.find(e => e.id === item.breakId);
      if (be) { Object.assign(item, { id: be.id, name: be.name, pic: be.pic, quality: be.quality, intro: be.intro }); }
    }
    if (!item.intro) item.intro = ITEM_INTROS[item.type] || '';
    return item;
  });
}

// ---- 掉落滚动 ----
function rollStageDrops(stage, stormMultiplier) {
  const drops = [];
  const stageDropArr = guildDrops(stage);
  for (const d of stageDropArr) {
    const rate = Math.min(1.0, (d.dropRate || 1.0) * (stormMultiplier || 1.0));
    if (d.type === 1 || d.type === 3) {
      drops.push({ type: d.type, id: d.type, name: d.name, pic: d.pic, num: d.num, quality: d.quality || 1 });
    } else if (Math.random() < rate) {
      const item = { type: d.type, id: d.type, name: d.name, pic: d.pic, num: d.num || 1, quality: d.quality || 1 };
      if (d.pos) item.pos = d.pos;
      if (d.posGroup) item.posGroup = d.posGroup;
      if (d.starLevel) item.starLevel = d.starLevel;
      if (d.breakId) item.breakId = d.breakId;
      drops.push(item);
    }
  }
  return enrichDropItems(drops);
}

// ---- 构建 matchData（复用 power@enterArmy 逻辑） ----
async function buildInstanceMatchData(userId, powerId, armyId, stage, bound, group) {
  // 已建队但没有球员的旧档仍走统一首发。只有开场校验通过才会到这里。
  let rows = await db_get('members', { userId });
  if (!rows.length) {
    await require('./auth').initStarterMembers(userId);
    rows = await db_get('members', { userId });
  }
  const rows2 = await db_get('players', { userId });
  const playerStep = ((rows2[0] && rows2[0].guideStep) || 't1').split('|')[0];
  const playerFormationId = Number(rows2[0]?.formationId) || 1;
  const full11 = getFull11Players(playerStep, rows.filter(m => m.isSigned), playerFormationId, rows2[0]?.formationMembers, rows2[0]?.legendEquips);
  const playerFORM = getFormationById(playerFormationId);
  const formPos = assignFormationPositions(playerFORM);
  const playerTeam = full11.map((s, i) => buildEngineMember(Object.assign({}, s, { posName: formPos[i] }), full11));
  const attMembers = playerTeam.map((p, i) => ({
    ...p, id: p.memberId, clothes: String((i % 6) + 1),
    y: formationLineToRow(p.line), resistX: p.x,
    isOpen: true, isInMatch: true, isSelf: true, openLv: 1,
    rightFoot: true, rightLine: true, celebrate: '',
  }));
  const opp = generateOpponent(powerId, armyId, stage);
  const defMembers = opp.map((m, i) => ({
    ...m, isSelf: false, clothes: String((i % 6) + 1),
    y: formationLineToRow(m.line), resistX: formationXToCol(m.x), celebrate: '',
  }));
  attMembers.forEach(p => delete p.lineInfo);
  defMembers.forEach(p => delete p.lineInfo);
  assignMarking(attMembers, defMembers);
  assignMarking(defMembers, attMembers);
  const coachData = await getCoachDataForMatch(userId);
  applyCoachClubBonus(attMembers, coachData.clubBonus);
  applyCoachAttrToMembers(attMembers, coachData.coachs, coachData.guildTech);
  // 根据 stageNum 确定比赛模式：1/4/7→进攻(1), 2/5/8→防守(2), 3/6/9→比赛(3)
  const stageNum = stage.stageNum || ((armyId % 1000) || 1);
  const mode = stageMatchMode(stage);   // 与个人副本同一套判定（game.js 导出）
  const diff = (powerId - 1) * 9 + (armyId % 1000);
  const npcQ = Math.min(6, 2 + Math.floor(diff / 3));
  const possession = calcPossession(attMembers, defMembers);
  const totalTime = 180;
  const turnsArr = generateMatchTurns(possession.controlRate, mode);
  // 存入 match state
  const ms = resetMS(userId);
  ms.npcQ = npcQ; ms.mode = mode; ms._mode = mode; ms.totalTurns = turnsArr.length;
  ms.controlRate = possession.controlRate;
  const playerTeamName = (rows2[0] && rows2[0].name) || '本地球队';
  const opponentTeamName = opp.teamName || '对手球队';
  const matchCheers = buildMatchCheers(await getCheerDataForMatch(userId));
  const pFormInfo = getFormationInfo(playerFormationId);
  const nFormInfo = getFormationInfo(NPC_FORMATION_ID);
  const ballOwner = attMembers.length > 0 ? attMembers[0].id : 0;
  const recordInfos = { att: {}, def: {} };
  attMembers.forEach(m => { recordInfos.att[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 }; });
  defMembers.forEach(m => { recordInfos.def[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 }; });
  const kits = matchKits(rows2[0]);
  const attTeamObj = { score: 0, name: playerTeamName, isSelf: true, teamName: playerTeamName, controlRate: possession.controlRate, canChangeNum: 3, badge: playerBadge(rows2[0] && rows2[0].badge, userId), playerId: String(userId), member: attMembers, members: attMembers, coach: coachData.coachs, coachs: coachData.coachs, ...matchCheers.att, clothes: kits.home, formationId: playerFormationId, formationEffect: pFormInfo.structure, formationName: pFormInfo.name };
  const defTeamObj = { score: 0, name: opponentTeamName, isSelf: false, teamName: opponentTeamName, controlRate: 1 - possession.controlRate, canChangeNum: 0, badge: stageBadgeToken(powerId, armyId), playerId: '0', member: defMembers, members: defMembers, coach: [], coachs: [], ...matchCheers.def, clothes: kits.rival, formationId: NPC_FORMATION_ID, formationEffect: nFormInfo.structure, formationName: nFormInfo.name };
  // 本场名单存进 match state（半场/重进复用同一批人，2026-11-01 问题3）
  seedMatchRoster(ms, {
    att: attMembers, def: defMembers, coaches: coachData.coachs, matchCheers,
    controlRate: possession.controlRate, mode: mode, turns: turnsArr,
    attName: playerTeamName, defName: opponentTeamName,
    attBadge: attTeamObj.badge, defBadge: defTeamObj.badge,
    formationId: playerFormationId, defFormationId: NPC_FORMATION_ID,
    attFormationEffect: pFormInfo.structure, defFormationEffect: nFormInfo.structure,
  });
  const attTurnCount = turnsArr.filter(function(t){return t.attSide===1;}).length;
  const defTurnCount = turnsArr.filter(function(t){return t.attSide===2;}).length;

  const matchId = 'club_' + userId + '_' + powerId + '_' + armyId + '_' + randomInt(1, 2 ** 48);
  ms.matchId = matchId;
  ms.powerId = powerId;
  ms.armyId = armyId;
  if (bound) ms.clubRound = { powerId, armyId, matchId, bindMatchId: 1, type: group ? 14 : 6 };
  const innerData = {
    matchId, uuid: String(userId), powerId, armyId, ...(bound ? { bindMatchId: 1 } : {}),
    totalTime, guestRate: 1 - possession.controlRate, hostRate: possession.controlRate, controlRate: possession.controlRate, attType: mode, ballOwner,
    attTurn: attTurnCount, defTurn: defTurnCount, turns: turnsArr, targetId: String(userId),
    attCheerSkills: [], defCheerSkills: [],
    recordInfos, gameState: 0, cd: 30,
    teamData: {
      attTeam: attTeamObj, defTeam: defTeamObj,
      attTurn: attTurnCount, defTurn: defTurnCount,
    },
    hostTeam: {
      attTeam: attTeamObj, defTeam: defTeamObj,
      attTurn: attTurnCount, defTurn: defTurnCount,
    },
    guestTeam: { clothes: kits.rival, name: opponentTeamName, teamName: opponentTeamName, formationId: NPC_FORMATION_ID, member: defMembers, members: defMembers, coach: [], coachs: [], ...matchCheers.def },
  };
  // 客户端 MatchController.decodeMatchData 对「非 leagueMatch/pvp/extremeChina/gloryCup/coachBook」
  // 的类型（公会副本算 att/def/match 三种训练模式之一）读的是 data 顶层的 attTeam/defTeam
  // （915a64b9 decodeMatchData）→ 必须在 data 里也镜像一份，否则报 attempt to index field 'attTeam'
  innerData.attTeam = attTeamObj;
  innerData.defTeam = defTeamObj;
  // 顶层字段给回调读取，data 给 MatchController 读取
  return {
    state: 1,
    attTeam: attTeamObj, defTeam: defTeamObj,
    attType: mode, isAttack: true, myFormationList: FORMATIONS, formationId: playerFormationId,
    myCoachs: coachData.myCoachs,
    data: innerData,
  };
}

// 团体挑战的「当前挑战」状态存在 clubs.extreme（全公会共享）。
// e3202e44:112–114、159–172、200–220。详情顶层 state 控制按钮，
// challengeArmy 单独提供公会正在挑战的关卡及切换提示。
async function setGroupState(clubId, extreme) {
  await db_update('clubs', { id: clubId }, { extreme });
}

function counter(value, fallback = -1) {
  if (value === undefined) return fallback;
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : -1;
}
function quickStatus(progress, stage, attState) {
  const daily = dailyAttacks(progress);
  const reset = progress?.attackDay && progress.attackDay !== daily.attackDay;
  const usedQuick = counter(reset ? undefined : progress?.quickAttUsed, 0);
  const left = counter(reset ? undefined : progress?.leftNum, counter(stage.leftNum, 99));
  const maxQuick = counter(attState?.maxQuickAtt, 99);
  if (stars(progress) < 0 || maxQuick < 0 || usedQuick < 0 || left < 0) return null;
  return { daily, usedQuick, left, maxQuick };
}
function stars(row, field = 'star') {
  const n = counter(row?.[field], 0);
  return n <= 3 ? n : -1;
}
function invalidProgress() {
  return { state: 0, data: { msg: '公会副本记录异常，未扣费或发奖' } };
}

// e3202e44.setupRecordItem 拆队名|主:客|队徽，不能把旧星级或坏行当成比分。
function recentScores(gs) {
  const text = gs?.recentGoal;
  if (text == null || text === '') return '';
  if (typeof text !== 'string' || !text.split(',').every(row => /^[^|,\r\n]+\|\d+:\d+\|[^|,\r\n]+$/.test(row))) return null;
  return text;
}

// 本地附加字段。防止在确认弹窗停留期间其他队员已改变进度，或已换场。
function groupConfirmation(clubId, gs, target) {
  if (!gs || counter(gs.state) !== 1) return undefined;
  const parts = [counter(clubId), counter(gs.armyId), counter(gs.roundId ?? gs.at, 0), counter(gs.process, 0), target];
  return parts.includes(-1) ? undefined : 'g_' + parts.join('_');
}
function activeGroup(gs, aid) {
  const process = counter(gs.process, 0);
  const maxProcess = counter(gs.maxProcess);
  const recentGoal = recentScores(gs);
  if (counter(gs.armyId) !== aid || counter(gs.state) !== 1 || process < 0 ||
      maxProcess <= process || recentGoal === null) return null;
  return { ...gs, process, maxProcess, recentGoal };
}

// 公会红茶（公会副本每次挑战消耗）：客户端把它显示成「我的红茶」，来自 data.playerHonor
// 来源（用户 2026-10-28 说明）：**只能通过公会挑战（打其他公会成员）获得**，见 handlers/club.js club@updateChellengeResult
// 所以新玩家默认 0 —— 不去公会挑战就没有红茶，公会副本也打不了
// 数值（每场给多少、每关扣多少）素材里查不到 → TODO_VERIFY
const DEFAULT_CLUB_TEA = 0; // TODO_VERIFY

// 公会荣誉 / 玩家贡献：客户端 UnionsInstanceChapter.setupUnionsInfo 直接显示这两个数
//   （c5fb3594:129-132 → data.clubHonor / data.playerHonor）
// 原来这里写死 clubHonor:0、playerHonor:player.energy（拿体力冒充贡献）→ 页面上公会荣誉永远 0
async function getClubHonorInfo(userId) {
  const player = (await db_get('players', { userId }))[0] || {};
  if (!player.clubId) return { clubHonor: 0, playerHonor: 0 };
  const club = await require('./club').getMyClub(player);
  const clubHonor = club?.honor || 0;
  const tea = (player.clubTea !== undefined) ? player.clubTea : DEFAULT_CLUB_TEA;
  return { clubHonor, playerHonor: tea };
}

// 公会副本 / 团体挑战用独立的进度集合。
// 原来读写的是个人副本的 instance_progress → 个人副本打过的关卡会让公会副本显示
// 「今日挑战已用完，请明日再战」，两个系统不该共享进度。
const PROGRESS_COL = 'club_instance_progress';
// 关卡比赛模式判定与个人副本共用（game.js），避免训练/比赛两种版式不一致
const { stageMatchMode, dailyAttacks } = require('./game');

// 普通公会没有副材切换。预览、开场预检、胜场和快攻都按同关个人主材取五个。
// 13b41ad1:45–54 用 currPiece/maxPiece 显示碎片进度，num 只表示本场数量。
function ordinaryReward(stage, bag, grant, ownIds) {
  const ch = Number(stage.powerId);
  const i = Number(stage.armyId) - ch * 1000;
  if (!Number.isInteger(ch) || ch < 1 || ch > 39 || !Number.isInteger(i) || i < 1 || i > 9) return null;
  const [main] = personalGear(ch, i);
  const def = allEquipDefs.find(e => e.id === main.id);
  if (!def) return null;
  const num = 5;
  const { id, name, pic, quality, pos, posGroup, starLevel, intro, equipIntro } = def;
  const item = { type: 5, dropType: 26, id, name, pic, quality, pos, posGroup, starLevel, intro, equipIntro, num };
  if (!main.isPiece) {
    if (grant && !addWhole(bag, { ...def, type: 5, state: 0 }, num)) return null;
    if (ownIds) item.currNum = ownIds.has(id) ? 1 : 0;
    for (const key of ['att', 'def', 'hp', 'keep', 'pass', 'shoot', 'intercept', 'endure', 'resist', 'kick']) item[key] = def[key];
    item.intro2 = def.intro2 || equipIntro;
    return [{ ...item, equipPicList: [def.pic], memberType: 0, breakStar: 0, lv: def.quality * 2 }];
  }
  const piece = equipPieceByTargetId[main.id];
  if (!piece) return null;
  const old = bag[piece.id];
  let count = old === undefined ? 0 : equipPieceCount(old, piece.id);
  if (count < 0) return null;
  if (grant) {
    const saved = addEquipPieceToBag(bag, main.id, num);
    if (!saved) return null;
    count = saved.pieceNum;
    if (old) bag[piece.id] = { ...old, ...saved };
  }
  return [{ ...item, name: piece.name, isPiece: true, pieceId: piece.id, combineByPiece: true,
    pieceNum: count, currPiece: count, maxPiece: piece.maxNum, combine: [{ num: count, maxNum: piece.maxNum }] }];
}

// 团体场保留原表、概率与单件数量。
function grantGroupEquipment(bag, stage, groupStar) {
  const amount = 1;
  const drops = guildDrops(stage);
  const result = [];
  const gear = drops.find(d => d.type === 5);
  if (gear && Math.random() < (groupStar >= 3 ? 1 : 0.3)) {
    const [item] = enrichDropItems([{ ...gear, type: 5, num: 1 }]);
    const def = allEquipDefs.find(e => e.id === item.id);
    if (!def || !addWhole(bag, { ...def, type: 5, state: 0 }, amount)) return null;
    result.push({ type: 5, id: def.id, name: def.name, pic: def.pic, quality: def.quality, num: amount,
      equipPicList: [def.pic], memberType: 0, breakStar: 0, lv: (def.quality || 1) * 2 });
  }
  // 仅沿用公会旧表明记的 breakId；主线 type=36 预览不据此额外发放。
  const material = drops.find(d => d.type === 37);
  if (material && Math.random() < (material.dropRate || 0.15)) {
    const def = BREAKTHROUGH_EQUIPS.find(e => e.id === material.breakId);
    if (!def || !addBreakMaterial(bag, def.id, amount)) return null;
    result.unshift({ type: 37, id: def.id, name: def.name, pic: def.pic, quality: def.quality, num: amount, intro: def.intro });
  }
  return result;
}

// ---- 主处理 ----
const GROUP_DEBUG_EMPTY = false;  // 二分定位开关，正常为 false

async function handle(action, params, userId, q) {
  q = q || {};

  // === club@startClubPower ===
  if (action === 'club@startClubPower') {
    return { state: 1, data: { state: 1 } };
  }

  // === club@getClubPowerInfo ===
  if (action === 'club@getClubPowerInfo') {
    let pid = parseInt(q.page) || parseInt(params[0]) || 1;
    if (pid === 0) pid = 1;
    const totalChapters = Object.keys(CHAPTERS).length;
    const ch = CHAPTERS[pid] || { name: "第" + pid + "章", pic: "china" };
    const progress = await db_get(PROGRESS_COL, { userId, powerId: pid });
    const cleared = new Map(progress.map(p => [p.armyId, ordinaryStars(p)]));
    const armyList = [];
    for (let i = 1; i <= 9; i++) {
      const aid = pid * 1000 + i;
      const star = cleared.get(aid) || 0;
      armyList.push({
        currAttack: false, id: aid, attackState: 1,
        clothes: String(Math.min(i, 6)),
        openLv: Math.max(1, ((pid - 1) * 10 + i) - 5),
        attacked: star > 0, star,
        needHonor: 0,   // setupArmy 会读 needHonor，缺了界面显示 "nil"
      });
    }
    const honorInfo = await getClubHonorInfo(userId);
    return { state: 1, data: {
      powerInfo: { id: pid, page: pid, powerSize: totalChapters, state: 1, pic: ch.pic, name: ch.name, armyList },
      clubHonor: honorInfo.clubHonor, playerHonor: honorInfo.playerHonor,
    }};
  }

  // === club@getClubArmyInfo ===
  if (action === 'club@getClubArmyInfo') {
    const round = clubRound(false, false, params, q);
    if (!round) return { state: 0, data: { msg: '公会关卡编号不符' } };
    const { powerId: pid, armyId: aid } = round;
    const [stage] = await db_get('instance_stages', { powerId: pid, armyId: aid });
    if (!stage) return { state: 0, data: { msg: '公会关卡不存在' } };
    const progress = await db_get(PROGRESS_COL, { userId, powerId: pid, armyId: aid });
    const p = progress[0];
    const attState = typeof stage.attState === 'string' ? JSON.parse(stage.attState) : (stage.attState || { freeStormTimes: 0, maxStorm: 10, maxQuickAtt: 99, quickCost: 0, stormCost: 50 });
    const player = (await db_get('players', { userId }))[0] || {};
    const bag = inventoryCopy(player.equipBag);
    const drops = bag && ordinaryReward(stage, bag, false, await ownEquipIds(userId));
    if (!drops) return inventoryConflict();
    const { teamName: opponentName, recommendPower } = generateOpponent(pid, aid, stage);
    const status = quickStatus(p, stage, attState);
    if (!status) return invalidProgress();
    const { usedQuick, maxQuick, left } = status;
    return { state: 1, data: {
      armyInfo: {
        id: aid, powerId: pid, name: opponentName, attType: stageMatchMode(stage),
        description: stage.description || '', opponentTeamName: stage.opponentName || '对手球队',
        stageName: stage.stageName || '', stageNum: stage.stageNum || 0,
        cost: stage.cost ?? 5, star: ordinaryStars(p), leftNum: left,
        fightState: 1, attState, drop: drops,
        banSkills: typeof stage.banSkills === 'string' ? JSON.parse(stage.banSkills) : (stage.banSkills || {}), quickAttCD: stage.quickAttCD || 0,
        recommendPower, openLv: stage.openLv || 1,
        enemyQuality: stage.enemyQuality || 1, enemyScale: stage.enemyScale || 1,
        goldReward: stage.goldReward || 0, expReward: stage.expReward || 0,
        clothes: stage.clothes || '', starDrop: stage.starDrop || null,
        quickAttTimes: Math.max(0, maxQuick - usedQuick),
        quickAttCost: attState.quickCost || 0,
        // 队徽必须是真实球队徽章 token（2026-11-01 用户问题6）；'0'/'1' 是通用 FC 占位图
        attpic: playerBadge((player && player.badge), userId), defpic: stageBadgeToken(pid, aid),
        fightReportId: p ? (p.fightReportId || '') : '', formationReportId: p ? (p.formationReportId || '') : '',
        hasReport: !!(p && p.fightReportId),
        bestScore: ordinaryStars(p), bestPlayerName: '', bestTeam: '',
        // 注意：Lua 里 0 是 truthy，客户端写的是 `if slot1.noMoreTimes then 显示「今日挑战已用完」`
        // （13b41ad1:200）→ 这里必须返回布尔 false；返回 0 会被当成「次数用完」
        noMoreTimes: usedQuick >= maxQuick || left === 0,
        armyState: 0,
      },
      playerHonor: (await getClubHonorInfo(userId)).playerHonor,
    }};
  }

  // === club@enterArmy ===
  if (action === 'club@enterArmy') {
    const { powerId: pid, armyId: aid, bound } = clubRound(false, false, params, q);
    // 红茶校验：客户端 onAttack 会先比 playerTea/costTea（13b41ad1 onAttack），
    // 但服务端也要兜一层，避免直连请求绕过
    const pTea = (await db_get('players', { userId }))[0] || {};
    const stageRow = (await db_get('instance_stages', { powerId: pid, armyId: aid }))[0];
    if (!stageRow) return { state: 0, data: { msg: '公会关卡不存在' } };
    const costTea = counter(stageRow.cost, 5);
    const tea = counter(pTea.clubTea, DEFAULT_CLUB_TEA);
    const progress = (await db_get(PROGRESS_COL, { userId, powerId: pid, armyId: aid }))[0];
    if (tea < 0 || costTea < 0 || stars(progress) < 0) return invalidProgress();
    if (tea < costTea) return { state: 0, data: { msg: '红茶不足：本次挑战需要 ' + costTea + ' 红茶' } };
    const preview = inventoryCopy(pTea.equipBag);
    if (!preview || !ordinaryReward(stageRow, preview, true)) return inventoryConflict();
    await db_update('players', { userId }, { clubTea: tea - costTea });
    console.log('[CLUB] enterArmy tea ' + tea + '→' + (tea - costTea) + ' pid=' + pid + ' aid=' + aid);
    return buildInstanceMatchData(userId, pid, aid, stageRow, bound, false);
  }

  // === club@updateFightResult ===
  if (action === 'club@updateFightResult') {
    // 915a64b9:2345–2363，客户端已经执行 resultEvaluation，与主线共用星级口径。
    const { powerId: pid, armyId: aid, stars: star } = clubRound(false, true, params, q);
    const goals = star;
    // 只升不降
    const existing = (await db_get(PROGRESS_COL, { userId, powerId: pid, armyId: aid }))[0];
    if (stars(existing) < 0) return invalidProgress();
    const finalStar = Math.max(stars(existing), star);
    const p = (await db_get('players', { userId }))[0];
    if (p) {
      const stage = (await db_get('instance_stages', { powerId: pid, armyId: aid }))[0];
      const bag = inventoryCopy(p.equipBag);
      const dropList = star > 0 ? bag && stage && ordinaryReward(stage, bag, true) : [];
      if (!dropList) return inventoryConflict();
      if (dropList.length) await db_update('players', { userId }, { equipBag: JSON.stringify(bag) });
      await db_upsert(PROGRESS_COL, { userId, powerId: pid, armyId: aid }, { star: finalStar, attacked: 1 });
      const res = await getPlayerResources(userId);
      return { state: 1, data: {
        state: 1, star: finalStar, goals,
        drop: dropList,
        memberScore: [{ memberId: 0, score: star * 20 }],
        gold: res.gold, diam: res.diam, energy: res.energy
      }};
    }
    return { state: 0, data: { msg: '球队不存在' } };
  }

  // === club@batchFight ===
  if (action === 'club@batchFight') {
    const batch = clubRound(false, 'batch', params, q);
    if (!batch) return { state: 0, data: { msg: '公会快攻关卡或次数不符' } };
    const { powerId: pid, armyId: aid, num } = batch;
    const stageRows = await db_get('instance_stages', { powerId: pid, armyId: aid });
    const stage = stageRows[0];
    if (!stage) return { state: 1, data: { state: 1, drop: null, tipType: 1 } };
    const p = (await db_get('players', { userId }))[0];
    if (!p) return { state: 0, data: { msg: '球队不存在' } };
    const tea = counter(p.clubTea, DEFAULT_CLUB_TEA);
    const teaCost = counter(stage.cost, 5) * num;
    if (tea < 0 || teaCost < 0 || !Number.isSafeInteger(teaCost)) return invalidProgress();
    if (tea < teaCost) return { state: 1, data: { state: 1, drop: null, tipType: 5 } };
    const progress = (await db_get(PROGRESS_COL, { userId, powerId: pid, armyId: aid }))[0] || {};
    if (!ordinaryStars(progress)) return { state: 1, data: { state: 1, drop: null, tipType: 1 } };
    const attState = typeof stage.attState === 'string' ? JSON.parse(stage.attState) : (stage.attState || {});
    const status = quickStatus(progress, stage, attState);
    if (!status) return invalidProgress();
    const { daily, usedQuick, left, maxQuick } = status;
    if (num > left || usedQuick + num > maxQuick) return { state: 1, data: { state: 1, drop: null, tipType: 5 } };
    const allDrops = [];
    const bag = inventoryCopy(p.equipBag);
    if (!bag) return inventoryConflict();
    for (let i = 0; i < num; i++) {
      const drops = ordinaryReward(stage, bag, true);
      if (!drops) return inventoryConflict();
      allDrops.push(...drops);
    }
    const newLeftNum = left - num;
    await db_update('players', { userId }, { clubTea: tea - teaCost,
      ...(allDrops.length ? { equipBag: JSON.stringify(bag) } : {}) });
    await db_upsert(PROGRESS_COL, { userId, powerId: pid, armyId: aid }, { ...daily, attacked: 1, quickAttUsed: usedQuick + num, leftNum: newLeftNum });
    const res = await getPlayerResources(userId);
    return { state: 1, data: { state: 1, drop: allDrops, leftNum: newLeftNum, quickLeftNum: Math.max(0, maxQuick - usedQuick - num), fightState: 1, tipType: 0, gold: res.gold, diam: res.diam, energy: res.energy } };
  }

  // === club@getGroupPowerInfo ===
  if (action === 'club@getGroupPowerInfo') {
    const pid = parseInt(q.powerId) || parseInt(params[0]) || 1;
    const ch = CHAPTERS[pid] || { name: '第' + pid + '章', pic: 'china' };
    const allProgress = await db_get(PROGRESS_COL, { userId, powerId: pid });
    const progressMap = {};
    for (const pr0 of allProgress) progressMap[pr0.armyId] = pr0;
    // 团体挑战章节层 UnionsExtremePower（7dee2432）读的是 data 顶层字段：
    //   powerId / currMaxPowerId / pic / state / armyList；
    //   armyList 最多 6 个，每个读 armyId / clothes / openLv / attacked / canAttack / currAttack / needHonor / state / pass
    // 原来我们回 { powerInfo: {..., armyList 9 个} } → 客户端 currMaxPowerId 为 nil，页数是 0，画面全空。
    const chapterCount = Object.keys(CHAPTERS).length || 1;
    const armyList = [];
    for (let i = 1; i <= 6; i++) {
      const aid = pid * 1000 + i;
      const pr = progressMap[aid] || {};
      const groupStar = stars(pr, 'groupStar');
      if (groupStar < 0) return invalidProgress();
      const stageRows = await db_get('instance_stages', { powerId: pid, armyId: aid });
      const stage = stageRows[0] || {};
      armyList.push({
        armyId: aid,
        clothes: String(Math.min(i, 6)),
        openLv: stage.openLv || Math.max(1, ((pid - 1) * 10 + i) - 5),
        attacked: pr.groupStar !== undefined,
        canAttack: true,
        currAttack: i === 1,
        needHonor: 0,
        // 说明：客户端 setupArmy（7dee2432:164-197）的 state==0/1 分支会走 Image_number 那条路径，
        // 实测传 0/1 会让整张章节图空白（无报错），传 >=2 则 6 件球衣正常渲染且可点 → 先统一传 2。
        // TODO_VERIFY：等确认是资源缺失还是代码版本差异后，再按真实状态传 0/1。
        state: 2,
        pass: 1,
        star: groupStar,
      });
    }
    const honorInfoG = await getClubHonorInfo(userId);
    return { state: 1, data: {
      powerId: pid, currMaxPowerId: chapterCount, state: 1,
      pic: ch.pic, name: ch.name,
      armyList: GROUP_DEBUG_EMPTY ? [] : armyList,
      clubHonor: honorInfoG.clubHonor, playerHonor: honorInfoG.playerHonor,
    }};
  }

  // === club@getGroupArmyInfo ===
  if (action === 'club@getGroupArmyInfo') {
    const aid = parseInt(q.armyId) || parseInt(params[0]) || 1001;
    const pid = Math.floor(aid / 1000) || 1;
    const stageRows = await db_get('instance_stages', { powerId: pid, armyId: aid });
    const stage = stageRows[0] || {};
    const progress = (await db_get(PROGRESS_COL, { userId, powerId: pid, armyId: aid }))[0] || {};
    const stageDropArr431 = guildDrops(stage);
    const drops = enrichDropItems(stageDropArr431, await ownEquipIds(userId));
    const attState = typeof stage.attState === 'string' ? JSON.parse(stage.attState) : (stage.attState || {});
    if (stars(progress, 'groupStar') < 0) return invalidProgress();
    const leftNum = stage.leftNum ?? 99;
    const pRow = (await db_get('players', { userId }))[0] || {};
    const gs = (await require('./club').getMyClub(pRow))?.extreme;
    const current = counter(gs?.state, 0);
    const isThis = current > 0 && counter(gs?.armyId) === aid;
    if (current < 0 || current > 3 || (isThis && (counter(gs.maxProcess) <= 0 || counter(gs.process, 0) < 0))) return invalidProgress();
    return { state: 1, data: {
      fightReportId: '', formationReportId: '',
      armyState: progress.groupStar !== undefined ? 2 : 0,
      leftTimes: leftNum,
      reopenCost: attState.reopenCost || 0,
      recentGoal: isThis ? (recentScores(gs) || '') : '',
      challengeArmy: { state: current, hasTip: current === 1 && !isThis, armyId: current ? gs.armyId : 0,
        confirm: groupConfirmation(pRow.clubId, gs, aid) },
      autoAttOpen: false,
      drop: drops,
      process: isThis ? counter(gs.process, 0) : 0,
      maxProcess: isThis ? counter(gs.maxProcess) : 1,
      attCd: 0, state: isThis ? current : 0,
      armyBadge: '', armyName: stage.opponentName || '对手球队',
    }};
  }

  // === club@openGroupArmy ===
  if (action === 'club@openGroupArmy' || action === 'club@giveUpGroupArmy') {
    const round = clubRound(true, 'manage', params, q);
    if (!round) return { state: 0, data: { msg: '请核对团体关卡' } };
    const { armyId: aid, powerId: pid } = round;
    const { getMyClub, UNIONS_POS } = require('./club');
    const [player] = await db_get('players', { userId });
    const club = await getMyClub(player);
    if (!club) return { state: 0, data: { msg: '未找到所属公会' } };
    const [stage] = await db_get('instance_stages', { powerId: pid, armyId: aid });
    if (!stage) return { state: 0, data: { msg: '团体关卡不存在' } };
    const gs = club.extreme;
    const state = counter(gs?.state, 0);
    if (round.confirm !== undefined && round.confirm !== groupConfirmation(club.id, gs, aid)) {
      return { state: 0, data: { msg: '团体挑战进度已变更，请刷新后再确认' } };
    }
    if (action === 'club@giveUpGroupArmy') {
      // e3202e44:188–191、294–301 和 4e4b2ce3:323–328。
      if (![UNIONS_POS.fuhuizhang, UNIONS_POS.huizhang].includes(counter(player.clubPos))) {
        return { state: 0, data: { msg: '只有会长或副会长可以放弃团体挑战' } };
      }
      if (!gs || !activeGroup(gs, aid)) return invalidProgress();
      // 只关闭本次公会挑战，保留原记录及成员个人星级、通关和快攻次数。
      await setGroupState(club.id, { ...gs, state: 0 });
      return { state: 1, data: { state: 1 } };
    }
    if (state === 1) {
      if (!activeGroup(gs, counter(gs.armyId))) return invalidProgress();
      if (counter(gs.armyId) === aid) return { state: 1, data: { state: 1 } };
      // 旧包重发没有原场编号，不能静默清掉另一关。
      if (!round.confirm) return { state: 0, data: { msg: '请重新打开关卡，确认切换团体挑战' } };
    } else if (state !== 0 && state !== 3) return invalidProgress();
    // 沿用已有通关值。官网 gg_527 未给出逐关净胜球表，不能从个人星级推算。
    const extreme = { armyId: aid, powerId: pid, state: 1, process: 0, maxProcess: 1, openedBy: userId,
      at: Date.now(), roundId: randomInt(1, 2 ** 48) };
    // NPC 公会初始只存在于内存。按科技和公会挑战同一方式保存完整公会。
    if (club.isNpcClub) await db_upsert('clubs', { id: club.id }, { ...club, extreme });
    else await setGroupState(club.id, extreme);
    return { state: 1, data: { state: 1 } };
  }

  // === club@enterGroupArmy ===
  if (action === 'club@enterGroupArmy') {
    const { powerId: pid, armyId: aid, bound } = clubRound(true, false, params, q);
    const stage = (await db_get('instance_stages', { powerId: pid, armyId: aid }))[0];
    if (!stage) return { state: 0, data: { msg: '团体关卡不存在' } };
    const progress = (await db_get(PROGRESS_COL, { userId, powerId: pid, armyId: aid }))[0];
    const player = (await db_get('players', { userId }))[0];
    const gs = (await require('./club').getMyClub(player))?.extreme;
    if (!player) return { state: 0, data: { msg: '球队不存在' } };
    if (stars(progress) < 0 || stars(progress, 'groupStar') < 0 || (player.clubId && (!gs || !activeGroup(gs, aid)))) return invalidProgress();
    return buildInstanceMatchData(userId, pid, aid, stage, bound, true);
  }

  // === club@updateGroupFightResult ===
  if (action === 'club@updateGroupFightResult') {
    const { powerId: pid, armyId: aid, goals, net: score, value, hasScore } = clubRound(true, true, params, q);
    // 个人掉落仍沿用现有的进球档位。公会进度单独按净胜球计算。
    const star = goals >= 5 ? 3 : goals >= 3 ? 2 : goals >= 1 ? 1 : 0;
    // 只升不降
    const existing = (await db_get(PROGRESS_COL, { userId, powerId: pid, armyId: aid }))[0];
    const previous = stars(existing, 'groupStar');
    if (stars(existing) < 0 || previous < 0) return invalidProgress();
    const finalStar = Math.max(previous, star);
    const p = (await db_get('players', { userId }))[0];
    if (p) {
      const club = await require('./club').getMyClub(p);
      const gs = club?.extreme;
      const next = gs && activeGroup(gs, aid);
      if ((p.clubId && !next) || (next && !Number.isSafeInteger(next.process + score))) return invalidProgress();
      if (next && score > 0) {
        next.process += score;
        next.state = next.process >= next.maxProcess ? 3 : 1;
        if (hasScore) {
          const teamName = String(p.name || '本地球队').replace(/[|,\r\n]/g, ' ');
          const record = [teamName, value, playerBadge(p.badge, userId)].join('|');
          next.recentGoal = [record, next.recentGoal].filter(Boolean).join(',');
        }
      }
      const stage = (await db_get('instance_stages', { powerId: pid, armyId: aid }))[0];
      const baseIdx = (pid - 1) * 9 + (aid % 1000);
      const goldReward = (stage && stage.goldReward) || (300 + baseIdx * 50);
      // 经验带等级限制（与个人副本 rollStageDrops 同口径）：高等级回头刷装备只拿装备不拿经验
      const expReward = stageExpForPlayer((stage && stage.expReward) || (50 + baseIdx * 20), (stage && stage.openLv) || 1, p.level);
      const energyCost = counter(stage?.cost, 5);
      if (energyCost < 0) return invalidProgress();
      // 在内存结算已到期的恢复，满格从扣费时重新计时。库存失败前不落库。
      const now = Date.now();
      const energyFields = energyAfterCost({ ...p, ...regenFields(p, now) }, energyCost, now);
      const bag = inventoryCopy(p.equipBag);
      const equipment = bag && stage && grantGroupEquipment(bag, stage, star);
      if (!equipment) return inventoryConflict();
      const dropList = [
        ...equipment,
        { name: '金币', num: goldReward, type: 1, pic: 'res_icon_1.png', quality: 1 },
        { name: '经验', num: expReward, type: 3, pic: 'icon_exp.png', quality: 1 }
      ];
      const _lv = applyTeamExp(p.level, p.exp, expReward);
      await db_update('players', { userId }, { gold: (p.gold || 0) + goldReward, level: _lv.level, exp: _lv.exp, ...energyFields,
        ...(equipment.length ? { equipBag: JSON.stringify(bag) } : {}) });
      await db_upsert(PROGRESS_COL, { userId, powerId: pid, armyId: aid }, { groupStar: finalStar });
      if (next && score > 0) await setGroupState(club.id, next);
      const res = await getPlayerResources(userId);
      return { state: 1, data: {
        state: 1, star: finalStar, goals, score,
        // 9199d239:569–581 在结果页读取当场进度。回执与奖励一起保存，重试不可串到下一关。
        process: next?.process ?? 0, maxProcess: next?.maxProcess ?? 1,
        drop: dropList,
        memberScore: [{ memberId: 0, score: star * 20 }],
        gold: res.gold, diam: res.diam, energy: res.energy
      }};
    }
    return { state: 0, data: { msg: '球队不存在' } };
  }

  // === club@markGroupArmyGame ===
  if (action === 'club@markGroupArmyGame') {
    // 915a64b9:2181、4.4:2227 未将团体挑战列入中场标记调用。不能虚报已登记。
    return { state: 0, data: { msg: '团体挑战请在终场提交比分' } };
  }

  // === club@getGroupArmyGoalInfo ===
  if (action === 'club@getGroupArmyGoalInfo') {
    const aid = parseInt(q.armyId) || parseInt(params[0]) || 1001;
    const player = (await db_get('players', { userId }))[0];
    const gs = (await require('./club').getMyClub(player))?.extreme;
    const recentGoal = gs?.armyId === aid ? (recentScores(gs) || '') : '';
    return { state: 1, data: { recentGoal } };
  }

  return null;
}

module.exports = { handle };
