'use strict';
const { isHallKing } = require('../hall-roster');
// ============================================================
// Explore handlers — explore@getExploreInfo, explore@takeoff, etc.
// 球员探索/球探远征系统
// ============================================================
const { reputationCredit } = require('../progression-config');
const { getDB, db_get, db_add, db_update, getPlayerResources, matchTransaction } = require('../db');
const { buildSignMember, getPlayerPic } = require('../game-data');
const { pickOne } = require('../params');
const { integer } = require('../equipment-inventory');

// ============================================================
// 常量配置
// ============================================================

const ASIA_CD_MS = 30 * 60 * 1000; // 亚洲探索 CD 30 分钟

const ExploreType = { Asia: 1, Western: 2, Global: 3, Seek: 4 };

// 地点配置 (placeId → 房间列表)
// roomId 必须是 1-4，对应客户端 SearchEvents.places[placeId].entrance 数组的索引
// 客户端 showPlaceEntrance 用 entrance[roomId] 查找入口坐标，所以 roomId 必须是数组下标
const PLACE_ROOMS = {
  1:  [1, 2, 3, 4],     // 亚洲候机大厅 (scenePic: 11,12,13,14)
  2:  [1, 2, 3, 4],     // 香港街区     (scenePic: 21,22,23,24)
  51: [1, 2, 3, 4],     // 巴黎街区     (scenePic: 511,512,513,514)
  52: [1, 2, 3, 4],     // 教练城(欧美) (scenePic: 521,522,523,524)
};

// 房间名称（展示在入口按钮上）
const ROOM_NAMES = {
  '1_1': '候机大厅A', '1_2': '候机大厅B', '1_3': '候机大厅C', '1_4': '候机大厅D',
  '2_1': '街区东区',   '2_2': '街区西区',   '2_3': '街区南区',   '2_4': '街区北区',
  '51_1': '巴黎广场',  '51_2': '塞纳河畔',  '51_3': '香榭丽舍',  '51_4': '蒙马特',
  '52_1': '教练广场',  '52_2': '训练基地',  '52_3': '战术学院',  '52_4': '名人堂',
};

// 亚洲/欧美可选地点池
const ASIA_PLACES   = [1, 2];
const WESTERN_PLACES = [51, 52];

// 每个房间的场景索引范围（对应客户端 SearchEvents.scenes 数组的索引）
// 客户端 scenes 表按 scenePic 分组，每组 20 个场景（tier 0）
// 亚洲 scenePic: "11"-"14" (地点1), "21"-"24" (地点2)
// 欧美 scenePic: "501"-"504" (地点51), "coach" (地点52, 仅6个场景)
const ROOM_SCENE_RANGE = {
  // 亚洲 — 地点1 (scenePic 11-14, 每组20场景)
  '1_1': [1, 20],    '1_2': [21, 40],   '1_3': [41, 60],   '1_4': [61, 80],
  // 亚洲 — 地点2 (scenePic 21-24, 每组20场景)
  '2_1': [81, 100],  '2_2': [101, 120], '2_3': [121, 140], '2_4': [141, 160],
  // 欧美 — 地点51 (scenePic 501-504, 每组20场景)
  '51_1': [501, 520], '51_2': [521, 540], '51_3': [541, 560], '51_4': [561, 580],
  // 欧美 — 地点52 (scenePic "coach", 仅6个场景 10001-10006)
  '52_1': [10001, 10002], '52_2': [10003, 10004], '52_3': [10005, 10006], '52_4': [10001, 10006],
  // 求学 — 地点3 (places[3] = { pic = "coach", entrance = {} }，客户端无入口按钮，直接取 roomList[1] 讲故事)
  // 教练剧情场景 10001-10006（SearchEvents.scenes 显式键，type=2 对话）
  '3_1': [10001, 10006],
};

// 选秀剧情场景 20001-20005（SearchEvents.scenes 显式键，type=2，啦啦队员加入）
const CHEER_SCENE_RANGE = [20001, 20005];

// NPC 数据
const NPC_POOL = [
  { npcName: '小明',     npcPic: 'npc_2' },
  { npcName: '出租车司机', npcPic: 'npc_3' },
  { npcName: '路人甲',   npcPic: 'npc_9' },
  { npcName: '酒吧老板', npcPic: 'npc_4' },
  { npcName: '球探',     npcPic: 'npc_10' },
];

// 掉落类型常量 (对应客户端 DropItem 全局表)
// 值来源: base.apk Datas/DropItems.luac (f274e231)
const DropType = {
  gold: 1, diamond: 2, player: 4, equip: 5, score: 6,
  coach: 29, coachBook: 30, babyDate: 42,
  babyCheer: 44, babyHappy: 40005,
};

// 探索奖励池
const REWARD_POOL = {
  asia: [
    { type: DropType.gold,    name: '金币', num: 5000,  pic: 'res_icon_1' },
    { type: DropType.diamond, name: '钻石', num: 50,    pic: 'res_icon_2' },
    { type: DropType.score,   name: '积分', num: 100,   pic: 'res_icon_3' },
  ],
  western: [
    { type: DropType.gold,    name: '金币', num: 10000, pic: 'res_icon_1' },
    { type: DropType.diamond, name: '钻石', num: 100,   pic: 'res_icon_2' },
    { type: DropType.score,   name: '积分', num: 200,   pic: 'res_icon_3' },
  ],
  global: [
    { type: DropType.gold,    name: '金币', num: 15000, pic: 'res_icon_1' },
    { type: DropType.diamond, name: '钻石', num: 150,   pic: 'res_icon_2' },
  ],
};

// 搜寻教练奖励池
// 私教池：data/pri_coaches.data.json（36 名，含流派/风格/个性/星座四维）
const PRI_COACH_TABLE = (() => {
  try {
    const fs = require('fs');
    const path = require('path');
    const raw = fs.readFileSync(path.join(__dirname, '..', 'data', 'pri_coaches.data.json'), 'utf8');
    const list = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try { list.push(JSON.parse(line)); } catch (e) {}
    }
    return list;
  } catch (e) { return []; }
})();

const COACH_POOL = PRI_COACH_TABLE.map(c => ({
  id: c.coachId,
  // SearchEventLayer 和 DropCoachLayer 用 cheerid 查私教，用 pic1 画立绘。
  cheerid: c.coachId, pic1: c.pic,
  // cb260b8b:152-190 直接对 character 做 utf8sub，然后按四个属性排序。
  size: c.school, blood: c.style, character: c.personality, star: c.constellation,
  name: c.name,
  pic: c.pic,
  quality: c.quality || 5,
  exp: 0, maxExp: 100, toLv: 2, toExp: 0,
  school: c.school, style: c.style, personality: c.personality, constellation: c.constellation,
  branch: c.branch, extraLvMin: c.extraLvMin, extraLvMax: c.extraLvMax,
}));

// 啦啦队模板池：data/cheers.data.json（12 名，pic1=body_xxxx / pic2=clothes_xxxx）
// 客户端 Cheers_createBustBig 里拼的是 "cheers/body_%s.png" / "cheers/clothes_%s.png"，
// 所以下发时必须剥掉 body_/clothes_ 前缀。
const CHEER_POOL = (() => {
  try {
    const fs = require('fs');
    const path = require('path');
    const raw = fs.readFileSync(path.join(__dirname, '..', 'data', 'cheers.data.json'), 'utf8');
    const list = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try { list.push(JSON.parse(line)); } catch (e) {}
    }
    return list;
  } catch (e) { return []; }
})();

function cheerBodyToken(tpl) {
  return String(tpl.pic1 || '').replace(/^body_/, '');
}
function cheerClothesToken(tpl) {
  return String(tpl.pic2 || '').replace(/^clothes_/, '');
}

// gg_545、ima 063：开启后求学三选一。原生 takeoff 只发航线，不带候选下标。
const { COACH_DB, buildCoachInfo, buildCoachForMatch } = require('./coach');
const { canAddSquadMember } = require('./squad');
const { trainingRows } = require('./cheer');

function seekTutors(player) {
  return player.level >= 141 ? trainingRows(player.priCoaches) : [];
}

function seekCoaches(player) {
  const rows = trainingRows(player.coaches);
  return rows?.every(c => integer(c.coachId) > 0) ? rows : null;
}

function seekCandidates(player, es, tutors, coaches) {
  const regular = Object.values(COACH_DB).filter(c => !c.hide);
  const list = [];
  for (const key of (player.level >= 141 ? ['seekTeam', 'seekTeam2'] : ['seekTeam'])) {
    const pool = regular.filter(c => !list.some(r => r.id === c.coachId));
    const unowned = pool.filter(c => !coaches.some(o => Number(o.coachId) === c.coachId));
    const team = pool.find(c => c.coachId === integer(es[key])) || pick(unowned.length ? unowned : pool);
    es[key] = team.coachId;
    const owned = coaches.find(c => Number(c.coachId) === team.coachId);
    const info = buildCoachInfo(team, owned);
    const attr = buildCoachForMatch(info).attrPct;
    list.push({ ...info, ...attr, type: DropType.coach, num: 1, totalAdd: Object.values(attr).join(','),
      have: !!owned, maxExp: info.upgradeExp, toLv: info.lv, toExp: info.exp });
  }
  if (!(player.level >= 141)) return list;
  const ownedTutors = new Set(tutors.map(c => Number(c.coachId || c.id)));
  const privatePool = COACH_POOL.filter(c => !ownedTutors.has(c.id));
  const tutor = COACH_POOL.find(c => c.id === es.seekTutor) || pick(privatePool.length ? privatePool : COACH_POOL);
  es.seekTutor = tutor.id;
  list.push({ ...tutor, type: DropType.babyDate, num: 1, have: ownedTutors.has(tutor.id) });
  return list;
}

// 16af12a4:203 按 info 渲染。训练类型按 20b5d989，沿用本地报价。
// 欧美机票单列，旧的空技能书没有可发放的道具编号。
const SHOP_ITEMS = {
  1: [
    { itemId: 1001, name: '赛前特训', costType: 1, cost: 5000, type: 28, key: 'freeNormalTrain' },
    { itemId: 1002, name: '名师指点', costType: 2, cost: 100, type: 15, key: 'freeSpecialTrain' },
    { itemId: 1003, name: '亚非探索券', costType: 2, cost: 200, type: 18, key: 'asiaTicket' },
    { itemId: 1004, name: '体力', costType: 1, cost: 3000, type: 13, key: 'energy' },
  ],
  2: [
    { itemId: 2001, name: '赛前特训', costType: 1, cost: 10000, type: 28, key: 'freeNormalTrain' },
    { itemId: 2002, name: '名师指点', costType: 2, cost: 200, type: 15, key: 'freeSpecialTrain' },
  ],
};

// 商店刷新费用
const SHOP_REFRESH_COST = 100; // 钻石

// ce3de2be:654-689 用航线减一购票。沿用探索页报价，亚非的旧券不在欧美免税店出售。
const TICKETS = [
  { key: 'asiaTicket', cost: 200 },
  { key: 'euroTicket', cost: 50, name: '欧美探索机票' },
  { key: 'worldTicket', cost: 100, name: '环球探索机票' },
  { key: 'seekTicket', cost: 100, name: '求学机票' },
];

// ============================================================
// 辅助函数
// ============================================================

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function pickN(arr, n) {
  const shuffled = [...arr].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, n);
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// 两包 ce3de2be:343、403、787、918。余量和红点读 asiaTimes，起飞仍由服务端核冷却。
// 库里的 asiaTimes 只存免费余额，票独立跨日保留。合计只用于响应，不能写回。
function asiaBalance(es) {
  const { asiaTimes = 0, asiaTicket = 0, asiaLastTime = 0 } = es;
  const free = integer(asiaTimes), tickets = integer(asiaTicket), last = integer(asiaLastTime);
  const total = free + tickets;
  if (free < 0 || tickets < 0 || last < 0 || !Number.isSafeInteger(total)) return null;
  const cd = last ? Math.max(0, ASIA_CD_MS - (Date.now() - last)) : 0;
  if (!Number.isSafeInteger(cd)) return null;
  return { free, tickets, total, cd };
}

// dbc82684:800–808 把秒数交给 955b2ffe；ce3de2be 的探索页会先将毫秒除以 1000。
// 登录只读，不提前落日切或因坏探索记录阻断其他功能。
function asiaExploreLogin(player) {
  const closed = { open: false, asiaTimes: 0, cd: 0 };
  if (integer(player.level) < 10) return closed;
  let es;
  try {
    es = ensureExploreState({ exploreState: structuredClone(player.exploreState) });
  } catch { return closed; }
  checkDailyReset(es);
  const balance = asiaBalance(es);
  return balance ? { open: true, asiaTimes: balance.total, cd: Math.ceil(balance.cd / 1000) } : closed;
}

function ensureExploreState(player) {
  if (typeof player.exploreState === 'string') player.exploreState = JSON.parse(player.exploreState);
  if (player.exploreState != null && (typeof player.exploreState !== 'object' || Array.isArray(player.exploreState)))
    throw new Error('Invalid exploration record');
  if (player.exploreState == null) {
    player.exploreState = {
      asiaLastTime: 0,
      asiaTimes: 3,
      asiaTicket: 0,
      euroTicket: 0,
      euroFreeTimes: 1,
      seekFreeTimes: 1,
      seekTicket: 0,
      worldTicket: 0,
      worldFreeTimes: 3,       // 环球探索每日免费次数（客户端 WorldExplore.totalTimes=3 / 剩余显示读 freeTimes）
      tourCandidates: [],      // 环球「可获得球员」当前 3 名候选（memberId 数组，稳定不随请求变化）
      cheerTimes: 3,
      cheerDraftCount: 0,      // 选秀获得过的新啦啦队员数（偶像秀场解锁进度）
      cheerCandidates: [],     // 偶像秀场当前候选（cheerId 数组，稳定不随请求变化）
      cheerBought: [],         // 本批候选里已买下的 cheerId
      lastResetDate: today(),
    };
  }
  // 旧档兼容：补齐新字段
  const es = player.exploreState;
  if (es.cheerDraftCount == null) es.cheerDraftCount = 0;
  if (!Array.isArray(es.cheerCandidates)) es.cheerCandidates = [];
  if (!Array.isArray(es.cheerBought)) es.cheerBought = [];
  if (es.worldFreeTimes == null) es.worldFreeTimes = 3;
  if (!Array.isArray(es.tourCandidates)) es.tourCandidates = [];
  return player.exploreState;
}

function checkDailyReset(es) {
  const t = today();
  if (es.lastResetDate !== t) {
    es.asiaTimes = 3;
    es.euroFreeTimes = 1;
    es.seekFreeTimes = 1;
    es.cheerTimes = 3;
    es.worldFreeTimes = 3;     // 环球每日 3 次免费
    es.tourCandidates = [];    // 环球候选每日换一批
    es.tourTaken = [];         // 当天已经抽走过的候选（避免同一名球员反复中签）
    es.cheerCandidates = [];   // 偶像秀场每日换一批候选
    es.cheerBought = [];
    es.shopBought = [];
    es.lastResetDate = t;
  }
}

function generateDrop(pool, count) {
  return pickN(pool, count || 1).map(item => ({ ...item }));
}

let _exploreCounter = 0;
function generateExploreId() {
  return Date.now() * 1000 + (++_exploreCounter % 1000);
}

async function getPlayer(userId) {
  const rows = await db_get('players', { userId });
  return rows.length > 0 ? rows[0] : null;
}

// 尚未找到重复队员的折算规则，选秀和秀场只提供可入队的人选。
function availableCheers(player) {
  const owned = new Set((player.cheers || []).map(c => String(c.cheerId)));
  return CHEER_POOL.filter(c => !owned.has(String(c.cheerId)));
}

async function grantCheer(userId, player, tpl) {
  const cheers = [...(player.cheers || []), {
    cheerId: tpl.cheerId,
    level: 1,
    exp: 0,
    location: 0,
    quality: tpl.quality || 2,
    skills: (tpl.skills || []).map((s, i) => ({ skillNo: s.skillNo || i + 1, lv: 1 })),
    relation: 0,
    memberId: 0,
    score: 0,
    maxScore: 100,
    awakeState: 0,
    awakePiece: 0,
  }];
  await updatePlayer(userId, { cheers });
  return { type: DropType.babyCheer, id: tpl.cheerId, name: tpl.name,
    pic1: cheerBodyToken(tpl), pic2: cheerClothesToken(tpl), quality: tpl.quality, num: 1 };
}

// 注：2026-10-28 起环球探索改为掉落球员（见 grantExplorePlayer）。
// 原来这里有一套「环球教练探索」（coachDropItem / grantRandomRegularCoach），
// 因为客户端落地面板走的是 PlayerRewardLayer（要 price/posName 等球员字段），
// 教练卡进去必崩，已删除；教练产出口保留在冠军商店（champion@getCoachShopInfo）。

// 环球探索「可获得球员」候选：3 名
// 客户端 setupRewardMember 逐项调用 Equip_setupItem(item)，读 type/id/pic/quality + have/isLock；
// 全部 have=true 时 isGetAllMember=true，点环球会直接提示「今日所有球员已经获得」不再发请求。
// 池子优先取玩家还没拥有的 high-quality 球员，保证按钮可用。
// 候选要**稳定**（存 exploreState.tourCandidates）：面板显示 3 人，落地就该给这 3 人之一；
// 只有点「刷新」（explore@refreshTourReward）或买空后才换一批，否则每次 getExploreInfo 都重抽会让列表乱跳。
function exploreOwned(player, members) {
  const ids = new Set((player.members || []).map(m => String(m.memberId)));
  for (const m of members) ids.add(String(m.memberId));
  return ids;
}

async function buildGlobalRewardMembers(userId, player, es, force) {
  const pool = await getMembersDb();
  if (pool.length === 0) return [];
  const byId = new Map(pool.map(m => [String(m.memberId), m]));
  const owned = exploreOwned(player, await db_get('members', { userId }));
  const eligible = m => m?.obtainable && !m.hide && !/^(unknown|TONGYONG)/.test(getPlayerPic(m.memberId));
  // 复用已存候选（仍然存在且当天没被抽走）：被抽走的那名只补位，其余两人保持不变。
  // 注意：**不按「是否已拥有」过滤**——原版候选会显示「已拥有」，落地时折算欧元
  // （客户端 ce3de2be:192 的 playerSearch.haveMember 就是给这种候选用的）。
  const taken = new Set(((es && es.tourTaken) || []).map(String));
  let ids = (!force && es && Array.isArray(es.tourCandidates)) ? es.tourCandidates.map(String) : [];
  ids = [...new Set(ids)].filter(id => eligible(byId.get(id)) && !taken.has(id)).slice(0, 3);
  if (ids.length < 3) {
    const chosen = new Set(ids);
    const fresh = pool.filter(m => eligible(m) && !chosen.has(String(m.memberId)) && !taken.has(String(m.memberId)));
    const hi = fresh.filter(m => (m.quality || 1) >= 5);
    const need = 3 - ids.length;
    const pickFrom = hi.length >= need ? hi : fresh;
    const list = pickFrom.length > 0 ? pickN(pickFrom, Math.min(need, pickFrom.length)) : [];
    ids = ids.concat(list.map(m => String(m.memberId)));
  }
  if (es) es.tourCandidates = ids.map(Number);
  return ids.slice(0, 3).map(id => {
    const m = byId.get(String(id)) || {};
    return {
      type: DropType.player,
      id: m.memberId,
      name: m.name,
      pic: getPlayerPic(m.memberId),
      quality: m.quality,
      num: 1,
      have: owned.has(String(m.memberId)),
      isLock: false,
    };
  });
}

// 环球探索落地给球员：客户端 SearchRewardLayer 的礼物按钮 → Drop_getMember(drop[1]) →
// PlayerRewardLayer（decompiled_1apk/hash/ad866c25…lua:61-121）。这个层要读
//   price（Number_toString 直接比较数字，缺了就是 attempt to compare nil with number）、
//   memberType/posName（Member_getMemberPos）、foot、name1..5/value1..5（Member_getMemberMainAttribute）、
//   id（editorMgr:getMember(id) 查客户端 6712 条球员表，必须用 7 位真实 id）。
// 所以掉落项直接用 buildSignMember(模板) 生成完整球员对象，再补 drop 层字段（type=4/num/have）。
// 2026-10-28 实测：原先这里给的是教练卡（type 29、无 price），点礼物必崩在上述 price 比较。
async function drawExplorePlayer(userId, player, candidateIds) {
  const pool = await getMembersDb();
  if (!pool.length) return null;
  // 原版规则：抽出哪名球员是随机的，**已拥有就折算等值欧元**（用户 2026-10-29 说明），
  // 所以这里不再只挑没拥有的候选，而是从面板展示的 3 名候选里随机一名，拥有与否交给
  // grantExplorePlayer 决定是发球员还是折欧元。
  const candList = (candidateIds || [])
    .map(id => pool.find(x => String(x.memberId) === String(id)))
    .filter(Boolean);
  const tpl = pick(candList);
  if (!tpl) return null;
  const members = await db_get('members', { userId });
  return { tpl, members, alreadyOwned: exploreOwned(player, members).has(String(tpl.memberId)) };
}

async function grantExplorePlayer(userId, { tpl, members, alreadyOwned }) {
  const sm = buildSignMember(tpl);
  if (!alreadyOwned) {
    const signedRow = await db_add('members', {
      userId,
      memberId: tpl.memberId,
      name: sm.name,
      pic: sm.pic,
      quality: sm.quality,
      type: sm.type,
      line: sm.line,
      posName: sm.posName,
      star: sm.star || 0,
      maxStar: sm.maxStar,
      level: 1,
      exp: 0,
      jerseyNum: require('../game-data').incomingJersey(members,members.length + 1,tpl),
      foot: sm.foot,
      speed: sm.speed,
      height: sm.height,
      skills: tpl.skills || {},
      hp: sm.hp, att: sm.att, def: sm.def, keep: sm.keep, kick: sm.kick,
      intercept: sm.intercept, endure: sm.endure, pass: sm.pass, resist: sm.resist,
      ability: sm.ability,
      isSigned: 1,
      equip: '{}',
      wake: null,
      girlFriend: { zsFlag: 0 },
      zsFlag: 0,
      price: sm.price,
    });
    if (!signedRow) throw new Error('探索球员加入球队失败');
    await require('../task-status').recordGoal(userId, 28);
  } else {
    // 原版规则（用户 2026-10-29 说明）：环球掉的是神话球员，**已拥有就折算等值欧元**。
    // 客户端这条奖励链路只有球员卡（SearchRewardLayer → Drop_getMember → PlayerRewardLayer），
    // 没有货币分支（quality 为 nil 会直接算术崩），所以卡面仍按球员下发，钱在服务端折算。
    // 混合候选中抽到已持有人选才折现，沿用现有本地签约价。
    const gold = Math.max(1, Math.round(sm.price || 0));
    // 普通航线可能已在同一事务内发放欧元。
    const balance = integer((await getPlayer(userId)).gold ?? 0);
    if (balance < 0 || !Number.isSafeInteger(balance + gold)) throw new Error('Invalid exploration balance');
    await updatePlayer(userId, { gold: balance + gold });
    console.log('[EXPLORE] 重复球员折算欧元 user=' + userId + ' member=' + tpl.memberId + ' gold=' + gold);
  }
  // drop 层：type=4（球员），num=1，have 表示是否已拥有
  return { ...sm, type: DropType.player, num: 1, have: alreadyOwned, isLock: false };
}

// 偶像秀场候选：最多 5 名，已从选秀入队的候选也要剔除。
// 每日 reset 或买空后换一批
async function buildCheerCandidates(player, es) {
  const all = availableCheers(player);
  const byId = new Map(all.map(c => [String(c.cheerId), c]));
  const ids = Array.isArray(es.cheerCandidates) ? es.cheerCandidates : [];
  const bought = Array.isArray(es.cheerBought) ? es.cheerBought : [];
  const needRefresh = (ids.length === 0 && all.length > 0) ||
    ids.some(id => bought.includes(id) || !byId.has(String(id)));
  if (needRefresh) {
    const n = 3 + Math.floor(Math.random() * 3);
    es.cheerCandidates = pickN(all, n).map(c => c.cheerId);
    es.cheerBought = [];
    await updatePlayer(player.userId, { exploreState: es });
  }
  return (es.cheerCandidates || []).map(id => cheerRewardItem(byId.get(String(id)), es)).filter(Boolean);
}

// 客户端 SearchCheerShopLayer.setupItem 要的字段：id/name/pic1/pic2/quality/isBuyed/skills[]
function cheerRewardItem(tpl, es) {
  if (!tpl) return null;
  const bought = (es.cheerBought || []).some(id => String(id) === String(tpl.cheerId));
  return {
    id: tpl.cheerId,
    name: tpl.name,
    pic1: cheerBodyToken(tpl),
    pic2: cheerClothesToken(tpl),
    quality: tpl.quality || 2,
    legendNum: -1, // SearchCheerShopLayer：只扣钻，无材料栏
    isBuyed: bought ? 1 : 0,
    skills: (tpl.skills || []).map((s, i) => ({
      skillNo: s.skillNo || i + 1,
      name: s.name || '',
      intro: s.intro || '',
      pic: s.pic || '1001',
      skillLv: s.lv || 1,
      isOpen: 1,
    })),
  };
}

async function updatePlayer(userId, data) {
  await db_update('players', { userId }, data);
}

async function getMembersDb() {
  return (await db_get('members_db', {})).filter(m => !isHallKing(m.memberId));
}

async function getRandomPlayer(quality) {
  const pool = await getMembersDb();
  const candidates = pool.filter(m => m.obtainable && !m.hide && m.quality === quality);
  if (candidates.length === 0) return null;
  return pick(candidates);
}

// ============================================================
// Handler 实现
// ============================================================

async function handleGetExploreInfo(params, userId, q) {
  const player = await getPlayer(userId);
  if (!player) return { state: 0, data: { msg: '玩家不存在' } };
  const tutors = seekTutors(player);
  if (!tutors) return { state: 0, data: { msg: '私教名单异常' } };
  const coaches = seekCoaches(player);
  if (!coaches) return { state: 0, data: { msg: '教练名单异常' } };

  const es = ensureExploreState(player);
  checkDailyReset(es);

  const asia = asiaBalance(es);
  const rewardCoach = seekCandidates(player, es, tutors, coaches);
  const world = await buildGlobalRewardMembers(userId, player, es);
  await updatePlayer(userId, { exploreState: es });

  // showTargetInfo 读取的公共字段：shopState, openShopCost, totalTimes, costType,
  // cost, refreshCost, hasTime, rewardMember, freeTimes, ticketNum, maxPerday, cd, asiaTimes
  return {
    state: 1,
    data: {
      AsiaExplore: {
        open: !!asia,
        asiaTimes: asia?.total ?? 0,
        cd: asia?.cd ?? 0,
        shopState: 1,
        openShopCost: 0,
        totalTimes: 3,
        costType: 1,
        cost: 0,
        freeTimes: asia?.free ?? 0,
        ticketNum: asia?.tickets ?? 0,
        maxPerday: 3,
        refreshCost: 0,
        hasTime: asia?.total ?? 0,
        rewardMember: [],
      },
      EuroExplore: {
        cost: TICKETS[1].cost,
        ticketNum: es.euroTicket,
        freeTimes: es.euroFreeTimes,
        shopState: 1,
        openShopCost: 0,
        totalTimes: 5,
        costType: 2,
        refreshCost: 0,
        hasTime: es.euroFreeTimes + es.euroTicket,
        rewardMember: [],
        cd: 0,
        asiaTimes: es.euroFreeTimes + (es.euroTicket || 0),
        maxPerday: 5,
      },
      WorldExplore: {
        onActivity: true,
        shopState: 1,
        openShopCost: 0,
        totalTimes: 3,
        costType: 2,
        cost: TICKETS[2].cost,
        refreshCost: 100,
        hasTime: (es.worldFreeTimes || 0) + (es.worldTicket || 0),
        // 环球探索的「可获得球员」列表：客户端 setupRewardMember 用它算 isGetAllMember
        // （列表为空时 have=0 且 #list=0 → isGetAllMember 恒为 true → 点环球只弹「今日所有球员已经获得」不发请求）
        rewardMember: world,
        freeTimes: es.worldFreeTimes || 0,
        ticketNum: es.worldTicket || 0,
        cd: 0,
        asiaTimes: (es.worldFreeTimes || 0) + (es.worldTicket || 0),
        maxPerday: 3,
      },
      GoldCheer: {
        isOpen: player.level >= 141,
        GoldCheerCost: 100,
        // 客户端 SearchPlayer.showCheerInfo：Ratio == Times → 偶像秀场可点（文案 search.tip.cheerShop1）
        // 否则按 (Times-Ratio) 显示「再通过选秀获得 N 个偶像啦啦队后开启」
        GoldCheerRatio: 2,
        GoldCheerTimes: Math.min(es.cheerDraftCount || 0, 2),
        // 偶像秀场候选：pushPanel 后 SearchCheerShopLayer.init 直接读 data.rewards
        rewards: player.level >= 141 ? await buildCheerCandidates(player, es) : [],
      },
      SeekCoach: {
        isOpen: true,
        cost: TICKETS[3].cost,
        costType: 2,
        freeTimes: es.seekFreeTimes,
        rewardCoach,
        refreshCost: 50,
        ticketNum: es.seekTicket,
        onActivity: player.level >= 141,
      },
      freeNeed: 5,
    },
  };
}

// 客户端的购票编号比起飞编号小一。不同参数传法必须指向同一条航线。
function flightIndex(q, params) {
  const type = integer(pickOne(q, params, 'type', 0));
  return [q.type, q.param1, params?.[0]].every(v => v === undefined || v === '' || integer(v) === type) ? type : -1;
}

function flightError(player, type) {
  if (!player) return '玩家不存在';
  if (integer(player.level) < 10) return '球队达到10级后开放探索';
  if (type === ExploreType.Global && integer(player.vip) < 1) return '环球探索需要 VIP1';
}

async function handleTakeoff(params, userId, q) {
  const type = flightIndex(q, params);
  if (!Object.values(ExploreType).includes(type)) return { state: 0, data: { msg: '无效航线' } };
  const player = await getPlayer(userId);
  const msg = flightError(player, type);
  if (msg) return { state: 0, data: { msg } };

  const tutors = type === ExploreType.Seek ? seekTutors(player) : [];
  if (!tutors) return { state: 0, data: { msg: '私教名单异常' } };
  // db_get 返回缓存对象。拒绝本次起飞时，同进程下次查询也必须保留余票。
  const es = ensureExploreState({ exploreState: structuredClone(player.exploreState) });
  checkDailyReset(es);

  // 搜寻教练 (type=4)
  if (type === ExploreType.Seek) {
    const free = es.seekFreeTimes > 0;
    if (!free && !(es.seekTicket > 0)) return { state: 0, data: { msg: '求学次数不足' } };
    const coaches = seekCoaches(player);
    if (!coaches) return { state: 0, data: { msg: '教练名单异常' } };
    const candidates = seekCandidates(player, es, tutors, coaches);
    const fresh = candidates.filter(c => !c.have);
    // 单教练旧批和三选一都没有重复奖励，不能空扣次数。
    if (!fresh.length) return { state: 0, data: { msg: '本轮教练均已拥有' } };
    if (free) es.seekFreeTimes--;
    else es.seekTicket--;
    const reward = pick(fresh);
    const update = { exploreState: es };
    if (reward.type === DropType.coach) {
      // 追加到原名单副本，不能把比赛展示用的过滤结果回写掉未知教练。
      update.coaches = [...coaches, { coachId: reward.id, level: 1, exp: 0, appointType: 0 }];
    } else {
      tutors.push({ ...PRI_COACH_TABLE.find(c => c.coachId === reward.id), level: 1, exp: 0 });
      update.priCoaches = tutors;
    }
    delete es.seekTeam;
    delete es.seekTeam2;
    delete es.seekTutor;
    es.seekReward = { id: reward.id, type: reward.type, name: reward.name, pic: reward.pic,
      cheerid: reward.cheerid, pic1: reward.pic1 };
    es.lastFlightType = ExploreType.Seek;
    es.lastMode = 'seek';
    es.lastPlaceId = 3;
    await updatePlayer(userId, update);
    return { state: 1, data: {
      placeId: 3, roomList: [{ roomId: 1, roomName: '教练广场' }],
      drop: [reward], priCoachNum: tutors.length,
    } };
  }

  // 亚洲探索 (type=1)
  if (type === ExploreType.Asia) {
    const asia = asiaBalance(es);
    if (!asia) return { state: 0, data: { msg: '请核对亚非探索次数、机票和冷却时间' } };
    if (asia.cd > 0) return { state: 0, data: { msg: '冷却中，请稍后再试' } };
    if (!asia.total) return { state: 0, data: { msg: '今日次数已用完' } };
    if (asia.free) es.asiaTimes = asia.free - 1;
    else es.asiaTicket = asia.tickets - 1;
    es.asiaLastTime = Date.now();
    es.lastFlightType = ExploreType.Asia;
    es.lastMode = 'normal';
  }

  // 欧美探索 (type=2) — 解锁功能 51 后客户端按钮变「选秀」，产出啦啦队员
  let cheer;
  if (type === ExploreType.Western) {
    es.lastMode = player.level >= 141 ? 'cheer' : 'normal';
    if (es.lastMode === 'cheer') {
      cheer = pick(availableCheers(player));
      if (!cheer) return { state: 0, data: { msg: '暂无可签约的啦啦队员' } };
    }
    // 次数：先扣每日免费，再扣选秀券（客户端 westernTicket/westernFreeTime 读的是这两个）
    if ((es.euroFreeTimes || 0) > 0) {
      es.euroFreeTimes--;
    } else if ((es.euroTicket || 0) > 0) {
      es.euroTicket--;
    } else {
      return { state: 0, data: { msg: es.lastMode === 'cheer' ? '选秀次数不足' : '欧美探索次数不足' } };
    }
  }

  // 全球探索 (type=3) — 环球：每日 3 次免费，之后消耗环球机票；落地给球员（见下方 Global 掉落分支）
  let forcePlaceId = 0;
  let world;
  if (type === ExploreType.Global) {
    const free = integer(es.worldFreeTimes), tickets = integer(es.worldTicket ?? 0);
    if (free < 0 || tickets < 0) return { state: 0, data: { msg: '环球探索剩余次数或机票异常' } };
    if (!free && !tickets) return { state: 0, data: { msg: '环球探索次数不足（每日 3 次，可购买机票）' } };
    // 先核整批，再从同一批随机抽一人。不能在扣票后重新生成候选。
    world = await buildGlobalRewardMembers(userId, player, es);
    if (!world.some(m => !m.have)) return { state: 0, data: { msg: '本批球员已全部获得' } };
    if (free) es.worldFreeTimes = free - 1;
    else es.worldTicket = tickets - 1;
    es.lastMode = 'world';
    forcePlaceId = 52;                 // 教练城，入口按钮是教练广场/训练基地/战术学院/名人堂
  }

  // 选择地点
  let placeId;
  if (forcePlaceId) {
    placeId = forcePlaceId;
  } else if (type === ExploreType.Asia) {
    placeId = pick(ASIA_PLACES);
  } else {
    placeId = pick(WESTERN_PLACES);
  }

  // 存储当前探索地点，供 getStory 使用（客户端可能不传 placeId）
  es.lastPlaceId = placeId;

  const rooms = PLACE_ROOMS[placeId] || [1, 2, 3, 4];

  // 生成初始掉落
  const poolKey = type === ExploreType.Asia ? 'asia' : (type === ExploreType.Western ? 'western' : 'global');
  const drop = cheer ? [] : generateDrop(REWARD_POOL[poolKey], 1);

  const credit = es.lastMode === 'normal' && drop[0].type === DropType.score
    ? reputationCredit(player, drop[0].num) : undefined;
  if (credit === null) return { state: 0, data: { msg: '声望余额异常，未消耗探索次数' } };

  // 先抽一次，核实确实要新增球员才检查仓位。拒绝必须发生在扣票、写冷却和发放其他资源之前。
  let draw;
  if (world) {
    draw = await drawExplorePlayer(userId, player, world.map(c => c.id));
    if (!draw) throw new Error('Missing world reward');
  } else if (es.lastMode === 'normal' && Math.random() < 0.15) {
    const member = await getRandomPlayer(type === ExploreType.Asia ? 3 : 4);
    if (member) draw = await drawExplorePlayer(userId, player, [member.memberId]);
  }
  if (draw && !draw.alreadyOwned && !canAddSquadMember(player, draw.members)) {
    return { state: 0, data: { msg: '球员仓位不足，未消耗探索次数或机票' } };
  }

  // 普通航线在起飞时结算。重复读取剧情不能再抽奖或再次发放。
  if (es.lastMode === 'normal') {
    const reward = drop[0];
    const key = { [DropType.gold]: 'gold', [DropType.diamond]: 'diam', [DropType.score]: 'point' }[reward.type];
    if (credit) {
      reward.num = credit.received;
      if (credit.received) await updatePlayer(userId, credit.patch);
    } else {
      await updatePlayer(userId, { [key]: (player[key] ?? 0) + reward.num });
    }
    if (draw) {
      const signed = await grantExplorePlayer(userId, draw);
      drop.push({ type: signed.type, id: signed.id, name: signed.name, pic: signed.pic, quality: signed.quality, num: 1 });
    }
    es.lastDrop = drop;
    await updatePlayer(userId, { exploreState: es });
  }

  // 选秀（type=2，客户端 unlock 功能 51 后欧美按钮变身「选秀」）：本次航线只产出啦啦队员
  // 客户端 SearchEventLayer 用 drop[1].type 决定弹谁的立绘（babyCheer → Cheers_createBustBig）
  // 剧情走 20001-20005「啦啦队员加入」场景
  if (cheer) {
    drop.push(await grantCheer(userId, player, cheer));
    es.lastDrop = drop;
    es.cheerDraftCount = (es.cheerDraftCount || 0) + 1;
    await updatePlayer(userId, { exploreState: es });
  }

  // 环球探索（type=3）：落地奖励给球员（面板上展示的 3 名候选之一），走客户端 SearchRewardLayer
  // → Drop_getMember → PlayerRewardLayer 的球员卡展示。原先这里给教练卡（type 29），
  // 缺 price/posName 等字段，点礼物会 Number_toString(nil) 崩掉（见 grantExplorePlayer 注释）。
  if (type === ExploreType.Global) {
    const item = await grantExplorePlayer(userId, draw);
    drop.length = 0;
    drop.push(item);
    es.lastMemberId = item.id;
    es.lastMemberName = item.name;
    // 记录已抽走，保证当天不会反复中同一名候选（次日 checkDailyReset 清空）
    es.tourTaken = (es.tourTaken || []).concat([String(item.id)]);
    await updatePlayer(userId, { exploreState: es });
    console.log(`[EXPLORE] 环球球员探索 ${item.id} ${item.name} quality=${item.quality} have=${item.have}`);
  }

  // roomList: roomId 是 entrance 数组下标 (1-4)，roomName 展示在入口按钮上
  const roomList = rooms.map(roomId => ({
    roomId,
    roomName: ROOM_NAMES[`${placeId}_${roomId}`] || `房间${roomId}`,
  }));

  return {
    state: 1,
    data: {
      drop,
      placeId,
      roomList,
    },
  };
}

async function handleGetStory(params, userId, q) {
  const roomId = parseInt(q && q.roomId) || parseInt(params[0]) || 1;
  const player = await getPlayer(userId);
  if (!player) return { state: 0, data: { msg: '玩家不存在' } };

  // placeId: 优先用客户端传来的，否则从 exploreState 读取（takeoff 时存储）
  const es = ensureExploreState(player);
  const placeId = parseInt(q && q.placeId) || parseInt(params[1]) || es.lastPlaceId || 1;

  // 场景范围：选秀/求学走固定剧情组，其余按 placeId+roomId 查表
  const sceneKey = `${placeId}_${roomId}`;
  let sceneRange = ROOM_SCENE_RANGE[sceneKey];
  if (es.lastMode === 'cheer' || es.lastMode === 'seek') {
    const draft = es.lastMode === 'cheer';
    sceneRange = draft ? CHEER_SCENE_RANGE : ROOM_SCENE_RANGE['3_1'];
    // bc47d749:14803、14863 的每一条都是完整的加入台词。
    const reward = draft ? es.lastDrop?.[0] : es.seekReward;
    if (reward && (!draft || reward.type === DropType.babyCheer)) {
      return { state: 1, data: { story: String(sceneRange[0] + Math.floor(Math.random() * (sceneRange[1] - sceneRange[0] + 1))),
        name: reward.name, pic: reward.pic || reward.pic1, drop: [reward], isDating: false } };
    }
  } else if (es.lastMode === 'coach') {
    sceneRange = ROOM_SCENE_RANGE['3_1'];      // 环球教练探索：同样走教练加入剧情
  }
  if (!sceneRange) {
    console.error(`[EXPLORE] Unknown scene key: ${sceneKey}`);
    return { state: 0, data: { msg: '未知房间' } };
  }

  // 从该房间的场景范围中随机选 3-5 个场景索引
  const sceneCount = 3 + Math.floor(Math.random() * 3);
  const sceneIndices = [];
  for (let i = 0; i < sceneCount; i++) {
    sceneIndices.push(sceneRange[0] + Math.floor(Math.random() * (sceneRange[1] - sceneRange[0] + 1)));
  }

  // 随机选 NPC
  const npc = pick(NPC_POOL);

  const drop = es.lastMode === 'normal' ? (es.lastDrop || []) : [];

  // handlerGetStory 将 slot1.data 直接传给 SearchEventLayer.parseScene
  // parseScene 检查 data.story（不是 data.scenes.story）
  // story 是 "|" 分隔的场景索引字符串，客户端查本地 SearchEvents.scenes 表
  // name/pic 作为 {name}/{pic} 模板替换的备选值
  // parseScene 还从 data 顶层读 memberId（player drop 时用于查球员名）
  const playerDrop = drop.find(d => d.type === DropType.player);
  // 选秀剧情里 {name} 要替换成啦啦队员名字（parseScene 对 babyCheer 不查 editorMgr，直接用 data.name）
  const storyName = (es.lastMode === 'cheer' && es.lastCheerName) ? es.lastCheerName : npc.npcName;
  const result = {
    story: sceneIndices.join('|'),
    name: storyName,
    pic: npc.npcPic,
    drop,
    isDating: false,
  };
  if (playerDrop) {
    result.memberId = playerDrop.id;
    result.pic = playerDrop.pic;
  }
  return { state: 1, data: result };
}

async function handleChooseAnswer(params, userId, q) {
  const exploreId = parseInt(q && q.exploreId) || parseInt(params[0]) || 0;
  const answer = parseInt(q && q.answer) || parseInt(params[1]) || 1;

  // 根据选项生成不同奖励
  const rewardPool = [
    { type: DropType.gold,    name: '金币', num: 3000,  pic: 'res_icon_1' },
    { type: DropType.diamond, name: '钻石', num: 80,    pic: 'res_icon_2' },
    { type: DropType.score,   name: '积分', num: 150,   pic: 'res_icon_3' },
  ];

  // 选项 2 通常有更好的奖励
  const base = pick(rewardPool);
  const reward = answer === 2
    ? { ...base, num: Math.floor(base.num * 1.5) }
    : { ...base };

  return {
    state: 1,
    data: reward,
  };
}

function shopItemBought(es, itemId) {
  const bought = es.shopBought ?? [];
  return !Array.isArray(bought) || bought.some(id => integer(id) === itemId);
}

async function handleGetShopInfo(params, userId, q) {
  const shopType = Number(pickOne(q, params, 'type', 0) ?? q?.shopType ?? 1);
  const player = await getPlayer(userId);
  if (!player || !SHOP_ITEMS[shopType]) return { state: 0, data: { msg: '商店不存在' } };
  const es = ensureExploreState(player);
  checkDailyReset(es);
  const items = SHOP_ITEMS[shopType].map(({ itemId, name, type, costType, cost }) => ({
    itemId, name, costType, cost, hasBuy: shopItemBought(es, itemId),
    info: { name, type, num: 1, quality: 6, ...(type === 18 ? { exploreType: 0 } : {}) },
  }));
  return { state: 1, data: { items, refreshCost: SHOP_REFRESH_COST, cd: 0, openForever: true } };
}

async function handleBuyItem(params, userId, q) {
  const shopType = Number(pickOne(q, params, 'type', 0) ?? q.shopType);
  const itemId = Number(pickOne(q, params, 'itemId', 1));
  const item = SHOP_ITEMS[shopType]?.find(i => i.itemId === itemId);
  if (!item) return { state: 0, data: { msg: '物品不存在' } };
  const player = await getPlayer(userId);
  if (!player) return { state: 0, data: { msg: '玩家不存在' } };
  if (item.key === 'asiaTicket') {
    const msg = flightError(player, ExploreType.Asia);
    if (msg) return { state: 0, data: { msg } };
  }
  const es = ensureExploreState({ exploreState: structuredClone(player.exploreState) });
  checkDailyReset(es);
  if (shopItemBought(es, itemId)) return { state: 0, data: { msg: '已购买' } };
  const currency = item.costType === 1 ? 'gold' : 'diam';
  if (integer(player[currency]) < item.cost) return { state: 0, data: { msg: currency === 'gold' ? '欧元不足' : '钻石不足' } };
  const patch = { [currency]: player[currency] - item.cost, exploreState: es };
  es.shopBought = [...(es.shopBought || []), itemId];
  if (item.key === 'asiaTicket') {
    const asia = asiaBalance(es);
    if (!asia || !Number.isSafeInteger(asia.total + 1)) {
      return { state: 0, data: { msg: '请核对亚非探索余量和钻石，未扣款' } };
    }
    es.asiaTicket = asia.tickets + 1;
  } else patch[item.key] = (player[item.key] || 0) + 1;
  await updatePlayer(userId, patch);
  return handleGetShopInfo(params, userId, q);
}

async function handleRefreshShop(params, userId, q) {
  const shopType = parseInt(q && q.shopType) || parseInt(params[0]) || 1;

  const player = await getPlayer(userId);
  if (!player) return { state: 0, data: { msg: '玩家不存在' } };

  // 扣除刷新费用
  // if ((player.diam || 0) < SHOP_REFRESH_COST) {
  //   return { state: 0, data: { msg: '钻石不足' } };
  // }
  // await updatePlayer(userId, { diam: (player.diam || 0) - SHOP_REFRESH_COST });

  // 返回新的商店数据
  const result = await handleGetShopInfo(params, userId);
  const res = await getPlayerResources(userId);
  result.data.gold = res.gold;
  result.data.diam = res.diam;
  result.data.energy = res.energy;
  return result;
}

async function handleOpenShop(params, userId, q) {
  // 与 getShopInfo 逻辑相同
  return handleGetShopInfo(params, userId);
}

async function handleGetExploreTicketShopInfo(params, userId, q) {
  const player = await getPlayer(userId);
  return {
    state: 1,
    data: {
      // 16af12a4:351 按 exploreType 索引；20b5d989:1102 自动将选秀图标切至 4。
      items: TICKETS.slice(1).map((ticket, i) => ({
        id: i + 1, exploreType: i + 1, type: 51, num: 1, cost: ticket.cost,
        name: i === 0 && player?.level >= 141 ? '选秀机票' : ticket.name,
      })),
    },
  };
}

async function handleBuyExploreTicket(params, userId, q) {
  // 客户端 onHandlerBuyTicket 传的是 fligthType - 1：0=亚非 1=欧美/选秀 2=环球 3=求学
  const type = flightIndex(q, params);
  if (!TICKETS[type]) return { state: 0, data: { msg: '无效机票' } };
  const { key, cost } = TICKETS[type];
  const player = await getPlayer(userId);
  const msg = flightError(player, type + 1);
  if (msg) return { state: 0, data: { msg } };
  const diamonds = integer(player.diam);
  if (diamonds < cost) return { state: 0, data: { msg: '钻石不足' } };
  const es = ensureExploreState({ exploreState: structuredClone(player.exploreState) });
  const tickets = integer(es[key] ?? 0);
  if (tickets < 0 || !Number.isSafeInteger(tickets + 1)) return { state: 0, data: { msg: '机票库存异常' } };
  if (type + 1 === ExploreType.Asia) {
    checkDailyReset(es);
    const asia = asiaBalance(es);
    if (!asia || !Number.isSafeInteger(asia.total + 1)) return { state: 0, data: { msg: '亚非探索余量异常' } };
  }
  if (type + 1 === ExploreType.Global) {
    checkDailyReset(es);
    const world = await buildGlobalRewardMembers(userId, player, es);
    if (!world.some(m => !m.have)) return { state: 0, data: { msg: '本批球员已全部获得' } };
  }
  es[key] = tickets + 1;
  await updatePlayer(userId, {
    diam: diamonds - cost,
    exploreState: es,
  });

  const res = await getPlayerResources(userId);
  return {
    state: 1,
    data: { msg: '购买成功', gold: res.gold, diam: res.diam, energy: res.energy },
  };
}

async function handleGetGoldCheer(params, userId, q) {
  // 偶像秀场「签约」：客户端 getReward 发 actions.getCheerReward，param1 = 候选下标（0 基）
  // 成功后 handlerBuyItem 读 data.drop[1] 交给 BabyRewardLayer 播立绘
  const index = Number(pickOne(q, params, 'index', 0));
  if (!Number.isInteger(index) || index < 0) return { state: 0, data: { msg: '无效候选' } };

  const player = await getPlayer(userId);
  if (!player) return { state: 0, data: { msg: '玩家不存在' } };

  const es = ensureExploreState(player);
  checkDailyReset(es);

  if (!(player.level >= 141 && es.cheerDraftCount >= 2)) {
    return { state: 0, data: { msg: '偶像秀场尚未开启' } };
  }
  const ids = es.cheerCandidates;
  const cheerId = ids[index];
  if (cheerId == null) return { state: 0, data: { msg: '候选已刷新' } };
  if ((es.cheerBought || []).some(id => String(id) === String(cheerId))) {
    return { state: 0, data: { msg: '该选手已被签下' } };
  }

  const tpl = availableCheers(player).find(c => String(c.cheerId) === String(cheerId));
  if (!tpl) return { state: 0, data: { msg: '选手已入队或不存在' } };

  const cost = 100;
  if ((player.diam || 0) < cost) return { state: 0, data: { msg: '钻石不足' } };

  // 客户端文案「可购买：1人」= 每批只能买 1 名；买完把整批标记为已购，
  // 下次 getExploreInfo 时 buildCheerCandidates 会换一批（客户端本地也会把整列置灰）
  es.cheerBought = [...new Set([...(es.cheerBought || []), ...ids])];
  await updatePlayer(userId, { diam: (player.diam || 0) - cost, exploreState: es });
  const reward = await grantCheer(userId, player, tpl);

  console.log(`[EXPLORE] 偶像秀场签约 ${cheerId} ${tpl.name} cost=${cost}`);

  return {
    state: 1,
    data: {
      drop: [reward],
      GoldCheerCost: cost,
    },
  };
}

async function handleRefreshTourReward(params, userId, q) {
  // 刷新环球探索的「可获得球员」候选（客户端 handlerRefreshReward 读 data.refreshCost + data.rewardMember，
  // rewardMember 必须是球员 drop，不能是金币/钻石，否则 Equip_setupItem 渲染成资源图标）
  const player = await getPlayer(userId);
  if (!player) return { state: 0, data: { msg: '玩家不存在' } };
  const es = ensureExploreState({ exploreState: structuredClone(player.exploreState) });
  checkDailyReset(es);
  const rewardMember = await buildGlobalRewardMembers(userId, player, es, true);
  await updatePlayer(userId, { exploreState: es });
  return {
    state: 1,
    data: {
      rewardMember,
      refreshCost: 100,
    },
  };
}

async function handleRefreshSeekReward(params, userId, q) {
  const player = await getPlayer(userId);
  if (!player) return { state: 0, data: { msg: '玩家不存在' } };
  const tutors = seekTutors(player);
  if (!tutors) return { state: 0, data: { msg: '私教名单异常' } };
  const coaches = seekCoaches(player);
  if (!coaches) return { state: 0, data: { msg: '教练名单异常' } };

  const es = ensureExploreState(player);

  delete es.seekTeam;
  delete es.seekTeam2;
  delete es.seekTutor;
  const rewardCoach = seekCandidates(player, es, tutors, coaches);
  await updatePlayer(userId, { exploreState: es });

  return {
    state: 1,
    data: {
      rewardCoach,
      refreshCost: 50,
    },
  };
}

// ============================================================
// 路由分发
// ============================================================

const HANDLERS = {
  'explore@getExploreInfo':          handleGetExploreInfo,
  'explore@takeoff':                 handleTakeoff,
  'explore@getStory':                handleGetStory,
  'explore@chooseAnswer':            handleChooseAnswer,
  'explore@getShopInfo':             handleGetShopInfo,
  'explore@buyItem':                 handleBuyItem,
  'explore@refreshShop':             handleRefreshShop,
  'explore@openShop':                handleOpenShop,
  'explore@getExploreTicketShopInfo': handleGetExploreTicketShopInfo,
  'explore@buyExploreTicket':        handleBuyExploreTicket,
  'explore@getGoldCheer':            handleGetGoldCheer,
  'explore@refreshTourReward':       handleRefreshTourReward,
  'explore@refreshSeekReward':       handleRefreshSeekReward,
};

async function handle(action, params, userId, q) {
  q = q || {};
  const handler = HANDLERS[action];
  if (!handler) return null; // 不是本模块的 action，交给下一个 handler
  try {
    if ([handleTakeoff, handleBuyExploreTicket, handleGetGoldCheer, handleBuyItem].includes(handler)) {
      return await matchTransaction(() => handler(params, userId, q));
    }
    return await handler(params, userId, q);
  } catch (e) {
    console.error(`[EXPLORE] Error handling ${action}:`, e);
    return { state: 0, data: { msg: '服务器内部错误' } };
  }
}

module.exports = { handle, asiaExploreLogin, asiaBalance };
