'use strict';
// ============================================================
// Formation / Power (副本) / FightResult handlers
// ============================================================
const { matchKits } = require('../match-kits');
const { db_get, documentWriteTime, db_add, db_update, db_upsert, getPlayerResources } = require('../db');
const { FORMATION_INFOS, magicEquipPic, normalizeEquipLook, countMemberClubs, formationUnlockState, validateFormationLines, applyCoachClubBonus, formationSlots, getFull11Players, buildEngineMember, coachSkill3Info, buildMatchMember, applyTeamExp, formationXToCol, formationLineToRow, calcPlayerStats, calcAbility, getMemberDB, ensureMemberDB, getFormationById, getFormationEffect, getNPCFormation, NPC_FORMATION_ID, generateOpponent, assignFormationPositions, allEquipDefs, BREAKTHROUGH_EQUIPS, canPlayPosition, buildArenaOpponentPlayers, buildNpcTeamMembers, buildStageOpponentMembers, buildArenaOpponentMembers, TUTORIAL_FORMATION_ID, TUTORIAL_OPPONENT_RATIO, isTutorialGuideStep, isEquipPieceEntry, equipPieceById, equipPieceByTargetId, equipPieceCount, addEquipPieceToBag } = require('../game-data');
const { inventoryCopy, addWhole, inventoryConflict, integer: stageCount, addCertificate, addStudyItem } = require('../equipment-inventory');
const { PERSONAL_WIN_XP, reputationCredit } = require('../progression-config');
const { syncEnergy, stageCleared, personalGate, personalRule, stageLevelError, stageEnergyError, energyAfterCost } = require('../energy');
const { generateMatchTurns, calcPossession, gearPossession, getMS, resetMS, setMatchContext, getMatchContext, clearMatchContext, assignMarking, seedMatchRoster, buildHalfTimeTeams, halfTimeCounts } = require('../match-engine');
const { getCheerDataForMatch } = require('./cheer');
const { buildMatchCheers, changeMatchFormation, powerFormationBase, liveFormationBase, arenaFormationBase, leagueFormationBase, clubChallengeBase, ladderFormationBase, reportPowerCards, ladderReserve, replaceLadderYellow, changePowerMembers } = require('../match-builder');
const { getCoachDataForMatch, applyCoachAttrToMembers } = require('./coach');
const presets = require('../formation-presets');
const { STUDY_ITEM_ID } = require('../skill-config');
const { isCertGrade, certMaxPoint } = require('../game-data');
const { replaceGear, personalGear } = require('../equip-stage-map');
const campaignDefs = new Map(allEquipDefs.filter(e => equipPieceByTargetId[e.id]).map(e => [e.id, e]));
const { normalizeBadge, playerBadge, stageBadgeToken } = require('../badges');
const { findOpponentByArenaId, getArenaState, crossOpponent, listedOpponent } = require('../arena-shared');
// 教程脚本开关（方案B）：power@enterArmy 要和 match@createPowerMatch 用同一套判定
const { tutScriptKind } = require('./match');
// 取参统一口径（命名参数 → paramN → params[i]）：真机走客户端补丁，只发 param1..N
const { pickInt, pickOne } = require('../params');

// ============================================================
// 模块私有变量/函数
// ============================================================

// 阵型清单统一来自 game-data.FORMATION_INFOS（13 种，对应 APK skills/<结构>.png）
const FORMATIONS = Object.keys(FORMATION_INFOS).map(function (k) {
  const id = Number(k); const info = FORMATION_INFOS[k];
  return { id: id, formationId: id, formationName: info.structure, name: info.structure, structure: info.structure };
});
function getFormationInfo(fid) { return FORMATION_INFOS[fid] || FORMATION_INFOS[1]; }

// 玩家当前阵型（所有备战/开赛入口统一用这个，别各写一份）：
//   · 教程期默认 4-2-2-2（用户口径 2026-10-31）
//   · 玩家在布阵页显式换过阵型（players.formationChanged=1）→ 以玩家选择为准
//     （2026-11-01 问题5「我方无法切换阵型，固定为 4222」：旧实现只要 guideStep 还是 t*
//      就永远强制 4222，玩家换了阵型下次打开又被盖回去）
function playerCurrentFormationId(playerData, pre) {
  const pd = playerData || {};
  const tutDefault = (isTutorialGuideStep(pd.guideStep) && !pd.formationChanged) ? TUTORIAL_FORMATION_ID : 0;
  return tutDefault || (pre && Number(pre.formationId)) || Number(pd.formationId) || 1;
}

/**
 * 7bb31448 t19..21 要求亲自换上 6220001。默认 4222 会把他排进首发。
 * 只在这次备战为引导留出替补，不改签约、存档、其他比赛或已保存的阵容。
 */
function startersForStage(step, signed, fid, player, type, args) {
  if (type === 1 && args === '2;2003' && ['t19', 't20', 't21'].includes(step) &&
      fid === TUTORIAL_FORMATION_ID && !player.formationChanged &&
      !formationSlots(player.formationMembers).some(p => p.memberId)) {
    const others = signed.filter(p => Number(p.memberId) !== 6220001);
    const need = getFormationById(fid).filter(p => p.line === 2).length;
    if (others.length >= 11 && others.filter(p => Number(p.line) === 2).length >= need) signed = others;
  }
  return getFull11Players(step, signed, fid, player.formationMembers, player.legendEquips);
}

// 阵型列表（带解锁状态）：客户端 formation 面板读 isOpen + needLv，
// 锁定时显示「%s级开启」；集卡条件的文字放在 unlockText 里（客户端暂不显示）。
function buildMyFormationList(playerLevel, clubCounts) {
  return Object.keys(FORMATION_INFOS).map(function (k) {
    const fid = Number(k);
    const info = FORMATION_INFOS[k];
    const st = formationUnlockState(fid, playerLevel, clubCounts);
    return {
      id: fid, formationId: fid, formationName: info.structure, name: info.structure, structure: info.structure,
      formationEffect: getFormationEffect(fid),
      type: 0, isOpen: st.isOpen, needLv: st.needLv,
      unlockType: st.type, unlockClub: st.unlockClub, unlockCount: st.unlockCount,
      progress: st.progress, unlockText: st.unlockText,
      intro: '', pic: info.structure,
    };
  });
}

const chapters = {
  1: { name: "红色征程",     pic: "china",     titleKey: "top_tit_hszc" },
  2: { name: "名将远征",     pic: "asia",      titleKey: "top_tit_mzyz" },
  3: { name: "初步发展",     pic: "europe",    titleKey: "top_tit_cbfz" },
  4: { name: "星月北欧",     pic: "laliga",    titleKey: "top_tit_xybm" },
  5: { name: "征战南美",     pic: "america",   titleKey: "top_tit_zznm" },
  6: { name: "冲向欧洲",     pic: "europe2",   titleKey: "top_tit_cxoz" },
  7: { name: "白雪世界杯",   pic: "worldcup",  titleKey: "top_tit_bxsjb" },
  8: { name: "欧洲冠军杯",   pic: "champions", titleKey: "top_tit_ozgjb" },
  9: { name: "银河战舰",     pic: "galaxy",    titleKey: "top_tit_yhzj" },
  10: { name: "王朝崛起",    pic: "dynasty",   titleKey: "top_tit_wcjq" },
  11: { name: "传奇之路",    pic: "legend",    titleKey: "top_tit_cqzl" },
  12: { name: "巅峰对决",    pic: "summit",    titleKey: "top_tit_dfmj" },
  13: { name: "世界之巅",    pic: "worldtop",  titleKey: "top_tit_sjzd" },
  14: { name: "宇宙杯",      pic: "universe",  titleKey: "top_tit_yzb" },
  15: { name: "全明星挑战",  pic: "allstar",   titleKey: "top_tit_qmxstz" },
  16: { name: "永恒传说",    pic: "eternal",   titleKey: "top_tit_yhcs" },
  // 17-39：2026-10-28 按贴吧表扩章新增。章节名与 titleKey 无原始依据（TODO_VERIFY），先用占位，
  // 保证 powerSize/下一章跳转与 39 章数据一致；有正式章节名后再替换。
  17: { name: "第17章", pic: "worldtop", titleKey: "top_tit_sjzd" },
  18: { name: "第18章", pic: "worldtop", titleKey: "top_tit_sjzd" },
  19: { name: "第19章", pic: "worldtop", titleKey: "top_tit_sjzd" },
  20: { name: "第20章", pic: "worldtop", titleKey: "top_tit_sjzd" },
  21: { name: "第21章", pic: "worldtop", titleKey: "top_tit_sjzd" },
  22: { name: "第22章", pic: "worldtop", titleKey: "top_tit_sjzd" },
  23: { name: "第23章", pic: "universe", titleKey: "top_tit_yzb" },
  24: { name: "第24章", pic: "universe", titleKey: "top_tit_yzb" },
  25: { name: "第25章", pic: "universe", titleKey: "top_tit_yzb" },
  26: { name: "第26章", pic: "universe", titleKey: "top_tit_yzb" },
  27: { name: "第27章", pic: "universe", titleKey: "top_tit_yzb" },
  28: { name: "第28章", pic: "universe", titleKey: "top_tit_yzb" },
  29: { name: "第29章", pic: "allstar", titleKey: "top_tit_qmxstz" },
  30: { name: "第30章", pic: "allstar", titleKey: "top_tit_qmxstz" },
  31: { name: "第31章", pic: "allstar", titleKey: "top_tit_qmxstz" },
  32: { name: "第32章", pic: "allstar", titleKey: "top_tit_qmxstz" },
  33: { name: "第33章", pic: "allstar", titleKey: "top_tit_qmxstz" },
  34: { name: "第34章", pic: "allstar", titleKey: "top_tit_qmxstz" },
  35: { name: "第35章", pic: "eternal", titleKey: "top_tit_yhcs" },
  36: { name: "第36章", pic: "eternal", titleKey: "top_tit_yhcs" },
  37: { name: "第37章", pic: "eternal", titleKey: "top_tit_yhcs" },
  38: { name: "第38章", pic: "eternal", titleKey: "top_tit_yhcs" },
  39: { name: "第39章", pic: "eternal", titleKey: "top_tit_yhcs" },
};

// 装备定义和 dropSource 已移至 game-data.js（allEquipDefs）
// 关卡数据（本地加载，用于 power@updateFightResult）
let _stagesData = [];
try {
  const stagesPath = require('path').join(__dirname, '..', 'data', 'instance_stages.data.json');
  _stagesData = require('fs').readFileSync(stagesPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
} catch(e) { /* ignore */ }

function attackRecordDay(row) {
  if (!row || row.attackDay || row.stormUsed == null || row._id == null) return row?.attackDay;
  // 少量旧记录只有次数。沿用最后写入日，避免无日期的旧消费永久占用全队额度。
  const at = documentWriteTime('instance_progress', row._id);
  return Number.isFinite(at) ? new Date(at).toDateString() : undefined;
}

// 保留各关的本地增量，按同一业务日汇总。不能把全队累计写回单关再相加。
function teamStormUsed(rows, day) {
  let total = 0;
  for (const row of rows) {
    if (row.stormUsed == null || attackRecordDay(row) !== day) continue;
    const used = stageCount(row.stormUsed);
    if (used < 0 || !Number.isSafeInteger(total + used)) return -1;
    total += used;
  }
  return total;
}

function dailyAttacks(progress, stage) {
  const attackDay = new Date().toDateString();
  const reset = progress?.attackDay && progress.attackDay !== attackDay;
  // 公会自有红茶、次数和旧档校验，仍按原约定只提供当天基础计数。
  if (!stage) return { attackDay, quickAttUsed: reset ? 0 : progress?.quickAttUsed || 0,
    stormUsed: reset ? 0 : progress?.stormUsed || 0 };
  const quickAttUsed = reset ? 0 : stageCount(progress?.quickAttUsed ?? 0);
  const stormDay = attackRecordDay(progress);
  const stormUsed = stormDay && stormDay !== attackDay ? 0 : stageCount(progress?.stormUsed ?? 0);
  const leftNum = stageCount((reset ? null : progress?.leftNum) ?? stage.leftNum ?? 99);
  if (quickAttUsed < 0 || stormUsed < 0 || leftNum < 0) return null;
  return { attackDay, quickAttUsed, stormUsed, leftNum };
}

// 10cec43f:719–725。不能把越界、截断或冲突参数静默改成另一笔消费。
function attackRequest(q, params) {
  const [powerId, army, num] = ['powerId', 'armyId', 'num'].map((name, i) => {
    const values = [q[name], q['param' + (i + 1)], params[i]].filter(v => v !== undefined).map(stageCount);
    return values.length && values.every(n => n === values[0]) ? values[0] : 0;
  });
  if (powerId < 1 || army < 1 || num < 1 || num > 10) return null;
  const armyId = army < 100 ? powerId * 1000 + army : army;
  return { powerId, armyId, num };
}

function quickPrice(att, free, count) {
  if (count <= free) return 0;
  // 只有全部付费的十连用折扣价，跨免费边界只收剩余单次价。
  const single = att.quickCost || 0;
  if (count === 10 && free === 0) return att.quickCost10 || single * 10;
  return (count - free) * single;
}

function stormPrice(att, used, count) {
  const free = att.freeStormTimes || 0;
  let total = 0;
  for (let i = used; i < used + count; i++) {
    if (i < free) continue;
    let unit = att.stormCost || 50;
    if (att.stormCutNum > 0 && att.stormCut > 0)
      unit = Math.max(0, unit - Math.floor((i - free) / att.stormCutNum) * att.stormCut);
    total += unit;
  }
  return count === 10 && att.stormCost10 ? Math.min(total, att.stormCost10) : total;
}

// d6456738 读取的是嵌套 attState。显示本批实际可点次数和费用，保留原价与免费池。
function attackQuote(att, daily, usedStorm) {
  const quickAtt = Math.max(0, (att.maxQuickAtt || 99) - daily.quickAttUsed);
  const storm = usedStorm < 0 ? 0 : Math.max(0, (att.maxStorm || 10) - usedStorm);
  const freeStormTimes = Math.min(storm, Math.max(0, (att.freeStormTimes || 0) - usedStorm));
  const stormBatchNum = Math.min(10, daily.leftNum, storm);
  const quickNum = Math.min(10, daily.leftNum);
  return { ...att, quickAtt, storm, freeStormTimes, stormBatchNum,
    quickCost10: quickPrice(att, quickAtt, quickNum),
    stormCost: stormBatchNum ? stormPrice(att, usedStorm, 1) : 0,
    stormCost10: stormBatchNum ? stormPrice(att, usedStorm, stormBatchNum) : 0 };
}

// ------------------------------------------------------------
// 关卡比赛模式（这个值会被客户端当 Match_type 用，见 441ec2bc:69）
//   1=Match_type.att（进攻训练）2=def（防守训练）3=match（全场比赛）
// 客户端按它选版式（13b41ad1:100-127）：1/2 用训练版式（tlt_jgxl / tlt_fsxl 大标题 + bg_jgxl/bg_fsxl），
//   3 用对阵版式（双方队徽 + VS）；训练关卡里才会出现需要手点的「推射/抽射」对决层。
// 依据（2026-10-28 用户说明）：**关卡详情本身带模式**——进攻训练就是进攻训练、防守就是防守、全场就是全场，
//   且「公会副本和玩家自己的副本关卡详情是同一套」→ 个人副本与公会副本共用本函数。
// 章节内按 3 关一循环（进攻训练 / 防守训练 / 全场比赛）排布。
// TODO_VERIFY：原服务端的 per-stage 模式字段不可得，这里按「3 关一循环」还原（旧实现也是这个规律）。
function stageMatchMode(stage, formationType) {
  const rule = personalRule(stage, formationType);
  if (rule) return rule.mode;
  const stageNum = (stage && (stage.stageNum || ((stage.armyId % 1000) || 1))) || 1;
  // 教程 1-1/1-2/1-3 用进攻训练（1）：客户端 Train 模式是 3D 球场 + 射门训练，
  // 会创建 ShootDuel；全场模式(3) 在本机走 ReportLayer 战术板，shot UI 被盖住，
  // 教程的 lb_left_property_value 拿不到坐标（2026-10-30 实测）。
  if (stage && Number(stage.powerId) === 1 && stageNum >= 1 && stageNum <= 3) return 1;
  // 两包 060a02b5:33–38、74–105、182–216，个人主线任务和失败引导都指向
  // 1-5 进攻、1-7 防守。1-6 已实测全场半场流程，章内其余模式沿用旧配置。
  if (Number(stage?.powerId) === 1 && (formationType === 1 || formationType === 4)) {
    if (stageNum === 5) return 1;
    if (stageNum === 7) return 2;
  }
  return [3, 1, 2][stageNum % 3];
}

// 5b05f4d9:156–175、244–309、578–594。外层成功会立即盖章，空列表不能当作到账。
// 星级、领取标记和奖品必须同时有效。只支持原来实现的钻石项，不推算章节金额。
async function chapterReward(userId, powerId, player, rows) {
  const marks = player?.fullReward ?? [];
  const validMarks = Array.isArray(marks) && marks.every(id => Number.isSafeInteger(id) && id > 0 ||
    typeof id === 'string' && /^[1-9]\d*$/.test(id));
  const claimed = validMarks && marks.some(id => Number(id) === powerId);
  const armyId = powerId * 1000 + 9;
  const source = (await db_get('instance_stages', { powerId, armyId }))[0]?.starDrop;
  const amount = source?.num;
  const validDrop = source?.type === 2 && Number.isSafeInteger(amount) && amount > 0;
  const drop = validDrop ? [{ type: 2, id: 2, name: '钻石', pic: source.pic || 'res_icon_2.png',
    num: amount, quality: source.quality || 1 }] : [];
  const perfect = rows.length === 9 && Array.from({ length: 9 }, (_, i) => armyId - i).every(id =>
    rows.some(row => row.armyId === id && stageCleared(row) && Number(row.star) === 3));
  const canClaim = !!player && validMarks && !claimed && perfect && validDrop;
  const state = claimed ? 2 : canClaim ? 1 : 0;
  return { state, drop, marks };
}

// 第一章用关内序号（1;6），存表与比赛上下文用完整编号（1;1006）。
// 半场误判为训练会裁掉后场，原包 ReportLayer 将缺员当成没有替补的换人。
function formationStage(powerId, armyId, knownOnly = false) {
  if (!(powerId > 0 && armyId > 0)) return null;
  if (armyId < 100) armyId += powerId * 1000;
  return _stagesData.find(s => s.powerId === powerId && s.armyId === armyId) || (knownOnly ? null : { powerId, armyId });
}


// 15 的训练点单位、18 的航线在本地主线表中没有可靠映射。
// 保留原始抽取顺序，预览和三种结算均只展示能够兑现的奖励。
function stageSupplyKnown(d) {
  // 旧库的关卡表可能还保留 36 或 37 + breakId。只过滤主线新产出，不动背包。
  if (Number(d.type) === 36 || (Number(d.type) === 37 && (d.breakId != null ||
    BREAKTHROUGH_EQUIPS.some(e => e.id === Number(d.id) || e.id === Number(d.pic))))) return false;
  if (d.type === 15 || d.type === 18) return false;
  if (d.type === 23) return Number.isSafeInteger(d.worthLv) && isCertGrade(d.worthLv);
  if (d.type === 24) return Object.hasOwn(STUDY_ITEM_ID, d.pic);
  return true;
}


// 只写本次结算的副本。旧档出现冲突时整场退出，不覆盖坏行或消耗挑战次数。
function grantStageSupply(item, player, bag, patch) {
  if (item.type !== 23 && item.type !== 24) return true;
  if (stageCount(item.num) < 1 || !stageSupplyKnown(item)) return false;
  if (item.type === 23) {
    patch.certs = addCertificate(patch.certs ?? player.certs, item.worthLv, item.num);
    if (!patch.certs) return false;
  } else {
    return addStudyItem(bag, STUDY_ITEM_ID[item.pic], item.pic, item.num);
  }
  return true;
}

function supplyConflict() {
  return { state: 0, data: { msg: '证书或进修道具库存异常，请核对后重试' } };
}

// 库中可能是旧版关卡。个人副本只从本次种子取普通装备段，不重写旧库或覆盖其他奖励。
function selectableMaterial(ch) {
  return ch === 2 || ch === 3;
}

function gearChoice(ch, q, params, pos) {
  const raw = [q.gearChoice, q['param' + pos], params[pos - 1]].filter(v => v !== undefined);
  if (raw.every(v => v === '0' || v === 0)) return 0;
  return selectableMaterial(ch) && raw.every(v => v === '1' || v === 1) ? 1 : -1;
}

function campaignItems(stage, choice) {
  const rows = typeof stage.drop === 'string' ? JSON.parse(stage.drop) : stage.drop || [];
  const seed = formationStage(stage.powerId, stage.armyId);
  if (!seed?.drop) return rows;
  return replaceGear(rows, personalGear(seed.powerId, seed.armyId % 1000, choice));
}

// 个人副本的经验独立于公会共用的旧关卡表。预览、掉落和到账只能有一项经验。
function personalDrops(items, won) {
  const out = [];
  let hasXP = false;
  for (const item of items) {
    if (item.type !== 3) out.push(item);
    else if (won && !hasXP) {
      out.push({ ...item, num: PERSONAL_WIN_XP });
      hasXP = true;
    }
  }
  if (won && !hasXP) out.push({ name: '经验', num: PERSONAL_WIN_XP, type: 3, pic: 'icon_exp.png', quality: 1, dropRate: 1 });
  return out;
}

function rollStageDrops(stage, won, stormMultiplier, choice) {
  const drops = [];
  const stageDropArr = campaignItems(stage, choice);
  for (const d of personalDrops(stageDropArr, won)) {
    const rate = Math.min(1.0, (d.dropRate || 1.0) * (stormMultiplier || 1.0));
    if (d.type === 1 || d.type === 3) {
      drops.push({ type: d.type, id: d.type, name: d.name, pic: d.pic, num: d.num, quality: d.quality || 1 });
    } else if (Math.random() < rate && stageSupplyKnown(d)) {
      // 整件或碎片只按该条命中一次。失败场保留早期整件规则，碎片仍要求通关。
      if (d.type === 5) {
        if (won || !d.isPiece) drops.push({ ...d });
        continue;
      }
      const item = { type: d.type, id: d.type, name: d.name, pic: d.pic, num: d.num || 1, quality: d.quality || 1 };
      if (d.pos) item.pos = d.pos;
      if (d.posGroup) item.posGroup = d.posGroup;
      if (d.starLevel) item.starLevel = d.starLevel;
      if (d.type === 23) item.worthLv = d.worthLv;
      drops.push(item);
    }
  }
  return enrichDropItems(drops);
}

// 预览与结算均以成品 id 做追踪，pieceId 指向库存。num 只表示本次获得的数量。
// 原包 Equip_setupItem 不允许在这里携带背包的顶层 maxNum。
function setPieceProgress(item, count) {
  const piece = equipPieceByTargetId[item.id];
  Object.assign(item, {
    name: piece.name, pieceId: piece.id, combineByPiece: true, pieceNum: count,
    currPiece: count, maxPiece: piece.maxNum, combine: [{ num: count, maxNum: piece.maxNum }],
  });
  return item;
}

function grantStageEquipment(bag, drop) {
  if (drop.isPiece) {
    const saved = addEquipPieceToBag(bag, drop.id, drop.num);
    if (!saved) return false;
    setPieceProgress(drop, saved.pieceNum);
    return true;
  }
  return addWhole(bag, {
    id: drop.id, name: drop.name, pic: drop.pic, quality: drop.quality,
    pos: drop.pos, posGroup: drop.posGroup, memberType: drop.memberType || '0', state: 0,
    att: drop.att, def: drop.def, hp: drop.hp, keep: drop.keep, pass: drop.pass, kick: drop.kick,
    shoot: drop.shoot || drop.kick, intercept: drop.intercept, endure: drop.endure, resist: drop.resist,
    intro: drop.intro, equipIntro: drop.equipIntro,
  });
}

// 通用物品描述
const ITEM_INTROS = {
  1: "用于购买物品和升级",
  3: "提升球队等级",
  23: "用于提高球员身价等级",
  24: "用于球员技能进修",
  37: "品质突破道具，满级时消耗",
  50: "随机获得一件装备",
};

// posGroup → memberType 映射（与客户端 EquipConst.typeMap 对齐）
// fw=前场(前腰+前锋), df=后场(后卫+后腰), gk=门将
const POSGROUP_TO_MEMBERTYPE = { gk: "0", df: "1,2", fw: "3,4" };

// 增强掉落物品：补全装备具体信息、描述文本
// ownIds（可选 Set）：玩家已拥有的装备 id（背包 ∪ 已穿戴）→ 决定「已获得」计数。
//   2026-10-31 问题2「获得装备后计数应从 0/1 变成已获得」：客户端 setupDropItem
//   只认 currNum —— currNum>=1 显示「已获得」，currNum<1 显示「currNum/1」
//   （d6456738:437-482）。同时**不下发 maxNum**：maxNum>0 且 ≤currNum 会触发
//   「满」角标（20b5d989:1204）。
function enrichDropItems(drops, ownIds, inventory) {
  return (drops || []).filter(stageSupplyKnown).map(d => {
    const item = { ...d };
    if (item.type === 23) Object.assign(item, { id: item.worthLv, maxPoint: certMaxPoint(item.worthLv) });
    if (item.type === 24) item.id = STUDY_ITEM_ID[item.pic];
    if (item.type === 5) {
      const eq = campaignDefs.get(item.id);
      if (!eq) throw new Error('未识别的个人副本装备编号 ' + item.id);
      const { id, name, pic, quality, pos, posGroup, starLevel, intro, equipIntro } = eq;
      Object.assign(item, {
        id, name, pic, quality, pos, posGroup, starLevel, intro, equipIntro, intro2: eq.intro2 || equipIntro,
        dropType: 26, memberType: POSGROUP_TO_MEMBERTYPE[posGroup], lv: starLevel - 1,
        star: 0, breakLv: 0, numFlag: eq.num,
      });
      delete item.maxNum;
      if (item.isPiece) {
        const key = equipPieceByTargetId[id].id;
        const count = inventory?.[key] ? equipPieceCount(inventory[key], key) : 0;
        return setPieceProgress(item, Math.max(0, count));
      }
      if (ownIds) item.currNum = ownIds.has(id) ? 1 : 0;
      const { att, def, hp, keep, pass, kick, shoot, intercept, endure, resist } = eq;
      Object.assign(item, { att, def, hp, keep, pass, kick, shoot, intercept, endure, resist });
    } else if (item.type === 37 && !item.picFixed) {
      item.pic = magicEquipPic(item.pos, item.quality);
      item.picFixed = 1;
    }
    // 资源条目（金币/证书/技能进修等，2026-10-31 问题2）：
    //   数值画右下角角标（num>1，20b5d989:1188-1202）；长按 Tips 读 name+intro，
    //   intro 里写明具体数值（894db383:438-439「长按获取其具体数值」）；
    //   currNum>=1 避免「0/1」未获取态（客户端 currNum<1 才画计数文本，d6456738:448）。
    //   TODO_VERIFY：原生客户端只有「0/1」「已获得」两态，彻底去掉计数文本需客户端补丁。
    if (!item.isPiece && item.type !== 5 && item.type !== 37 && item.type !== 3 && item.type !== 12) {
      item.num = item.num || 1;
      item.currNum = 1;
      delete item.maxNum;
      item.intro = (item.name || '') + ' ×' + item.num + (ITEM_INTROS[item.type] ? '，' + ITEM_INTROS[item.type] : '，关卡掉落资源');
    }
    // 描述文本
    if (!item.intro) {
      item.intro = ITEM_INTROS[item.type] || item.name || '';
    }
    return item;
  });
}

// ---- 构建 recordInfos（备战页面球员体力/黄牌/技能状态） ----
// key 使用数字类型，与客户端 Lua 的 tbl[memberId] 匹配
function buildRecordInfos(attMembers, defMembers, subMembers) {
  const recordAtt = {};
  attMembers.forEach(function(m) {
    recordAtt[String(m.memberId || m.id)] = {
      hp: m.hp || 100, maxhp: m.maxhp || 100,
      canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0,
    };
  });
  // 替补球员也需要 recordInfos 条目，否则客户端查体力/功法时为 nil
  if (subMembers && subMembers.length > 0) {
    subMembers.forEach(function(m) {
      recordAtt[String(m.memberId || m.id)] = {
        hp: m.hp || 100, maxhp: m.maxhp || 100,
        canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0,
      };
    });
  }
  const recordDef = {};
  defMembers.forEach(function(m) {
    recordDef[String(m.memberId || m.id)] = {
      hp: m.hp || 100, maxhp: m.maxhp || 100,
      canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0,
    };
  });
  return { att: recordAtt, def: recordDef };
}

// 10cec43f:322、441ec2bc:905–913 的单队查看是 targetId/type/param。
// 2885048a 只读取场上公开信息，不能带出训练记录、战术、未任命教练或替补。
const publicFields = ('id memberId name pic quality hp maxhp ability state x line y posName openLv resistX enemyLine type ' +
  'specialMember yellowCard needMember clothNum star breakState worthLv clubMember numSkillOpen numSkillName open ' +
  'rightFoot rightLine formationSkillOn teamSkillOpen teamBadge breakStar zsFlag skillAwake analyze1 analyze2 analyze3 analyze4').split(' ');

async function viewTeam(userId, params, q) {
  const reject = { state: 0, data: { msg: '球队阵容不可用，请重新选择' } };
  function field(name, i, fallback) {
    const values = [q[name], q['param' + (i + 1)], params[i]].filter(v => v !== undefined);
    if (!values.length) return fallback;
    if (values.every(v => (typeof v === 'string' || Number.isSafeInteger(v)) && String(v) === String(values[0])))
      return String(values[0]);
  }
  const id = field('targetId',0);
  const type = field('type',1,'0');
  if (!id || field('param',2,id) !== id || !['0','5'].includes(type)) return reject;
  const numeric = /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
  if (!numeric && !(type === '0' && /^arena_bot_\d+_\d+_\d+$/.test(id))) return reject;

  // 本服排行榜、跨服本地榜、公会成员与当前排位机器人可能共用数字。冲突时不猜。
  const owners = numeric ? [...await db_get('players',{ userId:id }), ...await db_get('players',{ userId:Number(id) })] : [];
  let opponent;
  if (type === '5' || !numeric) {
    const state = await getArenaState(userId);
    const batch = Array.isArray(state.opponents) ? state.opponents.filter(o => o && typeof o === 'object') : [];
    opponent = type === '5' ? crossOpponent(batch,id) : listedOpponent(batch,id);
    if (type === '5' && owners.length) {
      const ranks = await db_get('arena_state',{ userId:owners[0].userId });
      if (stageCount(owners[0].level) < 150 || !(Number(ranks[0]?.rank) > 0)) return reject;
    }
  } else {
    opponent = await require('./club').npcChallengeOpponent(id);
  }
  if (owners.length + Number(!!opponent) !== 1) return reject;
  let name, pic, formationId, lineup, coachs = [];
  if (opponent) {
    formationId = NPC_FORMATION_ID;
    lineup = buildArenaOpponentMembers(opponent.rank, id, getNPCFormation());
    name = opponent.teamName;
    pic = normalizeBadge(opponent.badge,'arena:' + id);
  } else {
    const [player] = owners;
    const rows = await db_get('members',{ userId:player.userId });
    const signed = rows.filter(m => [1,'1',true].includes(m.isSigned));
    if (!signed.length) return reject;
    formationId = playerCurrentFormationId(player);
    if (!FORMATION_INFOS[formationId]) return reject;
    const starters = getFull11Players(player.guideStep,signed,formationId,player.formationMembers,player.legendEquips);
    lineup = starters.filter(s => Number(s.memberId)>0).map(s => buildMatchMember(s,starters));
    if (!lineup.length || new Set(lineup.map(m => String(m.id))).size !== lineup.length) return reject;
    const staff = await getCoachDataForMatch(player.userId,{readOnly:true});
    applyCoachClubBonus(lineup,staff.clubBonus);
    applyCoachAttrToMembers(lineup,staff.coachs,staff.guildTech);
    // 441ec2bc 只取第一项作为对方主帅，无主帅时不能把助教放进这个位置。
    const heads = staff.coachs.filter(c => c.appointType === 1);
    if (heads.length === 1) {
      const {coachId,name,pic,quality,teamBadge,lv} = heads[0];
      coachs = [{coachId,name,pic,quality,teamBadge,lv}];
    }
    name = player.name;
    pic = playerBadge(player.badge,id);
  }
  // handlerDefFormation 只绘制 defPlayerData。查看自己也必须用布尔 false。
  const members = lineup.map(m => {
    const item = { isSelf:false };
    for (const key of publicFields) if (m[key] !== undefined) item[key] = m[key];
    return item;
  });
  return { state:1, data:{ id:numeric ? Number(id) : id, name:name || '本地球队', pic, isSelf:false,
    formationId, formationEffect:getFormationEffect(formationId), formationName:getFormationInfo(formationId).structure,
    members, coachs } };
}

// ============================================================
// Handler router
// ============================================================
async function handle(action, params, userId, q) {
  q = q || {};
  await ensureMemberDB();
  if (action === 'formation@getPlayerFormation') {
    // 旧本地副本预览曾复用同名接口，原包查看他队不能落入自己的首发初始化。
    const args = pickOne(q,params,'args',2);
    const legacyStage = q.targetId === undefined && q.type === undefined && q.param === undefined &&
      String(pickOne(q,params,'formationType',0)) === '1' && typeof args === 'string' && /^\d+;\d+$/.test(args) &&
      [q.formationType,q.param1,params[0]].every(v => v === undefined || v === 1 || v === '1') &&
      [q.gameState,q.param2,params[1]].every(v => v === undefined || v === 0 || v === '0') &&
      [q.args,q.param3,params[2]].every(v => v === undefined || v === args);
    if (!legacyStage) return viewTeam(userId,params,q);
    const [chapter, army] = args.split(';').map(Number);
    if (!formationStage(chapter, army, true)) return {state:0,data:{msg:'关卡不存在'}};
  }
  if (action.startsWith('formation@')) {
    const cardSnapshot = action === 'formation@reportYellowCard1' || action === 'formation@reportYellowCard1 ';
    if (cardSnapshot || action === 'formation@reportYellowCard' || action === 'formation@reportYellowCard ') {
      const st = getMS(userId);
      // 主线与联赛黄牌只记在当场。其他模式保留原有确认。
      if (st.matchKind && (!['pve','league'].includes(st.matchKind) || st._mode !== 3)) return { state: 1, data: { state: 1 } };
      const field = (name, i) => {
        const values = [q[name], q['param' + (i + 1)], params[i]].filter(v => v !== undefined);
        if (values.some(v => typeof v !== 'string' && !Number.isSafeInteger(v))) return;
        if (values.length && values.every(v => String(v) === String(values[0]))) return String(values[0]);
      };
      if (field('formationType', 0) !== '4' ||
          !reportPowerCards(st, field('args', 1), field('yellowCardInfo', 2), cardSnapshot)) {
        return { state: 0, data: { msg: '请核对本场黄牌和上场名单' } };
      }
      return { state: 1, data: { state: 1 } };
    }
    // 10cec43f。战术使用、选择和删除的首参是次数或序号，不能把它当作比赛类型。
    const sceneAt = action === 'formation@useTactics' ? 2 :
      action === 'formation@chooseTactics' || action === 'formation@deleteTactics' ? 1 : 0;
    const variants = sceneAt === 2 ? [q.scene, q.param3, params[2]] :
      sceneAt === 1 ? [q.scene, q.param2, params[1]] : [q.formationType, q.scene, q.param1, params[0]];
    if (variants.some(t => /^(?:16|(?:101|201)(?:16|04|4))$/.test(String(t)))) {
      return require('./honorcup').formation(action, params, userId, q, sceneAt);
    }
    // 10cec43f:2162–2164、304099ba:1760–1767。主线中场第一项是 times，并非要保存的战术 ID。
    if (action === 'formation@useTactics' && [1,2,3,30].includes(Number(pickOne(q, params, 'scene', 2))) &&
        Number(pickOne(q, params, 'gameState', 1)) === 2) {
      const scene = Number(pickOne(q, params, 'scene', 2));
      const st = getMS(userId), args = pickOne(q, params, 'args', 3);
      const base = scene === 1 ? powerFormationBase(st, args) : scene === 2 ? leagueFormationBase(st, args) :
        st.matchKind === (scene === 3 ? 'arena' : 'kfArena') && arenaFormationBase(st, args);
      return base ? presets.applyAtHalf(userId,scene,args,st,base) : { state: 0, data: { msg: '本场阵容不可用' } };
    }
    if (variants.some(t => Number(t) === 4) && sceneAt === 0) {
      if (action === 'formation@changeMember') {
        const args = pickOne(q, params, 'args', 1);
        const form = pickOne(q, params, 'formationStr', 2);
        const st = getMS(userId);
        const rows = await db_get('members', { userId });
        const [owner] = await db_get('players',{userId});
        if (st !== getMS(userId) || !changePowerMembers(st, args, form, rows, owner?.legendEquips)) {
          return { state: 0, data: { msg: '请检查本场名单和剩余换人名额' } };
        }
        return { state: 1, data: { state: 1 } };
      }
      if (action === 'formation@changeMainCoach' || action === 'formation@autoChange') {
        return { state: 0, data: { msg: '中场请手动调整本场球员与阵型' } };
      }
    }
  }
  if (action === 'match@reEnterMatch' || action === 'formation@reEnterGame') {
    const replay = require('../honorcup-practice').reenter(userId);
    if (replay) return replay;
  }
  if (action.startsWith('match@') && getMS(userId).matchKind === 'honorcup') return null;
  if (/^(?:club@(?:getClubTechInfo|increaseTechLv)$|honorcup@|groupmatch@|yaZhouBei@|team@getHonorTuJianInfo$|bag@(?:equipMember|getGoods|compoundGoods|getLegendEquipInfo|equipMemberLegend|unEquipMemberLegend)$|kfshop@(?:buyEquipEpic|upgradeEquipEpic|setEquip)$)/.test(action)) {
    return null;
  }

  // 89fe608c:900–920 与 926e6dd8:188–192。来源页的追踪目标保存在客户端，
  // 可能尚未获得。此请求不应创建球队、切换穿戴状态或重写装备背包。
  if (action === 'power@markEquip') {
    const ids = [q.equipId, q.param1, params[0]].filter(v => v !== undefined)
      .map(v => typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v);
    const id = ids[0];
    // 未持有的来源槽 id=0，原包用 0 表示没有可追踪的目标。
    if (!Number.isSafeInteger(id) || ids.some(v => v !== id) ||
        !(id === 0 || equipPieceById[id] || allEquipDefs.some(e => e.id === id) || BREAKTHROUGH_EQUIPS.some(e => e.id === id))) {
      return { state: 0, data: { msg: '装备来源编号无效' } };
    }
    return { state: 1, data: { state: 1 } };
  }

  // 结算凭据只由开场生成。未开场或过期回执不能触发建档、签约或补人。
  if (action === 'activityPower@updateFightResult' ||
      /^club@(?:enterArmy|batchFight|updateFightResult|openGroupArmy|giveUpGroupArmy|enterGroupArmy|updateGroupFightResult|markGroupArmyGame)$/.test(action)) return null;

  // 心跳、空货架和离线兼容调用也可能在选队前到达。不得提前建档或给空队补人。
  if (action.startsWith('champion@') || /^(?:newLegend@|member@(?:openNewLegend|isLegendOpen|activeLegend|addMemberToLegend|getLegends?Info)$|push@newlegend)/.test(action)) return null;
  if (action.startsWith('pvp@') || (action === 'match@enterMatch' && String(q?.matchId ?? params[1]).startsWith('pvp_'))) return null;
  if (/^(?:system@heartbeat|shop@getShopList|player@(?:mark|regPushToken|registerSID|reportInfo|checkNpcName|getPhoto|getHBReward|simulateUnfinishGame|enterInviteCode))$/.test(action)) return null;

  // 空账号的未开放操作、离线渠道和战报标记均不需要首发，交还对应处理器。
  if (require('./stubs').isUnavailable44(action) || action.startsWith('pay@') ||
      action.startsWith('arena@') || action.startsWith('kfArena@')) return null;

  // 学员预览只读现有教练名单，不得触发初始球员签约。
  if (['coach@getStudentList', 'coach@getDefaultStudent', 'coach@teach',
    'coach@getCommunicateList', 'coach@getCommunicateInfo', 'coach@communicate'].includes(action)) return null;
  // 自动初始化：如果用户没有签约球员，自动创建（统一走 auth 的初始阵容，不再一次性发全卡池）
  // 以前这里对所有 action 无条件执行，建档流程里 player@getTeamInfoList / getRandomRoleName
  // 带 userId=0 进来就会凭空建出 userId='0' 的角色（2026-10-30 实测：新账号真实 uid 反而没有角色，
  // 多个新号共用 '0'）。邮件和任务领奖也不能自动建队或补齐 11 人来满足领取条件。
  // 培养和场地支出只能使用已有球队，查看球场也不应创建初始资产。
  if (action === 'member@learnAdvanceSkill' || action.startsWith('friends@') || action.startsWith('field@') || action === 'explore@takeoff' || action === 'explore@buyExploreTicket') return null;
  if (action === 'rank@getLeagueRank') return null;
  // 过期的排位按钮连初始阵容都不应创建。展示和开场取同一批名单中的排名。
  let localOpponent, kfOpponent;
  if (action === 'formation@getFormation') {
    const type = Number(pickOne(q,params,'formationType',0));
    const id = String(pickOne(q,params,'args',2) || '');
    if (type === 3 && id) {
      localOpponent = listedOpponent((await getArenaState(userId)).opponents,id);
      if (/^arena_bot_/.test(id) && !localOpponent)
        return {state:0,data:{msg:'排位对手已刷新，请重新选择'}};
    } else if (type === 30) {
      const [owner] = await db_get('players', {userId});
      if (id && stageCount(owner?.level) >= 150)
        kfOpponent = crossOpponent((await getArenaState(userId)).opponents,id);
      if (!kfOpponent) return {state:0,data:{msg:'跨服排位未开放或对手已刷新'}};
    }
  }
  const _SKIP_AUTO_INIT = /^(?:player@(getTeamInfoList|getRandomRoleName|createPlayer|getPlayerList)|mail@recieve(Item|All)|task@(getTaskInfo|getTaskList|doneTask)|member@(getTrainMemberList|getMemberTrainInfo|train|saveTrain|trainOneKey)|power@(getFullReward|resetArmyTimes|batchFight|stormFight)|pve@(getApplyInfo|startNewLeague|chooseSponsor|buyPveTimes|getBuyPveCost))$/;
  if (!_SKIP_AUTO_INIT.test(String(action)) && userId && userId !== '0') {
    const _existingMembers = await db_get('members', { userId });
    if (_existingMembers.length === 0) {
      const players = await db_get('players', { userId });
      if (players.length === 0) await require('./auth')._initNewPlayer(userId, '本地球队');
      else await require('./auth').initStarterMembers(userId);
      console.log('[AUTO_INIT] starter squad created for userId=' + userId);
    }
  }

  // === 阵型 ===
  if (action === 'formation@getFormation') {
    const formationType = Number(pickOne(q, params, 'formationType', 0)) || 0;
    const argsStr1 = String(pickOne(q, params, 'args', 2) || '');
    if (formationType === 4) {
      const result = await handle('formation@getPrepareFormation', [], userId, { formationType, args: argsStr1 });
      if (!result.state) return result;
      const d = result.data;
      const ladder = ladderFormationBase(getMS(userId),argsStr1);
      if (ladder && Number(pickOne(q,params,'gameState',1))===2) ladder.halfPrepared=true;
      const f = getFormationInfo(d.formationId);
      return { state: 1, data: { ...d,
        formation: { formationId: d.formationId, name: f.name, structure: f.structure, member: d.members },
        hostTeam: d.teamData, guestTeam: d.defTeam, name: d.attTeam.name, pic: d.attTeam.pic,
      } };
    }
    const rows = await db_get('members', { userId });
    const rows2 = await db_get('players', { userId });
    const playerData = rows2[0] || {};
    const step = (playerData.guideStep || 't1').split('|')[0];
    // 大师联赛（formationType=2）：对手/阵型必须与 pve@playGame 完全一致。
    // 旧实现把 args=matchId（"pve_uid_round"）当成排位赛 rank 解析（没有 ';'），
    // 备战页显示的是 rank 800 的机器人，开赛后换成联赛 NPC（2026-11-01 用户问题3/5）。
    const _isLeagueForm = formationType === 2;
    const clubOpponent = formationType === 7 ? await require('./club').npcChallengeOpponent(argsStr1) : null;
    if (formationType === 7 && !clubOpponent) return {state:0,data:{msg:'请重新选择公会对手'}};
    // 4e4b2ce3:101 的 specInstance=8。即使参数只有数字，也不是排位名次。
    const challenge = formationType === 8 ? require('./activity-power').previewChallenge(playerData.activityPower, argsStr1) : null;
    if (formationType === 8 && !challenge) return { state: 0, data: { msg: '挑战关卡不可用' } };
    let _leaguePrep = null;
    if (_isLeagueForm) {
      try { _leaguePrep = await require('./pve').buildLeaguePrepare(userId); }
      catch (e) { console.log('[GET_FORMATION] league prep failed: ' + (e && e.message)); }
    }
    // 预设阵容：带 order 时优先用该预设槽保存的阵型
    const _preOrder = clubOpponent ? 0 : formationType === 12 ? Number(argsStr1.split(';')[1]) : parseInt(q.order) || parseInt(q.param4) || 0;
    const _preList = Array.isArray(playerData.preFormations) ? playerData.preFormations : [];
    const _pre = _preOrder > 0 ? _preList.find(function (x) { return Number(x.order) === _preOrder; }) : null;
    // 新手教程默认 4-2-2-2；玩家显式换过阵型后以玩家选择为准（联赛走 prep 的同一口径）
    const ref = formationType === 12 ? presets.scope(argsStr1) : null;
    if (formationType === 12 && !ref) return { state: 0, data: { msg: '预设位置无效' } };
    const myFid = (clubOpponent && (Number(playerData.formationId) || 1)) || ref?.formationId || (_leaguePrep && _leaguePrep.playerFormationId)
      || playerCurrentFormationId(playerData, _pre);
    const playerTeamName = playerData.name || '本地球队';
    const parts1 = argsStr1.split(';');
    const pPid1 = parseInt(parts1[0]) || 0;
    const pAid1 = parseInt(parts1[1]) || 0;
    const stage = formationType === 12 || challenge ? null : formationStage(pPid1, pAid1);
    const challengeTeam = challenge && await require('./activity-power').challengeLineup(userId,argsStr1,playerData,rows,myFid);
    const full11 = challengeTeam?.full11 || startersForStage(step, rows.filter(m => m.isSigned), myFid,
      ref ? { ...playerData, formationMembers: presets.slots(playerData,ref,userId) ?? playerData.formationMembers } : playerData, formationType, argsStr1);
    console.log('[FORMATION] 首发 ' + full11.length + ' 人，阵型 ' + myFid);

    const userFORM = getFormationById(myFid);
    // 新手教程对手也用 4-2-2-2（用户口径 2026-10-31）；非教程保持 NPC 默认 5-3-1-1
    const _tutNpcFid = !clubOpponent && isTutorialGuideStep(playerData.guideStep) ? TUTORIAL_FORMATION_ID : 0;
    const npcFORM = _tutNpcFid ? (getFormationById(_tutNpcFid) || getNPCFormation(userFORM)) : getNPCFormation(userFORM);
    const formPositions = assignFormationPositions(userFORM);
    const npcPositions = assignFormationPositions(npcFORM);

    const attMembers = full11.map(function(s, i) {
      const fm = userFORM[i] || userFORM[0];
      const m = buildMatchMember(Object.assign({}, s, { posName: s.posName || s.position || formPositions[i] }), full11, undefined, personalRule(stage, formationType)?.banned);
      return Object.assign({}, m, {
        helpMember: !!s.helpMember,
        id: m.memberId, clothes: String((i % 6) + 1),
        line: fm.line, x: formationXToCol(fm.x), y: formationLineToRow(fm.line), resistX: formationXToCol(fm.x),
        enemyLine: 0,
        openLv: 1, isOpen: true, isSelf: true, isInMatch: true,
        yellowCard: 0, specialMember: 0,
        // 位置类型用球员真实值（2026-11-01 修「青训C罗显示前腰」：旧值 type:0/槽位 posName
        // 会把卡片的位置图标/文本盖成别的位置；type 语义就是位置类型 0=GK..4=FW）
        type: m.type,
      });
    });
    console.log('[FORMATION] 出战阵容 ' + attMembers.length + ' 人');

    // 13 种阵型来自 APK `skills/<结构>.png`（客户端用 Skill_getPic(formationName) 取阵型图）
    const formationList = buildMyFormationList(playerData.level || 1, countMemberClubs(rows));
    const curF = formationList.find(function(f) { return f.id === myFid; }) || formationList[0];
    const openAll = { canAuto: 1, canAnalyze: 1, canChange: 1, canTip: 1, canCoach: 1 };

    // NPC 属性根据章节难度缩放（与 power@enterArmy 公式一致）
    const _argsStr1a = challenge ? '' : argsStr1;
    const _parts1a = _argsStr1a.split(';');
    // 排位赛 args 是纯数字 rank（如 "50"）；副本/联赛是 "powerId;armyId"。
    // 空 args 不能当排位赛：tutorial 准备页会先发一次空 args 的预览，
    // 原来 indexOf(';')===-1 把它当 rank=50 的排位赛对手（quality6/ability7595），
    // 导致 1-1 直接判负、t6 守门员教学不触发（2026-10-30 实测）。
    const _isArenaArgs1 = _argsStr1a !== '' && _argsStr1a.indexOf(';') === -1
      && _argsStr1a.indexOf('pve_') !== 0 && formationType !== 2;
    // 跨服备战参数是对手编号，排名和阵容种子须与 kfArena@fight 取自同一行。
    const _arenaRank1 = _isArenaArgs1 ? (clubOpponent?.rank || kfOpponent?.rank || parseInt(_argsStr1a) || 800) : 50;
    const _pid1a = parseInt(_parts1a[0]) || 1;
    const _aid1a_raw = parseInt(_parts1a[1]) || 1;
    const _aid1a = (_aid1a_raw < 100) ? (_pid1a * 1000 + _aid1a_raw) : _aid1a_raw;
    const _diff1a = (_pid1a - 1) * 9 + (_aid1a % 1000);
    const npcQuality = Math.min(6, _isArenaArgs1 ? Math.max(1, Math.floor((100 - _arenaRank1) / 15) + 1) : (2 + Math.floor(_diff1a / 3)));
    const npcStar = Math.min(30, Math.floor(playerData.level / 5));
    let _arenaOppPlayers1 = null;
    if (_isArenaArgs1) {
      _arenaOppPlayers1 = buildArenaOpponentPlayers(npcQuality, _arenaRank1, 'arena_form_' + userId + '_' + Date.now());
      console.log('[GET_FORMATION] arena mode detected rank=' + _arenaRank1 + ' oppQuality=' + npcQuality + ' players=' + (_arenaOppPlayers1 ? _arenaOppPlayers1.length : 0));
    }
    let oppMembers;
    if (challenge) {
      oppMembers = challenge;
    } else if (_isArenaArgs1) {
      // 排位赛：对手阵容按排名强度生成（真实可获取卡的 11 人阵容块），与 arena@fight 同一口径
      // 仅本服当前对手的备战显示。arena@fight 按名单里的排名及原编号组队。
      oppMembers = localOpponent
        ? buildArenaOpponentMembers(localOpponent.rank, argsStr1, getNPCFormation())
        : buildArenaOpponentMembers(_arenaRank1, clubOpponent?.playerId || kfOpponent?.kfPlayerId || kfOpponent?.playerId || 'arena_form_' + userId, npcFORM);
      console.log('[GET_FORMATION] arena mode detected rank=' + (localOpponent ? localOpponent.rank : _arenaRank1) + ' players=' + oppMembers.length);
    } else if (_leaguePrep) {
      // 大师联赛：直接复用 pve@playGame 的那份对手名单（同一批人、同一阵型）
      oppMembers = _leaguePrep.defMembers;
    } else {
      // 副本/联赛：与实战 power@enterArmy 共用同一套对手生成（同一关卡 → 同一批人）
      // 问题3：不传 npcFORM 槽位，让 buildStageOpponentMembers 按关卡选阵型（与 enterArmy 一致）
      const _pStage = _stagesData.find(function (s) { return s.powerId === _pid1a && s.armyId === _aid1a; });
      // 新手教程对手也用 4-2-2-2（用户口径 2026-10-31）
      // 2026-10-31 修：这里原来是 `_tutFid1`（未定义变量），教程准备页一进来就
      // `ReferenceError: _tutFid1 is not defined`（logs/server.log 16:35:07 实测），
      // formation@getFormation 整个报错、挑战按钮进不了比赛。改用上方定义的 _tutNpcFid。
      oppMembers = buildStageOpponentMembers(_pStage || { powerId: _pid1a, armyId: _aid1a }, null, _tutNpcFid, formationType === 1);
    }
    // 敌方阵型元信息（stageNPCFormation 按关卡确定性选阵型，问题3）：
    // defTeam 的 formationId/Name/Effect 必须与实际站位一致，否则面板阵型图和实战对不上。
    const npcFid1 = _leaguePrep ? NPC_FORMATION_ID : (oppMembers.formationId || NPC_FORMATION_ID);
    const nFInfo0 = getFormationInfo(npcFid1);

    // 动态控球率
    const coachData = await getCoachDataForMatch(userId);
    applyCoachClubBonus(attMembers, coachData.clubBonus);
    applyCoachAttrToMembers(attMembers, coachData.coachs, coachData.guildTech);
    const possession0 = calcPossession(attMembers, oppMembers);
    const turnsArr0 = generateMatchTurns(possession0.controlRate, 3);
    const attTurnCount0 = turnsArr0.filter(function(t){return t.attSide===1;}).length;
    const defTurnCount0 = turnsArr0.filter(function(t){return t.attSide===2;}).length;

    const cheerData = await getCheerDataForMatch(userId);
    const recordInfos = buildRecordInfos(attMembers, oppMembers);
    console.log('[FORMATION] 阵容数据 att=' + attMembers.length + ' def=' + oppMembers.length + ' record=' + Object.keys(recordInfos.att || {}).length);
    // formationType: 1=进攻训练, 2=防守训练, 3=全场
    // 客户端发送位置参数：param1=formationType, param2=gameState, param3=args, param4=info
    // 从关卡 stageNum 推断比赛模式：1/4/7→进攻(1), 2/5/8→防守(2), 3/6/9→全场(3)
    let currentAttType;
    // 这里的 attType 会被客户端 PrepareControler 直接当作 Match_type 使用（441ec2bc:69），
    // 所以联赛/排位必须回 Match_type 的值（4=leagueMatch, 5=rankMatch），
    // 否则 endAllMatchRound 会走「普通比赛」分支、只弹通用挑战面板。
    if (formationType === 2) {
      currentAttType = 4;
    } else if (formationType === 3) {
      currentAttType = 5;
    } else if (formationType === 30) {
      // 915a64b9:749 只有跨服类型才保存 kfPlayerId，供中场和赛后共用。
      currentAttType = 30;
    } else if (stage) {
      currentAttType = stageMatchMode(stage, formationType);
    } else {
      currentAttType = 3;
    }
    // 备战页对手队名：副本关卡用 instance_stages.opponentName（与实战一致），其它模式保持「对手球队」
    let oppTeamName = '对手球队';
    let oppBadge = '';
    let oppRank = 0;
    if (challenge) {
      oppTeamName = challenge.teamName;
    } else if (_leaguePrep) {
      // 大师联赛：args 是 matchId（"pve_uid_round"），不是关卡号也不是 rank
      oppTeamName = _leaguePrep.opponentTeamName;
      oppBadge = _leaguePrep.oppBadge;
    } else if (_isArenaArgs1) {
      // 排位赛：args 就是 opponent.arenaId（客户端 441ec2bc:861-862 getFightArgs →
      // `string.format("%s", prepareInfo.arena)`，prepareInfo.arena 来自 3114aa53:208
      // `arena = slot1.arenaId`）。必须按 arenaId 反查对手的队名/队徽/排名下发，
      // 否则备战页对手永远是占位「对手球队」+ 通用 FC 徽章，且 rank 退化成 50
      // （旧实现 parseInt('arena_bot_46_...') = NaN → || 50）。
      const _arenaOpp = clubOpponent || kfOpponent || localOpponent || await findOpponentByArenaId(userId, argsStr1);
      if (_arenaOpp) {
        oppTeamName = _arenaOpp.teamName || oppTeamName;
        oppBadge = _arenaOpp.badge || '';
        oppRank = _arenaOpp.rank || 0;
        console.log('[GET_FORMATION] arena opponent "' + argsStr1 + '" → ' + oppTeamName + ' rank=' + oppRank + ' badge=' + oppBadge);
      }
    } else if (stage) {
      if (_leaguePrep) {
        oppTeamName = _leaguePrep.opponentTeamName;
      } else {
        try {
          const _stRows = await db_get('instance_stages', { powerId: pPid1, armyId: stage.armyId });
          const _st = _stRows[0];
          if (_st) oppTeamName = generateOpponent(pPid1, stage.armyId, _st).teamName || '对手球队';
        } catch (e) { /* 查不到就用默认名 */ }
      }
    }
    console.log('[GET_FORMATION] formationType=' + formationType + ' args="' + argsStr1 + '" → attType=' + currentAttType + ' opp=' + oppTeamName);
    // 训练模式过滤（同 getPrepareFormation：实测整队下发会多出金色空框，恢复半场过滤）
    function filterByHalf(members, attType, isSelf) {
      if (attType === 1 && isSelf) return members.filter(function(m) { return m.line >= 3; });
      if (attType === 1 && !isSelf) return members.filter(function(m) { return m.line <= 2; });
      if (attType === 2 && isSelf) return members.filter(function(m) { return m.line <= 2; });
      if (attType === 2 && !isSelf) return members.filter(function(m) { return m.line >= 3; });
      return members;
    }
    const finalMembers = filterByHalf(attMembers, currentAttType, true).filter(function(m){ return m && m.id && m.id !== 0; });
    const finalDefMembers = filterByHalf(oppMembers, currentAttType, false).filter(function(m){ return m && m.id && m.id !== 0; });
    // 盯防配对（坐标彻查 §8.C2.3）：过滤后的真实出场名单上配对，双向
    assignMarking(finalMembers, finalDefMembers);
    assignMarking(finalDefMembers, finalMembers);
    if (finalMembers.length > 0) {
      console.log('[GET_FORMATION] 出战 ' + finalMembers.length + ' 人，payload≈' + JSON.stringify({attTeam:{member:finalMembers}}).length + 'B');
    }
    // nFInfo0/npcFid1 在上方声明（stageNPCFormation 按关卡选阵型，问题3）
    // 队徽 token：客户端备战页 setupTeamInfo 读的是 attTeam.pic / defTeam.pic
    // （43727e35ad56d8639de55f6434c93da8.lua:738/743/752/755 → editorMgr:getBadge），
    // 实战/战报模式的 MatchController 读的是 attTeam.badge / defTeam.badge
    // （915a64b9442e79c7d84c325d23b82d89.lua:678-679/736-737 → editorMgr:getBadge）。
    // 两个字段都要给；空串/不存在的 token 会拼出 icon_julebu_.png → 回落通用 FC 徽章。
    const _selfBadge = playerBadge(playerData.badge, userId);
    // 队徽统一口径（2026-10-31 问题14）：副本对手用 stageBadgeToken（与关卡详情/
    // getPrepareFormation/enterArmy 同一 seed）；排位赛对手按 rank 派生。
    const _oppBadgeToken = challenge ? '' : _leaguePrep
      ? _leaguePrep.oppBadge
      : (_isArenaArgs1
        ? normalizeBadge(oppBadge, 'arena:' + (clubOpponent?.playerId || _arenaRank1))
        : stageBadgeToken(_pid1a, _aid1a));
    const kits = matchKits(playerData);
    const attTeamObj = { ...gearPossession(attMembers), coachSkill3Info: coachSkill3Info(attMembers, coachData.clubBonus), id: 1, name: playerTeamName, pic: _selfBadge, controlRate: possession0.controlRate, dangrousAttack: attTurnCount0, isSelf: true, formationEffect: getFormationEffect(myFid), formationName: (curF && (curF.formationName || curF.name)) || getFormationInfo(myFid).structure, coachs: coachData.coachs, coach: coachData.coachs, cheers: cheerData.cheers, cheerLeading: cheerData.cheerLeading, buff: cheerData.cheerEffect || {}, cheerEffect: cheerData.cheerEffect || {}, member: finalMembers, members: finalMembers, score: 0, badge: _selfBadge, playerId: String(userId), canChangeNum: 3, clothes: kits.home, formationId: myFid };
    const defTeamObj = { ...gearPossession(oppMembers), id: 2, name: oppTeamName, teamName: oppTeamName, pic: _oppBadgeToken, controlRate: 1 - possession0.controlRate, dangrousAttack: defTurnCount0, isSelf: false, formationEffect: nFInfo0.structure, formationName: nFInfo0.name, coachs: _leaguePrep?.npcCoaches || [], coach: _leaguePrep?.npcCoaches || [], cheers: [], cheerLeading: {}, buff: {}, cheerEffect: {}, member: finalDefMembers, members: finalDefMembers, score: 0, badge: _oppBadgeToken, playerId: '0', canChangeNum: 0, clothes: kits.rival, formationId: npcFid1 };
    // data 顶层包含 attTeam 字段（handlerFormationInfo 从 data 读取）
    // 同时保留 attTeam/defTeam（setPlayerData 从 data 读取）
    return { state: 1, data: {
      id: attTeamObj.id, formationEffect: attTeamObj.formationEffect, formationName: attTeamObj.formationName,
      members: finalMembers, isSelf: true, coachs: coachData.coachs,
      controlRate: possession0.controlRate, buff: attTeamObj.buff,
      pic: '', name: playerTeamName,
      attTeam: attTeamObj, defTeam: defTeamObj,
      formation: { formationId: myFid, name: curF.name, structure: curF.structure, member: finalMembers },
      teamData: { attTeam: attTeamObj, defTeam: defTeamObj },
      hostTeam: { attTeam: attTeamObj, defTeam: defTeamObj },
      guestTeam: defTeamObj,
      attTurn: attTurnCount0, defTurn: defTurnCount0,
      attType: currentAttType, isAttack: true, myFormationList: formationList, formationId: myFid, myCoachs: coachData.myCoachs, formationOpen: openAll,
      recordInfos: recordInfos, gameState: 1, cd: 30,
    }};
  }

  if (['formation@getPreFormationList','formation@updatePreformation','formation@deletPreformation',
    'formation@getPreformationInfo','formation@getTactics','formation@chooseTactics','formation@deleteTactics'].includes(action)) {
    return presets.handle(action, params, userId, q);
  }

  if (action === 'formation@changeFormation') {
    // params: [formationType, args, formationId] — Actions.lua: fightChangeFormation = "formationType=%s&args=%s&formationId=%s"
    const formationType = Number(pickOne(q, params, 'formationType', 0) ?? 1);
    const args = pickOne(q, params, 'args', 1);
    const fid = Number(pickOne(q, params, 'formationId', 2));
    if (!FORMATION_INFOS[fid] || !Number.isInteger(formationType) || formationType === 12) {
      return { state: 0, data: { msg: '阵型参数无效，请通过预设入口保存预设' } };
    }
    const _rowsU = await db_get('members', { userId });
    const _rowsP = await db_get('players', { userId });
    const _stU = formationUnlockState(fid, (_rowsP[0] && _rowsP[0].level) || 1, countMemberClubs(_rowsU));
    if (!_stU.isOpen) return { state: 0, data: { msg: '阵型未解锁：' + _stU.unlockText } };
    if (formationType === 4) {
      if (!changeMatchFormation(getMS(userId), { formationType, args, formationId: fid }, _stU)) {
        return { state: 0, data: { msg: '当前比赛无法换阵' } };
      }
    } else {
      // formationChanged：玩家显式换过阵型 → 教程默认 4-2-2-2 不再覆盖（2026-11-01 问题5）
      await db_update('players', { userId }, { formationId: fid, formationChanged: 1 });
    }
    // 回带新阵型数据，客户端不必等下一次 getFormation 也能立刻刷新
    const _fInfo = getFormationInfo(fid);
    return { state: 1, data: { state: 1, formationId: fid, formationEffect: getFormationEffect(fid), formationName: _fInfo.structure } };
  }

  if (action === 'formation@getPlayerFormation') {
    // 与 getFormation 返回相同结构，供 PrepareController 使用
    const formationType = Number(pickOne(q, params, 'formationType', 0)) || 0;
    const argsStr = String(pickOne(q, params, 'args', 2) || '');
    const rows = await db_get('members', { userId });
    const rows2 = await db_get('players', { userId });
    const playerData = rows2[0] || {};
    const step = (playerData.guideStep || 't1').split('|')[0];
    // 预设阵容：带 order 时优先用该预设槽保存的阵型
    const _preOrder = parseInt(q.order) || parseInt(q.param4) || 0;
    const _preList = Array.isArray(playerData.preFormations) ? playerData.preFormations : [];
    const _pre = _preOrder > 0 ? _preList.find(function (x) { return Number(x.order) === _preOrder; }) : null;
    // 新手教程默认 4-2-2-2；玩家显式换过阵型后以玩家选择为准
    const myFid = playerCurrentFormationId(playerData, _pre);
    const playerTeamName = playerData.name || '本地球队';
    const parts2 = argsStr.split(';');
    const stage = formationStage(parseInt(parts2[0]), parseInt(parts2[1]));
    const full11 = startersForStage(step, rows.filter(m => m.isSigned), myFid, playerData, formationType, argsStr);
    const userFORM = getFormationById(myFid);
    // 新手教程对手也用 4-2-2-2（用户口径 2026-10-31）；非教程保持 NPC 默认 5-3-1-1
    const _tutNpcFid = isTutorialGuideStep(playerData.guideStep) ? TUTORIAL_FORMATION_ID : 0;
    const npcFORM = _tutNpcFid ? (getFormationById(_tutNpcFid) || getNPCFormation(userFORM)) : getNPCFormation(userFORM);
    const formPositions = assignFormationPositions(userFORM);
    const npcPosArr = assignFormationPositions(npcFORM);
    const attMembers = full11.map(function(s, i) {
      const fm = userFORM[i] || userFORM[0];
      const m = buildMatchMember(Object.assign({}, s, { posName: s.posName || s.position || formPositions[i] }), full11, undefined, personalRule(stage, formationType)?.banned);
      return Object.assign({}, m, {
        id: m.memberId, clothes: String((i % 6) + 1),
        line: fm.line, x: formationXToCol(fm.x), y: formationLineToRow(fm.line), resistX: formationXToCol(fm.x),
        enemyLine: 0,
        openLv: 1, isOpen: true, isSelf: true, isInMatch: true,
        yellowCard: 0, specialMember: 0,
        // 位置类型用球员真实值（2026-11-01 修「青训C罗显示前腰」：旧值 type:0/槽位 posName
        // 会把卡片的位置图标/文本盖成别的位置；type 语义就是位置类型 0=GK..4=FW）
        type: m.type,
      });
    });
    // NPC 属性根据章节难度缩放（与 power@enterArmy 公式一致）
    const _argsStr1b = argsStr;
    const _parts1b = _argsStr1b.split(';');
    const _pid1b = parseInt(_parts1b[0]) || 1;
    const _aid1b_raw = parseInt(_parts1b[1]) || 1;
    const _aid1b = (_aid1b_raw < 100) ? (_pid1b * 1000 + _aid1b_raw) : _aid1b_raw;
    const _diff1b = (_pid1b - 1) * 9 + (_aid1b % 1000);
    const npcQuality = Math.min(6, 2 + Math.floor(_diff1b / 3));
    const npcStar = Math.min(30, Math.floor(playerData.level / 5));
    const oppMembers = npcFORM.map(function(p, i) {
      const npc = { memberId: 9000000 + i, quality: npcQuality, star: npcStar, line: p.line, x: p.x, num: i + 1, name: '对手' + (i + 1), posName: npcPosArr[i] };
      const m = buildMatchMember(npc);
      return Object.assign({}, m, {
        id: npc.memberId, isSelf: false, clothes: String((i % 6) + 1),
        y: formationLineToRow(p.line), resistX: formationXToCol(p.x),
        enemyLine: 0,
      });
    });
    const fInfo = getFormationInfo(myFid);
    // 动态控球率
    const coachData1 = await getCoachDataForMatch(userId);
    try { attMembers && applyCoachClubBonus(attMembers, coachData1.clubBonus); } catch (e) {}
    try { applyCoachAttrToMembers(attMembers, coachData1.coachs, coachData1.guildTech); } catch (e) { /* ignore */ }
    const possession1 = calcPossession(attMembers, oppMembers);
    const turnsArr1 = generateMatchTurns(possession1.controlRate, 3);
    const attTurnCount1 = turnsArr1.filter(function(t){return t.attSide===1;}).length;
    const defTurnCount1 = turnsArr1.filter(function(t){return t.attSide===2;}).length;
    const nFInfo1 = getFormationInfo(_tutNpcFid || NPC_FORMATION_ID);
    const cheerData = await getCheerDataForMatch(userId);
    // 构建替补球员列表，用于 recordInfos
    const signed = rows.filter(m => m.isSigned);
    const starterIds = new Set(full11.map(p => p.memberId));
    const subs = signed.filter(m => !starterIds.has(m.memberId));
    const subMembers = subs.map(function(s, i) {
      const m = buildMatchMember(s);
      return Object.assign({}, m, {
        id: m.memberId, clothes: String((i % 6) + 1),
        isSelf: true, isOpen: true, state: 0,
        subAttributeValue: (m.subAttributeValue != null ? m.subAttributeValue : (m.ability || 0)),
        skills: {},
      });
    });
    const recordInfos = buildRecordInfos(attMembers, oppMembers, subMembers);
    const currentAttType = stage ? stageMatchMode(stage, formationType) : 3;
    console.log('[GET_PLAYER_FORMATION] formationType=' + formationType + ' → attType=' + currentAttType);
    function filterByHalf2(members, attType, isSelf) {
      if (attType === 1 && isSelf) return members.filter(function(m) { return m.line >= 3; });
      if (attType === 1 && !isSelf) return members.filter(function(m) { return m.line <= 2; });
      if (attType === 2 && isSelf) return members.filter(function(m) { return m.line <= 2; });
      if (attType === 2 && !isSelf) return members.filter(function(m) { return m.line >= 3; });
      return members;
    }
    // 过滤 memberId:0 的空位占位：客户端对 id==0 的卡片会隐藏全部内容、只剩金框
    // （decompiled_1apk/hash/18535c34…:574-589）→ 备战/布阵页出现「空金框」。
    const attValid2 = attMembers.filter(function(m){ return m.id && m.id !== 0; });
    const kits = matchKits(playerData);
    const attTeamObj2 = { ...gearPossession(attMembers), coachSkill3Info: coachSkill3Info(attMembers, coachData1.clubBonus), clothes: kits.home, id: 1, name: playerTeamName, controlRate: possession1.controlRate, dangrousAttack: attTurnCount1, isSelf: true, formationEffect: getFormationEffect(myFid), formationName: fInfo.structure, coachs: coachData1.coachs, coach: coachData1.coachs, cheers: cheerData.cheers, cheerLeading: cheerData.cheerLeading, buff: cheerData.cheerEffect || {}, cheerEffect: cheerData.cheerEffect || {}, member: filterByHalf2(attValid2, currentAttType, true), members: filterByHalf2(attValid2, currentAttType, true) };
    const defTeamObj2 = { ...gearPossession(oppMembers), clothes: kits.rival, id: 2, name: '对手球队', controlRate: 1 - possession1.controlRate, dangrousAttack: defTurnCount1, isSelf: false, formationEffect: getFormationEffect(_tutNpcFid || NPC_FORMATION_ID), formationName: getFormationInfo(_tutNpcFid || NPC_FORMATION_ID).structure, coachs: [], coach: [], cheers: [], cheerLeading: {}, buff: {}, cheerEffect: {}, member: filterByHalf2(oppMembers, currentAttType, false), members: filterByHalf2(oppMembers, currentAttType, false) };
    return { state: 1, data: {
      id: attTeamObj2.id, formationEffect: attTeamObj2.formationEffect, formationName: attTeamObj2.formationName,
      members: attTeamObj2.members, isSelf: attTeamObj2.isSelf, coachs: attTeamObj2.coachs,
      controlRate: possession1.controlRate, buff: attTeamObj2.buff,
      attTeam: attTeamObj2, defTeam: defTeamObj2,
      attTurn: attTurnCount1, defTurn: defTurnCount1,
      attType: currentAttType, isAttack: true, myFormationList: buildMyFormationList((rows2[0] && rows2[0].level) || 1, countMemberClubs(rows)), formationId: myFid, myCoachs: coachData1.myCoachs, formationOpen: { canAuto: 1, canAnalyze: 1, canChange: 1, canTip: 1, canCoach: 1 },
      recordInfos: recordInfos, gameState: 1, cd: 30,
    }};
  }

  // 备战页面 — 与 getFormation 返回相同结构
  if (action === 'formation@getPrepareFormation' || action === 'formation@getPrepareFormation ') {
    const formationType = Number(pickOne(q, params, 'formationType', 0)) || 0;
    const args = String(pickOne(q, params, 'args', 1) || '');
    const parts3 = args.split(';');
    const pPid3 = parseInt(parts3[0]) || 0;
    const pAid3 = parseInt(parts3[1]) || 0;
    const stage = formationType === 8 ? null : formationStage(pPid3, pAid3);
    const match = getMS(userId);
    const sameLeague = (formationType === 2 || formationType === 4) && leagueFormationBase(match, args);
    if (formationType === 2 && match.matchKind === 'league' && !sameLeague) {
      return { state: 0, data: { msg: '联赛场次不符，请重新进入' } };
    }
    const sameStage = (formationType === 1 || formationType === 4) && match.matchKind === 'pve' && stage &&
      match.pveArmy?.powerId === stage.powerId && match.pveArmy.armyId === stage.armyId;
    const sameActivity = formationType === 8 && match.activityArmyId != null && String(match.activityArmyId) === args;
    const currentClub = match.clubRound;
    const sameClub = currentClub?.type === formationType && (formationType === 6
      ? currentClub.powerId === stage?.powerId && currentClub.armyId === stage?.armyId
      : String(currentClub.armyId) === args);
    const arena = (formationType === 4 || formationType === (match.matchKind === 'arena' ? 3 : 30))
      && arenaFormationBase(match, args);
    if (formationType === 30 && !arena) return {state:0,data:{msg:'本场阵容不可用'}};
    const ladder = (formationType === 4 || formationType === 9) && ladderFormationBase(match,args);
    if (formationType === 9 && !ladder) return {state:0,data:{msg:'天梯场次不符'}};
    const clubBattle = (formationType === 4 || formationType === 7) && clubChallengeBase(match,args);
    if (formationType === 7 && !clubBattle) return {state:0,data:{msg:'公会挑战对手已变更'}};
    const roster = ladder || arena || clubBattle || sameLeague || sameStage || sameActivity ? buildHalfTimeTeams(match) : null;
    const live = ladder || arena || clubBattle || sameLeague || sameActivity || (sameStage && match._mode === 3 && match._roster?.formationBase) ? roster : null;
    if (formationType === 4 && !ladder && !arena && !clubBattle && !sameLeague && (!live || ![stage.armyId, stage.armyId % 1000].some(id => args === stage.powerId + ';' + id))) {
      return { state: 0, data: { msg: '本场阵容不可用' } };
    }
    const rows = await db_get('members', { userId });
    const rows2 = await db_get('players', { userId });
    const playerData = rows2[0] || {};
    const step = (playerData.guideStep || 't1').split('|')[0];
    // 预设阵容：带 order 时优先用该预设槽保存的阵型
    const _preOrder = parseInt(q.order) || parseInt(q.param4) || 0;
    const _preList = Array.isArray(playerData.preFormations) ? playerData.preFormations : [];
    const _pre = _preOrder > 0 ? _preList.find(function (x) { return Number(x.order) === _preOrder; }) : null;
    // 新手教程默认 4-2-2-2；玩家显式换过阵型后以玩家选择为准
    const myFid = live?.formationId || playerCurrentFormationId(playerData, _pre);
    const playerTeamName = playerData.name || '本地球队';
    const full11 = live?.att || startersForStage(step, rows.filter(m => m.isSigned), myFid, playerData, formationType, args);
    const userFORM = getFormationById(myFid);
    // 新手教程对手也用 4-2-2-2（用户口径 2026-10-31）；非教程保持 NPC 默认 5-3-1-1
    const _tutNpcFid = isTutorialGuideStep(playerData.guideStep) ? TUTORIAL_FORMATION_ID : 0;
    const npcFORM = _tutNpcFid ? (getFormationById(_tutNpcFid) || getNPCFormation(userFORM)) : getNPCFormation(userFORM);
    const formPositions = assignFormationPositions(userFORM);
    const npcPosArr = assignFormationPositions(npcFORM);
    const attMembers = live?.att || full11.map(function(s, i) {
      const fm = userFORM[i] || userFORM[0];
      const m = buildMatchMember(Object.assign({}, s, { posName: s.posName || s.position || formPositions[i] }), full11, undefined, personalRule(stage, formationType)?.banned);
      return Object.assign({}, m, {
        id: m.memberId, clothes: String((i % 6) + 1),
        line: fm.line, x: formationXToCol(fm.x), y: formationLineToRow(fm.line), resistX: formationXToCol(fm.x),
        enemyLine: 0,
        openLv: 1, isOpen: true, isSelf: true, isInMatch: true,
        yellowCard: 0, specialMember: 0,
        // 位置类型用球员真实值（2026-11-01 修「青训C罗显示前腰」：旧值 type:0/槽位 posName
        // 会把卡片的位置图标/文本盖成别的位置；type 语义就是位置类型 0=GK..4=FW）
        type: m.type,
      });
    });
    // NPC 属性根据章节难度缩放（与 power@enterArmy 公式一致）
    const _diff1c = ((pPid3 || 1) - 1) * 9 + ((pAid3 || 1) % 1000);
    const npcQuality = Math.min(6, 2 + Math.floor(_diff1c / 3));
    const npcStar = Math.min(30, Math.floor(playerData.level / 5));
    const oppMembers = roster ? roster.def : formationType === 1 && stage
      ? buildStageOpponentMembers(stage, null, _tutNpcFid, true) : npcFORM.map(function(p, i) {
      const npc = { memberId: 9000000 + i, quality: npcQuality, star: npcStar, line: p.line, x: p.x, num: i + 1, name: '对手' + (i + 1), posName: npcPosArr[i] };
      const m = buildMatchMember(npc);
      return Object.assign({}, m, {
        id: 9000000 + i, isSelf: false, clothes: String((i % 6) + 1),
        y: formationLineToRow(p.line), resistX: formationXToCol(p.x),
        enemyLine: 0,
      });
    });
    const fInfo = getFormationInfo(myFid);
    const opponentFormationId = roster?.defFormationId || oppMembers.formationId || _tutNpcFid || NPC_FORMATION_ID;
    const nFInfo2 = getFormationInfo(opponentFormationId);
    // 13 种阵型来自 APK `skills/<结构>.png`（客户端用 Skill_getPic(formationName) 取阵型图）
    const formationList = buildMyFormationList(playerData.level || 1, countMemberClubs(rows));
    const cheerData = await getCheerDataForMatch(userId);
    const coachData2 = await getCoachDataForMatch(userId);
    if (live) {
      coachData2.coachs = live.coaches || [];
    } else {
      try { attMembers && applyCoachClubBonus(attMembers, coachData2.clubBonus); } catch (e) {}
      try { applyCoachAttrToMembers(attMembers, coachData2.coachs, coachData2.guildTech); } catch (e) { /* ignore */ }
    }
    const possession2 = live ? { controlRate: match.controlRate } : calcPossession(attMembers, oppMembers);
    const turnsArr2 = generateMatchTurns(possession2.controlRate, 3);
    const [attTurnCount2, defTurnCount2] = halfTimeCounts(ladder || arena || clubBattle ? match : null, turnsArr2);
    // 构建替补球员列表，用于 recordInfos
    const signed = rows.filter(m => m.isSigned);
    const starterIds = new Set(full11.map(p => String(p.memberId)));
    const subs = signed.filter(m => !starterIds.has(String(m.memberId)));
    const subMembers = subs.map(function(s, i) {
      const m = buildMatchMember(s);
      return Object.assign({}, m, {
        id: m.memberId, clothes: String((i % 6) + 1),
        isSelf: true, isOpen: true, state: 0,
        subAttributeValue: (m.subAttributeValue != null ? m.subAttributeValue : (m.ability || 0)),
        yellowCard: (sameLeague || sameStage) && live ? match._roster.formationBase.yellowCards?.[m.memberId] || 0 : 0,
        skills: {},
      });
    });
    const recordInfos = buildRecordInfos(attMembers, oppMembers, subMembers);
    if (attMembers.length > 0) {
      console.log('[PREPARE_FORMATION] 出战 ' + attMembers.length + ' 人，替补 ' + subMembers.length + ' 人');
    }
    let currentAttType;
    // formationType: 1=instance 2=league 3=rank（Formation_type）
    // 客户端的 Match_type 与这里共用同一个字段 attType：
    //   1=att 2=def 3=match 4=leagueMatch 5=rankMatch
    // PrepareControler 直接拿 formation 响应的 attType 当 matchType 用（441ec2bc:69），
    // 联赛必须回 4，否则 endAllMatchRound 会走进「普通比赛」分支、只弹通用挑战面板。
    if (ladder) {
      currentAttType = 9;
    } else if (formationType === 2 || sameLeague) {
      currentAttType = 4;
    } else if (arena || formationType === 3) {
      currentAttType = arena && match.matchKind === 'kfArena' ? 30 : 5;
    } else if (stage) {
      currentAttType = stageMatchMode(stage, formationType);
    } else {
      currentAttType = 3;
    }
    console.log('[GET_PREPARE_FORMATION] formationType=' + formationType + ' → attType=' + currentAttType);
    // 训练模式过滤（2026-10-29 实测）：客户端 MatchMap 训练坐标表会把非相关半场画到屏幕外，
    // 但实测下发 11 人反而多出 2 个金色空框（3→5），所以恢复「只发相关半场」的过滤。
    // 空框问题另行定位（见 HANDOVER 待办），不要在这里继续下发整队。
    function filterByHalf3(members, attType, isSelf) {
      if (attType === 1 && isSelf) return members.filter(function(m) { return m.line >= 3; });
      if (attType === 1 && !isSelf) return members.filter(function(m) { return m.line <= 2; });
      if (attType === 2 && isSelf) return members.filter(function(m) { return m.line <= 2; });
      if (attType === 2 && !isSelf) return members.filter(function(m) { return m.line >= 3; });
      return members;
    }
    // 同上：先剔除 memberId:0 的空位占位，再按半场过滤
    const attValid3 = attMembers.filter(function(m){ return m.id && m.id !== 0; });
    const kits = matchKits(playerData);
    const attTeamObj = { ...gearPossession(attMembers), coachSkill3Info: coachSkill3Info(attMembers, live ? match._roster?.formationBase?.clubBonus : coachData2.clubBonus), clothes: kits.home, id: 1, name: playerTeamName, pic: playerBadge(playerData.badge, userId), controlRate: possession2.controlRate, dangrousAttack: attTurnCount2, isSelf: true, formationEffect: getFormationEffect(myFid), formationId: myFid, formationName: fInfo.structure, coachs: coachData2.coachs, coach: coachData2.coachs, cheers: cheerData.cheers, cheerLeading: cheerData.cheerLeading, buff: cheerData.cheerEffect || {}, cheerEffect: cheerData.cheerEffect || {}, member: filterByHalf3(attValid3, currentAttType, true), members: filterByHalf3(attValid3, currentAttType, true) };
    const defTeamObj = { ...gearPossession(oppMembers), clothes: kits.rival, id: 2, name: roster?.defName || '对手球队', pic: sameActivity ? (roster?.defBadge || '') : (roster?.defBadge || stageBadgeToken(pPid3, stage?.armyId || pAid3)), controlRate: 1 - possession2.controlRate, dangrousAttack: defTurnCount2, isSelf: false, formationEffect: sameActivity ? nFInfo2.structure : getFormationEffect(opponentFormationId), formationId: opponentFormationId, formationName: sameActivity ? nFInfo2.name : nFInfo2.structure, coachs: live?.npcCoaches || [], coach: live?.npcCoaches || [], cheers: [], cheerLeading: {}, buff: {}, cheerEffect: {}, member: filterByHalf3(oppMembers, currentAttType, false), members: filterByHalf3(oppMembers, currentAttType, false) };
    if (roster?.matchCheers) {
      Object.assign(attTeamObj, roster.matchCheers.att);
      Object.assign(defTeamObj, roster.matchCheers.def);
    }
    if (ladder) {
      attTeamObj.buff = [];
      defTeamObj.buff = [];
      attTeamObj.canChangeNum = live.canChangeNum;
    }
    return { state: 1, data: {
      ...(ladder ? {matchId:ladder.pvpId} : {}),
      ...(sameActivity ? { activityArmyId: match.activityArmyId } : {}),
      ...(sameClub ? { matchId: currentClub.matchId, powerId: currentClub.powerId, armyId: currentClub.armyId, bindMatchId: 1 } : {}),
      ...(sameActivity && match.bindMatchId === 1 ? { matchId: match.matchId, bindMatchId: 1 } : {}),
      ...(arena ? { matchId: arena.matchId, arenaId: arena.arenaId } : {}),
      ...(arena && match.arenaPending?.bindMatchId === 1 ? { bindMatchId: 1 } : {}),
      ...(sameLeague ? { matchId: match.matchId } : {}),
      ...(clubBattle ? { matchId:clubBattle.matchId, targetId:clubBattle.arenaId } : {}),
      ...((ladder || arena || clubBattle || sameLeague || sameStage) && live?.canChangeNum != null ? { canChangeNum: live.canChangeNum } : {}),
      id: attTeamObj.id, formationEffect: attTeamObj.formationEffect, formationName: attTeamObj.formationName,
      members: attTeamObj.members, isSelf: attTeamObj.isSelf, coachs: attTeamObj.coachs,
      controlRate: possession2.controlRate, buff: attTeamObj.buff,
      attTeam: attTeamObj, defTeam: defTeamObj,
      attTurn: attTurnCount2, defTurn: defTurnCount2,
      // 441ec2bc:398 自动换人只发送赛前类型，临时布阵不开放这个会写默认阵容的按钮。
      attType: currentAttType, isAttack: true, myFormationList: formationList, formationId: myFid, myCoachs: coachData2.myCoachs, formationOpen: { canAuto: formationType === 4 ? 0 : 1, canAnalyze: 1, canChange: 1, canTip: 1, canCoach: 1 },
      recordInfos: recordInfos, gameState: 1, cd: 30,
      teamData: { attTeam: attTeamObj, defTeam: defTeamObj },
    }};
  }

  if (action === 'formation@changeMember') {
    if (Number(pickOne(q,params,'formationType',0)) === 8) {
      const [p] = await db_get('players',{userId});
      const form = pickOne(q,params,'formationStr',2);
      const valid = p && form && await require('./activity-power').challengeLineup(userId,
        pickOne(q,params,'args',1),p,await db_get('members',{userId}),Number(p.formationId)||1,form);
      return valid ? {state:1,data:{state:1,affectTactics:0}} : {state:0,data:{msg:'请核对挑战关卡、阵容及好友援将租期'}};
    }
    if (Number(pickOne(q,params,'formationType',0)) === 12) {
      const [p] = await db_get('players',{userId});
      return presets.saveByPosition(p,userId,presets.scope(pickOne(q,params,'args',1)),
        pickOne(q,params,'formationStr',2),await db_get('members',{userId}));
    }
    const formationStr = (q && q.formationStr) || params[2] || '';
    const parsed = formationStr.split(',').filter(Boolean).map(seg => {
      const parts = seg.split('|');
      return { id: parseInt(parts[0]), x: parseInt(parts[1]), y: parseInt(parts[2]) };
    }).filter(p => p.id && p.id !== 0);
    console.log('[CHANGE_MEMBER] formationStr=' + formationStr + ' parsed=' + JSON.stringify(parsed));

    // 保存阵容到 DB：将 formationStr 的球员分配映射到阵型模板位置
    const rows2 = await db_get('players', { userId });
    const playerData = rows2[0] || {};
    // 预设阵容：带 order 时优先用该预设槽保存的阵型
    const _preOrder = parseInt(q.order) || parseInt(q.param4) || 0;
    const _preList = Array.isArray(playerData.preFormations) ? playerData.preFormations : [];
    const _pre = _preOrder > 0 ? _preList.find(function (x) { return Number(x.order) === _preOrder; }) : null;
    // 新手教程默认 4-2-2-2；玩家显式换过阵型后以玩家选择为准
    const myFid = playerCurrentFormationId(playerData, _pre);
    const tpl = getFormationById(myFid);

    if (parsed.length === 0) {
      // 空阵型 → 清除保存的阵容
      await db_update('players', { userId }, { formationMembers: [] });
    } else {
      // 合并客户端发来的球员与已保存的阵容
      // 客户端 saveFormation 只发 id!=0 的球员（变更过的），其余位置保留原阵容
      const existing = formationSlots(playerData.formationMembers);
      // 按 x*100+y 匹配模板位置
      const assigned = new Array(11).fill(null);
      const usedSlots = new Set();
      // 先用已保存的阵容填充
      for (let i = 0; i < Math.min(existing.length, 11); i++) {
        if (existing[i] && existing[i].memberId) {
          assigned[i] = { memberId: existing[i].memberId };
        }
      }
      // 再用客户端发来的球员覆盖（按最近距离匹配模板位置）
      for (const p of parsed) {
        const pKey = p.x * 100 + p.y;
        let bestIdx = -1, bestDist = Infinity;
        for (let i = 0; i < 11; i++) {
          if (usedSlots.has(i)) continue;
          const sKey = tpl[i].x * 100 + tpl[i].line;
          const dist = Math.abs(pKey - sKey);
          if (dist < bestDist) { bestDist = dist; bestIdx = i; }
        }
        if (bestIdx >= 0) {
          assigned[bestIdx] = { memberId: p.id, x: p.x, y: p.y };
          usedSlots.add(bestIdx);
        }
      }
      // 惯用脚校验（仅日志警告，不拒绝）
      const allMembers = await db_get('members', { userId });
      const memberMap = {};
      allMembers.forEach(m => { memberMap[m.memberId] = m; });
      assigned.forEach(function(a, i) {
        if (!a) return;
        const m = memberMap[a.memberId];
        if (m && !canPlayPosition(m.foot || 'R', a.x || tpl[i].x)) {
          console.log('[CHANGE_MEMBER] WARN: ' + m.name + '(id=' + a.memberId + ', foot=' + m.foot + ') 不能打 x=' + (a.x || tpl[i].x) + ' 的位置');
        }
      });
      // 保存（允许部分位置为空）
      const toSave = assigned.map(a => a ? { memberId: a.memberId } : { memberId: 0 });
      await db_update('players', { userId }, { formationMembers: toSave });
      console.log('[CHANGE_MEMBER] saved formationMembers=' + JSON.stringify(toSave.map(a => a.memberId)));
    }

    return { state: 1, data: { state: 1, affectTactics: 0 } };
  }
  if (action === 'formation@leaveGame') return { state: 1, data: { state: 1 } };
  if (action === 'formation@tip') return { state: 1, data: { formation: [[],[],[],[],[],[],[],[],[],[],[]] } };
  // 注意：这里曾有一组 formation@getPreFormationList / updatePreformation /
  // getPreformationInfo / deletPreformation 的**重复定义**（本文件 471-536 已实现，
  // 先 return 的是上面那组，这组永远执行不到，却容易在改动时把两处改岔）。
  // 2026-10-31 删除死代码，预设阵型统一在文件上半部分实现。
  // === 预设阵型状态 ===
  if (action === 'formation@getPreFormationState') {
    const rows2 = await db_get('players', { userId });
    const playerData = rows2[0] || {};
    const preFormations = playerData.preFormations || [];
    const stateObj = {};
    preFormations.forEach(function(pf) {
      if (pf && pf.formationId) {
        stateObj[pf.formationId] = { members: pf.members || [], order: pf.order || 0, skillCoachId: pf.skillCoachId || 0 };
      }
    });
    return { state: 1, data: { state: 1, preFormationState: stateObj } };
  }

  if (action === 'formation@useTactics') return { state: 1, data: { state: 1, applied: false } };

  // === 替补球员列表 ===
  if (action === 'formation@getSubMembers') {
    await ensureMemberDB();
    const _tpl = (getMemberDB() && getMemberDB().memberById) || null;
    // 过滤没有模板的遗留成员行（否则渲染成空金框）
    const rows = (await db_get('members', { userId })).filter(m => !_tpl || _tpl[m.memberId]);
    const rows2 = await db_get('players', { userId });
    const playerData = rows2[0] || {};
    const step = (playerData.guideStep || 't1').split('|')[0];
    // 预设阵容：带 order 时优先用该预设槽保存的阵型
    const _preOrder = parseInt(q.order) || 0;
    const _preList = Array.isArray(playerData.preFormations) ? playerData.preFormations : [];
    const _pre = _preOrder > 0 ? _preList.find(function (x) { return Number(x.order) === _preOrder; }) : null;
    // 新手教程默认 4-2-2-2；玩家显式换过阵型后以玩家选择为准
    const presetMode = Number(pickOne(q,params,'formationType',0)) === 12;
    const ref = presetMode ? presets.scope(pickOne(q,params,'args',1)) : null;
    if (presetMode && !ref) return { state: 0, data: { msg: '预设位置无效' } };
    const myFid = ref?.formationId || playerCurrentFormationId(playerData, _pre);
    const slotList = ref ? presets.slots(playerData,ref,userId) ?? playerData.formationMembers : playerData.formationMembers;
    const signed = rows.filter(m => m.isSigned);
    const inMatch = Number(pickOne(q, params, 'formationType', 0)) === 4;
    const temporary = inMatch && liveFormationBase(getMS(userId), pickOne(q, params, 'args', 1));
    if (inMatch && !temporary?.opening) return { state: 0, data: { msg: '本场阵容不可用' } };
    const assist = Number(pickOne(q,params,'formationType',0)) === 8 &&
      await require('./activity-power').challengeLineup(userId,pickOne(q,params,'args',1),playerData,rows,myFid);
    if (assist) signed.push(...assist.helpers);
    const full11 = inMatch ? temporary.players : assist?.full11 || startersForStage(step, signed, myFid, { ...playerData, formationMembers: slotList },
      Number(pickOne(q, params, 'formationType', 0)), pickOne(q, params, 'args', 1));
    const starterIds = new Set(full11.map(p => String(p.memberId)));
    // 替补 = 已签约但不在首发11人中的球员
    let subs = require('../game-data').withLegendSkills(
      signed.filter(m => !starterIds.has(String(m.memberId))), playerData.legendEquips, temporary?.frozenGear);
    if (temporary?.pvpId) subs = subs.map(ladderReserve).filter(Boolean);
    // 客户端传来的目标位置 line 和 x（Actions.fightSubMembers：formationType&args&line&x）
    const targetLine = pickInt(q, params, 'line', 2, -1);
    const targetX = pickInt(q, params, 'x', 3, -1);
    // 预览换上该替补后的阵容。被换下的搭档不应使羁绊亮星。
    const retained = full11.filter(p => !(Number(p.line) === targetLine && formationXToCol(p.x) === targetX));
    const previewFid = inMatch ? getMS(userId)._matchTeams.formationId : myFid;
    // 关键：客户端 sortSubstitutionPlayer（441ec2bc:687）只按 subAttributeValue 降序排，
    // 不会按位置过滤。服务端把全队替补一股脑下发，客户端就按能力全局排 ——
    // 点前锋时先看到的是能力最高的中场/后卫（用户报的「先显示其他位置的球员」）。
    // 所以这里直接在服务端按目标线路过滤，只下发同位置替补。
    if (targetLine >= 0 && targetLine <= 4) {
      subs = subs.filter(m => {
        const ml = Number(m.line);
        if (Number.isFinite(ml) && ml >= 0 && ml <= 4) return ml === targetLine;
        const pn = (m.posName || m.position || '').toUpperCase();
        const lineByPos = { GK: 0, DF: 1, CM: 2, MF: 2, AM: 3, FW: 4 };
        return lineByPos[pn] === targetLine;
      });
    }
    // 能力统一用 buildMatchMember 计算（members 行里的 ability 是旧值，不能拿来排序/展示）
    const subRows = subs.map(function(s) {
      const m = buildMatchMember(s, [...retained, s], previewFid);
      return { s: s, m: m, ability: m.ability || 0 };
    });
    // 排序：能力降序，平手按 memberId 升序（保证每次点开顺序固定）
    subRows.sort(function(a, b) {
      if (b.ability !== a.ability) return b.ability - a.ability;
      if (temporary?.pvpId) return 0; // 天梯平手沿用原名单，和自动替换一致
      return String(a.s.memberId) < String(b.s.memberId) ? -1 : 1;
    });

    const subMembers = subRows.map(function(row, i) {
      const s = row.s;
      const m = row.m;
      const subVal = row.ability;
      // 与首发成员结构完全对齐，确保客户端 updateData 正确映射所有字段
      // 补充 PlayerItem.setupPlayer 直接读取的字段（非 updateData 白名单）
      return Object.assign({}, m, {
        id: m.memberId, clothes: String((i % 6) + 1),
        isSelf: true, open: true, isOpen: true, state: 0,
        helpMember: !!s.helpMember, ability: subVal,
        // subAttributeValue 是客户端替补列表的排序键 + 卡片上显示的能力值，
        // 必须是计算后的真实能力，不能留旧值/空值（否则列表出现 nil）
        subAttributeValue: subVal,
        subData: '1|' + subVal,
        needMember: retained.some(p => String(p.memberId) === String(m.needMember)) ? m.needMember : 0, teamSkillOpen: false,
        enemyLine: 0, yellowCard: temporary?.yellowCards?.[m.memberId] || 0, specialMember: 0,
        shirtNumber: m.clothNum || 0,
        skillName: m.numSkillName || '',
        numSkillName: m.numSkillName || '',
        // 客户端 setupPlayer 判断 isSuperSubMember 是 Lua 真值判断：0 也是 true！
        // 传 0 会走 `setString(string.format("(%s)", superSubMemberName))`，
        // superSubMemberName 为 nil → 卡上名字下方显示 "nil"。必须传 false。
        isSuperSubMember: false,
        superSubMemberName: '',
        skillNumberOpen: m.numSkillOpen || false,
        isSkillOpen: m.numSkillOpen || false,
        // 客户端 PlayerItem.isRightFoot()/isRightLine() 读这两个字段；缺失会让换人卡显示警告
        rightFoot: m.rightFoot !== undefined ? m.rightFoot : true,
        rightLine: m.rightLine !== undefined ? m.rightLine : true,
        // 左右脚/身高等展示字段（部分面板会读，缺失会显示 nil）
        foot: s.foot || 'R', height: s.height || 175,
        posName: m.posName || 'FW',
        position: m.position || m.posName || 'FW',
      });
    });
    // 替补球员也需要 recordInfos，构建后一起返回
    const subRecordInfos = {};
    subMembers.forEach(function(m) {
      subRecordInfos[String(m.memberId || m.id)] = {
        hp: m.hp || 100, maxhp: m.maxhp || 100,
        canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0,
      };
    });
    console.log('[getSubMembers] userId=' + userId + ' 总人数=' + rows.length + ' 已签=' + signed.length + ' 首发=' + full11.length + ' 替补=' + subMembers.length);
    return { state: 1, data: { subMember: subMembers, canChangeNum: inMatch ? temporary.remaining : 3, recordInfos: { att: subRecordInfos } } };
  }

  // === 自动换人 ===
  // 客户端「换人」按钮 → formation@autoChange（43727e35:326 onChangePlayerClick → controler:autoChange）。
  if (action === 'formation@autoChange') {
    const rows = await db_get('members', { userId });
    const rows2 = await db_get('players', { userId });
    const playerData = rows2[0] || {};
    const step = (playerData.guideStep || 't1').split('|')[0];
    // 预设阵容：带 order 时优先用该预设槽保存的阵型
    const _preOrder = parseInt(q.order) || parseInt(q.param4) || 0;
    const _preList = Array.isArray(playerData.preFormations) ? playerData.preFormations : [];
    const _pre = _preOrder > 0 ? _preList.find(function (x) { return Number(x.order) === _preOrder; }) : null;
    // 新手教程默认 4-2-2-2；玩家显式换过阵型后以玩家选择为准
    const presetMode = Number(pickOne(q,params,'formationType',0)) === 12;
    const ref = presetMode ? presets.scope(pickOne(q,params,'args',1)) : null;
    if (presetMode && !ref) return { state: 0, data: { msg: '预设位置无效' } };
    const myFid = ref?.formationId || playerCurrentFormationId(playerData, _pre);
    const slotList = ref ? presets.slots(playerData,ref,userId) ?? playerData.formationMembers : playerData.formationMembers;
    const signed = rows.filter(m => m.isSigned);
    const full11 = getFull11Players(step, signed, myFid, slotList, playerData.legendEquips);
    const tpl = getFormationById(myFid);

    // 分线先选人再排位。错位首发不能压住本职替补，缺人时也不能抢走其他线的唯一人选。
    const current = full11.map(m => String(m.memberId || ''));
    const pool = new Map();
    for (const m of signed) {
      const id = String(m.memberId || '');
      if (!id || id === '0' || pool.has(id)) continue;
      // 尚未确定搭档，先按个人属性和所选阵型比较，避免上一套阵容左右本次排名。
      const bm = buildMatchMember(m, [], myFid);
      pool.set(id, { id, line: Number(bm.line), foot: bm.foot, ability: bm.ability || 0 });
    }
    const ranked = [...pool.values()].sort((a,b) => b.ability - a.ability ||
      Number(current.includes(b.id)) - Number(current.includes(a.id)) || Number(a.id) - Number(b.id));
    const newFormation = tpl.map(() => ({ memberId: '' }));
    const used = new Set();
    function place(i, p) {
      if (!p) return;
      used.add(p.id);
      newFormation[i].memberId = p.id;
    }
    for (const line of [0,1,2,3,4]) {
      const slots = tpl.map((_, i) => i).filter(i => Number(tpl[i].line) === line);
      const starters = ranked.filter(p => p.line === line).slice(0, slots.length);
      // 边路先配惯用脚。双脚球员可补两侧，相同条件沿用原位。
      slots.sort((i,j) => Math.abs(tpl[j].x - 17) - Math.abs(tpl[i].x - 17));
      for (const i of slots) {
        const x = formationXToCol(tpl[i].x);
        const available = starters.filter(p => !used.has(p.id));
        const fit = available.filter(p => canPlayPosition(p.foot, x));
        const single = fit.filter(p => p.foot === 'L' || p.foot === 'R');
        const options = (x < 10 || x > 24) && single.length ? single : fit.length ? fit : available;
        place(i, options.find(p => p.id === current[i]) || options[0]);
      }
    }
    const spare = ranked.filter(p => !used.has(p.id)).sort((a,b) => Number(a.line === 0) - Number(b.line === 0));
    for (const [i, slot] of newFormation.entries()) {
      if (!slot.memberId) place(i, spare.shift());
    }

    if (ref) return presets.saveRoster(playerData,userId,ref,newFormation,rows);
    // 保存条件：和已存阵容不一致就保存（包括原来槽位是 0/空、被去重清空过的情况）。
    const storedIds = formationSlots(playerData.formationMembers)
      .map(function(x) { return String((x && x.memberId) || ''); });
    const savedIds = newFormation.map(function(x) { return String(x.memberId || ''); });
    const differs = storedIds.length !== savedIds.length ||
      savedIds.some(function(id, i) { return storedIds[i] !== id; });
    if (differs) {
      await db_update('players', { userId }, { formationMembers: newFormation });
      console.log('[AUTO_CHANGE] saved');
    } else {
      console.log('[AUTO_CHANGE] already optimal, no change');
    }
    return { state: 1, data: { state: 1 } };
  }

  // === 更换主教练 ===
  if (action === 'formation@changeMainCoach') {
    const coachId = parseInt(q.coachId) || parseInt(params[2]) || 0;
    if (coachId > 0) {
      await db_update('players', { userId }, { mainCoachId: coachId });
    }
    return { state: 1, data: { state: 1 } };
  }

  // === 黄牌自动换人 ===
  if (action === 'formation@autoChangeYellowCard') {
    // 旧三参包没有本地牌数，沿用确认，不替换其他玩法。
    const noChange = {state:1,data:{state:1,changed:0}};
    if ([q.yellowCardInfo,q.param4,params[3]].every(v=>v===undefined || v==='')) return noChange;
    const field = (name,i) => {
      const vs = [q[name],q['param'+(i+1)],params[i]].filter(v=>v!==undefined);
      if (vs.length && vs.every(v=>(typeof v==='string' || Number.isSafeInteger(v)) &&
          String(v)===String(vs[0]))) return String(vs[0]);
    };
    const st = getMS(userId);
    const args = field('args',2);
    const invalid = {state:0,data:{msg:'请核对本场天梯和黄牌记录'}};
    if (field('formationType',0)!=='4' || field('gameState',1)!=='2' ||
        !args?.startsWith('pvp_') || !ladderFormationBase(st,args)) return invalid;
    const rows = await db_get('members',{userId});
    const [owner] = await db_get('players',{userId});
    if (st!==getMS(userId)) return invalid;
    const changed = replaceLadderYellow(st,args,field('yellowCardInfo',3),rows,owner?.legendEquips);
    return changed==null ? invalid : {state:1,data:{state:1,changed}};
  }

  // === 跨服联赛阵型教练查询 ===
  if (action === 'formation@getKfForamtionCoach') {
    const targetId = String(parseInt(q.targetId) || parseInt(params[0]) || userId);
    console.log('[FORMATION] getKfForamtionCoach targetId=' + targetId + ' type=' + params[1] + ' coachId=' + params[2]);
    const coachData = await getCoachDataForMatch(targetId);
    return { state: 1, data: { coachs: coachData.coachs, myCoachs: coachData.myCoachs } };
  }

  // === 保存预设阵型球员分配 ===
  if (action === 'formation@savePreFormationMember') {
    console.log('[FORMATION] savePreFormationMember formationType=' + params[0] + ' args=' + params[1] + ' gameState=' + params[2]);
    return { state: 1, data: { state: 1 } };
  }

  // === 副本 ===
  if (action === 'power@getPlayerPowerInfo') {
    let pid = parseInt(q.powerId) || parseInt(params[0]) || 1;
    if (pid === 0) pid = 1;
    const totalChapters = Object.keys(chapters).length;
    const ch = chapters[pid] || { name: "第" + pid + "章", pic: "china" };
    const p = (await db_get('players', { userId }))[0];
    const gateRows = pid === 2 && Number(p?.level) === 1 ? await db_get('instance_progress', { userId }) : null;
    const progress = gateRows ? gateRows.filter(row => row.powerId === pid)
      : await db_get('instance_progress', { userId, powerId: pid });
    const progressMap = {};
    for (const pr of progress) progressMap[pr.armyId] = pr;
    let totalStar = 0;
    const armyList = [];
    for (let i = 1; i <= 9; i++) {
      const aid = pid * 1000 + i;
      const pr = progressMap[aid];
      const cleared = stageCleared(pr);
      const star = cleared ? (Number(pr.star) || 0) : 0;
      totalStar += star;
      const stage = await personalGate(userId, p, _stagesData.find(s => s.powerId === pid && s.armyId === aid), gateRows);
      const locked = !!stageLevelError(p, stage);
      armyList.push({
        currAttack: locked && i === 1,
        // 客户端把 id 当 armyId 传给 Prepare/Match。教程 GuideData 的口径是混合的：
        //   1-x（t6/t9/t17）用关内序号 1..3；2-x（t19/t22/t23_2）用 2003/2009 这种完整 id。
        // 所以只对 powerId=1 下发 raw 序号，其它章节保持 powerId*1000+i。
        id: (pid === 1) ? i : aid,
        armyId: (pid === 1) ? i : aid,
        attackState: locked ? 0 : 1,
        clothes: String(Math.min(i, 6)),
        openLv: stage ? stage.openLv : Math.max(1, ((pid - 1) * 10 + i) - 5),
        attacked: !!cleared,
        star: star,
        stageNum: stage ? stage.stageNum : i,
      });
    }
    const reward = await chapterReward(userId, pid, p, progress);
    return { state: 1, data: {
      id: pid, name: ch.name, pic: ch.pic,
      currPowerIndex: pid, powerSize: totalChapters,
      nextPower: pid < totalChapters ? pid + 1 : 0, previousPower: pid > 1 ? pid - 1 : 0,
      state: reward.state, star: totalStar, maxStar: 27,
      powerdrop: reward.drop,
      armyList, canGetFullReward: reward.state === 1 ? 1 : 0
    }};
  }

  if (action === 'power@getPlayerPowerArmyInfo') {
    const aid_raw = parseInt(q.armyId) || parseInt(params[1]) || parseInt(params[0]) || 1;
    const pid = parseInt(q.powerId) || parseInt(params[0]) || 1;
    const aid = (aid_raw < 100) ? (pid * 1000 + aid_raw) : aid_raw;
    const stageRows = await db_get('instance_stages', { powerId: pid, armyId: aid });
    const stage = stageRows[0] || {};
    const progress = await db_get('instance_progress', { userId });
    const p = progress.find(row => row.powerId === pid && row.armyId === aid);
    // stormCost10 = 强攻x10 的**总**钻耗（×8 量纲；2026-10-31 修：原 40 是单次折后量纲）
    const defAtt = { freeStormTimes: 0, maxStorm: 10, storm: 0, quickAtt: 0, maxQuickAtt: 99, quickCost: 0, quickCost10: 0, stormCost: 50, stormCost10: 400, stormCut: 0, stormCutNum: 0 };
    const attState = typeof stage.attState === 'string' ? JSON.parse(stage.attState) : (stage.attState || defAtt);
    const choice = gearChoice(pid, q, params, 3);
    if (choice < 0) return { state: 0, data: { msg: '该关副材料选择无效' } };
    const stageDrops = campaignItems(stage, choice);
    const _pRowArmy = (await db_get('players', { userId }))[0] || {};
    const gate = await personalGate(userId, _pRowArmy, stage, progress);
    const rawDrops = personalDrops(stageDrops?.length ? stageDrops : [
      { name: "金币", num: stage.goldReward || 300, type: 1, pic: "res_icon_1.png", quality: 1, dropRate: 1 }
    ], !!stage.armyId);
    // 「已获得」计数（2026-10-31 问题2）：背包 ∪ 已穿戴 的装备 id 集合
    const _ownIds = new Set();
    const _bagArmy = inventoryCopy(_pRowArmy.equipBag) || {};
    try {
      for (const [k, v] of Object.entries(_bagArmy)) {
        if (v && !isEquipPieceEntry(v) && stageCount(v.num ?? 1) > 0) _ownIds.add(Number(k));
      }
      const _mRowsArmy = await db_get('members', { userId });
      for (const mr of _mRowsArmy) {
        let _me = {};
        try { _me = typeof mr.equip === 'string' ? JSON.parse(mr.equip || '{}') : (mr.equip || {}); } catch (e) { _me = {}; }
        for (const v of Object.values(_me)) { if (v && v.id) _ownIds.add(Number(v.id)); }
      }
    } catch (e) { /* 计数失败不阻塞掉落面板 */ }
    const drops = enrichDropItems(rawDrops, _ownIds, _bagArmy);
    const { teamName: opponentName, recommendPower } = generateOpponent(pid, aid, stage, true);
    const daily = dailyAttacks(p, stage);
    if (!daily) return { state: 0, data: { msg: '请核对关卡次数' } };
    const usedStorm = stageCount(_pRowArmy.vip) > 0 ? teamStormUsed(progress, daily.attackDay) : -1;
    const attStateOut = attackQuote(attState, daily, usedStorm);
    return { state: 1, data: {
      id: (pid === 1) ? (aid % 1000) : aid,
      armyId: (pid === 1) ? (aid % 1000) : aid, powerId: pid,
      gearChoice: choice, canSwitchGear: selectableMaterial(pid),
      name: opponentName,
      description: stage.description || '',
      opponentTeamName: stage.opponentName || '对手球队',
      stageName: stage.stageName || '', stageNum: stage.stageNum || 0,
      cost: gate.cost || 5, star: p ? p.star : 0, leftNum: daily.leftNum,
      fightState: stageCleared(p) ? 2 : 1, attState: attStateOut, drops: drops, drop: drops,
      banSkills: typeof gate.banSkills === 'string' ? JSON.parse(gate.banSkills) : (gate.banSkills || {}), quickAttCD: stage.quickAttCD || 0,
      recommendPower,
      openLv: gate.openLv || 1,
      enemyQuality: stage.enemyQuality || 1, enemyStar: stage.enemyStar || 0, enemyScale: stage.enemyScale || 1,
      goldReward: stage.goldReward || 0, expReward: stage.armyId ? PERSONAL_WIN_XP : 0,
      clothes: stage.clothes || '',
      starDrop: stage.starDrop || null, itemRewards: stage.itemRewards || [],
      // freeQuickAtt 是 VIP「免费快攻」特权标记，本服没有这项特权 → 不下发。
      // 注意 Lua 里 **0 也是真值**，旧实现回 `0` 会被客户端 `if not freeQuickAtt` 判成
      // 「有免费特权」，快攻面板永远显示「免费」而不显示钻石价（2026-11-01 问题1 的同类坑）。
      quickAttTimes: attStateOut.quickAtt, quickAttCost: attState.quickCost || 0,
      freeStormTimes: attStateOut.freeStormTimes, stormTimes: attStateOut.storm,
      stormCost: attStateOut.stormCost, stormCost10: attStateOut.stormCost10,
      attType: stageMatchMode(stage, 1),
      // 队徽 token（2026-10-31 问题13/14）：对手徽章走 stageBadgeToken（同一关卡
      // 详情/备战/开战三处同徽），自己用 playerBadge。原来 defpic 默认 '0'/裸值，
      // 备战和开战又各自 re-hash → 三处不一致或全默认。
      attpic: playerBadge(_pRowArmy.badge, userId), defpic: stageBadgeToken(pid, aid),
      fightReportId: p ? (p.fightReportId || '') : '', formationReportId: p ? (p.formationReportId || '') : '',
      hasReport: !!(p && p.fightReportId),
      reportPlayerName: p ? (p.bestPlayerName || '') : '', reportTeam: p ? (p.bestTeam || '') : '',
      bestScore: p ? (p.bestScore || 0) : 0,
      bestPlayerName: p ? (p.bestPlayerName || '') : '',
      bestTeam: p ? (p.bestTeam || '') : '',
      noMoreTimes: attStateOut.quickAtt === 0,
      armyState: 0, clubArmyState: 0, // 个人、公会共用这张关卡表，两个方向的原包字段不同。
    }};
  }

  if (action === 'power@enterArmy') {
    const aid_raw = parseInt(q.armyId) || parseInt(params[1]) || parseInt(params[0]) || 1;
    const pid = parseInt(q.powerId) || parseInt(params[0]) || 1;
    const aid = (aid_raw < 100) ? (pid * 1000 + aid_raw) : aid_raw;
    const choice = gearChoice(pid, q, params, 4);
    if (choice < 0) return { state: 0, data: { msg: '该关副材料选择无效' } };
    const stageRows = await db_get('instance_stages', { powerId: pid, armyId: aid });
    const stage = stageRows[0];
    const rows2 = await db_get('players', { userId });
    const error = stageEnergyError(rows2[0], await personalGate(userId, rows2[0], stage));
    if (error) return { state: 0, data: { msg: error } };
    const rows = await db_get('members', { userId });
    const playerStep = ((rows2[0] && rows2[0].guideStep) || 't1').split('|')[0];
    // 新手教程双方都用 4-2-2-2（用户口径 2026-10-31）；玩家显式换过则用玩家的
    const _tutFidEA = (isTutorialGuideStep(rows2[0] && rows2[0].guideStep) && !(rows2[0] && rows2[0].formationChanged))
      ? TUTORIAL_FORMATION_ID : 0;
    const playerFormationId = _tutFidEA || Number(rows2[0]?.formationId) || 1;
    const full11 = startersForStage(playerStep, rows.filter(m => m.isSigned), playerFormationId, rows2[0], 1, pid + ';' + aid);
    const playerFORM = getFormationById(playerFormationId);
    const validation = validateFormationLines(full11, playerFORM);
    if (!validation.ok) return { state: 0, data: { msg: '无法进入比赛：' + validation.reason } };
    const formPos = assignFormationPositions(playerFORM);
    const playerTeam = full11.map((s, i) => buildEngineMember(Object.assign({}, s, { posName: formPos[i] }), full11, undefined, personalRule(stage)?.banned));
    const matchId = "match_" + userId + "_" + pid + "_" + aid + "_" + Date.now();

    const attMembers = playerTeam.map((p, i) => {
      const r = {
        ...p,
        id: p.memberId, clothes: String((i % 6) + 1),
        y: formationLineToRow(p.line), resistX: p.x,
        isOpen: true, isInMatch: true, isSelf: true, openLv: 1,
        celebrate: '',
      };
      // 删 lineInfo：客户端 resetPlayersInfo 会用 lineInfo.x 覆盖镜像后的位置（坐标彻查 §8.C2.4）
      delete r.lineInfo;
      return r;
    });

    // 开赛前校验：首发必须满 11 人（getFull11Players 现在会跨线借人，正常不会缺；
    // 全队签约人数都不够 11 时才走到这里）。不给客户端发 id=0 的空位，也不让空位进场。
    const validAtt = attMembers.filter(function(m){ return m.id && m.id !== 0; });
    if (validAtt.length < 11) {
      console.log('[ENTER_ARMY] 首发不足 11 人 user=' + userId + ' valid=' + validAtt.length);
      return { state: 0, data: { msg: '首发阵容不足 11 人，请先到「球队」补满阵容再挑战' } };
    }

    const npcFORM = null; // 问题3：不强制 5-3-1-1 槽位，buildStageOpponentMembers 按关卡选阵型
    const npcPosArr = null; // 位置名由 buildStageOpponentMembers 内部按阵型分配
    // 对手阵容统一由关卡配置生成（与备战页 formation@getFormation 完全同一套）
    // 新手教程：对手也用 4-2-2-2（用户口径 2026-10-31）
    const _defRaw = buildStageOpponentMembers(Object.assign({}, stage, _tutFidEA ? { forceFormation: _tutFidEA } : {}), npcFORM, 0, true);
    // 阵型元信息挂在返回数组上；.map() 的新数组会丢属性，先取出来（问题3）
    const _defFormId = _defRaw.formationId || NPC_FORMATION_ID;
    const _defFormName = _defRaw.formationName || '5-3-1-1';
    const _defFormEffect = _defRaw.formationEffect || '5-3-1-1';
    const defMembers = _defRaw
      .map(function(m) { return Object.assign({}, m, { celebrate: '' }); });
    // 盯防配对（坐标彻查 §8.C2.3）：双向 assignMarking，markX/resistX=盯防对象 x、
    // markY/enemyLine=盯防对象 line（旧值 markX=自己x、enemyLine=0 → 布阵盯防连线乱飞）。
    assignMarking(attMembers, defMembers);
    assignMarking(defMembers, attMembers);

    // 新手教程 1-1/1-2/1-3：按玩家队伍均能力 85%/92%/100% 缩放对手，
    // 否则关卡表 Q1 对手（456）反而比新手 13 人（300 左右）强，1-1 直接判负。
    // 与 createPowerMatch / buildPE 的 tutorialRatio 同一口径。
    const _aidNo = aid % 1000;
    // 教程对手 = 我方初始球员属性 × 0.6（用户口径 2026-10-31）。
    // 2026-10-30 曾整体关闭（当时 ability 口径偏高，85% 被算成 x3 反把对手做强）；
    // 现在双方 ability 都来自同一套 calcAbility 口径，可以直接按比例缩放。
    const _tutRatio = _tutFidEA ? TUTORIAL_OPPONENT_RATIO : 0;
    if (_tutRatio > 0 && attMembers.length && defMembers.length) {
      const _attAvg = attMembers.reduce((s, m) => s + (m.ability || 0), 0) / attMembers.length;
      const _defAvg = defMembers.reduce((s, m) => s + (m.ability || 0), 0) / defMembers.length;
      if (_attAvg > 0 && _defAvg > 0) {
        const _k = Math.max(0.05, Math.min(5, (_attAvg * _tutRatio) / _defAvg));
        const _keys = ['hp', 'att', 'def', 'keep', 'kick', 'intercept', 'endure', 'pass', 'resist'];
        for (const m of defMembers) {
          for (const k of _keys) m[k] = Math.round((Number(m[k]) || 0) * _k);
          m.ability = Math.round((m.ability || 0) * _k);
        }
        console.log('[ENTER_ARMY] tutorial opponent scaled x' + _k.toFixed(2) + ' avg=' + Math.round(_defAvg * _k));
      }
    }

    const mode = stageMatchMode(stage, 1);
    console.log('[ENTER_ARMY] pid=' + pid + ' aid=' + aid + ' mode=' + mode + ' att=' + attMembers.length + ' def=' + defMembers.length);
    // 动态控球率
    const coachData = await getCoachDataForMatch(userId);
    applyCoachClubBonus(attMembers, coachData.clubBonus);
    applyCoachAttrToMembers(attMembers, coachData.coachs, coachData.guildTech);
    const possession = calcPossession(attMembers, defMembers);
    const totalTime = 180;
    const turnsArr = generateMatchTurns(possession.controlRate, mode);
    // 存入 match state 供 startRound/doUpdate/halfTime 使用
    // 新比赛重置 state（否则上一场的比分/回合/帧缓存会带进来）
    const ms = resetMS(userId);
    ms.tutorialRatio = _tutRatio;
    setMatchContext(userId, 'pve', { pveArmy: { powerId: pid, armyId: aid, ...(choice ? { gearChoice: 1 } : {}) } });
    // powerId/armyId 存档供 reEnterMatch 响应顶层回带（教程钩子 doGuide_* 判 match.powerId/armyId；
    // armyId 口径同响应体：powerId==1 时关内序号、否则全码）
    ms.powerId = pid; ms.armyId = (pid === 1) ? (aid % 1000) : aid;
    // 教程比赛的事件名单（buildRosterPE）靠 st._guideStep 判断「是否教程场、是否强制
    // 6420003 持球」。2026-11-01 实机：这里只设了 _tut 没设 _guideStep，buildRosterPE
    // 把教程 1-1 当成普通比赛 → 持球人变成普拉蒂尼、射门对决 panelInfo 挂在非 FW 球员上，
    // 客户端走 createMidForwardAnimInfo 不弹 ShootDuel，第一回合就「比赛卡死了」。
    ms._guideStep = playerStep;
    // 教程脚本开关（方案B）：副本入口 power@enterArmy 也必须开。
    // 2026-10-31 实测：教程比赛走的是 enterArmy（不是 match@createPowerMatch），
    // 而 _tut 只在 createPowerMatch 里设过 → 教程 1-1 的 st._tut 恒空，
    // 第一回合只发普通传球、射门对决(ShootDuel)不出、教学卡住。
    // tutScriptKind 的口径见 match.js（powerId/armyId/guideStep 三者都要匹配）。
    ms._tut = tutScriptKind(ms.powerId, ms.armyId, playerStep);
    ms.npcQ = stage.enemyQuality || 1; ms.mode = mode; ms._mode = mode; ms.totalTurns = turnsArr.length;
    ms.controlRate = possession.controlRate;
    const opponent = generateOpponent(pid, aid, stage, true);
    const playerTeamName = (rows2[0] && rows2[0].name) || '本地球队';
    const opponentTeamName = opponent.teamName || '对手球队';
    const matchCheers = buildMatchCheers(await getCheerDataForMatch(userId));
    const pFormInfo = getFormationInfo(playerFormationId);
    // 敌方阵型元信息（generateOpponent → buildStageOpponentMembers 按关卡挂载，问题3）：
    // defTeam 的 formationId/Name/Effect 与实际站位一致，面板阵型图才对得上实战。
    const npcFid = _defFormId;
    const nFormInfo = { structure: _defFormEffect, name: _defFormName };
    // 队徽：实战 teamData 的 attTeam.badge/defTeam.badge 被 MatchController 直接
    // editorMgr:getBadge()（915a64b9:678-679/736-737），空串 → 通用 FC 徽章
    const _eaSelfBadge = playerBadge(rows2[0] && rows2[0].badge, userId);
    // 队徽统一口径（2026-10-31 问题14）：与关卡详情/备战同一 stageBadgeToken
    const _eaOppBadge = stageBadgeToken(pid, aid);
    const kits = matchKits(rows2[0]);
    const attTeamObj = { ...gearPossession(attMembers), coachSkill3Info: coachSkill3Info(attMembers, coachData.clubBonus), score: 0, name: playerTeamName, isSelf: true, teamName: playerTeamName, controlRate: possession.controlRate, canChangeNum: 3, badge: _eaSelfBadge, playerId: String(userId), member: attMembers, members: attMembers, coach: coachData.coachs, coachs: coachData.coachs, ...matchCheers.att, clothes: kits.home, formationId: playerFormationId, formationEffect: pFormInfo.structure, formationName: pFormInfo.name };
    const defTeamObj = { score: 0, name: opponentTeamName, isSelf: false, teamName: opponentTeamName, controlRate: 1 - possession.controlRate, canChangeNum: 0, badge: _eaOppBadge, playerId: '0', member: defMembers, members: defMembers, coach: [], coachs: [], ...matchCheers.def, clothes: kits.rival, formationId: npcFid, formationEffect: nFormInfo.structure, formationName: nFormInfo.name };
    // 915a64b9:755 普通比赛读顶层名额。沿用本地已有球队名额，训练和教程不开中场布阵。
    const canChangeNum = mode === 3 && !isTutorialGuideStep(playerStep) ? attTeamObj.canChangeNum : 0;
    // 本场名单存进 match state：半场重建 / 掉线重进 / 事件层都用同一批人（问题3）
    seedMatchRoster(ms, {
      formationBase: mode === 3 ? {
        players: full11, clubBonus: coachData.clubBonus, guildTech: coachData.guildTech,
        ...(canChangeNum ? { frozenGear: require('../game-data').matchLegendSkills(rows,rows2[0]?.legendEquips),
          opening: full11, limit: canChangeNum, remaining: canChangeNum } : {}),
      } : null,
      att: attMembers, def: defMembers,
      coaches: coachData.coachs, matchCheers,
      controlRate: possession.controlRate, mode: mode, turns: turnsArr,
      attName: playerTeamName, defName: opponentTeamName,
      attBadge: _eaSelfBadge, defBadge: _eaOppBadge,
      formationId: playerFormationId, defFormationId: npcFid,
      attFormationEffect: pFormInfo.structure, defFormationEffect: nFormInfo.structure,
    });
    const ballOwner = attMembers.length > 0 ? attMembers[0].id : 0;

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

    const attTurnCount = turnsArr.filter(function(t){return t.attSide===1;}).length;
    const defTurnCount = turnsArr.filter(function(t){return t.attSide===2;}).length;

    return { state: 1,
      data: {
        // 客户端 getGuideInfo()/教程判定用的是「关内序号」还是完整 id 见上方说明：
        // 1-x 用 1..9，2-x 用 2003 这种完整 id。
        matchId, uuid: String(userId), powerId: pid, armyId: (pid === 1) ? (aid % 1000) : aid,
        attTeam: attTeamObj, defTeam: defTeamObj, canChangeNum,
        attType: mode, isAttack: true, myFormationList: buildMyFormationList((rows2[0] && rows2[0].level) || 1, countMemberClubs(rows)), formationId: playerFormationId,
        myCoachs: coachData.myCoachs,
        totalTime: totalTime, guestRate: 1 - possession.controlRate, hostRate: possession.controlRate, controlRate: possession.controlRate, ballOwner,
        attTurn: attTurnCount, defTurn: defTurnCount, turns: turnsArr, targetId: String(userId),
        attCheerSkills: [], defCheerSkills: [],
        recordInfos, gameState: 1, cd: 30,
        formation: { formationId: playerFormationId, name: pFormInfo.name, structure: pFormInfo.structure, member: attMembers },
        teamData: {
          attTeam: { clothes: kits.home, name: playerTeamName, teamName: playerTeamName, formationId: playerFormationId, member: attMembers, members: attMembers, coach: coachData.coachs, coachs: coachData.coachs, ...matchCheers.att, formationEffect: pFormInfo.structure, formationName: pFormInfo.name },
          defTeam: { clothes: kits.rival, name: opponentTeamName, teamName: opponentTeamName, formationId: npcFid, member: defMembers, members: defMembers, coach: [], coachs: [], ...matchCheers.def, formationEffect: nFormInfo.structure, formationName: nFormInfo.name },
          attTurn: attTurnCount, defTurn: defTurnCount,
        },
        hostTeam: {
          attTeam: { clothes: kits.home, name: playerTeamName, teamName: playerTeamName, formationId: playerFormationId, member: attMembers, members: attMembers, coach: coachData.coachs, coachs: coachData.coachs, ...matchCheers.att, formationEffect: pFormInfo.structure, formationName: pFormInfo.name },
          defTeam: { clothes: kits.rival, name: opponentTeamName, teamName: opponentTeamName, formationId: npcFid, member: defMembers, members: defMembers, coach: [], coachs: [], ...matchCheers.def, formationEffect: nFormInfo.structure, formationName: nFormInfo.name },
          attTurn: attTurnCount, defTurn: defTurnCount,
        },
        guestTeam: { clothes: kits.rival, name: opponentTeamName, teamName: opponentTeamName, formationId: npcFid, member: defMembers, members: defMembers, coach: [], coachs: [], ...matchCheers.def, formationEffect: nFormInfo.structure, formationName: nFormInfo.name },
      }
    };
  }

  if (action === 'power@batchFight') {
    const request = attackRequest(q, params);
    if (!request) return { state: 0, data: { msg: '关卡或场次无效' } };
    const { powerId, armyId, num } = request;
    const choice = gearChoice(powerId, q, params, 4);
    if (choice < 0) return { state: 0, data: { msg: '该关副材料选择无效' } };
    const stageRows = await db_get('instance_stages', { powerId, armyId });
    const player = (await db_get('players', { userId }))[0];
    const stage = await personalGate(userId, player, stageRows[0]);
    const levelError = stageLevelError(player, stage);
    if (levelError) return { state: 0, data: { msg: levelError } };
    const progress = (await db_get('instance_progress', { userId, powerId, armyId }))[0] || {};
    if (!stageCleared(progress)) return { state: 0, data: { msg: '请先挑战成功再快攻' } };
    const daily = dailyAttacks(progress, stage);
    if (!daily || !Number.isSafeInteger(daily.quickAttUsed + num))
      return { state: 0, data: { msg: '请核对快攻次数' } };
    const p = await syncEnergy(userId);
    const energyCostPer = stage.cost || 5;
    // 体力 / 快攻次数必须真实消耗：之前两处校验都被注释掉，扫荡等于无限产出，
    // 成长曲线的资源预算完全失效（见 docs/progression-90day-design.md §2）。
    if ((p.energy || 0) < energyCostPer * num) return { state: 1, data: { state: 1, drop: null, tipType: 5 } };
    const attState = typeof stage.attState === 'string' ? JSON.parse(stage.attState) : (stage.attState || {});
    const maxQuick = attState.maxQuickAtt || 99;
    const usedQuick = daily.quickAttUsed;
    const quickDiamondCost = quickPrice(attState, Math.max(0, maxQuick - usedQuick), num);
    if (quickDiamondCost > 0 && (p.diam || 0) < quickDiamondCost) {
      return { state: 1, data: { state: 1, drop: null, tipType: 5, cost: quickDiamondCost } };
    }
    // InstanceBatchFightLayer 每轮渲染一个道具数组；equipPicList 分支只渲染整件图标。
    const allDrops = [];
    const bag = inventoryCopy(p.equipBag);
    if (!bag) return inventoryConflict();
    const supplyPatch = {};
    let totalGold = 0, totalExp = 0;
    for (let i = 0; i < num; i++) {
      const roundDrops = rollStageDrops(stage, true, 1.0, choice);
      const roundItems = [];
      for (const d of roundDrops) {
        if (d.type === 5 && d.id > 120000) {
          if (!grantStageEquipment(bag, d)) return inventoryConflict();
          roundItems.push({ ...d, num: 1 });
        } else if (d.type === 37 && d.id > 130000) {
          roundItems.push({ type: 37, num: 1, quality: d.quality || 1, name: d.name, pic: d.pic, id: d.id, intro: d.intro });
        } else {
          if (!grantStageSupply(d, p, bag, supplyPatch)) return supplyConflict();
          roundItems.push(d);
          if (d.type === 1) totalGold += d.num;
          if (d.type === 3) totalExp += d.num;
        }
      }
      allDrops.push(roundItems);
    }
    const energyFields = energyAfterCost(p, energyCostPer * num);
    const newLeftNum = Math.max(0, daily.leftNum - num);
    const _lv = applyTeamExp(p.level, p.exp, totalExp);
      await db_update('players', { userId }, { gold: (p.gold || 0) + totalGold, level: _lv.level, exp: _lv.exp, ...energyFields, diam: Math.max(0, (p.diam || 0) - quickDiamondCost), ...supplyPatch, equipBag: JSON.stringify(bag) });
    await db_upsert('instance_progress', { userId, powerId, armyId }, { ...daily, attacked: 1, quickAttUsed: usedQuick + num, leftNum: newLeftNum });
    const res = await getPlayerResources(userId);
    return { state: 1, data: { state: 1, drop: allDrops, leftNum: newLeftNum, quickLeftNum: Math.max(0, maxQuick - usedQuick - num), fightState: 2, tipType: 0, quickCost: quickDiamondCost, gold: res.gold, diam: res.diam, energy: res.energy } };
  }
  if (action === 'power@stormFight') {
    const request = attackRequest(q, params);
    if (!request) return { state: 0, data: { msg: '关卡或场次无效' } };
    const { powerId, armyId, num } = request;
    const choice = gearChoice(powerId, q, params, 4);
    if (choice < 0) return { state: 0, data: { msg: '该关副材料选择无效' } };
    const stageRows = await db_get('instance_stages', { powerId, armyId });
    const p = (await db_get('players', { userId }))[0];
    const stage = await personalGate(userId, p, stageRows[0]);
    const levelError = stageLevelError(p, stage);
    if (levelError) return { state: 0, data: { msg: levelError } };
    const attState = typeof stage.attState === 'string' ? JSON.parse(stage.attState) : (stage.attState || {});
    if (stageCount(p.vip) < 1) return { state: 0, data: { msg: '强攻需要 VIP 资格' } };
    const maxStorm = attState.maxStorm || 10;
    const rows = await db_get('instance_progress', { userId });
    const progress = rows.find(row => row.powerId === powerId && row.armyId === armyId) || {};
    if (!stageCleared(progress)) return { state: 0, data: { msg: '请先挑战成功再强攻' } };
    const daily = dailyAttacks(progress, stage);
    if (!daily) return { state: 0, data: { msg: '请核对强攻次数' } };
    const usedStorm = teamStormUsed(rows, daily.attackDay);
    if (usedStorm < 0) return { state: 0, data: { msg: '请核对全队强攻次数' } };
    if (num > daily.leftNum || num > maxStorm - usedStorm)
      return { state: 1, data: { state: 1, drop: null, tipType: 5 } };
    const totalDiamondCost = stormPrice(attState, usedStorm, num);
    const diamonds = stageCount(p.diam ?? 0);
    if (diamonds < 0 || stageCount(totalDiamondCost) < 0) return { state: 0, data: { msg: '请核对强攻费用和钻石余额' } };
    if (diamonds < totalDiamondCost) return { state: 1, data: { state: 1, drop: null, tipType: 5 } };
    // 客户端 InstanceBatchFightLayer 期望 drop 为数组的数组
    const allDrops = [];
    const bag = inventoryCopy(p.equipBag);
    if (!bag) return inventoryConflict();
    const supplyPatch = {};
    let totalGold = 0, totalExp = 0;
    for (let i = 0; i < num; i++) {
      const roundDrops = rollStageDrops(stage, true, 2.0, choice);
      const roundItems = [];
      for (const d of roundDrops) {
        if (d.type === 5 && d.id > 120000) {
          if (!grantStageEquipment(bag, d)) return inventoryConflict();
          roundItems.push({ ...d, num: 1 });
        } else if (d.type === 37 && d.id > 130000) {
          roundItems.push({ type: 37, num: 1, quality: d.quality || 1, name: d.name, pic: d.pic, id: d.id, intro: d.intro });
        } else {
          d.num = (d.num || 1) * 2;
          if (d.type === 23 || d.type === 24) d.intro = d.name + ' ×' + d.num + '，' + ITEM_INTROS[d.type];
          if (!grantStageSupply(d, p, bag, supplyPatch)) return supplyConflict();
          roundItems.push(d);
          if (d.type === 1) totalGold += d.num;
          if (d.type === 3) totalExp += d.num;
        }
      }
      allDrops.push(roundItems);
    }
    const newLeftNum = Math.max(0, daily.leftNum - num);
    const _lv2 = applyTeamExp(p.level, p.exp, totalExp);
    await db_update('players', { userId }, { gold: (p.gold || 0) + totalGold, level: _lv2.level, exp: _lv2.exp,
      diam: diamonds - totalDiamondCost, ...supplyPatch, equipBag: JSON.stringify(bag) });
    await db_upsert('instance_progress', { userId, powerId, armyId },
      { ...daily, attacked: 1, stormUsed: daily.stormUsed + num, leftNum: newLeftNum });
    const next = attackQuote(attState, { ...daily, leftNum: newLeftNum }, usedStorm + num);
    const res = await getPlayerResources(userId);
    return { state: 1, data: { state: 1, drop: allDrops, leftNum: newLeftNum, stormLeftNum: next.storm,
      freeStormTimes: next.freeStormTimes, stormBatchNum: next.stormBatchNum,
      stormCost: next.stormCost, stormCost10: next.stormCost10, tipType: 0, gold: res.gold, diam: res.diam, energy: res.energy } };
  }
  if (action === 'power@getFullReward') {
    const values = [q.powerId, q.param1, params[0]].filter(v => v !== undefined)
      .map(v => typeof v === 'string' && /^[1-9]\d*$/.test(v) ? Number(v) : v);
    const powerId = values[0];
    const reject = msg => ({ state: 0, data: { msg } });
    if (!Number.isSafeInteger(powerId) || !chapters[powerId] || values.some(v => v !== powerId))
      return reject('关卡章节无效');
    const p = (await db_get('players', { userId }))[0];
    if (!p) return reject('球队不存在');
    const rows = await db_get('instance_progress', { userId, powerId });
    const { state, drop, marks } = await chapterReward(userId, powerId, p, rows);
    if (state === 2) return reject('章节奖励已领取');
    if (!drop.length) return reject('本章满星奖励资料不完整，暂不能领取');
    if (state !== 1) return reject('请核对本章九场三星战绩和领取记录');
    const old = typeof p.diam === 'string' && /^\d+$/.test(p.diam) ? Number(p.diam) : p.diam;
    const diam = old + drop[0].num;
    if (!Number.isSafeInteger(old) || old < 0 || !Number.isSafeInteger(diam)) return reject('请核对钻石余额');
    await db_update('players', { userId }, { diam, fullReward: [...marks, powerId] });
    const res = await getPlayerResources(userId);
    return { state: 1, data: { dropList: drop, gold: res.gold, diam: res.diam, energy: res.energy } };
  }

  if (action === 'power@resetArmyTimes') {
    // d6456738:405–429 只在状态 3 二次确认 resetCost。现有关卡没有可核销的重置报价。
    return { state: 0, data: { msg: '当前关卡暂不可重置' } };
  }

  // === 比赛结算 ===
  if (action === 'power@updateFightResult') {
    // 客户端 Datas/Actions.lua: matchResult = "armyId=%s&goal=%d&powerId=%s"
    // HTTP 桥接把参数按 param1..N 传：param1=armyId, param2=goal(星级), param3=powerId
    const armyId_raw = parseInt(q.armyId) || parseInt(params[0]) || 1;
    const powerId = parseInt(q.powerId) || parseInt(params[2]) || 1;
    const armyId = (armyId_raw < 100) ? (powerId * 1000 + armyId_raw) : armyId_raw;
    const goals = parseInt(q.goal) || parseInt(params[1]) || 0;
    // 比赛类型守卫：客户端在任意比赛结束都会回调 actions.matchResult（= power@updateFightResult），
    // 包括排位赛/大师联赛。统一经 match-engine.getMatchContext 判定：非 PVE 放行给对应 handler。
    const _ctxPre = getMatchContext(userId);
    if (_ctxPre.kind && _ctxPre.kind !== 'pve') {
      console.log('[UPDATE_FIGHT] skip PVE apply, last match kind=' + _ctxPre.kind + ' (delegated)');
      return null;
    }
    if (_ctxPre.pveArmy && (_ctxPre.pveArmy.powerId !== powerId || _ctxPre.pveArmy.armyId !== armyId)) {
      console.log('[UPDATE_FIGHT] army mismatch, last=' + JSON.stringify(_ctxPre.pveArmy) + ' req=' + powerId + '/' + armyId + ' (ignored)');
      clearMatchContext(userId);
      return { state: 1, data: { state: 1, star: 0, goals: 0, drop: [], memberScore: [] } };
    }
    console.log('[UPDATE_FIGHT] raw q=', JSON.stringify(q), 'params=', JSON.stringify(params));
    // 仅旧客户端使用过教学回合流时才有本场比分。原包本地比赛仍按原协议上报星级。
    const teaching = getMS(userId);
    if (teaching._tut === 'shoot' && teaching.round > 0 && teaching.powerId === powerId &&
        teaching.armyId === armyId % 1000 && goals > 0 && !teaching.attScore) {
      return { state: 0, data: { msg: '本场尚未进球，请按实际赛果结算' } };
    }
    console.log('[UPDATE_FIGHT] parsed powerId=' + powerId + ' armyId_raw=' + armyId_raw + ' armyId=' + armyId + ' goal=' + goals);
    // === 星级口径（2026-10-31 league-audit）===
    // 客户端送上来的 `goal` 参数**就是星级 0..3**，不是进球数：
    //   Datas/Actions.lua:178-181  matchResult = { "power@updateFightResult", "armyId=%s&goal=%d&powerId=%s" }
    //   915a64b9:2359  submitData(actions.matchResult, scene.armyId, slot0.result, scene.powerId)
    //   slot0.result = formula:resultEvaluation(...)（915a64b9:2349）
    //     53f0020ce3e80105c058973a9f3c9632.lua:493-521：
    //       全场   → score[att] - score[def]（净胜球）
    //       进攻   → 第 1 回合 3 / 第 2 回合 2 / 其它 1
    //       防守   → 恒 3
    //       然后  >3 截断成 3，<1 记 0
    // 旧实现 `goals >= 5 ? 3 : goals >= 3 ? 2 : goals >= 1 ? 1 : 0` 把星级当进球数再折算，
    // 客户端给 3 星时服务端只记 1 星 → instance_progress.star 与关卡列表星级全错。
    const starRaw = goals;
    const star = Math.max(0, Math.min(3, starRaw));
    // 只升不降：保留历史最高星级
    const existing = (await db_get('instance_progress', { userId, powerId, armyId }))[0];
    const finalStar = Math.max(existing ? (existing.star || 0) : 0, star);
    const player = (await db_get('players', { userId }))[0];
    const stage = await personalGate(userId, player, _stagesData.find(s => s.powerId === powerId && s.armyId === armyId));
    const levelError = stageLevelError(player, stage);
    if (levelError) return { state: 0, data: { msg: levelError } };
    const p = await syncEnergy(userId);
    if (p) {
      const error = stageEnergyError(p, stage);
      if (error) return { state: 0, data: { msg: error } };
      const energyFields = energyAfterCost(p, stage.cost);
      // 用 rollStageDrops 生成完整掉落（与 batchFight 一致）
      const dropList = rollStageDrops(stage, star > 0, 1.0, _ctxPre.pveArmy?.gearChoice ?? 0);
      const bag = inventoryCopy(p.equipBag);
      if (!bag) return inventoryConflict();
      const supplyPatch = {};
      // 装备物品：写入背包 + 构建客户端格式（与 batchFight 一致）
      const cleanDrops = [];
      for (const d of dropList) {
        if (d.type === 5 && d.id && d.id > 120000) {
          if (!grantStageEquipment(bag, d)) return inventoryConflict();
          cleanDrops.push(d);
        } else if (d.type === 37 && d.id > 130000) {
          cleanDrops.push({ type: 37, num: 1, quality: d.quality || 1, name: d.name, pic: d.pic, id: d.id, intro: d.intro });
        } else {
          if (!star && (d.type === 23 || d.type === 24)) continue;
          if (!grantStageSupply(d, p, bag, supplyPatch)) return supplyConflict();
          cleanDrops.push(d);
        }
      }
      const totalGold = (stage.goldReward || 0);
      const totalExp = star > 0 ? PERSONAL_WIN_XP : 0;
      const _lv3 = applyTeamExp(p.level, p.exp, totalExp);
      // 沿用各章手动副本的少量声望。只把账户还能接收的部分入账。
      const credit = reputationCredit(p, 5 + Math.floor((stage.powerId || 1) * 0.8));
      if (!credit) return { state: 0, data: { msg: '声望余额异常，未结算本场' } };
      await db_update('players', { userId }, { gold: (p.gold || 0) + totalGold, level: _lv3.level, exp: _lv3.exp, ...energyFields, ...credit.patch, ...supplyPatch, equipBag: JSON.stringify(bag) });
      const signedMembers = (await db_get('members', { userId })).filter(m => m.isSigned);
      const memberScores = signedMembers.slice(0, 11).map(m => ({ memberId: m.memberId, score: star * 20 }));
      // 保存最佳战绩信息
      const bestPlayerName = signedMembers.length > 0 ? (signedMembers[0].name || '') : '';
      const bestTeam = p.playerName || '';
      // 仅有通关标志的旧记录不补写零星，避免一次重打失败抹掉原有扫荡资格。
      const cleared = finalStar > 0 || stageCleared(existing);
      const result = cleared && !finalStar ? {} : { star: finalStar };
      // 普通重打会更新文档写入时间，先保留旧强攻消费所属日。
      if (existing?.stormUsed != null && !existing.attackDay) result.attackDay = attackRecordDay(existing);
      await db_upsert('instance_progress', { userId, powerId, armyId }, { ...result, attacked: cleared ? 1 : 0, bestPlayerName, bestTeam, bestScore: finalStar });
      console.log('[UPDATE_FIGHT_RESULT] userId=' + userId + ' powerId=' + powerId + ' armyId=' + armyId + ' goals=' + goals + ' dropCount=' + cleanDrops.length);
      clearMatchContext(userId);
      const res = await getPlayerResources(userId);
      return { state: 1, data: {
        state: 1, star: finalStar, goals,
        drop: cleanDrops,
        memberScore: memberScores.length > 0 ? memberScores : [{ memberId: 0, score: star * 20 }],
        gold: res.gold, diam: res.diam, energy: res.energy
      }};
    }
    return { state: 0, data: { msg: '球队不存在' } };
  }


  return null;
}

// 公会副本沿用共同的基础模式。个人主线传入 formationType 以应用本地引导特例。
module.exports = { handle, stageMatchMode, dailyAttacks };
