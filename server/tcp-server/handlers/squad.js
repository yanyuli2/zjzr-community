'use strict';
const { trainingValues } = require('../player-attributes');
const { applyRecommendation } = require('../recommendation');
const { isHallKing } = require('../hall-roster');
// ============================================================
// Squad/Member handlers — member@getSignMemberList etc.
// ============================================================
const { getDB, db_get, db_add, db_update, db_upsert, matchTransaction, db_delete, getPlayerResources } = require('../db');
const { growthRecord, validCount, trainingRelation, parseWake, canCommunicate, realStar: getRealStar, getRealStatsAsync, getPlayerName, getPlayerPic, getPlayerLine, getPlayerPosName, calcPlayerStats, calcAbility, calcTotalAttributes, buildSignMember, trainingQuote, evalWorthLv, worthNeedAtb, getMemberDB, ensureMemberDB, allEquipDefs, resolveBreakMaterial, POSGROUP_LINE, getTalentPoint, getDefaultRecommandAdd, calcWorthLv, calcNeedAtb, calcAddWorth, generateTrainResult, buildPhotoInfo, WORTH_GRADE_UNITS, worthThresholdRaw, worthGradeName, certMaxPoint, certAttrValue, isCertGrade, consumeCertFromInventory, potentialLevel, resolveWorthLv, worthLvVisible, capGrade, attrCapUnits, pickRecommandAdd, getPotentialPerStarDistribution, memberClubs, hasDualClub, TRAIN_UNLOCK_STAR, incomingJersey, normalizeEquipLook, canonPosName, breakDisplaySlots, isEquipPieceEntry, nextEquipSlot, applyEquipSources, applyBreakSources } = require('../game-data');
const { relationOwner, learnedVariant, evolutionBranch, evolutionState, playerSkillAction, buildMatchSkillsArray, buildDetailSkillsArray, getSkillConfig, evolveAction, renderSkillIntro, SLOT_UNLOCK_STAR, SLOT_MAX_LEVEL, SLOT_NEED_BREAK_STAR, STUDY_ITEM_ID, ADVANCE_UNLOCK_LV, ADVANCE_MAX_POINT } = require('../skill-config');
const { QUALITY_BASE_PRICE, LEAGUE_DIFFICULTY, FORMATION_ID_NAME, ALL_FORMATION_ID } = require('../progression-config');
const { getFull11Players, isTutorialGuideStep, TUTORIAL_FORMATION_ID, formationSkills, trainingResistance, relationPartnerId, assignedJersey, jerseyStatus, applyUltimateFormationText, getPlayerRealName, privateTrainingStatus, breakTicketStock, breakRatePercent } = require('../game-data');
const { visibleSkillSlots, slotVisibleForQuality, PASSIVE_ADVANCE_UNLOCK_LV, RELATION_ADVANCE_STAR, NUM_ADVANCE_UNLOCK_LV } = require('../skill-config');

// 客户端技能列表的「下标 + 1」→ 槽位 反查口径（member@upgradeSkill / chooseAdvanceSkill 等）。
// 必须与 skill-config.buildDetailSkillsArray 的裁剪规则**完全一致**：
//   ① 品质未到的槽不下发（SLOT_VISIBLE_QUALITY），② 没有 action 的槽跳过。
// 少一条就会整体错位（历史事故：点「状态」服务端去升「关系」→ 查不到 action，点了没反应）。
function presentSlotsOf(merged) {
  const q = (merged.user && merged.user.quality !== undefined && merged.user.quality !== null)
    ? merged.user.quality
    : ((merged.base && merged.base.quality) || 0);
  return visibleSkillSlots(q).filter(n => merged.skills[n] && merged.skills[n].action);
}

// 训练属性顺序与 base 字段（体力在前，其它 7 项）
const TRAIN_ATTR_FIELDS = ['hp', 'att', 'kick', 'pass', 'def', 'keep', 'intercept', 'resist'];

// 客户端属性面板的累计值标签是硬编码 "+" .. value（41961a2a:1016），
// 训练累计值一旦为负就会显示 "+-50"（既有 + 又有 -）。
// 原版口径：负增长落到基础属性上，培养累计值不为负（不然面板会出现 "+-"）。
// 返回需要写回 members 的基础属性字段。
function absorbNegativeTrain(m, tpl, ta) {
  const upd = {};
  for (let i = 0; i < 8; i++) {
    if (ta[i] < 0) {
      const f = TRAIN_ATTR_FIELDS[i];
      const baseVal = (m[f] !== undefined && m[f] !== null)
        ? Number(m[f]) || 0
        : ((tpl && tpl.baseAttr && tpl.baseAttr[f]) || 0);
      upd[f] = baseVal + ta[i];
      ta[i] = 0;
    }
  }
  return upd;
}

// 品质 → maxStar（突破星级阈值）：达到此星级后需要突破才能继续强化
const QUALITY_MAX_STAR = { 1: 1, 2: 2, 3: 4, 4: 7, 5: 11, 6: 16 };
// gg_372、gg_506。缺星级可从上限补全，旧上限落后时仍认已取得的星级。
const STAR_CAPS = [QUALITY_MAX_STAR[6], 19, 22];
function starProgress(m) {
  const star = wholeCount(m.star);
  const quality = Number(m.quality || 1);
  const cap = wholeCount(m.maxStar) || QUALITY_MAX_STAR[quality] || 30;
  const record = growthRecord(m.wake);
  if (!record || !validCount(m.star ?? 0) || !validCount(m.maxStar ?? 0) ||
      !validCount(record.breakStar ?? 0) || record.breakStar > 2 ||
      (record.inheritFlag != null && ![0, 1, '0', '1', false, true].includes(record.inheritFlag)) ||
      (quality < 6 && Number(record.breakStar ?? 0) !== 0) ||
      !validCount(record.nowAddLv ?? 0) || !validCount(record.breakFailCount ?? 0)) {
    return { star, maxStar: cap, wake: null };
  }
  const wake = parseWake(record);
  if (wake.awake != null) {
    // 内层也可能是 JSON 字符串。直接展开会把旧进度拆成字符键。
    const awake = growthRecord(wake.awake);
    if (!awake || !validCount(awake.nowAddLv ?? 0) || !validCount(awake.nowAddEndure ?? 0) ||
        !validCount(awake.extraActiveSkillTimes ?? 0)) return { star, maxStar: cap, wake: null };
    if (awake.extraActiveSkillTimes != null) awake.extraActiveSkillTimes = Number(awake.extraActiveSkillTimes);
    wake.awake = awake;
  }
  if (quality < 6) return { star, maxStar: cap, wake };
  // 旧档的 +30/+40 是含赠送等级的面板值，客户端用真实等级与 maxStar 比较。
  const maxStar = Math.min(22, cap);
  // 明记零星/一星时，不能凭更高上限跳过突破、扣下一星的券或继续吃装备。
  const inferred = STAR_CAPS.indexOf(maxStar);
  const stage = Number(wake.breakStar ?? Math.max(0, inferred));
  if (maxStar > STAR_CAPS[stage]) {
    // 转生会重置星级。已过最后一道关的转生旧档可能只恢复了 +22 上限。
    const real = getRealStar(star, wake);
    if (maxStar !== 22 || real <= 19 || real > 22 || trainingRelation(m)?.zsFlag !== 4) {
      return { star, maxStar, wake: null };
    }
    wake.breakStar = 2;
  } else {
    wake.breakStar = stage;
  }
  return { star, maxStar: Math.max(maxStar, STAR_CAPS[wake.breakStar] || 0), wake };
}

function wholeCount(value) {
  return validCount(value) ? Number(value) : 0;
}

// 兼容仅保存数量的旧背包。显式编号、类别或位置与定义冲突时不能点亮或扣除。
function materialCount(bag, id, type, posGroup) {
  const item = bag?.[id];
  if (!id || !item || (item.id != null && wholeCount(item.id) !== id) ||
      (item.type != null && wholeCount(item.type) !== type) ||
      (posGroup && item.posGroup && item.posGroup !== posGroup) ||
      item.isPiece || item.combineByPiece || item.equipped) return 0;
  return wholeCount(item.num);
}

function studyCount(bag, pic) {
  const id = STUDY_ITEM_ID[pic];
  const entry = bag?.[id];
  return entry?.pic && entry.pic !== pic ? 0 : materialCount(bag, id, 19);
}

function previewEquipBag(raw) {
  // 保留冲突行供选料校验，不能将它们删掉后误判为只剩一种替代品。
  return growthRecord(raw) || {};
}

function starTickets(items) {
  if (items == null || items === '') return {};
  if (typeof items === 'string') {
    try { items = JSON.parse(items); } catch (e) { return null; }
  }
  return items && typeof items === 'object' ? items : null;
}

// 分星库存无法读取时不能改扣个人券。只检查当前星级，另一星的原始记录保留。
function currentTickets(m, wake, items) {
  const stock = breakTicketStock(m, wake || {}, items);
  if (!wake || !items || !validCount(wake.breakStarItemNum ?? m.breakStarItemNum ?? 0) ||
      !validCount(items[stock.star] ?? 0) || !validCount(stock.total)) stock.total = 0;
  return stock;
}

// 本地天梯选材。每个可用材料号只占一份，不按球员人数加权，保留表中稳定顺序。
async function chestBreakMaterials(rows) {
  const { BREAKTHROUGH_EQUIPS } = require('../game-data');
  const roster = await ensureMemberDB();
  const unique = new Map();
  for (const m of rows) {
    const id = wholeCount(m?.memberId);
    if (id) unique.set(id, unique.has(id) ? null : m);
  }
  const ids = new Set();
  for (const [id, m] of unique) {
    const card = roster?.getMemberData(id);
    if (!card || !growthSigned(m) || ![m.rented,m.isRent].every(v => v == null || [0,'0',false].includes(v))) continue;
    const q = wholeCount(m.quality);
    if (q < 1 || q > 6 || (m.maxStar != null && !wholeCount(m.maxStar))) continue;
    const {star, maxStar, wake} = starProgress(m);
    if (!wake || !atBreakGate(q, getRealStar(star, wake), maxStar, wake)) continue;
    if (m.line == null && (!validCount(card.type) || card.type > 4)) continue;
    const line = growthLine(m);
    const group = Object.keys(POSGROUP_LINE).find(k => POSGROUP_LINE[k].includes(line));
    if (!group) continue;
    if (q < 6) {
      for (const def of BREAKTHROUGH_EQUIPS) if (def.fromQ === q) ids.add(def.id);
    } else {
      // 橙色真实 +16 和 +19 分别取本位置一星材料和二星徽章。
      const { def } = resolveBreakMaterial({}, q, wake.breakStar, group);
      if (def) ids.add(def.id);
    }
  }
  return BREAKTHROUGH_EQUIPS.filter(def => ids.size ? ids.has(def.id) : def.fromQ === 1);
}

// 详情、列表和扣发只在同一真实等级开放下一星，不能把越级或损坏的记录显示为可升星。
function atBreakGate(quality, real, maxStar, wake) {
  if (!wake) return false;
  if (quality < 6) return real === maxStar && real === QUALITY_MAX_STAR[quality];
  return Number(quality) === 6 && real < 22 && real === maxStar && real === STAR_CAPS[wake.breakStar];
}


// 早期存档可能没有签约标志。显式未签约或损坏的标志不能用于消耗操作。
function growthSigned(m) {
  return !!m && [undefined, true, 1, '1'].includes(m.isSigned);
}

// 旧存档编号可能是十进制串。只允许唯一匹配，写回时保留原键类型。
function growthMember(rows, mid) {
  if (!mid) return null;
  const matches = rows.filter(m => wholeCount(m.memberId) === mid);
  return matches.length === 1 ? matches[0] : null;
}

// gg_126、ima 089/083。同位置红 +11 指导金 +1，旧档赠级不参与折算。
function tutorCard(row, quality) {
  if (!growthSigned(row) || Number(row.quality) !== quality || trainingRelation(row)?.zsFlag !== 0 ||
      row._trainResult != null || row._talentUp != null || row.marketListing != null ||
      [row.isRent, row.rented, row.saleState, row.isInMatch, row.isReborn].some(v => ![undefined,null,0,'0',false].includes(v))) return;
  const memberId = wholeCount(row.memberId);
  const def = memberId && getMemberDB()?.getMemberData(memberId);
  const type = growthLine(row);
  if (!def || type == null || (row.type != null && (!validCount(row.type) || Number(row.type) !== type)) ||
      !validCount(row.worthLv ?? 0) || Number(row.worthLv) >= WORTH_GRADE_UNITS.length) return;
  const {star,maxStar,wake} = starProgress(row);
  if (!wake || star !== (quality === 5 ? 11 : 1) || maxStar !== QUALITY_MAX_STAR[quality] ||
      getRealStar(star,wake) !== star || Number(wake.breakStar ?? 0)) return;
  const train = trainingValues(row);
  if (!train) return;
  const key = validCount(row.recommandAdd) && Number(row.recommandAdd) < 8
    ? Number(row.recommandAdd) : getDefaultRecommandAdd(type,def);
  const worthLv = resolveWorthLv(train[key],star,Number(row.worthLv || 1),quality,key);
  return {memberId,type,quality,star,worthLv,endure:potentialLevel(quality,wake)};
}

function tutorRoster(rows) {
  const unique = new Map();
  for (const row of rows) {
    const id = wholeCount(row.memberId);
    if (id) unique.set(id, unique.has(id) ? null : row);
  }
  const mentors = new Map(), students = [];
  for (const row of unique.values()) {
    if (!row) continue;
    const isTeacher = Number(row.quality) === 5;
    const card = tutorCard(row, isTeacher ? 5 : 6);
    if (!card) continue;
    if (isTeacher) mentors.set(card.memberId,card);
    else students.push({...card, name:row.name || getPlayerName(card.memberId), pic:getPlayerPic(card.memberId,row.pic),
      specialMember:wholeCount(row.specialMember), teamBadge:row.teamBadge || '', zsFlag:0, zsFLag:0, previewOnly:true});
  }
  students.sort((a,b)=>a.memberId-b.memberId);
  return teacherId => {
    const mentor = mentors.get(teacherId);
    if (!mentor) return [];
    return students.filter(s=>s.type === mentor.type).map(s=>({...s,toStar:10,toWorthLv:Math.max(s.worthLv,mentor.worthLv-1)}));
  };
}

// 原包 4cb97377、10cec43f 的两参请求不含确认凭据。只在可安全退役时给出第三参，
// 复核双方整份档案及球队传承序号，拒绝旧机重放、换人后确认或已重新签入的同名卡。
const tutorCrypto = require('node:crypto');
const tutorKey = tutorCrypto.randomBytes(32);
function tutorReservation(row, owner, legends, inventory) {
  const mid = Number(row.memberId), base = getMemberDB()?.getMemberData(mid);
  const inactive = v => [undefined,null,0,'0',false].includes(v);
  const gf = trainingRelation(row);
  let pairs = owner.cheerDating ?? [];
  if (typeof pairs === 'string') {
    try { pairs = JSON.parse(pairs); } catch { return '请核对私教训练记录'; }
  }
  if (!Array.isArray(pairs) || pairs.some(r=>!validCount(r?.memberId)) ||
      [gf?.coachId,gf?.cheerId,gf?.cheerid].some(v=>!inactive(v)) ||
      (!Array.isArray(row.skills) && !growthRecord(row.skills))) return '请先核对私教和球员技能记录';
  const trade = growthRecord(owner.tradeEvent), negotiation = growthRecord(owner.activeTrade);
  if (!trade || !negotiation || !validCount(owner.clubDispatchMemberId ?? 0) ||
      !validCount(negotiation.memberId ?? 0) || (Number(trade.state)===1 && !wholeCount(trade.id))) {
    return '请核对派遣或交易记录';
  }
  if (![true,1,'1'].includes(row.isSigned) || !base || Number(base.type) !== growthLine(row) ||
      !validCount(row.quality) || Number(base.quality) > Number(row.quality) ||
      (row.maxStar!=null && !wholeCount(row.maxStar)) ||
      [row.num,row.jerseyNum].some(n=>!inactive(n) && n!=='' && (!validCount(n) || Number(n)>99)) ||
      !validCount(row.recommandAdd ?? 0) || Number(row.recommandAdd) > 7 ||
      [row.skillPoint,row.talentPoint,row.talentMax].some(n=>n!==undefined && !validCount(n)) ||
      [row.isCaptain,row.isLock,row.isLocked,row.locked,row.breakStar,row.inheritFlag,
        gf?.girlId,row.appointType].some(v=>!inactive(v))) return '请先核对球员档案及任命';
  const equip = growthRecord(row.equip);
  if (!equip || Object.keys(equip).length || !inventory || inventory.some(e=>Number(e.memberId)===mid) ||
      [row.equipSkills,row.legendEquipList].some(v=>v!=null && (!Array.isArray(v) || v.length))) {
    return '请先核对并卸下双方装备';
  }
  if (isHallKing(mid)) return '名人堂球王不能参与导师传承';
  for (const record of legends) {
    const registered = record.v1Registered ?? [];
    if (!Array.isArray(registered) || registered.some(id=>!validCount(id) || Number(id)===mid)) return '请核对旧版名人堂登记';
    if (record.addedMember != null || !inactive(record.memberHasAdd)) {
      const m = record.addedMember;
      const ids = [m?.pId,m?.id,m?.memberId].filter(id=>id!=null);
      if (!ids.length || ids.some(id=>!validCount(id) || Number(id)!==Number(ids[0]) || Number(id)===mid)) {
        return '请核对新版名人堂登记';
      }
    }
  }
  const ms = require('../match-engine').getMS(owner.userId);
  const reserved = slots => !Array.isArray(slots) || slots.some(slot=>{
    const id = slot?.memberId ?? slot?.id ?? slot ?? 0;
    return !validCount(id) || Number(id)===mid;
  });
  let saved = owner.formationMembers ?? [];
  if (typeof saved === 'string') {
    try { saved = JSON.parse(saved); } catch { return '请核对首发阵容'; }
  }
  if (reserved(saved)) return '请先将参与传承的球员换下首发';
  for (const plans of [owner.preFormations,owner.tactics]) {
    if (plans != null && (!Array.isArray(plans) || plans.some(plan=>!plan || typeof plan!=='object' ||
        (plan.members!=null && reserved(plan.members))))) return '请先核对预设阵容';
  }
  if ((ms.presetDraft && reserved(ms.presetDraft.members)) || (ms.matchKind && ms._roster?.att && reserved(ms._roster.att))) {
    return '请先完成比赛或预设布阵';
  }
}

async function tutorRequest(action,params,userId,q) {
  const reject = msg => ({state:0,data:{state:0,msg}});
  const teacherId = numberParameter(q.teacherId,q.memberId,q.param1,params[0]);
  const execute = action === 'member@teachMember';
  const studentId = execute && numberParameter(q.studentId,q.param2,params[1]);
  const tokens = [q.teachToken,q.param3,params[2]].filter(v=>v!==undefined);
  if (execute && (!teacherId || !studentId || !tokens.length || params.length>3 || q.param4!==undefined)) {
    return reject('请先预览并确认导师永久退役');
  }
  const rows = await db_get('members',{userId});
  const students = tutorRoster(rows)(teacherId);
  if (students.length) {
    const owners = await db_get('players',{userId});
    const owner = owners[0], revision = owner?.memberTutorRevision ?? 0;
    const legends = await db_get('user_legends',{userId});
    const inventory = require('../legend-equipment').readLegend(owner?.legendEquips);
    const teacher = growthMember(rows,teacherId);
    const block = async row => {
      if (owners.length!==1 || !validCount(revision) || Number(revision)>=Number.MAX_SAFE_INTEGER ||
          rows.filter(m=>Number(m.memberId)===Number(row.memberId)).length!==1) return '请核对球队及球员记录';
      const reason = tutorReservation(row,owner,legends,inventory);
      if (reason) return reason;
      // 复用挂牌的首发补位、公会派遣、外租、交易、私教和未完成赛事检查。
      // tutorCard 已排除了所有非零标志，旧档字符串 "0" 不能当作在场或外租。
      const card = {...row,rented:false,isInMatch:false};
      return listingBlocked(owner,card,rows.map(m=>m===row ? card : m),false);
    };
    const blocked = await block(teacher);
    for (const preview of students) {
      if (execute && preview.memberId!==studentId) continue;
      const student = growthMember(rows,preview.memberId);
      const reason = blocked || await block(student);
      if (reason) {
        if (execute) return reject(reason);
        preview.teachBlock = reason;
        continue;
      }
      const token = tutorCrypto.createHmac('sha256',tutorKey).update(JSON.stringify([
        userId,owner._id,revision,teacher,student,preview,
      ])).digest('hex');
      if (!execute) {
        preview.teachToken = token;
        continue;
      }
      if (!tokens.every(v=>v===token)) return reject('球员或预览已变化，请重新确认');
      // 只授予试算中的强化和评价。同步等级对应的潜力，不另送技能点、装备或培养加值。
      const patch = {star:preview.toStar,worthLv:preview.toWorthLv,
        skillPoint:student.skillPoint ?? preview.star,
        talentPoint:Math.max(Number(student.talentPoint ?? 0),getTalentPoint(6,preview.toStar)),
        talentMax:Math.max(Number(student.talentMax ?? 0),attrCapUnits(preview.toStar))};
      const updated = await db_update('members',{userId,_id:student._id,memberId:student.memberId},patch);
      if (!updated || !await db_update('players',{userId,_id:owner._id},{memberTutorRevision:Number(revision)+1}) ||
          await db_delete('members',{userId,_id:teacher._id,memberId:teacher.memberId})!==1) {
        throw new Error('球员传承保存失败');
      }
      return {state:1,data:{...preview,state:1,teacherId,studentId,previewOnly:false}};
    }
  }
  if (execute) return reject('导师或学员已变化，请重新选择');
  if (action==='member@getStudentList') return {state:1,data:{students}};
  return students.length ? {state:1,data:students[0]} : reject('预览需要同位置的红色 +11 导师和金色 +1 学员');
}

function usableExchange(m) {
  return canExchange(m) && validCount(m.quality) && !!starProgress(m).wake && !!trainingValues(m);
}

function exchangeCandidates(rows, mid) {
  if (!usableExchange(growthMember(rows, mid))) return [];
  const cards = new Map();
  for (const m of rows) {
    const id = wholeCount(m.memberId);
    if (id && id !== mid && !isHallKing(id)) cards.set(id, cards.has(id) ? null : m);
  }
  return [...cards.values()].filter(usableExchange);
}

function canExchange(m) {
  return growthSigned(m) && trainingRelation(m)?.zsFlag === 0 && canCommunicate(m);
}

// 与签约列表相同，缺少位置时按原卡查询，保留门将的 0。
function growthLine(m) {
  const line = m.line ?? getPlayerLine(m.memberId);
  return validCount(line) && line <= 4 ? Number(line) : null;
}

// gg_506:23–36，89fe608c:1268。面板强化只是生成分支的条件，不能代替二星。
function relationStudyOpen(m) {
  if (!m || Number(m.quality) !== 6 || m.isSigned === false || m.isSigned === 0) return false;
  const relation = trainingRelation(m);
  const { star, wake } = starProgress(m);
  if (!relation || !wake) return false;
  if (relation.zsFlag === 4) return true;
  // 仅缺星级时兼容旧档明确的 +22 上限。不能从赠级面板或冲突上限推翻已存的一星。
  const recorded = growthRecord(m.wake).breakStar;
  const real = getRealStar(star, wake);
  return real >= 19 && real <= 22 && (recorded == null ? Number(m.maxStar) === 22 : Number(recorded) === 2);
}

// 号码进阶需要一星。旧档只在缺星级而且上限明确时兼容，不能把赠级当作升星。
function numberStudyOpen(m) {
  if (!m || Number(m.quality) !== 6 || m.isSigned === false || m.isSigned === 0) return false;
  const relation = trainingRelation(m);
  const { star, wake } = starProgress(m);
  if (!relation || !wake) return false;
  const real = getRealStar(star, wake);
  if (real < NUM_ADVANCE_UNLOCK_LV || real > 22) return false;
  if (relation.zsFlag === 4) return true;
  const recorded = growthRecord(m.wake).breakStar;
  return recorded == null ? [19, 22].includes(Number(m.maxStar)) : Number(recorded) >= 1;
}

// 41961a2a:371、953–986。已升一星免费修改，不从赠级或仅有转生标记推断星级。
function recommendationOpen(m) {
  if (!growthSigned(m) || Number(m.quality) !== 6 || !trainingRelation(m) ||
      m._trainResult != null || m._talentUp != null || !trainingValues(m) ||
      (m.recommandAdd !== undefined && (!validCount(m.recommandAdd) || Number(m.recommandAdd) >= 8))) return false;
  const { star, wake, maxStar } = starProgress(m);
  if (!wake) return false;
  const recorded = growthRecord(m.wake).breakStar;
  if (recorded == null ? ![19, 22].includes(Number(m.maxStar)) : Number(recorded) < 1) return false;
  const real = getRealStar(star, wake);
  return real >= NUM_ADVANCE_UNLOCK_LV && real <= maxStar;
}

// 写入正式字段。旧档已有第二份时同步原有格式，避免旧端重读旧值。
function trainingPatch(m, values) {
  const talentAttribute = values.join(',');
  if (m.trainAttributes === undefined) return { talentAttribute };
  return { talentAttribute, trainAttributes: Array.isArray(m.trainAttributes) ? [...values] : talentAttribute };
}

function showStudy(skills, source, bag) {
  for (const skill of skills) {
    if (!skill.upgradeSkill) continue;
    const lockedNumber = skill.slot === 'num' && !numberStudyOpen(source);
    // 89fe608c:1232 会锁住整个面板。旧档仍可查看和切换已学项，新学习由 studyBranch 把关。
    const keepNumber = lockedNumber && skill.upgradeSkill.some(v => v.learn > 0);
    if (keepNumber) skill.needBreakStar = 0;
    if ((lockedNumber && !keepNumber) || (skill.slot === 'group' && !relationStudyOpen(source))) {
      skill.canUpgrade = 0;
      skill.advanceSkill = false;
      if (lockedNumber) skill.intro = skill.skillIntro = '升至一星后可进修。' + skill.skillIntro;
      delete skill.upgradeSkill;
      continue;
    }
    // 旧技能记录里的 currItem 不是实时库存，所有进修分支都只读本队背包。
    for (const v of skill.upgradeSkill) v.currItem = studyCount(bag, v.itemPic);
  }
}

function trainingPool({ freeNormalTrain, freeSpecialTrain }) {
  return { freeNormalTrain, freeSpecialTrain };
}

// 41961a2a 培养页 0 隐藏、1 地面、2 高空。仅使用球员行，不能传入赛事的 attType。
// 没有显式分类的前锋复用战斗主动技能的实际条件，兼容同一动作码的高空/地面分支。
function memberAttTypeOf(row, template) {
  row ??= {};
  template ??= {};
  for (const value of [row.memberAttType, row.attType, template.memberAttType, template.attType]) {
    if (value === 1 || value === '1') return 1;
    if (value === 2 || value === '2') return 2;
  }
  const type = row.type ?? template.type ?? row.line;
  const star = wholeCount(row.star ?? template.star);
  if (wholeCount(type) !== 4 || star < SLOT_UNLOCK_STAR.active) return 0;
  const skills = formationSkills(row, template);
  const wake = parseWake(row.wake);
  const active = Array.isArray(skills)
    ? skills.filter(s => s?.type === 1 || s?.type === '1')
    : { active: skills.active };
  const slot = Array.isArray(active) ? active[0] : active.active;
  if (typeof slot?.action !== 'string' || !slot.action || typeof (learnedVariant(slot) || slot.action) !== 'string') return 0;
  const packets = buildMatchSkillsArray(active, star, 0, 0, evolutionBranch(wake), wake.awake?.skillEvolved);
  if (packets.length !== 1) return 0;
  const condition = packets[0].condition;
  if (condition === 5 || condition === '5') return 1;
  if (condition === 6 || condition === '6') return 2;
  return 0;
}

function buildGrowthCard(s, source = s) {
  const girlFriend = trainingRelation(s);
  const line = growthLine(s);
  s = { ...s, quality: Number(s.quality || 1), jerseyNum: assignedJersey(source), line: line ?? 2,
    memberAttType: memberAttTypeOf(source, getMemberDB()?.getMemberData(s.memberId) || {}),
    ultimateFormation: source.ultimateFormation ?? s.ultimateFormation,
    recommandAdd: source.recommandAdd ?? s.recommandAdd,
    recommandManual: source.recommandManual, isSigned: source.isSigned,
    worthLv: source.worthLv, price: source.price, talentPoint: source.talentPoint, team: source.team,
    talentAttribute: source.talentAttribute, trainAttributes: source.trainAttributes,
    ...trainingPool(source), freeTrain: source.freeTrain, girlFriend, zsFlag: girlFriend?.zsFlag ?? 0 };
  const card = buildSignMember(s);
  card.changeRecommandState = recommendationOpen(source) ? 1 : 0;
  card.changeRecommandCost = 0;
  if (s._isOwned && s._allLegendEquips !== undefined) {
    Object.assign(card, require('../legend-equipment').legendPanel(source, s._allLegendEquips));
  }
  if (!s.wake) card.canUpdate = false;
  showStudy(card.skills, source, s._equipBag);
  card.realStar = getRealStar(card.star, card.wake);
  if (card.increaseQualityState) {
    const group = Object.keys(POSGROUP_LINE).find(key => POSGROUP_LINE[key].includes(line));
    if (!group || !atBreakGate(s.quality, card.realStar, s.maxStar, s.wake) ||
        (BREAK_RULES.loseEquip && wornCount(growthRecord(s._equip), QUALITY_EQUIP_SLOTS[s.quality], group) < 0)) {
      card.increaseQualityState = 0;
    }
  }
  card.breakStarItemNum = currentTickets(s, s.wake, s._breakStarItems).total;
  return card;
}

const { fitsEquipSlot, availableEquip } = require('../equipment-inventory');

// 品质 → 装备槽数量
const QUALITY_EQUIP_SLOTS = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 };
// 突破规则（2026-10-28 按 9game 玩家稿 + 2016 公告还原）：
//  - 9game 721813：球员满级满装备才能突破；成功/失败「之前的装备都会消失」
//  - 公告 gg/492：突破/升星失败会提升初始成功率（步长无原始数值 → TODO_VERIFY=5）
//  - 环境变量 BREAK_LOSE_EQUIP=0 可回退到旧手感（只扣突破道具）
const BREAK_RULES = {
  loseEquip: process.env.BREAK_LOSE_EQUIP !== '0',
};

// 强化与突破都可能清空已穿装备。遇到隐藏槽或错组旧件，整笔拒绝。
function wornCount(equip, slots, group) {
  if (!equip || !slots || !group) return -1;
  let count = 0;
  for (const [key, item] of Object.entries(equip)) {
    if (item == null) continue;
    const pos = wholeCount(key);
    if (!pos || pos > slots || key !== String(pos) || !fitsEquipSlot(item, pos, group)) return -1;
    count++;
  }
  return count;
}

// 89fe608c:1886–1934、1990：成功回调会继续训练、累加 addPoint 或执行学习动画。
function studyFailure(slot, extra) {
  return { state: slot === 'group' ? 0 : 1, data: { state: 0, ...extra } };
}

// 仅接受详情页按品质、强化、技能等级开放的分支，不跨槽回退数字下标。
function studyBranch(merged, pos, skillId) {
  const slot = presentSlotsOf(merged)[Number(pos) - 1];
  const target = merged.skills[slot];
  const list = merged.study.get(slot);
  if (!list) return { slot };
  const variant = list.find(v => v.pos === String(skillId)) || list[Number(skillId) - 1];
  // 只允许切换降级前的已学项，未学项不得借保留的树跳过原本的门槛。
  if (!variant) return { slot };
  if (!variant.learn && ((slot === 'group' && merged.user.star < RELATION_ADVANCE_STAR) ||
      (slot === 'num' && !numberStudyOpen(merged.user)))) return { slot };
  if (slot !== 'group') {
    // 存档图标不参与选料。原有次数与进度按技能动作对齐。
    const old = Array.isArray(target.upgradeSkill) ? target.upgradeSkill : [];
    if (slot === 'passive' && (new Set(old.map(v => v?.pos)).size !== old.length ||
        old.some(v => !list.some(next => next.pos === v?.pos)))) return { slot };
    for (const next of list) {
      const saved = old.find(v => v?.pos === next.pos);
      if (saved?.train !== undefined) {
        if (!validCount(saved.train)) return { slot };
        next.train = Number(saved.train);
      }
    }
    // 旧消人墙记录不参与现行三修，选择其他路线时也不应删掉它。
    const retained = slot === 'num' ? old.filter(v => v?.pos === '17_c') : [];
    target.upgradeSkill = retained.length ? list.concat(retained) : list;
  }
  if (slot === 'group') {
    if (!variant || (!variant.learn && !relationStudyOpen(merged.user))) return { slot };
    // 只在操作关系技时合并这组分支，防止其他技能写卡时抹掉旧进度及训练次数。
    const old = target.upgradeSkill ?? [];
    if (!Array.isArray(old) || new Set(old.map(v => v?.pos)).size !== old.length) return { slot };
    for (const saved of old) {
      const next = list.find(v => v.pos === saved?.pos);
      if (!next || !validCount(saved.point ?? 0) || !validCount(saved.train ?? 0) ||
          // 旧表三支曾全发意识图。只接受原数字序号、动作、类型和上限对应的旧行。
          (saved.itemPic && saved.itemPic !== next.itemPic && !(saved.itemPic === 'jinxiu_yishi' &&
            saved.id === next.id && saved.type === next.type && saved.maxPoint === ADVANCE_MAX_POINT))) return { slot };
      Object.assign(next, { ...saved, ...next, train: Number(saved.train ?? 0) });
    }
    target.upgradeSkill = list;
  }
  // 主动和被动均按已学数量开放名额。保留旧档已经学会的分支切换。
  if (variant && !variant.learn && (slot === 'active' || slot === 'passive')) {
    const start = slot === 'active' ? ADVANCE_UNLOCK_LV : PASSIVE_ADVANCE_UNLOCK_LV;
    const limit = Math.min(3, merged.user.star - start + 1);
    if (list.filter(v => v.learn > 0).length >= limit ||
        list.some(v => v !== variant && !v.learn && v.point > 0 && !variant.point)) return {};
  }
  return { slot, target, variant };
}

// 品质 → 技能槽解锁（Q5 起全部 6 槽）
const QUALITY_SKILL_UNLOCK = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 6, 6: 6 };

// ============================================================
// 辅助函数
// ============================================================

// DB skills 对象 → 客户端 skills 数组
const SKILL_CAT_TYPE = { active: 1, passive: 2, num: 3, group: 4, state: 5, ultimate: 6 };
function convertSkills(skillsObj) {
  if (!skillsObj || typeof skillsObj !== 'object') return [];
  const result = [];
  for (const [cat, s] of Object.entries(skillsObj)) {
    if (s && s.name) {
      result.push({ name: s.name, type: SKILL_CAT_TYPE[cat] || 1, lv: s.level || 1, isActivate: true, activateState: 1, state: 1, needStar: 0, openStar: 0, canUpgrade: 1, upgradeSkillNeedLv: (s.level || 1) + 1 });
    }
  }
  return result;
}

// type(0=GK,1=DF,2=MF,3=AM,4=FW) → line(0,1,2,3,4)
function lineForType(type, position) {
  if (type === 0) return 0;
  if (type === 1) return 1;
  if (type === 2) return 2;
  if (type === 3) return 3;
  if (type === 4) return 4;
  return 2;
}

// 4e4b2ce3：整卡未购/已购为 2/3。0/1 是碎片，详情不建队徽，列表动画会读取碎片进度。
// 与旧列表一样兼容字符串编号。签约资格仍由 signMember 校验。
// 市场和旧名人堂共用签入格式。调用方先各自核资格、查重及处理价格。
async function signTemplate(userId, dbEntry, ownedRows, p, price) {
  const mid = dbEntry.memberId;
  const dbQuality = dbEntry.quality || 3;
  const dbLine = dbEntry.line !== undefined ? dbEntry.line : getPlayerLine(mid);
  const ba = dbEntry.baseAttr || {};
  const st = calcPlayerStats(dbQuality, dbLine);
  const name = dbEntry.name || getPlayerName(mid);
  const pic = getPlayerPic(mid);
  const pos = dbEntry.position || getPlayerPosName(mid);
  const memberData = {
    userId, memberId: mid, name, pic, quality: dbQuality,
    type: dbEntry.type, line: dbLine, posX: 17, posName: pos,
    star: dbEntry.star || 0, maxStar: QUALITY_MAX_STAR[dbQuality] || 30, level: dbEntry.level || 1, exp: dbEntry.exp || 0,
    // 球衣号只给普通号（≠ 号码技能签名号）：授予签名号后号码技能才激活（2026-10-31 问题4）
    jerseyNum: incomingJersey(ownedRows, Math.floor(Math.random() * 99) + 1, dbEntry), foot: dbEntry.foot || 'R',
    speed: dbEntry.speed || 100, height: dbEntry.height || 175,
    skills: dbEntry.skills || {},
    hp: ba.hp || st.hp, att: ba.att || st.att, def: ba.def || st.def,
    keep: ba.keep || st.keep, kick: ba.kick || st.kick,
    intercept: ba.intercept || st.intercept, endure: ba.endure || st.endure,
    pass: ba.pass || st.pass, resist: ba.resist || st.resist,
    ability: dbEntry.ability || calcAbility(ba.hp ? ba : st, dbLine, dbQuality), price, isSigned: true,
    wake: dbEntry.wake || null, girlFriend: dbEntry.girlFriend || { zsFlag: 0 }, zsFlag: dbEntry.zsFlag || 0,
  };
  await db_upsert('members', { userId, memberId: mid }, memberData);
  const dropMember = buildSignMember({ ...memberData, _training: trainingPool(p) });
  dropMember.teamBadge = '';
  dropMember.zsFlag = memberData.zsFlag || 0;
  dropMember.memberNum = dropMember.jerseyNum || 1;
  dropMember.skills = convertSkills(dbEntry.skills);
  return dropMember;
}

function marketCardState(members, mid) {
  const hasSigned = members.some(m => String(m.memberId) === String(mid));
  return { state: hasSigned ? 3 : 2, hasSigned };
}

// gl_141:49–73。沿用生成名单的门槛，按卡的原生位置，不能按中文名或当前布阵判断。
function marketLeagueNeed(m) {
  const quality = Number(m.quality) || 1;
  if (quality <= 4) return 0;
  if (quality !== 5 && quality !== 6) return Infinity;
  const type = Number(m.type);
  const offset = type === 4 || type === 1 ? 0 : type === 0 ? 1 : 2;
  return (quality === 5 ? 2 : 5) + offset; // 红 E/D/C，金橙 B/A/S
}

async function readMarketLeague(userId) {
  const [league] = await db_get('league_progress', { userId });
  // 未建联赛的有效旧批次保留原资格。新批次从 F 档抽，有档异常不按缺档处理。
  if (!league) return null;
  const level = wholeCount(league.seasonLv);
  return level && level <= LEAGUE_DIFFICULTY.length ? level : 1;
}

const MARKET_LEAGUE_NAMES = { 2: 'E级联赛', 3: 'D级联赛', 4: 'C级联赛', 5: 'B级联赛', 6: 'A级联赛', 7: 'S级联赛' };
function marketHints(m, leagueLv, hasSigned) {
  const hints = {};
  const need = marketLeagueNeed(m);
  if (isHallKing(m.memberId) || !MARKET_LEAGUE_NAMES[need]) return hints;
  // 只表示联赛资格，持有、批次、仓位和余额仍在签约时另查。Lua 空串也会显示提示。
  hints.marketLeagueLevel = need;
  hints.marketEligible = leagueLv === null || leagueLv >= need;
  if (!hints.marketEligible && !hasSigned) hints.request = MARKET_LEAGUE_NAMES[need];
  // dc3adbd7:343–425。只读模板明确的特殊身份和第六技，不能把缺失时的兜底 100 当作证据。
  const special = wholeCount(m.specialMember);
  if (special === 1 || special === 2) hints.specialMember = special;
  if (typeof m.legendName === 'string' && m.legendName.trim()) hints.legendName = m.legendName;
  const ultimate = m.skills?.ultimate;
  const raw = m.ultimateFormation ?? ultimate?.formation;
  const fid = raw === 'all' ? ALL_FORMATION_ID : wholeCount(raw);
  if (ultimate?.action === 'formation_1' && FORMATION_ID_NAME[fid]) {
    hints.formationSkillName = FORMATION_ID_NAME[fid].replaceAll('-', '');
  }
  return hints;
}

async function marketMemberList(userId, refresh) {
  const leagueLv = await readMarketLeague(userId);
  const ids = await getOrCreateMarketBatch(userId, refresh, leagueLv ?? 1);
  const members = await db_get('members', { userId });
  const cards = await pickMarketMembers(4, ids);
  const templates = getMemberDB()?.memberById;
  for (const card of cards) {
    const state = marketCardState(members, card.id);
    Object.assign(card, state, marketHints(templates?.[card.id] || card, leagueLv, state.hasSigned));
  }
  return cards;
}

// 转会市场球员列表构建（MEMBER_DB 优先，fallback 到数据库）
async function pickMarketMembers(count, forceIds) {
  const _mdb = getMemberDB();
  let picked = [];
  if (_mdb && _mdb.memberById) {
    if (forceIds && forceIds.length > 0) {
      // 指定 id：市场批次持久化后按批次取人，保证多次请求名单一致
      picked = forceIds.map(id => _mdb.memberById[id]).filter(Boolean);
    }
    if (picked.length === 0) {
      const allMembers = Object.values(_mdb.memberById).filter(m => !isHallKing(m.memberId));
      const shuffled = allMembers.sort(() => Math.random() - 0.5);
      picked = shuffled.slice(0, count);
    }
  } else {
    // fallback: 从 members_db 取质量>=3的球员再随机
    let dbRows = await db_get('members_db', { quality: 3 });
    if (dbRows.length < count) {
      dbRows = await db_get('members_db', { quality: 2 });
    }
    if (dbRows.length > 0) {
      const shuffled = dbRows.filter(m => !isHallKing(m.memberId)).sort(() => Math.random() - 0.5);
      picked = shuffled.slice(0, count);
    }
  }
  const memberList = [];
  for (const m of picked) {
    const ba = m.baseAttr || {};
    // 价格用模板价（按品质 2 万 ~ 200 万），与 member@signMember 扣费口径一致
    const cost = m.price || QUALITY_BASE_PRICE[m.quality] || 20000;
    const skills = convertSkills(m.skills);
    memberList.push({
      id: m.memberId || m.id, memberId: m.memberId || m.id, name: m.name || '', pic: getPlayerPic(m.memberId || m.id),
      quality: m.quality || 1, ability: m.ability || calcAbility(ba, m.line !== undefined ? m.line : m.type, m.quality),
      type: m.type || 0, specialMember: 0, state: 0,
      cost, costType: 1, hasSigned: false, teamBadge: '', zsFlag: 0,
      countryBadge: '', mainland: '',
      foot: m.foot || 'R', star: m.star || 0, maxStar: m.maxStar || QUALITY_MAX_STAR[m.quality] || 30,
      memberNum: (() => { const nSk = (m.skills && m.skills.num) || {}; const nAction = parseInt(nSk.action) || 0; return nAction > 0 ? nAction : 1; })(), skills
    });
  }
  return memberList;
}

// 市场批次：同一批球员在「刷新」之前保持不变。
// 客户端购买动画（Market.lua.showBuyMemberAnim）会拿 buyMemberId 去当前市场列表里查人，
// 如果我们每次请求都随机换一批，动画就查不到 → slot4 为 nil → attempt to index a nil value。
const MARKET_BATCH_TTL = 10 * 60 * 1000;
function currentMarketBatch(raw, now) {
  let batch = raw;
  if (typeof raw === 'string') {
    try { batch = JSON.parse(raw); } catch { return null; }
  }
  if (!validCount(batch?.at) || !Array.isArray(batch.ids) || !batch.ids.length ||
      !batch.ids.every(id => wholeCount(id) > 0)) return null;
  const age = now - batch.at;
  if (age < 0 || age >= MARKET_BATCH_TTL) return null;
  const ids = batch.ids.filter(id => !isHallKing(id));
  return ids.length ? ids : null;
}

async function getOrCreateMarketBatch(userId, forceNew, leagueLv) {
  const rows = await db_get('players', { userId });
  const p = rows[0] || {};
  const now = Date.now();
  const idsInView = !forceNew && currentMarketBatch(p.marketBatch, now);
  if (idsInView) return idsInView;
  const mdb = getMemberDB();
  const lv = (p && p.level) || 1;
  let all = [];
  if (mdb && mdb.memberById) {
    all = Object.values(mdb.memberById)
      .filter(m => m && !m.hide && m.obtainable !== false && !isHallKing(m.memberId) && leagueLv >= marketLeagueNeed(m))
      .map(m => String(m.memberId));
  }
  // 已拥有的球员不再出现在市场（否则列表全是「已购买」）
  try {
    const ownedRows = await db_get('members', { userId });
    const owned = new Set(ownedRows.map(m => String(m.memberId)));
    const free = all.filter(id => !owned.has(String(id)));
    console.log('[MARKET_BATCH] userId=' + userId + ' playerLv=' + lv + ' leagueLv=' + leagueLv + ' owned=' + owned.size + ' pool=' + all.length + ' free=' + free.length);
    if (free.length >= 5) all = free;
  } catch (e) {
    console.log('[MARKET_BATCH] owned filter failed: ' + e.message);
  }
  const ids = [];
  let guard = 0;
  while (ids.length < 5 && all.length > 0 && guard++ < 200) {
    const id = all[Math.floor(Math.random() * all.length)];
    if (!ids.includes(id)) ids.push(id);
  }
  await db_update('players', { userId }, { marketBatch: { ids, at: now } });
  return ids;
}

function posForType(type, position) {
  const pos = position || '';
  if (type === 0) return 'GK';
  if (type === 1) return pos.includes('LB') ? 'LB' : pos.includes('RB') ? 'RB' : 'CB';
  if (type === 2) return 'DM';
  if (type === 3) return pos.includes('LM') ? 'LM' : pos.includes('RM') ? 'RM' : 'AM';
  if (type === 4) return 'ST';
  return pos || 'CM';
}


// 私教模板查询（转生时写入 wake.coachId，这里回带四维信息给客户端）
let PRI_COACH_CACHE = null;
function getPriCoachTemplate(coachId) {
  if (!coachId) return null;
  if (!PRI_COACH_CACHE) {
    PRI_COACH_CACHE = {};
    try {
      const fs = require('fs');
      const path = require('path');
      const raw = fs.readFileSync(path.join(__dirname, '..', 'data', 'pri_coaches.data.json'), 'utf8');
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try { const c = JSON.parse(line); PRI_COACH_CACHE[c.coachId] = c; } catch (e) {}
      }
    } catch (e) { PRI_COACH_CACHE = {}; }
  }
  return PRI_COACH_CACHE[coachId] || null;
}

function buildFullMemberInfo(dbData, userData, allLegendEquips, equipBag, player = {}) {
  equipBag ??= growthRecord(player.equipBag) || {};
  const relation = trainingRelation(userData);
  // 破损的穿戴 JSON 不传给属性计算。仅对展示副本置空，原记录仍阻止消耗。
  const worn = growthRecord(userData?.equip);
  const u = { ...userData, ...(userData?.quality != null ? starProgress(userData) : {}),
    equip: worn || {}, girlFriend: relation, zsFlag: relation?.zsFlag ?? 0 };
  const d = dbData || {};
  const mid = d.memberId || u.memberId || 0;
  const name = u.name || d.name || getPlayerName(mid);
  const pic = getPlayerPic(mid, u.pic);
  const q = u.quality || d.quality || 1;
  const isOwned = !!u.memberId; // 有 user 数据 = 已拥有
  const star = u.star !== undefined ? u.star : (d.star !== undefined ? d.star : 0);
  const maxS = u.maxStar || QUALITY_MAX_STAR[q] || 30;   // 突破增长后以 DB 为准
  const positionLine = isOwned ? growthLine(u) : lineForType(d.type, d.position);
  const line = positionLine ?? 2;
  const x = u.posX || 17;
  const ba = d.baseAttr || {};
  const st = calcPlayerStats(q, line);

  // 重算属性：基础 + 装备 + 训练 + 觉醒
  const { total: ta, additional: addAttr, ability: calcAb, equipBonus: eb } = calcTotalAttributes(u, d);
  // 89fe608c:3850 分列显示主值和装备加成，主值应包含培养。只改下发值，不写回基础属性。
  const shown = k => ta[k] - addAttr[k];

  const memberAttType = memberAttTypeOf(u, d);
  const rawSkills = formationSkills(u, d);
  const { assignedNum, jerseyNum, numAction, numSkillOpen, numSkillName, canActive } = jerseyStatus(u, rawSkills, star, q);
  const wake = parseWake(u.wake);
  const _rebornFlag = relation?.zsFlag === 4;
  let skills = buildDetailSkillsArray(trainingResistance(u, d, rawSkills), star, q, {
    reborn: _rebornFlag, wake,
    selfName: relationOwner(d, rawSkills), jerseyNum: assignedNum,
    recommandAdd: u.recommandAdd !== undefined ? u.recommandAdd : (d.recommandAdd || 0),
    type: u.type !== undefined ? u.type : d.type,
  });
  showStudy(skills, userData, equipBag);
  // 技能解锁：只看强化星级（SLOT_UNLOCK_STAR：主动+1/被动+2/号码+4/关系+7/状态+9/奥义+11）。
  // 品质通过「强化上限」间接限制：Q1 maxStar=1 → 只有主动；Q2=2 → +被动；Q3=4 → +号码；
  // Q4=7 → +关系；Q5=11 → +状态；Q6=16 → +奥义。
  // 之前用「品质→槽位数」的重建表（Q1=1…Q5=6,Q6=6）导致 Q6/0 星球员六个技能全显示成已解锁，
  // 客户端就画出 6 张可用技能卡（号码技能强化 0 也能点升级）。
  const awake = wake.awake || {};
  const addSkill = evolutionBranch(wake);
  const evolved = evolutionState(awake.skillEvolved);
  const nowAddLv = Number(wake.nowAddLv || 0);
  const awakeNowAddEndure = awake.nowAddEndure ?? wake.nowAddEndure ?? 0;
  const potential = potentialLevel(q, wake);
  const awakeNowAddLv = awake.nowAddLv || 0;
  const breakStar = Number(wake.breakStar || 0);
  const breakStarItemNum = currentTickets(u, u.wake, starTickets(player.breakStarItems)).total;
  const skillPoint = u.skillPoint ?? star;   // 每强化 1 级 +1 技能点
  const slotNames = ['active', 'passive', 'num', 'group', 'state', 'ultimate'];
  skills = skills.map((sk, i) => {
    const slotName = sk.slot || slotNames[i] || '';
    const unlockStar = SLOT_UNLOCK_STAR[slotName] || 0; // 解锁该槽需要的强化星级
    const shouldActivate = (star || 0) >= unlockStar;
    // 优先使用玩家选择的变体 action（activeVariant），否则用基础 action
    const slotRaw = rawSkills[slotName] || {};
    const action = _rebornFlag && (slotName === 'state' || slotName === 'ultimate') ? sk.action :
      playerSkillAction(slotName, slotRaw, star, evolutionBranch(wake), wake.awake?.skillEvolved) || sk.action;
    // 用变体 action 的 config name 覆盖基础名
    // 只有玩家真的选了进修分支（activeVariant）才用分支名；否则保留基础技能名（如 精准抽射）
    const evolvedCfg = (learnedVariant(slotRaw) && action !== sk.action) ? getSkillConfig(slotName, action) : null;
    const skName = evolvedCfg ? evolvedCfg.name : sk.name;
    const skLv = sk.lv || 1;
    // 描述必须跟着「当前生效的 action + 当前等级」重算；只换 name 不换 intro 的话，
    // 面板会一直显示基础技能的 Lv1 文案（用户反馈第 4/6 条）。
    const skIntro = evolvedCfg
      ? renderSkillIntro(slotName, evolvedCfg, skLv, action, { selfName: relationOwner(d, rawSkills), jerseyNum: assignedNum })
      : sk.skillIntro;
    // 保留 buildDetailSkillsArray 设置的 canUpgrade (3=有变体技能)，否则按常规逻辑
    const slotMaxLv = SLOT_MAX_LEVEL[slotName] || 12;
    const effectiveMax = (typeof star === 'number' && star > 0 && star < slotMaxLv) ? star : slotMaxLv;
    let canUpgradeVal = sk.canUpgrade;
    if (canUpgradeVal === 0 || canUpgradeVal === 1) {
      canUpgradeVal = (shouldActivate && skLv < effectiveMax) ? 1 : 0;
    }
    // 客户端「强化+%s可升级」读 needStar：下一级需要的强化等级（= 技能等级+1，受槽位上限约束）
    const needStar = Math.min(skLv + 1, slotMaxLv);
    // 变体技能使用固定解锁等级，普通技能用 skLv+1
    const upgradeSkillNeedLv = sk.upgradeSkillNeedLv || ADVANCE_UNLOCK_LV;
    // cost：升级一次消耗的技能点数（客户端黄点动画判定 slot2.cost <= member.skillPoint）
    return { ...sk, isActivate: shouldActivate, activateState: shouldActivate ? 1 : 0, state: shouldActivate ? 1 : 3, action, name: skName, skillName: skName, intro: skIntro, skillIntro: skIntro, needStar, openStar: unlockStar, lv: skLv, canUpgrade: canUpgradeVal, upgradeSkillNeedLv, skillPoint, cost: 1 };
  });
  // 最终奥义：把「使用任意阵型」改成该球员实际适配的阵型（与实战门槛一致）
  skills = applyRecommendation(u, applyUltimateFormationText(skills, d));

  // 训练属性（客户端属性培养面板读 member.trainAttributes[8]，索引与 talentAttribute 一致）
  const trainAttributes = trainingValues(u) || Array(8).fill(0);
  // 身价：基础价（用户值/模板值/品质基准）+ 强化加成（每级强化 +5% 基础价）TODO_VERIFY
  const _basePrice = Number(u.price) || Number(d.price) || (q * 50000);
  const price = _basePrice + Math.round(_basePrice * 0.05 * (star || 0));
  // +5 开启属性培养。只使用球员实际评级和推荐属性，不以品质作为下限。
  const recommandAdd = validCount(u.recommandAdd) && Number(u.recommandAdd) < 8
    ? Number(u.recommandAdd) : getDefaultRecommandAdd(u.type !== undefined ? u.type : d.type, d);
  const worthLv = worthLvVisible(star, resolveWorthLv(trainAttributes[recommandAdd], star, u.worthLv, q, recommandAdd));
  for (const sk of skills) if (sk.currWorthLv !== undefined) sk.currWorthLv = worthLv;
  const talentPoint = validCount(u.talentPoint) ? Number(u.talentPoint) : getTalentPoint(q, star);
  const talentMax = attrCapUnits(star);

  // 觉醒状态：已转生（zsFlag=4 ReBorn）且强化达到当前上限
  // 客户端 playerDetail.awakeBtn.tip1「转生球员强化至满级后开启」
  const realStarForWake = getRealStar(star, wake);
  const awakeConditionOk = _rebornFlag && !!u.wake && realStarForWake >= 22;
  const awakeConditionReason = awakeConditionOk ? '' : (!_rebornFlag ? '球员尚未转生' :
    u.wake ? '强化未达上限' : '球员成长记录异常');

  // breakState 计算（2026-10-31 用户口径）：满级 + 有突破道具 → 突破按钮。
  // 「对于强化至满级的球员……就算获得了突破道具，也应该是突破按钮而不是强化按钮」。
  // 2026-10-30 曾要求「装备栏满 + 突破道具」才显示；现按用户口径只看道具。
  // 普通槽无需装满，核对已穿装备和突破材料。
  // 满级且**没**道具 → 回 0 且整栏隐藏（用户口径「不应该显示装备栏的槽位」；
  // 强化按钮由客户端 realStar==maxStar 自行隐藏，89fe608c:3597/3637）。
  const _maxEquipSlots = QUALITY_EQUIP_SLOTS[q] || 1;
  let _posGroup = 'df';
  for (const [_pg, _lines] of Object.entries(POSGROUP_LINE)) {
    if (_lines.includes(line)) { _posGroup = _pg; break; }
  }
  // 装备定义查找必须带位置组（2026-11-01 用户问题2「门将强化对应前场装备」）。
  // allEquipDefs 生成顺序是 fw→df→gk，只按 pos/quality 找会让门将/后卫的空槽
  // 命中前场那条定义 → 名字、图标、获取途径全错。
  const _findEquipDef = (pos, quality) => (
    allEquipDefs.find(e => e.pos === pos && e.quality === quality && e.posGroup === _posGroup)
    || allEquipDefs.find(e => e.pos === pos && e.quality === quality)
    || null
  );
  const { def: _breakEquip, ready: _breakItemReady } =
    resolveBreakMaterial(equipBag || {}, q, breakStar, _posGroup);
  const _isMaxStar = realStarForWake >= maxS;
  const _breakState = (() => {
    const ticketOnly = q === 6 && breakStar === 1 && realStarForWake === 19 && breakStarItemNum > 0;
    if (positionLine == null || !_isMaxStar || !(_breakItemReady || ticketOnly) || realStarForWake >= 22) return 0;
    if (!atBreakGate(q, realStarForWake, maxS, u.wake)) return 0;
    if (BREAK_RULES.loseEquip && wornCount(worn, _maxEquipSlots, _posGroup) < 0) return 0;
    if (q < 6) return 1;
    return breakStar >= 1 ? 3 : 1;
  })();
  // 89fe608c:2597 自行乘 100，客户端接收 0~1 的小数。
  const _breakRate = breakRatePercent(q, breakStar, wake.breakFailCount) / 100;

  // 构建 girlFriend 对象（客户端读取 girlFriend.zsFlag 判断转生状态）
  // 从 cheerDating 构造基础数据，合并已存储的 girlFriend 扩展数据
  const gfData = u.girlFriend || null;
  const gfZsFlag = (gfData && gfData.zsFlag !== undefined) ? gfData.zsFlag : (u.zsFlag || 0);
  const girlFriend = {
    zsFlag: gfZsFlag,
    girlId: (gfData && gfData.girlId) || 0,
    cheerid: (gfData && gfData.cheerid) || 0,
    name: gfData?.name || '', pic: gfData?.pic || '', pic1: gfData?.pic || '', quality: gfData?.quality || 0,
    score: (gfData && gfData.score) || 0, maxScore: (gfData && gfData.maxScore) || 100,
    skill: (gfData && gfData.skill) || null, skillrate: (gfData && gfData.skillrate) || 0, skillIndex: (gfData && gfData.skillIndex) || 0,
    ...privateTrainingStatus(u, d),
    size: (gfData && gfData.size) || 0, sizemin: (gfData && gfData.sizemin) || 0, sizemax: (gfData && gfData.sizemax) || 0,
    blood: (gfData && gfData.blood) || 0, bloodmin: (gfData && gfData.bloodmin) || 0, bloodmax: (gfData && gfData.bloodmax) || 0,
    character: (gfData && gfData.character) || 0,
    star: (gfData && gfData.star) || 0, starrate: (gfData && gfData.starrate) || 0, starRateUp: (gfData && gfData.starRateUp) || false,
  };

  return {
    id: mid, memberId: mid, name, realName: getPlayerRealName(mid), pic, quality: q, star, maxStar: maxS, realStar: realStarForWake,
    type: u.type !== undefined ? u.type : (d.type || 0), memberType: u.type !== undefined ? u.type : (d.type || 0), foot: u.foot || d.foot || 'R',
    height: d.height || 180, speed: d.speed || 100,
    num: jerseyNum, jerseyNum, line, x, posName: canonPosName(u.posName || u.position, u.type !== undefined ? u.type : (d.type || 0)),
    hp: shown('hp'), att: shown('att'), def: shown('def'), keep: shown('keep'), kick: shown('kick'),
    intercept: shown('intercept'), endure: potential, pass: shown('pass'), resist: shown('resist'),
    ability: calcAb,
    additionalAtt: addAttr.att, additionalDef: addAttr.def, additionalHp: addAttr.hp,
    additionalPass: addAttr.pass, additionalEndure: addAttr.endure,
    additionalIntercept: addAttr.intercept, additionalKick: addAttr.kick,
    additionalKeep: addAttr.keep, additionalResist: addAttr.resist,
    rentAttribute: eb ? [eb.hp,eb.att,eb.kick,eb.pass,eb.def,eb.keep,eb.intercept,eb.resist].join(',') : '0,0,0,0,0,0,0,0',
    talentAttribute: trainAttributes.join(','), talentUp: u._talentUp || '',
    talentPoint, talentMax, rentMax: 0,
    ...trainingQuote(u, player),
    increaseQualityRate: _breakRate, increaseQualityState: _breakState, increaseQualityCost: u.increaseQualityCost || 0,
    breakStar, breakStarItemNum, breakState: _breakState, breakCost: 0,
    popQualityWindow: true, zsFlag: u.zsFlag || 0,
    wake: {
      // d8f9750f:366 以潜力等级选图，89fe608c:241 以同一刻度计算预览；内层 awake 仍存加值。
      nowAddLv, nowAddEndure: potential, minAddEndure: Math.min(10, potential + 1), maxAddEndure: 10,
      addEndureCost: wholeCount(wake.addEndureCost), addEndureScore: wholeCount(awake.addEndureScore), addEndureScoreMax: wholeCount(awake.addEndureScoreMax) || 100,
      addEndureState: _rebornFlag && awakeNowAddEndure < 5, addEndureSeq: awakeConditionOk, addEndureSeqReason: awakeConditionReason, addEndureTicket: wholeCount(player.addEndureTicket),
      minAddLv: Math.min(8, nowAddLv + 1), addLvCost: wholeCount(wake.addLvCost), addLvScore: wholeCount(awake.addLvScore), addLvScoreMax: wholeCount(awake.addLvScoreMax) || 100,
      addLvState: _rebornFlag && nowAddLv < 8, addLvSeq: awakeConditionOk, addLvSeqReason: awakeConditionReason, addLvTicket: wholeCount(player.addLvTicket),
      addSkill, addSkillCost: wholeCount(wake.addSkillCost), addSkillScore: wholeCount(awake.addSkillScore), addSkillScoreMax: wholeCount(awake.addSkillScoreMax) || 100,
      addSkillState: _rebornFlag && addSkill > 0 && evolved === false, addSkillSeq: awakeConditionOk, addSkillSeqReason: awakeConditionReason, addSkillTicket: wholeCount(player.addSkillTicket),
      // 89fe608c:3546 把 addSkillRate 当作已完成标记。Lua 里 0 也为真，待进化时不能传。
      addSkillRate: _rebornFlag && (!addSkill || !evolved) ? undefined : awake.addSkillRate || 0,
      wakeCost: wholeCount(wake.wakeCost), wakeScore: wholeCount(awake.wakeScore), wakeScoreMax: wholeCount(awake.wakeScoreMax) || 100,
      wakeState: _rebornFlag && !awake.extraActiveSkillTimes, wakeSeq: awakeConditionOk, wakeSeqReason: awakeConditionReason, wakeTicket: wholeCount(player.wakeTicket),
      random56Cost: 0,
      // inheritFlag 只有真正转生继承（=1）才发：客户端 cc2d4c20:157 `if slot1.wake.inheritFlag then`
      // 是真值判断，Lua 里 0 也是真值 → 发 0 会让 realStar = star - 10，满级判定失效（2026-10-31 问题1根因）。
      ...(wake.inheritFlag ? { inheritFlag: wake.inheritFlag } : {}),
      coachId: wake.coachId || 0, evolveBranch: evolutionBranch(wake),
      coach: getPriCoachTemplate(wake.coachId),
      breakStar, breakState: _breakState, breakStarItemNum,
      increaseQualityRate: _breakRate,
      awake: { ...awake, nowAddEndure: awakeNowAddEndure, nowAddLv: awakeNowAddLv, extraActiveSkillTimes: awake.extraActiveSkillTimes || 0 },
    }, skills,
    // 客户端升星动画 PlayerDetail.upgradeEffect（89fe608c:2254）会读
    // `member.newSkills[#member.newSkills]` 来展示「本次强化获得的技能」，
    // 传 null 会直接索引 nil → 动画中断、加载遮罩 3 秒后弹「加载超时」。
    // 客户端其实会自己 diff 出 newSkills（Member.updateSkills cc2d4c20:511-535：
    // 同 id 的技能 isActivate 由 0 翻 1 就算「新获得」），所以**强化后把对应槽
    // activateState 翻成 1 才是真正的关键**；这里再按「本次强化解锁的槽」兜一份，
    // 保证升级动画展示的就是刚学会的技能（教程 t15「强化+1 获得主动技能」的演示）。
    newSkills: (() => {
      const justUnlocked = (Array.isArray(skills) ? skills : []).filter(sk => (sk.openStar || 0) === (star || 0) && sk.activateState === 1);
      if (justUnlocked.length > 0) return justUnlocked;
      return (Array.isArray(skills) && skills.length > 0) ? [skills[skills.length - 1]] : [];
    })(),
    ...((() => {
      // 当前阶段满级显示突破框。真实 +22 已无下一次突破，原版空槽才会打开私教入口。
      if (_isMaxStar) {
        const slots = realStarForWake < 22 ? breakDisplaySlots(_breakEquip, _breakItemReady, q, wake.breakFailCount) : [];
        return { equipList: slots, equipSlots: slots };
      }
      const equipData = u.equip;
      const slots = [];
      const maxEquipSlots = QUALITY_EQUIP_SLOTS[q] || 1;
      for (let i = 1; i <= maxEquipSlots; i++) {
        const saved = equipData[i];
        if (saved && saved.id) {
          const item = normalizeEquipLook({ ...saved });
          // 已穿戴装备：按 ID 查找定义
          const eqDef = allEquipDefs.find(e => e.id === item.id) || _findEquipDef(i, item.quality || 1);
          // dropSource 优先用定义表重算（2026-10-31 问题2：老存档旧格式短路出空获取途径）
          const dropSrc = (eqDef && eqDef.dropSource && eqDef.dropSource.length > 0) ? eqDef.dropSource : ((item.dropSource && item.dropSource.length > 0) ? item.dropSource : []);
          const intro = item.intro || (eqDef ? eqDef.intro : '');
          const equipIntro = item.equipIntro || (eqDef ? eqDef.equipIntro : '');
          slots.push({ id: item.id, name: item.name || '', pic: item.pic || '', quality: item.quality || 1, type: item.type || 5, pos: i, posGroup: item.posGroup || (eqDef ? eqDef.posGroup : ''), starLevel: item.starLevel || (eqDef ? eqDef.starLevel : 0), state: item.state || 1, att: item.att || 0, def: item.def || 0, hp: item.hp || 0, keep: item.keep || 0, pass: item.pass || 0, shoot: item.shoot || item.kick || 0, intercept: item.intercept || 0, endure: item.endure || 0, resist: item.resist || 0, kick: item.kick || 0, num: item.num || 1, intro, equipIntro, intro2: item.intro2 || equipIntro, useLevel: item.userlv || (eqDef ? eqDef.userlv : 1), dropSource: dropSrc, source: dropSrc });
        } else {
          // 空槽位：检查背包中是否有可装备的装备（排除碎片条目，碎片走下方合成槽位）
          const bag = equipBag || {};
          const canEquipItem = positionLine == null ? null : availableEquip(bag, i, _posGroup, realStarForWake + 1);
          if (canEquipItem) {
            // 背包条目也归一化（2026-10-31 问题2：旧快照会盖住新名字/新描述）
            normalizeEquipLook(canEquipItem);
            // 背包中有可装备的装备：返回 state=2 (canEquip)
            const eqDef = allEquipDefs.find(e => e.id === canEquipItem.id) || _findEquipDef(i, canEquipItem.quality || 1);
            const dropSrc = (eqDef && eqDef.dropSource && eqDef.dropSource.length > 0) ? eqDef.dropSource : ((canEquipItem.dropSource && canEquipItem.dropSource.length > 0) ? canEquipItem.dropSource : []);
            slots.push({ id: canEquipItem.id, name: canEquipItem.name || '', pic: canEquipItem.pic || '', quality: canEquipItem.quality || 1, type: canEquipItem.type || 5, pos: i, posGroup: canEquipItem.posGroup || (eqDef ? eqDef.posGroup : ''), starLevel: canEquipItem.starLevel || (eqDef ? eqDef.starLevel : 0), state: 2, att: canEquipItem.att || 0, def: canEquipItem.def || 0, hp: canEquipItem.hp || 0, keep: canEquipItem.keep || 0, pass: canEquipItem.pass || 0, shoot: canEquipItem.shoot || canEquipItem.kick || 0, intercept: canEquipItem.intercept || 0, endure: canEquipItem.endure || 0, resist: canEquipItem.resist || 0, kick: canEquipItem.kick || 0, num: canEquipItem.num || 1, intro: canEquipItem.intro || (eqDef ? eqDef.intro : ''), equipIntro: canEquipItem.equipIntro || (eqDef ? eqDef.equipIntro : ''), intro2: canEquipItem.intro2 || canEquipItem.equipIntro || (eqDef ? eqDef.equipIntro : ''), useLevel: canEquipItem.userlv || (eqDef ? eqDef.userlv : 1), dropSource: dropSrc, source: dropSrc });
          } else {
            slots.push(nextEquipSlot(bag, i, _posGroup, realStarForWake + 1));
          }
        }
      }
      return { equipList: slots, equipSlots: slots };
    })()),
    // canUpdate → 客户端 member.canUpgrade（cc2d4c20:328-329），驱动强化按钮高亮
    //（89fe608c:3974）与新手教程「可强化」判定（b58c65fb:934）。
    // 2026-10-31 用户口径：满级球员的强化按钮「不应该存在且高亮」→ 满级必须 false。
    canUpdate: isOwned && u.wake !== null && !_isMaxStar, legend: u.legend || null, relationId: u.relationId || d.relationId || 0, relation: u.relation || d.relation || null,
    club: memberClubs(u.memberId ? u : d).join('、'), clubs: memberClubs(u.memberId ? u : d),
    needMember: relationPartnerId(u, d, rawSkills, star),
    memberNum: jerseyNum, activeNum: numAction > 0 ? numAction : (u.activeNum || 0),
    skillPoint, upgradeSkillCost: u.upgradeSkillCost || 50, forgetSkillCost: u.forgetSkillCost || 0,
    price, trainAttributes, skillName: skills.find(sk => sk.slot === 'group')?.skillName || '',
    skillIntro: skills.find(sk => sk.slot === 'group')?.skillIntro || '',
    memberAttType, attType: memberAttType,
    extraAttribute: trainAttributes.join(','),
    skillAwake: awake.extraActiveSkillTimes || 0, zs: u.zs || 0,
    numberSkillTask: numSkillOpen ? assignedNum : 0,
    numSkillName, canActive, numSkillOpen,
    sceneEffect: (() => { const ult = (rawSkills && rawSkills.ultimate) || {}; const cfg = ult.action ? require('../skill-config').ULTIMATE_SKILLS[ult.action] : null; return cfg && cfg.effect ? cfg.effect : null; })(),
    worthLv, nextWorthLv: worthLv + 1,
    needAtb: worthNeedAtb(trainAttributes[recommandAdd] || 0, star, worthLv, recommandAdd),
    addWorth: calcAddWorth(worthLv),
    isTeacher: !!u.isTeacher || (Number(q) === 5 && realStarForWake === 11 && maxS === 11), hasStudent: u.hasStudent || false, upgradeSkillFlag: (u.upgradeSkillFlag !== undefined ? u.upgradeSkillFlag : 1),
    ...require('../legend-equipment').legendPanel(userData || {}, player.legendEquips ?? allLegendEquips ?? u._allLegendEquips),
    teamBadge: u.teamBadge || null, changeTeamState: u.changeTeamState || 0,
    girlFriend,
    maxAutoTrainTimes: u.maxAutoTrainTimes || 0, attrsSelectInfo: u.attrsSelectInfo || '11111111',
    changeRecommandState: isOwned && recommendationOpen(userData) ? 1 : 0, changeRecommandCost: 0, changeTeamCost: u.changeTeamCost || 0,
    upgradeTalentPoint: u.upgradeTalentPoint || 0, recommandAdd, specialMember: u.specialMember || 0,
    canCommunicate: isOwned && !!relation && canExchange(u), hasCommunicateList: !!u.hasCommunicateList,
    team: memberClubs(u.memberId ? u : d)[0] || u.team || '', isNew: u.isNew || false, dirty: u.dirty || false,
    inheritFlag: u.inheritFlag || 0,
  };
}

// dc3adbd7:540–574，1 显示可挂牌，0 显示撤回或已有报价。旧库存的 saleState 用相反语义。
function marketRosterState(row, canTrade) {
  return canTrade || hasListing(row) || row.saleState === 1 || row.saleState === '1' ? 0 : 1;
}

// 只有本次功能生成的凭据才可恢复原签约标记。旧 saleState 和旧未签卡只读。
function hasListing(m) {
  const hold = m.marketListing;
  return m.isSigned === false && hold?.memberId === m.memberId &&
    [true,1,'1'].includes(hold?.signed);
}

async function listingBlocked(p, m, all, recalling) {
  const id = Number(m.memberId);
  if (!recalling && await require('./friends').loanReserved(p.userId,id)) return '请先结束该球员的外租';
  if (Number(p.clubDispatchMemberId) === id) return '请先撤回公会派遣';
  const number = assignedJersey(m);
  if (number && all.some(r => r !== m && (signedForNumbers(r) || hasListing(r)) && assignedJersey(r) === number)) {
    return '球衣号码已被占用，请先核对号码';
  }
  const trade = growthRecord(p.tradeEvent), negotiation = growthRecord(p.activeTrade);
  if (!trade || !negotiation || (Number(trade.state) === 1 && Number(trade.id) === id) ||
      Number(negotiation.memberId) === id || ![undefined,null,0,'0',false].includes(m.saleState)) {
    return '转会状态有变，请刷新';
  }
  let dating = p.cheerDating ?? [];
  if (typeof dating === 'string') {
    try { dating = JSON.parse(dating); } catch { return '请先核对私教训练记录'; }
  }
  if (!Array.isArray(dating) || dating.some(r => Number(r?.memberId) === id) ||
      m._trainResult != null || m._talentUp != null || m.rented || m.isInMatch) {
    return '在训、租借或比赛中的球员无法变更挂牌';
  }
  if (!recalling) {
    const signed = all.filter(r => [true,1,'1'].includes(r.isSigned));
    if (new Set(signed.map(r => Number(r.memberId))).size <= 11) return '球队至少保留11名球员';
    const fid = isTutorialGuideStep(p.guideStep) && !p.formationChanged ? TUTORIAL_FORMATION_ID : Number(p.formationId) || 1;
    if (getFull11Players(p.guideStep, signed, fid, p.formationMembers).some(r => Number(r.memberId) === id)) {
      return '请先将该球员换下首发';
    }
  }
  const ms = require('../match-engine').getMS(p.userId);
  const pending = await db_get('match_sessions', { userId:p.userId });
  const [ladder] = await db_get('pvp_state', { userId:p.userId });
  const matchId = ladder?.lastMatchId ?? ([true,1,'1'].includes(ladder?.signUp) && ladder.rival?.matchId);
  if (pending.some(s => !s.result) || ms.activityArmyId != null ||
      (ms.matchKind && ms._roster?.att?.some(r => Number(r.memberId ?? r.id) === id)) ||
      (matchId && !(Array.isArray(ladder.history) && ladder.history.some(r => r?.matchId === matchId)))) {
    return '请先完成当前比赛';
  }
}

function signedForNumbers(row) {
  return row.isSigned !== false && row.isSigned !== 0 && row.isSigned !== '0';
}

// 市场、回购和探索共用真实名单。挂牌只暂离，必须为撤回保留原仓位。
function canAddSquadMember(player, members) {
  if (!player || !Array.isArray(members)) return false;
  const capacity = player.capacity == null ? 30 : wholeCount(player.capacity);
  return members.filter(m => signedForNumbers(m) || hasListing(m)).length < capacity;
}

async function rosterInventory(userId) {
  const [player = {}] = await db_get('players', { userId });
  return { _equipBag: previewEquipBag(player.equipBag), _breakStarItems: starTickets(player.breakStarItems),
    _training: trainingPool(player), _allLegendEquips: player.legendEquips ?? null };
}

function rosterCard(row, inventory) {
  return buildGrowthCard({ ...row, ...starProgress(row), ...inventory, _isOwned: true, _equip: row.equip, x: row.posX,
    keep: row.keep ?? row.keepStat, pass: row.pass ?? row.passStat }, row);
}

// 4967ac3e:200–234, 257–282, 478–480。选择器以列表或换号回包的 num 为起点，
// 只从 members 查实际持有人。未授号时避开所有已用号码和本人的技能号码。
function jerseyPreviews(rows) {
  const members = [];
  const teamNumInfo = rows.map(m => {
    const skills = formationSkills(m, getMemberDB()?.getMemberData(m.memberId) || {});
    const { assignedNum, numAction, numSkillName, canActive } = jerseyStatus(m, skills, m.star, m.quality);
    const name = m.name || getPlayerName(m.memberId);
    if (assignedNum) members.push({ id: m.memberId, num: assignedNum, name });
    return { memberId: m.memberId, name, num: assignedNum, activeNum: numAction, canActive, numSkillName };
  });
  const free = availableJerseys(teamNumInfo);
  for (const entry of teamNumInfo) {
    if (entry.num) continue;
    const next = free.findIndex(n => n !== entry.activeNum);
    if (next >= 0) entry.num = free.splice(next,1)[0];
  }
  return { members, teamNumInfo };
}

function availableJerseys(teamNumInfo) {
  const used = new Set(teamNumInfo.map(m => m.num));
  // 优先给其他人留出可直接授予的技能号，满队时再用其余空号。
  const wanted = new Set(teamNumInfo.filter(m => m.canActive).map(m => m.activeNum));
  const free = Array.from({length:99}, (_,i) => i + 1).filter(n => !used.has(n));
  free.sort((a,b) => Number(wanted.has(a)) - Number(wanted.has(b)));
  return free;
}

// 只更新下发副本，不使用预览号计算技能或写回球员记录。
function displayJersey(card, number) {
  card.num = card.memberNum = card.jerseyNum = number;
  return card;
}

function numberCard(row, inventory) {
  const card = rosterCard(row, inventory);
  card.teamBadge = '';
  return card;
}

// 10cec43f:566、618–625。两人换号同一事务落库，不能把页面占位号当作可交换的旧号。
async function changeJersey(action, userId, mid, requested) {
  const reject = (msg, errorCode = 1) => ({ state: 0, data: { state: 0, errorCode, msg } });
  const all = await db_get('members', { userId });
  const rows = all.filter(signedForNumbers);
  const matches = rows.filter(m => Number(m.memberId) === mid);
  if (!mid || matches.length !== 1) return reject('请先选择已签约球员');
  const m = matches[0];
  const automatic = action === 'team@active';
  const grant = action === 'member@grantNumber';
  let num = requested;
  // 4967ac3e:344 的 grantNumber 可以省略号码，主动换号必须有明确目标。
  if (automatic || (grant && requested === undefined)) {
    const skills = formationSkills(m, getMemberDB()?.getMemberData(mid) || {});
    const status = jerseyStatus(m, skills, m.star, m.quality);
    if (automatic && !status.canActive && !status.numSkillOpen) return reject('号码技能尚未解锁', 3);
    num = status.numAction;
  }
  if (!num || num < 1 || num > 99) return reject('球衣号码无效', 3);
  if (all.some(r => hasListing(r) && assignedJersey(r) === num)) return reject('该号码由挂牌球员保留');
  const previous = assignedJersey(m);
  const holders = rows.filter(r => r !== m && assignedJersey(r) === num);
  if (holders.length > 1 || (holders.length && previous && rows.some(r => r !== m && assignedJersey(r) === previous))) {
    return reject('球衣号码归属不唯一，未修改');
  }
  const conflict = holders[0];
  // 继承锁定的是球衣的实际持有者。另一人换入同号也不能绕过锁定。
  const inherited = row => row && [8,10,11].includes(wholeCount(row.legendNum)) &&
    [true,1,'1'].includes(growthRecord(row.wake)?.inheritFlag);
  if ((previous!==num && inherited(m)) || inherited(conflict)) return reject('继承后的传奇球衣号码不可更换');
  // 原包只刷新 own 和 target。取走别人的预览号也需要刷新那张卡，但不交换或写卡。
  const before = jerseyPreviews(rows).teamNumInfo;
  const previewIndex = !conflict && previous !== num
    ? before.findIndex((entry, i) => rows[i] !== m && entry.num === num) : -1;
  const inventory = await rosterInventory(userId);
  const save = async (row, value) => {
    const patch = { jerseyNum: value };
    if (Object.hasOwn(row, 'num')) patch.num = value;
    const updated = await db_update('members', { userId, memberId: row.memberId }, patch);
    if (!updated) throw new Error('球衣号码写入失败');
    return numberCard(updated, inventory);
  };
  return matchTransaction(async () => {
    let target = conflict ? await save(conflict, previous) : null;
    const own = previous === num ? numberCard(m, inventory) : await save(m, num);
    if ((conflict && !previous) || previewIndex >= 0) {
      target ??= numberCard(rows[previewIndex], inventory);
      // 其余卡片在客户端上仍保留换号前的预览，不能按新顺序整体重排。
      const kept = before.filter(e => e.memberId !== m.memberId && e.memberId !== target.memberId);
      const free = availableJerseys([...kept, own, { ...target, num: 0 }]);
      displayJersey(target, free.find(n => n !== target.activeNum) || 0);
    }
    await applyBreakSources(userId, null, [own.equipList?.[0], target?.equipList?.[0]]);
    if (!automatic && !grant) return { state: 1, data: { own, target } };
    const [gkNum, dfNum, dmNum, amNum, fwNum] = [0,1,2,3,4].map(n => rows.filter(r => r.line === n).length);
    const counts = { fwNum, amNum, mfNum: dmNum + amNum, dmNum, dfNum, gkNum };
    if (grant) return { state: 1, data: { id: own.memberId, name: own.name, pic: own.pic,
      memberNum: own.memberNum, members: [own], ...counts } };
    return { state: 1, data: { own, target, ...counts } };
  });
}

function numberParameter(...raw) {
  const values = raw.filter(v => v !== undefined);
  if (!values.length) return undefined;
  return values.every(v => validCount(v) && Number(v) === Number(values[0])) ? Number(values[0]) : 0;
}

// 教程系统已完全移除，所有球员来自 members_db

// ============================================================
// Handler router
// ============================================================
async function handle(action, params, userId, q) {
  q = q || {};
  // 确保 MEMBER_DB 已加载（优先文件，fallback 到数据库）
  await ensureMemberDB();
  const MEMBER_DB = getMemberDB();

  // === 球员 ===
  if (action === 'member@getStudentList' || action === 'member@getDefaultStudent' || action === 'member@teachMember') {
    return tutorRequest(action,params,userId,q);
  }
  if (action === 'member@getSignMemberList') {
    const roster = await db_get('members', { userId });
    const signedRows = roster.filter(m => m.isSigned !== false);
    const players = await db_get('players', { userId });
    const p = players[0] || {};
    const tickets = starTickets(p.breakStarItems);
    const equipBag = previewEquipBag(p.equipBag);
    const qualityDist = {};
    signedRows.forEach(m => { qualityDist[m.quality] = (qualityDist[m.quality]||0)+1; });
    console.log('[SIGN_MEMBER_LIST] userId=' + userId + ' rawCount=' + signedRows.length + ' qualityDist=' + JSON.stringify(qualityDist) + ' sample=' + JSON.stringify(signedRows.slice(0,3).map(m => ({id:m.memberId, q:m.quality, line:m.line, pos:m.posName}))));
    const signedList = signedRows.map(m => buildGrowthCard({
      memberId: m.memberId, name: m.name, quality: m.quality, ...starProgress(m),
      type: m.type, line: m.line, x: m.posX, posName: m.posName,
      jerseyNum: m.jerseyNum, foot: m.foot, level: m.level || 1,
      hp: m.hp, att: m.att, def: m.def, keep: m.keep || m.keepStat,
      kick: m.kick, intercept: m.intercept, endure: m.endure,
      pass: m.pass || m.passStat, resist: m.resist, ability: m.ability,
      speed: m.speed, height: m.height, skills: m.skills, _isOwned: true,
      zsFlag: m.zsFlag, girlFriend: m.girlFriend,
      breakStarItemNum: m.breakStarItemNum, _breakStarItems: tickets,
      _equip: m.equip, _equipBag: equipBag,
      // 与详情口径一致：带上库里存的评价/身价/训练属性/推荐属性/潜力
      worthLv: m.worthLv, price: m.price, trainAttributes: m.trainAttributes,
      talentAttribute: m.talentAttribute, talentPoint: m.talentPoint, talentMax: m.talentMax,
      skillPoint: m.skillPoint, upgradeSkillCost: m.upgradeSkillCost,
      recommandAdd: m.recommandAdd,
      _training: trainingPool(p), _allLegendEquips: p.legendEquips ?? null,
    }, m));
    const studentsFor = tutorRoster(roster);
    signedList.forEach(m => {
      m.memberNum = m.jerseyNum || m.num || 1;
      m.hasStudent = !!m.isTeacher && studentsFor(Number(m.memberId ?? m.id)).length > 0;
    });
    await applyEquipSources(userId, p, signedList.flatMap(m => m.equipList || []));
    return { state: 1, data: { members: signedList, signPlayerIds: signedList.map(m => m.memberId) } };
  }

  if (action === 'member@getMemberList') {
    const rows = (await db_get('members', { userId })).filter(m => signedForNumbers(m) || hasListing(m));
    const players = await db_get('players', { userId });
    const p = players[0] || {};
    const tickets = starTickets(p.breakStarItems);
    const tradeEvent = (p && p.tradeEvent) || { state: 0 };
    const tradeMemberId = tradeEvent.id || 0;
    const equipBag = previewEquipBag(p.equipBag);
    let fwNum = 0, amNum = 0, dmNum = 0, dfNum = 0, gkNum = 0;
    const memberList = rows.map(m => {
      const base = buildGrowthCard({
        memberId: m.memberId, name: m.name, pic: m.pic, quality: m.quality,
        ...starProgress(m), type: m.type, line: m.line, x: m.posX,
        posName: m.posName, jerseyNum: m.jerseyNum, foot: m.foot, level: m.level,
        hp: m.hp, att: m.att, def: m.def, keep: m.keep || m.keepStat,
        kick: m.kick, intercept: m.intercept, endure: m.endure,
        pass: m.pass || m.passStat, resist: m.resist, ability: m.ability,
        speed: m.speed, height: m.height, skills: m.skills, _isOwned: true,
        zsFlag: m.zsFlag, girlFriend: m.girlFriend,
        breakStarItemNum: m.breakStarItemNum, _breakStarItems: tickets,
        _equip: m.equip, _equipBag: equipBag,
        // 与详情口径一致：带上库里存的评价/身价/训练属性/推荐属性/潜力
        worthLv: m.worthLv, price: m.price, trainAttributes: m.trainAttributes,
        talentAttribute: m.talentAttribute, talentPoint: m.talentPoint, talentMax: m.talentMax,
        skillPoint: m.skillPoint, upgradeSkillCost: m.upgradeSkillCost,
        recommandAdd: m.recommandAdd,
        _training: trainingPool(p), _allLegendEquips: p.legendEquips ?? null,
      }, m);
      base.isSigned = m.isSigned;
      base.exp = m.exp || 0;
      base.canTrade = (tradeEvent.state === 1 && m.memberId === tradeMemberId);
      base.state = marketRosterState(m, base.canTrade);
      base.teamBadge = '';
      base.zsFlag = m.zsFlag || 0;
      base.memberNum = base.jerseyNum || base.num || 1;
      // 挂牌价 = 球员模板身价（与市场买入价同口径）；旧实现写死 品质×500，
      // Q1 显示 500、市场同一个人却是 3000 → 挂牌页价格「不对」（问题5）。
      base.cost = Number(m.price) || Number(base.price) || (m.quality || 1) * 500;
      if (hasListing(m)) return base;
      if (m.type === 0) gkNum++;
      else if (m.type === 1) dfNum++;
      else if (m.type === 2) dmNum++;
      else if (m.type === 3) amNum++;
      else if (m.type === 4) fwNum++;
      return base;
    });
    // 转会页 dc3adbd7:746 把 mfNum 当作前腰，后腰会再加一次。仅发分位置人数。
    await applyEquipSources(userId, p, memberList.flatMap(m => m.equipList || []));
    return { state: 1, data: {
      members: memberList, fwNum, amNum, dmNum, dfNum, gkNum,
      capacity: Number(p.capacity) > 0 ? Number(p.capacity) : 30,
      enlargeCost: Number(p.enlargeCost) > 0 ? Number(p.enlargeCost) : 500,
      costType: 1
    }};
  }

  // === 球队管理 — 获取球队信息（球员列表 + 容量信息） ===
  if (action === 'team@getTeamInfo') {
    const rows = (await db_get('members', { userId })).filter(signedForNumbers);
    const { teamNumInfo } = jerseyPreviews(rows);
    const players = await db_get('players', { userId });
    const p = players[0] || {};
    const tickets = starTickets(p.breakStarItems);
    const equipBag = previewEquipBag(p.equipBag);
    let fwNum = 0, amNum = 0, dmNum = 0, dfNum = 0, gkNum = 0;
    const memberList = rows.map((m, i) => {
      const base = buildGrowthCard({
        memberId: m.memberId, name: m.name, pic: m.pic, quality: m.quality,
        ...starProgress(m), type: m.type, line: m.line, x: m.posX,
        posName: m.posName, jerseyNum: m.jerseyNum, foot: m.foot, level: m.level,
        hp: m.hp, att: m.att, def: m.def, keep: m.keep || m.keepStat,
        kick: m.kick, intercept: m.intercept, endure: m.endure,
        pass: m.pass || m.passStat, resist: m.resist, ability: m.ability,
        speed: m.speed, height: m.height, skills: m.skills, _isOwned: true,
        zsFlag: m.zsFlag, girlFriend: m.girlFriend,
        breakStarItemNum: m.breakStarItemNum, _breakStarItems: tickets,
        _equip: m.equip, _equipBag: equipBag, _training: trainingPool(p), _allLegendEquips: p.legendEquips ?? null,
        skillPoint: m.skillPoint, upgradeSkillCost: m.upgradeSkillCost,
      }, m);
      base.isSigned = m.isSigned;
      base.exp = m.exp || 0;
      base.canTrade = false;
      base.state = marketRosterState(m, base.canTrade);
      base.teamBadge = '';
      base.zsFlag = m.zsFlag || 0;
      displayJersey(base, teamNumInfo[i].num);
      // 挂牌价 = 球员模板身价（与市场买入价同口径）；旧实现写死 品质×500，
      // Q1 显示 500、市场同一个人却是 3000 → 挂牌页价格「不对」（问题5）。
      base.cost = Number(m.price) || Number(base.price) || (m.quality || 1) * 500;
      // canActive 和 numSkillName 由 buildSignMember 根据号码技能自动计算，不覆盖
      base.activeNum = base.activeNum || 0;
      base.specialMember = m.specialMember || 0;
      base.priority = m.priority || 0;
      if (m.type === 0) gkNum++;
      else if (m.type === 1) dfNum++;
      else if (m.type === 2) dmNum++;
      else if (m.type === 3) amNum++;
      else if (m.type === 4) fwNum++;
      return base;
    });
    await applyBreakSources(userId, p, memberList.map(m => m.equipList?.[0]));
    const mfNum = dmNum + amNum;
    // 客户端 TeamInfoLayer（球队信息页）会拼 area（如「服务器: 」.. area），
    // 缺字段直接 attempt to concatenate field 'area' (a nil value)
    return { state: 1, data: {
      memberList, fwNum, amNum, dmNum, dfNum, gkNum, mfNum,
      area: p.area || '中国',
      teamName: p.name || '我的球队',
      clubName: p.clubName || p.name || '我的球队',
      level: p.level || 1,
      vip: p.vip || 0,
      badge: p.badge || '1',
      teamWorth: p.teamWorth || 0,
      fans: p.fans || 0,
      capacity: Number(p.capacity) > 0 ? Number(p.capacity) : 30,
      enlargeCost: Number(p.enlargeCost) > 0 ? Number(p.enlargeCost) : 500,
      costType: 1
    }};
  }

  if (action === 'member@getMemberInfo') {
    // 自动初始化：用户没有球员时补初始阵容（统一走 auth，不再一次性发全卡池）
    const _existingMembers = await db_get('members', { userId });
    if (_existingMembers.length === 0) {
      const players = await db_get('players', { userId });
      if (players.length === 0) await require('./auth')._initNewPlayer(userId, '本地球队');
      else await require('./auth').initStarterMembers(userId);
      console.log('[AUTO_INIT] starter squad created for userId=' + userId);
    }

    const mid = parseInt(q.memberId) || parseInt(params[0]) || 0;
    let dbData = null;
    const dbRows = await db_get('members_db', { memberId: mid });
    if (dbRows.length > 0) { dbData = dbRows[0]; }
    else if (MEMBER_DB) {
      const mdata = MEMBER_DB.getMemberData(mid);
      if (mdata) dbData = mdata;
    }
    const allMembers = await db_get('members', { userId });
    const userData = growthMember(allMembers,mid);
    const playerRows = await db_get('players', { userId });
    const playerData = playerRows[0] || {};
    const legendEquips = playerData.legendEquips; // 保留无表与明确空表的区别，由 legendPanel 解析。
    const equipBag = growthRecord(playerData.equipBag) || {};
    // 手穿已从背包扣出一件，同 ID 的库存仍可给其他球员使用。
    if (!dbData && !userData) {
      return { state: 1, data: { id: mid, memberId: mid, name: '', line: 0, posName: 'GK', quality: 1, star: 1, maxStar: 3, hp: 100, att: 50, def: 50, keep: 50, kick: 50, intercept: 50, endure: 50, pass: 50, resist: 50, ability: 1000 } };
    }
    const _result = buildFullMemberInfo(dbData || {}, userData, legendEquips, equipBag, playerData);
    _result.hasStudent = _result.isTeacher && tutorRoster(allMembers)(mid).length > 0;
    await applyEquipSources(userId, playerData, _result.equipSlots);
    if (userData && [1, 2, 3].includes(_result.girlFriend.zsFlag)) {
      const view = await require('./cheer').memberTrainingView(playerData, userData, _result);
      if (view) Object.assign(_result.girlFriend, view);
    }
    _result.hasCommunicateList = _result.canCommunicate && exchangeCandidates(allMembers, mid).length > 0;
    const _activeSk = (_result.skills || [])[0];
    console.log('[MEMBER_INFO] mid=' + mid + ' type=' + _result.type + ' skills.type=' + JSON.stringify((_result.skills || []).map(s => s.type)));
    if (_activeSk) {
      console.log('[MEMBER_INFO] active skill: canUpgrade=' + _activeSk.canUpgrade + ' advanceSkill=' + _activeSk.advanceSkill + ' upgradeSkill=' + (_activeSk.upgradeSkill ? _activeSk.upgradeSkill.length + ' items' : 'NONE'));
      if (_activeSk.upgradeSkill) console.log('[MEMBER_INFO] upgradeSkill detail=' + JSON.stringify(_activeSk.upgradeSkill));
    }
    return { state: 1, data: _result };
  }

  if (action === 'member@getPhoto') {
    const memberRows = await db_get('members', { userId });
    const { tasks, player } = await require('../task-status').taskState(userId, undefined, memberRows);
    // 旧包 t7_2 需点一次才能继续，只改此相框的按钮，不改领取状态。
    for (const task of tasks) {
      if (task.taskId !== 40001) Object.assign(task, { goto: 'MainMatch', gotoType: 0 });
      else if (String(q.photoStamp) !== '1' && String(player?.guideStep).split('|')[0] === 't7_2' &&
          task.status === 2) task.status = 1;
    }
    // 合影（PhotoFrameLayer）：客户端 Member_getCustomPic/getMemberPicXijiaFirst 只认客户端 7 位 id，
    // 由 game-data.buildPhotoInfo 统一做 id/pic 映射 + 首发排序 + x=0..10 绑定
    const photoInfo = buildPhotoInfo(memberRows);
    console.log('[GET_PHOTO] userId=' + userId + ' photoMembers=' + photoInfo.length +
      ' ids=' + JSON.stringify(photoInfo.map(function (p) { return p.id; })) +
      ' pics=' + JSON.stringify(photoInfo.map(function (p) { return p.pic; })));
    return { state: 1, data: {
      id: 1, orderId: 1, type: 0, maxPage: 1, minPage: 1, currPage: 1,
      leagueLv: 1, share: -1, clothes: "1", season: 1,
      tasks,
      zjzrTask: { hasFinishFormationTask: false, type: 0, page: 0 },
      photoInfo,
    }};
  }

  if (action === 'member@getUnSignedMemberList') {
    const unsigned = [];
    const existingIds = new Set((await db_get('members', { userId })).map(m => Number(m.memberId)));
    const db = getDB();
    if (db && MEMBER_DB) {
      for (let q = 1; q <= 6; q++) {
        const pool = await db.collection('members_db').where({ quality: q, hide: false }).limit(20).get();
        if (pool.data && pool.data.length > 0) {
          for (let k = 0; k < Math.min(2, pool.data.length); k++) {
            const m = pool.data[Math.floor(Math.random() * pool.data.length)];
            if (!isHallKing(m.memberId) && !existingIds.has(Number(m.memberId)) && !unsigned.find(function(u) { return u.memberId === m.memberId; })) {
              const line = MEMBER_DB.getMemberLine(m.memberId);
              const st = calcPlayerStats(m.quality, line);
              unsigned.push({ id: m.memberId, memberId: m.memberId, name: m.name, pic: getPlayerPic(m.memberId), zsFlag: 0, quality: m.quality, ability: m.ability || calcAbility(st, m.line !== undefined ? m.line : m.type, m.quality), type: m.type, specialMember: 0, state: 0, price: m.price || (m.quality * 1000 + Math.floor(Math.random() * 500)) });
            }
          }
        }
      }
    }
    if (unsigned.length < 8) {
      const fallbackIds = [1010001,1020002,1030005,1040004,1050005,1060003,1120004,1130001,1140002,1150001,1160001];
      for (let fi = 0; fi < fallbackIds.length && unsigned.length < 12; fi++) {
        const fmid = fallbackIds[fi];
        if (!existingIds.has(fmid) && !unsigned.find(function(u) { return u.memberId === fmid; })) {
          const fq = Math.floor((fmid % 100000) / 10000);
          const fline = getPlayerLine(fmid);
          const fst = calcPlayerStats(fq, fline);
          unsigned.push({ id: fmid, memberId: fmid, name: getPlayerName(fmid), pic: getPlayerPic(fmid), zsFlag: 0, quality: fq, ability: calcAbility(fst, fline, fq), type: fline, specialMember: 0, state: 0, price: fq * 1000 + Math.floor(Math.random() * 500) });
        }
      }
    }
    return { state: 1, data: { members: unsigned, unsignedList: unsigned } };
  }

  // === 转会市场 — 未签约球员详情（授予球衣号码前的信息展示） ===
  if (action === 'member@getUnSignedMemberInfo') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const signedMembers = await db_get('members', { userId });
    if (!mid || signedMembers.some(m => Number(m.memberId) === mid && hasListing(m))) {
      return { state: 0, data: { msg:'请从回购列表选择球员' } };
    }
    let dbm = null;
    if (MEMBER_DB) dbm = MEMBER_DB.getMemberData(mid);
    if (!dbm) {
      const rows = await db_get('members_db', { memberId: mid });
      if (rows.length > 0) dbm = rows[0];
    }
    const ba = (dbm && dbm.baseAttr) || {};
    const quality = (dbm && dbm.quality) || Math.floor((mid % 100000) / 10000) || 3;
    const line = (dbm && dbm.type !== undefined) ? dbm.type : getPlayerLine(mid);
    const st = calcPlayerStats(quality, line);
    const name = (dbm && dbm.name) || getPlayerName(mid);
    const pic = getPlayerPic(mid);
    const skills = convertSkills((dbm && dbm.skills) || {});
    // 号码技能 → defaultNum
    const rawSkills = (dbm && dbm.skills) || {};
    const numSk = (rawSkills && rawSkills.num) || {};
    const numAction = parseInt(numSk.action) || 0;
    const defaultNum = numAction > 0 ? numAction : 1;
    const rawNumAction = numSk.action || '';
    const evolvedNumAction = rawNumAction ? evolveAction('num', rawNumAction, 0) : '';
    const numSkillName = evolvedNumAction ? (() => { const cfg = getSkillConfig('num', evolvedNumAction); return cfg ? cfg.name : ''; })() : '';
    // 已占用号码列表
    const pickedNum = signedMembers
      .filter(m => (signedForNumbers(m) || hasListing(m)) && assignedJersey(m))
      .map(m => ({ num: assignedJersey(m), name: m.name || getPlayerName(m.memberId) }));
    return { state: 1, data: {
      id: mid, memberId: mid,
      name, realName: getPlayerRealName(mid), pic, quality,
      type: (dbm && dbm.type) || line,
      foot: (dbm && dbm.foot) || 'R',
      star: (dbm && dbm.star) || 0, maxStar: QUALITY_MAX_STAR[quality] || 30,
      zsFlag: 0, specialMember: 0, teamBadge: '',
      hp: ba.hp || st.hp || 50, att: ba.att || st.att || 50,
      def: ba.def || st.def || 50, keep: ba.keep || st.keep || 50,
      kick: ba.kick || st.kick || 50, intercept: ba.intercept || st.intercept || 50,
      endure: ba.endure || st.endure || 50, pass: ba.pass || st.pass || 50,
      resist: ba.resist || st.resist || 50,
      skills, defaultNum, pickedNum,
      num: defaultNum, jerseyNum: defaultNum, memberNum: defaultNum,
      activeNum: numAction > 0 ? numAction : 0, canActive: 0,
      numberSkillTask: 0, numSkillName, numSkillOpen: false,
    }};
  }

  if (action === 'member@buyMember') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    if (!mid || !userId) return { state: 0, data: { msg:'请从回购列表选择球员' } };
    if (mid && userId) {
      const existingMembers = await db_get('members', { userId });
      if (mid === 6460027 && existingMembers.some(hasDualClub)) return { state: 0, data: { msg: '已拥有典藏C罗或其双体系技能' } };
      if (existingMembers.some(m => Number(m.memberId) === mid && hasListing(m))) {
        return { state: 0, data: { msg:'该球员已挂牌' } };
      }
      if (existingMembers.some(m => Number(m.memberId) === mid)) {
        return { state: 1, data: { state: 1 } };
      }
      if (isHallKing(mid)) return { state: 0, data: { msg: '这位球王只能在名人堂获得' } };
      const [player] = await db_get('players', { userId });
      if (!canAddSquadMember(player, existingMembers)) return { state: 0, data: { msg: '球员仓位不足，未回购' } };
      const dbRows = await db_get('members_db', { memberId: mid });
      const dbData = (dbRows.length > 0) ? dbRows[0] : null;
      const dbEntry = dbData || ((MEMBER_DB && MEMBER_DB.memberById) ? (MEMBER_DB.memberById[mid] || {}) : {});
      const dbQuality = dbEntry.quality || Math.floor((mid % 100000) / 10000) || 3;
      const dbLine = getPlayerLine(mid);
      const name = dbEntry.name || getPlayerName(mid);
      const pic = getPlayerPic(mid);
      const pos = dbEntry.position || getPlayerPosName(mid);
      const star = dbEntry.star !== undefined ? dbEntry.star : 0;
      const maxStar = dbEntry.maxStar || (QUALITY_MAX_STAR[dbQuality] || 30);
      const st = await getRealStatsAsync(mid, dbQuality, dbLine);
      const skills = dbEntry.skills || {};
      await db_add('members', {
        userId: userId, memberId: mid, name: name, pic, quality: dbQuality,
        type: dbEntry.type, star: star, maxStar: maxStar,
        posName: pos, line: dbLine,
        posX: 17,
        // 入队只给普通号码（≠ 签名号）：号码技能要玩家在「球衣分配」授予签名号后才激活
        jerseyNum: incomingJersey(existingMembers, existingMembers.length + 1, dbEntry), foot: dbEntry.foot || 'R',
        speed: dbEntry.speed || 100, height: dbEntry.height || 175,
        skills,
        hp: st.hp, att: st.att, def: st.def, keep: st.keep,
        kick: st.kick, intercept: st.intercept, endure: st.endure,
        pass: st.pass, resist: st.resist, ability: st.ability,
        isSigned: 1, equip: '{}',
        wake: dbEntry.wake || null, girlFriend: dbEntry.girlFriend || { zsFlag: 0 }, zsFlag: dbEntry.zsFlag || 0,
      });
    }
    return { state: 1, data: { state: 1 } };
  }

  // === 强化：star +1，装备栏全满才能强化，成功后装备作为材料被消耗 ===
  //
  // 规则依据（2026-10-28 实机复现 + 客户端代码核对，勿随意放宽）：
  //  1) 客户端 PlayerDetail.upgradeEffect（decompiled_1apk/hash/89fe608c…lua:2416-2525）
  //     把 listEquip 里「已装备(tag~=0)」的图标逐个飞向球员，**完成回调只挂在列表最后一格**
  //     （`if slot7 == #slot1 then … CallFunc(uv3)`）。最后一格是空格时回调永不触发 →
  //     模态遮罩 3 秒后弹「加载超时」并把界面锁死（实测：莫德里奇无装备 → 卡死；
  //     只在第 6 格放一件装备 → 动画完整收尾）。
  //     客户端 onUpgrade（同文件 2547）会先把背包里能穿的装备一键穿上再发 increaseStar，
  //     所以只要玩家材料够，请求到达时装备栏就是满的。
  //  2) 材料数量 = 品质对应的装备槽数（Q1..Q6 → 1..6 件）。页游同时期资料同规则：
  //     紫 4 件/级、红 5 件/级、黄 6 件/级（docs/网上资料源盘点_2026-10-28.md §8）。
  //  3) 材料即装备，成功后全部消耗（页游资料：强化材料＝装备材料）。
  if (action === 'member@increaseStar') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const m = growthMember(await db_get('members', { userId }), mid);
    if (!m) return { state: 0, data: { msg: '球员不存在' } };
    if (!growthSigned(m)) return { state: 0, data: { msg: '球员尚未签约' } };
    const { star: curStar, maxStar, wake } = starProgress(m);
    if (!wake) return { state: 0, data: { msg: '球员成长记录异常' } };
    const quality = m.quality || 1;
    // 突破后上限为真实 +19/+22，转生及继承赠送的等级不占强化上限。
    if (getRealStar(curStar, wake) >= maxStar || curStar >= 40) {
      return { state: 0, data: { msg: `已到强化上限（+${maxStar}），请先突破` } };
    }
    const equipData = growthRecord(m.equip);
    const maxEquipSlots = QUALITY_EQUIP_SLOTS[quality];
    const line = growthLine(m);
    const group = Object.keys(POSGROUP_LINE).find(key => POSGROUP_LINE[key].includes(line));
    if (!group || !maxEquipSlots || !equipData) return { state: 0, data: { msg: '球员位置或装备记录异常' } };
    let equippedNum = wornCount(equipData, maxEquipSlots, group);
    if (equippedNum < 0) return { state: 0, data: { msg: '已穿装备与球员位置或开放槽位不符' } };
    // 4.4/89fe608c:2664–2677 先发穿戴请求再发强化。强化先到时仅补空槽，凑齐才写库。
    const consumed = [];
    let bag;
    if (equippedNum < maxEquipSlots) {
      const [player] = await db_get('players', { userId });
      bag = growthRecord(player?.equipBag) || {};
      for (let i = 1; i <= maxEquipSlots; i++) {
        if (equipData[i]) continue;
        const item = availableEquip(bag, i, group, getRealStar(curStar, wake) + 1);
        if (!item) continue;
        equipData[i] = item;
        consumed.push(item.id);
        if (item.num > 1) bag[item.id] = { ...bag[item.id], num: item.num - 1 };
        else delete bag[item.id];
        equippedNum++;
      }
    }
    if (equippedNum < maxEquipSlots) {
      // 客户端补丁会把 data.msg 弹成 tip（对齐原版 ConnectManager.reponseHandler）
      return { state: 0, data: { msg: `装备不足：强化需要 ${maxEquipSlots} 件装备（当前 ${equippedNum}/${maxEquipSlots}）` } };
    }
    // === 强化加成 = 被消耗装备的属性**累加**（2026-10-31 用户口径「多件累加」）===
    // 消耗几件就加几件：Q1 1 件 → 每级 +十几；Q6 6 件 → 每级上千
    // （单件单条词条 1 星 10-15 → 22 星 700-1000，见 progression-config.EQUIP_STAR_BAND）。
    // 装备被消耗后 calcTotalAttributes 里的 equipBonus 就没了，所以直接并进基础属性。
    // 只固化基础值和装备。先校验整套，培养、觉醒不参与装备吸收。
    const [dbRow] = await db_get('members_db', { memberId: mid });
    const dbData = dbRow || MEMBER_DB?.getMemberData(mid);
    const { base: _newBase, equipBonus: _gain, equipValid } = calcTotalAttributes({ ...m, equip: equipData }, dbData);
    if (!equipValid) return { state: 0, data: { msg: '装备属性异常，未扣除装备' } };
    const _gainKeys = Object.keys(_gain);
    for (const k of _gainKeys) _newBase[k] += _gain[k];
    const newStar = curStar + 1;
    // 强化「激发」：每升 1 级按潜力等级给固定培养点（官方口径：Q4 48 / Q5 64 / Q6 80），
    // 之前只写 talentPoint/talentMax、属性一点不涨——升星对战力没有体感，是机制缺失。
    const _grant = getPotentialPerStarDistribution(quality, m.wake);
    const _oldTA = trainingValues(m);
    if (!_oldTA) return { state: 0, data: { msg: '球员培养记录异常，未扣除装备' } };
    const _newTA = _oldTA.map((v, i) => v + (_grant[i] || 0));
    if (!_newTA.every(Number.isSafeInteger)) return { state: 0, data: { msg: '球员培养数值异常，未扣除装备' } };
    const _recIdx = (m.recommandAdd !== undefined) ? m.recommandAdd : getDefaultRecommandAdd(m.type, MEMBER_DB && MEMBER_DB.getMemberData(mid) || {});
    // 旧签约把品质写进评价。只识别解锁前的均分激发档，证书、转生及培养过的旧记录不重置。
    const placeholder = curStar < TRAIN_UNLOCK_STAR && Number(m.worthLv) === Number(quality) &&
      !m.trainAttributes && trainingRelation(m)?.zsFlag === 0 && !Number(wake.inheritFlag) &&
      _oldTA.length === 8 && _oldTA[1] >= 0 && _oldTA[1] < worthThresholdRaw(2, 1) &&
      _oldTA.every((v, i) => v === _oldTA[1] * (i === 0 ? 10 : 1));
    const _newWorth = resolveWorthLv(_newTA[_recIdx], newStar, placeholder ? 1 : m.worthLv, quality, _recIdx);
    const update = {
      star: newStar,
      maxStar,
      skillPoint: Number(m.skillPoint ?? curStar) + 1,   // 每强化 1 级 +1 技能点（9game 新手指引）
      talentPoint: getTalentPoint(quality, newStar),
      talentMax: attrCapUnits(newStar),
      ...trainingPatch(m, _newTA),
      worthLv: _newWorth,
      equip: '{}',
      rentAttribute: '0,0,0,0,0,0,0,0',
      // E-02 按本次自动扣出的 ID 识别迟到穿戴。全手穿也须清除上次的记录。
      _enhanceAt: Date.now(),
      _enhanceConsumed: consumed,
    };
    // 属性并进基础值（同时更新 ability，面板/比赛都按新值走）
    for (const k of _gainKeys) update[k] = _newBase[k];
    update.ability = calcAbility(_newBase, m.line !== undefined ? m.line : m.type, quality);
    if (consumed.length && !await db_update('players', { userId }, { equipBag: JSON.stringify(bag) })) {
      throw new Error('强化时背包写入失败');
    }
    if (!await db_update('members', { userId, memberId: m.memberId }, update)) throw new Error('强化时球员写入失败');
    if (consumed.length) {
      const {recordGoal} = require('../task-status');
      await recordGoal(userId, 13);
      if (getRealStar(curStar,wake) + 1 === 2 &&
          consumed.some(id=>allEquipDefs.some(d=>d.id===Number(id) && d.starLevel===2)))
        await recordGoal(userId,14,2);
    }
    console.log(`[UPGRADE] member=${mid} star ${curStar}->${newStar} 消耗装备 ${equippedNum}/${maxEquipSlots} 属性+${JSON.stringify(_gain)}`);
    // cc2d4c20.updateData 只认本次强化回包的 upgradeTalentPoint。体力十点折一，不存入球员。
    const upgradeTalentPoint = _grant.slice(1).reduce((sum, n) => sum + n, _grant[0] / 10);
    const merged = { ...(dbData || {}), ...m, ...update, upgradeTalentPoint };
    const pRows = await db_get('players', { userId });
    const lEquips = pRows[0]?.legendEquips;
    const equipBag = growthRecord(pRows[0]?.equipBag) || {};
    const info = buildFullMemberInfo(dbData || {}, merged, lEquips, equipBag, pRows[0]);
    await applyEquipSources(userId, pRows[0], info.equipSlots);
    return { state: 1, data: info };
  }

  // === 突破：quality +1（Q1-Q5）或 breakStar +1（Q6），需要消耗对应突破装备 ===
  if (action === 'member@increaseQuality') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const type = parseInt(q.type) || parseInt(params[1]) || 0;
    // TCP 位置参只在 q，HTTP 同时传数组。都省略时不用券，冲突或非法值走下方完整失败回包。
    const flags = [q.useItem, q.param3, params[2]].filter(v => v !== undefined);
    const useItem = flags.every(v => v === 0 || v === '0') ? 0
      : flags.every(v => v === 1 || v === '1') ? 1 : null;
    const m = growthMember(await db_get('members', { userId }), mid);
    if (!m) return { state: 0, data: { state: 0 } };
    const curQ = Number(m.quality || 1);
    const { star: curStar, maxStar, wake } = starProgress(m);
    const curBreakStar = Number(wake?.breakStar || 0);
    // 客户端 handlerPlayerBreak（4cb97377:170-177）把 slot1.data 直接当完整 member 传给
    // PlayerBreak 层；任何「只回 {state:0,msg}」的分支都会让 newMember.quality/breakStar 为 nil，
    // 客户端在突破结果面板里索引 nil → 卡死。所以所有分支都必须回完整 memberInfo。
    const packBreakMember = async (userRow, extra) => {
      let dbData = null;
      const dbRows0 = await db_get('members_db', { memberId: mid });
      if (dbRows0.length > 0) dbData = dbRows0[0];
      else if (MEMBER_DB) { const d0 = MEMBER_DB.getMemberData(mid); if (d0) dbData = d0; }
      const pRows0 = await db_get('players', { userId });
      const lEquips0 = pRows0[0]?.legendEquips;
      const bag0 = growthRecord(pRows0[0]?.equipBag) || {};
      const info = buildFullMemberInfo(dbData || {}, userRow || m, lEquips0, bag0, pRows0[0]);
      await applyEquipSources(userId, pRows0[0], info.equipSlots);
      // PlayerBreakLayer.setup（3ebda0be:141-155）会遍历 equipSlots 1..6 并加载
      // items/equip_<pic>.png；空槽 pic='' → Skin:create 返回 nil → addDisplay(nil) 报错，
      // 面板在 2.9s 解锁触摸前就中断 → 永久卡死。给空槽补一个存在的图占位。
      if (Array.isArray(info.equipSlots)) {
        info.equipSlots = info.equipSlots.map(e => (e && e.pic) ? e : Object.assign({}, e || {}, { pic: '320001', state: 0 }));
      }
      return { state: 1, data: Object.assign(info, extra || {}) };
    };
    // realStar 用于判断突破条件（扣除觉醒加成和转生加成）
    if (!growthSigned(m)) return packBreakMember(m, { msg: '球员尚未签约' });
    if (!wake) return packBreakMember(m, { msg: '球员成长记录异常' });
    if (useItem !== 0 && useItem !== 1) return packBreakMember(m, { msg: '升星券使用方式无效' });
    const realStar = getRealStar(curStar, wake);
    if (realStar >= 22) return packBreakMember(m, { msg: '已达真实强化上限' });

    const isQualityBreak = curQ < 6;
    if (!atBreakGate(curQ, realStar, maxStar, wake)) {
      return packBreakMember(m, { msg: '未达到突破条件（强化星级未满）' });
    }

    // 突破前提（2026-11-01 口径调整）：**不再要求装备栏满**——满级后装备栏已换成
    // 「突破装备框」（突破材料本体），普通槽不可再填，旧门槛会让突破永远点不动。
    // 突破材料 = 对应突破道具（下方校验）；身上已穿的装备仍在成功时按 BREAK_RULES 消耗。
    // 根据球员位置确定 posGroup，查找对应突破装备
    const memberLine = growthLine(m);
    if (memberLine == null) return packBreakMember(m, { msg: '球员位置异常' });
    let posGroup = 'df';
    for (const [pg, lines] of Object.entries(POSGROUP_LINE)) {
      if (lines.includes(memberLine)) { posGroup = pg; break; }
    }
    const worn = BREAK_RULES.loseEquip ? wornCount(growthRecord(m.equip), QUALITY_EQUIP_SLOTS[curQ], posGroup) : 0;
    if (worn < 0) {
      return packBreakMember(m, { msg: '已穿装备与球员位置或开放槽位不符' });
    }
    const pRows = await db_get('players', { userId });
    const bag = growthRecord(pRows[0]?.equipBag);
    if (!bag) return packBreakMember(m, { msg: '突破材料库存异常' });
    let { def: breakEquip, ready, issue } = resolveBreakMaterial(bag, curQ, curBreakStar, posGroup);
    // 旧包只发前三项。新包在 +19 带回确认时的等级、概率，升品传材料和尝试序号。
    const failCount = Number(wake.breakFailCount || 0);
    const baseRate = breakRatePercent(curQ, curBreakStar, failCount);
    const secondStar = curQ === 6 && curBreakStar === 1;
    const fourth = [q.param4, params[3]], fifth = [q.param5, params[4]];
    const expectedStar = numberParameter(q.expectedStar, ...(secondStar ? fourth : []));
    const expectedRate = numberParameter(q.expectedRate, ...(secondStar ? fifth : []));
    if ((expectedStar !== undefined || expectedRate !== undefined) &&
        (!secondStar || expectedStar !== realStar || expectedRate !== baseRate)) {
      return packBreakMember(m, { choiceExpired:true, msg:'升星进度已变化，请重新确认' });
    }
    const requested = numberParameter(q.breakEquipId, ...(secondStar ? [] : fourth));
    const attempt = numberParameter(q.breakAttempt, ...(secondStar ? [] : fifth));
    if (requested !== undefined || attempt !== undefined) {
      const chosen = breakEquip?.choices?.find(item => item.id === requested);
      if (!isQualityBreak || !chosen || useItem !== 0 || attempt !== failCount + 1) {
        return packBreakMember(m, { choiceExpired:true, msg:'材料选择已失效，请重新查看球员' });
      }
      breakEquip = chosen;
      ready = true;
    } else if (secondStar && useItem === 1) {
      // 二星券直接升星，即使同位置徽章在包内也保留，券库存仍由下方校验。
      breakEquip = null;
      ready = true;
    }
    if (!ready && !breakEquip) return packBreakMember(m, { msg: '突破档位异常' });
    if (!ready) {
      // 缺材料也回完整 memberInfo；客户端会弹失败面板并显示 msg，不会卡死
      return await packBreakMember(m, {
        needBreakItem: { id: breakEquip.id, name: breakEquip.name, pic: breakEquip.pic, num: 1 },
        msg: issue || (isQualityBreak ? '缺少同档升品材料' : '缺少突破道具：' + breakEquip.name),
      });
    }

    // PlayerDetail.onBreakClick 显示使用升星券为 100%。兼容两种存档字段。
    const items = starTickets(pRows[0]?.breakStarItems);
    const tickets = currentTickets(m, wake, items);
    if (useItem === 1 && !tickets.total) {
      return packBreakMember(m, { msg: '未达到升星券使用条件或升星券不足' });
    }
    const success = useItem === 1 || Math.random() * 100 < baseRate;
    if (!success) {
      // 升二星失败保留旧档已穿件。其他档只按原规则清已穿装备，背包材料均留存。
      const nextRate = breakRatePercent(curQ, curBreakStar, failCount + 1);
      const wakeFail = { ...wake, breakFailCount: failCount + 1, increaseQualityRate: nextRate / 100 };
      const clearWorn = !secondStar && BREAK_RULES.loseEquip;
      const failUpdate = clearWorn ? { wake: wakeFail, equip: '{}', rentAttribute: '0,0,0,0,0,0,0,0' } : { wake: wakeFail };
      await db_update('members', { userId, memberId: m.memberId }, failUpdate);
      const kept = secondStar ? '徽章未消耗' : '材料未消耗';
      const removed = clearWorn && worn ? '已清空已穿装备，' : '';
      return await packBreakMember({ ...m, ...failUpdate }, {
        breakStar: curBreakStar,
        msg: `突破失败（${baseRate}%），${kept}，${removed}下次成功率${nextRate}%`,
      });
    }

    // 成功才消耗突破道具（失败不扣材料），与同一笔升星券扣除一起落库。
    const stock = {};
    if (breakEquip) {
      const entry = bag[breakEquip.id];
      if (entry.num > 1) bag[breakEquip.id] = { ...entry, num: entry.num - 1 };
      else delete bag[breakEquip.id];
      stock.equipBag = JSON.stringify(bag);
      console.log('[BREAKTHROUGH] userId=' + userId + ' member=' + mid + ' 消耗突破道具 ' + breakEquip.name + '(' + breakEquip.id + ')');
    }

    // 一星优先扣限定券；二星是本球员最后一次升星，优先用完其通用券。
    if (useItem === 1) {
      if (tickets.shared > 0 && (tickets.star === 1 || !tickets.personal)) {
        stock.breakStarItems = { ...items, [tickets.star]: tickets.shared - 1 };
      } else {
        wake.breakStarItemNum = tickets.personal - 1;
      }
    }
    if (Object.keys(stock).length) await db_update('players', { userId }, stock);

    wake.breakFailCount = 0;
    let update;
    if (isQualityBreak) {
      // 品质突破：Q+1，breakStar 保持不变（Q6 之前 breakStar 始终为 0）
      const newQ = curQ + 1;
      const newMaxStar = QUALITY_MAX_STAR[newQ] || 30;
      update = { quality: newQ, maxStar: newMaxStar, talentMax: attrCapUnits(curStar), wake };
    } else {
      // Q6 阶段突破：breakStar +1，强化上限 = 突破时星级 + 3
      // 依据客户端 PlayerBreak：langMgr:get("playerDetail.break.xqhsx1", newMember.star + 3)
      wake.breakStar = curBreakStar + 1;
      const newMaxStar = Math.min(22, realStar + 3);
      update = { wake, maxStar: newMaxStar, talentMax: attrCapUnits(curStar) };
    }
    wake.increaseQualityRate = breakRatePercent(update.quality ?? curQ, wake.breakStar, 0) / 100;
    // 突破成功：旧装备同样消失（9game 721813）
    if (useItem === 1 && !stock.breakStarItems) update.breakStarItemNum = wake.breakStarItemNum;
    if (BREAK_RULES.loseEquip) { update.equip = '{}'; update.rentAttribute = '0,0,0,0,0,0,0,0'; }

    if (!await db_update('members', { userId, memberId: m.memberId }, update)) throw new Error('突破球员写入失败');
    if (isQualityBreak) await require('../task-status').recordGoal(userId, 16);
    else if (curQ === 6 && curBreakStar === 1 && wake.breakStar === 2) {
      await require('../task-status').recordGoal(userId, 3, 2);
    }
    let dbData = null;
    const dbRows = await db_get('members_db', { memberId: mid });
    if (dbRows.length > 0) dbData = dbRows[0];
    else if (MEMBER_DB) { const d = MEMBER_DB.getMemberData(mid); if (d) dbData = d; }
    const merged = { ...m, ...update };
    const pRows2 = await db_get('players', { userId });
    let lEquips2 = [];
    try { lEquips2 = (pRows2[0] && pRows2[0].legendEquips) ? JSON.parse(pRows2[0].legendEquips) : []; } catch(e) { lEquips2 = []; }
    const equipBag2 = growthRecord(pRows2[0]?.equipBag) || {};
    return await packBreakMember(merged, {});
  }

  // 8ef88f20:133–159 只从当前批次签约。单卡资料另供图鉴等入口只读查询。
  if (['member@getMarketMemberList', 'member@refreshMemberMarket', 'member@signMember'].includes(action)) {
    const [p] = await db_get('players', { userId });
    const gate = require('./player').funcOpenState(7, p);
    if (!gate.isOpen) return { state: 0, data: { msg: gate.conditionIntro + '转会市场' } };
  }

  if (action === 'member@getMarketMemberList') {
    const memberList = await marketMemberList(userId, false);
    return { state: 1, data: {
      memberList, aTicket: 0, bTicket: 0, sTicket: 0,
      cd: 0, refresh: true, cost: 500, costType: 1
    }};
  }

  if (action === 'member@getMarketMember') {
    // 参数：私服 HTTP 桥（client-patch/Application.lua:541-545）把 Actions.lua 的 memberId=%s
    // 发成 param1，所以三种形态都要认；之前漏了 q.param1 → mid=0 → 详情页拿到空模板、
    // 价格退化成 QUALITY_BASE_PRICE 兜底值，和市场列表显示的价对不上。
    const mid = parseInt(q.memberId || q.param1) || parseInt(params[0]) || 0;
    // 从 members_db 查询完整球员数据
    let dbm = null;
    if (MEMBER_DB) dbm = MEMBER_DB.getMemberData(mid);
    if (!dbm) {
      const rows = await db_get('members_db', { memberId: mid });
      if (rows.length > 0) dbm = rows[0];
    }
    const ba = (dbm && dbm.baseAttr) || {};
    const quality = (dbm && dbm.quality) || Math.floor((mid % 100000) / 10000) || 3;
    const line = (dbm && dbm.type !== undefined) ? dbm.type : getPlayerLine(mid);
    const st = calcPlayerStats(quality, line);
    const name = (dbm && dbm.name) || getPlayerName(mid);
    // 价格口径必须和 member@signMember 完全一致（下面 signMember 用 dbEntry.price ||
    // QUALITY_BASE_PRICE[quality]），否则详情页显示的价 ≠ 真正扣的钱。
    // 客户端确认框 market.msg.buy 用的就是这个 cost + costType（decompiled_1apk/hash/
    // dc3adbd78573ceb12886fa707fa21790.lua:872），costType=1 是金币（DropItem.gold=1，
    // User.getResourceByType 见 a96fe8fac55adac73e0ed29427e6364c.lua:758-768）。
    const cost = (dbm && dbm.price) || (QUALITY_BASE_PRICE[quality] || 20000);
    // 号码技能信息
    const rawSkills = formationSkills({}, dbm || {});
    const numSk = (rawSkills && rawSkills.num) || {};
    const numAction = parseInt(numSk.action) || 0;
    const defaultNum = numAction > 0 ? numAction : 1;
    const rawNumAction = numSk.action || '';
    const evolvedNumAction = rawNumAction ? evolveAction('num', rawNumAction, 0) : '';
    const numSkillName = evolvedNumAction ? (() => { const cfg = getSkillConfig('num', evolvedNumAction); return cfg ? cfg.name : ''; })() : '';
    const members = await db_get('members', { userId });
    const cardState = marketCardState(members, mid);
    let leagueLv = await readMarketLeague(userId);
    if (leagueLv === null) {
      // 图鉴也会按任意编号读取详情，只有当前批次享有旧档兼容。
      const [p] = await db_get('players', { userId });
      if (!currentMarketBatch(p?.marketBatch, Date.now())?.some(id => Number(id) === mid)) leagueLv = 1;
    }
    return { state: 1, data: {
      id: mid, memberId: mid,
      name,
      realName: getPlayerRealName(mid), pic: getPlayerPic(mid),
      quality, ability: (dbm && dbm.ability) || calcAbility(ba.hp ? ba : st, (dbm && dbm.type) || line, quality),
      type: (dbm && dbm.type) || line,
      foot: (dbm && dbm.foot) || 'R',
      star: (dbm && dbm.star) || 0, maxStar: QUALITY_MAX_STAR[quality] || 30,
      zsFlag: 0, specialMember: 0,
      cost, costType: 1,
      teamBadge: '', countryBadge: '', mainland: '',
      // 与球员详情同一套裁剪规则：未到品质/星级的技能槽不画出来。
      // 旧实现用 convertSkills 把 6 个槽全标 isActivate=true → 市场详情里
      // 0 星球员也显示号码技能/奥义（问题4/5 的同一类「提前显示」）。
      skills: buildDetailSkillsArray(rawSkills, (dbm && dbm.star) || 0, quality, {
        selfName: relationOwner(dbm, rawSkills), jerseyNum: defaultNum,
        recommandAdd: (dbm && dbm.recommandAdd) || 0,
        type: (dbm && dbm.type) || line,
      }),
      ...cardState, ...marketHints(dbm || {}, leagueLv, cardState.hasSigned),
      pieceNum: 0, currPiece: 0, maxPiece: 10,
      hp: ba.hp || st.hp || 50, att: ba.att || st.att || 50,
      def: ba.def || st.def || 50, keep: ba.keep || st.keep || 50,
      kick: ba.kick || st.kick || 50, intercept: ba.intercept || st.intercept || 50,
      endure: ba.endure || st.endure || 50, pass: ba.pass || st.pass || 50,
      resist: ba.resist || st.resist || 50,
      num: defaultNum, jerseyNum: defaultNum, memberNum: defaultNum,
      activeNum: numAction > 0 ? numAction : 0, canActive: 0,
      numberSkillTask: 0, numSkillName, numSkillOpen: false,
    }};
  }

  // === 转会市场 — 刷新 ===
  if (action === 'member@refreshMemberMarket') {
    const players = await db_get('players', { userId });
    const p = players[0];
    const refreshCost = 500;
    if (!validCount(p?.gold) || p.gold < refreshCost) return { state: 0, data: { msg: '刷新市场金币不足' } };
    if (!await db_update('players', { userId }, { gold: p.gold - refreshCost })) throw new Error('刷新扣费失败');
    const memberList = await marketMemberList(userId, true);
    const res = await getPlayerResources(userId);
    return { state: 1, data: {
      memberList, cd: 300000, cost: 500, costType: 1, gold: res.gold, diam: res.diam, energy: res.energy
    }};
  }

  // === 转会市场 — 市场动态 ===
  if (action === 'member@getMarketDynamic') {
    // 最新动态：从转会市场候选里随机挑 3 个（带上真实头像 token，
    // 之前硬编码的 1060001/1050001/1040001 在 id 迁移后查不到，展示成灰色 NO IMAGE）
    let dyn = [];
    try {
      const picked = await pickMarketMembers(3);
      dyn = picked.map(m => ({
        id: m.id || m.memberId,
        name: m.name || '',
        pic: m.pic || '',
        quality: m.quality || 1,
        teamBadge: m.teamBadge || '',
        zsFlag: m.zsFlag || 0,
        playerName: '',
      }));
    } catch (e) {
      dyn = [];
    }
    return { state: 1, data: { dynamic: dyn } };
  }

  // === 转会市场 — 签约球员 ===
  if (action === 'member@signMember') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    if (!mid) return { state: 0, data: { msg: '签约球员编号无效' } };
    if (isHallKing(mid)) return { state: 0, data: { msg: '这位球王只能在名人堂获得' } };
    const dbEntry = (MEMBER_DB && MEMBER_DB.memberById) ? (MEMBER_DB.memberById[mid] || {}) : {};
    const dbQuality = dbEntry.quality || 3;
    // 价格：模板价（按品质 2 万 ~ 200 万）。市场列表显示的也是这个价，两处必须一致。
    const price = dbEntry.price || (QUALITY_BASE_PRICE[dbQuality] || 20000);
    const players = await db_get('players', { userId });
    const p = players[0];
    if (!p) {
      return { state: 0, data: { errorCode: 1 } };
    }
    if (!dbEntry.memberId) {
      return { state: 0, data: { msg: '该球员不存在' } };
    }
    // 已拥有：不能重复签约（旧实现会直接覆盖已有培养数据）
    const ownedRows = await db_get('members', { userId });
    if (mid === 6460027 && ownedRows.some(hasDualClub)) {
      return { state: 0, data: { msg: '已拥有典藏C罗或其双体系技能' } };
    }
    if (marketCardState(ownedRows, mid).hasSigned) {
      return { state: 0, data: { msg: '已拥有该球员' } };
    }
    const batch = currentMarketBatch(p.marketBatch, Date.now());
    if (!batch?.some(id => Number(id) === mid)) {
      return { state: 0, data: { msg: '球员不在当前批次，请重新进入转会市场' } };
    }
    const leagueLv = await readMarketLeague(userId);
    const need = marketLeagueNeed(dbEntry);
    if (!Number.isFinite(need)) return { state: 0, data: { msg: '该球员不在转会市场范围内' } };
    if (leagueLv !== null && leagueLv < need) {
      return { state: 0, data: { msg: '需达到大师联赛' + MARKET_LEAGUE_NAMES[need] + '才能签约' } };
    }
    if (!canAddSquadMember(p, ownedRows)) return { state: 0, data: { msg: '球员仓位不足，未签约' } };
    if (!validCount(p.gold) || !wholeCount(price) || p.gold < price) {
      return { state: 0, data: { msg: '金币不足：签约需要 ' + price + ' 金币' } };
    }
    if (!await db_update('players', { userId }, { gold: p.gold - price })) throw new Error('签约扣费失败');
    const dropMember = await signTemplate(userId, dbEntry, ownedRows, p, price);
    await require('../task-status').recordGoal(userId, 11);
    const res = await getPlayerResources(userId);
    return { state: 1, data: { aTicket: 0, bTicket: 0, sTicket: 0, drop: [dropMember], gold: res.gold, diam: res.diam, energy: res.energy }};
  }

  // fa6d5f51 的交涉确认和拒绝是独立操作，不处理本地可撤回的挂牌。
  if (['member@getTradeInfo','member@bargain','member@saleMember','member@refuseSale'].includes(action)) {
    const mid = parseInt(q.memberId) || parseInt(params[0]) || 0;
    if ((await db_get('members', { userId })).some(m => Number(m.memberId) === mid && hasListing(m))) {
      return { state: 0, data: { msg:'请先撤回挂牌' } };
    }
  }

  // === 交涉转会 — 获取转会提案 ===
  if (action === 'member@getTradeInfo') {
    const mid = parseInt(q.memberId) || parseInt(params[0]) || 0;
    const players = await db_get('players', { userId });
    const p = players[0];
    const tradeEvent = (p && p.tradeEvent) || { state: 0 };
    if (tradeEvent.state !== 1 || tradeEvent.id !== mid) {
      return { state: 1, data: { errorCode: 1 } };
    }
    let activeTrade = (p && p.activeTrade) || null;
    if (!activeTrade || activeTrade.memberId !== mid) {
      const quality = tradeEvent.quality || 4;
      const marketPrice = quality * 20000 + Math.floor(Math.random() * 10000);
      const currPrice = Math.floor(marketPrice * (0.6 + Math.random() * 0.2));
      activeTrade = { memberId: mid, currPrice, marketPrice, bargainTimes: 0 };
      await db_update('players', { userId }, { activeTrade });
    }
    return { state: 1, data: {
      id: tradeEvent.teamId || 101,
      npcTeam: tradeEvent.npcTeam || 'npc_team_1',
      currPrice: activeTrade.currPrice,
      marketPrice: activeTrade.marketPrice,
      bargainTimes: activeTrade.bargainTimes,
    }};
  }

  // === 交涉转会 — 加价议价 ===
  if (action === 'member@bargain') {
    const mid = parseInt(q.memberId) || parseInt(params[0]) || 0;
    const players = await db_get('players', { userId });
    const p = players[0];
    const activeTrade = (p && p.activeTrade) || {};
    const marketPrice = activeTrade.marketPrice || 30000;
    const addPrice = Math.floor(marketPrice * (0.1 + Math.random() * 0.2));
    const newBargainTimes = (activeTrade.bargainTimes || 0) + 1;
    await db_update('players', { userId }, {
      activeTrade: {
        ...activeTrade,
        memberId: mid,
        currPrice: (activeTrade.currPrice || 0) + addPrice,
        marketPrice: marketPrice,
        bargainTimes: newBargainTimes,
      }
    });
    return { state: 1, data: {
      addPrice,
      succ: [
        "虽然很欣赏这位球员的价值，但我们无法接受这样的报价",
        "对不起，我们不能接受你的报价",
        "你的报价简直就是对我们的侮辱",
        "对方在苦笑，看来加价还是有希望的"
      ]
    }};
  }

  if (action === 'member@saleMember' || action === 'member@refuseSale') {
    const mid = parseInt(q.memberId) || parseInt(params[0]) || 0;
    if (action === 'member@saleMember' && await require('./friends').loanReserved(userId, mid)) {
      return { state:0, data:{ msg:'请先结束该球员的外租' } };
    }
    await db_update('members', { userId, memberId: mid }, { saleState: action === 'member@saleMember' ? 1 : 0 });
    return { state: 1, data: { state: 1 }};
  }

  // 8ef88f20:249,296–314。撤回传明确的空串。省略或传数字仍是球衣操作。
  const jerseyArgs = [q.num, q.param2, params[1]].filter(v => v !== undefined);
  const recall = action === 'member@grantNumber' && jerseyArgs.includes('');
  if (action === 'member@getDeleteMemberInfo' || action === 'member@deleteMember' || recall) {
    const reject = msg => ({ state: 0, data: { msg } });
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const all = await db_get('members', { userId });
    const rows = all.filter(m => Number(m.memberId) === mid);
    if (!mid || rows.length !== 1 || (recall ? !hasListing(rows[0]) ||
        jerseyArgs.some(v => v !== '') || params.length > 2 : !signedForNumbers(rows[0]))) {
      return reject('请重新选择球员');
    }
    const m = rows[0];
    const relation = trainingRelation(m);
    if (!relation) return reject('私教训练记录异常');
    if (action === 'member@getDeleteMemberInfo') {
      // 确认框显示挂牌费用，不是市场身价。当前挂牌不扣费。
      return { state: 1, data: { memberId: m.memberId, memberName: m.name, quality: m.quality,
        zsFlag: relation.zsFlag, cost: 0 } };
    }
    if ([1, 2, 3].includes(relation.zsFlag)) return reject('请先终止私教训练');
    if (!recall && (m.marketListing != null || ![true,1,'1'].includes(m.isSigned))) {
      return reject('请先核对签约记录');
    }
    const [p] = await db_get('players', { userId });
    if (!p) return reject('球队不存在');
    const blocked = await listingBlocked(p, m, all, recall);
    if (blocked) return reject(blocked);
    // 保留原卡及球衣，暂离签约名单，不能作为自动布阵或换人候选。
    const patch = recall ? { isSigned:m.marketListing.signed, marketListing:undefined }
      : { isSigned:false, marketListing:{ memberId:m.memberId, signed:m.isSigned } };
    return matchTransaction(async () => {
      if (!await db_update('members', { userId, memberId:m.memberId }, patch)) throw new Error('market listing');
      const { data } = await handle('member@getMemberList', [], userId, {});
      data.members = data.members.filter(card => Number(card.memberId) === mid);
      if (data.members.length !== 1) throw new Error('market listing response');
      return { state: 1, data };
    });
  }

  // === 转会市场附属 — 扩展容量 ===
  // 2026-11-01 问题5：旧实现每次都回 capacity:31、nextEnlargeCost:800，
  // 既没把新容量落库、也没递增价格，买第二次/第三次还是 31（挂牌页容量永远不变）。
  // 现在容量存 players.capacity（默认 30），每次 +1，价格 +300（原版具体曲线不可得，
  // 沿用现有 500→800 的差值；TODO_VERIFY）。
  if (action === 'team@enlargeCapacity') {
    const players = await db_get('players', { userId });
    const p = players[0];
    if (!p) return { state: 0, data: { msg: '玩家不存在' } };
    const curCap = Number(p.capacity) > 0 ? Number(p.capacity) : 30;
    const enlargeCost = Number(p.enlargeCost) > 0 ? Number(p.enlargeCost) : 500;
    if ((p.gold || 0) < enlargeCost) {
      return { state: 1, data: { costType: 1, nextEnlargeCost: enlargeCost, capacity: curCap, gold: p.gold || 0, diam: p.diam || 0, energy: p.energy || 0, msg: '金币不足' } };
    }
    const nextCap = curCap + 1;
    const nextCost = enlargeCost + 300;
    await db_update('players', { userId }, { gold: (p.gold || 0) - enlargeCost, capacity: nextCap, enlargeCost: nextCost });
    const res = await getPlayerResources(userId);
    return { state: 1, data: { costType: 1, nextEnlargeCost: nextCost, capacity: nextCap, gold: res.gold, diam: res.diam, energy: res.energy }};
  }

  // 4967ac3e:191–239，选择器的 members 只查实际占用者。预览号不写回。
  if (action === 'team@getTeamNumInfo') {
    const signed = (await db_get('members', { userId })).filter(signedForNumbers);
    const { members, teamNumInfo } = jerseyPreviews(signed);
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const index = Math.max(0, signed.findIndex(m => Number(m.memberId) === mid));
    const own = signed.length ? numberCard(signed[index], await rosterInventory(userId)) : null;
    if (own) displayJersey(own, teamNumInfo[index].num);
    return { state: 1, data: { own, target: null, members, teamNumInfo } };
  }

  if (action === 'team@changeNumber' || action === 'team@active' || action === 'member@grantNumber') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const number = numberParameter(q.num, q.param2, params[1]);
    return changeJersey(action, userId, mid, number);
  }

  // member@getLegendsInfo — 已移至 handlers/legend.js

  // 属性培养以面板强化为准（包括赠级）。未记录 isSigned 的旧阵容仍可用。
  const arg = (key, i) => {
    const values = [q[key], q['param' + (i + 1)], params[i]].filter(v => v !== undefined);
    return values.every(v => ['string', 'number'].includes(typeof v) && String(v) === String(values[0]))
      ? values[0] : null;
  };
  const integer = v => Number.isSafeInteger(v) ||
    (typeof v === 'string' && /^-?\d+$/.test(v) && Number.isSafeInteger(Number(v)));
  const integers = values => Array.isArray(values) && values.length === 8 && values.every(integer);
  function canTrain(row) {
    return growthSigned(row) &&
      wholeCount(row.star) >= TRAIN_UNLOCK_STAR && Number.isSafeInteger(attrCapUnits(Number(row.star)) * 10);
  }

  if (['member@getTrainMemberList', 'member@getMemberTrainInfo', 'member@train',
    'member@saveTrain', 'member@trainOneKey'].includes(action)) {
    const reject = msg => ({ state: 0, data: { state: 0, msg } });
    const [player] = await db_get('players', { userId });
    if (!player) return reject('球队不存在');

    const trainFields = row => trainingQuote(row, player, true);

    // === 球员强化 — 训练球员列表 ===
    if (action === 'member@getTrainMemberList') {
      const allRows = await db_get('members', { userId });
      // 属性培养列表门槛：强化 +5 才开放（2026-10-31 用户二次确认；与客户端文案
      // 「请将球员强化至+5」一致）。蓝卡(Q3)上限 +4，要突破到紫卡才可能进来。
      const signedRows = allRows.filter(m => canTrain(m) && trainFields(m));
      const qualityDist = {};
      signedRows.forEach(m => { qualityDist[m.quality] = (qualityDist[m.quality]||0)+1; });
      console.log('[TRAIN_MEMBER_LIST] userId=' + userId + ' total=' + allRows.length + ' filtered=' + signedRows.length + ' qualityDist=' + JSON.stringify(qualityDist));
      const tickets = starTickets(player.breakStarItems);
      const equipBag = previewEquipBag(player.equipBag);
      const signedList = signedRows.map(m => buildGrowthCard({
        memberId: m.memberId, name: m.name, quality: m.quality, ...starProgress(m),
        type: m.type, line: m.line, x: m.posX, posName: m.posName,
        jerseyNum: m.jerseyNum, foot: m.foot, level: m.level || 1,
        hp: m.hp, att: m.att, def: m.def, keep: m.keep || m.keepStat,
        kick: m.kick, intercept: m.intercept, endure: m.endure,
        pass: m.pass || m.passStat, resist: m.resist, ability: m.ability,
        speed: m.speed, height: m.height, skills: m.skills, _isOwned: true,
        zsFlag: m.zsFlag, girlFriend: m.girlFriend,
        breakStarItemNum: m.breakStarItemNum, _breakStarItems: tickets,
        _equip: m.equip, _equipBag: equipBag, _training: trainingPool(player), _allLegendEquips: player.legendEquips ?? null,
        worthLv: m.worthLv, talentMax: m.talentMax,
        talentAttribute: m.talentAttribute, attrsSelectInfo: m.attrsSelectInfo,
        recommandAdd: m.recommandAdd !== undefined ? m.recommandAdd : getDefaultRecommandAdd(m.type, MEMBER_DB.getMemberData(m.memberId) || {}),
      }, m));
      await applyBreakSources(userId, player, signedList.map(m => m.equipList?.[0]));
      for (const card of signedList) card.memberNum = card.jerseyNum || card.num || 1;
      return { state: 1, data: { members: signedList } };
    }

    const mid = wholeCount(arg('memberId', 0));
    const m = growthMember(await db_get('members', { userId }), mid);
    if (!canTrain(m)) return reject('请先签约并将球员强化至+5');
    const where = { userId, memberId: m.memberId };
    const fields = trainFields(m);
    if (!fields) return reject('训练次数异常');

    const tpl = MEMBER_DB.getMemberData(mid) || {};
    const [dbRow] = await db_get('members_db', { memberId: mid });
    const legendEquips = player?.legendEquips;
    const info = async patch => {
      const card = buildFullMemberInfo(dbRow || tpl, { ...m, ...patch }, legendEquips, undefined, player);
      await applyBreakSources(userId, player, card.equipSlots);
      return Object.assign(card, fields);
    };
    if (action === 'member@getMemberTrainInfo') return { state: 1, data: await info() };

    const star = Number(m.star);
    const quality = wholeCount(m.quality === undefined ? 1 : m.quality);
    const idx = m.recommandAdd === undefined ? getDefaultRecommandAdd(m.type, tpl) : m.recommandAdd;
    const oldTA = trainingValues(m);
    if (!oldTA || !validCount(idx) || Number(idx) >= 8 || !quality ||
        [m.talentPoint, m.worthLv].some(v => v !== undefined && !validCount(v)) ||
        TRAIN_ATTR_FIELDS.some(k => m[k] != null && !integer(m[k]))) {
      return reject('球员训练数据异常');
    }
    const pending = m._trainResult;
    if ((pending != null && !integers(pending)) ||
        (m._talentUp != null && m._talentUp !== pending?.join(','))) return reject('待保存结果异常');
    const rec = Number(idx);
    const ta = [...oldTA];
    const talentMax = attrCapUnits(star);
    const caps = ta.map((_, i) => i === 0 ? talentMax * 10 : talentMax);
    // 培养预览和保存之间可能已办证。已满和历史超限的属性不再参与增减。
    const bounded = (v, i) => ta[i] >= caps[i] ? 0 : Math.min(Number(v), caps[i] - ta[i]);
    const delta = Array(8).fill(0);
    const patch = {};
    const debit = {};
    const data = { state: 1 };
    const single = action === 'member@train';
    const batch = action === 'member@trainOneKey';
    let retained = false;

    if (single || batch) {
      const type = wholeCount(arg('type', 1));
      const rawTimes = arg('times', single ? 2 : 3);
      const times = single && rawTimes === undefined ? 1 : wholeCount(rawTimes);
      if (![1, 2].includes(type) || !times || times > (single ? 1 : 50)) return reject('训练类型或次数错误');

      // gg_570：至少一项勾选属性提升才保存整次结果。兼容旧请求传 0 沿用上次选择。
      const rawMask = arg('attrsSelectInfo', 2);
      const mask = single ? '11111111' : (rawMask === 0 || rawMask === '0' ? m.attrsSelectInfo || '11111111' : rawMask);
      if (typeof mask !== 'string' || !/^[01]{8}$/.test(mask) || !mask.includes('1')) return reject('请选择培养属性');
      const full = () => ta.every((v, i) => mask[i] === '0' || v >= caps[i]);
      if (full()) return reject('所选属性已满');

      // 一包只能回传一种 costType。免费池耗尽后，客户端下一包才请求付费。
      const normal = type === 1;
      const pool = normal ? 'freeNormalTrain' : 'freeSpecialTrain';
      const free = fields[pool] > 0;
      const key = free ? pool : normal ? 'point' : 'diam';
      const unit = free ? 1 : (normal ? fields.normalTrainCost : fields.specialTrainCost).cost;
      let balance = free ? fields[pool] : player[key];
      if (balance === undefined) balance = normal ? require('../progression-config').STARTER_TEMPLATE.point : 0;
      if (!validCount(balance) || Number(balance) < times * unit) {
        return reject(free ? '免费训练次数不足' : normal ? '声望不足' : '钻石不足');
      }

      const results = [];
      for (let t = 0; t < times && !full(); t++) {
        const roll = generateTrainResult(type).map(bounded);
        if (single) {
          patch._trainResult = roll;
          patch._talentUp = roll.join(',');
          break;
        }
        const canSave = roll.some((v, i) => mask[i] === '1' && v > 0);
        if (canSave) {
          retained = true;
          for (let i = 0; i < 8; i++) {
            delta[i] += roll[i];
            ta[i] += roll[i];
          }
        }
        results.push({ trainResult: roll.join(','), canSave,
          isAttrFull: ta.map((v, i) => v >= caps[i] ? '1' : '0').join('') });
      }
      data.costType = normal ? (free ? 1 : 2) : (free ? 3 : 4);
      data.cost = unit * (single ? 1 : results.length);
      debit[key] = Number(balance) - data.cost;
      if (key === 'point') debit.lastPoint = Number(balance);
      if (free) fields[pool] = debit[key];
      fields.freeTrain = fields.freeNormalTrain;
      if (batch) {
        patch.attrsSelectInfo = mask;
        Object.assign(data, { results, talentUp: delta.join(','), isSelectedAttrFull: full() });
      }
    } else {
      // 保存上次已付费的结果，旧档可能只存了数组。
      if (!pending) return reject('没有有效的待保存结果');
      const adjusted = pending.map(bounded);
      retained = adjusted.some(v => v > 0);
      if (retained) adjusted.forEach((v, i) => { ta[i] += v; });
    }

    const worth = resolveWorthLv(oldTA[rec], star, m.worthLv, quality, rec);
    if (single) {
      Object.assign(data, fields, { memberAttType: memberAttTypeOf(m, tpl),
        talentUp: patch._talentUp, talentAttribute: oldTA.join(','),
        talentPoint: Number(m.talentPoint) || 0, talentMax, nextWorthLv: worth + 1,
        needAtb: worthNeedAtb(oldTA[rec], star, worth, rec), addWorth: calcAddWorth(worth) });
    } else {
      patch._trainResult = null;
      patch._talentUp = null;
      if (retained) {
        if (!ta.every(Number.isSafeInteger)) return reject('属性异常');
        const base = absorbNegativeTrain(m, tpl, ta);
        if (!Object.values(base).every(Number.isSafeInteger)) return reject('基础属性异常');
        Object.assign(patch, base, { ...trainingPatch(m, ta),
          worthLv: resolveWorthLv(ta[rec], star, worth, quality, rec) });
      }
      if (batch) Object.assign(data, { worthLv: patch.worthLv ?? worth, memberInfo: await info(patch) });
    }

    const response = single || batch ? data : await info(patch);
    if ((single || batch) && !await db_update('players', { userId }, debit)) throw new Error('训练扣费失败');
    if (!await db_update('members', where, patch)) throw new Error('训练结果写入失败');
    if ((single || batch) && Number.isSafeInteger(data.cost) && data.cost > 0) {
      await require('../task-status').recordGoal(userId, 25);
    }
    return { state: 1, data: response };
  }

  if (action === 'member@changeRecommandAtt') {
    const reject = msg => ({ state: 0, data: { state: 0, msg } });
    const mid = wholeCount(arg('memberId', 0));
    const target = arg('recommandAtt', 1);
    if (!mid || !validCount(target) || Number(target) >= 8) return reject('球员或属性编号无效');
    const m = growthMember(await db_get('members', { userId }), mid);
    if (!growthSigned(m)) return reject('未找到唯一的已签约球员');
    if (m._trainResult != null || m._talentUp != null) return reject('请先处理待保存的培养结果');
    const values = trainingValues(m);
    const tpl = MEMBER_DB.getMemberData(mid) || {};
    const old = m.recommandAdd === undefined ? getDefaultRecommandAdd(m.type ?? tpl.type, tpl) : m.recommandAdd;
    if (!values || !validCount(old) || Number(old) >= 8) return reject('球员培养记录异常');
    if (!recommendationOpen(m)) return reject('请先将球员升至一星');
    const from = Number(old), to = Number(target);
    if (from !== to) {
      // 41961a2a:998–1016。体力按十倍交换，旧档不足十点的尾数留在体力中。
      if (from === 0 || to === 0) {
        const other = from || to;
        const hp = values[0];
        // 旧培养可能有负值。固定非负尾数，跨零往返也能还原原始两项。
        const scaled = values[other] * 10;
        if (!Number.isSafeInteger(scaled)) return reject('球员体力数值异常');
        values[0] = scaled + (hp % 10 + 10) % 10;
        values[other] = Math.floor(hp / 10);
        if (!Number.isSafeInteger(values[0])) return reject('球员体力数值异常');
      } else {
        [values[from], values[to]] = [values[to], values[from]];
      }
      const patch = { recommandAdd: to, recommandManual: 1, ...trainingPatch(m, values) };
      if (!await db_update('members', { userId, memberId: m.memberId }, patch)) throw new Error('修改推荐属性写入失败');
    }
    return { state: 1, data: { state: 1, recommandAdd: to, trainAttributes: values,
      talentAttribute: values.join(','), changeRecommandState: 1, changeRecommandCost: 0 } };
  }

  // === 办证：用证书提升评价（member@increaseWorthLv） ===
  // 客户端契约（41961a2a:1243-1305 / 1104-1240）：
  //   · 参数 attIndex 从 0 开始（certAttrIndex-1），worthLv = 证书等级
  //   · 确认框：「评价将从 X 提升为 Y」或「评价不变」，所选属性 +maxPoint（体力 ×10）
  //   · 返回值吃：addWorth / worthLv / nextWorthLv / needAtb + 完整 memberInfo
  // 证书：DropItem.credi = 23（客户端 Datas/DropItems），存放在 players.certs（JSON: {"2":3}）
  // 闸门：属性/强化撑不到的等级不能办（攻略+客户端「强化上限」规则）
  if (action === 'member@increaseWorthLv') {
    const mid = wholeCount(arg('memberId', 0));
    const attIndex = arg('attIndex', 1);
    const certGrade = wholeCount(arg('worthLv', 2));
    if (!validCount(attIndex) || Number(attIndex) >= 8) return { state: 0, data: { msg: '属性编号无效' } };
    const attIdx = Number(attIndex);
    if (certGrade < 2 || certGrade > 11) return { state: 0, data: { msg: '证书等级无效' } };
    const m = growthMember(await db_get('members', { userId }), mid);
    if (!canTrain(m)) return { state: 0, data: { msg: '请先签约并将球员强化至+5' } };

    const [player] = await db_get('players', { userId });
    const inv = growthRecord(player?.certs);
    if (!inv || !wholeCount(inv[certGrade])) {
      return { state: 0, data: { msg: worthGradeName(certGrade) + '级证书不足或库存异常' } };
    }
    const _q = m.quality || 1;
    const _star = Number(m.star);
    const _recommandIdx = (m.recommandAdd !== undefined ? m.recommandAdd : getDefaultRecommandAdd(m.type, MEMBER_DB.getMemberData(mid) || {}));
    const _ta = trainingValues(m);
    if (!_ta || !validCount(_recommandIdx) || Number(_recommandIdx) >= 8 ||
        !validCount(m.worthLv ?? 0) || !validCount(m.price ?? 0)) {
      return { state: 0, data: { msg: '球员培养记录异常' } };
    }
    const curWorthLv = resolveWorthLv(_ta[_recommandIdx] || 0, _star, m.worthLv, _q, _recommandIdx);
    // 强化上限：当前星级最多能撑到的评价等级（证书不能突破这个上限）
    const maxGrade = capGrade(_star);
    if (certGrade > maxGrade) {
      console.log('[WORTH] reject user=' + userId + ' member=' + mid + ' cert=' + certGrade +
        ' star=' + _star + ' capGrade=' + maxGrade);
      return { state: 0, data: { msg: '强化等级不足：当前最多只能办到 ' + worthGradeName(maxGrade) + ' 级，请先强化球员' } };
    }

    // 41961a2a:1275–1280 直接赋值。按所选属性原单位比较（体力 ×10），不以总评价挡其他属性。
    const certAttr = certAttrValue(certGrade, attIdx);
    if (certAttr <= _ta[attIdx]) return { state: 0, data: { msg: '该证书不能提升所选属性，未消耗证书' } };
    const consumed = consumeCertFromInventory(inv, certGrade);
    if (!consumed.ok) return { state: 0, data: { msg: worthGradeName(certGrade) + '级证书不足' } };
    _ta[attIdx] = certAttr;
    // 评价：证书直接升到证书等级；同时按「总属性」重算（取高者），只升不降
    const newWorthLv = Math.max(curWorthLv, certGrade, resolveWorthLv(_ta[_recommandIdx] || 0, _star, curWorthLv, _q, _recommandIdx));
    // 身价：逐级累加（只有真的升了评价才加）
    let addWorth = 0;
    for (let lv = curWorthLv; lv < newWorthLv; lv++) addWorth += calcAddWorth(lv);
    const _tplRows = await db_get('members_db', { memberId: mid });
    const _tpl = _tplRows[0] || (MEMBER_DB && MEMBER_DB.getMemberData ? (MEMBER_DB.getMemberData(mid) || {}) : {});
    const _basePrice = Number(m.price) || Number(_tpl.price) || _q * 50000;
    const newPrice = _basePrice + addWorth;

    if (!Number.isSafeInteger(newPrice)) return { state: 0, data: { msg: '球员身价异常' } };
    if (!await db_update('players', { userId }, { certs: JSON.stringify(consumed.inv) })) throw new Error('办证扣除失败');
    const updateFields = { worthLv: newWorthLv, price: newPrice, ...trainingPatch(m, _ta) };
    if (!await db_update('members', { userId, memberId: m.memberId }, updateFields)) throw new Error('办证球员写入失败');
    console.log('[WORTH] user=' + userId + ' member=' + mid + ' cert=' + certGrade + ' attIdx=' + attIdx +
      ' attr ' + (m.talentAttribute || '') + ' -> ' + _ta.join(',') +
      ' worthLv ' + curWorthLv + ' -> ' + newWorthLv + ' price ' + _basePrice + ' -> ' + newPrice + ' addWorth=' + addWorth);

    // 返回完整 memberInfo（客户端 updateData 要整包）
    let dbData = null;
    const dbRows = await db_get('members_db', { memberId: mid });
    if (dbRows.length > 0) dbData = dbRows[0];
    else if (MEMBER_DB) { const d = MEMBER_DB.getMemberData(mid); if (d) dbData = d; }
    const merged = { ...m, ...updateFields };
    const pRows6 = await db_get('players', { userId });
    const lEquips6 = pRows6[0]?.legendEquips;
    const _payload = buildFullMemberInfo(dbData || {}, merged, lEquips6, undefined, pRows6[0]);
    await applyBreakSources(userId, pRows6[0], _payload.equipSlots);
    return { state: 1, data: Object.assign({}, _payload, {
      addWorth: addWorth, worthLv: newWorthLv,
      nextWorthLv: Math.min(WORTH_GRADE_UNITS.length - 1, newWorthLv + 1),
      needAtb: worthNeedAtb(_ta[_recommandIdx] || 0, _star, newWorthLv, _recommandIdx),
      // 注意：price 用 _payload.price（buildFullMemberInfo 里含「基础价 × 5% × 强化星级」），
      // 不要用 newPrice（那是入库基础价），否则客户端会看到身价掉了星级加成。
    })};
  }

  // ============================================================
  // 技能操作
  // skills 存在 members_db（基础模板），skillPoint 在 members（用户数据）
  // ============================================================

  // 辅助：获取合并后的成员数据（base + user）
  async function getMergedMember(userId, mid) {
    const userData = growthMember(await db_get('members', { userId }), mid);
    if (!userData || !signedForNumbers(userData)) return null;
    let baseData = null;
    const dbRows = await db_get('members_db', { memberId: mid });
    if (dbRows.length > 0) baseData = dbRows[0];
    else if (MEMBER_DB) {
      const mdata = MEMBER_DB.getMemberData(mid);
      if (mdata) baseData = mdata;
    }
    // 与 formationSkills 的可见槽来源一致。非空旧档缺槽时不可插回模板技能，
    // 否则客户端发来的顺序编号会升级另一格，保存时还会把缺槽写进球员。
    const userSkills = userData.skills;
    const source = userSkills && Object.keys(userSkills).length ? userSkills : baseData?.skills || {};
    if (Array.isArray(source) || typeof source !== 'object') return null;
    const mergedSkills = structuredClone(source);
    // 用 buildDetailSkillsArray 生成 upgradeSkill 变体数据
    // 注意：这里必须按 `ds.slot` 回填（不能用下标 i → slotNames[i]），
    // buildDetailSkillsArray 现在会按品质裁掉未开放的槽，下标会整体前移。
    const _mergedQ = (userData.quality !== undefined && userData.quality !== null) ? userData.quality : (baseData && baseData.quality);
    const detailSkills = buildDetailSkillsArray(mergedSkills, userData.star || 0, _mergedQ, {
      reborn: trainingRelation(userData)?.zsFlag === 4,
      recommandAdd: userData.recommandAdd ?? baseData?.recommandAdd ?? 0, type: userData.type ?? baseData?.type,
    });
    for (const ds of detailSkills) {
      if (ds && ds.slot && mergedSkills[ds.slot]) {
        if (ds.needWorthLv !== undefined) mergedSkills[ds.slot].needWorthLv = ds.needWorthLv;
        if (ds.currWorthLv !== undefined) mergedSkills[ds.slot].currWorthLv = ds.currWorthLv;
      }
    }
    const study = new Map(detailSkills.filter(ds => ds.upgradeSkill).map(ds => [ds.slot, ds.upgradeSkill]));
    return { base: baseData || {}, user: userData, skills: mergedSkills, study };
  }

  // 辅助：在 skills 对象中按 action 名查找技能槽
  // 支持两种匹配：1) raw action 直接匹配  2) 通过 skill-config 的 action 字段匹配
  function findSkillByAction(skills, action) {
    const slotNames = ['active', 'passive', 'num', 'group', 'state', 'ultimate'];
    // 支持数字索引：1=active, 2=passive, 3=num, etc.
    const numIdx = parseInt(action);
    if (numIdx >= 1 && numIdx <= 6) {
      const slotName = slotNames[numIdx - 1];
      return skills[slotName] || null;
    }
    for (const name of slotNames) {
      const sd = skills[name];
      if (!sd) continue;
      // 直接匹配 raw action (config key)
      if (sd.action === action) return sd;
      // 通过 skill-config 的 action 字段匹配
      const cfg = getSkillConfig(name, sd.action);
      if (cfg && cfg.action === action) return sd;
      // 匹配变体 action（upgradeSkill 中的 pos 字段）
      if (sd.upgradeSkill && Array.isArray(sd.upgradeSkill)) {
        if (sd.upgradeSkill.some(v => v.pos === action)) return sd;
      }
    }
    return null;
  }

  // === 技能升级：扣技能点，升技能等级 ===
  if (action === 'member@upgradeSkill') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const skillId = wholeCount(q.skillId === undefined ? params[1] : q.skillId);
    if (!mid || !skillId) return { state: 0, data: { state: 0, msg: '参数错误' } };
    const merged = await getMergedMember(userId, mid);
    if (!merged) return { state: 0, data: { state: 0, msg: '球员不存在' } };
    // skillId 是 buildDetailSkillsArray 里的顺序 id（只数「有 action 的槽」）。
    // 不能直接用 skillId-1 当固定槽位：缺某个槽（如没有关系技能）时后面所有技能都会错位，
    // 客户端点「状态」结果服务端去升「关系」→ 查不到 action 直接 state:0，表现就是「点了没反应」。
    const slotNames = ['active', 'passive', 'num', 'group', 'state', 'ultimate'];
    // skillId 是「可见技能」里的顺序 id，必须与 buildDetailSkillsArray 的裁剪规则完全一致
    // （品质未到的槽根本不下发，客户端也就不会有点它的下标）
    const presentSlots = presentSlotsOf(merged);
    const slotName = presentSlots[skillId - 1];
    if (!slotName) return { state: 0, data: { state: 0, msg: '技能不存在' } };
    const skillData = merged.skills[slotName];
    if (skillData.level != null && !validCount(skillData.level)) {
      return { state: 0, data: { state: 0, msg: '技能等级异常' } };
    }
    const curLevel = Number(skillData.level) || 1;
    // 解锁检查：强化星级必须达到槽位门槛（号码+4 / 关系+7 / 状态+9 / 奥义+11）
    const star = merged.user.star ?? 0;
    const points = merged.user.skillPoint ?? star;
    if (!validCount(star) || !validCount(points)) {
      return { state: 0, data: { state: 0, msg: '强化等级或技能点异常' } };
    }
    const memberStar = Number(star);
    const unlockStar = SLOT_UNLOCK_STAR[slotName] || 0;
    if (memberStar < unlockStar) {
      return { state: 0, data: { msg: '该技能需要强化+' + unlockStar + '解锁（当前+' + memberStar + '）' } };
    }
    // 满级检查：技能等级上限按槽位，受强化等级限制（不超过 star 和 slotMaxLv）
    const slotMaxLv = SLOT_MAX_LEVEL[slotName] || 12;
    const effectiveMax = (memberStar > 0 && memberStar < slotMaxLv) ? memberStar : slotMaxLv;
    if (curLevel >= effectiveMax) return { state: 1, data: { state: 0, msg: '已达当前强化等级的技能上限' } };
    const cost = 1;
    const curPoints = Number(points);
    // 技能点不足：走客户端的「花钻石补」分支（onNoSkillPointClick → upgradeSkill）。
    // 之前这里一律 state:0 拒绝，客户端已经弹过确认框却没有下文 → 用户看到的就是「点了没反应」。
    let payDiam = 0;
    if (curPoints < cost) {
      const pRow = (await db_get('players', { userId }))[0] || {};
      // 与详情同价。未设置单价或旧数值 0 沿用默认价，损坏的报价不自动换价。
      const price = merged.user.upgradeSkillCost;
      const diamondCost = price == null || price === 0 ? 50 : wholeCount(price);
      if (!diamondCost || !validCount(pRow.diam ?? 0)) {
        return { state: 0, data: { state: 0, msg: '升级价格或钻石余额异常' } };
      }
      if ((pRow.diam ?? 0) < diamondCost) {
        return { state: 0, data: { msg: '技能点与钻石都不足（需要 ' + diamondCost + ' 钻石）' } };
      }
      payDiam = diamondCost;
    }
    const userSkills = { ...merged.skills };
    userSkills[slotName] = { ...skillData, level: curLevel + 1 };
    const updateData = { skills: userSkills };
    if (!payDiam) updateData.skillPoint = curPoints - cost;
    if (!await db_update('members', { userId, memberId: merged.user.memberId }, updateData)) throw new Error('技能升级写入失败');
    if (payDiam) {
      const pRow = (await db_get('players', { userId }))[0] || {};
      if (!await db_update('players', { userId }, { diam: (pRow.diam || 0) - payDiam })) throw new Error('技能点补差写入失败');
      console.log('[SKILL] upgrade member=' + mid + ' slot=' + slotName + ' lv ' + curLevel + '→' + (curLevel + 1) + ' 用钻石 ' + payDiam + ' 补技能点');
    } else {
      console.log('[SKILL] upgrade member=' + mid + ' slot=' + slotName + ' lv ' + curLevel + '→' + (curLevel + 1) + ' 技能点 -1（剩余 ' + (curPoints - cost) + '）');
    }
    // 返回完整 memberInfo（客户端 handlerUpgradeSkill 用它 updateData 刷新技能列表）
    const mergedUpdated = { ...merged.user, ...updateData, upgradeSkillCost: merged.user.upgradeSkillCost || 50, upgradeSkillFlag: merged.user.upgradeSkillFlag !== undefined ? merged.user.upgradeSkillFlag : 1 };
    let dbData = null;
    const dbRows = await db_get('members_db', { memberId: mid });
    if (dbRows.length > 0) dbData = dbRows[0];
    else if (MEMBER_DB) { const d = MEMBER_DB.getMemberData(mid); if (d) dbData = d; }
    const pRows5 = await db_get('players', { userId });
    const lEquips5 = pRows5[0]?.legendEquips;
    const resp = buildFullMemberInfo(dbData || {}, mergedUpdated, lEquips5, undefined, pRows5[0]);
    await applyBreakSources(userId, pRows5[0], resp.equipSlots);
    // 货币变化也要带回，客户端顶栏才会刷新
    resp.gold = (pRows5[0] && pRows5[0].gold) || 0;
    resp.diam = (pRows5[0] && pRows5[0].diam) || 0;
    return { state: 1, data: resp };
  }

  // === 变体技能 — 选择变体（双功能：切换已学习变体 / 选择新变体开始训练） ===
  // 客户端调用：member@chooseAdvanceSkill&memberId=..&skillId=<变体 action>&pos=<技能数组下标+1>
  // （89fe608c:1835 chooseStudySkill → actions.chooseStudySkill）
  // 注意：pos 是「skills 数组下标 + 1」，不是固定槽位号。buildDetailSkillsArray 只输出
  // 「有 action 的槽」，缺某个槽时后面的下标整体前移，用 slotNames[pos-1] 会切错技能。
  if (action === 'member@chooseAdvanceSkill') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const skillId = String(q.skillId !== undefined ? q.skillId : (params[1] !== undefined ? params[1] : ''));
    const pos = String(q.pos !== undefined ? q.pos : (params[2] !== undefined ? params[2] : ''));
    const merged = await getMergedMember(userId, mid);
    if (!merged) return { state: 0, data: { state: 0 } };
    const { slot, target, variant: existing } = studyBranch(merged, pos, skillId);
    if (!existing) return studyFailure(slot, { msg: '请先完成当前进修，并检查下一分支的强化要求' });
    for (const v of merged.study.get(slot)) v.choose = v === existing ? 1 : 0;
    if (slot !== 'passive' && existing.learn > 0) target.activeVariant = existing.pos;
    if (!await db_update('members', { userId, memberId: merged.user.memberId }, { skills: merged.skills })) throw new Error('进修写入失败');
    return { state: 1, data: { state: 1, point: existing.point || 0, maxPoint: existing.maxPoint || ADVANCE_MAX_POINT } };
  }

  // === 变体技能 — 训练（消耗材料 currItem，每次减 1） ===
  if (action === 'member@trainAdvanceSkill') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const skillId = q.skillId || params[1] || '';
    const pos = q.pos || params[2] || '';
    const merged = await getMergedMember(userId, mid);
    if (!merged) return { state: 0, data: { state: 0 } };
    const { slot: _slotOfTarget, target, variant } = studyBranch(merged, pos, skillId);
    if (!variant || !variant.choose || variant.learn > 0) return studyFailure(_slotOfTarget);
    // 已按槽位和已学数量校验，此处保留旧档记录中更高的强化要求。
    const _needLv = target.upgradeSkillNeedLv || ADVANCE_UNLOCK_LV;
    const _curStar = merged.user.star || 0;
    if (_curStar < _needLv) {
      return studyFailure(_slotOfTarget, { needLv: _needLv, star: _curStar });
    }
    // 附加门槛：个别技能可要求突破星级（默认 0 = 不拦）；转生球员直接放行
    // 号码和关系技已在 studyBranch 按真实等级、旧档星级与转生状态校验。
    const _needBS = ['group','num'].includes(_slotOfTarget) ? 0 : (SLOT_NEED_BREAK_STAR[_slotOfTarget] || 0);
    const _curBS = (merged.user.wake && merged.user.wake.breakStar) || 0;
    const _reborn = Number(merged.user.girlFriend?.zsFlag || merged.user.zsFlag) === 4;
    if (_needBS > 0 && !_reborn && _curBS < _needBS) {
      return { state: 1, data: { state: 0, needBreakStar: _needBS, breakStar: _curBS } };
    }
    // 扣除进修面板为这一分支显示的道具。
    const _studyPic = variant.itemPic;
    const _studyItemId = STUDY_ITEM_ID[_studyPic] || 0;
    const _pRow = (await db_get('players', { userId }))[0] || {};
    const _bag = growthRecord(_pRow.equipBag);
    const count = studyCount(_bag, _studyPic);
    if (!count) {
      return studyFailure(_slotOfTarget, { needItem: _studyItemId, itemPic: _studyPic });
    }
    // 检查进度：point < maxPoint（原版 100，旧存档 <100 自动归一）
    if (!variant.maxPoint || variant.maxPoint < ADVANCE_MAX_POINT) variant.maxPoint = ADVANCE_MAX_POINT;
    if ((variant.point || 0) >= variant.maxPoint) return studyFailure(_slotOfTarget);
    if (count === 1) delete _bag[_studyItemId];
    else _bag[_studyItemId] = { ..._bag[_studyItemId], num: count - 1 };
    if (!await db_update('players', { userId }, { equipBag: JSON.stringify(_bag) })) throw new Error('进修扣料写入失败');
    variant.train = (variant.train || 0) + 1;
    // 进修进度：每消耗 1 个道具随机 +1 / +2 / +5 / +10（官方攻略数值）
    const _roll = Math.random();
    const rolled = _roll < 0.60 ? 1 : _roll < 0.85 ? 2 : _roll < 0.97 ? 5 : 10;
    const addPoint = Math.min(rolled, variant.maxPoint - (variant.point || 0));
    variant.point = (variant.point || 0) + addPoint;
    if (!await db_update('members', { userId, memberId: merged.user.memberId }, { skills: merged.skills })) throw new Error('进修写入失败');
    return { state: 1, data: { state: 1, addPoint, crit: rolled } };
  }

  // === 变体技能 — 学习（需要 point >= maxPoint 且 currWorthLv >= needWorthLv） ===
  if (action === 'member@learnAdvanceSkill') {
    const mid = numberParameter(q.memberId, q.param1, params[0]);
    const skillId = q.skillId || params[1] || '';
    const pos = q.pos || params[2] || '';
    const merged = await getMergedMember(userId, mid);
    if (!merged) return { state: 0, data: { state: 0 } };
    const { slot, target, variant } = studyBranch(merged, pos, skillId);
    if (!variant) return studyFailure(slot);
    if ((variant.learn || 0) > 0) {
      // 重放同一条已生效的学习只回执。详情算出的下一档身价门槛不能趁重放写回。
      const selected = target.activeVariant === variant.pos &&
        merged.study.get(slot).every(v => Number(v.choose || 0) === (v === variant ? 1 : 0));
      if (slot !== 'passive' && !selected) {
        target.activeVariant = variant.pos;
        for (const v of merged.study.get(slot)) v.choose = v === variant ? 1 : 0;
        if (!await db_update('members', { userId, memberId: merged.user.memberId }, { skills: merged.skills })) throw new Error('进修写入失败');
      }
      return { state: 1, data: { state: 1 } };
    }
    // 正式学习门槛：point 必须练满；身价等级 currWorthLv >= needWorthLv（客户端
    // 89fe608c:1578-1600 的两段判断）。旧实现直接跳过，等于零消耗学会。
    const _maxPoint = Math.max(ADVANCE_MAX_POINT, Number(variant.maxPoint) || 0);
    const _point = Number(variant.point) || 0;
    if (_point < _maxPoint) {
      return studyFailure(slot, { needPoint: _maxPoint, point: _point });
    }
    const _needWorth = Number(target.needWorthLv) || 0;
    // 大师交流改变推荐项后，存档评级可能低于培养值已达到的评级。
    const u=merged.user, d=merged.base, trained=trainingValues(u);
    if (!trained || !validCount(u.worthLv ?? 0) || Number(u.worthLv)>=WORTH_GRADE_UNITS.length) return studyFailure(slot);
    const rec = validCount(u.recommandAdd) && Number(u.recommandAdd)<8
      ? Number(u.recommandAdd) : getDefaultRecommandAdd(u.type ?? d.type,d);
    const _currWorth = worthLvVisible(u.star,resolveWorthLv(trained[rec],u.star,u.worthLv,u.quality ?? d.quality,rec));
    // 无评级、无培养字段、技能也没有评级的旧卡沿用原学习资格。显式零值仍要核验。
    const unrated = u.worthLv == null && u.talentAttribute === undefined && u.trainAttributes === undefined &&
      !(Number(target.currWorthLv)>0);
    if (!unrated && _currWorth < _needWorth) {
      return studyFailure(slot, { needWorthLv: _needWorth, currWorthLv: _currWorth });
    }
    variant.learn = (variant.learn || 0) + 1;
    if (slot === 'passive') variant.choose = 0;
    // 首次学习时自动激活为当前变体（被动分支不设 activeVariant，全部生效）
    if (slot !== 'passive') {
      for (const v of merged.study.get(slot)) v.choose = v === variant ? 1 : 0;
      target.activeVariant = variant.pos;
    }
    if (!await db_update('members', { userId, memberId: merged.user.memberId }, { skills: merged.skills })) {
      throw new Error('球员技能学习写入失败');
    }
    if (variant.learn === 1) await require('../task-status').recordGoal(userId, 26, 1, variant.itemPic);
    return { state: 1, data: { state: 1 } };
  }

  // 原版三修公告（126、132）取消遗忘。旧请求不能删除进度或凭空返还技能点。
  if (action === 'member@forgetAdvanceSkill') {
    return { state: 1, data: { state: 0, msg: '三修已开放，可直接切换已学分支' } };
  }

  // ============================================================
  // 技能交换系统 (Communicate)
  // ============================================================

  // 166e2613：属性页按保留、退役传参，技能页按原始左右传参，第三项才是保留者。
  if (action === 'member@getCommunicateList' || action === 'member@getCommunicateBaseAtt' ||
      action === 'member@getCommunicateBaseSkills') {
    const listOnly = action === 'member@getCommunicateList';
    const showSkills = action === 'member@getCommunicateBaseSkills';
    const id1 = numberParameter(showSkills ? q.memberId1 : q.memberId, q.param1, params[0]);
    const members = await db_get('members', { userId });
    const first = growthMember(members, id1);
    if (listOnly) {
      const list = [];
      for (const m of exchangeCandidates(members, id1)) {
        const id = wholeCount(m.memberId);
        const card = MEMBER_DB?.getMemberData(id);
        // 4cb97377 按 type、star、quality 直接比较，数字串和数字混排会中断。
        list.push({
          id, memberId: id, name: m.name || card?.name || '',
          pic: m.pic || card?.pic || String(id),
          type: wholeCount(m.type ?? card?.type), star: Number(m.star), quality: Number(m.quality),
          teamBadge: m.teamBadge || '', team: memberClubs(m)[0] || m.team || '',
          foot: m.foot || card?.foot || 'R', specialMember: validCount(m.specialMember) ? Number(m.specialMember) : (m.specialMember || 0),
          skillPoint: wholeCount(m.skillPoint ?? m.star),
        });
      }
      return { state: 1, data: { list } };
    }

    const id2 = numberParameter(showSkills ? q.memberId2 : q.otherMemberId, q.param2, params[1]);
    const second = growthMember(members, id2);
    const keep = showSkills ? numberParameter(q.mergeMemberId, q.param3, params[2]) : id1;
    if (id1 === id2 || !usableExchange(first) || !usableExchange(second) ||
        (keep !== undefined && keep !== id1 && keep !== id2)) {
      return { state: 0, data: { msg: '交流球员无效或不符合条件' } };
    }
    // 双号旧技能请求没有指定保留者，仍可比较；明确选择后才按正式路径校验退役方。
    if (keep !== undefined) {
      const retire = keep === id1 ? id2 : id1;
      if (isHallKing(retire) || await require('./friends').loanReserved(userId, retire)) {
        return { state: 0, data: { msg: '该球员只能作为交流保留方' } };
      }
    }
    if (!showSkills) {
      // 正式交流只合并两行已存的基础值，均未记录时回退保留卡模板。
      // 166e2613 会把培养逐项取高后单独显示；此处不加培养和装备。
      const merged = { ...first };
      for (const key of TRAIN_ATTR_FIELDS) {
        if (first[key] != null || second[key] != null) {
          merged[key] = Math.max(Number(first[key]) || 0, Number(second[key]) || 0);
        }
      }
      const { base } = calcTotalAttributes(merged, MEMBER_DB?.getMemberData(id1));
      return { state: 1, data: Object.fromEntries(TRAIN_ATTR_FIELDS.map(key => [key, base[key]])) };
    }

    // 原包余下两项为推荐属性和体系。体系只决定最终卡的归属，不参与技能来源排序。
    const indices = [q.recommandAtt, q.param4, params[3]].filter(v => v !== undefined);
    const rec = numberParameter(...indices);
    if (indices.some(v => !validCount(v) || Number(v) !== rec || rec >= TRAIN_ATTR_FIELDS.length)) {
      return { state: 0, data: { msg: '推荐属性无效' } };
    }
    const preview = m => {
      const card = MEMBER_DB?.getMemberData(Number(m.memberId)) || {};
      const raw = formationSkills(m, card);
      const result = buildDetailSkillsArray(raw, Number(m.star), Number(m.quality), {
        type: m.type ?? card.type, recommandAdd: rec ?? m.recommandAdd ?? card.recommandAdd,
      });
      return applyRecommendation(rec === undefined ? m : { ...m, recommandManual: 1, recommandAdd: rec }, result);
    };
    return { state: 1, data: { skill1: preview(first), skill2: preview(second) } };
  }

  // 交换预览（客户端存储整个 data 对象作为 _exchangeMemberInfo）
  if (action === 'member@getCommunicateInfo' || action === 'member@communicate') {
    let cfg = {};
    try { cfg = JSON.parse(q.param1 || params[0] || '{}'); } catch (e) { cfg = {}; }
    // 原生 ExchangeController 发送四个 ID：memberId 是确认框中的退役者。
    // 兼容旧的双 ID 请求（保留者在前），左右顺序只用于解析技能来源。
    if (!cfg || typeof cfg !== 'object') return { state: 0, data: { msg: '交流球员无效' } };
    const native = Object.hasOwn(cfg, 'member1') || Object.hasOwn(cfg, 'member2');
    if (native && (cfg.member1 == null || cfg.member2 == null)) {
      return { state: 0, data: { msg: '交流来源无效' } };
    }
    const mid = wholeCount(native ? cfg.otherMemberId : cfg.memberId);
    const otherMid = wholeCount(native ? cfg.memberId : cfg.otherMemberId);
    if (await require('./friends').loanReserved(userId,otherMid)) return {state:0,data:{msg:'外租中的球员不能退役'}};
    if (isHallKing(otherMid)) return { state: 0, data: { msg: '名人堂专属球王只能作为交流保留方' } };
    if (!mid || !otherMid || mid === otherMid) return { state: 0, data: { msg: '交流球员无效' } };
    const allMembers = await db_get('members', { userId });
    const target = growthMember(allMembers, mid);
    const other = growthMember(allMembers, otherMid);
    if (!growthSigned(target) || !growthSigned(other)) return { state: 0, data: { msg: '球员不存在' } };
    // 原版条件：金色神话（Q6）+ 强化≥11
    if (!canExchange(target) || !canExchange(other)) {
      const reborn = [target, other].some(m => trainingRelation(m)?.zsFlag === 4);
      return { state: 0, data: { msg: reborn ? '转生球员不能参加普通大师交流，世界杯专属交流尚未开放' :
        '大师交流需要未在私教训练中的金色神话球员强化+11以上' } };
    }
    const sources = [target, other];
    if (wholeCount(cfg.member1) === otherMid) sources.reverse();
    if (sources.some((m, i) => cfg['member' + (i + 1)] != null && wholeCount(cfg['member' + (i + 1)]) !== Number(m.memberId))) {
      return { state: 0, data: { msg: '交流来源无效' } };
    }
    const kept = starProgress(target);
    const retired = starProgress(other);
    if (!kept.wake || !retired.wake) return { state: 0, data: { msg: '球员成长记录异常' } };
    const patch = {};
    for (const key of [...TRAIN_ATTR_FIELDS, 'endure', 'worthLv', 'talentPoint', 'talentMax']) {
      if (target[key] != null || other[key] != null) patch[key] = Math.max(Number(target[key]) || 0, Number(other[key]) || 0);
    }
    patch.skillPoint = Math.max(target.skillPoint ?? target.star, other.skillPoint ?? other.star);
    // 等级取高只比较真实强化。保留者的赠送等级、个人券不转移，失败次数只在原阶段有效。
    const real = getRealStar(kept.star, kept.wake);
    patch.star = kept.star - real + Math.max(real, getRealStar(retired.star, retired.wake));
    patch.maxStar = Math.max(kept.maxStar, retired.maxStar);
    patch.wake = { ...kept.wake, breakStar: Math.max(kept.wake.breakStar, retired.wake.breakStar) };
    if (patch.wake.breakStar !== kept.wake.breakStar) {
      patch.wake.breakFailCount = 0;
      patch.wake.increaseQualityRate = breakRatePercent(target.quality, patch.wake.breakStar, 0) / 100;
    }
    if (cfg.foot && sources.some(m => m.foot === cfg.foot)) patch.foot = cfg.foot;
    if (cfg.type != null && sources.some(m => m.type === Number(cfg.type))) {
      patch.type = Number(cfg.type);
      patch.line = lineForType(patch.type);
    }
    const trained = sources.map(trainingValues);
    if (trained.some(v => !v)) return { state: 0, data: { msg: '球员培养记录异常' } };
    const values = TRAIN_ATTR_FIELDS.map((_, i) => Math.max(trained[0][i] || 0, trained[1][i] || 0));
    const units = values.map((v, i) => i ? v : Math.round(v / 10));
    const highest = units.indexOf(Math.max(...units));
    const from = units[cfg.replayAtt] === units[highest] ? Number(cfg.replayAtt) : highest;
    const to = Number(cfg.recommandAtt);
    if (Number.isInteger(to) && to >= 0 && to < values.length) {
      patch.recommandAdd = to;
      patch.recommandManual = 1;
      if (from !== to) {
        values[to] = units[from] * (to ? 1 : 10);
        values[from] = units[to] * (from ? 1 : 10);
      }
    }
    if (!values.every(Number.isSafeInteger)) return { state: 0, data: { msg: '球员培养数值异常' } };
    Object.assign(patch, trainingPatch(target, values));
    // 客户端按原始左右顺序标记来源。未手动选择时只发左卡技能 ID。
    const raw = sources.map(m => formationSkills(m, getMemberDB()?.getMemberData(m.memberId) || {}));
    const lists = sources.map((m, i) => buildDetailSkillsArray(raw[i], m.star, m.quality));
    const skills = { ...raw[sources.indexOf(target)] };
    const slots = ['active', 'passive', 'num', 'group', 'state', 'ultimate'];
    for (const [i, slot] of slots.entries()) {
      const key = String(cfg['skill' + (i + 1)] ?? '');
      if (!key || key === '0') continue;
      const source = key.length === 1 ? 0 : Number(key.slice(-1)) - 1;
      const id = Number(key.length === 1 ? key : key.slice(0, -1));
      if (slot === 'group' && mid === 6460027 && sources[source] === other) {
        return { state: 0, data: { msg: '典藏C罗的双体系不可更换' } };
      }
      if (!lists[source]?.some(sk => sk.id === id && sk.slot === slot)) {
        return { state: 0, data: { msg: '所选技能与技能槽不匹配' } };
      }
      skills[slot] = raw[source][slot];
    }
    if (skills.group) {
      const club = sources.some(m => memberClubs(m).includes(cfg.team)) ? cfg.team : memberClubs(target)[0];
      skills.group = { ...skills.group, selfLinked: true, exchangeClub: club };
    }
    patch.skills = skills;
    if (skills.ultimate?.formation != null) patch.ultimateFormation = skills.ultimate.formation;
    patch.ability = calcAbility({ ...target, ...patch }, patch.line ?? target.line ?? target.type, target.quality);
    const [player] = await db_get('players', { userId });
    const info = buildFullMemberInfo(getMemberDB()?.getMemberData(mid) || {}, { ...target, ...patch }, undefined, undefined, player);
    await applyBreakSources(userId, player, info.equipSlots);
    // ExchangeLayer 预览读单数 skill，球员详情仍读 skills。
    if (action === 'member@getCommunicateInfo') {
      return { state: 1, data: { ...info, skill: info.skills, otherMemberId: otherMid } };
    }
    // ima-sync 094：退役者的神奇装备留在账号内，不能继续绑定已消失的球员。
    const { readLegend, wornBy, release } = require('../legend-equipment');
    const inventory = readLegend(player?.legendEquips);
    if (!inventory) return { state: 0, data: { msg: '神奇装备记录异常，未交流' } };
    const returning = wornBy(inventory, otherMid);
    if (returning.length) {
      returning.forEach(release);
      if (!await db_update('players', { userId }, { legendEquips: JSON.stringify(inventory) })) throw new Error('legend release');
    }
    if (!await db_update('members', { userId, memberId: target.memberId }, patch)) throw new Error('交流结果写入失败');
    // 材料卡永久消失（原版）
    if (!await db_delete('members', { userId, memberId: other.memberId })) throw new Error('交流退役失败');
    return { state: 1, data: info };
  }

  return null;
}

module.exports = { handle, chestBreakMaterials, memberAttTypeOf, recommendationOpen, canAddSquadMember, signTemplate, buildFullMemberInfo, getPriCoachTemplate, QUALITY_MAX_STAR, starProgress, starTickets, growthRecord, validCount, trainingRelation, buildGrowthCard, previewEquipBag, rosterInventory, rosterCard };
