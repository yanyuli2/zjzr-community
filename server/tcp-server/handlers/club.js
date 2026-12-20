'use strict';
// ============================================================
// 公会（球队公会 / Unions）—— club@* 端点
// 客户端依据（decompiled_1apk/hash）：
//   c5411c45 = UnionsLayer            —— 页面入口，按 gmgr.user.hasUnions 二选一
//   1b863d2c = UnionsNoCreateLayer    —— 未入会：可加入公会列表 + 创建按钮
//   d621cbf0 = UnionsCreateLayer      —— 创建公会（club@creatClub）
//   93678436 = Controller             —— 未入会流程 getClubsId → getClubs
//   2d2c8908 = UnionsMyUnions         —— 已入会主页（工会挑战/科技/副本/天天挑战 四个页签）
//   09a00bf9 = UnionsMyUnionsController —— club@getClubInfo / club@getDailyReward / setNotice / setIdol
//   2777137f = UnionsMemberController —— club@getClubPlayerMemberList（成员/申请列表）
//   8beeb6d3 = UnionsMembers 视图     —— 成员卡字段：badge/name/teamWorth/vip/lv/historyHonor/
//                                        online/state/type/contributeDiam/playerId/isFriend
// 全局常量（4e4b2ce3）：
//   UnionsPosition = { putong=1, guanyuan=10, fuhuizhang=99, huizhang=100 }
//   UnionsMemberState = { apply=0, member=1, recommend=2, merge=3 }
//   player@getPlayerInfo 的 clubState==1 → 客户端 hasUnions=true；clubType → 自己在公会的职位
//
// 【参数名以 Actions.lua 为准】客户端发的是**命名参数**（clubId= / clubIds= / name= /
// idolTeam= / notice= / type=），不是 param1/param2。本文件以前一律读 q.param1，
// TCP 侧 params 数组恒为空（tcp-server.js:110 传的是 []），HTTP 侧只从 param1..param10
// 提取（http-gateway.js:105-109），于是 join/creatClub/setNotice/tech 全部取到 undefined。
// 见 decompiled_2/Actions.lua:1446-1468,1474-1477,1494-1497,1530-1532。
// ============================================================
const { db_get, db_update, db_add, db_upsert, getPlayerResources, getMemberDB } = require('../db');
const { buildSignMember } = require('../game-data');
const clubShared = require('../club-shared');
const { ordinaryStars } = require('../club-round');

// 取参数：客户端命名参数优先，param1..N / params[] 只作兜底（smoke 脚本与旧调用方用）
function pick(q, params, names, idx) {
  for (const n of names) {
    if (q[n] !== undefined && q[n] !== '') return q[n];
  }
  const p = 'param' + (idx + 1);
  if (q[p] !== undefined && q[p] !== '') return q[p];
  return params[idx];
}

const UNIONS_POS = { putong: 1, guanyuan: 10, fuhuizhang: 99, huizhang: 100 };
const MAX_MEMBERS = 20;
// 创建费用：客户端只显示 club@getClubsId 下发的 createClubCost（UnionsNoCreateLayer:52 的
// lang unions.createCost），真实值在 1/3/4.4 APK 语料里查不到 → 沿用早期实现值，标 TODO_VERIFY
const CREATE_COST = 50000; // TODO_VERIFY
// 公会徽章：客户端 editorMgr:getBadge(n) → badge/icon_julebu_<token>.png。
// 2026-11-01 用户问题6「公会球队图标均为默认」：旧实现用 [0,1]（1.apk 里只有这两张图，
// 且都是通用 FC 占位图），所有公会/成员都显示同一张默认徽章。
// 改成 1.apk 实测存在的俱乐部队徽 token（badges.CLUB_BADGES），按公会/成员 id 确定性分配。
const { CLUB_BADGES: CLUB_BADGE_TOKENS } = require('../badges');
const CLUB_BADGES = CLUB_BADGE_TOKENS;
function clubBadgeToken(seed) {
  const { hashStr } = require('../badges');
  return CLUB_BADGES[hashStr(String(seed)) % CLUB_BADGES.length];
}

// ------------------------------------------------------------
// NPC 公会（单机私服没有别的人类公会，这里放 8 个固定 NPC 公会供"申请加入"）
// 名字/会长名是私服占位数据，不是原作数据
// ------------------------------------------------------------
const NPC_CLUBS = [
  { id: 8000001, name: '银河战舰', badge: 'real-madrid', clubWorth: 18600000, currNum: 18, president: '老佛爷', presidentId: 90000001 },
  { id: 8000002, name: '红蓝王朝', badge: 'barcelona', clubWorth: 17200000, currNum: 20, president: '拉波尔塔', presidentId: 90000002 },
  { id: 8000003, name: '床单军团', badge: 'atletico', clubWorth: 14300000, currNum: 16, president: '西蒙尼', presidentId: 90000003 },
  { id: 8000004, name: '白百合骑士', badge: 'tottenham', clubWorth: 12800000, currNum: 14, president: '波切蒂诺', presidentId: 90000004 },
  { id: 8000005, name: '南方公牛', badge: 'sevilla', clubWorth: 9500000, currNum: 12, president: '蒙奇', presidentId: 90000005 },
  { id: 8000006, name: '蝙蝠军', badge: 'valencia', clubWorth: 8200000, currNum: 11, president: '林荣福', presidentId: 90000006 },
  { id: 8000007, name: '绿野先锋', badge: 'betis', clubWorth: 6100000, currNum: 13, president: '贝尼托', presidentId: 90000007 },
  { id: 8000008, name: '红蓝雄狮', badge: 'espanyol', clubWorth: 4300000, currNum: 9, president: '乌尔基霍', presidentId: 90000008 },
];

// ------------------------------------------------------------
// 数据访问
// ------------------------------------------------------------
async function getPlayer(userId) {
  const rows = await db_get('players', { userId });
  return rows[0] || {};
}

// 玩家自己的公会（自己的公会在 clubs 集合里；NPC 公会是内存常量，没有落库）
async function getMyClub(player) {
  if (!player || !player.clubId) return null;
  const id = clubScore(player.clubId);
  if (!id) return null;
  const rows = (await db_get('clubs', {})).filter(c => clubScore(c.id) === id);
  if (rows.length > 1) return null;
  const npc = NPC_CLUBS.find(c => c.id === id);
  const row = rows[0];
  if (npc) {
    if (row && !matchesNpc(row, npc)) return null;
    // 仅保存科技的老公会也从榜面经验开始累加。保留真实主键及显式零值。
    return { ...npcDefaults(npc), ...row };
  }
  if (!row || ![undefined,false,0,'0'].includes(row.isNpcClub)) return null;
  // 不凭数串同号扩大旧权限。有人数名单时必须唯一命中，无名单的旧会优先核对会长。
  const uid = clubScore(player.userId);
  const president = clubScore(row.presidentId);
  if (row.memberIds !== undefined) {
    if (!uid || !Array.isArray(row.memberIds) || row.memberIds.filter(v => clubScore(v) === uid).length !== 1) return null;
  } else if (row.presidentId !== undefined ? !uid || uid !== president : row.id !== player.clubId) return null;
  if (clubScore(player.clubPos) === UNIONS_POS.huizhang && president && president !== uid) return null;
  return row;
}

// 2d2c8908 与 5612cae6 共用一张本地榜。合服公告的活跃度榜另有适用范围。
// 按挑战页展示的公会经验排序。同分只用公会号稳定翻页，不产生排名奖励。
function clubScore(value) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}
function npcDefaults(npc) {
  return { ...npc, honor: Math.round(npc.clubWorth / 10000), isNpcClub: true };
}
function matchesNpc(row, npc) {
  return [undefined,true,1,'1'].includes(row.isNpcClub) &&
    (row.presidentId === undefined || clubScore(row.presidentId) === npc.presidentId) &&
    (!row.name || row.name === npc.name);
}
async function clubStandings() {
  const seen = new Set();
  const pool = new Map(NPC_CLUBS.map(c => [c.id, npcDefaults(c)]));
  for (const row of await db_get('clubs', {})) {
    const id = clubScore(row.id);
    if (!id) continue;
    const npc = NPC_CLUBS.find(c => c.id === id);
    if (seen.has(id) || (npc && !matchesNpc(row, npc))) {
      pool.delete(id);
      seen.add(id);
      continue;
    }
    seen.add(id);
    const currNum = row.currNum ?? row.memberIds?.length ?? (npc?.currNum || (clubScore(row.presidentId) ? 1 : 0));
    if (!npc && (!row.name || !clubScore(currNum))) continue;
    pool.set(id, { ...pool.get(id), ...row, id, currNum });
  }
  return [...pool.values()].map(c => ({
    id:c.id, pic:c.badge || clubBadgeToken(c.id), name:c.name, honor:clubScore(c.honor),
    mergeState:0, clubWorth:c.clubWorth || 0, currNum:c.currNum || 0, maxNum:c.maxNum || MAX_MEMBERS,
  })).sort((a,b) => b.honor - a.honor || a.id - b.id)
    .map((c,i) => ({ ...c, rank:i+1 }));
}

// NPC 公会成员（会长 + 若干成员），单机私服下用来把成员页填满
const NPC_MEMBER_NAMES = ['铁杆球迷', '边路快马', '中场大脑', '后防铁闸', '门线之王', '影子前锋',
  '定位球专家', '替补奇兵', '青训教练', '战术大师', '禁区之狐', '盘带魔術師',
  '跑动机器', '空中霸王', '抢断狂人', '远射炮台', '组织核心', '定海神针'];
// 按 playerId 反查 NPC 公会成员（挑战目标用）：playerId = clubId*100 + i（见 npcMembers）
function findNpcMember(playerId) {
  const id = parseInt(playerId, 10) || 0;
  if (id <= 0) return null;
  for (const club of NPC_CLUBS) {
    const idx = Math.floor(id / 100) === club.id ? (id % 100) : -1;
    if (idx < 0) continue;
    const list = npcMembers(club);
    if (list[idx]) return list[idx];
  }
  return null;
}

// 441ec2bc 的备战与开赛都传成员号。沿用实际开场的强度与种子，不把成员号当排位名次。
async function npcChallengeClub(id) {
  const club = NPC_CLUBS.find(c => c.id === id);
  if (!club) return null;
  const rows = (await db_get('clubs', {})).filter(c => clubScore(c.id) === id);
  return rows.length > 1 || (rows[0] && !matchesNpc(rows[0], club)) ? null : club;
}
async function npcChallengeOpponent(value) {
  const id = clubScore(value);
  const opp = findNpcMember(id);
  if (!opp) return null;
  const club = await npcChallengeClub(Math.floor(id / 100));
  return club && {
    playerId: String(id), kfPlayerId: '', teamName: opp.name, badge: club.badge,
    rank: Math.max(1, Math.min(99, 100 - opp.lv)),
  };
}

function npcMembers(club) {
  const n = Math.max(0, Math.min((club.currNum || 1) - 1, NPC_MEMBER_NAMES.length));
  const out = [];
  for (let i = 0; i < n; i++) {
    const name = NPC_MEMBER_NAMES[i];
    out.push({
      playerId: (club.id * 100) + i,
      name,
      lv: 60 + ((i * 7) % 90),
      vip: i % 6,
      badge: clubBadgeToken(club.id + ':' + i),
      teamWorth: 3000000 + i * 1700000,
      historyHonor: 1000 + i * 350,
      online: i % 3 === 0 ? 1 : 0,
      state: 1,                                   // UnionsMemberState.member
      type: i === 0 ? UNIONS_POS.fuhuizhang : (i < 3 ? UNIONS_POS.guanyuan : UNIONS_POS.putong),
      contributeDiam: 2000 - i * 90,
      joinTime: Date.now() - (i + 1) * 86400000,
      isFriend: false,
    });
  }
  return out;
}

// 挑战次数 / 购买价：见 ../club-shared.js（与 handlers/rank.js 同源，避免两处常量不一致）

function toListItem(club, appliedIds) {
  const full = (club.currNum || 0) >= (club.maxNum || MAX_MEMBERS);
  let state = 0;                                  // 0=可申请 1=已申请 2=已满（客户端 UnionsNoCreateLayer:94-112）
  if (full) state = 2;
  else if (appliedIds.indexOf(club.id) >= 0) state = 1;
  return {
    id: club.id,
    name: club.name,
    badge: club.badge || clubBadgeToken(club.id),
    clubWorth: club.clubWorth || 0,
    currNum: club.currNum || 0,
    maxNum: club.maxNum || MAX_MEMBERS,
    president: club.president || '',
    presidentId: club.presidentId || 0,
    state,
  };
}

function memberEntry(me, club) {
  // UnionsMembers 视图读取的字段（8beeb6d3:131-208）
  return {
    playerId: Number(me.userId) || 0,
    name: me.playerName || me.teamName || ('玩家' + me.userId),
    lv: me.level || 1,
    vip: me.vip || 0,
    badge: require('../badges').playerBadge(me.badge, me.userId || me.playerId || me.name),
    teamWorth: me.teamWorth || 0,
    historyHonor: me.historyHonor || 0,
    online: 1,
    state: 1,                                     // UnionsMemberState.member
    type: me.clubPos || UNIONS_POS.putong,
    contributeDiam: me.clubContribute || 0,
    joinTime: me.clubJoinTime || Date.now(),
    isFriend: false,
  };
}

// ------------------------------------------------------------
// 公会派遣（UnionsDispatch 面板 =「派遣球员」）
//
// 客户端依据：
//   27b5ab94  UnionsDispatchController
//       getInfo       → actions.unionsDispatchPlayerList  = club@getPlayerMemberList（无参数）
//       dispatch(id)  → actions.unionsDispatchPlayer      = club@setPlayerMember,    "memberId=%s"
//       cancelDispatch(id) → actions.unionsDispatchCancel = club@cancelPlayerMember, "memberId=%s"
//       handlerDispatch（:50-63）把选中的置 isSend=true，并把**其它所有** isSend 的清成 false
//       → 客户端语义是「同时只能派遣 1 名球员」
//   81a704bb  UnionsDispatch 单元格（:38-119）逐字段消费：
//       Member_getCommonBust(id, name, pic, quality, teamBadge, zsFlag)
//       Member_getMemberPos(type, specialMember)   ← type: 0=GK 1=DF 2=DM 3=MF 4=FW
//       star / maxStar / numSkillName / skills[] / foot("L"/"R") / isSend / newSend
//       skills[] 每项：{ skillQualityLv, isActivate, lv, pic }
//
// 收益口径（不是计时器）：派遣后计入「公会副本」面板的进度，
//   2bc9a906:49-50 → lang `unions.text.wdfb` =「我的进度：第%s章-第%s关」
//                   lang `unions.text.ghfb` =「公会进度：第%s章-第%s关」
//   （a1a602dd:1979 / 1626；`unions.instance.gk` =「第%s章-第%s关」a1a602dd:1632）
//   所以 power/army/clubPower/clubArmy 是「章/关」，不是战力/兵力，
//   数据源取 club-instance.js 的 club_instance_progress（userId/powerId/armyId/attacked）。
//   客户端派遣面板里没有任何计时/收益/领取控件（showDispatchNum 是空函数 81a704bb:152-154），
//   领取类闭环在「团体挑战 UnionsExtreme」那边，不在派遣面板。
// ------------------------------------------------------------

// club_instance_progress →「第几章-第几关」（powerId=章，armyId=powerId*1000+关）
async function instanceProgressOfUserIds(ids) {
  const set = new Set((ids || []).map(String));
  if (set.size === 0) return { power: 0, army: 0 };
  let maxPower = 0, maxArmyId = 0, found = false;
  // 进度表按 userId 存；单机私服数据量很小，直接全表扫一遍后过滤
  const rows = await db_get('club_instance_progress', {});
  for (const r of rows) {
    if (!set.has(String(r.userId))) continue;
    if (!ordinaryStars(r)) continue;
    const p = parseInt(r.powerId, 10) || 0;
    const a = parseInt(r.armyId, 10) || 0;
    if (!found || p > maxPower || (p === maxPower && a > maxArmyId)) {
      maxPower = p; maxArmyId = a; found = true;
    }
  }
  return { power: maxPower, army: (maxArmyId % 1000) || 0 };
}

// 派遣球员条目（UnionsDispatch 面板 / 公会阵容条目共用底座）
function dispatchMemberEntry(m, opts) {
  const full = buildSignMember(Object.assign({}, m, { userId: m.userId, isSigned: true }));
  return {
    id: full.memberId,
    name: full.name,
    pic: full.pic,
    quality: full.quality || 1,
    type: full.type !== undefined ? full.type : 0,       // 0=GK 1=DF 2=DM 3=MF 4=FW（Member_getMemberPos）
    specialMember: full.specialMember || 0,              // 1=后场 2=前场；无来源 → 0
    star: full.star || 0,
    maxStar: full.maxStar || 30,
    foot: full.foot || 'R',
    teamBadge: full.teamBadge || '',
    zsFlag: full.zsFlag ? 1 : 0,
    numSkillName: full.numSkillName || '',
    skills: (full.skills || []).map(sk => ({
      lv: sk.lv || 1,
      pic: sk.pic || '',
      skillQualityLv: sk.skillQualityLv || 0,
      isActivate: !!sk.isActivate,
    })),
    // 面板差异字段
    isSend: !!(opts && opts.isSend),
    newSend: !!(opts && opts.newSend),
    self: !!(opts && opts.self),
    playerName: (opts && opts.playerName) || '',
  };
}

// 挂牌后不再派遣。空串撤回时仍使用同一份旧卡，编号可能保存为字符串。
async function dispatchTarget(userId, memberId) {
  const rows = (await db_get('members', { userId: String(userId) }))
    .filter(m => String(m.memberId) === String(memberId));
  return rows.length === 1 && !rows[0].marketListing ? rows[0] : null;
}

// 当前被派遣的 memberId（客户端只允许 1 个）
function dispatchedIdOf(player) {
  const v = player && player.clubDispatchMemberId;
  return (v === undefined || v === null) ? 0 : Number(v);
}

// ------------------------------------------------------------
// Handler
// ------------------------------------------------------------

async function handle(action, params, userId, q) {
  if (!action || !action.startsWith('club@')) return null;
  q = q || {};
  if (action === 'club@getClubTechInfo' || action === 'club@increaseTechLv') {
    return require('../club-tech').handleClubTech(action, params, userId, q);
  }
  const player = await getPlayer(userId);
  const myClubId = player.clubId || 0;
  const applied = Array.isArray(player.clubApplied) ? player.clubApplied : [];

  // ---- 未入会：可加入的公会 id 列表 ----
  if (action === 'club@getClubsId') {
    const ids = NPC_CLUBS.filter(c => c.id !== myClubId).map(c => c.id);
    return { state: 1, data: { createClubCost: CREATE_COST, clubId: ids } };
  }

  // ---- 未入会：按 id 取公会详情列表（Actions.lua:1446 `clubIds=%s`，形如 "id,id,..."）----
  if (action === 'club@getClubs') {
    const raw = pick(q, params, ['clubIds'], 0) || '';
    const want = String(raw || '').split(',').map(s => parseInt(s, 10)).filter(n => n > 0);
    let pool = NPC_CLUBS.slice();
    if (want.length > 0) {
      const set = new Set(want);
      pool = pool.filter(c => set.has(c.id));
    }
    const list = pool.filter(c => c.id !== myClubId).map(c => toListItem(c, applied));
    console.log('[CLUB] getClubs want=' + want.length + ' → ' + list.length);
    return { state: 1, data: { clubs: list } };
  }

  // ---- 申请加入（单机私服：没有会长可审批，直接入会）----
  //   Actions.lua:1450-1457  unionsApplyJoin = club@apply, "clubId=%s"；cancelApply 同
  if (action === 'club@apply' || action === 'club@applyJoin') {
    const clubId = clubScore(pick(q, params, ['clubId'], 0));
    if (myClubId) return { state: 0, data: { msg: '你已经加入了公会' } };
    if (applied.indexOf(clubId) >= 0) return { state: 1, data: { state: 1 } };
    const club = await npcChallengeClub(clubId);
    if (!club) return { state: 0, data: { msg: '公会不存在' } };
    if ((club.currNum || 0) >= (club.maxNum || MAX_MEMBERS)) return { state: 0, data: { msg: '该公会人数已满' } };
    await db_update('players', { userId }, {
      clubId,
      clubPos: UNIONS_POS.putong,
      clubJoinTime: Date.now(),
      clubApplied: [],
    });
    console.log('[CLUB] apply join clubId=' + clubId + ' userId=' + userId + '（私服直接入会）');
    return { state: 1, data: { state: 1 } };
  }

  // ---- 取消申请（Actions.lua:1454 `clubId=%s`）----
  if (action === 'club@cancelApply') {
    const clubId = parseInt(pick(q, params, ['clubId'], 0), 10) || 0;
    const next = applied.filter(id => id !== clubId);
    await db_update('players', { userId }, { clubApplied: next });
    return { state: 1, data: { state: 1 } };
  }

  // ---- 创建公会（Actions.lua:1466-1469 `name=%s&idolTeam=%s`）----
  if (action === 'club@creatClub') {
    const name = String(pick(q, params, ['name'], 0) || '').trim();
    const teamId = parseInt(pick(q, params, ['idolTeam'], 1), 10) || 0;
    if (myClubId) return { state: 0, data: { msg: '你已经加入了公会' } };
    if (name.length < 2 || name.length > 8) return { state: 0, data: { msg: '公会名字需要 2~8 个字' } };
    const res = await getPlayerResources(userId);
    const cost = CREATE_COST;
    if ((res.gold || 0) < cost) return { state: 0, data: { msg: '金币不足：创建公会需要 ' + cost } };
    const newId = nextClubId();
    const doc = {
      id: newId,
      name,
      badge: clubBadgeToken('club:' + newId + ':' + name),
      clubWorth: 0,
      currNum: 1,
      maxNum: MAX_MEMBERS,
      president: player.playerName || player.teamName || ('玩家' + userId),
      presidentId: Number(userId) || 0,
      // 新建公会初始荣誉（私服自定：便于立刻体验公会科技，TODO_VERIFY）
      honor: 1000,
      notice: '',
      teamId,
      memberIds: [Number(userId) || 0],
      createTime: Date.now(),
    };
    await db_add('clubs', Object.assign({ _id: String(newId) }, doc));
    await db_update('players', { userId }, {
      clubId: newId,
      clubPos: UNIONS_POS.huizhang,
      clubJoinTime: Date.now(),
      clubApplied: [],
      gold: (res.gold || 0) - cost,
    });
    console.log('[CLUB] create club id=' + newId + ' name=' + name + ' cost=' + cost + ' gold ' + res.gold + '→' + ((res.gold || 0) - cost));
    return { state: 1, data: { state: 1, clubId: newId } };
  }

  // ---- 我的公会主页（UnionsMyUnionsController.getUnionsInfo → actions.unionsInfo）----
  if (action === 'club@getClubInfo') {
    const club = await getMyClub(player);
    if (!club) return { state: 0, data: { msg: '你还没有加入公会' } };
    const me = Object.assign({}, player, { clubPos: player.clubPos, clubJoinTime: player.clubJoinTime });
    // 挑战次数必须是真实剩余次数：客户端 66667e03:60 / 70755db0:104
    //   `if gmgr.user.challengeTimes <= 0 then showTip("unions.tip.cannotfight")`
    // 直接拦住「挑战」入口。以前写死 0 → 公会挑战一场都进不去。
    const challengeTimes = await clubShared.getChallengeTimes(userId);
    const standing = (await clubStandings()).find(c => c.id === Number(club.id));
    if (!standing) return { state: 0, data: { msg: '公会记录不完整，请刷新' } };
    return {
      state: 1,
      data: {
        // UnionsMyUnionsController.handlerInfo 逐字段读取（09a00bf9:16-30）
        notice: club.notice || '',
        teamId: club.teamId || 0,
        name: club.name,
        badge: club.badge || clubBadgeToken(club.id),
        nextApplyCD: 0,
        enemyTeamName: '',
        enemyTeamBadge: clubBadgeToken('enemy:' + club.id),
        challengeTimes,
        challengeCD: 0,
        agentState: 0,
        changeClubNameCost: 0,
        changeNameFreeTimes: 0,
        // UnionsDetailController.handlerInfo:41 `slot0.fightLog = slot1.data.record`
        // 之后 showFightLog → _tableView:setSource(record)（bb327374:142-145），
        // record 缺失就是 setSource(nil) → pairs(nil) 崩。战况条目字段见 bb327374:147-245。
        record: Array.isArray(club.record) ? club.record.slice(-30) : [],
        // UnionsMyUnions.setupUnionsInfo 读取（2d2c8908:124-189）
        honor: String(standing.honor),
        rank: standing.rank,
        dailyReward: 0,
        // 客户端自己拼错了两处：169 行读 rewardCD（大写 D）、175 行读 rewardCd（小写 d），两个都给
        rewardCD: 0,
        rewardCd: 0,
        currNum: club.currNum || 1,
        maxNum: club.maxNum || MAX_MEMBERS,
        president: club.president || '',
        selfPos: player.clubPos || UNIONS_POS.putong,
        selfPosName: '',
        me: memberEntry(me, club),
      },
    };
  }

  // ---- 成员/申请列表（UnionsMemberController.getInfo → actions.unionsMemberInfo = club@getClubMembers）----
  //   客户端 2777137f:47-115 读 agentPresident / presidentLeaveCD / clubMember[] / clubApply[]
  //
  // ---- 「公会阵容」派遣汇总（UnionsInstanceController → actions.unionsPlayerMemberInfo
  //        = club@getClubPlayerMemberList）----
  //   客户端 976b53ec:21-46 读 maxSendMember / currSendMember / honor / power / army /
  //        clubPower / clubArmy / memberList[]；memberList 按 self 分流、按 type 分组
  //   2bc9a906:89-151 逐字段消费：{ self, type, id, name, pic, quality, teamBadge, zsFlag,
  //        playerName, star }
  //
  //   两个端点字段集合不同，但互相兼容（一个返回超集不会让任一侧缺字段），
  //   所以合并到同一个分支处理。
  if (action === 'club@getClubPlayerMemberList' || action === 'club@getClubMembers') {
    const club = await getMyClub(player);
    if (!club) return { state: 0, data: { msg: '你还没有加入公会' } };
    const me = await getPlayer(userId);
    const clubMember = npcMembers(club).concat([memberEntry(Object.assign({}, me, { clubPos: me.clubPos }), club)]);

    // ---- 派遣成员列表 ----
    // memberList = **全公会已派遣的球员**（我的 + 其他成员的），不是我的全部阵容：
    //   2bc9a906:89-108 把 self==true 的挑出来放「派遣球员」横条（unions.title.wdqy），
    //   其余按 type 分到「公会阵容」（unions.title.ghzr）的 5 个位置页签里计数（:111-114）。
    //   没派遣时我的那条不存在（横条留空），NPC 成员的照常显示。
    const dispatchId = dispatchedIdOf(me);
    const memberList = [];
    if (dispatchId > 0) {
      const mine = await dispatchTarget(userId, dispatchId);
      if (mine) {
        memberList.push(dispatchMemberEntry(mine, {
          isSend: true,
          self: true,
          playerName: me.playerName || me.teamName || ('玩家' + userId),
        }));
      }
    }
    // 公会其他成员（NPC）各自派遣的球员：按名次固定取一名，保证「公会阵容」5 个位置页签有内容
    const npcList = npcMembers(club);
    for (let i = 0; i < npcList.length; i++) {
      const npc = npcList[i];
      const tpl = getMemberDB().memberById;
      const keys = tpl ? Object.keys(tpl) : [];
      if (keys.length === 0) break;
      const m = tpl[keys[(i * 7 + 3) % keys.length]];
      if (!m) continue;
      memberList.push(dispatchMemberEntry({
        userId: 'npc_' + npc.playerId,
        memberId: m.memberId, name: m.name, pic: m.pic, quality: m.quality,
        type: m.type, star: Math.max(1, Math.min(30, Math.round((npc.lv || 60) / 4))),
        maxStar: m.maxStar, foot: m.foot, skills: m.skills,
      }, { isSend: true, self: false, playerName: npc.name }));
    }

    // ---- 章/关进度（unions.text.wdfb / unions.text.ghfb 的两个 %s）----
    const myProg = await instanceProgressOfUserIds([userId]);
    const clubProg = await instanceProgressOfUserIds([userId].concat(
      (club.memberIds || []).filter(id => String(id) !== String(userId))));

    return {
      state: 1,
      data: {
        agentPresident: 0,
        presidentLeaveCD: 0,
        clubMember,
        clubApply: [],
        // 派遣：客户端 handlerDispatch（27b5ab94:50-63）语义是「同时只能派遣 1 名」，
        // 所以上限就是 1（maxSendMember/currSendMember 目前只被 976b53ec 存下，
        // 展示用的 showDispatchNum 是空函数 81a704bb:152-154，但数据必须自洽）
        maxSendMember: 1,
        currSendMember: memberList.some(m => m.self) ? 1 : 0,
        honor: club.honor || 0,
        power: myProg.power,
        army: myProg.army,
        clubPower: clubProg.power,
        clubArmy: clubProg.army,
        memberList,
      },
    };
  }

  // ---- 设置公告（Actions.lua:1474-1477 `notice=%s`）----
  if (action === 'club@setNotice') {
    const club = await getMyClub(player);
    if (!club) return { state: 0, data: { msg: '你还没有加入公会' } };
    if ((player.clubPos || 0) < UNIONS_POS.guanyuan) return { state: 0, data: { msg: '只有会长和管理员能改公告' } };
    await db_update('clubs', { id: club.id }, { notice: String(pick(q, params, ['notice'], 0) || '') });
    return { state: 1, data: { state: 1 } };
  }

  // ---- 退出公会 ----
  if (action === 'club@quit') {
    const club = await getMyClub(player);
    if (!club) return { state: 0, data: { msg: '你还没有加入公会' } };
    await db_update('players', { userId }, {
      clubId: 0, clubPos: 0, clubJoinTime: 0,
    });
    const members = (club.memberIds || []).filter(id => String(id) !== String(userId));
    const nextNum = Math.max(0, (club.currNum || 1) - 1);
    await db_update('clubs', { id: club.id }, { memberIds: members, currNum: nextNum });
    console.log('[CLUB] quit clubId=' + club.id + ' userId=' + userId);
    return { state: 1, data: { state: 1 } };
  }

  // ---- 派遣球员面板（UnionsDispatchController.getInfo → actions.unionsDispatchPlayerList）----
  //   Actions.lua:1546-1549 = club@getPlayerMemberList，无参数
  //   返回 data.memberList = **我自己的球员**（含 isSend 标记），客户端自己按
  //   「isSend 优先 + quality 降序」排序（27b5ab94:13-36），服务端不用预排序
  if (action === 'club@getPlayerMemberList') {
    const club = await getMyClub(player);
    if (!club) return { state: 0, data: { msg: '你还没有加入公会' } };
    const me = await getPlayer(userId);
    const dispatchId = dispatchedIdOf(me);
    const rows = (await db_get('members', { userId: String(userId) })).filter(m => m.isSigned !== false);
    const memberList = rows.map(row => dispatchMemberEntry(row, {
      isSend: dispatchId > 0 && Number(row.memberId) === dispatchId,
      newSend: false,
      self: true,
    }));
    return {
      state: 1,
      data: {
        maxSendMember: 1,
        currSendMember: memberList.some(m => m.isSend) ? 1 : 0,
        memberList,
      },
    };
  }

  // ---- 派遣一名球员（Actions.lua:1550-1553 `club@setPlayerMember`, "memberId=%s"）----
  //   客户端 handlerDispatch（27b5ab94:50-63）把新选中的置 isSend=true、其余清成 false
  //   → 服务端同步「只保留这一个」；回调不读返回值
  if (action === 'club@setPlayerMember') {
    const club = await getMyClub(player);
    if (!club) return { state: 0, data: { msg: '你还没有加入公会' } };
    const memberId = parseInt(pick(q, params, ['memberId'], 0), 10) || 0;
    if (memberId <= 0 || !await dispatchTarget(userId, memberId)) return { state: 0, data: { msg: '球员不存在' } };
    await db_update('players', { userId }, { clubDispatchMemberId: memberId });
    console.log('[CLUB] dispatch member user=' + userId + ' memberId=' + memberId);
    return { state: 1, data: { state: 1, currSendMember: 1, maxSendMember: 1 } };
  }

  // ---- 取消派遣（Actions.lua:1554-1557 `club@cancelPlayerMember`, "memberId=%s"）----
  if (action === 'club@cancelPlayerMember') {
    const club = await getMyClub(player);
    if (!club) return { state: 0, data: { msg: '你还没有加入公会' } };
    const memberId = parseInt(pick(q, params, ['memberId'], 0), 10) || 0;
    const me = await getPlayer(userId);
    // 只有当取消的正是当前派遣对象时才清空，避免旧请求把新派遣误清
    if (dispatchedIdOf(me) === memberId) {
      await db_update('players', { userId }, { clubDispatchMemberId: 0 });
    }
    console.log('[CLUB] cancel dispatch user=' + userId + ' memberId=' + memberId);
    return { state: 1, data: { state: 1, currSendMember: 0, maxSendMember: 1 } };
  }

  // ---- 团体挑战（UnionsExtreme 控制器 → actions.clubGetGroupChellengeInfo）----
  //   客户端 setupUI（5abb32ac:36-155）读 open / playerLeftNum / items[] / challengeArmy{leftTimes,state,
  //   process,maxProcess,armyName,powerId,armyId,armyBadge}
  //   开放条件：客户端文案「公会经验达到800时开启」（unions.extreme.openCondition）→ 用公会荣誉判断
  if (action === 'club@getGroupChellengeInfo') {
    const club = await getMyClub(player);
    const honor = club ? (club.honor || 0) : 0;
    const isOpen = honor >= 800;
    // 当前挑战：存在 clubs.extreme 里（club-instance.js 的 getGroupState/setGroupState 维护）
    const gs = (club && club.extreme) ? club.extreme : null;
    let armyName = '';
    let stageRows = [];
    if (gs) {
      stageRows = await db_get('instance_stages', { powerId: gs.powerId || 1, armyId: gs.armyId });
      armyName = (stageRows[0] && stageRows[0].opponentName) || '';
    }
    return {
      state: 1,
      data: {
        open: isOpen,
        // 5abb32ac:75、125–129。空战利品没有可申请或可领的件数，挑战次数另算。
        playerLeftNum: 0,
        cd: false,
        items: [],
        challengeArmy: {
          leftTimes: 3,
          state: gs ? (gs.state || 0) : 0,   // 1=挑战中（成员可打）3=可领取
          process: gs ? (gs.process || 0) : 0,
          maxProcess: gs ? (gs.maxProcess || 1) : 100,
          armyName,
          powerId: gs ? (gs.powerId || 1) : 1,
          armyId: gs ? (gs.armyId || 1001) : 1001,
          armyBadge: clubBadgeToken('army:' + (gs ? (gs.armyId || 1001) : 1001)),
        },
      },
    };
  }

  // ---- 公会副本资源申请（UnionsInstance 的申请页，先回空结构防 pairs(nil)）----
  if (action === 'club@getResource' || action === 'club@getResourceApplyInfo') {
    return { state: 1, data: { resource: [], applyList: [], canApply: false, applyCost: 0 } };
  }

  // ---- 公会挑战：进入比赛（UnionsChallenge.onFightPlayerClick → Prepare → actions.unionsChellengePlayer）----
  //   客户端 handlerEnterMatch（441ec2bc:645）直接 `smgr:changeScene("Match", {matchData = slot1})`，
  //   也就是整个响应当 matchData 用 → 结构必须和 match@enterMatch 一致
  if (action === 'club@chellenge') {
    const flags = [q.bindMatchId, q.param2, params[1]].filter(v => v !== undefined);
    if (flags.some(v => ![0,1,'0','1'].includes(v) || String(v) !== String(flags[0]))) {
      return { state: 0, data: { msg: '请重新进入公会挑战' } };
    }
    const targetId = clubScore(pick(q, params, ['targetId'], 0));
    const opp = await npcChallengeOpponent(targetId);
    if (!opp || [q.targetId, q.param1, params[0]].some(v => v !== undefined && clubScore(v) !== targetId)) return { state: 0, data: { msg: '请重新选择公会对手' } };
    const club = await getMyClub(player);
    if (!club) return { state: 0, data: { msg: '你还没有加入公会' } };
    // 次数限制真实生效：客户端只在 needTip（打别的公会成员）时自己检查
    // （5612cae6:368 `chellengeTimes <= 0 and needTip` → 弹购买框），打自己公会成员不检查。
    // 服务端统一按「每次挑战扣 1 次」记账，没次数就拒，保证不能靠打自己人刷荣誉/红茶。
    const consumed = await clubShared.consumeChallenge(userId);
    if (!consumed.ok) return { state: 0, data: { msg: '没有挑战次数', needBuy: 1 } };
    const oppName = opp.teamName;
    const { buildArenaMatchData } = require('./arena');
    const { resetMS, setMatchContext } = require('../match-engine');
    resetMS(userId);
    const stamp = require('node:crypto').randomInt(1, 2 ** 48);
    const data = await buildArenaMatchData(userId, { ...opp, clubChallenge:true }, false, stamp);
    if (Number(flags[0]) === 1) data.data.bindMatchId = 1;
    setMatchContext(userId, 'clubChallenge').matchId = data.data.matchId;
    // MatchScene 用 formationInfo.type 选结算面板（81242e8f:1439+）：
    // 缺这个字段会落回默认面板（副本样式）。Formation_type.unionschellenge = 7（4e4b2ce3:96）
    if (data && data.data) data.data.formationInfo = { type: 7, targetId: String(targetId) };
    console.log('[CLUB] chellenge by ' + userId + ' → ' + club.name + '/' + oppName +
      '(playerId=' + targetId + ') matchId=' + (data.data && data.data.matchId));
    return data;
  }

  // ---- 公会挑战结果（客户端 actions.unionsChellengeResult → club@updateChellengeResult）----
  //   参数模板：result=%s&targetId=%s&stat=%s&memberScore=%s，其中 result 是 "主:客" 比分字符串
  if (action === 'club@updateChellengeResult') {
    const resultRaw = String(pick(q, params, ['result'], 0) ?? '');
    const targetId = clubScore(pick(q, params, ['targetId'], 1));
    let hostScore = 0, guestScore = 0, isWin = false;
    const m = resultRaw.match(/^(\d+)\s*[:：]\s*(\d+)$/);
    if (m) {
      hostScore = parseInt(m[1], 10);
      guestScore = parseInt(m[2], 10);
      isWin = hostScore > guestScore;
    }
    const { getMS } = require('../match-engine');
    const ms = getMS(userId);
    const targetClub = NPC_CLUBS.find(c => c.id === Math.floor(targetId / 100));
    const club = await getMyClub(player);
    // 荣誉奖励：赢 30 / 输 10（TODO_VERIFY：客户端只显示，没有原值可查）
    const honorGain = isWin ? 30 : 10;
    let honorAfter = club ? (club.honor || 0) : 0;
    if (club) honorAfter = clubScore(club.honor) + honorGain;
    // 红茶：公会挑战（打其他公会成员）是唯一产出途径（用户 2026-10-28 说明），
    // 而公会副本每次挑战要消耗红茶（club-instance.js club@enterArmy 扣 stage.cost）。
    // 赢/输都给，数值素材里查不到 → TODO_VERIFY
    const teaGain = isWin ? 5 : 2; // TODO_VERIFY
    const pRow = (await db_get('players', { userId }))[0] || {};
    const teaBefore = clubScore(pRow.clubTea);
    if ((player.clubId && !club) || (club?.honor != null && String(clubScore(club.honor)) !== String(club.honor)) ||
        (pRow.clubTea != null && String(teaBefore) !== String(pRow.clubTea)) ||
        !Number.isSafeInteger(teaBefore + teaGain) || !Number.isSafeInteger(honorAfter)) {
      return { state: 0, data: { msg: '公会记录异常，请刷新' } };
    }
    if (ms.matchKind === 'clubChallenge') ms.matchKind = null;
    const teaAfter = teaBefore + teaGain;
    await db_update('players', { userId }, { clubTea: teaAfter });

    // ---- 公会战况（club@getClubInfo 的 data.record）----
    //   渲染在 bb327374:147-245 setupFightItem / f5b48732:170-274 同名函数，
    //   type=1（挑战战报）消费字段：type / targetPic / targetId / win / playerType /
    //   targetType / playerScore / targetScore / playerName / targetClub / targetName /
    //   clubHonor / clubHonorChange / protectCD
    //   lang 用的是 unions.msg.win / unions.msg.lose / unions.msg.loseSudi（a1a602dd:570/1456/1928）
    //   playerType/targetType 是 UnionsPosition 枚举（Unions_getPositionName 20b5d989:3194）
    //   protectCD 是「复仇保护 CD」毫秒数；原值查不到，给 0 = 不保护 → TODO_VERIFY
    const oppMember = findNpcMember(targetId);
    // 无公会的用户也会打完挑战回来（club 为 null）：这里必须判空，
    // 否则 `club.record` / `club.name` 直接抛异常（2026-10-31 冒烟抓到的回归）
    const fightLog = (club && Array.isArray(club.record)) ? club.record.slice() : [];
    fightLog.push({
      type: 1,
      targetId,
      targetPic: 0,
      targetClub: targetClub?.name || '',
      targetName: oppMember?.name || '公会对手',
      targetType: (oppMember && oppMember.type) || UNIONS_POS.putong,
      playerName: player.playerName || player.teamName || ('玩家' + userId),
      playerType: player.clubPos || UNIONS_POS.putong,
      playerScore: hostScore,
      targetScore: guestScore,
      win: isWin,
      clubHonor: isWin ? honorGain : 0,
      clubHonorChange: isWin ? honorGain : -honorGain,
      loseExp: 0,
      protectCD: 0, // TODO_VERIFY
      time: Date.now(),
    });
    while (fightLog.length > 30) fightLog.shift();
    if (club) {
      // honor + record 一次写入，避免 upsert 用旧快照把另一项覆盖掉
      const patch = { honor: honorAfter, record: fightLog };
      const _ex = await db_get('clubs', { id: club.id });
      if (_ex[0]) await db_update('clubs', { id: club.id }, patch);
      else await db_upsert('clubs', { id: club.id }, Object.assign({}, club, patch));
    }
    console.log('[CLUB] chellengeResult user=' + userId + ' raw=' + resultRaw + ' win=' + isWin +
      ' target=' + (oppMember?.name || targetId) + ' honor+' + honorGain + ' → ' + honorAfter +
      ' tea+' + teaGain + ' → ' + teaAfter);
    return {
      state: 1,
      data: {
        state: 1,
        win: isWin,
        // MatchResultLayer.setChallengeResult（9199d239:829-841）只读 addHonor → 「挑战奖励 +N」
        addHonor: honorGain,
        honor: honorAfter,
        honorChange: honorGain,
        addTea: teaGain,
        tea: teaAfter,
        star: isWin ? 3 : 0,
        goals: hostScore,
        hostScore,
        guestScore,
        drop: [],
        memberScore: [],
      },
    };
  }

  // ---- 购买公会挑战次数（客户端 actions.unionsChellengeBuy → club@buyChallengeTimes，无参数）----
  //   价格必须和 rank@getClubRank 下发的 buyCost 一致（客户端 5612cae6:369 用 buyCost 弹窗），
  //   所以走 club-shared 的同一个常量；回调只读 data.currTimes（5612cae6:357）当新的剩余次数。
  if (action === 'club@buyChallengeTimes') {
    const res = await getPlayerResources(userId);
    const cost = clubShared.CHALLENGE_BUY_COST;
    if ((res.diam || 0) < cost) return { state: 0, data: { msg: '钻石不足：购买挑战次数需要 ' + cost } };
    await db_update('players', { userId }, { diam: (res.diam || 0) - cost });
    const currTimes = await clubShared.buyChallenge(userId);
    console.log('[CLUB] buyChallengeTimes user=' + userId + ' cost=' + cost + ' diam→' + ((res.diam || 0) - cost) +
      ' left=' + currTimes);
    return { state: 1, data: { state: 1, currTimes, diam: (res.diam || 0) - cost } };
  }

  // 注意：公会副本（club@startClubPower/getClubPowerInfo/getClubArmyInfo/enterArmy/updateFightResult/batchFight）
  // 与团体挑战（club@getGroupPowerInfo / getGroupArmyInfo / enterGroupArmy / updateGroupFightResult ...）
  // 由 handlers/club-instance.js 实现，且它在 route.js 里注册在本文件之前 —— 这里不要重复实现。

  // ---- 领公会日常奖励（UnionsMyUnions 的"领茶"，只走动画，不发奖）----
  if (action === 'club@getDailyReward') {
    return { state: 1, data: { state: 1 } };
  }

  // ---- 挑战页：某个公会的成员列表（UnionsChallengeController.getPlayerInUnions → actions.unionsPlayerInUnions）----
  //   客户端 setupPlayerItem（5612cae6:243）读 vip/lv/name/teamWorth/getHonor/getClubHonor/getZan/playerId/protectCD
  if (action === 'club@getChellengeClubInfo') {
    const clubId = clubScore(pick(q, params, ['clubId'], 0));
    const club = await npcChallengeClub(clubId);
    if (!club) return { state: 0, data: { msg: '该公会暂无可挑战的模拟队伍' } };
    const list = npcMembers(Object.assign({}, club, { currNum: Math.max(2, club.currNum || 6) })).map(m => ({
      playerId: m.playerId,
      name: m.name,
      lv: m.lv,
      vip: m.vip,
      teamWorth: m.teamWorth,
      getHonor: m.historyHonor,
      getClubHonor: Math.round((club.clubWorth || 0) / 1000),
      getZan: m.contributeDiam,
      protectCD: 0,
    }));
    return { state: 1, data: { id: clubId, clubMember: list } };
  }

  // ---- 设置偶像球队 / 队徽 ----
  if (action === 'club@setIdolTeam' || action === 'club@setPlayerTeam') {
    return { state: 1, data: { state: 1 } };
  }

  return null;  // 其余 club@ 端点交给 stubs.js 兜底（会打 [STUB]）
}

// 公会 id 生成：9000001 起，避开 NPC 的 8000001~8000008
function nextClubId() {
  return 9000001 + Math.floor(Math.random() * 900000);
}

module.exports = { handle, clubStandings, npcChallengeOpponent, NPC_CLUBS, CREATE_COST, getMyClub, UNIONS_POS };
