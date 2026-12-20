'use strict';
const { halfTimeCounts } = require('../match-engine');
// Match / half-time / formation / task / shop / bag handlers
const { matchKits } = require('../match-kits');
const { db_get, db_add, db_update, db_upsert, matchTransaction } = require('../db');
const { inventoryCopy, equipmentTier, wholeCount, addWhole, takeWhole, inventoryConflict } = require('../equipment-inventory');
const { stageEnergyError, personalGate, personalRule } = require('../energy');
const { taskState, claimGoal, recordGoal } = require('../task-status');
const { realStar, getFull11Players, buildMatchMember, buildEngineMember, formationXToCol, formationLineToRow, calcPlayerStats, calcAbility, calcTotalAttributes, equipmentStats, getMemberDB, ensureMemberDB, getNPCFormation, stageNPCFormation, NPC_FORMATION_ID, getFormationById, assignFormationPositions, applyCoachClubBonus, generateOpponent, allEquipDefs, normalizeEquipLook, BREAKTHROUGH_EQUIPS, POSGROUP_LINE, certMaxPoint, parseCertInventory, TUTORIAL_FORMATION_ID, TUTORIAL_OPPONENT_RATIO, isTutorialGuideStep, isEquipPieceEntry, equipPieceById, equipPieceByTargetId, equipPieceCount, buildPieceBagItem, applyEquipSources } = require('../game-data');
const { pickInt, pickOne } = require('../params');
const { getCheerDataForMatch } = require('./cheer');
const { getCoachDataForMatch, applyCoachAttrToMembers } = require('./coach');
const { buildFullMemberInfo, starProgress } = require('./squad');
const { QUALITY_EQUIP_SLOTS } = require('../progression-config');
const { getMS, resetMS, setMatchContext, generateMatchTurns, buildBaseEvent, buildAttackPhase, buildDefensePhase, getAttackMaxPhases, getDefenseMaxPhases, buildPE, buildRosterPE, buildTutShootDuelEvent, buildTutShootResultEvent, buildTutFoulEvent, buildTutFreeKickResultEvent, MATCH_STATES, enrichPlayer, assignMarking, calcPossession, seedMatchRoster, buildHalfTimeTeams } = require('../match-engine');
const { playerBadge, stageBadgeToken } = require('../badges');
const { buildPvEMatchData, buildMatchCheers, buildPowerPlayers, buildMatchFormations, getFormationInfo, leagueFormationBase, arenaFormationBase, clubChallengeBase, ladderFormationBase } = require('../match-builder');

// equipById: 装备 ID → 装备定义的查找表（复用 game-data.js）
const equipById = {};
for (const eq of allEquipDefs) equipById[eq.id] = eq;

// PVP 名单：整场沿用 enterMatch 下发的那一份（pvp.js 里已把对手 id 规范成 900001+）。
// 客户端只认 formation 里的 id，事件里的 id 必须与之完全一致，所以 PVP 不能走
// buildPE（那是 PVE 名单，def id=100..110）。见 TROUBLESHOOTING「PVP 卡 00:33」。
function buildPvpPE(st) {
  const att = st._pvpAtt || [];
  const def = st._pvpDef || [];
  const attackers = (st._attSide === 2) ? def : att;
  const forward = attackers.filter(function (p) { return (p.line || 0) >= 3; })[0] || attackers[0];
  return {
    attPlayers: att,
    defPlayers: def,
    ballOwner: forward ? forward.id : (att[0] ? att[0].id : 1),
  };
}

// bae57457 的帧号跨半场递增。每半场只留最后的开球、更新，另留中场包，换场由 resetMS 清空。
function rememberFrame(st, kind, frame, response) {
  const cache = st._frameCache ??= {};
  const slot = response.data.halfTime ? 'halfTime' : kind + st.half;
  cache[slot] = cache.last = { kind, frame, response };
  return response;
}

function replayFrame(st, kind, frame) {
  const cache = st._frameCache;
  if (!cache) return;
  // 旧调用没有显式帧号时只匹配紧邻请求，避免跨回合复用默认帧 1。
  const entries = frame > 0 ? Object.values(cache) : [cache.last];
  return entries.find(e => e.kind === kind && e.frame === (frame ?? 1))?.response;
}

async function halfTimeCoaches(userId, roster) {
  const data = await getCoachDataForMatch(userId);
  // myCoachs 是可选列表。e8f7dc2d 会直接用 coach 重建战术，须与本场已加成的球员配套。
  if (roster?.coaches) data.coachs = roster.coaches;
  return data;
}

function getMatchPE(st, userId) {
  if (st._pvp) return Promise.resolve(buildPvpPE(st));
  // 教程/复用名单模式：事件里的球员必须与 createPowerMatch 下发的名单逐人对齐（memberId 口径），
  // 否则客户端 createMatchPlayer 按 id 匹配不到人。见 match-engine.js buildRosterPE 注释。
  if (st._roster) return Promise.resolve(buildRosterPE(st));
  return buildPE(userId, st.npcQ || 3, { attSide: st._attSide, tutorialRatio: st.tutorialRatio || 0 });
}

// 旧入口教学回合流。带比赛类型的正常副本由原客户端结算。
// 前三关只引导射门按键，门将扑住时不加分。
//   · 2-3（t22）：第 1 回合给 guideResult 犯规（No.10，result=2）→ 任意球层
//     → Events.attFreeKickStart。
// 字段口径逐条见 match-engine.js「新手教程脚本事件」注释（含客户端文件:行）。
function tutScriptKind(powerId, armyId, guideStep) {
  const step = String(guideStep || '').split('|')[0];
  // t23 是引导终点，和 t23_1、t23_2、t23_3 等进行中的步骤区分。
  if (!isTutorialGuideStep(step) || !/^t(?:[1-9]|1[0-9]|2[0-3])(?:_|$)/.test(step)) return null;
  if (powerId === 1 && (armyId === 1 || armyId === 2 || armyId === 3)) return 'shoot';
  if (powerId === 2 && armyId === 2003) return 'freekick';
  return null;
}


async function handle(action, params, userId, q) {
  await ensureMemberDB();

  // === 比赛回合 ===
if (action === 'match@startRound') {
    const st = getMS(userId);
    // 帧号必须回显客户端的 frameNum（sendStartRound 把它当 param1 传上来）。
    // 客户端 handlerMatchPush 用 frameNum 匹配自己的计数并清除重发定时器。
    const frame = pickInt(q, params, 'frameNum', 0);
    const retry = replayFrame(st, 'startRound', frame);
    if (retry) return retry;
    if (st._tut === 'shoot' && st._turns && st.round >= st._turns.length) return { state: 0, data: {} };
    const startFrame = frame ?? 1;
    st.turnIdx++; st.round++; st.phase = 0;
    if (st._tut) st._tutSeq = 0;   // 每回合重来一轮「对决 + 结果」（方案B 教程脚本）
    st._turns = generateMatchTurns(st.controlRate || 0.5, st._mode || 3);
    var curTurn = st._turns[st.turnIdx % st._turns.length];
    st._attSide = curTurn ? curTurn.attSide : 1;
    const pe = await getMatchPE(st, userId);
    st._bo = pe.ballOwner; st._ap = pe.attPlayers; st._dp = pe.defPlayers;
    st._tutShooter = pe.tutorialShooter || null;
    // startRound 返回回合设置数据，不含 pass/panelInfo（让客户端进入 TYPE_ROUND_START 流程）
    var event = buildBaseEvent(st);
    // 防守回合：客户端 kickOffSide=def 会交换 att/def，服务端必须预先对齐
    if (st._attSide === 2) {
      event.attPlayers = (st._dp || []).map(enrichPlayer);
      event.defPlayers = (st._ap || []).map(enrichPlayer);
    }
    // resetPlayersInfo 用 lineInfo.x 直接覆盖 pos.x（不做镜像），但 decodeTeamInfo 初始化时
    // 已对非 PVP 做了 X 镜像（进攻方 guard/midGuard、防守方 midForward/forward）。
    // 如果 resetPlayersInfo 拿到 lineInfo，会把镜像后的正确位置覆盖回原始值，导致同位置球员重叠。
    // 因此 startRound 不返回 lineInfo，让 decodeTeamInfo 设定的位置保持不变。
    (event.attPlayers || []).forEach(p => delete p.lineInfo);
    (event.defPlayers || []).forEach(p => delete p.lineInfo);
    event.frameType = 1;
    // 帧号回显见函数开头 startFrame
    event.frameNum = startFrame;
    // PVP 的 handlerMatchPush 会读 event.currFrameNum 做追帧判断（checkPlayBackSpeed:
    // `if frameNum < currFrameNum`）；缺这个字段会抛 “attempt to compare number with nil”，
    // 帧回调因此没被清掉、startRound 无限重发。让服务端最新帧=本次帧即可。
    event.currFrameNum = event.frameNum;
    // === matchTurns：客户端回合表（方案B 最后一环）===
    // 客户端 handlerDoUpdate/bae57457:153 只有看到 data.matchTurns 才会
    // `controller.turnInfo = matchTurns.turns` 并 `initMatchRound()`（915a64b9:203-260），
    // 后者据此建 `matchRound`；而 Train 模式的推进条件是 `curRoundIdx < #matchRound`
    // （915a64b9:1901 checkMatchEnd）。缺这个字段 → #matchRound 恒 0 →
    // showNextAttack 直接 endAllMatchRound/卡死（实测「比赛卡死了」弹窗）。
    // 形状 = generateMatchTurns 的 `{attSide, time}`（本地引擎的 doc5 就是这么序列化的：
    // 1398ad06:234 appendJsonByName("matchTurns", match.doc5)），进攻训练 3 回合、time 0/60/120。
    console.log('[P0] startRound: turn=' + st.turnIdx + ' attSide=' + st._attSide + ' round=' + st.round +
      ' ballOwner=' + st._bo + ' frame=' + event.frameNum + (st._pvp ? ' [PVP roster]' : ''));
    return rememberFrame(st, 'startRound', startFrame, { state: 3, data: { event, matchTurns: { turns: st._turns } } });
  }
  if (action === 'match@doUpdate') {
    const st = getMS(userId);
    const frame = pickInt(q, params, 'frameNum', 0);
    const retry = replayFrame(st, 'doUpdate', frame);
    if (retry) return retry;
    const doFrame = frame ?? 1;
    // 旧教学每回合只有对决和结果两帧。合法重传已在上方命中缓存。
    if (st._tut) {
      if (!st.round || st._tutSeq >= 2) return { state: 0, data: {} };
      const tutOpt = q?.param2 ?? params[1];
      const tutPE = await getMatchPE(st, userId);
      st._bo = tutPE.ballOwner; st._ap = tutPE.attPlayers; st._dp = tutPE.defPlayers;
      st._tutShooter = tutPE.tutorialShooter || null;
      const tutShooter = (st._tutShooter && st._ap.find(p => p.id === st._tutShooter)) || st._ap[0];
      var tutEvent;
      if (st._tut === 'shoot') {
        // seq0 显示射门面板，seq1 读取选择并按门将剩余体力判定。
        if (st._tutSeq === 0) {
          tutEvent = buildTutShootDuelEvent(st, tutShooter);
        } else {
          tutEvent = buildTutShootResultEvent(st, tutShooter, tutOpt);
        }
      } else {
        // seq0：犯规（guideResult → No.10 → 任意球层 → Events.attFreeKickStart）；seq≥1：任意球结果
        if (st._tutSeq === 0) {
          tutEvent = buildTutFoulEvent(st);
        } else {
          tutEvent = buildTutFreeKickResultEvent(st);
        }
      }
      st._tutSeq++;
      tutEvent.frameNum = doFrame;
      tutEvent.currFrameNum = doFrame;
      console.log('[TUT] doUpdate kind=' + st._tut + ' seq=' + (st._tutSeq - 1) + ' opt=' + tutOpt +
        ' ballOwner=' + tutEvent.ballOwner + ' score=' + st.attScore + '-' + st.defScore);
      return rememberFrame(st, 'doUpdate', doFrame, { state: 3, data: { event: tutEvent } });
    }
    var maxPhases = (st._attSide === 1) ? getAttackMaxPhases() : getDefenseMaxPhases();
    // 阶段溢出 → 进入下一回合
    if (st.phase >= maxPhases) {
      st.phase = 0;
      st.turnIdx++;
      st.round++;
      // 上半场回合耗尽 → 触发半场切换（仅比赛模式，训练模式无半场）
      if (st.half === 1 && st.turnIdx >= (st.totalTurns || 5) && (st._mode || 3) === 3) {
        console.log('[P0] doUpdate: HALF-TIME TRIGGER turn=' + st.turnIdx + ' round=' + st.round + ' score=' + st.attScore + '-' + st.defScore);
        // 立即标记半场已切换，防止后续 doUpdate 重复触发
        st.half = 2;
        st.turnIdx = -1; st.phase = 0; st._turns = null; st._attSide = 1;
        // === 本场名单复用（2026-11-01 用户问题3「下半场阵型一样但球员都不一样」）===
        // seedMatchRoster 存的是本场真正下发的 22 人；过半场必须原样复用，
        // 旧实现用 stageNPCFormation 重新造「对手1..11」→ 名字/属性/技能全变。
        const rePlayerData = (await db_get('players', { userId }))[0] || {};
        const reSignedRows = await db_get('members', { userId });
        const _htRoster = st._pvp ? null : buildHalfTimeTeams(st);
        let reAttMembers, reDefMembers, reFormationId, reNPCForm0;
        if (_htRoster && _htRoster.att.length > 0 && _htRoster.def.length > 0) {
          reAttMembers = _htRoster.att;
          reDefMembers = _htRoster.def;
          reFormationId = Number(_htRoster.formationId || rePlayerData.formationId) || 1;
          const _defFidHT = _htRoster.defFormationId || NPC_FORMATION_ID;
          reNPCForm0 = { id: _defFidHT, info: getFormationInfo(_defFidHT) };
        } else {
          const rePlayerStep = rePlayerData.guideStep || 't1';
          reFormationId = Number(rePlayerData.formationId) || 1;
          const reSigned = reSignedRows.filter(m => m.isSigned);
          const reFull11 = getFull11Players(rePlayerStep.split('|')[0], reSigned, reFormationId, rePlayerData.formationMembers, rePlayerData.legendEquips);
          const reFORM = getFormationById(reFormationId);
          const reFormPos = assignFormationPositions(reFORM);
          reAttMembers = reFull11.map((s, i) => buildEngineMember(Object.assign({}, s, { posName: reFormPos[i] }), reFull11, reFormationId));
          // 半场重建的敌方阵型必须与首半场一致（stageNPCFormation 按关卡确定性选阵型，问题3）。
          // memberId 沿用 100+i（客户端按 memberId 追踪球员，不能换成真实卡 id）。
          reNPCForm0 = stageNPCFormation({ powerId: st.powerId, armyId: st.armyId });
          const reDefFormation = reNPCForm0.slots;
          const reNpcPos = assignFormationPositions(reDefFormation);
          reDefMembers = reDefFormation.map((p, i) => {
            const npc = { memberId: 100 + i, quality: st.npcQ || 3, star: 1, line: p.line, x: p.x, num: i + 1, name: '对手' + (i + 1), posName: reNpcPos[i] };
            const m = buildMatchMember(npc);
            return { ...m, id: 100 + i, isSelf: false, clothes: String((i % 6) + 1),
              y: formationLineToRow(p.line), resistX: formationXToCol(p.x), celebrate: '',
            };
          });
        }
        // 去掉 lineInfo，防止客户端 resetPlayersInfo 用原始 x 覆盖镜像后的位置
        reAttMembers.forEach(p => delete p.lineInfo);
        reDefMembers.forEach(p => delete p.lineInfo);
        // 设置盯防关系
        assignMarking(reAttMembers, reDefMembers);
        assignMarking(reDefMembers, reAttMembers);
        var reTotalTime = 180;
        var reTurns = generateMatchTurns(st.controlRate || 0.5, st._mode || 3);
        var [reAttTurn, reDefTurn] = halfTimeCounts(st, reTurns);
        const matchCheers = _htRoster?.matchCheers || buildMatchCheers(await getCheerDataForMatch(userId), st.matchKind === 'league');
        const coachDataHT = await halfTimeCoaches(userId, _htRoster);
        if (!_htRoster) {
          applyCoachClubBonus(reAttMembers, coachDataHT.clubBonus);
          applyCoachAttrToMembers(reAttMembers, coachDataHT.coachs, coachDataHT.guildTech);
        }
        // 构建 recordInfos
        const recordInfosHT = { att: {}, def: {} };
        reAttMembers.forEach(function(m) {
          recordInfosHT.att[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 };
        });
        reDefMembers.forEach(function(m) {
          recordInfosHT.def[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 };
        });
        // 控球率按双方球队属性动态计算（2026-10-31 用户口径「控球率不应该锁死」）
        const _possHT = calcPossession(reAttMembers, reDefMembers).controlRate;
        // 队名/队徽沿用本场（问题6：半场后不再回落「本地球队/对手球队」+ 空徽章）
        const _htAttName = (_htRoster && _htRoster.attName) || '本地球队';
        const _htDefName = (_htRoster && _htRoster.defName) || '对手球队';
        const _htAttBadge = (_htRoster && _htRoster.attBadge) || '';
        const _htDefBadge = (_htRoster && _htRoster.defBadge) || '';
        const kits = matchKits(rePlayerData);
        return rememberFrame(st, 'doUpdate', doFrame, { state: 1, data: {
          halfTime: {
            ...(_htRoster?.canChangeNum != null ? { canChangeNum: _htRoster.canChangeNum } : {}),
            attTeam: { clothes: kits.home, score: st.attScore, name: _htAttName, isSelf: true, teamName: _htAttName, controlRate: _possHT, canChangeNum: _htRoster?.canChangeNum ?? 3, badge: _htAttBadge, playerId: String(userId), member: reAttMembers, members: reAttMembers, coach: coachDataHT.coachs, coachs: coachDataHT.coachs, ...matchCheers.att, formationId: reFormationId, formationEffect: getFormationInfo(reFormationId).structure, formationName: getFormationInfo(reFormationId).name },
            defTeam: { clothes: kits.rival, score: st.defScore, name: _htDefName, isSelf: false, teamName: _htDefName, controlRate: 1 - _possHT, canChangeNum: 0, badge: _htDefBadge, playerId: '0', member: reDefMembers, members: reDefMembers, coach: _htRoster?.npcCoaches || [], coachs: _htRoster?.npcCoaches || [], ...matchCheers.def, formationId: reNPCForm0.id, formationEffect: reNPCForm0.info.structure, formationName: reNPCForm0.info.name },
            attTurn: reAttTurn, defTurn: reDefTurn,
            totalTime: reTotalTime, turns: reTurns, controlRate: _possHT,
            continueTime: 45, attCheerSkills: [], defCheerSkills: [],
            // 915a64b9:1216,1326 按纸条事件时间解码，备用接口未触发时填 0，两种重进同理。
            attAddTurnByHalfChange: 0, defAddTurnByHalfChange: 0,
            myCoachs: coachDataHT.myCoachs, myFormationList: buildMatchFormations(rePlayerData.level, reSignedRows),
            recordInfos: recordInfosHT, isAttack: true, gameState: 1, cd: 30, formationId: reFormationId,
            hostTeam: {
              attTeam: { clothes: kits.home, name: _htAttName, formationId: reFormationId, member: reAttMembers, members: reAttMembers, coach: coachDataHT.coachs, coachs: coachDataHT.coachs },
              defTeam: { clothes: kits.rival, name: _htDefName, formationId: reNPCForm0.id, member: reDefMembers, members: reDefMembers, coach: _htRoster?.npcCoaches || [] },
              attTurn: reAttTurn, defTurn: reDefTurn,
            },
            guestTeam: { clothes: kits.rival, name: _htDefName, formationId: reNPCForm0.id, member: reDefMembers, members: reDefMembers, coach: _htRoster?.npcCoaches || [] },
          }
        }});
      }
      // 训练模式：回合耗尽直接结束比赛（无半场）
      if ((st._mode || 3) !== 3 && st.turnIdx >= (st.totalTurns || 3)) {
        console.log('[P0] doUpdate: TRAIN MODE MATCH END turn=' + st.turnIdx + ' score=' + st.attScore + '-' + st.defScore);
        st.half = 2;
        return rememberFrame(st, 'doUpdate', doFrame, { state: 1, data: { matchOver: true, hostScore: st.attScore, guestScore: st.defScore, isWin: st.attScore > st.defScore } });
      }
      // 比赛模式下半场：回合耗尽结束比赛
      if (st.half === 2 && st.turnIdx >= (st.totalTurns || 6)) {
        console.log('[P0] doUpdate: MATCH END turn=' + st.turnIdx + ' score=' + st.attScore + '-' + st.defScore);
        return rememberFrame(st, 'doUpdate', doFrame, { state: 1, data: { matchOver: true, hostScore: st.attScore, guestScore: st.defScore, isWin: st.attScore > st.defScore } });
      }
      var newTurns = generateMatchTurns(st.controlRate || 0.5, st._mode || 3);
      var newTurn = newTurns[st.turnIdx % newTurns.length];
      st._attSide = newTurn ? newTurn.attSide : 1;
      st._turns = newTurns;
      // 重新生成球员
      var newPE = await getMatchPE(st, userId);
      st._bo = newPE.ballOwner; st._ap = newPE.attPlayers; st._dp = newPE.defPlayers;
      st._tutShooter = newPE.tutorialShooter || null;
      maxPhases = (st._attSide === 1) ? getAttackMaxPhases() : getDefenseMaxPhases();
      console.log('[P0] doUpdate: TURN ADVANCE → turn=' + st.turnIdx + ' attSide=' + st._attSide);
    }
    if (!st._ap || st._ap.length === 0 || !st._dp || st._dp.length === 0) {
      var initPE = await getMatchPE(st, userId);
      st._bo = initPE.ballOwner; st._ap = initPE.attPlayers; st._dp = initPE.defPlayers;
      st._tutShooter = initPE.tutorialShooter || null;
    }
    var event = (st._attSide === 1) ? buildAttackPhase(st, st.phase) : buildDefensePhase(st, st.phase);
    // 进攻回合射门阶段 50% 概率进球
    if (st._attSide === 1 && st.phase === 2 && Math.random() < 0.5) st.attScore++;
    // 防守回合射门阶段 30% 概率失球
    if (st._attSide === 2 && st.phase === 2 && Math.random() < 0.3) st.defScore++;
    st.phase++;
    console.log('[P0] doUpdate: turn=' + st.turnIdx + ' phase=' + (st.phase - 1) + ' attSide=' + st._attSide + ' hasPass=' + !!event.pass + ' panelType=' + (event.panelInfo ? event.panelInfo.panelType : 'none') + ' ballOwner=' + event.ballOwner + (event.pass ? ' pass.to=' + event.pass.toPlayer + ' passType=' + event.pass.passType : ''));
    event.frameNum = doFrame;
    event.currFrameNum = event.frameNum;
    return rememberFrame(st, 'doUpdate', doFrame, { state: 3, data: { event } });
  }
  if (action === 'match@doWaitUpdate') {
    const st = getMS(userId);
    // doWaitUpdate 不推进 phase，返回当前阶段的等待数据
    // phase 已被 doUpdate 推进，回退一步获取当前阶段
    var curPhase = Math.max(0, (st.phase || 1) - 1);
    var maxP = (st._attSide === 1) ? getAttackMaxPhases() : getDefenseMaxPhases();
    if (curPhase >= maxP) curPhase = maxP - 1;
    if (!st._ap || st._ap.length === 0 || !st._dp || st._dp.length === 0) {
      var waitPE = await getMatchPE(st, userId);
      st._bo = waitPE.ballOwner; st._ap = waitPE.attPlayers; st._dp = waitPE.defPlayers;
      st._tutShooter = waitPE.tutorialShooter || null;
    }
    // 保存状态 — buildAttackPhase phase 0 会修改 st._bo，doWaitUpdate 不应产生副作用
    var savedBo = st._bo;
    var event = (st._attSide === 1) ? buildAttackPhase(st, curPhase) : buildDefensePhase(st, curPhase);
    st._bo = savedBo;
    console.log('[P0] doWaitUpdate: turn=' + st.turnIdx + ' phase=' + curPhase + ' attSide=' + st._attSide + ' hasPass=' + !!event.pass + ' panelType=' + (event.panelInfo ? event.panelInfo.panelType : 'none') + ' ballOwner=' + event.ballOwner + (event.pass ? ' pass.to=' + event.pass.toPlayer : ''));
    event.frameNum = parseInt((q && (q.frameNum || q.param1)) || 0) || 1;
    event.currFrameNum = event.frameNum;
    return { state: 3, data: { event: event } };
  }
  if (action === 'match@ready') {
    return { state: 1, data: { state: 1 } };
  }
  // match@joinPVP — PVP匹配加入
  if (action === 'match@joinPVP') {
    return { state: 1, data: { state: 1 } };
  }
  // match@getMatchStat — 获取比赛统计
  if (action === 'match@getMatchStat') {
    return { state: 1, data: { stat: {} } };
  }
  // match@getPing — 获取延迟
  if (action === 'match@getPing') {
    return { state: 1, data: { ping: 50 } };
  }
  // match@globalSay — 全局弹幕
  if (action === 'match@globalSay') {
    return { state: 1, data: { state: 1 } };
  }
  // match@joinGlobalSay — 加入全局弹幕
  if (action === 'match@joinGlobalSay') {
    return { state: 1, data: { state: 1 } };
  }
  // match@leaveGlobalSay — 离开全局弹幕
  if (action === 'match@leaveGlobalSay') {
    return { state: 1, data: { state: 1 } };
  }
  if (action === 'match@createPowerMatch' || (action && action.startsWith('match@createPowerMatch'))) {
    const cpm_powerId = parseInt(q.powerId) || parseInt(params[0]) || 1;
    const cpm_armyId_raw = parseInt(q.armyId) || parseInt(params[1]) || 1;
    const cpm_armyId = (cpm_armyId_raw < 100) ? (cpm_powerId * 1000 + cpm_armyId_raw) : cpm_armyId_raw;
    const cpm_formationId = parseInt(q.formationId) || parseInt(params[2]) || 1;
    const cpm_matchId = 'match_' + userId + '_' + cpm_powerId + '_' + cpm_armyId + '_' + Date.now();
    const cpm_stageRows = await db_get('instance_stages', { powerId: cpm_powerId, armyId: cpm_armyId });
    const cpm_stage = cpm_stageRows[0];
    const cpm_rows2 = await db_get('players', { userId });
    const error = stageEnergyError(cpm_rows2[0], await personalGate(userId, cpm_rows2[0], cpm_stage));
    if (error) return { state: 0, data: { msg: error } };
    const cpm_rows = await db_get('members', { userId });
    const cpm_playerStep = ((cpm_rows2[0] && cpm_rows2[0].guideStep) || 't1').split('|')[0];
    // 新手教程双方都用 4-2-2-2（用户口径 2026-10-31）；玩家显式换过则用玩家的
    const cpm_tutFid = (isTutorialGuideStep(cpm_rows2[0] && cpm_rows2[0].guideStep) && !(cpm_rows2[0] && cpm_rows2[0].formationChanged))
      ? TUTORIAL_FORMATION_ID : 0;
    const cpm_playerFormationId = cpm_tutFid || Number(cpm_rows2[0]?.formationId) || cpm_formationId;
    const cpm_full11 = getFull11Players(cpm_playerStep, cpm_rows.filter(m => m.isSigned), cpm_playerFormationId, (cpm_rows2[0] && cpm_rows2[0].formationMembers), cpm_rows2[0]?.legendEquips);
    const rule = personalRule(cpm_stage);
    const cpm_attMembers = buildPowerPlayers(cpm_full11, cpm_playerFormationId, rule?.banned);
    // 新手教程对手也用 4-2-2-2（用户口径 2026-10-31）
    const cpm_opp = generateOpponent(cpm_powerId, cpm_armyId, cpm_tutFid ? Object.assign({}, cpm_stage, { forceFormation: cpm_tutFid }) : cpm_stage, true);
    const cpm_defMembers = cpm_opp.map((m, i) => ({
      ...m, isSelf: false, clothes: String((i % 6) + 1),
      y: formationLineToRow(m.line), resistX: formationXToCol(m.x), celebrate: '',
    }));
    cpm_defMembers.forEach(p => delete p.lineInfo);
    assignMarking(cpm_attMembers, cpm_defMembers);
    assignMarking(cpm_defMembers, cpm_attMembers);
    const cpm_totalTime = 180;
    const cpm_stageNum = cpm_stage.stageNum || ((cpm_armyId % 1000) || 1);
    // 新手教程 1-1 / 1-2 / 1-3 都是「进攻训练」：
    //   t6 射门教学、t9 抽射威力教学（文本见 a239b814:13「后卫减弱射门威力，抽射提高威力」）、
    //   t17 主动技能教学。原映射 [3,1,2][stageNum%3] 把 1-2 变成了防守训练，
    //   t9 的 showKeeper(playerId=6420003) 永远等不到 → 教程卡死。
    const cpm_mode = rule?.mode ?? ((cpm_powerId === 1 && cpm_stageNum >= 1 && cpm_stageNum <= 3)
      ? 1 : [3, 1, 2][cpm_stageNum % 3]);
    console.log('[CREATE_POWER_MATCH] stageNum=' + cpm_stageNum + ' mode=' + cpm_mode + ' stageName=' + (cpm_stage.stageName || 'none'));
    const cpm_diff = (cpm_powerId - 1) * 9 + (cpm_armyId % 1000);
    const cpm_npcQ = Math.min(6, 2 + Math.floor(cpm_diff / 3));
    // 控球率按双方球队属性动态计算（2026-10-31 用户口径「控球率不应该锁死」）
    const cpm_coachData = await getCoachDataForMatch(userId);
    // 教练俱乐部加成（与 formation@getFormation / arena / game.js 同一口径）
    // 之前漏在这里：从「比赛→副本」直接进战斗时不吃俱乐部加成，和备战页显示不一致
    try { applyCoachClubBonus(cpm_attMembers, cpm_coachData.clubBonus); } catch (e) { /* 无教练俱乐部数据则跳过 */ }
    // 教练培养属性：主教练 100%、助教 50%（2026-11-01 用户口径）
    try { applyCoachAttrToMembers(cpm_attMembers, cpm_coachData.coachs, cpm_coachData.guildTech); } catch (e) { /* ignore */ }
    const _possCPM = calcPossession(cpm_attMembers, cpm_defMembers).controlRate;
    const cpm_turnsArr = generateMatchTurns(_possCPM, cpm_mode);
    // 存入 match state 供 startRound/doUpdate 使用
    // 新比赛重置 state（否则上一场的比分/回合/帧缓存会带进来）
    const cpm_ms = resetMS(userId);
    setMatchContext(userId, 'pve', { pveArmy: { powerId: cpm_powerId, armyId: cpm_armyId } });
    cpm_ms.mode = cpm_mode; cpm_ms._mode = cpm_mode; cpm_ms.totalTurns = cpm_turnsArr.length; cpm_ms.controlRate = _possCPM; cpm_ms.npcQ = cpm_npcQ;
    // powerId/armyId 存档：reEnterMatch 响应顶层要回带（客户端 scene 从 matchData 顶层取，
    // 教程钩子 doGuide_* 全部判 match.powerId/armyId，缺失 = 教程比赛退回纯数值对抗）
    cpm_ms.powerId = cpm_powerId; cpm_ms.armyId = (cpm_powerId === 1) ? (cpm_armyId % 1000) : cpm_armyId;
    // 教程对手 = 我方初始球员属性 × 0.6（用户口径 2026-10-31）。
    // 2026-10-30 曾整体关闭（当时 ability 口径偏高，比例被放大到 x3 反把对手做强）；
    // 现在双方 ability 都出自同一套 calcAbility，可以直接按比例缩放。
    cpm_ms.tutorialRatio = cpm_tutFid ? TUTORIAL_OPPONENT_RATIO : 0;
    // 教程对手名单（createPowerMatch 下发的 defTeam）也按同一比例缩放，
    // 否则备战/开场看到的是 456 均能力、真打起来是 569，前后不一致。
    if (cpm_ms.tutorialRatio > 0 && cpm_defMembers.length && cpm_attMembers.length) {
      const _attAvg = cpm_attMembers.reduce((s, m) => s + (m.ability || 0), 0) / cpm_attMembers.length;
      const _defAvg = cpm_defMembers.reduce((s, m) => s + (m.ability || 0), 0) / cpm_defMembers.length;
      if (_attAvg > 0 && _defAvg > 0) {
        const _k = Math.max(0.05, Math.min(5, (_attAvg * cpm_ms.tutorialRatio) / _defAvg));
        const _keys = ['hp', 'att', 'def', 'keep', 'kick', 'intercept', 'endure', 'pass', 'resist'];
        for (const m of cpm_defMembers) {
          for (const k of _keys) m[k] = Math.round((Number(m[k]) || 0) * _k);
          m.ability = Math.round((m.ability || 0) * _k);
        }
        console.log('[CREATE_POWER_MATCH] tutorial opponent scaled x' + _k.toFixed(2) + ' avg=' + Math.round(_defAvg * _k));
      }
    }
    // 名单存档：startRound/doUpdate 的事件球员必须与本响应下发的 attTeam/defTeam.member
    // 逐人对齐（客户端 decodeTeamInfo + createMath 会把 member.id 就地重编成 1..22）。
    cpm_ms._roster = { att: cpm_attMembers, def: cpm_defMembers };
    cpm_ms._guideStep = cpm_playerStep;
    cpm_ms._tut = tutScriptKind(cpm_ms.powerId, cpm_ms.armyId, cpm_playerStep);
    cpm_ms._tutSeq = 0;
    if (cpm_ms._tut) {
      console.log('[TUT] 教程脚本启用 kind=' + cpm_ms._tut + ' powerId=' + cpm_ms.powerId +
        ' armyId=' + cpm_ms.armyId + ' step=' + cpm_playerStep);
    }
    const cpm_playerTeamName = (cpm_rows2[0] && cpm_rows2[0].name) || '本地球队';
    const cpm_opponentTeamName = cpm_opp.teamName || '对手球队';
    const cpm_attBadge = playerBadge(cpm_rows2[0] && cpm_rows2[0].badge, userId);
    const cpm_defBadge = stageBadgeToken(cpm_powerId, cpm_armyId, cpm_stage);
    const matchCheers = buildMatchCheers(await getCheerDataForMatch(userId));
    const cpm_pFormInfo = getFormationInfo(cpm_playerFormationId);
    // 敌方阵型元信息（generateOpponent → buildStageOpponentMembers 按关卡挂载，问题3）。
    // 注意：挂载在 cpm_opp 数组上，cpm_defMembers 是 .map() 的新数组（属性丢失），要从 cpm_opp 取。
    const cpmNpcFid = cpm_opp.formationId || NPC_FORMATION_ID;
    const cpmNpcFormInfo = cpm_opp.formationId ? { structure: cpm_opp.formationEffect, name: cpm_opp.formationName } : getFormationInfo(cpmNpcFid);
    const cpm_nFormInfo = cpmNpcFormInfo;
    // 统一走 seedMatchRoster，确保半场重进（match@reEnterMatch / formation@reEnterGame）
    // 完整保留已施加教练加成后的名单、队名、队徽与阵型。
    seedMatchRoster(cpm_ms, {
      att: cpm_attMembers, def: cpm_defMembers,
      coaches: cpm_coachData.coachs, matchCheers,
      formationBase: cpm_mode === 3 ? { players: cpm_full11, clubBonus: cpm_coachData.clubBonus, guildTech: cpm_coachData.guildTech } : null,
      controlRate: _possCPM, mode: cpm_mode, turns: cpm_turnsArr,
      attName: cpm_playerTeamName, defName: cpm_opponentTeamName,
      attBadge: cpm_attBadge, defBadge: cpm_defBadge,
      formationId: cpm_playerFormationId, defFormationId: cpmNpcFid,
      attFormationEffect: cpm_pFormInfo.structure, defFormationEffect: cpm_nFormInfo.structure,
    });
    const cpm_ballOwner = cpm_attMembers.length > 0 ? cpm_attMembers[0].id : 0;
    const cpm_recordInfos = { att: {}, def: {} };
    cpm_attMembers.forEach(function(m) { cpm_recordInfos.att[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 }; });
    cpm_defMembers.forEach(function(m) { cpm_recordInfos.def[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 }; });
    const kits = matchKits(cpm_rows2[0]);
    const cpm_attTeamObj = { score: 0, name: cpm_playerTeamName, isSelf: true, teamName: cpm_playerTeamName, controlRate: _possCPM, canChangeNum: 3, badge: cpm_attBadge, playerId: String(userId), member: cpm_attMembers, members: cpm_attMembers, coach: cpm_coachData.coachs, coachs: cpm_coachData.coachs, ...matchCheers.att, clothes: kits.home, formationId: cpm_playerFormationId, formationEffect: cpm_pFormInfo.structure, formationName: cpm_pFormInfo.name };
    const cpm_defTeamObj = { score: 0, name: cpm_opponentTeamName, isSelf: false, teamName: cpm_opponentTeamName, controlRate: 1 - _possCPM, canChangeNum: 0, badge: cpm_defBadge, playerId: '0', member: cpm_defMembers, members: cpm_defMembers, coach: [], coachs: [], ...matchCheers.def, clothes: kits.rival, formationId: cpmNpcFid, formationEffect: cpm_nFormInfo.structure, formationName: cpm_nFormInfo.name };
    return { state: 1,
      data: {
        matchId: cpm_matchId, uuid: String(userId), powerId: cpm_powerId,
        // armyId 口径必须与 power@enterArmy 一致（game.js:1246）：
        // 教程脚本钩子按「powerId==1 时 armyId=关内序号 1..9」判断
        // （MatchUtil doGuide_pass:1204 `powerId==1 and armyId==5`、doGuide_calcLinePass:1285 `armyId==7`），
        // powerId≥2 时用全码（2002..）。发全码 1005 会让教程 1-5/1-6/1-7/1-9 的强制传球/直塞钩子全失效。
        armyId: (cpm_powerId === 1) ? (cpm_armyId % 1000) : cpm_armyId,
        attTeam: cpm_attTeamObj, defTeam: cpm_defTeamObj,
        attType: cpm_mode, isAttack: true, myFormationList: buildMatchFormations(cpm_rows2[0]?.level, cpm_rows), formationId: cpm_playerFormationId,
        myCoachs: cpm_coachData.myCoachs,
        totalTime: cpm_totalTime, guestRate: 1 - _possCPM, hostRate: _possCPM, controlRate: _possCPM, ballOwner: cpm_ballOwner,
        attTurn: cpm_turnsArr.filter(function(t){return t.attSide===1;}).length, defTurn: cpm_turnsArr.filter(function(t){return t.attSide===2;}).length, turns: cpm_turnsArr, targetId: String(userId),
        attCheerSkills: [], defCheerSkills: [],
        recordInfos: cpm_recordInfos, gameState: 1, cd: 30,
        teamData: {
          attTeam: cpm_attTeamObj,
          defTeam: cpm_defTeamObj,
          attTurn: cpm_turnsArr.filter(function(t){return t.attSide===1;}).length, defTurn: cpm_turnsArr.filter(function(t){return t.attSide===2;}).length,
        },
        hostTeam: {
          attTeam: cpm_attTeamObj,
          defTeam: cpm_defTeamObj,
          attTurn: cpm_turnsArr.filter(function(t){return t.attSide===1;}).length, defTurn: cpm_turnsArr.filter(function(t){return t.attSide===2;}).length,
        },
        guestTeam: { clothes: kits.rival, name: cpm_opponentTeamName, teamName: cpm_opponentTeamName, formationId: cpmNpcFid, member: cpm_defMembers, members: cpm_defMembers, coach: [], coachs: [] },
      }
    };
  }
  if (action === 'match@getMatchState') {
    const gst = getMS(userId);
    // 本地引擎模式：客户端问的是「是否需要点球大战」，回 1（常规时间）即可。
    // 原实现把 object 塞进 matchState 字符串，客户端拿它和数字 2 比永远不等。
    if (gst._pvp) return { state: 1, data: { matchState: gst.half >= 2 ? 1 : 1, attScore: gst.attScore, defScore: gst.defScore } };
    return { state: 1, data: { matchState: JSON.stringify({ attScore: gst.attScore, defScore: gst.defScore, round: gst.round }) } };
  }
  if (action === 'match@reEnterMatch') {
    const reSt = getMS(userId);
    if (reSt.matchKind === 'pvp') {
      const args = q?.matchId ?? q?.param1 ?? params?.[0] ?? reSt._pvpMatchId;
      return require('./game').handle('formation@getPrepareFormation', [], userId, {formationType:9,args});
    }
    const rePlayerData = (await db_get('players', { userId }))[0] || {};
    const reSignedRows = await db_get('members', { userId });
    // 有本场名单就原样复用（2026-11-01 用户问题3）：掉线重进/半场重进必须看到同一批人
    // PVP 有自己的名单（st._pvpAtt/_pvpDef），不能拿上一场 PVE 的 _roster
    const _reRoster = reSt._pvp ? null : buildHalfTimeTeams(reSt);
    let reAttMembers, reDefMembers, reFormationId, reNPCForm;
    if (_reRoster && _reRoster.att.length > 0 && _reRoster.def.length > 0) {
      reAttMembers = _reRoster.att;
      reDefMembers = _reRoster.def;
      reFormationId = Number(_reRoster.formationId || rePlayerData.formationId) || 1;
      const _reDefFid = _reRoster.defFormationId || NPC_FORMATION_ID;
      reNPCForm = { id: _reDefFid, info: getFormationInfo(_reDefFid) };
    } else {
      const rePlayerStep = rePlayerData.guideStep || 't1';
      reFormationId = Number(rePlayerData.formationId) || 1;
      const reSigned = reSignedRows.filter(m => m.isSigned);
      const reFull11 = getFull11Players(rePlayerStep.split('|')[0], reSigned, reFormationId, rePlayerData.formationMembers, rePlayerData.legendEquips);
      const reFORM = getFormationById(reFormationId);
      const reFormPos = assignFormationPositions(reFORM);
      reAttMembers = reFull11.map((s, i) => {
        const m = buildEngineMember(Object.assign({}, s, { posName: reFormPos[i] }), reFull11, reFormationId);
        m.clothes = String((i % 6) + 1);
        return m;
      });
      // 敌方阵型与首半场一致（stageNPCFormation 按关卡确定性选阵型，问题3）
      reNPCForm = stageNPCFormation({ powerId: reSt.powerId, armyId: reSt.armyId });
      const reDefFormation = reNPCForm.slots;
      const reNpcPos = assignFormationPositions(reDefFormation);
      reDefMembers = reDefFormation.map((p, i) => {
        const npc = { memberId: 100 + i, quality: 3, star: 1, line: p.line, x: p.x, num: i + 1, name: '对手' + (i + 1), posName: reNpcPos[i] };
        const m = buildMatchMember(npc);
        return { ...m, id: 100 + i, isSelf: false, clothes: String((i % 6) + 1),
          y: formationLineToRow(p.line), resistX: formationXToCol(p.x), celebrate: '',
        };
      });
    }
    reAttMembers.forEach(p => delete p.lineInfo);
    reDefMembers.forEach(p => delete p.lineInfo);
    // 设置盯防关系
    assignMarking(reAttMembers, reDefMembers);
    assignMarking(reDefMembers, reAttMembers);
    var reTotalTime = 180;
    var reTurns = generateMatchTurns(reSt.controlRate || 0.5, reSt._mode || 3);
    var [reAttTurn, reDefTurn] = halfTimeCounts(reSt, reTurns);
    const matchCheers = _reRoster?.matchCheers || buildMatchCheers(await getCheerDataForMatch(userId), reSt.matchKind === 'league');
    const coachDataRE1 = await halfTimeCoaches(userId, _reRoster);
    // 重连时也要补同样的俱乐部加成，否则「掉线重进」后属性比开赛时低
    // （名单复用模式下属性已含加成，不能重复叠加）
    if (!_reRoster) {
      applyCoachClubBonus(reAttMembers, coachDataRE1.clubBonus);
      applyCoachAttrToMembers(reAttMembers, coachDataRE1.coachs, coachDataRE1.guildTech);
    }
    // 构建 recordInfos
    const recordInfosRE1 = { att: {}, def: {} };
    reAttMembers.forEach(function(m) {
      recordInfosRE1.att[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 };
    });
    reDefMembers.forEach(function(m) {
      recordInfosRE1.def[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 };
    });
    // 队名/队徽沿用本场（问题6）
    const _reAttName = (_reRoster && _reRoster.attName) || '本地球队';
    const _reDefName = (_reRoster && _reRoster.defName) || '对手球队';
    const _reAttBadge = (_reRoster && _reRoster.attBadge) || '';
    const _reDefBadge = (_reRoster && _reRoster.defBadge) || '';
    const kits = matchKits(rePlayerData);
    return { state: 1, data: {
        powerId: reSt.powerId || 0, armyId: reSt.armyId || 0,
        ...(reSt.activityArmyId != null ? { activityArmyId: reSt.activityArmyId } : {}),
        ...(reSt.activityArmyId != null && reSt.bindMatchId === 1 ? { matchId: reSt.matchId, bindMatchId: 1 } : {}),
        ...(['arena', 'kfArena'].includes(reSt.matchKind) && reSt.arenaPending?.bindMatchId === 1 && reSt.arenaPending.matchId
          ? { matchId: reSt.arenaPending.matchId, bindMatchId: 1 } : {}),
        ...(reSt.clubRound ? { matchId: reSt.clubRound.matchId, bindMatchId: 1 } : {}),
        ...(_reRoster?.canChangeNum != null ? { canChangeNum: _reRoster.canChangeNum } : {}),
        attTeam: { clothes: kits.home, score: reSt.attScore, name: _reAttName, isSelf: true, teamName: _reAttName, controlRate: (reSt.controlRate || 0.5), canChangeNum: _reRoster?.canChangeNum ?? 3, badge: _reAttBadge, playerId: String(userId), member: reAttMembers, members: reAttMembers, coach: coachDataRE1.coachs, coachs: coachDataRE1.coachs, ...matchCheers.att, formationId: reFormationId, formationEffect: getFormationInfo(reFormationId).structure, formationName: getFormationInfo(reFormationId).name },
        defTeam: { clothes: kits.rival, score: reSt.defScore, name: _reDefName, isSelf: false, teamName: _reDefName, controlRate: (1 - (reSt.controlRate || 0.5)), canChangeNum: 0, badge: _reDefBadge, playerId: '0', member: reDefMembers, members: reDefMembers, coach: _reRoster?.npcCoaches || [], coachs: _reRoster?.npcCoaches || [], ...matchCheers.def, formationId: reNPCForm.id, formationEffect: reNPCForm.info.structure, formationName: reNPCForm.info.name },
        attTurn: reAttTurn, defTurn: reDefTurn,
        totalTime: reTotalTime, turns: reTurns, controlRate: (reSt.controlRate || 0.5), attType: reSt._mode || 3,
        continueTime: 45, attCheerSkills: [], defCheerSkills: [],
        attAddTurnByHalfChange: 0, defAddTurnByHalfChange: 0,
        myCoachs: coachDataRE1.myCoachs, myFormationList: buildMatchFormations(rePlayerData.level, reSignedRows),
        recordInfos: recordInfosRE1, isAttack: true, gameState: 1, cd: 30, formationId: reFormationId,
        hostTeam: {
          attTeam: { clothes: kits.home, name: _reAttName, teamName: _reAttName, formationId: reFormationId, member: reAttMembers, members: reAttMembers, coach: coachDataRE1.coachs, coachs: coachDataRE1.coachs },
          defTeam: { clothes: kits.rival, name: _reDefName, teamName: _reDefName, formationId: reNPCForm.id, member: reDefMembers, members: reDefMembers, coach: _reRoster?.npcCoaches || [] },
          attTurn: reAttTurn, defTurn: reDefTurn,
        },
        guestTeam: { clothes: kits.rival, name: _reDefName, teamName: _reDefName, formationId: reNPCForm.id, member: reDefMembers, members: reDefMembers, coach: _reRoster?.npcCoaches || [] },
    }};
  }
  if (action === 'match@endMatch') {
    return { state: 1, data: { state: 1 } };
  }
  // match@end — 比赛结束通知（客户端在比赛结算后调用）
  if (action === 'match@end') {
    return { state: 1, data: { state: 1 } };
  }
  // match@ping — 比赛心跳/延迟检测
  if (action === 'match@ping') {
    const ping = (q && q.ping) || params[0] || '0';
    return { state: 1, data: { ping: parseInt(ping) || 0, serverTime: Math.floor(Date.now() / 1000) } };
  }
  // match@getCd — 获取比赛等待CD
  if (action === 'match@getCd') {
    return { state: 1, data: { cd: 0 } };
  }
  // match@getHalfCd — 获取半场CD
  if (action === 'match@getHalfCd') {
    const ms = getMS(userId);
    return { state: 1, data: { cd: ladderFormationBase(ms,ms._pvpMatchId) ? 10000 : 0 } };
  }
  // match@say — 比赛弹幕
  if (action === 'match@say') {
    return { state: 1, data: { state: 1 } };
  }
  // match@support — 观战助威
  if (action === 'match@support') {
    return { state: 1, data: { state: 1 } };
  }
  // match@enterMatch — PVP匹配进入比赛（复用共享 matchData 构建）
  if (action === 'match@enterMatch') {
    const uuid = (q && q.uuid) || params[0] || '';
    const matchId = (q && q.matchId) || params[1] || '';
    const matchType = (q && q.matchType) || params[2] || '1';
    // 天梯赛：HTTP 桥把 PVPConnWidget 的 kfcmgr:send 也转发到这里。
    // matchId 以 pvp_ 开头 → 走 PVP 专用数据（双方都是真人阵容，对手是人机）。
    if (String(matchId).startsWith('pvp_')) {
      if (String(uuid) !== String(userId)) return { state: 0, data: { msg: '天梯参赛球队不匹配' } };
      const pvp = require('./pvp');
      return pvp.handleKfc('match@enterMatch', params, {
        ...q, uuid, matchId, matchType,
      });
    }
    const data = await buildPvEMatchData(userId, matchId || undefined);
    data.uuid = uuid;
    return { state: 1, data };
  }

  // === 半场重新进入 === 复用 match@reEnterMatch 同一套名单复用口径（2026-12-11 修：不再重建假「对手1..11」）
  if (action === 'formation@reEnterGame') {
    const reSt = getMS(userId);
    // 原包 441ec2bc:533、10cec43f:367 传 formationType 和 args。保留旧版无参读取当前阵容。
    const type = pickOne(q, params, 'formationType', 0);
    const args = pickOne(q, params, 'args', 1) ?? q?.matchId;
    const specified = params?.length || q?.matchId !== undefined || q?.formationType !== undefined || q?.args !== undefined ||
      q?.param1 !== undefined || q?.param2 !== undefined;
    if (Number(type) === 7 || (reSt.matchKind === 'clubChallenge' && specified)) {
      if (String(type) !== '7' || !clubChallengeBase(reSt,args) ||
          [q?.targetId,q?.args,q?.param2,params?.[1]].some(id=>id!==undefined && String(id)!==String(args))) {
        return {state:0,data:{msg:'公会挑战对手已变更'}};
      }
      return require('./game').handle('formation@getPrepareFormation', [], userId, {formationType:7,args});
    }
    if (Number(type) === 9 || reSt.matchKind === 'pvp') {
      if (String(type) !== '9' || !ladderFormationBase(reSt,args) ||
          [q?.matchId,q?.args,q?.param2,params?.[1]].some(id=>id!==undefined && id!==args)) {
        return {state:0,data:{msg:'本场天梯阵容不可用'}};
      }
      const base = ladderFormationBase(reSt,args);
      const result = await require('./game').handle('formation@getPrepareFormation', [], userId, {formationType:9,args});
      if (result.state===1) base.halfReturned=true;
      return result;
    }
    if (Number(type) === 30 || (reSt.matchKind === 'kfArena' && specified)) {
      if (reSt.matchKind !== 'kfArena' || String(type) !== '30' || !arenaFormationBase(reSt,args) ||
          [q?.matchId,q?.args,q?.param2,params?.[1]].some(id => id !== undefined && String(id) !== String(args))) {
        return {state:0,data:{msg:'本场阵容不可用'}};
      }
    }
    if (Number(type) === 2 || (reSt.matchKind === 'league' && specified)) {
      if ((type !== '2' && type !== 2) || !leagueFormationBase(reSt, args) ||
          [q?.matchId, q?.args, q?.param2, params?.[1]].some(id => id !== undefined && id !== args)) {
        return { state: 0, data: { msg: '本场阵容不可用' } };
      }
    }
    const rePlayerData = (await db_get('players', { userId }))[0] || {};
    const reSignedRows = await db_get('members', { userId });
    const _reRoster = reSt._pvp ? null : buildHalfTimeTeams(reSt);
    let reAttMembers, reDefMembers, reFormationId, reNPCForm;
    if (_reRoster && _reRoster.att.length > 0 && _reRoster.def.length > 0) {
      reAttMembers = _reRoster.att;
      reDefMembers = _reRoster.def;
      reFormationId = Number(_reRoster.formationId || rePlayerData.formationId) || 1;
      const _reDefFid = _reRoster.defFormationId || NPC_FORMATION_ID;
      reNPCForm = { id: _reDefFid, info: getFormationInfo(_reDefFid) };
    } else {
      const rePlayerStep = rePlayerData.guideStep || 't1';
      reFormationId = Number(rePlayerData.formationId) || 1;
      const reSigned = reSignedRows.filter(m => m.isSigned);
      const reFull11 = getFull11Players(rePlayerStep.split('|')[0], reSigned, reFormationId, rePlayerData.formationMembers, rePlayerData.legendEquips);
      const reFORM = getFormationById(reFormationId);
      const reFormPos = assignFormationPositions(reFORM);
      reAttMembers = reFull11.map((s, i) => {
        const m = buildEngineMember(Object.assign({}, s, { posName: reFormPos[i] }), reFull11, reFormationId);
        m.clothes = String((i % 6) + 1);
        return m;
      });
      // 敌方阵型与首半场一致（stageNPCFormation 按关卡确定性选阵型）
      reNPCForm = stageNPCFormation({ powerId: reSt.powerId, armyId: reSt.armyId });
      const reDefFormation = reNPCForm.slots;
      const reNpcPos = assignFormationPositions(reDefFormation);
      reDefMembers = reDefFormation.map((p, i) => {
        const npc = { memberId: 100 + i, quality: 3, star: 1, line: p.line, x: p.x, num: i + 1, name: '对手' + (i + 1), posName: reNpcPos[i] };
        const m = buildMatchMember(npc);
        return { ...m, id: 100 + i, isSelf: false, clothes: String((i % 6) + 1),
          y: formationLineToRow(p.line), resistX: formationXToCol(p.x), celebrate: '',
        };
      });
    }
    reAttMembers.forEach(p => delete p.lineInfo);
    reDefMembers.forEach(p => delete p.lineInfo);
    // 设置盯防关系
    assignMarking(reAttMembers, reDefMembers);
    assignMarking(reDefMembers, reAttMembers);
    const reTotalTime = 180;
    const reTurns = generateMatchTurns(reSt.controlRate || 0.5, reSt._mode || 3);
    const [reAttTurn, reDefTurn] = halfTimeCounts(reSt, reTurns);
    const matchCheers = _reRoster?.matchCheers || buildMatchCheers(await getCheerDataForMatch(userId), reSt.matchKind === 'league');
    const coachDataRE2 = await halfTimeCoaches(userId, _reRoster);
    // 兜底重建模式才补教练加成（复用 _roster 时属性已含加成，不重复叠加）
    if (!_reRoster) {
      try { applyCoachClubBonus(reAttMembers, coachDataRE2.clubBonus); } catch (e) { /* ignore */ }
      try { applyCoachAttrToMembers(reAttMembers, coachDataRE2.coachs, coachDataRE2.guildTech); } catch (e) { /* ignore */ }
    }
    // 构建 recordInfos
    const recordInfosRE2 = { att: {}, def: {} };
    reAttMembers.forEach(function(m) {
      recordInfosRE2.att[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 };
    });
    reDefMembers.forEach(function(m) {
      recordInfosRE2.def[String(m.memberId || m.id)] = { hp: m.hp || 100, maxhp: m.maxhp || 100, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0 };
    });
    const _reAttName = (_reRoster && _reRoster.attName) || rePlayerData.name || '本地球队';
    const _reDefName = (_reRoster && _reRoster.defName) || '对手球队';
    const _reAttBadge = (_reRoster && _reRoster.attBadge) || playerBadge(rePlayerData.badge, userId);
    const _reDefBadge = (_reRoster && _reRoster.defBadge) || '';
    // 客户端 MatchController.handlePrepareFormation 先用「顶层」attTeam/defTeam 判断走哪条解码分支，
    // 因此顶层镜像一份，避免 formationType != pvp 时误走 reEnterMath 而崩。
    const kits = matchKits(rePlayerData);
    const _reTeamPair = {
      attTeam: { clothes: kits.home, score: reSt.attScore, name: _reAttName, isSelf: true, teamName: _reAttName, controlRate: (reSt.controlRate || 0.5), canChangeNum: _reRoster?.canChangeNum ?? 3, badge: _reAttBadge, playerId: String(userId), member: reAttMembers, members: reAttMembers, coach: coachDataRE2.coachs.length > 0 ? coachDataRE2.coachs : [], coachs: coachDataRE2.coachs, ...matchCheers.att, formationId: reFormationId, formationEffect: getFormationInfo(reFormationId).structure, formationName: getFormationInfo(reFormationId).name },
      defTeam: { clothes: kits.rival, score: reSt.defScore, name: _reDefName, isSelf: false, teamName: _reDefName, controlRate: (1 - (reSt.controlRate || 0.5)), canChangeNum: 0, badge: _reDefBadge, playerId: '0', member: reDefMembers, members: reDefMembers, coach: _reRoster?.npcCoaches || [], coachs: _reRoster?.npcCoaches || [], ...matchCheers.def, formationId: reNPCForm.id, formationEffect: reNPCForm.info.structure, formationName: reNPCForm.info.name },
      attTurn: reAttTurn, defTurn: reDefTurn, turns: reTurns, totalTime: reTotalTime,
    };
    return { state: 1, ..._reTeamPair, data: {
        powerId: reSt.powerId || 0, armyId: reSt.armyId || 0,
        ...(reSt.activityArmyId != null ? { activityArmyId: reSt.activityArmyId } : {}),
        ...(reSt.activityArmyId != null && reSt.bindMatchId === 1 ? { matchId: reSt.matchId, bindMatchId: 1 } : {}),
        ...(['arena', 'kfArena'].includes(reSt.matchKind) && reSt.arenaPending?.bindMatchId === 1 && reSt.arenaPending.matchId
          ? { matchId: reSt.arenaPending.matchId, bindMatchId: 1 } : {}),
        ...(reSt.clubRound ? { matchId: reSt.clubRound.matchId, bindMatchId: 1 } : {}),
        ...(_reRoster?.canChangeNum != null ? { canChangeNum: _reRoster.canChangeNum } : {}),
        attTeam: _reTeamPair.attTeam, defTeam: _reTeamPair.defTeam,
        attTurn: reAttTurn, defTurn: reDefTurn,
        totalTime: reTotalTime, turns: reTurns, controlRate: (reSt.controlRate || 0.5), attType: reSt._mode || 3,
        continueTime: 45, attCheerSkills: [], defCheerSkills: [],
        attAddTurnByHalfChange: 0, defAddTurnByHalfChange: 0,
        myCoachs: coachDataRE2.myCoachs, myFormationList: buildMatchFormations(rePlayerData.level, reSignedRows),
        recordInfos: recordInfosRE2, isAttack: true, gameState: 1, cd: 30, formationId: reFormationId,
        hostTeam: {
          attTeam: { clothes: kits.home, name: _reAttName, teamName: _reAttName, formationId: reFormationId, member: reAttMembers, members: reAttMembers, coach: coachDataRE2.coachs.length > 0 ? coachDataRE2.coachs : [], coachs: coachDataRE2.coachs },
          defTeam: { clothes: kits.rival, name: _reDefName, teamName: _reDefName, formationId: reNPCForm.id, member: reDefMembers, members: reDefMembers, coach: _reRoster?.npcCoaches || [] },
          attTurn: reAttTurn, defTurn: reDefTurn,
        },
        guestTeam: { clothes: kits.rival, name: _reDefName, teamName: _reDefName, formationId: reNPCForm.id, member: reDefMembers, members: reDefMembers, coach: _reRoster?.npcCoaches || [] },
    }};
  }
  // (formation@getPrepareFormation 已由 game.js 处理)

  // === 任务 ===
  if (action === 'task@getTaskInfo' || action === 'task@getTaskList') {
    const { shown, hasFinishTask } = await taskState(userId);
    return { state: 1, data: { tasks: shown, update: { hasFinishTask } } };
  }

  if (action === 'task@doneTask') {
    const ids = [q?.taskId, q?.param1, params[0]].filter(v => v !== undefined)
      .map(require('../equipment-inventory').integer);
    if (!ids.length || ids.some(id => id !== ids[0])) return { state: 0, data: { msg: '请核对目标编号' } };
    return claimGoal(userId, ids[0]);
  }
  // c6ccf9ef:300-317 为试玩包下载奖励，原客户端遍历 data.reward。
  if (action === 'task@getPreviewRewardInfo') return { state: 1, data: { reward: [] } };
  if (action === 'task@getPreviewReward') {
    return { state: 0, data: { msg: '本地完整包不提供试玩包下载奖励' } };
  }

  // === 其余 ===
  // [DEAD CODE] shop@getShopList：**客户端没有这个端点**。
  //   1.apk 的 Actions.lua（decompiled_1apk/hash/10cec43fe9cf375dce301b3fee332b9f.lua）里
  //   只有 champion@getShopList（:1942），全量语料搜不到任何 "shop@" 前缀；4.4 语料同样没有。
  //   之前这里回的「金币包/钻石包/体力包」是纯臆造的货架，只会误导后续排查，已删；
  //   现在统一落到 stubs.js 的兜底（带 stub:true + [STUB] 日志）。
  // === 装备背包 / 证书背包 ===
  if (action === 'bag@getGoods') {
    // 证书列表：客户端属性培养「办证」按钮 → actions.bagGetGoods（"bag@getGoods","type=5"）→ 读 data.goods
    // 每项只消费 worthLv/num/maxPoint（41961a2a:1104-1240）。
    // 注意：私服 HTTP 桥（client-patch/Application.lua 的 makeSender）只发 action + userId + paramN，
    //       **不会带 Actions.lua 模板里的 type=5**，所以客户端实际请求是 `bag@getGoods&userId=`（不带 type）。
    //       而全量反编译语料里 bag@getGoods 只有这一个调用点 → 默认返回证书；
    //       装备背包走显式 type=equip 保留（客户端目前没有背包界面）。
    const p = (await db_get('players', { userId }))[0];
    // 取 type 兼容三种形态：命名 type= / 补丁的 param1 / params[0]（见 params.js 口径）
    const typeArg = (q.type !== undefined && q.type !== '') ? q.type
      : ((q.param1 !== undefined && q.param1 !== '') ? q.param1 : (params && params[0]));
    const wantsEquip = String(typeArg) === 'equip' || String(typeArg) === '0';
    if (!wantsEquip) {
      const inv = parseCertInventory(p && p.certs);
      const goods = Object.keys(inv)
        .map(k => ({ grade: parseInt(k) || 0, num: parseInt(inv[k]) || 0 }))
        .filter(x => x.grade >= 2 && x.num > 0)
        .sort((a, b) => b.grade - a.grade)
        .map(x => ({ id: x.grade, worthLv: x.grade, num: x.num, maxPoint: certMaxPoint(x.grade) }));
      return { state: 1, data: { state: 1, goods } };
    }
    // 穿戴时已从 equipBag 扣掉一件。同编号的槽内物品不占用背包余量。
    // 只在副本上整理旧档，浏览空包或坏档都不能发放物品或写回库存。
    const bag = inventoryCopy(p?.equipBag);
    if (!bag) return { state: 0, data: { msg: '背包装备记录异常，未修改库存' } };
    const bagEntries = [];
    const materials = [];
    const goods = {};
    for (const [key, item] of Object.entries(bag)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (equipPieceById[key] || isEquipPieceEntry(item)) {
        const count = equipPieceCount(item, key);
        if (count > 0) goods[key] = buildPieceBagItem(equipPieceById[key], count);
        continue;
      }
      // 在转换前检查原始行，防止 true、[1] 等显示成可扣的材料。
      const available = wholeCount(item, key);
      const id = Number(item.id);
      if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== key) continue;
      const raw = item.num === undefined ? 1 : item.num;
      if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+$/.test(raw))) continue;
      const num = Number(raw);
      if (!Number.isSafeInteger(num) || num <= 0) continue;
      item.id = id;
      item.num = num;
      if (item.quality != null) item.quality = Number(item.quality);
      if (item.pos != null) item.pos = Number(item.pos);
      // 旧档可能没有 type；突破道具按定义分流。异常档位无法安全查图，跳过该行。
      const breakDef = BREAKTHROUGH_EQUIPS.find(e => e.id === id);
      if (!breakDef && (Number(item.type) === 5 || (!item.type && item.pos))) {
        const star = Number(item.starLevel || item.star || 1);
        if (!equipmentStats(item) || !Number.isSafeInteger(star) || (item.pos != null && !Number.isInteger(item.pos)) ||
            (item.quality != null && !Number.isInteger(item.quality))) continue;
      }
      // 旧商店只存 equipBag。保留玩家原物件，不凭编号补技能、补穿戴或改写存档。
      if (!breakDef && (Number(item.type) === 37 || require('../legend-equipment').isLegendSku(id))) {
        goods[key] = require('../legend-equipment').legendLook({ ...item, type: 37 });
        continue;
      }
      normalizeEquipLook(item);
      bagEntries.push([key, item, breakDef, available]);
      if (!breakDef && available > 0 && Number.isInteger(item.pos) && item.pos >= 1 && item.pos <= 6 &&
          Number.isInteger(item.quality) && item.quality >= 1 && item.quality < 6) {
        materials.push(item);
      }
    }
    for (const [eid, equip, breakDef, available] of bagEntries) {
      // 突破道具（130001~130018）
      // 注意：原来条件写成 `equip.id > 130000`，把 140001+ 的普通装备也吞进这个分支了 →
      // 普通装备被当成「传奇装备(type=37)」且属性全部写 0（穿上等于没加成）。这里改成按表精确匹配。
      if (breakDef) {
        // 旧库存可能还记着已停发的副本。背包已有件不挂缺件入口，也不改库存。
        const dropSrc = breakDef.dropSource || [];
        goods[eid] = {
          id: equip.id, name: breakDef.name || equip.name, pic: breakDef.pic || equip.pic,
          // 客户端 DropItem.breakStarItem = 36，按 breakStar 取 common/itemIcon/icon_breakStar<n>.png
          type: 36, breakStar: breakDef.breakStar || 1, dropType: 72,
          quality: equip.quality || breakDef.quality || 1,
          pos: 0, state: 0, num: equip.num || 1, maxNum: equip.maxNum || 1,
          att: 0, def: 0, hp: 0, keep: 0, pass: 0, kick: 0, shoot: 0,
          intercept: 0, endure: 0, resist: 0,
          intro: (breakDef && breakDef.intro) || equip.intro || '品质突破道具',
          equipIntro: (breakDef && breakDef.intro) || '',
          useLevel: 1, dropSource: dropSrc, combineSource: [], source: dropSrc,
        };
        continue;
      }
      // 4e4b2ce3:184–192，1 已穿、2 可穿、3 可合成。普通成品作为材料时仍可穿。
      // 只检查条目自身的已穿标志。多件同号目标不能单独升品，不预告不可执行的合成。
      const worn = equip.equipped || Number(equip.state) === 1;
      const canUpgrade = available === 1 && equip.quality > 1 && equip.quality < 6;
      const combineSource = canUpgrade ? materials
        .filter(e => e.id !== equip.id && e.pos === equip.pos && e.quality === equip.quality - 1)
        .map(e => ({ id: e.id, name: e.name, quality: e.quality, num: 1 })) : [];
      const state = worn ? 1 : combineSource.length ? 3 : 2;
      // 从 allEquipDefs 查找 dropSource（装备背包中存储的对象可能没有 dropSource）
      const eqDef = equipById[equip.id] || allEquipDefs.find(e => e.pos === equip.pos && e.quality === equip.quality);
      const dropSrc = eqDef?.dropSource ?? equip.dropSource ?? [];
      goods[eid] = {
        id: equip.id, name: equip.name, pic: equip.pic, type: 5, dropType: 26, quality: equip.quality,
        pos: equip.pos, state,
        att: equip.att, def: equip.def, hp: equip.hp, keep: equip.keep,
        pass: equip.pass, kick: equip.kick || equip.shoot || 0,
        shoot: equip.shoot || equip.kick || 0,
        intercept: equip.intercept, endure: equip.endure, resist: equip.resist,
        num: equip.num, maxNum: equip.maxNum || 1,
        pieceNum: equip.pieceNum || 0, combineByPiece: equip.combineByPiece || false,
        intro: equip.intro || (eqDef ? eqDef.intro : ''), equipIntro: equip.equipIntro || (eqDef ? eqDef.equipIntro : ''),
        intro2: equip.intro2 || equip.equipIntro || eqDef?.equipIntro || '',
        useLevel: equip.userlv || 1, dropSource: dropSrc,
        combineSource,
        source: dropSrc,
      };
    }
    await applyEquipSources(userId, p, Object.values(goods));
    return { state: 1, data: { goods } };
  }

// 把一件装备写进成员的第 pos 个装备槽，并重算 rentAttribute（普通装备/神奇装备共用）
const EQUIP_RENT_KEYS = ['hp', 'att', 'kick', 'pass', 'def', 'keep', 'intercept', 'resist'];
async function writeMemberEquipSlot(userId, memberId, pos, item) {
  const members = await db_get('members', { userId, memberId: parseInt(memberId) });
  const m = members[0];
  if (!m) return null;
  let equipData = {};
  try { equipData = typeof m.equip === 'string' ? JSON.parse(m.equip || '{}') : (m.equip || {}); } catch (e) { equipData = {}; }
  if (item) equipData[pos] = Object.assign({}, item, { pos });
  else delete equipData[pos];
  const rentSum = EQUIP_RENT_KEYS.map(k => {
    let sum = 0;
    for (let s = 1; s <= 6; s++) { const e = equipData[s]; if (e) sum += (e[k] || 0); }
    return sum;
  });
  const rentAttribute = rentSum.join(',');
  await db_upsert('members', { userId, memberId: parseInt(memberId) }, { equip: JSON.stringify(equipData), rentAttribute });
  return { equip: JSON.stringify(equipData), rentAttribute };
}

  if (action === 'bag@equipMember') {
    const memberId = Number(pickOne(q, params, 'memberId', 0));
    const equipId = Number(pickOne(q, params, 'equipId', 1));
    const pos = Number(pickOne(q, params, 'pos', 2) ?? 1);
    if (![memberId, equipId, pos].every(n => Number.isSafeInteger(n) && n > 0)) {
      return { state: 0, data: { msg: '球员、装备或槽位无效' } };
    }
    const [player] = await db_get('players', { userId });
    if (!player) return { state: 0, data: { msg: '玩家不存在' } };
    let [m] = await db_get('members', { userId, memberId });
    if (!m) return { state: 0, data: { msg: '球员不存在' } };
    if (m.isSigned != null && !Number(m.isSigned)) return { state: 0, data: { msg: '球员尚未签约' } };

    // 89fe608c:2575 穿戴可能晚于一键强化。只认该球员本次自动取用的编号，
    // 即使仍有同款余件也不再扣。缺少凭据、无关编号或超时均走正常校验。
    const def = equipById[equipId];
    const age = Date.now() - Number(m._enhanceAt);
    if (age >= 0 && age < 5000 && Array.isArray(m._enhanceConsumed) && m._enhanceConsumed.includes(equipId)) {
      return { state: 1, data: { id: equipId, pos: def?.pos ?? pos, memberId, state: 1, equipped: true, consumedByUpgrade: true } };
    }
    const bag = inventoryCopy(player.equipBag);
    if (!bag) return inventoryConflict();
    const equip = bag[equipId];
    if (equipPieceById[equipId] || isEquipPieceEntry(equip)) return { state: 0, data: { msg: '请先合成装备碎片' } };
    if (!equip) return { state: 0, data: { msg: '装备不存在，请刷新后重试' } };

    // 请求 pos 可能含传奇槽偏移。按定义和旧档实际部位验证，不能用请求值解锁新槽。
    const targetPos = Number(def?.pos ?? equip.pos);
    const dbData = (await db_get('members_db', { memberId }))[0] || getMemberDB()?.getMemberData(memberId) || {};
    const line = Number(m.line ?? m.type ?? dbData.type);
    const quality = Number(m.quality ?? dbData.quality ?? 1);
    const { star, maxStar, wake } = starProgress({ ...m, quality });
    if (!wake || realStar(star, wake) >= maxStar || star >= 40 ||
        !Number.isInteger(targetPos) || targetPos < 1 || targetPos > (QUALITY_EQUIP_SLOTS[quality] || 0) ||
        (equip.pos != null && Number(equip.pos) !== targetPos) || wholeCount(equip, equipId) < 1) {
      return { state: 0, data: { msg: '该装备不可穿戴或槽位未开放' } };
    }
    // 无组别的自编号旧装备沿用原有兼容逻辑。有定义的物品不能靠删改组别跨组穿戴。
    const group = def?.posGroup || equip.posGroup;
    if ((group && !(Object.hasOwn(POSGROUP_LINE, group) && POSGROUP_LINE[group].includes(line))) ||
        (equip.posGroup && equip.posGroup !== group)) {
      return { state: 0, data: { msg: '装备与球员位置不符' } };
    }
    const equipData = inventoryCopy(m.equip);
    if (!equipData) return { state: 0, data: { msg: '球员装备记录异常' } };
    const worn = equipData[targetPos];
    if (worn?.id && Number(worn.id) !== equipId) return { state: 0, data: { msg: '该位置已有装备' } };
    // 重复穿同一件只回显，不能再从背包拿走一件。
    if (!worn?.id) {
      const target = realStar(star, wake) + 1;
      const tier = equipmentTier(equip);
      if (tier !== 0 && tier !== target) return { state: 0, data: { msg: `本次强化需要 +${target} 装备` } };
      if (!takeWhole(bag, equipId)) return inventoryConflict();
      equipData[targetPos] = { ...equip, num: 1, pos: targetPos, state: 1, equipped: true };
      const { equipBonus, equipValid } = calcTotalAttributes({ ...m, equip: equipData }, dbData);
      if (!equipValid) return { state: 0, data: { msg: '装备属性异常，未扣除装备' } };
      const rentAttribute = EQUIP_RENT_KEYS.map(k => equipBonus[k]).join(',');
      const patch = { equip: JSON.stringify(equipData), rentAttribute };
      await matchTransaction(async () => {
        if (!await db_update('members', { userId, memberId }, patch) ||
            !await db_update('players', { userId }, { equipBag: JSON.stringify(bag) })) {
          throw new Error('穿戴时球员或背包写入失败');
        }
        await recordGoal(userId, 13);
        if (target === 2 && def?.starLevel === 2) await recordGoal(userId, 14, 2);
      });
      m = { ...m, ...patch };
    }
    // 返回「装备对象」：客户端补丁（Application.lua patchPlayerDetailEquip）会用
    // data.id + data 调 member:updateEquipById()，state=1 让格子立刻显示为已装备。
    // 原版客户端 handleEquip 不消费响应，但返回装备对象不会破坏它（它只 resetPanel 重绘）。
    let lEquips = [];
    try { lEquips = player.legendEquips ? JSON.parse(player.legendEquips) : []; } catch(e) { lEquips = []; }
    const equippedNow = equipData[targetPos];
    // memberUpdate：穿装备后成员属性快照（2026-10-31 用户反馈「装备装备时的属性加成
    // 不是实时更新的」）。客户端 handleEquip 只重绘不回写 member 缓存，属性「+N」
    // 加成标签要等重进详情才变；Application 补丁 patchPlayerDetailEquip 消费这个字段
    // 调 user:updateMemberInfo(memberUpdate) 后即可实时刷新（与强化 handlerUpgrade
    // 89fe608c:2534 同一条链）。与装备对象分开嵌套，避免 att/hp 等同名字段互相覆盖。
    let memberUpdate;
    try {
      memberUpdate = buildFullMemberInfo(dbData, m, lEquips, bag, player);
      await applyEquipSources(userId, player, memberUpdate.equipSlots);
    }
    catch (e) { console.log('[EQUIP] memberUpdate build fail: ' + (e && e.message)); }
    return { state: 1, data: { ...normalizeEquipLook({ ...equippedNow }), num: 1, memberId, rentAttribute: m.rentAttribute, ...(memberUpdate ? { memberUpdate } : {}) } };
  }

  if (action === 'bag@compoundGoods') {
    // 客户端 Actions.lua:434 combineEquip = { "bag@compoundGoods", "goodId=%s&num=1&parentId=%s" }
    // 客户端补丁只传两个占位值，完整模板中间另有固定的 num=1。
    const full = q?.param3 !== undefined || params?.[2] !== undefined;
    // 命名、桥接和原包字段同时存在时不得互相冲突，也不能把空值或布尔值折成自动选料。
    const arg = (values, fallback) => {
      const present = values.filter(v => v !== undefined);
      if (!present.length) return fallback;
      if (present.some(v => !Number.isSafeInteger(v) && !(typeof v === 'string' && /^\d+$/.test(v)))) return NaN;
      const n = Number(present[0]);
      return present.every(v => Number(v) === n) ? n : NaN;
    };
    const goodId = arg([q.goodId, q.param1, params[0]]);
    const parentId = arg([q.parentId, full ? q.param3 : q.param2, params[full ? 2 : 1]], 0);
    const num = full ? arg([q.num, q.param2, params[1]]) : arg([q.num], 1);
    if (num !== 1) return { state: 0, data: { msg: '每次只能合成一件装备' } };
    if (!Number.isSafeInteger(goodId) || goodId < 1 || !Number.isSafeInteger(parentId) || parentId < 0) {
      return { state: 0, data: { msg: '装备或材料编号无效' } };
    }
    const p = (await db_get('players', { userId }))[0];
    if (!p) return { state: 0, data: { msg: '玩家不存在' } };
    const bag = inventoryCopy(p.equipBag);
    if (!bag) return inventoryConflict();

    // 分支 1：装备碎片合成（兼容直接传碎片 id 900xxx 与 PlayerDetail 装备槽传目标装备 id 140xxx）
    const directEntry = bag[goodId];
    // 明确指定成品材料时，过期的目标编号不能转成扣碎片的请求。
    const pieceDef = equipPieceById[goodId] || (!parentId && !Object.hasOwn(bag, goodId) && equipPieceByTargetId[goodId]);
    if (pieceDef) {
      if (parentId !== 0) return { state: 0, data: { msg: '碎片合成不能指定成品材料，未扣除物品' } };
      const { id: pieceKey, maxNum, targetId } = pieceDef;
      const curNum = Object.hasOwn(bag, pieceKey) ? equipPieceCount(bag[pieceKey], pieceKey) : 0;
      if (curNum < 0) return inventoryConflict();
      if (curNum < maxNum) {
        return { state: 0, data: { msg: `碎片数量不足（${curNum}/${maxNum}）` } };
      }
      const targetDef = equipById[targetId];
      if (!targetDef) return { state: 0, data: { msg: '目标装备定义不存在' } };

      // 扣除 maxNum 片碎片（归零则删除）
      const leftNum = curNum - maxNum;
      if (leftNum > 0) {
        bag[pieceKey] = buildPieceBagItem(pieceDef, leftNum);
      } else {
        delete bag[pieceKey];
      }

      // 合成目标成装入包（若已有同 id 成装则堆叠 +1）
      const wholeItem = {
        ...targetDef,
        id: targetDef.id,
        type: 5,
        state: 0,
        equipped: false,
        num: 1,
        maxNum: 1,
        pieceNum: 0,
        combineByPiece: false,
        isPiece: false,
      };
      if (!addWhole(bag, wholeItem)) return inventoryConflict();
      if (!await db_update('players', { userId }, { equipBag: JSON.stringify(bag) })) {
        throw new Error('合成装备入库失败');
      }
      await recordGoal(userId, 15, 1, pieceKey);

      // 响应对象供 PlayerDetail.handleCombine（89fe608c:2195 → updateEquipById(data.id, data)）
      // 原地把对应槽位从 state=3（合成）刷新为 state=2（canEquip 可直接穿戴）。
      const dropSrc = targetDef.dropSource || [];
      return {
        state: 1,
        data: {
          ...wholeItem,
          id: targetDef.id,
          state: 2,
          num: 1,
          maxNum: 1,
          pieceNum: 0,
          combineByPiece: false,
          isPiece: false,
          combine: [],
          pieceLeft: leftNum,
          useLevel: targetDef.userlv || 1,
          dropSource: dropSrc,
          source: dropSrc,
        },
      };
    }

    // 分支 2：现有成装升品玩法（消耗 1 件同部位低一品质未穿戴成装，品质 +1）
    const equip = directEntry;
    if (!equip) return { state: 0, data: { msg: '装备不存在' } };
    // 89fe608c:2206 详情合成只传所选 id、parentId。若其他球员已穿同号装备，
    // 旧详情可能把余件隐藏，发来的是碎片目标号。此时不能自动改扣成品材料。
    const pieces = equipPieceByTargetId[goodId];
    if (!parentId && pieces && bag[pieces.id]) {
      const members = await db_get('members', { userId });
      for (const member of members) {
        const slots = inventoryCopy(member.equip);
        if (!slots) return { state: 0, data: { msg: '球员装备记录异常，未消耗材料' } };
        if (Object.values(slots).some(slot => Number(slot?.id) === goodId)) {
          return { state: 0, data: { msg: '同款装备已有穿戴和余件，请从碎片入口合成，未消耗材料' } };
        }
      }
    }
    // 一个 goodId 对应单行库存，升品保留原编号，不能让同堆其余件跟着升品。
    const count = wholeCount(equip, goodId);
    if (count < 1) return inventoryConflict();
    if (count > 1) return { state: 0, data: { msg: '同款装备有多件，无法单独升品，未消耗材料' } };
    const pos = Number(equip.pos);
    const curQuality = Number(equip.quality);
    if (!Number.isInteger(pos) || pos < 1 || pos > 6 || !Number.isInteger(curQuality) || curQuality < 1) return inventoryConflict();
    if (curQuality >= 6) return { state: 0, data: { msg: '已是最高品质' } };
    // 材料：客户端 onCombineClick 传 parentId=subEquipParts[1].id，但 1.apk 里
    // subEquipParts 从来没有被填充过（PlayerDetail 全文只在 176/697 清空、2200/2652 弹出），
    // 所以实际请求 parentId=0，由服务端自动挑材料——这也正是下面「同部位低一品质」规则的来历
    // （本文件 2026-10 前的实现注释，原服精确材料规则不可得 → TODO_VERIFY）。
    // 旧实现把材料消耗整段注释掉了：升品不花任何东西 = 白嫖，这里是根因修复。
    // 保留既有同部位低一品质规则。显式指定的材料无效时，不得改扣另一件。
    const validMaterial = (key, item) => Number(key) !== goodId && wholeCount(item, key) > 0 &&
      Number(item.pos) === pos && Number(item.quality) === curQuality - 1;
    const materialKey = parentId > 0 ? String(parentId) :
      Object.keys(bag).find(key => validMaterial(key, bag[key]));
    if (!materialKey || !validMaterial(materialKey, bag[materialKey]) || !takeWhole(bag, materialKey)) {
      return { state: 0, data: { msg: '合成需要 1 件同部位、低一品质的装备作为材料' } };
    }
    // 升级目标装备品质
    const newQuality = curQuality + 1;
    // 升品后换算成新品质的属性/名字/图标。同部位(2) 且同位置组(fw/df/gk 优先) 查定义，
    // 否则会把锋线装备的属性安到门将装备上（旧实现只按 quality+pos 取第一条）。
    const cands = Object.values(equipById).filter(e => e.quality === newQuality && e.pos === pos);
    const group = equip.posGroup || equipById[goodId]?.posGroup;
    const def = group ? cands.find(e => e.posGroup === group) : cands[0];
    if (group && !def) return inventoryConflict();
    if (def) {
      equip.quality = newQuality;
      if (group) equip.posGroup = group;
      equip.name = def.name;
      equip.pic = def.pic;
      equip.att = def.att; equip.def = def.def; equip.hp = def.hp;
      equip.keep = def.keep; equip.pass = def.pass; equip.kick = def.kick;
      equip.shoot = def.shoot || def.kick; equip.intercept = def.intercept;
      equip.endure = def.endure; equip.resist = def.resist;
      equip.intro = def.intro; equip.equipIntro = def.equipIntro; equip.intro2 = def.intro2;
      equip.userlv = def.userlv;
    } else {
      equip.quality = newQuality;
    }
    equip.state = 0;
    equip.num = 1;
    bag[goodId] = equip;
    await db_update('players', { userId }, { equipBag: JSON.stringify(bag) });
    return { state: 1, data: { ...equip, num: 1 } };
  }

  if (action === 'bag@getLegendEquipInfo' || action === 'bag@equipMemberLegend' || action === 'bag@unEquipMemberLegend') {
    return require('../legend-equipment').updateLegend(action, params, userId, q);
  }

  if (action === 'match@getHalfTimeInfo') {
    const htSt = getMS(userId);
    const teams = htSt._pvp ? null : htSt._matchTeams;
    const htFormationId = Number(teams?.formationId) || Number((await db_get('players', { userId }))[0]?.formationId) || 1;
    return { state: 1, data: {
      halfTimeInfo: {
        hostScore: htSt.attScore || 0, guestScore: htSt.defScore || 0,
        isHalfTime: true, halfTimeOver: false,
        attFormationId: htFormationId, defFormationId: Number(teams?.defFormationId) || stageNPCFormation({ powerId: htSt.powerId, armyId: htSt.armyId }).id,
        attTired: 0, defTired: 0,
        canSubAtt: 3, canSubDef: 0,
        attSubList: [], defSubList: [],
        statInfo: { attShoot: 0, defShoot: 0, attControl: 50, defControl: 50 },
      }
    }};
  }
  if (action === 'match@halfReady') {
    const htSt2 = getMS(userId);
    if (!htSt2.half || htSt2.half < 2) {
      htSt2.turnIdx = -1; htSt2.phase = 0; htSt2._turns = null; htSt2._attSide = 1;
      htSt2.half = 2;
    }
    console.log('[P0] halfReady: half=' + htSt2.half + ' round=' + htSt2.round);
    return { state: 1, data: { state: 1, isHalfTimeOver: true, nextTurn: htSt2.round } };
  }

  return null;
}

module.exports = { handle, tutScriptKind };
