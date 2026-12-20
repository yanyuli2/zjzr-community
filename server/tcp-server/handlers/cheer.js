'use strict';
// ============================================================
// Cheerleader (啦啦队) handlers — cheer@* endpoints
// ============================================================
const fs = require('fs');
const path = require('path');
const { evolutionBranch, evolutionState } = require('../skill-config');
const { trainStaff, validAmount } = require('../staff-growth');
const { db_get, db_update, db_upsert, getPlayerResources } = require('../db');
const { buildFullMemberInfo, getPriCoachTemplate, QUALITY_MAX_STAR, starProgress, growthRecord, validCount, trainingRelation } = require('./squad');
const { getMemberDB, ensureMemberDB, getPlayerPic, breakRatePercent, realStar: getRealStar, privateTrainingStatus, applyTeamExp } = require('../game-data');

// 加载啦啦队模板库
//   pic1/pic2 是客户端拼图用的「裸 token」：Cheers_createBustBig(Bust=Helper.lua:1880)
//   里写的是 cc.Sprite:create(string.format("cheers/body_%s.png", pic1)) /
//   "cheers/clothes_%s.png"，所以下发 "1001"/"1002" 而不是 "body_1001"/"clothes_1002"。
//   带上前缀会让 cc.Sprite:create 返回 nil → slot5:getContentSize() 报
//   "attempt to index a nil value"（2026-10-28 实机 FootballBabyGroup 第二处崩溃）。
//   这里做一次幂等归一，老种子/老 DB 记录里的前缀会自动被剥掉。
const CHEER_DB = {};
const CHEER_DB_PATH = path.join(__dirname, '..', 'data', 'cheers.data.json');
try {
  const text = fs.readFileSync(CHEER_DB_PATH, 'utf8');
  text.trim().split('\n').filter(Boolean).forEach(line => {
    const c = JSON.parse(line);
    c.pic1 = String(c.pic1 || '').replace(/^body_/, '');
    c.pic2 = String(c.pic2 || '').replace(/^clothes_/, '');
    CHEER_DB[c.cheerId] = c;
  });
  console.log('[CHEER] Loaded ' + Object.keys(CHEER_DB).length + ' cheerleader templates');
} catch (e) {
  console.log('[CHEER] Could not load cheers.data.json: ' + e.message);
}

// ------------------------------------------------------------
// 啦啦队位置（助威阵容）
//   位置数量 = 3：客户端 lang 表 baby.position.leader/assist/assist2（啦啦队1/2/3）
//   + FootballBabyGroup.showAppointBaby(86bdf87a:904) 硬编码 for i = 1, 3
// ------------------------------------------------------------
const CHEER_POSITION_COUNT = 3;
const CHEER_UNLOCK_LEVELS = [140, 145, 150]; // gg_545：140 级自选开启，后两位分级开放
// 解锁价格：客户端只把 openCodition[i].unlockCost 显示在确认框（baby.unlock.tip），
// 真实价格在现有素材（1.apk/3.apk/4.4.apk 反编译 + 攻略）里都查不到 → 沿用早期实现值，标 TODO_VERIFY
const CHEER_UNLOCK_COST = 100; // TODO_VERIFY

// 旧库存 1..5 继续可用。客户端 common/gift/equip_%d.png 只接受数字，
// FootballBaby_Date_Detail.plist 只有 +1/+2/+3 三档。未核实适配倍率时按基础档。
const GIFTS_DB = [
  { giftId: 1, name: '哑铃', pic: 101 }, { giftId: 2, name: '杠铃', pic: 102 },
  { giftId: 3, name: '腿举机', pic: 201 }, { giftId: 4, name: '阻力伞', pic: 202 },
  { giftId: 5, name: '标志桶', pic: 301 },
];

// 约会场景数据库
const SCENES_DB = [
  { placeId: 1, placeName: '海边沙滩', pic: 'scene_beach', datingCost: 50, isDating: false, drop: [{ type: 1, id: 1, pic1: 'gold', pic2: 'gold' }] },
  { placeId: 2, placeName: '高级餐厅', pic: 'scene_restaurant', datingCost: 100, isDating: false, drop: [{ type: 2, id: 2, pic1: 'diam', pic2: 'diam' }] },
  { placeId: 3, placeName: '电影院', pic: 'scene_cinema', datingCost: 30, isDating: false, drop: [{ type: 1, id: 1, pic1: 'gold', pic2: 'gold' }] },
  { placeId: 4, placeName: '游乐园', pic: 'scene_park', datingCost: 80, isDating: false, drop: [{ type: 3, id: 3, pic1: 'exp', pic2: 'exp' }] },
  { placeId: 5, placeName: '巴黎铁塔', pic: 'scene_paris', datingCost: 200, isDating: false, drop: [{ type: 2, id: 2, pic1: 'diam', pic2: 'diam' }] },
];

// ============================================================
// 数据访问辅助函数
// ============================================================

async function getPlayerCheers(userId) {
  const rows = await db_get('players', { userId });
  const p = rows[0] || {};
  return Array.isArray(p.cheers) ? p.cheers : [];
}

// 位置解锁表：cheerSlots[1..3] > 0 = 该位置已解锁
//   早期实现把它当"每格容量"用，还混进过非位置键（如球队 id 3010201）→ 这里只认 1..3 并归一成 0/1
const DEFAULT_CHEER_SLOTS = { 1: 1, 2: 0, 3: 0 };
async function getPlayerCheerSlots(userId) {
  const rows = await db_get('players', { userId });
  const p = rows[0] || {};
  const raw = p.cheerSlots || DEFAULT_CHEER_SLOTS;
  const out = {};
  for (let i = 1; i <= CHEER_POSITION_COUNT; i++) {
    out[i] = validAmount(raw[i]) && Number(raw[i]) > 0 ? 1 : 0;
  }
  // 旧档可能另有未识别的位置键。只生成界面视图，不在读取或拒绝时清洗。
  if (p.level >= 141) out[1] = 1;
  return out;
}

const AWAKE_SCORES = { 1: 'addEndureScore', 2: 'addLvScore', 3: 'addSkillScore', 4: 'wakeScore' };
const AWAKE_PIECES = 10; // 官网 gg_561，8fb7ced4:216 只在持券时显示使用按钮。

function awakeStock(tickets, pieces) {
  if (!validCount(tickets ?? 0) || !validCount(pieces)) return null;
  const awakeTicket = Number(tickets ?? 0) + Math.floor(pieces / AWAKE_PIECES);
  return validCount(awakeTicket) ? { awakeTicket, awakePiece: pieces % AWAKE_PIECES } : null;
}

function awakeComplete(type, wake, awake) {
  return (type === 1 && (awake.nowAddEndure ?? wake.nowAddEndure) >= 5) ||
    (type === 2 && wake.nowAddLv >= 8) || (type === 3 && evolutionState(awake.skillEvolved)) ||
    (type === 4 && awake.extraActiveSkillTimes > 0) || (type === 5 && awake.skill5Unlocked) ||
    (type === 6 && awake.skill6Unlocked);
}

// 缺字段可以从空列表开始，损坏的原文不能当成空闲私教或空名单。
function trainingRows(raw) {
  if (raw == null || raw === '') return [];
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (e) { return null; }
  }
  if (!Array.isArray(raw) || raw.some(r => !r || typeof r !== 'object' || Array.isArray(r))) return null;
  return raw.map(r => ({ ...r })); // db_get 返回缓存对象，写入成功前只改副本。
}

// 旧档可能只在某条训练记录上保留球队碎片。相同的快照不累加，冲突时保留原文。
function trainingPieces(player, rows) {
  // 球队显式零值仍有效。损坏值不能按缺字段从旧训练行覆盖。
  if (player.awakePiece != null) return validCount(player.awakePiece) ? Number(player.awakePiece) : null;
  let pieces = 0;
  for (const row of rows) {
    if (row.awakePiece == null) continue;
    if (!validCount(row.awakePiece)) return null;
    const value = Number(row.awakePiece);
    if (value && pieces && value !== pieces) return null;
    pieces = value || pieces;
  }
  return pieces;
}

async function trainingPlayer(player) {
  const tutors = trainingRows(player.priCoaches);
  const rows = trainingRows(player.cheerDating);
  if (!tutors || !rows) return null;
  for (const row of rows) {
    for (const key of ['girlId', 'coachId', 'memberId']) {
      if (typeof row[key] === 'string' && /^\d+$/.test(row[key])) row[key] = Number(row[key]);
    }
  }
  // fix92 用啦啦队 ID 绑定。只恢复双方有记录且私教唯一的配对，不采纳旧默认假球员。
  const old = rows.filter(d => CHEER_DB[d.girlId] && d.memberId && !d.coachId);
  if (tutors.length === 1 && old.length && !rows.some(d => d.coachId || d.girlId === coachId(tutors[0]))) {
    const members = await db_get('members', { userId: player.userId });
    const paired = old.filter(d => members.some(m => {
      if (m.memberId !== d.memberId) return false;
      const gf = trainingRelation(m);
      return gf && [1, 2, 3].includes(gf.zsFlag) &&
        (!gf.girlId || Number(gf.girlId) === d.girlId);
    }));
    if (paired.length === 1) paired[0].coachId = coachId(tutors[0]);
  }
  return { ...player, priCoaches: tutors, cheerDating: rows, awakePiece: trainingPieces(player, rows) };
}

function coachId(c) {
  return Number(c.coachId || c.id);
}

function canTrain(member) {
  const progress = member && starProgress(member);
  const girlFriend = trainingRelation(member);
  return !!progress?.wake && !!girlFriend && privateTrainingStatus({ ...member, ...progress, girlFriend }, getMemberDB().getMemberData(member.memberId) || {}).fullPm;
}

const CONSTELLATIONS = ['白羊', '金牛', '双子', '巨蟹', '狮子', '处女', '天秤', '天蝎', '射手', '摩羯', '水瓶', '双鱼'];
const STYLE_ENDURE_BONUS = { 保守: 2, 稳重: 3, 激进: 4, 混合: 2 };

// 星座 → 当小时觉醒成功率（峰值 10%，每小时 ±1%，最低 1%）
function constellationRate(constellation, hour) {
  const idx = CONSTELLATIONS.indexOf(constellation);
  if (idx < 0) return 5;
  const peak = (idx * 2) % 24;
  const d = Math.min(Math.abs(hour - peak), 24 - Math.abs(hour - peak));
  return Math.max(1, 10 - d);
}

function rollExtraLv(coach) {
  if (!coach) return 0;
  const lo = coach.extraLvMin || 1;
  const hi = coach.extraLvMax || 8;
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

// ============================================================
// 合并函数
// ============================================================

const cheerAttrs = { att: '突破', def: '抢断', kick: '射门', pass: '传球', intercept: '拦截', resist: '弹跳', keep: '守门', hp: '体力' };

function cheerNumber(value) {
  return validAmount(value) ? Number(value) : -1;
}

// e8f7dc2d 按数组顺序注册，5ff985b0 对同类特殊技能只取首个。
// 先统计原记录（含未知占位），不替歧义记录挑选赢家，也不改写旧档。
function cheerRoster(rows) {
  const ids = new Map();
  const slots = new Map();
  for (const row of rows) {
    const id = cheerNumber(row?.cheerId);
    const slot = cheerNumber(row?.location);
    ids.set(id, (ids.get(id) || 0) + 1);
    slots.set(slot, (slots.get(slot) || 0) + 1);
  }
  const active = [], idle = [];
  for (const row of rows) {
    const id = cheerNumber(row?.cheerId);
    if (ids.get(id) !== 1 || !CHEER_DB[id]) continue;
    const slot = cheerNumber(row.location ?? 0);
    if (slot === 0) idle.push(row);
    else if (slot > 0 && slot <= CHEER_POSITION_COUNT && slots.get(slot) === 1) active.push(row);
  }
  active.sort((a, b) => a.location - b.location);
  return { active, idle };
}

// 两版 5d109601:226,292–308，0 未达条件，2 可手动开启，1 已开。
// 本地旧模板没有逐槽门槛，已生效的技能继续沿用。只有显式记录能改变状态。
function cheerSkillState(row, template, level) {
  const skills = row.skills === undefined ? [] : row.skills;
  const matches = Array.isArray(skills) && skills.filter(s => cheerNumber(s?.skillNo) === template.skillNo);
  const saved = matches?.[0];
  const unlockLv = cheerNumber(saved?.unlockLv ?? template.unlockLv ?? 1);
  const state = cheerNumber(saved?.isOpen ?? template.isOpen ?? 1);
  const lv = cheerNumber(saved?.lv ?? template.lv);
  const valid = matches && matches.length <= 1 && unlockLv > 0 && state >= 0 && state <= 2 &&
    lv >= 0 && lv <= template.maxLv && (state !== 1 || lv > 0);
  let isOpen = 0;
  if (valid && level >= unlockLv) {
    if (state === 1) isOpen = 1;
    else if (state === 2 || saved?.unlockLv != null || template.unlockLv != null) isOpen = 2;
  }
  return { saved, isOpen, unlockLv: unlockLv > 0 ? unlockLv : 0, lv: valid ? lv : 0 };
}

// 合并模板 + 玩家数据，输出完整啦啦队对象
function buildCheerInfo(template, userData, books = 0) {
  const t = template || {};
  const u = userData || {};
  const lv = Math.max(1, cheerNumber(u.level ?? 1));
  const exp = u.exp !== undefined ? u.exp : 0;
  const expToNext = u.expToNext || t.expToNext || 200;
  const maxLv = t.maxLv || 30;

  // 合并技能：模板技能 + 玩家等级覆盖（对齐客户端 FootballLayer 消费字段）
  const skills = (t.skills || []).map(ts => {
    const { lv: skillLv, isOpen, unlockLv } = cheerSkillState(u, ts, lv);
    const skillMaxLv = ts.maxLv || 10;
    const [attr, value] = Object.entries(ts.effect)[0];
    const fixed = ts.action === 'szzy'; // 原包只解除一名球员的异常状态，未读取 hp 数值。
    const display = n => (value > 0 ? '+' : '') + value * n + (['grsm', 'dqgr'].includes(ts.action) ? '个百分点' : '');
    const desc = ts.type === 'GuestBuff' ? '己方全队' + cheerAttrs[attr]
      : ts.type === 'HostDebuff' ? '对方全队' + cheerAttrs[attr]
      // d7de3fbf.calcDQResult 只在扑错方向的分支计算点球干扰。
      : ts.action === 'grsm' ? '对方射正率' : '门将扑错方向时，对方点球命中率';
    return {
      skillNo: ts.skillNo,
      skillName: fixed ? '中场救治' : ts.name,
      skillLv,
      pic: ts.pic,
      intro: fixed ? ts.intro : (['grsm', 'dqgr'].includes(ts.action) ? '同类按席位取首个。' : '派遣后，普通比赛开场') + desc + '<' + display(skillLv) + '>',
      isOpen, unlockLv,
      // 原服技能材料未核实，沿用本地免材料规则，去掉虚构的 999 库存。
      skillUpCost: 0, totalNum: 0, itemPic: '',
      nextEffect: fixed || skillLv >= skillMaxLv ? '' : display(skillLv + 1),
      isMaxLv: fixed || skillLv >= skillMaxLv ? 1 : 0, // 5d109601:264、339
      type: ts.type,
      action: ts.action,
      effect: Object.fromEntries(Object.entries(ts.effect).map(([attr, value]) => [attr, value * skillLv])),
    };
  });

  return {
    cheerId: t.cheerId,
    id: t.cheerId,
    name: t.name || '',
    cheerName: t.name || '',
    pic1: t.pic1 || '',
    pic2: t.pic2 || '',
    quality: u.quality !== undefined ? u.quality : (t.quality || 1),
    lv,
    level: lv,
    exp,
    toExp: expToNext,
    maxLv,
    isMaxLv: lv >= maxLv ? 1 : 0,
    location: cheerNumber(u.location) <= CHEER_POSITION_COUNT ? Math.max(0, cheerNumber(u.location)) : 0,
    curBook: Number(books) || 0,                   // 当前持有升级书数量
    costBook: 1,                    // 升级消耗书数量
    skills,
  };
}

// gg_553 只证实返训练材料。fbe63102:199 直接读取第一项，缺明细时保留可渲染的提示。
function fireMaterial(coach, player) {
  const owned = player.priCoaches?.find(c => coachId(c) === coach.coachId);
  const rewards = trainingRows(owned?.fireReward ?? coach.fireReward);
  if (rewards?.length !== 1) return null;
  const reward = rewards[0];
  // f274e231 的 babyGift 为 43。旧档没有 type 时仍按原有图、名及可选 ID 核对。
  if (reward.type != null && (!validCount(reward.type) || Number(reward.type) !== 43)) return null;
  if (!validCount(reward.pic) || !validCount(reward.num) || Number(reward.num) === 0) return null;
  const gift = GIFTS_DB.find(g => g.pic === Number(reward.pic) && g.name === reward.name);
  if (!gift || (reward.giftId != null && (!validCount(reward.giftId) || Number(reward.giftId) !== gift.giftId))) return null;
  return { ...gift, num: Number(reward.num) };
}

// 原版复用约会协议表示私教。GirlId 为玩家持有的教练，cheerid 对应静态表。
function buildDatingInfo(coach, dd, member, player) {
  const stock = awakeStock(player.awakeTicket, player.awakePiece);
  // fbe63102:87、199 直接计算进度，满值解雇还会取 member.name。
  const maxScore = Number(dd.maxScore ?? 100);
  const score = Number(dd.score ?? 0);
  if (!validCount(dd.maxScore ?? 100) || !maxScore || !validCount(dd.score ?? 0) ||
      score > maxScore || (!member && (dd.memberId || score > 0))) return null;
  const bonus = STYLE_ENDURE_BONUS[coach.style] || 2;
  const rate = constellationRate(coach.constellation, new Date().getHours());
  const active = member?.skills?.[0];
  const branch = active?.upgradeSkill?.find(v => v.id === coach.branch) || active;
  return {
    girlId: dd.girlId || coach.coachId, cheerid: coach.coachId,
    name: coach.name, pic: coach.pic, pic1: coach.pic, pic2: coach.pic, quality: coach.quality,
    size: coach.school, sizemin: coach.extraLvMin, sizemax: coach.extraLvMax,
    blood: coach.style, bloodmin: 5 + bonus, bloodmax: 5 + bonus,
    character: coach.personality, skillIndex: coach.branch, skillrate: dd.skillrate ?? 50,
    star: coach.constellation, starrate: dd.starrate ?? rate,
    hobbyIntro: coach.posGroup, score, maxScore, relation: member ? (score >= maxScore ? 2 : 1) : 0,
    member, skill: branch && { name: branch.name, intro: branch.intro, lv: branch.lv, pic: active.pic,
      advanceSkill: !!active.advanceSkill },
    cheerawake: stock?.awakeTicket ?? 0, cheerawakeNeed: AWAKE_PIECES,
    cheerawakePiece: stock?.awakePiece ?? 0,
    fireReward: [fireMaterial(coach, player) || { pic: 101, name: '返还待核，暂不可解雇', num: 0 }],
  };
}

async function syncTraining(userId, dd, info) {
  const { member, fireReward, ...girlFriend } = info;
  const zsFlag = dd.relation;
  await db_update('members', { userId, memberId: dd.memberId }, {
    zsFlag, girlFriend: { ...girlFriend, zsFlag },
  });
}

// effect 格式转换：对象 {"att":5} → 字符串 "att=5"
function matchCheerEffect(action, effect) {
  // 客户端射正率和点球命中率按小数相加，两种技能读取不同的键。
  if (action === 'grsm') return 'kicke=' + effect.kick / 100;
  if (action === 'dqgr') return 'effect=' + effect.kick / 100;
  if (typeof effect === 'string') return effect;
  if (effect && typeof effect === 'object') {
    return Object.entries(effect).map(([k, v]) => k + '=' + v).join('&');
  }
  return '';
}

// ============================================================
// 自动初始化：首次访问时赠送默认啦啦队
// ============================================================

async function ensureDefaultCheers(userId) {
  const defaultCheers = [
    { cheerId: 1001, level: 1, exp: 0, location: 1, quality: 2, skills: [{ skillNo: 1, lv: 1 }], relation: 0, memberId: 0, score: 0, maxScore: 100, awakeState: 0, awakePiece: 0 },
    { cheerId: 1003, level: 1, exp: 0, location: 0, quality: 3, skills: [{ skillNo: 1, lv: 1 }, { skillNo: 2, lv: 1 }], relation: 0, memberId: 0, score: 0, maxScore: 100, awakeState: 0, awakePiece: 0 },
  ];
  await db_upsert('players', { userId }, { cheers: defaultCheers });
  return defaultCheers;
}

// ============================================================
// Handler router
// ============================================================
async function handle(action, params, userId, q) {
  q = q || {};
  // 快速判断：只处理 cheer@ 开头的 action
  if (!action || !action.startsWith('cheer@')) return null;

  await ensureMemberDB();

  const [account = {}] = await db_get('players', { userId });
  const team = applyTeamExp(account.level, account.exp, 0);
  // 58994160:128，首位要走独立的确认框。旧档会预置首位，不能凭该标志替玩家升级。
  if (action === 'cheer@unlockCheerModel') {
    if (team.level < 140) return { state: 0, data: { msg: '经理人140级可开启啦啦队' } };
    const slots = await getPlayerCheerSlots(userId);
    if (team.level === 140 || !slots[1]) {
      slots[1] = 1;
      const patch = { cheerSlots: { ...account.cheerSlots, ...slots } };
      if (team.level === 140) Object.assign(patch, { level: 141, exp: team.exp });
      await db_update('players', { userId }, patch);
    }
    return { state: 1, data: { state: 1, cheerSlots: slots } };
  }
  const enabled = team.level >= 141;
  if (!enabled && ['cheer@dispatch', 'cheer@autoDispatch', 'cheer@unlockCheer', 'cheer@addExp', 'cheer@unlockSkill',
    'cheer@addExpByDiam', 'cheer@increaseLv', 'cheer@incSkillLv', 'cheer@fire', 'cheer@fireAllBellowQuality'].includes(action)) {
    return { state: 0, data: { msg: '请先开启啦啦队' } };
  }
  // 私教沿用 cheer 协议，但不依赖啦啦队名单。先处理，避免查询或拒绝请求时写入默认队员。
  const training = await handlePrivateTraining(action, params, userId, q, account);
  if (training !== null) return training;

  if (action === 'cheer@incSkillLv' || action === 'cheer@unlockSkill') {
    const id = cheerNumber(q.id ?? params[0]);
    const no = cheerNumber(q.skillNo ?? params[1]);
    if (!CHEER_DB[id]?.skills.some(s => s.skillNo === no)) {
      return { state: 0, data: { state: 0, msg: '没有这项技能' } };
    }
  }
  const playerCheers = !enabled && action === 'cheer@getAllBoostCheerList'
    ? [] : (account.cheers ?? (enabled ? await ensureDefaultCheers(userId) : []));

  const reject = msg => ({ state: 0, data: { state: 0, msg } });
  if (!Array.isArray(playerCheers) || !playerCheers.every(c => validAmount(c?.cheerId))) return reject('啦啦队记录异常');
  const owned = id => {
    const rows = playerCheers.filter(c => Number(c.cheerId) === id);
    return rows.length === 1 && CHEER_DB[id] ? rows[0] : undefined;
  };
  const id = cheerNumber(q.id ?? params[0]);
  // === 核心管理 (Group A) ===

  // 获取已派遣的啦啦队列表
  if (action === 'cheer@getDispatchedList') {
    const dispatched = {};
    for (const uc of cheerRoster(playerCheers).active) {
      dispatched[uc.location] = [buildCheerInfo(CHEER_DB[uc.cheerId], uc, account.coachBook)];
    }
    return { state: 1, data: { dispatchedList: dispatched } };
  }

  // 获取未派遣的啦啦队列表
  if (action === 'cheer@getUndispatchList') {
    const list = cheerRoster(playerCheers).idle.map(uc => buildCheerInfo(CHEER_DB[uc.cheerId], uc, account.coachBook));
    return { state: 1, data: { undispatchList: list } };
  }

  // 获取单个啦啦队 boost 详情
  if (action === 'cheer@getBoostCheerInfo') {
    const uc = owned(id);
    const tpl = CHEER_DB[id];
    if (!tpl) return { state: 0, data: { msg: '该啦啦队员不存在' } };
    const info = buildCheerInfo(tpl, uc, account.coachBook);
    return { state: 1, data: info };
  }

  // 获取所有 boost 啦啦队列表（对齐客户端 FootballBabyGroup 消费字段）
  // ------------------------------------------------------------------
  // 客户端语义（FootballBabyGroup = decompiled_1apk/hash/86bdf87a…）：
  //   cheerBoost[] = 玩家「拥有的」啦啦队员，不是位置槽：
  //     state==1 → 已上阵（location 1..3）
  //     state==0 → 空闲（location 0）——助威宝贝页 tab、更换宝贝选择器都只取 state==0
  //   证据：
  //     onGetFootballGroupInfo(233) / showFootballGroupInfo(283)：只把 state==1 的按 location 进位置表
  //     onGetSignFootballInfo(1100) / showApointBabySelector(698)：只把 state==0 当候选列表
  //   注意：onGetFootballGroupInfo 会对 state==0 项用 CompareTwoString→getFirstChar 排序，
  //     getFirstChar("") 返回 ""，随后 "".byte(1)==nil，`nil > 90` 编译成 `90 < nil`
  //     → 报 "attempt to compare number with nil"（2026-10-28 实测错误）。因此 state==0 的
  //     每一条都必须有非空 cheerName（spells 可空，客户端会回退用 cheerName）。
  //   openCodition[] = 每个「位置」的解锁条件，客户端读 location/state/unlockCost/needPlayerLv：
  //     state>2(=3) 已解锁；==2 可花钻解锁；<2 等级不足（客户端 showAppointBaby 也按 state>2 判断）
  //   位置数量 = 3：lang baby.position.leader/assist/assist2（"啦啦队1/2/3"）
  //     + showAppointBaby(904) 硬编码 for slot9 = 1, 3
  if (action === 'cheer@getAllBoostCheerList') {
    const slots = await getPlayerCheerSlots(userId);

    // 拥有列表：已上阵 state=1，空闲 state=0
    const cheerBoost = [];
    const { active, idle } = cheerRoster(playerCheers);
    for (const uc of [...active, ...idle]) {
      const tpl = CHEER_DB[uc.cheerId];
      const info = buildCheerInfo(tpl, uc);
      const location = info.location;
      cheerBoost.push({
        id: info.cheerId,
        cheerId: info.cheerId,
        cheerName: tpl.name || '',
        name: tpl.name || '',
        quality: info.quality || tpl.quality || 1,   // 排序/配色都要求 number
        lv: info.lv || 1,
        level: info.lv || 1,
        pic1: tpl.pic1 || '',
        pic2: tpl.pic2 || '',
        skills: info.skills || [],
        // 排序键：技能名串；空则由客户端回退用 cheerName（两者都为空才会崩）
        spells: (info.skills || []).map(s => s.skillName || '').filter(Boolean).join(','),
        location,
        state: location > 0 ? 1 : 0,
      });
    }

    // hostAttr / guestAttr: 派遣的啦啦队技能效果汇总
    const hostAttr = [];  // 对手减益
    const guestAttr = []; // 己方增益
    for (const uc of cheerBoost) {
      if (uc.state !== 1) continue;
      for (const ts of uc.skills) {
        if (ts.isOpen !== 1) continue;
        // 射正、点球和中场恢复由原引擎在对应事件中处理，不能列为常驻属性。
        if (ts.type !== 'GuestBuff' && ts.type !== 'HostDebuff') continue;
        for (const [attr, val] of Object.entries(ts.effect)) {
          if (ts.type === 'HostDebuff') {
            hostAttr.push({ p: attr, v: val, name: cheerAttrs[attr] || attr });
          } else {
            guestAttr.push({ p: attr, v: val, name: cheerAttrs[attr] || attr });
          }
        }
      }
    }

    // openCodition: 每个位置的解锁状态（cheerSlots[i] > 0 = 已解锁）
    const openCodition = [];
    for (let i = 1; i <= CHEER_POSITION_COUNT; i++) {
      const needPlayerLv = CHEER_UNLOCK_LEVELS[i - 1];
      const unlocked = enabled && (i === 1 || slots[i] > 0);
      openCodition.push({
        location: i,
        state: unlocked ? 3 : team.level >= needPlayerLv ? 2 : 1,
        unlockCost: i === 1 || unlocked ? 0 : CHEER_UNLOCK_COST,
        needPlayerLv,
      });
    }

    console.log('[CHEER] getAllBoostCheerList own=' + cheerBoost.length +
      ' dispatched=' + cheerBoost.filter(c => c.state === 1).length +
      ' idle=' + cheerBoost.filter(c => c.state === 0).length +
      ' open=' + openCodition.map(o => o.location + ':' + o.state).join(','));
    return { state: 1, data: { openCodition, cheerBoost, hostAttr, guestAttr } };
  }

  if (action === 'cheer@dispatch' || action === 'cheer@autoDispatch') {
    const auto = action === 'cheer@autoDispatch';
    const location = cheerNumber(q.location ?? params[auto ? 0 : 1]);
    if (location < 1 || location > CHEER_POSITION_COUNT) return reject('位置不存在');
    const slots = await getPlayerCheerSlots(userId);
    if (!slots[location]) return reject('该位置尚未解锁');
    const occupants = playerCheers.filter(c => cheerNumber(c.location) === location);
    if (occupants.length > 1 || (occupants.length && !owned(Number(occupants[0].cheerId)))) {
      return reject('位置记录异常，已保留原派遣');
    }
    if (auto && occupants.length) return { state: 1, data: { state: 1, dispatched: 0 } };
    const target = auto ? playerCheers.find(c => cheerNumber(c.location ?? 0) === 0 && owned(Number(c.cheerId))) : owned(id);
    if (!target) return reject('没有可派遣的队员');
    const cheers = playerCheers.map(c => c === target ? { ...c, location } :
      c === occupants[0] ? { ...c, location: 0 } : c);
    await db_update('players', { userId }, { cheers });
    return { state: 1, data: auto ? { state: 1, dispatched: 1, cheerId: Number(target.cheerId) } : { state: 1, location } };
  }

  // 解锁啦啦队位置（客户端 onUnlockClick → 确认框 → unlockCheer(location)）
  if (action === 'cheer@unlockCheer') {
    const location = cheerNumber(q.location ?? params[0]);
    if (location < 1 || location > CHEER_POSITION_COUNT) return { state: 0, data: { msg: '位置不存在' } };
    const slots = await getPlayerCheerSlots(userId);
    if ((slots[location] || 0) > 0) return { state: 1, data: { state: 1, cheerSlots: slots } };
    const need = CHEER_UNLOCK_LEVELS[location - 1];
    if (team.level < need) return { state: 0, data: { msg: '经理人' + need + '级可开启此位置' } };
    const res = await getPlayerResources(userId);
    if (!validAmount(res.diam) || (account.cheerSlots != null &&
        (typeof account.cheerSlots !== 'object' || Array.isArray(account.cheerSlots) ||
        (account.cheerSlots[location] !== undefined && !validAmount(account.cheerSlots[location]))))) {
      return reject('位置或余额记录异常');
    }
    if ((res.diam || 0) < CHEER_UNLOCK_COST) {
      return { state: 0, data: { msg: '钻石不足：解锁需要 ' + CHEER_UNLOCK_COST + ' 钻' } };
    }
    const next = { ...slots, [location]: 1 };
    await db_update('players', { userId }, { cheerSlots: { ...account.cheerSlots, [location]: 1 }, diam: (res.diam || 0) - CHEER_UNLOCK_COST });
    console.log('[CHEER] unlockCheer location=' + location + ' cost=' + CHEER_UNLOCK_COST + ' diam=' + res.diam + '→' + ((res.diam || 0) - CHEER_UNLOCK_COST));
    return { state: 1, data: { state: 1, cheerSlots: next, diam: (res.diam || 0) - CHEER_UNLOCK_COST } };
  }

  if (action === 'cheer@addExp' || action === 'cheer@addExpByDiam' || action === 'cheer@increaseLv') {
    const row = owned(id);
    if (!row || !CHEER_DB[id]) return { state: 0, data: { msg: '尚未签下这名啦啦队员' } };
    if (cheerNumber(q.num ?? params[1] ?? 1) !== 1) return reject('每次只能训练一次');
    if (cheerNumber(row.level ?? 1) < 1 || cheerNumber(row.expToNext ?? CHEER_DB[id].expToNext) < 1) {
      return reject('啦啦队等级记录异常');
    }
    return trainStaff(userId, action, playerCheers, row, buildCheerInfo(CHEER_DB[id], row), account);
  }

  if (action === 'cheer@incSkillLv' || action === 'cheer@unlockSkill') {
    const skillNo = cheerNumber(q.skillNo ?? params[1]);
    const uc = owned(id);
    const tpl = CHEER_DB[id].skills.find(s => s.skillNo === skillNo);
    if (!uc || !tpl) return reject('未签约、记录重复或没有这项技能');
    const { saved, lv, isOpen } = cheerSkillState(uc, tpl, cheerNumber(uc.level ?? 1));
    const unlock = action === 'cheer@unlockSkill';
    if (!isOpen || (!unlock && isOpen !== 1)) return reject('该技能尚未开启或记录异常');
    if (unlock && isOpen === 1) return { state: 1, data: { state: 1 } };
    if (!unlock && (lv >= tpl.maxLv || tpl.action === 'szzy')) return reject('技能已满级');
    const costKey = unlock ? 'unlockCost' : 'skillUpCost';
    if (cheerNumber(saved?.[costKey] ?? tpl[costKey] ?? 0) !== 0) return reject('技能材料尚未确认');
    const next = unlock ? { isOpen: 1, lv: Math.max(lv, 1) } : { lv: lv + 1 };
    const skills = saved ? uc.skills.map(s => s === saved ? { ...s, ...next } : s)
      : [...(uc.skills || []), { skillNo, ...next }];
    await db_update('players', { userId }, { cheers: playerCheers.map(c => c === uc ? { ...c, skills } : c) });
    return { state: 1, data: { state: 1, skillNo, lv: next.lv } };
  }

  // 解雇啦啦队
  if (action === 'cheer@fire') {
    const id = parseInt(q.id) || parseInt(params[0]) || 0;
    const row = playerCheers.find(c => c.cheerId === id);
    const tpl = CHEER_DB[id];
    if (!row || !tpl) return { state: 0, data: { msg: '未拥有这名啦啦队员' } };
    if (row.location > 0) return { state: 0, data: { msg: '请先撤下已上阵的啦啦队员' } };
    const returnGold = tpl.quality * 500;
    const addBookPiece = tpl.quality * 2;
    await db_update('players', { userId }, { cheers: playerCheers.filter(c => c !== row),
      gold: (account.gold || 0) + returnGold, coachBook: (Number(account.coachBook) || 0) + addBookPiece });
    const res = await getPlayerResources(userId);
    return { state: 1, data: { state: 1, returnGold, addBookPiece, gold: res.gold, diam: res.diam, energy: res.energy } };
  }

  // 获取解雇预览信息（对齐客户端 onFireBabyInfo 字段）
  if (action === 'cheer@getBookNumAfterFire') {
    const id = parseInt(q.id) || parseInt(params[0]) || 0;
    const tpl = CHEER_DB[id];
    if (!tpl) return { state: 1, data: {} };
    return { state: 1, data: {
      addBookPiece: (tpl.quality || 1) * 2,
      cheerName: tpl.name,
      quality: tpl.quality || 1,
    }};
  }

  // 批量解雇低品质啦啦队（客户端 actions.fireAllBaby → cheer@fireAllBellowQuality）
  //   客户端 onGetSignFootballInfo(1138-1152) 只统计 location==0（未上阵）的品质，
  //   所以这里也只解雇空闲的，绝不删阵容里的。
  //   onFireAllCheerBoost(150,154,188) 读 data.addBookPiece（number）→ 必须返回，
  //   否则 `nil > 0` 报 "attempt to compare nil with number"。
  if (action === 'cheer@fireAllBellowQuality') {
    // 客户端传 param1=<quality 上限>，语义是「解雇该品质及以下」
    const quality = parseInt(q.quality) || parseInt(params[0]) || 0;
    let returnGold = 0;
    let addBookPiece = 0;
    const toRemove = [];
    for (let i = playerCheers.length - 1; i >= 0; i--) {
      const uc = playerCheers[i];
      if ((uc.location || 0) > 0) continue;           // 上阵中的不参与
      const tpl = CHEER_DB[uc.cheerId];
      if (tpl && tpl.quality <= quality) {
        returnGold += (tpl.quality || 1) * 500;
        addBookPiece += (tpl.quality || 1) * 2;       // 与 getBookNumAfterFire 同一公式
        toRemove.push(i);
      }
    }
    const cheers = playerCheers.filter((_, idx) => !toRemove.includes(idx));
    await db_update('players', { userId }, { cheers, gold: (account.gold || 0) + returnGold,
      coachBook: (Number(account.coachBook) || 0) + addBookPiece });
    const res = await getPlayerResources(userId);
    console.log('[CHEER] fireAllBellowQuality <=q' + quality + ' fired=' + toRemove.length +
      ' addBookPiece=' + addBookPiece + ' gold+' + returnGold);
    return { state: 1, data: { state: 1, returnGold, fireCount: toRemove.length, addBookPiece, gold: res.gold, diam: res.diam, energy: res.energy } };
  }

  return null;
}

function findTrainingPartner(player, girlId) {
  const { cheerDating: datingData, priCoaches: tutors } = player;
  const dd = datingData.find(d => d.girlId === girlId || d.coachId === girlId);
  const id = dd?.coachId || girlId;
  const matches = tutors.filter(c => coachId(c) === id);
  // 旧版啦啦队 ID 可以映射到私教，但两个不同的私教不能互为别名。
  if ((dd?.coachId && getPriCoachTemplate(dd.girlId) && dd.girlId !== id) ||
      matches.length > 1 || datingData.some(d => d !== dd &&
        (d.girlId === girlId || (d.coachId || d.girlId) === id ||
         (dd?.memberId && d.memberId === dd.memberId && getPriCoachTemplate(d.coachId || d.girlId))))) {
    return null;
  }
  const [owned] = matches;
  const coach = owned && getPriCoachTemplate(coachId(owned));
  return { dd, id, owned, coach };
}

// 89fe608c:3230、3247 直接读球员回包的默契和入口。旧档快照可能缺失或过期，
// 只在持有、唯一配对且双方编号一致时按私教详情展示，不回写、不改变转生条件。
async function memberTrainingView(account, member, detail) {
  const gf = trainingRelation(member);
  if (!gf || ![1, 2, 3].includes(gf.zsFlag) || member.isSigned === false || member.isSigned === 0) return;
  const ids = [gf.girlId, gf.cheerid].filter(v => v != null && v !== 0 && v !== '0');
  if (!ids.length || !ids.every(validCount)) return;
  const player = await trainingPlayer(account);
  const pair = player && findTrainingPartner(player, Number(ids[0]));
  if (!pair?.coach || pair.dd?.memberId !== member.memberId ||
      ids.some(v => Number(v) !== pair.dd.girlId && Number(v) !== pair.coach.coachId)) return;
  const info = buildDatingInfo(pair.coach, pair.dd, detail, player);
  if (!info) return;
  const { girlId, cheerid, name, pic, pic1, quality, score, maxScore } = info;
  return { girlId, cheerid, name, pic, pic1, quality, score, maxScore };
}

async function handlePrivateTraining(action, params, userId, q, account) {
  // 教练组和球员选择器都读取 data.cheerDating（26d5af、89fe608c）。
  if (action === 'cheer@getCheerDatingList' || action === 'cheer@getSingleCheerDatingList') {
    const player = await trainingPlayer(account);
    if (!player) return { state: 0, data: { msg: '私教训练记录异常' } };
    const training = player.cheerDating;
    const cheerDating = [];
    for (const c of player.priCoaches) {
      const coach = getPriCoachTemplate(coachId(c));
      if (!coach) continue;
      const dd = training.find(d => (d.coachId || d.girlId) === coach.coachId) || {};
      if (dd.memberId && action === 'cheer@getSingleCheerDatingList') continue;
      const member = dd.memberId ? await buildMemberInfo(userId, dd.memberId) : null;
      const info = buildDatingInfo(coach, dd, member, player);
      if (!info) return { state: 0, data: { msg: '私教训练记录异常' } };
      cheerDating.push(info);
    }
    return { state: 1, data: { cheerDating } };
  }

  if (action === 'cheer@cheerDatingGiftList') {
    const [player] = await db_get('players', { userId });
    const bag = growthRecord(player.giftBag);
    if (!bag) return { state: 0, data: { msg: '训练材料库存异常' } };
    const gifts = GIFTS_DB.map(g => ({ ...g, num: validCount(bag[g.giftId]) ? Number(bag[g.giftId]) : 0, intro: '私教训练材料，提升默契度' }));
    return { state: 1, data: { gifts } };
  }

  if (action === 'cheer@getPlayerMemberList') {
    const rows = await db_get('members', { userId });
    const members = rows.filter(m => trainingRelation(m)?.zsFlag === 0 && canTrain(m)).map(m => {
      const base = getMemberDB().getMemberData(m.memberId) || {};
      return { id: m.memberId, name: m.name || base.name, pic: getPlayerPic(m.memberId, m.pic), quality: m.quality,
        teamBadge: m.teamBadge || '', type: m.type ?? base.type, zsFlag: 0 };
    });
    return { state: 1, data: { members } };
  }

  if (action === 'cheer@datingScene') {
    return { state: 1, data: { scene: SCENES_DB } };
  }

  if (['cheer@getCheerDatingInfo', 'cheer@chasingGirl', 'cheer@breakUp', 'cheer@fireCheerDating',
      'cheer@useGift', 'cheer@chooseScene', 'cheer@propose', 'cheer@reincarnation'].includes(action)) {
    const girlId = Number(q.girlId ?? params[0]);
    const fail = (msg, reason) => ({ state: 0, data: { state: 0, msg, reason } });
    const player = await trainingPlayer(account);
    if (!player) return fail('私教训练记录异常', 'training');
    const { cheerDating: datingData, priCoaches: tutors } = player;
    const pair = findTrainingPartner(player, girlId);
    if (!pair) return fail('私教或训练记录冲突', 'training');
    const { dd, id, owned, coach } = pair;
    if (!coach) return fail('未持有该私教', 'coach');
    const memberInfo = dd?.memberId ? await buildMemberInfo(userId, dd.memberId) : null;
    const info = buildDatingInfo(coach, dd || {}, memberInfo, player);
    if (!info) return fail('训练进度或球员记录异常', 'score');
    if (action === 'cheer@getCheerDatingInfo') return { state: 1, data: info };

    // 球员一侧仍在训练却缺少对应关系时，不占用或移除这位私教。
    if (action === 'cheer@fireCheerDating' || action === 'cheer@chasingGirl' || action === 'cheer@reincarnation') {
      const members = await db_get('members', { userId });
      const conflict = members.some(m => {
        if (m.memberId === dd?.memberId) return false;
        const gf = growthRecord(m.girlFriend);
        if (Number(gf?.girlId) !== id && Number(gf?.cheerid) !== id) return false;
        // 历史转生可与新私教同号，状态互相矛盾时则不能撤销或再占用。
        const relation = trainingRelation(m);
        return !relation || [1, 2, 3].includes(relation.zsFlag);
      });
      if (conflict) return fail('球员与私教的训练记录不一致', 'partner');
    }

    if (action === 'cheer@chasingGirl') {
      const memberId = Number(q.memberId ?? params[1]);
      const [member] = await db_get('members', { userId, memberId });
      if (!canTrain(member)) return fail('必须强化+22、技能进修全满的球员才能进行特训', 'study');
      if (dd?.memberId || trainingRelation(member)?.zsFlag !== 0 ||
          datingData.some(d => d.memberId === memberId && getPriCoachTemplate(d.girlId))) {
        return fail('私教或球员正在特训中', 'busy');
      }
      const entry = { girlId, cheerId: girlId, memberId, score: 0, maxScore: info.maxScore, relation: 1 };
      if (dd?.awakePiece != null) entry.awakePiece = dd.awakePiece;
      const next = datingData.filter(d => d !== dd);
      await db_update('players', { userId }, { cheerDating: [...next, entry] });
      await syncTraining(userId, entry, buildDatingInfo(coach, entry, await buildMemberInfo(userId, memberId), player));
      return { state: 1, data: { state: 1 } };
    }

    const [member] = dd?.memberId ? await db_get('members', { userId, memberId: dd.memberId }) : [];
    const gf = trainingRelation(member);
    if (!gf || [gf.girlId, gf.cheerid].some(partner =>
      Number(partner) && Number(partner) !== dd?.girlId && Number(partner) !== coach.coachId)) {
      return fail('球员与私教的训练记录不一致', 'partner');
    }
    if (action === 'cheer@breakUp' || action === 'cheer@fireCheerDating') {
      const fire = action === 'cheer@fireCheerDating';
      if (fire && gf.zsFlag === 4) return fail('转生球员仍保留训练关系，请核对私教', 'partner');
      if (!fire && !dd?.memberId) return fail('没有进行中的训练', 'no_partner');
      if (player.awakePiece == null && (account.awakePiece != null || dd?.awakePiece != null)) {
        return fail('球队或训练记录中的觉醒碎片异常', 'ticket');
      }
      const update = { cheerDating: datingData.filter(d => d !== dd) };
      if (fire) {
        const { giftId, num } = info.fireReward[0];
        if (!giftId) return fail('私教解雇返还材料尚未确认，已保留私教', 'reward');
        const bag = growthRecord(player.giftBag);
        if (!bag || !validCount(bag[giftId] ?? 0)) return fail('训练材料库存异常', 'gift');
        const total = Number(bag[giftId] ?? 0) + num;
        if (!Number.isSafeInteger(total) || total < num) return fail('训练材料库存异常', 'gift');
        bag[giftId] = total;
        update.giftBag = bag;
        update.priCoaches = tutors.filter(c => c !== owned);
      }
      // 旧档碎片可能只在即将移除的训练关系中。已有球队库存时不能再叠加。
      if (account.awakePiece == null && dd?.awakePiece != null) {
        update.awakePiece = player.awakePiece;
      }
      if (memberInfo && memberInfo.zsFlag !== 4) {
        await db_update('members', { userId, memberId: dd.memberId }, { zsFlag: 0, girlFriend: { zsFlag: 0 } });
      }
      await db_update('players', { userId }, update);
      return { state: 1, data: { state: 1 } };
    }

    if (!memberInfo) return fail('请先安排训练球员', 'no_partner');
    if (memberInfo.zsFlag === 4) return fail('球员已转生', 'reborn');
    const { star, wake } = starProgress(member);
    if (!wake) return fail('球员成长记录异常', 'wake');
    const realStar = getRealStar(star, wake);
    if (!(realStar >= 22)) return fail('球员需真实强化至+22', 'star');
    if (!canTrain(member)) return fail('请先学完所有可进修分支', 'study');

    if (action === 'cheer@useGift' || action === 'cheer@chooseScene') {
      if (info.score >= info.maxScore) return fail('默契度已满', 'full');
      const patch = { cheerDating: datingData };
      let addScore;
      if (action === 'cheer@useGift') {
        const giftId = Number(q.giftId ?? params[1]);
        const bag = growthRecord(player.giftBag);
        if (!bag || !validCount(bag[giftId] ?? 0)) return fail('训练材料库存异常', 'gift');
        if (!GIFTS_DB.some(g => g.giftId === giftId) || !(bag[giftId] >= 1)) return fail('训练材料不足', 'gift');
        bag[giftId]--;
        patch.giftBag = bag;
        addScore = 1;
      } else {
        // fbe631:154/166/691，原生加练传 0，使用首项钻石报价，动画固定 +100。
        const placeId = Number(q.placeId ?? params[1]);
        const scene = placeId === 0 ? SCENES_DB[0] : SCENES_DB.find(s => s.placeId === placeId);
        if (!scene) return fail('训练项目不存在', 'scene');
        if (!(player.diam >= scene.datingCost)) return fail('钻石不足', 'diam');
        patch.diam = player.diam - scene.datingCost;
        addScore = placeId === 0 ? 100 : Math.floor(scene.datingCost / 5);
      }
      addScore = Math.min(addScore, info.maxScore - info.score);
      dd.score = info.score + addScore;
      dd.relation = dd.score === info.maxScore ? 2 : 1;
      memberInfo.zsFlag = dd.relation;
      const next = buildDatingInfo(coach, dd, memberInfo, player);
      await db_update('players', { userId }, patch);
      await syncTraining(userId, dd, next);
      return { state: 1, data: { ...next, state: 1, addScore } };
    }

    // 新版私教满进度直接转生，不进入旧版求婚页面。
    if (action === 'cheer@propose') return { state: 1, data: { result: info.score === info.maxScore } };
    if (info.score < info.maxScore) return fail('训练值尚未满', 'score');
    const useAwake = Number(q.useAwake ?? params[2] ?? 0);
    if (useAwake !== 0 && useAwake !== 1) return fail('觉醒券使用方式无效', 'type');
    const personal = wake.breakStarItemNum ?? member.breakStarItemNum ?? 0;
    const stock = awakeStock(player.awakeTicket, player.awakePiece);
    if (!stock || !validCount(personal) || !validCount(Number(personal) + 1)) return fail('转生道具库存异常', 'ticket');
    if (useAwake && info.cheerawake < 1) return fail('觉醒券不足', 'ticket');
    const rate = useAwake ? 100 : info.starrate;
    const addLv = rollExtraLv(coach);
    const endureBonus = info.bloodmin - 5;
    const newRealStar = realStar - 10;
    // 原版 591a7480 独立展示进化和觉醒；失败仍转生，觉醒失败得一碎片（a1a602dd:1389）。
    const skillEvolved = Math.random() * 100 < info.skillrate;
    const skillAwake = useAwake === 1 || Math.random() * 100 < rate;
    delete wake.inheritFlag;
    wake.nowAddLv = addLv;
    wake.breakStar = 0;
    wake.breakFailCount = 0;
    wake.increaseQualityRate = breakRatePercent(member.quality, 0, 0) / 100;
    // gg_545：转生赠一张一星或二星突破券。原服权重未知，暂沿用该球员的一张通用券。
    wake.breakStarItemNum = Number(personal) + 1;
    wake.coachId = coach.coachId;
    wake.evolveBranch = coach.branch;
    wake.awake = { ...wake.awake, nowAddLv: 0, nowAddEndure: endureBonus, constellation: coach.constellation,
      skill5Unlocked: true, skill6Unlocked: true, skillEvolved, extraActiveSkillTimes: skillAwake ? 1 : 0 };
    // ima 063 转生后需要重新升星。赠送强化另计，按清零后的神话上限走 +16、+19 两道升星。
    const updateData = { star: newRealStar + addLv, maxStar: QUALITY_MAX_STAR[6], wake, zsFlag: 4,
      breakStarItemNum: wake.breakStarItemNum,
      girlFriend: { zsFlag: 4, cheerid: coach.coachId } };
    const nextStock = awakeStock(stock.awakeTicket - useAwake, stock.awakePiece + Number(!skillAwake));
    if (!nextStock) return fail('觉醒库存异常', 'ticket');
    const patch = { priCoaches: tutors.filter(c => c !== owned), cheerDating: datingData.filter(d => d !== dd), ...nextStock };
    await db_update('members', { userId, memberId: dd.memberId }, updateData);
    await db_update('players', { userId }, patch);
    const base = getMemberDB().getMemberData(dd.memberId);
    const reborn = buildFullMemberInfo(base, { ...member, ...updateData }, undefined, undefined, player);
    return { state: 1, data: {
      state: 1, rate, memberInfo: reborn, member: reborn, skills: reborn.skills,
      addLv, addEndure: reborn.endure, skillEvo: skillEvolved, skillAwake, coach, extraLv: addLv, endureBonus,
    } };
  }

  if (action === 'cheer@getCheerDatingInfoV1') {
    const id = Number(q.cheerId ?? params[0]);
    const coach = getPriCoachTemplate(id);
    if (!coach) return { state: 1, data: {} };
    const info = buildDatingInfo(coach, {}, null, {});
    info.hobbyIntro = '擅长：' + coach.posGroup + '｜初始强化 +' + coach.extraLvMin + '~+' + coach.extraLvMax
      + '｜影响主动技能第' + coach.branch + '分支的进化';
    return { state: 1, data: { ...coach, ...info } };
  }

  // 原版 89fe608c 对成功回调直接累加 addScore 并减券，拒绝必须用外层 state:0。
  if (action === 'cheer@awake' || action === 'cheer@awakeScore') {
    const memberId = Number(q.memberId ?? params[0]);
    const awakeType = Number(q.type ?? params[1]);
    const fail = (msg, reason) => ({ state: 0, data: { state: 0, msg, reason } });
    const [member] = await db_get('members', { userId, memberId });
    if (!member || member.isSigned === false || member.isSigned === 0) return fail('未持有该球员', 'member');
    const { star, wake } = starProgress(member);
    if (!wake) return fail('球员成长记录异常', 'wake');
    if (trainingRelation(member)?.zsFlag !== 4) return fail('球员尚未转生', 'not_reborn');
    if (!(getRealStar(star, wake) >= 22)) return fail('转生球员强化至满级后开启精修', 'star');
    const awake = { ...(wake.awake || {}) };
    const AWAKE_TYPE = { POTENTIAL: 1, LEVEL: 2, SKILL_EVOLVE: 3, SKILL_TIMES: 4, SKILL5: 5, SKILL6: 6 };
    const key = AWAKE_SCORES[awakeType];
    if (!Object.values(AWAKE_TYPE).includes(awakeType) || (!key && action === 'cheer@awakeScore')) {
      return fail('精修项目不存在', 'type');
    }
    if (awakeType === AWAKE_TYPE.POTENTIAL && !validCount(awake.nowAddEndure ?? wake.nowAddEndure ?? 0)) {
      return fail('潜力加值异常', 'wake');
    }
    if (awakeType === AWAKE_TYPE.SKILL_EVOLVE && (!evolutionBranch(wake) || evolutionState(awake.skillEvolved) === null)) {
      return fail('技能进化记录异常', 'wake');
    }
    if (awakeComplete(awakeType, wake, awake)) return fail('该项精修已完成', 'complete');
    const maxScore = Number(awake[key + 'Max'] ?? 100);
    const prevScore = Number(awake[key] ?? 0);
    if (!validCount(awake[key + 'Max'] ?? 100) || maxScore === 0 || !validCount(awake[key] ?? 0)) {
      return fail('精修进度异常', 'score');
    }
    if (action === 'cheer@awakeScore') {
      const useTicket = Number(q.useTicket ?? params[2] ?? 0);
      if (useTicket !== 0 && useTicket !== 1) return fail('精修方式无效', 'type');
      if (prevScore >= maxScore) return fail('精修进度已满，请点击学习', 'full');
      const constellation = awake.constellation || '';
      const rate = constellation ? constellationRate(constellation, new Date().getHours()) : 10;
      // ima 044：四种精修饮料各自对应一种进度，使用后直接满点。
      if (useTicket) {
        const ticket = key.replace('Score', 'Ticket');
        if (!validCount(account[ticket]) || account[ticket] < 1) return fail('对应的精修饮料不足', 'ticket');
        await db_update('players', { userId }, { [ticket]: account[ticket] - 1 });
      } else {
        // gg_553、89fe608c:251-293/371。只按服务端已有报价扣书，缺单价沿用旧档免书。
        const price = wake[key.replace('Score', 'Cost')] ?? 0;
        if (!validCount(price)) return fail('精修消耗异常', 'cost');
        const cost = Number(price);
        if (cost > 0) {
          if (!validCount(account.coachBook) || account.coachBook < cost) return fail('教练经验书不足', 'book');
          await db_update('players', { userId }, { coachBook: account.coachBook - cost });
        }
      }
      awake[key] = useTicket ? maxScore : Math.min(maxScore, prevScore + Math.floor(100 * (rate / 10)));
      wake.awake = awake;
      await db_update('members', { userId, memberId }, { wake });
      return { state: 1, data: { state: 1, addScore: awake[key] - prevScore, isFull: awake[key] >= maxScore, rate, constellation } };
    }
    if (key && prevScore < maxScore) return fail('请先完成精修进度', 'score');
    const update = { wake };
    switch (awakeType) {
      case AWAKE_TYPE.POTENTIAL:
        awake.nowAddEndure = Number(awake.nowAddEndure ?? wake.nowAddEndure ?? 0) + 1;
        awake.addEndureScore = 0;
        awake.addEndureState = 1;
        wake.nowAddEndure = awake.nowAddEndure;  // sync top-level
        break;
      case AWAKE_TYPE.LEVEL:
        awake.nowAddLv = Number(awake.nowAddLv || 0) + 1;
        awake.addLvScore = 0;
        awake.addLvState = 1;
        wake.nowAddLv = Number(wake.nowAddLv || 0) + 1;
        update.star = star + 1;
        break;
      case AWAKE_TYPE.SKILL_EVOLVE:
        awake.skillEvolved = true;
        awake.addSkillScore = 0;
        break;
      case AWAKE_TYPE.SKILL_TIMES:
        awake.extraActiveSkillTimes = Number(awake.extraActiveSkillTimes || 0) + 1;
        awake.wakeScore = 0;
        break;
      case AWAKE_TYPE.SKILL5:
        awake.skill5Unlocked = true;
        break;
      case AWAKE_TYPE.SKILL6:
        awake.skill6Unlocked = true;
        break;
    }
    wake.awake = awake;
    await db_update('members', { userId, memberId }, update);
    const dbRows = await db_get('members_db', { memberId });
    const dbData = (dbRows.length > 0) ? dbRows[0] : (getMemberDB() ? getMemberDB().getMemberData(memberId) : null);
    const merged = { ...member, ...update };
    const [player] = await db_get('players', { userId });
    const info = buildFullMemberInfo(dbData || {}, merged, undefined, undefined, player);
    return { state: 1, data: { ...info, member: info, state: 1 } };
  }

  return null;
}

// ============================================================
// 辅助函数
// ============================================================

async function buildMemberInfo(userId, memberId) {
  const [member] = await db_get('members', { userId, memberId });
  if (!member || member.isSigned === false || member.isSigned === 0) return null;
  const base = getMemberDB().getMemberData(memberId) || {};
  const { name, pic, quality, skills } = buildFullMemberInfo(base, member);
  return { id: memberId, name, pic, quality, skills, teamBadge: member.teamBadge || '',
    zsFlag: trainingRelation(member)?.zsFlag };
}

// ============================================================
// 比赛集成导出
// ============================================================

// 获取比赛用的啦啦队数据
// 供 game.js / match.js / pve.js 调用，注入到比赛响应中
async function getCheerDataForMatch(userId) {
  const playerCheers = await getPlayerCheers(userId);

  // cheerLeading: 比赛引擎用的啦啦队列表
  const cheerLeading = [];
  // cheerEffect: 聚合属性 buff
  const cheerEffect = {};
  // cheers: 简化列表（比赛准备界面用）
  const cheers = [];

  for (const uc of cheerRoster(playerCheers).active) {
    const info = buildCheerInfo(CHEER_DB[uc.cheerId], uc);

    // 构建 skillArray（比赛引擎格式）
    const skillArray = info.skills.filter(s => s.isOpen === 1).map(s => ({
      id: s.skillNo,
      name: s.skillName,
      type: s.type,
      action: s.action,
      effect: matchCheerEffect(s.action, s.effect),
    }));

    cheerLeading.push({
      id: info.cheerId,
      name: info.name,
      location: info.location,
      quality: info.quality,
      lv: info.lv || 0,
      skillArray,
    });

    // 本队属性不能叠入对方减益，完整技能仍在 skillArray 交给原引擎。
    for (const s of info.skills) {
      if (s.isOpen === 1 && s.type === 'GuestBuff') {
        for (const [attr, val] of Object.entries(s.effect)) {
          cheerEffect[attr] = (cheerEffect[attr] || 0) + val;
        }
      }
    }

    cheers.push({
      id: info.cheerId,
      name: info.name,
      pic1: info.pic1,
      pic2: info.pic2,
      quality: info.quality,
    });
  }

  return { cheerLeading, cheerEffect, cheers };
}

// 304099ba.setupBabyCheerPanel 在受影响的一方读取 {p,v} 数组，图标见 4d354dd2.BuffTxtRes。
// 同属性鼓舞和嘲讽在面板相抵，不改原始 buff 或交给 Lua 执行的技能。
function buildCheerHud(ownBuff, opposingCheers = []) {
  const totals = { ...ownBuff };
  for (const cheer of opposingCheers) {
    for (const skill of cheer.skillArray) {
      if (skill.type !== 'HostDebuff') continue;
      for (const [attr, value] of new URLSearchParams(skill.effect)) {
        totals[attr] = (totals[attr] || 0) + Number(value);
      }
    }
  }
  return Object.entries(totals).filter(([p, v]) => cheerAttrs[p] && v).map(([p, v]) => ({ p, v }));
}

module.exports = { handle, getCheerDataForMatch, matchCheerEffect, buildCheerHud, CHEER_DB, trainingRows, memberTrainingView };
