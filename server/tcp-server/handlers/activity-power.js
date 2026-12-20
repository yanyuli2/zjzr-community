'use strict';
// ============================================================
// activityPower@ — 极限挑战活动战力系统
// ============================================================

const { matchKits } = require('../match-kits');
const { randomInt } = require('node:crypto');
const db = require('../db');
const { db_get } = db;
const { stageEnergyError } = require('../energy');
const { getFull11Players, buildEngineMember, formationXToCol, formationLineToRow, getFormationById, assignFormationPositions, generateOpponent, applyCoachClubBonus, coachSkill3Info } = require('../game-data');
const { generateMatchTurns, assignMarking, calcPossession, getMS, resetMS, seedMatchRoster } = require('../match-engine');
// 真机补丁只发 paramN，pickOne 按命名参数、paramN、位置参数的顺序读取。
const { pickOne } = require('../params');
const { getCheerDataForMatch } = require('./cheer');
const { getCoachDataForMatch, applyCoachAttrToMembers } = require('./coach');

// 仅保留旧版中国之队存档的展示模板。普通挑战的原服分组对手尚未核实。
const NPC_TEAMS = [
  { pic: 'team_1',  name: '北京国安' },
  { pic: 'team_2',  name: '上海申花' },
  { pic: 'team_3',  name: '广州恒大' },
  { pic: 'team_4',  name: '山东泰山' },
  { pic: 'team_5',  name: '天津津门虎' },
  { pic: 'team_6',  name: '长春亚泰' },
  { pic: 'team_7',  name: '河南嵩山龙门' },
  { pic: 'team_8',  name: '武汉三镇' },
  { pic: 'team_9',  name: '成都蓉城' },
  { pic: 'team_10', name: '浙江FC' },
];

// 客户端以 1..6 选择背景，旧本地名称仍可作为 getInfo 的 type。
const CHALLENGE_TYPES = [
  ['china', '中国超级联赛'], ['england', '英格兰超级联赛'], ['spain', '西班牙甲级联赛'],
  ['germany', '德国甲级联赛'], ['italy', '意大利甲级联赛'], ['france', '法国甲级联赛'],
];
const DIFFICULTIES = 6;
const NEED_PERFECT = 5; // gg_506：六项中五项满星开启中国之队
// 沿用原本地详情的显示值和开场体力预检，不作为收费或发奖依据。
const PREVIEW = { cost: 10, stormCost: 50 };

function reject(msg) {
  return { state: 0, data: { state: 0, msg } };
}

function integer(value) {
  if (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// 保留原本地实战强度与名单。全六组目前共用这个对手，不按活动组号猜排位或俱乐部。
function challengeOpponent() {
  return generateOpponent(1, 1001);
}

// 客户端后续只回传 id，不再带 type。保留第一组原有数字，其他组用本地键区分。
function armyList(type, passRank) {
  return Array.from({ length: DIFFICULTIES }, (_, i) => ({
    id: type === 1 ? i + 1 : type + ':' + (i + 1),
    difficulty: i + 1, state: i <= passRank ? 1 : 0,
  }));
}

function challengeStage(groups, raw) {
  const key = typeof raw === 'string' && /^([2-6]):([1-6])$/.exec(raw);
  const type = key ? Number(key[1]) : 1;
  const difficulty = key ? Number(key[2]) : integer(raw);
  const group = groups[type - 1];
  const stage = armyList(type, group.best.length)[difficulty - 1];
  return { ...group, stage, type, difficulty };
}

// 441ec2bc:529–530,869–870。备战和开场使用同一个 instanceId，预览不创建比赛。
function previewChallenge(progress, id) {
  const { stage, available } = challengeStage(challengeProgress(progress ?? {}).groups, id);
  return available && stage?.state === 1 ? challengeOpponent() : null;
}

function scores(progress, type) {
  // 只有连续的有效胜场才能开启下一档。原档异常时只展示可信前缀，不改写后面的记录。
  const saved = progress.scores?.[type];
  if (!Array.isArray(saved) || saved.length > DIFFICULTIES) return [];
  const best = [];
  for (const value of saved) {
    const goal = integer(value);
    if (!goal || (type !== 6 && goal > 3)) break;
    best.push(goal);
  }
  return best;
}

// 旧档沿用 ap_<uid>_<正整数>。时间戳在同毫秒重开时会重复，场号不能复用当前场或最近回执。
function newMatchId(userId, lastId) {
  const current = getMS(userId).matchId;
  let id;
  do {
    id = 'ap_' + userId + '_' + randomInt(1, 2 ** 48);
  } while (id === current || id === lastId);
  return id;
}

// HTTP 桥同时传 paramN 和位置参数。场号不可按 pickOne 跳过空串或用一个来源覆盖另一个。
function matchesReceipt(params, q, source) {
  const ids = [q?.matchId, q?.param3, params?.[2]].filter(v => v !== undefined);
  if (source?.bindMatchId !== undefined && (source.bindMatchId !== 1 || !ids.length)) return false;
  return ids.every(id => typeof id === 'string' && id === source?.matchId);
}

function validMatchId(matchId, userId) {
  const prefix = 'ap_' + userId + '_';
  return typeof matchId === 'string' && matchId.startsWith(prefix) && integer(matchId.slice(prefix.length)) > 0;
}

// 列表、详情和写入共用一份判断。整档异常不采信任何组，单组异常只保留连续成绩供核对。
function challengeProgress(progress) {
  const attempts = integer(progress.attempts ?? 0);
  const valid = typeof progress === 'object' && !Array.isArray(progress) && attempts !== null
    && (progress.scores == null || (typeof progress.scores === 'object' && !Array.isArray(progress.scores)));
  const groups = CHALLENGE_TYPES.map((_, i) => {
    const saved = progress.scores?.[i + 1];
    const best = valid ? scores(progress, i + 1) : [];
    const intact = valid && (saved === undefined || (Array.isArray(saved) && saved.length === best.length));
    const available = intact && attempts < Number.MAX_SAFE_INTEGER;
    const perfect = available && best.length === DIFFICULTIES && best.every(goal => goal >= 3);
    return { best, intact, available, perfect };
  });
  return { groups, valid, attempts, perfectCount: groups.filter(g => g.perfect).length };
}

async function saveProgress(userId, progress, data) {
  const saved = await db.db_update('players', { userId }, { activityPower: progress });
  if (!saved) return reject('球队不存在');
  return { state: 1, data: { state: 1, ...data } };
}

// ---- 构建完整 matchData ----
const { getFormationInfo, buildMatchCheers } = require('../match-builder');

// 441ec2bc:303–368。来援只进入本关预备名单，开场重新核实好友关系、租期及卡号。
async function challengeLineup(userId, id, player, rows, fid, form) {
  if (!previewChallenge(player.activityPower, id) || String(id).startsWith('6:')) return null;
  const helpers = await require('./friends').getRentHelpers(userId);
  const signed = rows.filter(m=>m.isSigned).concat(helpers);
  const byId = new Map(signed.map(m=>[String(m.memberId),m]));
  const slots = getFormationById(fid);
  const step = (player.guideStep || 't1').split('|')[0];
  const stored = player.challengeLineup;
  let ids = stored?.stage === String(id) && stored.formationId === fid ? stored.ids : null;
  if (form !== undefined) {
    if (typeof form !== 'string') return null;
    const entries = form.split(',');
    const bySlot = new Map();
    if (entries.length !== slots.length) return null;
    for (const entry of entries) {
      const row = /^([1-9]\d*)\|(\d+)\|(\d+)\|\d+\|\d+$/.exec(entry);
      if (!row) return null;
      bySlot.set(row[2] + '|' + row[3],row[1]);
    }
    ids = slots.map(p=>bySlot.get(formationXToCol(p.x) + '|' + p.line));
  }
  const valid = Array.isArray(ids) && ids.length === slots.length && new Set(ids).size === slots.length &&
    ids.every(v=>typeof v === 'string' && byId.has(v));
  if (form !== undefined && !valid) return null;
  const full11 = valid ? getFull11Players(step, signed, fid, ids.map(memberId=>({memberId})), player.legendEquips) :
    getFull11Players(step, rows.filter(m=>m.isSigned), fid, player.formationMembers, player.legendEquips);
  for (const member of full11) member.helpMember = valid && Boolean(byId.get(String(member.memberId))?.helpMember);
  if (form !== undefined) {
    if (full11.some((m,i)=>String(m.memberId)!==ids[i])) return null;
    if (!await db.db_update('players',{userId},{challengeLineup:{stage:String(id),formationId:fid,ids}})) return null;
  }
  return { full11, helpers };
}

async function buildMatchData(userId, activityArmyId, binding, lastId) {
  const rows = await db_get('members', { userId });
  const rows2 = await db_get('players', { userId });
  const playerStep = ((rows2[0] && rows2[0].guideStep) || 't1').split('|')[0];
  const playerFormationId = Number(rows2[0]?.formationId) || 1;
  const setup = await challengeLineup(userId,activityArmyId,rows2[0],rows,playerFormationId);
  const full11 = setup?.full11 || getFull11Players(playerStep, rows.filter(m => m.isSigned), playerFormationId, rows2[0]?.formationMembers, rows2[0]?.legendEquips);
  const playerFORM = getFormationById(playerFormationId);
  const formPos = assignFormationPositions(playerFORM);
  const playerTeam = full11.map((s, i) => buildEngineMember(Object.assign({}, s, { posName: formPos[i] }), full11));
  const attMembers = playerTeam.map((p, i) => ({
    ...p, helpMember: !!full11[i].helpMember, id: p.memberId, clothes: String((i % 6) + 1),
    y: formationLineToRow(p.line), resistX: p.x,
    isOpen: true, isInMatch: true, isSelf: true, openLv: 1,
    rightFoot: true, rightLine: true, celebrate: '',
  }));
  const opp = challengeOpponent();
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
  const totalTime = 180;
  // 控球率按双方球队属性动态计算（2026-10-31 用户口径「控球率不应该锁死」）
  const _possRate = calcPossession(attMembers, defMembers).controlRate;
  const turnsArr = generateMatchTurns(_possRate, 3);
  const playerTeamName = (rows2[0] && rows2[0].name) || '本地球队';
  const opponentTeamName = opp.teamName || '对手球队';
  const matchCheers = buildMatchCheers(await getCheerDataForMatch(userId));
  // 极限中华和联赛同为主场只触发嘲讽（fc11d56f、11e31e5d），本入口没有客队鼓舞。
  matchCheers.att.cheerEffect = [];
  const pFormInfo = getFormationInfo(playerFormationId);
  const nFormInfo = getFormationInfo(opp.formationId);
  const recordInfos = { att: {}, def: {} };
  attMembers.forEach(m => { recordInfos.att[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 }; });
  defMembers.forEach(m => { recordInfos.def[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 }; });
  const kits = matchKits(rows2[0]);
  const attTeamObj = { coachSkill3Info: coachSkill3Info(attMembers, coachData.clubBonus), score: 0, name: playerTeamName, isSelf: true, teamName: playerTeamName, controlRate: _possRate, canChangeNum: 3, badge: '', playerId: String(userId), member: attMembers, members: attMembers, coach: coachData.coachs, coachs: coachData.coachs, ...matchCheers.att, clothes: kits.home, formationId: playerFormationId, formationEffect: pFormInfo.structure, formationName: pFormInfo.name };
  const defTeamObj = { score: 0, name: opponentTeamName, isSelf: false, teamName: opponentTeamName, controlRate: 1 - _possRate, canChangeNum: 0, badge: '', playerId: '0', member: defMembers, members: defMembers, coach: [], coachs: [], ...matchCheers.def, clothes: kits.rival, formationId: opp.formationId, formationEffect: nFormInfo.structure, formationName: nFormInfo.name };
  const matchId = newMatchId(userId, lastId);
  const ms = resetMS(userId);
  Object.assign(ms, { matchId, activityArmyId }, binding);
  seedMatchRoster(ms, {
    formationBase: { clubBonus: coachData.clubBonus },
    att: attMembers, def: defMembers, coaches: coachData.coachs, matchCheers,
    controlRate: _possRate, mode: 3, turns: turnsArr,
    attName: playerTeamName, defName: opponentTeamName,
    formationId: playerFormationId, defFormationId: opp.formationId,
    attFormationEffect: pFormInfo.structure, defFormationEffect: nFormInfo.structure,
  });
  const apAttTurn = turnsArr.filter(function(t){return t.attSide===1;}).length;
  const apDefTurn = turnsArr.filter(function(t){return t.attSide===2;}).length;
  return {
    state: 1, matchId, activityArmyId, ...binding,
    totalTime, guestRate: 1 - _possRate, hostRate: _possRate, controlRate: _possRate, attType: 1, ballOwner: attMembers[0] ? attMembers[0].id : 0,
    attTeam: attTeamObj, defTeam: defTeamObj,
    attTurn: apAttTurn, defTurn: apDefTurn, turns: turnsArr, targetId: String(userId),
    attCheerSkills: [], defCheerSkills: [], myCoachs: coachData.myCoachs,
    recordInfos, isAttack: true, gameState: 0, cd: 30, formationId: playerFormationId,
    teamData: { attTeam: { ...attTeamObj, teamId: String(userId) }, defTeam: { ...defTeamObj, teamId: '0' }, attTurn: apAttTurn, defTurn: apDefTurn },
    hostTeam: { attTeam: { ...attTeamObj, teamId: String(userId) }, defTeam: { ...defTeamObj, teamId: '0' }, attTurn: apAttTurn, defTurn: apDefTurn },
    guestTeam: { ...defTeamObj, teamId: '0' },
  };
}

// ---- 主 handler ----
async function handle(action, params, userId, q) {
  if (!action.startsWith('activityPower@')) return null;
  if (action !== 'activityPower@updateFightResult' && action !== 'activityPower@updateChinaResult') {
    return handleActivity(action, params, userId, q);
  }

  // 此模块未纳入共享 settlement。进度读取、查重和写入同一事务，提交后才消耗开场凭据。
  try {
    const result = await db.matchTransaction(() => handleActivity(action, params, userId, q));
    if (action === 'activityPower@updateFightResult' && result.state === 1) {
      const ms = getMS(userId);
      if (ms.matchId === result.data.matchId) {
        delete ms.activityArmyId;
        delete ms.bindMatchId;
      }
    }
    return result;
  } catch (err) {
    console.error('[activityPower] 保存进度失败', err.message);
    return reject('挑战进度保存失败，请重试');
  }
}

async function handleActivity(action, params, userId, q) {
  const [player] = await db_get('players', { userId });
  if (!player) return reject('球队不存在');
  const progress = player.activityPower ?? {};
  const { groups, valid, attempts, perfectCount } = challengeProgress(progress);
  const arg = (name, index = 0) => pickOne(q, params, name, index);

  if (action === 'activityPower@getList') {
    // 与体力购买的北京时间口径一致。中国队解锁后原包直接用 week 计算排序。
    const week = new Date(Date.now() + 8 * 3600000).getUTCDay() || 7;
    const powerList = CHALLENGE_TYPES.map(([, name], i) => ({
      type: i + 1, name, openDay: i + 1, attType: 1, state: Number(groups[i].available), attackTimes: 0,
      crossFlag: Number(groups[i].perfect),
    }));
    return { state: 1, data: {
      week, powerList, activityList: powerList, crossFlagNum: perfectCount,
      needCrossFlagNum: NEED_PERFECT, chinaAttackTimes: 0,
    } };
  }

  if (action === 'activityPower@getInfo') {
    const value = arg('type');
    const type = integer(value) ?? CHALLENGE_TYPES.findIndex(([key]) => key === value) + 1;
    if (!CHALLENGE_TYPES[type - 1]) return reject('挑战类型无效');
    const { best, available } = groups[type - 1];
    const state = Number(available);
    // fa5b2778 即使有遮罩也会标记 passRank + 1。异常时阻止客户端进入挑战面板。
    const { teamName } = challengeOpponent();
    const stages = armyList(type, available ? best.length : -1).map(stage => ({ ...stage, teamName, defPic: '' }));
    const activityInfo = { armyList: stages, passRank: best.length, state };
    const data = { ...activityInfo, activityInfo };
    if (!available) data.msg = '挑战进度异常，已保留原记录';
    return { state, data };
  }

  if (['activityPower@getFightInfo', 'activityPower@enterArmy', 'activityPower@updateFightResult',
    'activityPower@storm', 'activityPower@batchFight'].includes(action)) {
    const { type, difficulty, best, intact, available, stage } = challengeStage(groups, arg('id'));
    if (!stage) return reject('挑战关卡无效');
    if (stage.state !== 1) return reject('关卡尚未解锁');
    const { id } = stage;
    // 场次达到安全整数上限时只可重读已有回执，不能再开场。
    if (!intact || (!available && action !== 'activityPower@updateFightResult')) {
      return reject('挑战进度异常，无法确认通关，已保留原记录');
    }

    if (action === 'activityPower@getFightInfo') {
      // 普通比赛只记录通关。快攻不显示，stormState=1 保留普通挑战按钮。
      const fightInfo = {
        ...stage, ...PREVIEW, teamName: challengeOpponent().teamName, defPic: '', type, attType: 1, name: CHALLENGE_TYPES[type - 1][1],
        progressOnly: true, banIntro: '', intro: '零次也可普通挑战。体力达标即可，不扣体力。只记进度，不发奖。快攻和强攻未开放。',
        hasReport: false, bestTeam: '', bestPlayerName: '', formationReportId: 0, fightReportId: 0,
        drop: [], batchFight: 0, attackTimes: 0, leftNum: 0, stormState: 1,
      };
      return { state: 1, data: { ...fightInfo, fightInfo } };
    }

    if (action === 'activityPower@updateFightResult') {
      const goal = integer(arg('goal', 1));
      if (goal === null || (type !== 6 && goal > 3)) return reject('挑战成绩无效');
      const ms = getMS(userId);
      if (ms.matchKind) return reject('当前比赛不属于极限挑战');
      // 有新场时，旧回执不能抢先结算。无开场时只允许重读已提交的最后一场。
      const source = ms.activityArmyId != null ? ms : progress.last;
      if (!matchesReceipt(params, q, source)) return reject('挑战场次不符，请确认本场比赛编号');
      const binding = source?.bindMatchId === 1 ? { bindMatchId: 1 } : {};
      if (ms.activityArmyId !== id) {
        // 915a64b9.sendFightResult 定时重发。只重读本队最后一场的同一份回执。
        const last = progress.last;
        const matchId = last?.matchId;
        if (!ms.activityArmyId && last?.id === id && last.goal === goal
            && validMatchId(matchId, userId) && attempts > 0
            && (!ms.matchId || ms.matchId === matchId) && last.passRank === best.length
            && (goal === 0 || best[difficulty - 1] >= goal)) {
          return { state: 1, data: { state: 1, matchId, id, goal, passRank: best.length, ...binding, drop: [] } };
        }
        return reject('挑战未开场、关卡不符或已结算');
      }
      if (!validMatchId(ms.matchId, userId)) return reject('挑战比赛编号无效');
      if (attempts === Number.MAX_SAFE_INTEGER) return reject('挑战场次超出范围');
      // db_get 返回缓存引用，写入成功前不能改原数组或消耗开场凭据。
      const next = best.slice();
      if (goal > 0) next[difficulty - 1] = Math.max(next[difficulty - 1] || 0, goal);
      const last = { matchId: ms.matchId, id, goal, passRank: next.length, ...binding };
      return saveProgress(userId, {
        ...progress, last, scores: { ...progress.scores, [type]: next }, attempts: attempts + 1,
      }, { ...last, drop: [] });
    }

    if (action === 'activityPower@batchFight') {
      const num = integer(arg('num', 1));
      if (!num) return reject('快攻次数无效');
      if (best.length < DIFFICULTIES) return reject('请先通关本项全部难度');
    }
    const error = stageEnergyError(player, PREVIEW);
    if (error) return reject(error);
    if (action === 'activityPower@enterArmy') {
      // 原包只发 id。仅新客户端显式声明 1 才要求结算携带场号，兼容旧调用的附加位置参数。
      const flags = [q?.bindMatchId, q?.param2, params?.[1]].filter(v => v !== undefined).map(integer);
      const bind = flags.includes(1);
      if (flags.includes(null) || flags.some(v => v !== flags[0]) || (q?.bindMatchId !== undefined && !bind)) {
        return reject('挑战场次绑定参数无效');
      }
      const binding = bind ? { bindMatchId: 1 } : {};
      return { state: 1, data: await buildMatchData(userId, id, binding, progress.last?.matchId) };
    }
    if (action === 'activityPower@storm') {
      if (difficulty < 5) return reject('该难度未开放强攻');
      if ((player.diam ?? 0) < PREVIEW.stormCost) return reject('钻石不足');
      return reject('强攻次数、费用和奖励尚未核实，未扣费');
    }
    return reject('快攻次数和奖励尚未核实，未扣费');
  }

  if (action === 'activityPower@markGame') {
    // 915a64b9.markMatchRoundResult 只上报中途比分和剩余回合，不记胜场或发奖励。
    const score = arg('result');
    if (typeof score !== 'string' || !/^\d+:\d+$/.test(score)
        || integer(arg('hostTurn', 2)) === null || integer(arg('guestTurn', 3)) === null) {
      return reject('比赛上报参数无效');
    }
    return { state: 1, data: { state: 1 } };
  }

  if (action === 'activityPower@updateChinaResult') {
    const matchId = arg('matchId');
    const result = integer(arg('result', 1));
    // 原包发主:客比分，没有赛程不能结算。旧版数字回执只保留一次只读成绩，不产生领奖资格。
    const hasStats = params?.length > 2 || ['stat', 'memberScore', 'param3', 'param4'].some(k => q?.[k] !== undefined);
    if (!valid || progress.legacyChina || typeof matchId !== 'string' || !matchId.trim()
        || result === null || result > 2 || hasStats) {
      return reject('没有可结算的中国之队比赛');
    }
    return saveProgress(userId, { ...progress, legacyChina: { matchId, result } }, {});
  }

  if (action === 'activityPower@getChinaInfo' && progress.legacyChina) {
    const { result } = progress.legacyChina;
    const teamName = player.name || '我的球队';
    const wins = Number(result === 1), evens = Number(result === 0);
    const teams = [
      { name: teamName, isSelf: true, goals: 0, fumbles: 0, wins, evens, fails: Number(result === 2), points: 3 * wins + evens },
      ...NPC_TEAMS.slice(0, 7).map(({ name }) => ({
        name, isSelf: false, goals: 0, fumbles: 0, wins: 0, evens: 0, fails: 0, points: 0,
      })),
    ];
    return { state: 1, data: {
      lv: 1, rank: 1, noUpFlag: 0, seasonInfo: { seasonOver: false }, rankInfo: [{ teams }],
      gameInfo: [{
        lv: 1, currRound: 2, MaxTimes: 1, attackTimes: 1, matchId: progress.legacyChina.matchId,
        attTeam: { isSelf: true, pic: 'team_1', name: teamName }, defTeam: { ...NPC_TEAMS[0] },
        drop: [{ type: 22 }], // 6b9002d5.addRewardIcon 只读冠军点类型，不发放数值
      }],
    } };
  }

  if (['activityPower@getChinaInfo', 'activityPower@playGame',
    'activityPower@beginNewSeason', 'activityPower@getCoachReward'].includes(action)) {
    if (perfectCount < NEED_PERFECT) return reject('中国之队尚未解锁');
    return reject(action === 'activityPower@getCoachReward'
      ? '没有已核实的赛季冠军教练奖励' : '中国之队赛程尚未核实');
  }
  return null;
}

module.exports = { handle, previewChallenge, challengeLineup };
