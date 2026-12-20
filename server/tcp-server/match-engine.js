'use strict';
// ============================================================
// 比赛引擎 — 回合/阶段/半场状态机
// ============================================================
const { db_get } = require('./db');
const { formationXToCol, formationLineToRow, calcPlayerStats, calcAbility, buildEngineMember, getFull11Players, getNPCFormation, getFormationById, assignFormationPositions, isTutorialGuideStep } = require('./game-data');

// ---- 比赛状态存储 ----
const MATCH_STATES = (typeof global.__matchStates === 'undefined')
  ? (global.__matchStates = new Map()) : global.__matchStates;

function getMS(uid) {
  if (!MATCH_STATES.has(uid)) MATCH_STATES.set(uid, {
    attScore:0, defScore:0, round:0, turnIdx:-1, phase:0, half:1,
    _bo:null, _ap:[], _dp:[], _attSide:1, _turns:null
  });
  return MATCH_STATES.get(uid);
}

// 新开一场比赛时必须清掉上一场的比分/回合/帧缓存。
// 2026-11-01 实机：state 按 userId 常驻 Map，进 1-3 时 startRound 仍打出
// 「turn=1 round=2 … score=1-0」（上一场 1-1 的值），教程 t17 一开球就带着
// 上一场的比分/回合，结算与引导都对不上。createPowerMatch / power@enterArmy
// 是「新比赛」入口，在这里重置；reEnterMatch / 半场仍复用同一场 state。
function resetMS(uid) {
  const fresh = {
    attScore: 0, defScore: 0, round: 0, turnIdx: -1, phase: 0, half: 1,
    _bo: null, _ap: [], _dp: [], _attSide: 1, _turns: null,
    _frameCache: null, _tutSeq: 0,
    matchKind: null, pveArmy: null, leagueRound: null, leagueSeason: null, leagueOpponent: null, arenaPending: null,
    // 保留跨场配置（难度/模式等由入口重新赋值），只清比赛进度
  };
  MATCH_STATES.set(uid, fresh);
  return fresh;
}

/**
 * 统一管理当前比赛类型与元信息（收口 power@updateFightResult 跨 handler 分流）。
 * 每次开赛会清掉其它模式的残留字段（pveArmy/leagueRound/arenaPending），防止跨模式串分支。
 */
function setMatchContext(uid, kind, meta) {
  const st = getMS(uid);
  st.matchKind = kind || null;
  st.pveArmy = null;
  st.leagueRound = null;
  st.leagueSeason = null;
  st.leagueOpponent = null;
  st.arenaPending = null;
  if (meta && typeof meta === 'object') {
    if (meta.pveArmy) st.pveArmy = meta.pveArmy;
    if (meta.leagueRound !== undefined) st.leagueRound = meta.leagueRound;
    if (meta.leagueSeason) st.leagueSeason = meta.leagueSeason;
    if (meta.leagueOpponent !== undefined) st.leagueOpponent = meta.leagueOpponent;
    if (meta.arenaPending) st.arenaPending = meta.arenaPending;
  }
  return st;
}

function getMatchContext(uid) {
  const st = getMS(uid);
  return {
    kind: st.matchKind || null,
    pveArmy: st.pveArmy || null,
    leagueRound: st.leagueRound || null,
    leagueSeason: st.leagueSeason || null,
    leagueOpponent: st.leagueOpponent || null,
    arenaPending: st.arenaPending || null,
  };
}

function clearMatchContext(uid) {
  const st = getMS(uid);
  st.matchKind = null;
  st.pveArmy = null;
  st.leagueRound = null;
  st.leagueSeason = null;
  st.leagueOpponent = null;
  st.arenaPending = null;
}

// 官网 933、1390。按实际阵位和穿戴技能计算，同一种装备全队只贡献一次。
function gearPossession(members) {
  const active = (line, id, action) => members.some(m =>
    (m.line === line || m.line === String(line)) && ![false,0,'0'].includes(m.isInMatch) &&
    Array.isArray(m.equipSkills) && m.equipSkills.some(e =>
      (e?.id === id || e?.id === String(id)) && e.action === action));
  const names = [];
  if (active(3,940383,'zhongchangzhifei')) names.push('呼吸机');
  else if (active(3,940413,'zhongchangzhifei')) names.push('司令塔');
  if (active(2,940388,'dumenhouyao')) names.push('清道夫护腿');
  return {legendEquipControlRate:names.length / 100, legendEquipControlRateName:names.join('、')};
}

// ---- 控球率计算 ----
// 根据双方球员总能力值计算控球率
function calcPossession(attMembers, defMembers) {
  const sumStats = m => {
    const base = (m.att||0)+(m.def||0)+(m.pass||0)+(m.kick||0)+(m.intercept||0)+(m.endure||0)+(m.resist||0)+(m.hp||0);
    if (!m.numSkillOpen || !Array.isArray(m.skills)) return base;
    const skill = m.skills.find(sk => sk.type === 3 && /^[23](?:_[123])?$/.test(sk.action));
    if (!skill || !skill.condition.split(',').includes(String(m.line))) return base;
    // ima 115、官网 gg_468：基础战力和技能各算一次。原服公式未知，沿用本地属性和与下方权重。
    // 第三分支的第二项是 Lua 4faaff9d 读取的二过一概率，控球只取第一项。
    const ratio = parseFloat(new URLSearchParams(skill.effect).get('effect'));
    return base * (1 + ratio);
  };
  const attPow = attMembers.reduce((s,m) => s + sumStats(m), 0);
  const defPow = defMembers.reduce((s,m) => s + sumStats(m), 0);
  const statRatio = attPow / (attPow + defPow);
  // 中场 = 后腰(line2) + 前腰(line3)；官方：中场越多控球越高
  const countMid = (arr) => (arr || []).filter(m => Number(m.line) === 2 || Number(m.line) === 3).length;
  const attMid = countMid(attMembers);
  const defMid = countMid(defMembers);
  const midRatio = 0.5 + (attMid - defMid) * 0.05;   // 每多 1 名中场 ±5%
  const raw = midRatio * 0.6 + statRatio * 0.4 + (attMembers[0]?.controlBonus || 0) - (defMembers[0]?.controlBonus || 0)
    + (gearPossession(attMembers).legendEquipControlRate - gearPossession(defMembers).legendEquipControlRate);
  // 2026-11-01 问题5：上限 0.70 太窄 —— 战力差几十倍也只能到 70%（进攻机会永远 5 次以内）。
  // 放宽到 0.85，让「碾压局」能拿到 10 次进攻机会（turns 分配见 generateMatchTurns）。
  const rate = Math.max(0.25, Math.min(0.85, raw));
  return { controlRate: Math.round(rate * 100) / 100, attMid, defMid };
}

// ---- 回合生成 ----
// mode: 1=进攻(只有玩家进攻回合), 2=防守(只有NPC进攻回合), 3=比赛(双方交替)
// 进攻/防守训练固定 3 回合/半场，比赛模式共 12 回合（每半场 6 回合）按控球率分配
function generateMatchTurns(controlRate, mode) {
  mode = mode || 3;
  const totalTime = 180;
  const rate = controlRate || 0.5;
  const turns = [];
  if (mode === 1) {
    // 进攻训练：固定 3 回合，全部玩家进攻
    const attTurns = 3;
    const interval = Math.floor(totalTime / attTurns);
    for (let i = 0; i < attTurns; i++) turns.push({ attSide: 1, time: i * interval });
  } else if (mode === 2) {
    // 防守训练：固定 3 回合，全部NPC进攻
    const defTurns = 3;
    const interval = Math.floor(totalTime / defTurns);
    for (let i = 0; i < defTurns; i++) turns.push({ attSide: 2, time: i * interval });
  } else {
    // 比赛模式：按控球率分配攻防回合（2026-11-01 用户问题5）
    // 用户口径：「控球率总上限次数为 5 次，应该至少为 10 次；前期 5~6 次，
    // 后期战力超出几十倍能到 10 次」。
    // 旧实现每半场固定 total=6 → attTurns 最多 5（= round(6*0.7) 上限被 clamp 后只有 4~5）。
    // 现在每半场 12 回合、进攻回合上限 10：控球率 0.5 → 6 次，0.85 → 10 次。
    const total = 12;
    const ATT_TURN_MAX = 10;
    const attTurns = Math.max(1, Math.min(ATT_TURN_MAX, Math.round(total * rate)));
    const defTurns = Math.max(1, total - attTurns);
    const interval = Math.floor(totalTime / total);
    for (let i = 0; i < attTurns; i++) turns.push({ attSide: 1, time: i * interval });
    for (let i = 0; i < defTurns; i++) turns.push({ attSide: 2, time: (attTurns + i) * interval });
  }
  return turns;
}

// ---- 球员查找 ----
function findGK(players) { return players.find(p => p.line===0) || players[0]; }
function findDefenders(players) { return players.filter(p => p.line>=1 && p.line<=2); }
function findMidfielders(players) { return players.filter(p => p.line===2); }
function findForwards(players) { return players.filter(p => p.line>=3); }
function findPlayerById(players, id) { return players.find(p => p.id===id); }

// ---- 数值计算 ----
// 号码技能（7 号乌龙/远射、20 号威力 +20%）都由客户端 match/skill/num/ 的本地类执行：
//   20 号：BaosheClass / QiuweishezhengClass.addOptEffect("shoot_dam", ...)
//   7 号：LuanzhongqushengClass / ChuqibuyiClass / ...
// 服务端只负责下发 numSkills 的 action/effect，不再在 calcShootValues 里重复乘算，
// 否则客户端和服务端会双算（20 号会变成 +40%）。
function calcShootValues(att, gk) {
  const shootValue = Math.round((att.kick || 150) * 0.5 + (att.att || 150) * 0.3);
  const defValue = gk ? Math.round((gk.keep || 100) * 0.6 + (gk.def || 150) * 0.2) : 50;
  // d7de3fbf:6–10,299,608–623。d4fea6df:91–99 只对左侧射正加成乘 100。
  // 40c6e180 的 TS_HIT_PROB 与 SHOOT_CS_EFFECT 分别是概率加成和射门属性系数。
  const x = Number(att.x ?? att.lineInfo?.x);
  const shootProb = x < 10 || x >= 25 ? 0.9 : x < 15 || x >= 19 ? 0.95 : 1;
  return { shootProb, shootValue, defValue, l_value: 0.3, r_value: Math.trunc((Number(att.kick) || 0) * 0.15 * 10) };
}

function calcForwardValues(att, def) {
  const l_value = Math.round((att.att || 150) * 0.4 + (att.resist || 150) * 0.3);
  const r_value = def ? Math.round((def.def || 150) * 0.4 + (def.intercept || 150) * 0.3) : 50;
  return { l_value, r_value, def: def ? (def.def || 150) : 100, intercept: def ? (def.intercept || 150) : 100 };
}

function calcGKValues(att, gk) {
  const shootValue = Math.round((att.kick || 150) * 0.5 + (att.att || 150) * 0.3);
  const keepValue = gk ? Math.round((gk.keep || 100) * 0.6 + (gk.def || 150) * 0.2) : 50;
  return { l_value: shootValue, r_value: keepValue };
}

// ---- 盯防配对 ----
// 复刻客户端 refromatPosition 算法：line4 vs line1、line3 vs line2
// 给防守球员设置盯防目标坐标，供客户端显示盯防连线
// 2026-10-31 坐标彻查修正（docs/坐标体系彻查_2026-10-31.md §3/§8.C2）：
//   · 客户端 PlayerData.updateData（2885048a:69-74）读 markX←resistX、markY←enemyLine；
//     旧代码只写 markX 且 enemyLine 恒 0 → 布阵盯防连线 y 全落 0 行（门将行）、
//     refromatPosition 分组错乱（「球员被拉散」的主要来源之一）。
//   · 配对后四字段同步：resistX/markX = 盯防对象 x，enemyLine/markY = 盯防对象 line。
function assignMarking(attPlayers, defPlayers) {
  const attByLine = {}, defByLine = {};
  for (const p of attPlayers) { const l = p.line; (attByLine[l] || (attByLine[l] = [])).push(p); }
  for (const p of defPlayers) { const l = p.line; (defByLine[l] || (defByLine[l] = [])).push(p); }
  const byX = (a, b) => (a.x || a.resistX || 17) - (b.x || b.resistX || 17);

  function distribute(attackers, defenders) {
    attackers.sort(byX);
    defenders.sort(byX);
    const aLen = attackers.length, dLen = defenders.length;
    if (aLen === 0 || dLen === 0) return;
    // 防线球员均匀环绕攻击线球员
    const step = aLen / dLen;
    const offset = step / 2;
    for (let i = 0; i < aLen; i++) attackers[i].posX = attackers[i].x || attackers[i].resistX || 17;
    for (let i = 0; i < dLen; i++) {
      const centerIdx = Math.floor(offset + i * step);
      const clampedIdx = Math.min(centerIdx, aLen - 1);
      const target = attackers[clampedIdx];
      const targetX = target.posX;
      // 四字段同步（客户端 markX←resistX、markY←enemyLine，markX/markY 供直读方）
      defenders[i].markX = targetX;
      defenders[i].resistX = targetX;
      defenders[i].markY = formationLineToRow(target.line);
      defenders[i].enemyLine = target.line;
    }
    // 注意：不修改 x，客户端 AreaClashController.getPosByMission
    // 已按 mission 类型相对于攻击者位置做偏移，服务端调整 x 会干扰 initResist 配对
  }

  // 两轮配对：line4 vs line1, line3 vs line2
  let attLine = 4, defLine = 1;
  for (let round = 0; round < 2; round++) {
    if (attByLine[attLine] && defByLine[defLine]) {
      distribute(attByLine[attLine], defByLine[defLine]);
    }
    // 也做反向：defLine 的攻击线 vs attLine 的防守线
    if (defByLine[attLine] && attByLine[defLine]) {
      distribute(defByLine[attLine], attByLine[defLine]);
    }
    attLine--; defLine++;
  }
}

// ---- 事件构造 ----
function enrichPlayer(p) {
  return Object.assign({}, p, {
    maxHP: p.maxhp || p.hp || 300,
    resists: p.resists || [],
    buffInfo: p.buffInfo || [],
  });
}

function buildBaseEvent(st) {
  const attP = (st._ap || []).map(enrichPlayer);
  const defP = (st._dp || []).map(enrichPlayer);
  // 去掉 lineInfo，防止客户端 resetPlayersInfo 用原始 x 覆盖镜像后的位置
  for (const p of attP) delete p.lineInfo;
  for (const p of defP) delete p.lineInfo;
  // 号码/装备/教练技能只在首回合汇总发送一次，对齐客户端事件格式：
  //   numSkills:        { id, effect, result }
  //   equipSkills:      Player:buildEquipSkillInfoWithIntercepterAndBallOwner (011e0580:1596)
  //                     跳过 lansebizhang（MatchController.resetObject 915a64b9:416 要求 changeDefId/changeResist）
  //   coachSkills:      Coach:buildCoachSkillInfo (732452bc:104)
  //   coachBreakSkills: Coach:buildCoachBreakSkillInfo (732452bc:130) + FormationManager (bd9cc179:46-58)
  // 011e0580:1689、732452bc:181 写出后清空。重传由 _frameCache 复用原帧。
  const numSkills = [], equipSkills = [], coachSkills = [], coachBreakSkills = [];
  if (!st._numSkillSent) {
    st._numSkillSent = true;
    const allP = attP.concat(defP);
    for (const p of allP) {
      if (p.skills && Array.isArray(p.skills)) {
        for (const sk of p.skills) {
          if (sk.type === 3) {
            numSkills.push({ id: p.id, effect: sk.effect || 'effect=1.0', result: 0 });
          }
        }
      }
      if (p.equipSkills && Array.isArray(p.equipSkills)) {
        for (const es of p.equipSkills) {
          if (!es || !es.action || es.action === 'lansebizhang') continue;
          equipSkills.push({
            id: p.id,
            ballOwner: st._bo || p.id,
            step: 0,
            action: es.action,
            skillId: es.id || 0,
            effect: es.effect || '',
          });
        }
      }
    }
    const coaches = Array.isArray(st._coaches) ? st._coaches : [];
    const mainCoach = coaches.find(c => c && Number(c.type) === 1);
    if (mainCoach) {
      for (const cs of (mainCoach.skills || [])) {
        if (!cs || !cs.action) continue;
        coachSkills.push({
          id: mainCoach.id || 0,
          action: cs.action,
          skillId: cs.skillId || 0,
          effect: cs.effect || '',
        });
      }
      // 仅对 coach_* 突破技且场上存在有效触发队员时下发（FormationManager 48行按 triggerPlayerId 查球员）
      const triggerP = attP.find(p => p && p.id && Number(p.line) >= 1) || attP[0];
      if (triggerP && triggerP.id) {
        for (const bs of (mainCoach.breakSkill || [])) {
          if (!bs || !bs.action || !String(bs.action).startsWith('coach_')) continue;
          coachBreakSkills.push({
            id: mainCoach.id || 0,
            action: bs.action,
            skillId: bs.skillId || 0,
            step: 0, // STEP_INIT，避免触发缺少中段参数的 FlowController 分支
            ballOwner: st._bo || triggerP.id,
            triggerPlayerId: triggerP.id,
          });
        }
      }
    }
  }
  return {
    frameNum: 1, frameType: 1, seed: Math.floor(Math.random() * 100000),
    hostScore: st.attScore, guestScore: st.defScore,
    attSide: st._attSide, ballOwner: st._bo,
    attPlayers: attP, defPlayers: defP,
    round: st.round, matchTurns: { turns: st._turns },
    equipSkills,
    numSkills,
    specialSkills: [],
    coachSkills,
    coachBreakSkills
  };
}

// 在事件副本中查找球员（按 id 匹配）
function findInEvent(players, id) { return players.find(p => p.id === id); }

function buildAttackPhase(st, phase) {
  const attP = st._ap || [], defP = st._dp || [], event = buildBaseEvent(st);
  const ballOwner = findPlayerById(attP, st._bo) || attP[0];
  if (!ballOwner) return event;
  const mids = findMidfielders(attP), forwards = findForwards(attP);
  const defList = findDefenders(defP), gk = findGK(defP);
  const shooter = (st._tutShooter && findPlayerById(attP, st._tutShooter))
    || ((forwards.length > 0) ? forwards[0] : ballOwner);
  const defMatch = (defList.length > 0) ? defList[0] : (defP[1] || defP[0] || ballOwner);

  if (phase === 0) {
    const toPlayer = (mids.length > 0 && mids[0].id !== ballOwner.id) ? mids[0] :
                     (forwards.length > 0) ? forwards[0] : (attP[1] || attP[0] || ballOwner);
    event.pass = { toPlayer: toPlayer.id, succ: true, passType: "7" };
    const interceptor = defList.length > 0 ? defList[0] : null;
    if (interceptor && Math.random() < 0.2) { event.pass.intercept = interceptor.id; event.pass.succ = false; }
    const epBall = findInEvent(event.attPlayers, ballOwner.id);
    if (epBall) epBall.resists = interceptor ? [interceptor.id] : [];
    if (interceptor) {
      const epDef = findInEvent(event.defPlayers, interceptor.id);
      if (epDef) epDef.resists = [ballOwner.id];
    }
    st._bo = toPlayer.id;
    console.log('[MATCH] 传球 ' + ballOwner.id + '(line' + ballOwner.line + ') → ' + toPlayer.id + '(line' + toPlayer.line + ') 拦截=' + (event.pass.intercept || '无') + ' 成功=' + event.pass.succ);
  } else if (phase === 1) {
    const vals = calcForwardValues(shooter, defMatch);
    event.panelInfo = { panelType: 1, l_value: vals.l_value, r_value: vals.r_value, def: vals.def, intercept: vals.intercept };
    // 在事件副本上设置 resists（纯 ID 数组）
    const epShooter = findInEvent(event.attPlayers, shooter.id);
    if (epShooter) epShooter.resists = [defMatch.id];
    const epDef = findInEvent(event.defPlayers, defMatch.id);
    if (epDef) epDef.resists = [shooter.id];
    event.ballOwner = shooter.id;
  } else if (phase === 2) {
    const sv = calcShootValues(shooter, gk);
    event.panelInfo = { panelType: 2, shootProb: sv.shootProb, shootValue: sv.shootValue, defValue: sv.defValue, l_value: sv.l_value, r_value: sv.r_value };
    event.ballOwner = shooter.id;
  } else {
    const gkv = calcGKValues(shooter, gk);
    event.panelInfo = { panelType: 3, l_value: gkv.l_value, r_value: gkv.r_value };
    event.ballOwner = shooter.id;
  }
  return event;
}

function buildDefensePhase(st, phase) {
  // 防守半场：NPC 进攻（attPlayers），玩家防守（defPlayers）
  // 客户端通过 area-based lookup tables 分离两队水平位置，服务端不做 x 镜像
  const npcAttackers = st._dp;
  const myDefenders = st._ap;
  const event = buildBaseEvent(st);
  event.attPlayers = npcAttackers.map(enrichPlayer);
  event.defPlayers = myDefenders.map(enrichPlayer);
  const npcForwards = findForwards(npcAttackers), npcMids = findMidfielders(npcAttackers);
  const myDefs = findDefenders(myDefenders), myGK = findGK(myDefenders);
  const npcShooter = (npcForwards.length > 0) ? npcForwards[0] : (npcMids.length > 0 ? npcMids[0] : npcAttackers[npcAttackers.length - 1]);
  const myDef = (myDefs.length > 0) ? myDefs[0] : myDefenders[1] || myDefenders[0];
  event.ballOwner = npcShooter ? npcShooter.id : null;

  if (phase === 0) {
    event.panelInfo = { panelType: 7, l_value: myDef.intercept || 150, r_value: npcShooter.resist || 150 };
    // 设置 resists（防守方拦截）
    if (npcShooter && myDef) {
      const epAtt = findInEvent(event.attPlayers, npcShooter.id);
      if (epAtt) epAtt.resists = [myDef.id];
      const epDef = findInEvent(event.defPlayers, myDef.id);
      if (epDef) epDef.resists = [npcShooter.id];
    }
  } else if (phase === 1) {
    const vals = calcForwardValues(npcShooter, myDef);
    event.panelInfo = { panelType: 1, l_value: vals.l_value, r_value: vals.r_value, def: vals.def, intercept: vals.intercept };
    // 设置 resists（前锋对决）
    if (npcShooter && myDef) {
      const epAtt = findInEvent(event.attPlayers, npcShooter.id);
      if (epAtt) epAtt.resists = [myDef.id];
      const epDef = findInEvent(event.defPlayers, myDef.id);
      if (epDef) epDef.resists = [npcShooter.id];
    }
  } else {
    const gkv = calcGKValues(npcShooter, myGK);
    event.panelInfo = { panelType: 3, l_value: gkv.l_value, r_value: gkv.r_value };
  }
  return event;
}

function getAttackMaxPhases() { return 4; }
function getDefenseMaxPhases() { return 3; }

// ---- 新手教程脚本事件（方案B：教程比赛回合由服务端下发，2026-10-31）----
// 下面所有写死字段的口径都来自客户端反编译，逐条标了出处：
//  · panelInfo.panelType = 2 = Match.duelLayerType.Shoot（decompiled_2/Match_data.lua:164-170）。
//    MatchController.showDuelLayer（decompiled_2/MatchController.lua:3412-3441，该文件实为 MatchScene）
//    按 panelType 选 ShootDuel；ShootDuel.setBottomInfo（decompiled_2/d4fea6df…:171-201）
//    在 enterAnim 回调里派发 Events.showKeeper，参数 = (powerId, armyId, curRoundIdx, ballOwner.uid)
//    （getGuideInfo，decompiled_2/915a64b9…:2219-2227），教程 t6/t9/t17 就是等这个事件。
//  · shoot.result = 1 = Match.ShootResultType.TYPE_RWDF（decompiled_2/Match_data.lua:194-202），
//    TYPE_RWDF/TYPE_ZSJQ(5)/TYPE_ZJJQ(6) 都算进球（decompiled_2/53f0020c…:467-471 isGoal）。
//    客户端 Formula.getShootInfo（decompiled_2/53f0020c…:351-368）只读 shoot.result / shoot.shootDam。
//    c4455923:1126–1150 的第一个返回值仅代表射正。2c4f01cb:291–348 扣门将体力后才判断进球。
//  · guideResult = {step:2, panelType:6, action:"10", result:2} 逐字段照抄客户端教程钩子
//    doGuide_triggerNumSkill（decompiled_2/c4455923…:1341-1355）在 powerId==2 && armyId==2003
//    （= 2-3 关，t22）写入事件的 guideResult。FlowController（decompiled_2/ed16e347…:6103-6135）
//    读到 resultGuide.step==Assaulting(2) 就实例化 Skills/Numb/No10 并以 result=2 调 action，
//    Number10.showKickBall(result=2)（decompiled_2/8972b690…:63-84）→ scene:showFoul(TYPE_RYQ)
//    → showNextAttack(Match.RoundType.TYPE_FREEKICK) → 任意球层 showDragBall
//    （decompiled_2/18527f5c…:999-1022）派发 Events.attFreeKickStart —— t22 等的就是它。
//    （step 取值见 FlowController 顶部枚举 {InitFormat=0, BeforeAssault=1, Assaulting=2, …}，
//      decompiled_2/FlowController.lua:22-33。）
// 只兼容缺少比赛类型的旧射门教学。普通教学走原包引擎，含守门选择、技能消耗、拦截等。
function tutorialShotDamage(shooter, keeper, opt, skill) {
  // d7de3fbf:131–137,158–174,401–409,458–464 和 53204eda.nextInt。
  // 这里的兼容帧为前锋地面无拦截，门将选左。只读本次教学实际发出的精准抽射。
  const kick = Number(shooter.kick) || 0;
  const x = Number(shooter.x ?? shooter.lineInfo?.x);
  const offset = x < 10 || x >= 25 ? -0.05 : 0;
  const percent = skill?.action === 'JZCS' && /(?:^|&)kick_p=([+-]?(?:\d+\.)?\d+)(?:&|$)/.exec(skill.effect);
  const bonus = opt === 3 ? 0.15 : opt === 2 && percent ? Number(percent[1]) : 0;
  const damage = (kick * (1 + bonus) + offset - (Number(keeper.keep) || 0) * 0.4) * 10;
  return Math.ceil(Math.max(damage, (Number(shooter.ability) || 0) * 2)) + Math.floor(Math.random() * 10);
}

// 盯防配对：客户端 FormationManager.initDefenseTarget 用 event.attPlayers[].resists
// 建对抗区（decompiled_2/bd9cc179…:61-87 addAreaMember）；resists 为空时
// areaClashCtrl:getAreaInfoById(ballOwner) 取不到 areaInfo → `.mainDefender` 报
// attempt to index a nil value（2026-10-31 实测 09:10:10）。
// 这里按「持球人 ↔ 第一个防守球员」配一对，字段口径同 buildAttackPhase 的 resists。
function pairResists(st, event, ballOwnerId, defId) {
  const epBall = findInEvent(event.attPlayers, ballOwnerId);
  const epDef = findInEvent(event.defPlayers, defId);
  if (epBall) epBall.resists = [defId];
  if (epDef) epDef.resists = [ballOwnerId];
}

function pickMainDefender(defPlayers) {
  return (defPlayers || []).find(p => (p.line >= 1 && p.line <= 2)) || (defPlayers || [])[0] || {};
}

function tutorialShotSkill(st, player) {
  return st.armyId === 3 && (player.skills || []).find(s => s && Number(s.type) === 1);
}

// 构造一次「教程第 1 回合射门对决」事件：传球 + 射门面板（panelType=2）。
// 客户端 createForwardAnimInfo/createMidForwardAnimInfo（ed16e347…:3088/3708）读 event.pass
// 与 event.panelInfo，panelType==Shoot 时 showDuelLayer → ShootDuel。
function buildTutShootDuelEvent(st, shooter) {
  const event = buildBaseEvent(st);
  const ballOwner = shooter || findPlayerById(st._ap || [], st._bo) || (st._ap || [])[0] || {};
  const gk = findGK(st._dp || []);
  const sv = calcShootValues(ballOwner, gk);
  // 老客户端仍读取 skillState=0，新补丁确认主动技实例存在后再启用按钮。
  const _actSk = tutorialShotSkill(st, ballOwner);
  const panel = {
    panelType: 2,
    shootProb: Math.round((sv.shootProb || 0.5) * 1000) / 1000,
    shootValue: sv.shootValue, defValue: sv.defValue,
    l_value: sv.l_value, r_value: sv.r_value,
    skillState: 0,
    tutorialActiveSkill: !!_actSk,
    // 客户端 CommonOptionPanel.showInterceptValue（be109c9c:743-745）在
    // 「Shoot 且 noDefenders=false」时会读 defProb/defNum/oringalInterceptDam；
    // 教程这条 showDuelLayer 路径传的 noDefenders 是 false，缺字段直接
    // attempt to perform arithmetic on field 'defProb' (a nil value)。
    defProb: Math.max(0, Math.min(1, 1 - (sv.shootProb || 0.5))),
    defNum: 1,
    oringalInterceptDam: sv.defValue,
    oringalShootValue: sv.shootValue,
    // t17 的主动技能教学要面板上有技能按钮：客户端 CommonOptionPanel（be109c9c…:290-380）
    // 按 panelInfo.skillState / skillId 显示；技能 id 取射手的主动技能（JZCS 精准抽射）。
    skillId: _actSk ? _actSk.id : 0,
  };
  event.panelInfo = panel;
  event.ballOwner = ballOwner.id;
  const mainDef = pickMainDefender(st._dp);
  pairResists(st, event, ballOwner.id, mainDef.id);
  return event;
}

// 教程射门结果事件：玩家在射门面板选完方向后（doUpdate(param2)=PanelOptType）下发。
// createShootAnimInfo（ed16e347…:6847-7020）读 event.attOpt/defOpt/tpOpt/pass.succ，
// ShootDuel.createShootInfo（d1d9619f…:421-500）→ Formula.getShootInfo 读 event.shoot.result/shootDam。
function buildTutShootResultEvent(st, shooter, opt) {
  const event = buildBaseEvent(st);
  const ballOwner = shooter || findPlayerById(st._ap || [], st._bo) || (st._ap || [])[0] || {};
  const gk = findGK(st._dp || []);
  event.attDam = 0;
  event.defDam = 0;
  event.def2Dam = 0;
  event.assistorDam = 0;
  event.attDead = true;
  event.ballOwner = ballOwner.id;
  // PanelOptType：TYPE_SKILL=2 / TYPE_LEFT=1 / TYPE_RIGHT=3 / TYPE_YSCJ=4（Match_data.lua:268-273）
  const optNum = parseInt(opt, 10);
  const active = tutorialShotSkill(st, ballOwner);
  event.attOpt = optNum === 3 || (optNum === 2 && active) ? optNum : 1;
  // 011e0580:1436 / ed16e347:1599。技能动画需要本人的出招记录。
  if (event.attOpt === 2) {
    event.skills = [{ id: ballOwner.id, step: 4, skillId: active.id,
      skillQualityLv: active.skillQualityLv, name: active.name, effect: active.effect }];
  }
  event.defOpt = 1;
  const shootDam = tutorialShotDamage(ballOwner, gk, event.attOpt, active);
  const remaining = Number(gk.hp) - shootDam;
  const scored = remaining <= 0;
  st._tutKeeperHP = scored ? gk.maxHP : remaining;
  if (scored) event.hostScore = ++st.attScore;
  // 2c4f01cb:291 / 011e0580:747。动画层即使没有附加效果也读取这两个字符串。
  event.shoot = { result: scored ? 1 : 2, shootDam, attOptEffect: '', defOptEffect: '' };
  const mainDefR = pickMainDefender(st._dp);
  pairResists(st, event, ballOwner.id, mainDefR.id);
  return event;
}

// 教程 2-3（t22）犯规 → 任意球事件：照抄客户端 doGuide_triggerNumSkill 写的 guideResult。
function buildTutFoulEvent(st) {
  const event = buildBaseEvent(st);
  event.attDam = 0;
  event.defDam = 0;
  event.def2Dam = 0;
  event.assistorDam = 0;
  event.attDead = true;
  event.guideResult = { step: 2, panelType: 6, action: '10', result: 2 };
  const foulBO = findPlayerById(st._ap || [], st._bo) || (st._ap || [])[0] || {};
  const foulDef = pickMainDefender(st._dp);
  pairResists(st, event, foulBO.id, foulDef.id);
  return event;
}

// 2-3 任意球由客户端物理层处理。这里仅结束犯规帧，不能在主罚前预写射门或进球。
function buildTutFreeKickResultEvent(st) {
  const event = buildBaseEvent(st);
  event.attDam = 0;
  event.defDam = 0;
  event.def2Dam = 0;
  event.assistorDam = 0;
  event.attDead = true;
  return event;
}

// ---- 构建比赛双方球员 ----
async function buildPE(uid, npcQ, opts) {
  opts = opts || {};
  npcQ = npcQ || 3;
  const pData = (await db_get('players', { userId: uid }))[0] || {};
  const pStep = pData.guideStep || 't1';
  const pFormationId = pData.formationId || 1;
  const sRows = await db_get('members', { userId: uid });
  const signed = sRows.filter(m => m.isSigned);
  const f11 = getFull11Players(pStep.split('|')[0], signed, pFormationId, pData.formationMembers, pData.legendEquips);
  const meFORM = getFormationById(pFormationId);
  const meFormPos = assignFormationPositions(meFORM);
  const attM = f11.map((s, i) => buildEngineMember(Object.assign({}, s, { posName: meFormPos[i] }), f11));
  const defF = getNPCFormation(meFORM);
  const npcPosArr = assignFormationPositions(defF);
  // 新手教程对手强度（2026-10-30）：
  // 教程队伍固定带 6420003/6420004 两张 Q2 真卡（ability 950/933），按通用
  // calcPlayerStats 生成的 NPC（Q2 均能力 ~490）会被单方面碾压 —— 面板数值差 2 倍，
  // 不像正常网游的「势均力敌、小胜」。教程三场按玩家队伍平均能力给对手一个比例：
  //   1-1 85% / 1-2 92% / 1-3 100%（首场稳赢、次场小胜、第三场五五开）。
  // 比例由 createPowerMatch 写进 st.tutorialRatio，非教程比赛完全不走这段。
  const _tutRatio = Number(opts.tutorialRatio) || 0;
  const _ourAvgAbility = attM.length
    ? attM.reduce((s, p) => s + (p.ability || 0), 0) / attM.length : 0;
  let _npcScale = 1;
  if (_tutRatio > 0 && _ourAvgAbility > 0) {
    const _npcAvg = defF.reduce((s, p) => {
      const st0 = calcPlayerStats(npcQ, p.line);
      return s + calcAbility(st0, p.line, npcQ);
    }, 0) / Math.max(1, defF.length);
    if (_npcAvg > 0) {
      _npcScale = Math.max(0.4, Math.min(3, (_ourAvgAbility * _tutRatio) / _npcAvg));
    }
  }
  const _scaleStats = (st0) => {
    if (_npcScale === 1) return st0;
    const out = {};
    for (const k of Object.keys(st0)) out[k] = Math.round((Number(st0[k]) || 0) * _npcScale);
    return out;
  };
  const defM = defF.map((p, i) => {
    const npcStats = _scaleStats(calcPlayerStats(npcQ, p.line));
    return {
      id: 100 + i, hp: npcStats.hp, maxhp: npcStats.hp, maxHP: npcStats.hp, activeSkillTimes: 0, lineInfo: { x: formationXToCol(p.x), line: p.line },
      memberId: 100 + i, name: '对手' + (i + 1), pic: '', zsFlag: 0, num: i + 1,
      line: p.line, x: formationXToCol(p.x), quality: npcQ, star: 1,
      posName: npcPosArr[i], position: npcPosArr[i],
      keep: npcStats.keep, kick: npcStats.kick, intercept: npcStats.intercept,
      endure: npcStats.endure, pass: npcStats.pass, resist: npcStats.resist,
      ability: calcAbility(npcStats, p.line, npcQ), extraAttribute: '0,0,0,0,0,0,0,0',
      att: npcStats.att, def: npcStats.def,
      attType: 1, numberSkillTask: 0, foot: 'R',
      skillAwake: 0, zs: 0, sceneEffect: null, coopEffect: null, goldenSkills: null,
      equipSlots: null, skills: [], equipSkills: [],
      rightFoot: true, rightLine: true, maxStar: 3, state: 0,
      isSelf: false, isOpen: true, isInMatch: true, openLv: 1, type: 0,
      y: formationLineToRow(p.line), resistX: formationXToCol(p.x), enemyLine: 0, yellowCard: 0, specialMember: 0,
    };
  });
  // 设置盯防关系（markX）
  assignMarking(attM, defM);
  assignMarking(defM, attM);

  const attackers = opts.attSide === 2 ? defM : attM;
  let bo = attackers.find(m => (m.lineInfo ? m.lineInfo.line : m.line) === 3) || attackers[0];
  // 新手教程：客户端 t6/t9/t17 要 Events.showKeeper 带上 playerId=6420003（青训C罗）。
  // 事件取的是「当前持球人 uid」，所以教程比赛第一次进攻必须让他持球；
  // 后续射门阶段也固定让他当射手（buildAttackPhase 读 tutorialShooter），
  // 否则教程镜头讲的是 C罗、实际射门的是别人。
  // 只在该玩家确实首发时生效；其它 guideStep 完全不受影响。
  const _step = String(pStep).split('|')[0];
  const _isTutorialMatch = /^t(?:[5-9]|1[0-9]|2[0-3])(?:_|$)/.test(_step);
  let _tutShooter = null;
  if (_isTutorialMatch && opts.attSide === 1) {
    const _tutStar = attM.find(m => String(m.memberId) === '6420003' || String(m.id) === '6420003');
    if (_tutStar) { bo = _tutStar; _tutShooter = _tutStar.id; }
  }
  return { attPlayers: attM, defPlayers: defM, ballOwner: bo ? bo.id : (attM[0] ? attM[0].id : 1), tutorialShooter: _tutShooter };
}

// ---- 名单模式的对阵信息（教程/复用 createPowerMatch 名单）----
// 客户端 decodeTeamInfo 用的是 match@createPowerMatch 下发的 data.attTeam/defTeam.member
// （decompiled_2/915a64b9…:1178-1195 → decodeMatchData slot2/slot3 = data.attTeam/defTeam），
// 而 createMath 又把这份 member 的 id 就地重编成 1..22（decompiled_2/MatchEngine_decompiled.lua:44-49）。
// 因此事件里的球员必须与「createPowerMatch 下发的那份名单」逐人对齐（memberId 口径），
// 否则 createMatchPlayer 按 id 匹配不到人（decompiled_2/915a64b9…:450-545）→ setKickBall 取 nil 崩。
// 这里直接复用 createPowerMatch 存下的 roster，保证 memberId/顺序完全一致。
function buildRosterPE(st) {
  const att = (st._roster && st._roster.att) || [];
  const def = (st._roster && st._roster.def) || [];
  const attPlayers = att.map(m => Object.assign({}, m, {
    maxHP: m.maxhp || m.hp || 300, resists: [], buffInfo: [],
  }));
  const defPlayers = def.map(m => Object.assign({}, m, {
    maxHP: m.maxhp || m.hp || 300, resists: [], buffInfo: [],
  }));
  if (st._tut === 'shoot' && st._tutKeeperHP != null) {
    const keeper = findGK(defPlayers);
    if (keeper) keeper.hp = st._tutKeeperHP;
  }
  // 持球人：教程三场固定青训C罗（6420003，客户端 t6/t9/t17 的 showKeeper.playerId 口径，
  // 见 game-data.js:727-735 与 match-engine.js:341-352 的同一结论）；
  // 其它场次取最靠前的进攻线球员（line>=3），绝不让门将（line=0）开球。
  const _step = String((st._guideStep || '')).split('|')[0];
  const _isTutMatch = isTutorialGuideStep(_step) && /^t(?:[5-9]|1[0-9]|2[0-3])(?:_|$)/.test(_step);
  const pickField = (arr) => arr.find(m => (m.lineInfo ? m.lineInfo.line : m.line) >= 3)
    || arr.find(m => (m.lineInfo ? m.lineInfo.line : m.line) >= 2)
    || arr.find(m => (m.lineInfo ? m.lineInfo.line : m.line) >= 1)
    || arr[0];
  // 事件数组由 startRound 在客攻时交换，持球人须从同一进攻方选取。
  const guestAttack = st._attSide === 2;
  let bo = pickField(guestAttack ? defPlayers : attPlayers);
  let tutShooter = null;
  if (_isTutMatch && !guestAttack) {
    const star = attPlayers.find(m => String(m.memberId) === '6420003' || String(m.id) === '6420003');
    if (star) { bo = star; tutShooter = star.id; }
  }
  return {
    attPlayers, defPlayers,
    ballOwner: bo ? bo.id : (attPlayers[0] ? attPlayers[0].id : 1),
    tutorialShooter: tutShooter,
  };
}

/**
 * 把「本场真正下发给客户端的名单/阵型/队徽/控球率」存进 match state。
 * 半场重建（doUpdate 的 HALF-TIME 分支）和掉线重进（match@reEnterMatch）必须原样复用，
 * 否则会换一套生成器重造对手 →「下半场阵型一样但球员全变了」（2026-11-01 用户问题3）。
 * 事件层（getMatchPE → buildRosterPE）也读 st._roster，保证比赛里出现的球员=备战页名单。
 */
function seedMatchRoster(st, o) {
  if (!st || !o) return;
  const copy = (arr) => (arr || []).map(m => Object.assign({}, m));
  // 1-3 只借给教学射手一场主动技，不改变球员存档或其他关卡。
  if (st._tut === 'shoot' && st.armyId === 3) {
    const shooter = o.att.find(p => Number(p.memberId) === 6420003);
    if (shooter && !shooter.skills.some(sk => sk.type === 1)) {
      const { buildMatchSkillsArray } = require('./skill-config');
      shooter.skills = [...buildMatchSkillsArray({ active: { action: 'JZCS', level: 1 } }, 1), ...shooter.skills];
    }
  }
  st._roster = { att: copy(o.att), def: copy(o.def) };
  if (o.formationBase) st._roster.formationBase = structuredClone(o.formationBase);
  // e8f7dc2d.reEnterMath 重用开赛的助威名单，换场不读取新的派遣。
  if (o.matchCheers) st._roster.matchCheers = structuredClone(o.matchCheers);
  st._coaches = Array.isArray(o.coaches) ? structuredClone(o.coaches) : undefined;
  if (o.controlRate !== undefined && o.controlRate !== null) st.controlRate = o.controlRate;
  st._mode = o.mode || st._mode || 3;
  if (o.turns && o.turns.length) {
    st._turns = o.turns;
    st.totalTurns = o.turns.length;
  } else if (!st.totalTurns) {
    st.totalTurns = 6;
  }
  st._matchTeams = {
    attName: o.attName || '本地球队',
    defName: o.defName || '对手球队',
    attBadge: o.attBadge || '',
    defBadge: o.defBadge || '',
    formationId: o.formationId || 0,
    defFormationId: o.defFormationId || 0,
    attFormationEffect: o.attFormationEffect || '',
    defFormationEffect: o.defFormationEffect || '',
  };
}

/** 半场/重进时取本场原始名单（没有存过则返回 null，调用方走旧的兜底重建） */
function halfTimeCounts(st, turns) {
  const base = st?._roster?.formationBase;
  if ((base?.arenaId && ['arena','kfArena','clubChallenge'].includes(st.matchKind)) ||
      (base?.pvpId && st.matchKind === 'pvp' && st.matchId === base.pvpId)) return [base.attTurn, base.defTurn];
  return [1,2].map(side => turns.filter(t => t.attSide === side).length);
}

function buildHalfTimeTeams(st) {
  if (!st || !st._roster) return null;
  const meta = st._matchTeams || {};
  const copy = (arr) => (arr || []).map(m => Object.assign({}, m));
  return {
    att: copy(st._roster.att), def: copy(st._roster.def),
    ...(st.matchKind === 'league' && st.matchId && st._roster.formationBase?.leagueId === st.matchId
      ? { npcCoaches: structuredClone(st._roster.formationBase.npcCoaches) } : {}),
    ...(['pve','arena','kfArena','league','pvp','clubChallenge'].includes(st.matchKind) && st._roster.formationBase?.opening ?
      { canChangeNum: st._roster.formationBase.remaining } : {}),
    coaches: structuredClone(st._coaches),
    matchCheers: structuredClone(st._roster.matchCheers),
    attName: meta.attName || '本地球队', defName: meta.defName || '对手球队',
    attBadge: meta.attBadge || '', defBadge: meta.defBadge || '',
    formationId: meta.formationId || 0, defFormationId: meta.defFormationId || 0,
    attFormationEffect: meta.attFormationEffect || '', defFormationEffect: meta.defFormationEffect || '',
  };
}

module.exports = {
  getMS, resetMS, setMatchContext, getMatchContext, clearMatchContext,
  generateMatchTurns, calcPossession, gearPossession, calcShootValues,
  buildBaseEvent, buildAttackPhase, buildDefensePhase,
  getAttackMaxPhases, getDefenseMaxPhases, buildPE, buildRosterPE,
  buildTutShootDuelEvent, buildTutShootResultEvent, buildTutFoulEvent, buildTutFreeKickResultEvent,
  MATCH_STATES, enrichPlayer, assignMarking, seedMatchRoster, buildHalfTimeTeams, halfTimeCounts,
};
