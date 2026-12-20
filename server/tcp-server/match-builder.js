'use strict';
// match-builder.js — 共享的比赛数据构建逻辑（match@enterMatch / activity@coachPlayGame 等复用）
const { matchKits } = require('./match-kits');
const { db_get } = require('./db');
const { getFull11Players, buildMatchMember, buildEngineMember, formationLineToRow, formationXToCol, getNPCFormation, NPC_FORMATION_ID, getFormationById, assignFormationPositions, applyCoachClubBonus, ensureMemberDB, FORMATION_INFOS, getFormationInfo, getFormationEffect, countMemberClubs, formationUnlockState } = require('./game-data');
const { getCheerDataForMatch, buildCheerHud } = require('./handlers/cheer');
const { getCoachDataForMatch, applyCoachAttrToMembers } = require('./handlers/coach');
const { resetMS, generateMatchTurns, assignMarking, seedMatchRoster, calcPossession } = require('./match-engine');

const FORMATIONS = Object.entries(FORMATION_INFOS).map(([id, info]) => ({
  ...info, id: Number(id), formationId: Number(id), formationName: info.name,
}));

// 441ec2bc:71 → 4dee1301:24–71。解锁按当前全队签约情况展示，不限于本场首发。
function buildMatchFormations(level, rows) {
  const counts = countMemberClubs(rows);
  return FORMATIONS.map(f => {
    const { type, ...unlock } = formationUnlockState(f.id, level, counts);
    return { ...f, ...unlock, type: 0, unlockType: type, formationEffect: getFormationEffect(f.id), intro: '', pic: f.structure };
  });
}

// 304099ba 读取受影响一方的 {p,v} 数组。保留 buff 和原始技能给旧界面和 Lua。
// fc11d56f：联赛主场不触发己方鼓舞。联赛缺少客队快照时无法计算客队合计。
function buildMatchCheers({ cheerLeading, cheers, cheerEffect }, league = false) {
  return {
    att: { cheerLeading, cheers, buff: cheerEffect, cheerEffect: league ? [] : buildCheerHud(cheerEffect) },
    def: { cheerLeading: [], cheers: [], buff: {}, cheerEffect: league ? [] : buildCheerHud({}, cheerLeading) },
  };
}

function buildPowerPlayers(players, formationId, bannedNumbers) {
  const positions = assignFormationPositions(getFormationById(formationId));
  return players.map((s, i) => {
    const p = buildEngineMember({ ...s, posName: positions[i] }, players, formationId, bannedNumbers);
    delete p.lineInfo;
    return {
      ...p, id: p.memberId, clothes: String((i % 6) + 1),
      y: formationLineToRow(p.line), resistX: p.x,
      isOpen: true, isInMatch: true, isSelf: true, openLv: 1,
      rightFoot: true, rightLine: true, celebrate: '',
    };
  });
}

// 441ec2bc:356–368、888–903。比赛中的布阵只允许操作同一个全场副本。
// 441ec2bc:888–903 进入布阵统一用 4，继续才恢复原场景。
function arenaFormationBase(st, args) {
  const base = st?._roster?.formationBase;
  if (!base?.arenaId || st._pvp || !st._matchTeams || st._mode !== 3 ||
      !['arena','kfArena'].includes(st.matchKind) || base.arenaId !== String(st.arenaPending?.arenaId)) return null;
  if (base.arenaId === String(args)) return base;
  return st.matchKind === 'kfArena' && !/^\d+$/.test(base.arenaId) && st.arenaPending.targetRank > 0 &&
    String(st.arenaPending.targetRank) === String(args) ? base : null;
}

// 915a64b9:1355 与 441ec2bc:865 均使用公会成员号。复用排位组队，不接排位结算。
function clubChallengeBase(st, args) {
  const base = st?._roster?.formationBase;
  if (!base?.arenaId || st.matchKind !== 'clubChallenge' || !st._matchTeams || st._mode !== 3 || st._pvp ||
      base.matchId !== st.matchId || base.arenaId !== String(args)) return null;
  return base;
}

function leagueFormationBase(st, args) {
  const base = st?._roster?.formationBase;
  if (!base?.leagueId || st.matchKind !== 'league' || !st._matchTeams || st._mode !== 3 || st._pvp ||
      base.leagueId !== st.matchId || args !== base.leagueId) return null;
  return base;
}

function ladderFormationBase(st, args) {
  const base = st?._roster?.formationBase;
  if (!base?.pvpId || st.matchKind !== 'pvp' || !st._pvp || !st._matchTeams ||
      args !== base.pvpId || st._pvpMatchId !== args || st.matchId !== args) return null;
  return base;
}

function liveFormationBase(st, args) {
  return powerFormationBase(st, args) || arenaFormationBase(st, args) || leagueFormationBase(st, args) || clubChallengeBase(st, args) || ladderFormationBase(st, args);
}

function powerFormationBase(st, args) {
  const stage = st?.pveArmy;
  if (!stage || !st._matchTeams || st.matchKind !== 'pve' || st._mode !== 3 || st._pvp) return null;
  const { powerId, armyId } = stage;
  if (args !== powerId + ';' + armyId && args !== powerId + ';' + (armyId % 1000)) return null;
  return st._roster?.formationBase || null;
}

// 5f99365a:326–378 和 441ec2bc:371–383 都上报累计黄牌。只改当前副本的
// 内存名单，不写球员卡。前一名是对手时，原包会从逗号开始拼接我方记录。
function reportPowerCards(st, args, info, snapshot) {
  const base = powerFormationBase(st, args) || leagueFormationBase(st, args);
  const cards = readMatchCards(st,base,info,snapshot);
  if (!cards) return false;
  applyCards(st,base,cards);
  return true;
}

function readMatchCards(st,base,info,snapshot) {
  if (!base || typeof info !== 'string') return false;
  if (!info) return snapshot && {...base.yellowCards};
  const current = st._roster.att;
  const onField = new Set(current.map(p => String(p.memberId)));
  const cards = { ...base.yellowCards };
  const seen = new Set();
  for (const item of info.replace(/^,/, '').split(',')) {
    const match = /^([1-9]\d*)\|([12])$/.exec(item);
    if (!match || seen.has(match[1])) return false;
    const [, id, value] = match;
    const count = Number(value);
    // 中场全量记录可以带已换下的一黄球员，不能给替补记新牌。
    if (!onField.has(id) && !(snapshot && cards[id] === count)) return false;
    seen.add(id);
    cards[id] = Math.max(cards[id] || 0, count);
  }
  return cards;
}

function applyCards(st,base,cards) {
  base.yellowCards = cards;
  for (const p of st._roster.att) if (cards[p.memberId]) p.yellowCard = cards[p.memberId];
}

function changeMatchFormation(st, { formationType, args, formationId }, unlock) {
  const fid = Number(formationId);
  const base = liveFormationBase(st, args);
  if (Number(formationType) !== 4 || unlock?.isOpen !== true || !FORMATION_INFOS[fid] || !base) return false;
  const slots = getFormationById(fid);
  const current = st._roster.att;
  if (base.players?.length !== slots.length || current?.length !== slots.length ||
      st._roster.def?.length !== slots.length) return false;
  // 校验当前名单与已确认的加成前数据，拒绝缺人、重复或来源不明的替换。
  const byId = new Map(base.players.map(p => [Number(p.memberId), p]));
  const ids = current.map(p => Number(p.memberId));
  if (new Set(ids).size !== slots.length || ids.some(id => !(id > 0) || !byId.has(id))) return false;
  if (Number(st._matchTeams.formationId) === fid) return true;

  // gg_516 先留住换阵前各线的球员，空位再按当前顺序补足。属性始终取开场加成前的值。
  const free = current.slice();
  const assigned = slots.map(slot => {
    const i = free.findIndex(p => p.line === slot.line);
    return i < 0 ? null : free.splice(i, 1)[0];
  });
  const players = slots.map((slot, i) => {
    const p = assigned[i] || free.shift();
    return { ...byId.get(Number(p.memberId)), ...slot, teamFormationId: fid };
  });
  return applyPowerLineup(st, players, fid);
}

// 2885048a:56–74 按 x、line 认槽。只接受完整、无重复的 11 人名单，不以近似坐标挤掉原位球员。
function changePowerMembers(st, args, formationStr, rows, legendEquips) {
  const base = liveFormationBase(st, args);
  if (!base?.opening || typeof formationStr !== 'string') return false;
  const fid = st._matchTeams.formationId;
  const slots = getFormationById(fid);
  const records = formationStr.split(',');
  if (records.length !== slots.length || base.players.length !== slots.length) return false;
  const bySlot = new Map();
  for (const record of records) {
    const match = /^([1-9]\d*)\|(\d+)\|(\d+)\|\d+\|\d+$/.exec(record);
    if (!match || !Number.isSafeInteger(Number(match[1]))) return false;
    bySlot.set(match[2] + '|' + match[3], match[1]);
  }
  const ids = slots.map(p => bySlot.get(formationXToCol(p.x) + '|' + p.line));
  const signed = rows.filter(m => m.isSigned);
  const eligible = new Set(signed.map(p => String(p.memberId)));
  if (new Set(ids).size !== slots.length || ids.some(id => !eligible.has(id))) return false;
  // 18535c34:982。红牌仍占名单名额，不能换掉后以十一人继续比赛。
  if (Object.keys(base.yellowCards || {}).some(id => base.yellowCards[id] >= 2 && !ids.includes(id))) return false;
  // ima 081:34 按上下半场名单差异计数。重发、换位和撤销不重复消耗名额。
  const opening = new Set(base.opening.map(p => String(p.memberId)));
  const remaining = base.limit - ids.filter(id => !opening.has(id)).length;
  if (remaining < 0) return false;
  if (ids.every((id,i) => id === String(st._roster.att[i].memberId))) return true;

  // 保留老队员的编号类型和加成前属性，避免原引擎把留场球员当作新换入。
  const known = new Map([...base.opening, ...base.players].map(p => [String(p.memberId), p]));
  const lineup = getFull11Players(st._guideStep, signed, fid, ids, legendEquips, base.frozenGear);
  if (lineup.some((p,i) => String(p.memberId) !== ids[i])) return false;
  const players = lineup.map((p,i) => ({ ...(known.get(ids[i]) || p), ...slots[i], teamFormationId: fid }));
  applyPowerLineup(st, players, fid);
  base.remaining = remaining;
  if (base.pvpId) {
    base.usedSubs = [...new Set([...(base.usedSubs || []), ...ids.filter(id=>!opening.has(id))])];
  }
  return true;
}

// 半场自动和手动替补都按本职位置算能力，避免旧站位或缺品质与实际换入不一致。
function ladderReserve(row) {
  const template = require('./game-data').getMemberDB().memberById[row.memberId];
  const position = row.type ?? template?.type;
  if (![0,1,2,3,4].some(n=>position===n || position===String(n))) return null;
  return {...row,line:Number(position),quality:row.quality || template?.quality || 4};
}

// 单机天梯只在本场半场布阵内处理一次。只接受我方场上球员的累计牌数，
// 按当前阵位选备战能力最高者，平手沿用名单原序，保留手动上场者和红牌占位。
function replaceLadderYellow(st,args,info,rows,legendEquips) {
  const base = ladderFormationBase(st,args);
  if (!base || !base.halfPrepared || !Array.isArray(base.opening)) return null;
  if (base.yellowChecked) return 0;
  const cards = readMatchCards(st,base,info,false);
  if (base.halfReturned || !cards) return null;
  const current = st._roster.att;
  const opening = new Set(base.opening.map(p=>String(p.memberId)));
  const unavailable = new Set([...opening, ...(base.usedSubs || []), ...current.map(p=>String(p.memberId))]);
  const counts = new Map();
  for (const m of rows) {
    const id = String(m.memberId);
    counts.set(id,(counts.get(id)||0)+1);
  }
  const off = v => [null,undefined,false,0,'0'].includes(v);
  const db = require('./game-data').getMemberDB();
  const bench = rows.filter(m=>{
    const id = String(m.memberId);
    return /^[1-9]\d*$/.test(id) && counts.get(id)===1 && !unavailable.has(id) &&
      [true,1,'1'].includes(m.isSigned) && off(m.saleState) && m.marketListing == null &&
      off(m.rented) && off(m.isRent) && !cards[id] && db.memberById[id];
  }).map(ladderReserve).filter(Boolean);
  const slots = getFormationById(st._matchTeams.formationId);
  let changed = 0;
  const selected = base.players.slice();
  const records = current.map((m,i)=>{
    const {x,line} = slots[i];
    let id = String(m.memberId);
    if (opening.has(id) && cards[id]===1 && changed < base.remaining) {
      // 同 formation@getSubMembers，按换下这一人后的阵容计算羁绊和能力，忽略存档旧 ability。
      const retained = selected.filter(other => String(other.memberId) !== id);
      let j = -1, best = -Infinity;
      for (const [index,b] of bench.entries()) {
        if (b.line !== line) continue;
        const {ability} = buildMatchMember(b, [...retained,b], st._matchTeams.formationId);
        if (Number.isFinite(ability) && ability > best) {
          j = index;
          best = ability;
        }
      }
      if (j>=0) {
        selected[i] = bench.splice(j,1)[0];
        id = String(selected[i].memberId);
        changed++;
      }
    }
    return [id,formationXToCol(x),line,0,0].join('|');
  });
  if (changed && !changePowerMembers(st,args,records.join(','),rows,legendEquips)) return null;
  applyCards(st,base,cards);
  base.yellowChecked = true;
  return changed;
}

function applyPowerLineup(st, players, fid) {
  const base = st._roster.formationBase;
  const att = buildPowerPlayers(players, fid);
  for (const p of att) p.yellowCard = base.yellowCards?.[p.memberId] || 0;
  applyCoachClubBonus(att, base.clubBonus);
  applyCoachAttrToMembers(att, st._coaches, base.guildTech);
  const def = st._roster.def;
  assignMarking(att, def);
  assignMarking(def, att);
  // 替补预览按这份未加成名单的 line / x 排除被换下的人。换阵与换人需一起更新坐标。
  base.players = players;
  st._roster.att = att;
  if (base.pvpId) st._pvpAtt = att;
  st._matchTeams.formationId = fid;
  st._matchTeams.attFormationEffect = getFormationInfo(fid).structure;
  // 原包 reInitMatchTurn 根据新的基础回合分配及 10303 调整下半场，已发帧保持原样。
  st.controlRate = calcPossession(att, def).controlRate;
  return true;
}

/**
 * 构建 PVE 比赛初始数据（客户端本地运行比赛引擎）
 * @param {string} userId
 * @param {string} [matchId] - 比赛 ID，不传则自动生成
 * @returns {object} 完整的 matchData 结构
 */
async function buildPvEMatchData(userId, matchId) {
  await ensureMemberDB();
  const totalTime = 180;

  const playerData = (await db_get('players', { userId }))[0] || {};
  const formationId = Number(playerData.formationId) || 1;
  const signedRows = await db_get('members', { userId });
  const signed = signedRows.filter(m => m.isSigned);
  const full11 = getFull11Players((playerData.guideStep || 't1').split('|')[0], signed, formationId, playerData.formationMembers, playerData.legendEquips);
  const FORM = getFormationById(formationId);
  const formPos = assignFormationPositions(FORM);

  const attMembers = full11.map((s, i) => {
    const m = buildEngineMember(Object.assign({}, s, { posName: formPos[i] }), full11);
    m.clothes = String((i % 6) + 1);
    return m;
  });
  const defFormation = getNPCFormation(FORM);
  const npcPos = assignFormationPositions(defFormation);
  const defMembers = defFormation.map((p, i) => {
    const npc = { memberId: 100 + i, quality: 3, star: 1, line: p.line, x: p.x, num: i + 1, name: '对手' + (i + 1), posName: npcPos[i] };
    const m = buildMatchMember(npc);
    return { ...m, id: 100 + i, isSelf: false, clothes: String((i % 6) + 1),
      y: formationLineToRow(p.line), resistX: formationXToCol(p.x), celebrate: '',
    };
  });

  attMembers.forEach(p => delete p.lineInfo);
  defMembers.forEach(p => delete p.lineInfo);
  assignMarking(attMembers, defMembers);
  assignMarking(defMembers, attMembers);

  const matchCheers = buildMatchCheers(await getCheerDataForMatch(userId));
  const coachData = await getCoachDataForMatch(userId);
  // 教练培养属性：主教练 100%、助教 50%（2026-11-01 用户口径）
  applyCoachClubBonus(attMembers, coachData.clubBonus);
  applyCoachAttrToMembers(attMembers, coachData.coachs, coachData.guildTech);

  const recordInfos = { att: {}, def: {} };
  attMembers.forEach(m => {
    recordInfos.att[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 };
  });
  defMembers.forEach(m => {
    recordInfos.def[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 };
  });

  const _possRate = calcPossession(attMembers, defMembers).controlRate;
  const st = resetMS(userId);
  seedMatchRoster(st, {
    att: attMembers, def: defMembers, coaches: coachData.coachs, matchCheers,
    formationId, defFormationId: NPC_FORMATION_ID, controlRate: _possRate,
    turns: generateMatchTurns(_possRate, 3),
  });
  const attTurn = st._turns.filter(t => t.attSide === 1).length;
  const defTurn = st._turns.length - attTurn;
  const kits = matchKits(playerData);
  const data = {
    state: 1, matchId: matchId || ('pve_' + userId + '_' + Date.now()), attType: st._mode || 3,
    attTeam: { clothes: kits.home, score: 0, name: '本地球队', isSelf: true, teamName: '本地球队', controlRate: _possRate, canChangeNum: 3, badge: '', playerId: String(userId), member: attMembers, members: attMembers, coach: coachData.coachs, coachs: coachData.coachs, ...matchCheers.att, formationId, formationEffect: getFormationInfo(formationId).structure, formationName: getFormationInfo(formationId).name },
    defTeam: { clothes: kits.rival, score: 0, name: '对手球队', isSelf: false, teamName: '对手球队', controlRate: 1 - _possRate, canChangeNum: 0, badge: '', playerId: '0', member: defMembers, members: defMembers, coach: [], coachs: [], ...matchCheers.def, formationId: NPC_FORMATION_ID, formationEffect: getFormationInfo(NPC_FORMATION_ID).structure, formationName: getFormationInfo(NPC_FORMATION_ID).name },
    attTurn, defTurn, totalTime, turns: st._turns, controlRate: _possRate,
    attCheerSkills: [], defCheerSkills: [], canChangeNum: 3,
    myCoachs: coachData.myCoachs, myFormationList: buildMatchFormations(playerData.level, signedRows),
    recordInfos, isAttack: true, gameState: 1, cd: 30, formationId,
    hostTeam: {
      attTeam: { clothes: kits.home, name: '本地球队', formationId, member: attMembers, members: attMembers, coach: coachData.coachs, coachs: coachData.coachs },
      defTeam: { clothes: kits.rival, name: '对手球队', formationId: NPC_FORMATION_ID, member: defMembers, members: defMembers, coach: [] },
      attTurn, defTurn,
    },
    guestTeam: { clothes: kits.rival, name: '对手球队', formationId: NPC_FORMATION_ID, member: defMembers, members: defMembers, coach: [] },
  };
  // 教练赛 MatchController.decodeMatchData 和 MatchEngine.createMath 均读取 teamData。
  data.teamData = { attTeam: data.attTeam, defTeam: data.defTeam, attTurn, defTurn, canChangeNum: data.canChangeNum };
  return data;
}

module.exports = { buildPvEMatchData, buildMatchCheers, buildPowerPlayers, changeMatchFormation, powerFormationBase, arenaFormationBase, leagueFormationBase, clubChallengeBase, ladderFormationBase, liveFormationBase, reportPowerCards, ladderReserve, replaceLadderYellow, changePowerMembers, buildMatchFormations, FORMATIONS, getFormationInfo };
