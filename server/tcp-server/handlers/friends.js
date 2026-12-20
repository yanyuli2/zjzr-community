'use strict';
const { isHallKing } = require('../hall-roster');
// ============================================================
// friends@ — 好友系统（本地账号双向确认与 NPC 陪练）
//
// 客户端契约（decompiled_1apk/hash）：
//   984bc1d5…lua  FriendController：getList→{currNum,maxNum,friends}，
//                 simpleFriendList→{friends:[friendId…]}，search→showSearchResult(data)，
//                 praiseFriend→{energy}，oneKeyPraise→{reward}，getRentInfo→{cost,costType}+列表
//   1cb907c9…lua  通讯录单元格 setupFriendItem 读：
//                 playerName / playerLv / vip / badge / clubBadge(可选) / friendId / online / leftHour / spells
//   b1d1f145…lua  朋友圈 showCircleInfo 读 data.friend[]，每项 {friendId,teamName,dynamic,praise,hasPraise,badge}
//                 自己那条读 data 顶层 {teamName,dynamic,praise,energyReward}
//   d4caabe7…lua  租借页 showRentInfo 读顶层 leftRentPos / friendRent[] / playerRent[]
//   ac72d5e0…lua  申请列表读 data.applys[]
// ============================================================
const db = require('../db');
const { db_get } = db;

const MAX_FRIENDS = 50;
const PRAISE_ENERGY = 2;          // 每次点赞给 2 点好友体力（客户端按 data.energy 显示）

// NPC 好友名（用真实感的经理昵称；spells 用于客户端首字母排序）
const NPC_POOL = [
  { name: '绿茵教头', spells: 'LYJT', lv: 78, vip: 6 },
  { name: '战术大师', spells: 'ZSSD', lv: 64, vip: 3 },
  { name: '银河战舰', spells: 'YHZJ', lv: 91, vip: 8 },
  { name: '铁血防线', spells: 'TXFX', lv: 55, vip: 2 },
  { name: '冠军教父', spells: 'GJJF', lv: 83, vip: 5 },
  { name: '诺坎普之王', spells: 'NKPZW', lv: 72, vip: 4 },
  { name: '伯纳乌之光', spells: 'BNWZG', lv: 88, vip: 7 },
  { name: '梅阿查传奇', spells: 'MACQ', lv: 47, vip: 1 },
  { name: '红魔统帅', spells: 'HMTL', lv: 69, vip: 3 },
  { name: '安菲尔德夜', spells: 'AFEDY', lv: 76, vip: 5 },
  { name: '蓝月亮', spells: 'LYL', lv: 58, vip: 2 },
  { name: '白百合骑士', spells: 'BBHQS', lv: 41, vip: 0 },
  { name: '南美猎豹', spells: 'NMLB', lv: 66, vip: 4 },
  { name: '非洲雄鹰', spells: 'FZXY', lv: 52, vip: 1 },
  { name: '亚洲之光', spells: 'YZZG', lv: 38, vip: 0 },
  { name: '德甲霸主', spells: 'DJBZ', lv: 85, vip: 6 },
  { name: '意甲老炮', spells: 'YJLP', lv: 61, vip: 3 },
  { name: '法甲旋风', spells: 'FJXF', lv: 44, vip: 1 },
  { name: '英超铁卫', spells: 'YCTW', lv: 70, vip: 4 },
  { name: '西甲狂人', spells: 'XJKR', lv: 74, vip: 5 },
];

function hashSeed(userId) {
  let h = 0;
  const s = String(userId || '0');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

// 基础好友：按 userId 稳定生成 10 名（不同账号好友不同）
function baseFriends(userId) {
  const seed = hashSeed(userId);
  const list = [];
  for (let i = 0; i < 10; i++) {
    const idx = (seed + i * 7) % NPC_POOL.length;
    const tpl = NPC_POOL[idx];
    list.push({
      friendId: 900000 + idx,           // 同一 NPC 在不同账号下 id 一致
      playerName: tpl.name,
      spells: tpl.spells,
      playerLv: tpl.lv,
      vip: tpl.vip,
      badge: String((idx % 20) + 1),
      clubBadge: null,
      online: i % 3 === 0,
      leftHour: i % 3 === 0 ? 0 : (i * 7) % 200,
      friendState: 1,
    });
  }
  return list;
}

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

// 外租关系只记在原卡持有者一方，接收方从有效好友关系投影，不复制球员到 members。
// 旧 rentList 是过去的租入单，不能作为本次外租、技能点或删除球员的凭据。
const RENT_MS = 8 * 60 * 60 * 1000;
const ORDERS = [1, 2]; // 两版 Friend_lease_self、Friend_lease_item 各两个按钮
const ok = (data = {}) => ({ state: 1, data: { state: 1, ...data } });
const fail = msg => ({ state: 0, data: { msg } });

function uint(value) {
  const n = typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

// 允许命名、paramN、数组，冲突或格式错误一律拒绝。
function arg(q, params, name, index) {
  const values = [q[name], q['param' + (index + 1)], params[index]].filter(v => v !== undefined);
  const first = uint(values[0]);
  return first && values.every(v => uint(v) === first) ? first : 0;
}

function npc(id) {
  const i = id - 900000, t = NPC_POOL[i];
  return t && { friendId: id, playerName: t.name, spells: t.spells, playerLv: t.lv, vip: t.vip,
    badge: String(i + 1), clubBadge: null, online: i % 2 === 0, leftHour: i % 2 === 0 ? 0 : 5, friendState: 1 };
}

function localFriend(p) {
  return { friendId: uint(p.userId), playerName: p.name || '本地球队', spells: '',
    playerLv: uint(p.level) || 1, vip: uint(p.vip) || 0, badge: String(p.badge || '1'),
    clubBadge: p.clubBadge || null, online: false, leftHour: 0, friendState: 1 };
}

const has = (arr, id) => Array.isArray(arr) && arr.some(v => uint(v) === id);
const without = (arr, id) => arr.filter(v => uint(v) !== id);
const byFriend = (list, id) => list.find(f => f.friendId === id);

function uniqueRows(rows) {
  const map = new Map();
  for (const row of rows) {
    const id = uint(row.userId);
    if (id) map.set(id, map.has(id) || row.userId !== String(id) ? null : row);
  }
  return map;
}

// 老 added 只用于 NPC。真人双方必须由 accept 写入 localFriends，避免把旧单向记录升级成授权。
async function directory() {
  const players = uniqueRows(await db_get('players'));
  const states = uniqueRows(await db_get('friend_state'));
  const local = id => !npc(id) && players.get(id);
  const bot = id => !players.has(id) && npc(id);
  const state = id => states.get(id) || {};
  const mutual = (id, other) => id !== other && local(id) && local(other) &&
    has(state(id).localFriends, other) && has(state(other).localFriends, id);
  function list(id) {
    const s = state(id);
    const friends = baseFriends(id).filter(f => f.friendId !== id && bot(f.friendId) &&
      (!has(s.removed, f.friendId) || has(s.added, f.friendId)));
    for (const other of new Set((Array.isArray(s.added) ? s.added : []).map(uint))) {
      if (other !== id && bot(other) && !byFriend(friends, other)) friends.push(bot(other));
    }
    for (const other of new Set((Array.isArray(s.localFriends) ? s.localFriends : []).map(uint))) {
      if (mutual(id, other)) friends.push(localFriend(local(other)));
    }
    return friends;
  }
  function valid(id) {
    if (!local(id) || states.get(id) === null) return false;
    const s = state(id);
    return ['added', 'removed', 'localFriends', 'friendRequests'].every(k =>
      s[k] === undefined || (Array.isArray(s[k]) && s[k].every(v => uint(v) > 0)));
  }
  function applies(id) {
    return valid(id) ? [...new Set((state(id).friendRequests || []).map(uint))]
      .filter(other => other !== id && valid(other) && !mutual(id, other)).map(other => localFriend(local(other))) : [];
  }
  return { local, bot, valid, list, mutual, state, states, players, applies };
}

async function hasFriendApply(userId) {
  return (await directory()).applies(uint(userId)).length > 0;
}

async function friendList(userId) {
  return (await directory()).list(uint(userId));
}

async function patch(id, fields) {
  const saved = await db.db_upsert('friend_state', { userId: String(id) }, fields);
  if (!saved) throw new Error('保存好友记录失败');
}

function rentRows(s) {
  if (s.rentOut === undefined) return [];
  if (!Array.isArray(s.rentOut)) return null;
  const cards = new Set(), slots = new Set();
  for (const row of s.rentOut) {
    if (!row || !ORDERS.includes(row.order) || !Number.isSafeInteger(row.memberId) || row.memberId <= 0 ||
        !Number.isSafeInteger(row.targetId) || row.targetId <= 0 || typeof row.docId !== 'string' || !row.docId ||
        typeof row.npc !== 'boolean' || typeof row.name !== 'string' ||
        !Number.isSafeInteger(row.start) || row.start <= 0 || !Number.isSafeInteger(row.start + RENT_MS)) return null;
    const slot = row.targetId + ':' + row.order;
    if (cards.has(row.memberId) || slots.has(slot)) return null;
    slots.add(slot);
    cards.add(row.memberId);
  }
  return s.rentOut;
}

function occupied(net, id, other, now) {
  const holds = (from, to) => {
    const out = rentRows(net.state(from));
    return !out || out.some(r => r.targetId === to && r.start + RENT_MS > now);
  };
  return holds(id, other) || (!net.bot(other) && holds(other, id));
}

async function changeFriend(action, id, other, net) {
  const s = net.state(id);
  if (!net.valid(id) || !other || other === id || !(net.bot(other) || net.valid(other))) return fail('好友不存在');
  const list = net.list(id), current = byFriend(list, other);
  const peer = net.state(other);
  const local = !net.bot(other);
  if (action === 'friends@delFriend') {
    if (!current) return fail('未找到这位好友');
    if (occupied(net, id, other, Date.now())) return fail('有球员正在租借，请先归还');
    if (local) {
      await patch(id, { localFriends: without(s.localFriends, other) });
      await patch(other, { localFriends: without(peer.localFriends, id) });
    } else {
      await patch(id, { added: without(s.added || [], other), removed: [...without(s.removed || [], other), other] });
    }
    return ok();
  }
  if (current || (local && (has(s.localFriends, other) || has(peer.localFriends, id)))) return fail('请刷新好友列表');
  if (action === 'friends@addFriend') {
    if (list.length >= MAX_FRIENDS) return fail('好友已满');
    if (!local) {
      await patch(id, { added: [...(s.added || []), other], removed: without(s.removed || [], other) });
      await require('../task-status').recordGoal(String(id), 22);
    } else {
      if (has(s.friendRequests, other)) return fail('对方已申请，请在申请列表处理');
      if (net.list(other).length >= MAX_FRIENDS) return fail('对方好友已满');
      if (!has(peer.friendRequests, id)) await patch(other, { friendRequests: [...(peer.friendRequests || []), id] });
    }
    return ok();
  }
  if (!local || !has(s.friendRequests, other)) return fail('未找到好友申请');
  const friendRequests = without(s.friendRequests, other);
  if (action === 'friends@refuse') {
    await patch(id, { friendRequests });
    return ok();
  }
  if (list.length >= MAX_FRIENDS || net.list(other).length >= MAX_FRIENDS) return fail('好友已满');
  await patch(id, { friendRequests, localFriends: [...(s.localFriends || []), other] });
  await patch(other, { friendRequests: without(peer.friendRequests || [], id), localFriends: [...(peer.localFriends || []), id] });
  for (const uid of [String(id), String(other)]) await require('../task-status').recordGoal(uid, 22);
  return ok();
}

function canLend(m) {
  const off = v => [undefined, null, false, 0, '0'].includes(v);
  return m && uint(m.memberId) && !isHallKing(m.memberId) && [undefined, true, 1, '1'].includes(m.isSigned) &&
    off(m.rented) && off(m.isRent) && off(m.saleState) && m.marketListing == null;
}

function points(m) {
  return uint(m.skillPoint ?? m.star ?? 0);
}

async function cards(id) {
  const map = new Map();
  for (const m of await db_get('members', { userId: String(id) })) {
    const mid = uint(m.memberId);
    if (mid) map.set(mid, map.has(mid) ? null : m);
  }
  return map;
}

function brief(m) {
  const id = uint(m.memberId);
  return {
    id, memberId: id, name: m.name || '球员', pic: m.pic || 'unknown', quality: uint(m.quality) || 1,
    star: uint(m.star) || 0, type: uint(m.type) || 0, position: m.position || 'CM',
    zsFlag: uint(m.zsFlag) || 0, ability: uint(m.ability) || 0, teamBadge: '',
  };
}

// 必须在 routeAction 的结算事务内执行。按文档号核原卡，只写当前剩余技能点，不能覆盖新的技能/等级。
// 已到期但原卡记录有歧义时保留凭据待核，不转给同编号的新卡，不视为可上场。
async function settleRent(userId, now = Date.now()) {
  const id = uint(userId);
  if (!id || npc(id) || (await db_get('players', { userId: String(id) })).length !== 1) return;
  const rows = await db_get('friend_state', { userId: String(id) });
  if (rows.length !== 1) return;
  const s = rows[0], out = rentRows(s);
  if (!out || !out.some(r => now >= r.start + RENT_MS) ||
      (s.rentHistory !== undefined && !Array.isArray(s.rentHistory))) return;
  const mine = await cards(id), keep = [], history = [...(s.rentHistory || [])];
  for (const r of out) {
    const m = mine.get(r.memberId);
    const p = m && points(m);
    if (now < r.start + RENT_MS || !canLend(m) || m._id !== r.docId || p == null || p >= Number.MAX_SAFE_INTEGER) {
      keep.push(r);
      continue;
    }
    const changed = await db.db_update('members', { userId: String(id), _id: r.docId, memberId: m.memberId }, { skillPoint: p + 1 });
    if (!changed) throw new Error('租借球员记录已变更');
    history.unshift({ ...brief(m), memberName: m.name || '球员', friendName: r.name, param: 'rentPoint:1' });
  }
  if (keep.length !== out.length) await patch(id, { rentOut: keep, rentHistory: history.slice(0, 20) });
}

// 真人接收槽由所有外租方共同占用。NPC 是各自单机账号的陪练，互不占对方的槽。
function incoming(net, target, viewer, now) {
  const result = [];
  for (const [owner, s] of net.states) {
    const bot = Boolean(net.bot(target));
    if (!s || !net.valid(owner) || (bot ? owner !== viewer : !net.mutual(owner, target))) continue;
    for (const row of rentRows(s) || []) {
      if (row.npc === bot && row.targetId === target && row.start <= now && now < row.start + RENT_MS)
        result.push({ owner, row });
    }
  }
  return result;
}

// 仅极限挑战读取。返回独立成员副本供 buildMatchMember 组装，不能拿来写 members 或永久阵型。
async function getRentHelpers(userId) {
  const target = uint(userId), net = await directory();
  if (!net.valid(target)) return [];
  const helpers = [], mine = await cards(target);
  const leases = incoming(net, target, target, Date.now());
  for (const { owner, row } of leases) {
    if (mine.has(row.memberId) ||
        leases.some(l => l.row !== row && (l.row.order === row.order || l.row.memberId === row.memberId))) continue;
    const m = (await cards(owner)).get(row.memberId);
    if (!canLend(m) || m._id !== row.docId) continue;
    const [copy] = require('../game-data').withLegendSkills([structuredClone(m)], net.local(owner)?.legendEquips);
    delete copy._id;
    delete copy.userId;
    helpers.push({ ...copy, id: row.memberId, memberId: row.memberId, helpMember: true, isRent: true });
  }
  return helpers;
}

// 新客户端按租单确认取消。旧记录只在读取时构造标记，不改卡片。
const rentKey = (owner,row) => row.rentKey || [owner,row.memberId,row.start].join('-');
async function rentInfo(net, id, now, leftRentPos) {
  const mine = await cards(id);
  const friendRent = net.list(id).map(f => {
    const leased = incoming(net, f.friendId, id, now);
    const rentList = ORDERS.map(order => {
      const slots = leased.filter(l => l.row.order === order);
      if (!slots.length) return { order, state: 0 };
      const { owner, row } = slots[0];
      const m = mine.get(row.memberId);
      if (slots.length !== 1 || owner !== id || m?._id !== row.docId) return { order, state: 1 };
      return { order, state: 2, cd: row.start + RENT_MS - now, rentKey: rentKey(owner,row), ...brief(m) };
    });
    return { ...f, rentList };
  });
  const leases = incoming(net, id, id, now), playerRent = [];
  for (const order of ORDERS) {
    const slots = leases.filter(l => l.row.order === order);
    const { owner, row } = slots[0] || {};
    const m = row && (await cards(owner)).get(row.memberId);
    if (slots.length !== 1 || !m || m._id !== row.docId) {
      playerRent.push({ order, empty: true });
      continue;
    }
    const f = localFriend(net.local(owner));
    playerRent.push({ order, empty: false, friendId: owner, friendName: f.playerName,
      badge: f.badge, cd: row.start + RENT_MS - now, rentKey: rentKey(owner,row), ...brief(m) });
  }
  return ok({ leftRentPos, friendRent, playerRent, cost: 0, costType: 2, recentRent: net.state(id).rentHistory || [] });
}

async function rentAction(action, params, userId, q) {
  const id = uint(userId), now = Date.now();
  if (!id) return fail('球队不存在');
  await settleRent(userId, now);
  const net = await directory();
  if (!net.valid(id)) return fail('请核对球队记录');
  const s = net.state(id);
  const out = rentRows(s), limit = uint(s.rentPos === undefined ? 3 : s.rentPos);
  if (!out || limit == null || (s.rentHistory !== undefined && !Array.isArray(s.rentHistory))) return fail('请核对租借记录');
  const leftRentPos = Math.max(0, limit - out.length);
  if (action === 'friends@getRentInfo') return rentInfo(net, id, now, leftRentPos);
  if (action === 'friends@getRecentRentDynamic') return ok({ recentRent: s.rentHistory || [] });
  if (action === 'friends@addRentNum') {
    if (limit >= Number.MAX_SAFE_INTEGER) return fail('请核对租借名额');
    await patch(id, { rentPos: limit + 1 });
    return ok({ leftRentPos: Math.max(0, limit + 1 - out.length), cost: 0, costType: 2 });
  }
  if (action === 'friends@cancelRent') {
    const target = arg(q, params, 'targetId', 0), order = arg(q, params, 'order', 1);
    if (!target || !ORDERS.includes(order)) return fail('租借位无效');
    const slots = incoming(net, target, id, now).filter(l => l.row.order === order);
    if (slots.length !== 1 || (id !== target && slots[0].owner !== id)) return fail('请刷新租借列表');
    const { owner, row } = slots[0];
    for (const supplied of [q.rentKey,q.param3,params[2]]) {
      if (supplied !== undefined && supplied !== rentKey(owner,row)) return fail('租借位已变化，请刷新');
    }
    await patch(owner, { rentOut: net.state(owner).rentOut.filter(v => v !== row) });
    return ok({ leftRentPos: owner === id ? Math.max(0, limit - out.length + 1) : leftRentPos });
  }
  const mine = await cards(id);
  function candidate(m) {
    return canLend(m) && points(m) != null && points(m) < Number.MAX_SAFE_INTEGER &&
      !out.some(r => r.memberId === uint(m.memberId));
  }
  // 984bc1d5 只在选择球员后才发送目标好友与位置。
  if (action === 'friends@getRentList') return ok({ rentMember: [...mine.values()].filter(candidate).map(brief) });
  const order = arg(q, params, 'order', 0), target = arg(q, params, 'friendId', 1), memberId = arg(q, params, 'memberId', 2);
  if (!ORDERS.includes(order)) return fail('租借位无效');
  const f = byFriend(net.list(id), target);
  if (!f || (!net.bot(target) && !net.valid(target))) return fail('请先添加这位好友');
  if (!leftRentPos) return fail('没有可用的租借位');
  const m = mine.get(memberId);
  if (!candidate(m)) return fail('请选择本人可外租的球员');
  const occupiedSlots = incoming(net, target, id, now);
  if (occupiedSlots.some(l => l.row.order === order)) return fail('该租借位已有球员');
  if (!net.bot(target) && ((await cards(target)).has(memberId) || occupiedSlots.some(l => l.row.memberId === memberId)))
    return fail('好友已有同号球员');
  const row = { rentKey: require("node:crypto").randomUUID(), order, memberId, docId: m._id, targetId: target, npc: Boolean(net.bot(target)), name: f.playerName, start: now };
  await patch(id, { rentOut: [...out, row] });
  return ok({ leftRentPos: leftRentPos - 1 });
}

// energy 是本人主动点赞时已结算的旧回执。只有收到的赞才进入 pendingPraiseEnergy。
// 累计赞数、未领取的余额和领取版本不随每日可赞名单重置。
function praiseInbox({ receivedPraiseCount = 0, pendingPraiseEnergy = 0, praiseVersion = 0 }) {
  const count = uint(receivedPraiseCount), pending = uint(pendingPraiseEnergy), version = uint(praiseVersion);
  if (count === null || pending === null || version === null ||
      count > version || Math.ceil(pending / PRAISE_ENERGY) > count) return null;
  return { receivedPraiseCount: count, pendingPraiseEnergy: pending, praiseVersion: version };
}

async function getState(userId) {
  const rows = await db_get('friend_state', { userId });
  if (rows.length > 1) return null;
  const st = structuredClone(rows[0] || {});
  const inbox = praiseInbox(st);
  if (!inbox) return null;
  const date = today();
  if (st.energyDate !== date) { st.energyDate = date; st.praised = {}; }
  st.praised ??= {};
  st.energy = uint(st.energy ?? 0);
  if (typeof st.praised !== 'object' || Array.isArray(st.praised) || st.energy === null) return null;
  return { ...st, ...inbox };
}

const hasReward = st => st?.energy > 0 || st?.pendingPraiseEnergy > 0;

async function hasPraiseEnergy(userId) {
  return hasReward(await getState(userId));
}

function praiseSummary(st) {
  return { receiptEnergy: st.energy, pendingPraiseEnergy: st.pendingPraiseEnergy, praiseVersion: st.praiseVersion,
    update: { friends: { hasEnergyReward: hasReward(st) } } };
}

async function saveState(userId, { praised, energy, energyDate, pendingPraiseEnergy, praiseVersion }) {
  await patch(userId, { praised, energy, energyDate, pendingPraiseEnergy, praiseVersion });
}

async function saveEnergy(userId, p, gain) {
  if (!await db.db_update('players', { userId }, { energy: p.energy + gain, energyUpdatedAt: p.energyUpdatedAt }))
    throw new Error('保存好友体力失败');
}

async function praise(userId, target) {
  const id = uint(userId), net = await directory();
  const st = await getState(userId);
  if (!st || !net.valid(id)) return fail('请核对好友记录');
  const list = net.list(id).filter(f => net.bot(f.friendId) || net.valid(f.friendId));
  const single = target !== undefined;
  if (single && !byFriend(list, target)) return fail('请刷新好友列表');
  const fresh = list.filter(f => (!single || f.friendId === target) && !st.praised[f.friendId]);
  if (single && !fresh.length) return fail('今天已经赞过这位好友了');
  const gained = fresh.length * PRAISE_ENERGY;
  if (gained) {
    const p = require('./player-ext').energyBalance(net.local(id), Date.now());
    if (!p || !Number.isSafeInteger(st.energy + gained) || !Number.isSafeInteger(st.praiseVersion + 2))
      return fail('请核对体力记录');

    // settlement 已将整个 friends@ 请求包在同一事务内。先验完全部真人，再逐个只写收赞字段。
    const recipients = [];
    for (const { friendId } of fresh) {
      if (net.bot(friendId)) continue;
      const inbox = praiseInbox(net.state(friendId));
      if (!net.mutual(id, friendId) || !inbox || !Number.isSafeInteger(inbox.praiseVersion + 2) ||
          !Number.isSafeInteger(inbox.pendingPraiseEnergy + PRAISE_ENERGY)) return fail('请核对好友记录');
      inbox.receivedPraiseCount++;
      inbox.pendingPraiseEnergy += PRAISE_ENERGY;
      inbox.praiseVersion++;
      recipients.push([friendId, inbox]);
    }
    for (const f of fresh) st.praised[f.friendId] = st.energyDate;
    st.energy += gained;
    st.praiseVersion++;
    await saveEnergy(userId, p, Math.min(gained, Math.max(0, p.maxEnergy - p.energy)));
    await saveState(userId, st);
    for (const [friendId, inbox] of recipients) await patch(friendId, inbox);
  }
  // b1d1f145 和 7a1b24d6 逐条拼接数字，保持主动点赞兼容。
  return { state: 1, data: { energy: gained, ...praiseSummary(st),
    ...(!single ? { reward: fresh.map(() => PRAISE_ENERGY), count: fresh.length } : {}) } };
}

async function claimPraise(userId, q, params) {
  const st = await getState(userId), id = uint(userId), net = await directory();
  if (!st || !net.valid(id)) return fail('请核对好友记录');
  // 原客户端无参数。传了版本的请求不能领取后来新增或剩余的金额。
  const versions = [q.praiseVersion, q.param1, params[0]];
  if (versions.some(v => v !== undefined && uint(v) !== st.praiseVersion)) return fail('请刷新朋友圈再领取');
  const receiptEnergy = st.energy, pending = st.pendingPraiseEnergy;
  if ((receiptEnergy || pending) && !Number.isSafeInteger(st.praiseVersion + 1)) return fail('请核对好友记录');
  let claimedEnergy = 0;
  if (pending > 0) {
    const p = require('./player-ext').energyBalance(net.local(id), Date.now());
    if (!p) return fail('请核对体力记录');
    claimedEnergy = Math.min(pending, Math.max(0, p.maxEnergy - p.energy));
    if (pending > claimedEnergy && (claimedEnergy || receiptEnergy) && !Number.isSafeInteger(st.praiseVersion + 2))
      return fail('请核对好友记录');
    if (claimedEnergy || p.energy !== Number(net.local(id).energy)) {
      await saveEnergy(userId, p, claimedEnergy);
    }
  }
  if (receiptEnergy || claimedEnergy) {
    st.energy = 0;
    st.pendingPraiseEnergy -= claimedEnergy;
    st.praiseVersion++;
    await saveState(userId, st);
  }
  return { state: 1, data: { ...praiseSummary(st), receiptEnergy, claimedEnergy,
    energy: pending > 0 ? claimedEnergy : receiptEnergy } };
}

async function handle(action, params, userId, q) {
  q = q || {};
  params = params || [];

  // 非好友端点交给其它 handler
  if (typeof action !== 'string' || action.indexOf('friends@') !== 0) return null;

  // ---- 好友列表 ----
  if (action === 'friends@getList') {
    const friends = await friendList(userId);
    return { state: 1, data: { currNum: friends.length, maxNum: MAX_FRIENDS, friends } };
  }

  // ---- 好友 id 简表（isFriend 判定用）----
  if (action === 'friends@simpleFriendList') {
    const friends = await friendList(userId);
    return { state: 1, data: { friends: friends.map(f => f.friendId) } };
  }

  // ---- 搜索 / 推荐 ----
  if (action === 'friends@search') {
    const keyword = String(q.key ?? q.param1 ?? q.playerName ?? q.name ?? params[0] ?? '').trim();
    const id = uint(userId), net = await directory();
    const pool = [...net.players.keys()].filter(other => other !== id && net.valid(other)).map(other => localFriend(net.local(other)));
    for (let i = 0; i < NPC_POOL.length; i++) {
      const f = net.bot(900000 + i);
      if (f && f.friendId !== id) pool.push(f);
    }
    const have = new Set(net.list(id).map(f => f.friendId));
    const target = keyword && (byFriend(pool, uint(keyword)) || pool.find(f => f.playerName === keyword) ||
      pool.find(f => f.playerName.includes(keyword) || f.spells.includes(keyword.toUpperCase())));
    return { state: 1, data: { target: target || null, recomendList: pool.filter(f => !have.has(f.friendId)).slice(0, 3) } };
  }

  if (action === 'friends@addFriend' || action === 'friends@delFriend' ||
      action === 'friends@accept' || action === 'friends@refuse') {
    return changeFriend(action, uint(userId), arg(q, params, 'friendId', 0), await directory());
  }
  if (action === 'friends@getApplyedList') return ok({ applys: (await directory()).applies(uint(userId)) });

  // 不用真人的离线占位值决定删好友。占用中的 NPC 也不能被批量清理。
  if (action === 'friends@clearFriend') {
    const id = uint(userId), net = await directory(), now = Date.now();
    if (!net.valid(id)) return fail('请核对球队记录');
    const s = net.state(id);
    const off = new Set(net.list(id).filter(f => net.bot(f.friendId) && !f.online &&
      !occupied(net, id, f.friendId, now)).map(f => f.friendId));
    if (off.size) await patch(id, {
      added: (s.added || []).filter(v => !off.has(uint(v))),
      removed: [...new Set([...(s.removed || []), ...off])],
    });
    const friends = await friendList(userId);
    return ok({ currNum: friends.length, maxNum: MAX_FRIENDS, friends });
  }

  // ---- 黑名单 ----
  if (action === 'friends@getBlackList') return { state: 1, data: { blackList: [] } };
  if (action === 'friends@blackPlayer') return { state: 1, data: { state: 1 } };
  if (action === 'friends@recoverBlack') return { state: 1, data: { state: 1 } };

  if (action === 'friends@praiseFriend') return praise(userId, arg(q, params, 'friendId', 0));
  if (action === 'friends@oneKeyPraise') return praise(userId);

  if (action === 'friends@getPraiseEnergy') return claimPraise(userId, q, params);

  // ---- 朋友圈 ----
  if (action === 'friends@getFriendsCircleInfo') {
    const st = await getState(userId);
    if (!st) return fail('请核对好友记录');
    const id = uint(userId), net = await directory();
    const friends = net.list(id);
    const p = net.local(id) || {};
    const dynamics = [
      '今天又赢了一场，冲击联赛第一！',
      '刚抽到一张神话球员卡，运气爆棚',
      '新阵型磨合中，欢迎来交流',
      '点球大战赢了，心脏受不了',
      '求好友点赞，一起涨体力',
    ];
    const list = friends.map((f, i) => ({
      friendId: f.friendId,
      teamName: f.playerName,
      dynamic: dynamics[i % dynamics.length],
      praise: net.bot(f.friendId) ? f.friendId % 97 + (st.praised[f.friendId] ? 1 : 0)
        : (praiseInbox(net.state(f.friendId))?.receivedPraiseCount ?? 0),
      hasPraise: !!st.praised[String(f.friendId)],
      badge: f.badge,
      clubBadge: f.clubBadge,
      playerLv: f.playerLv,
      online: f.online,
    }));
    return {
      state: 1,
      data: {
        teamName: p.name || '我的球队',
        dynamic: '欢迎来到我的主场！',
        praise: st.receivedPraiseCount,
        energyReward: st.pendingPraiseEnergy || st.energy,
        ...praiseSummary(st),
        friend: list,
      },
    };
  }

  // ---- 租借 ----
  if (action === 'friends@getRentInfo' || action === 'friends@getRentList' || action === 'friends@getRecentRentDynamic' ||
      action === 'friends@rent' || action === 'friends@cancelRent' || action === 'friends@addRentNum') {
    return rentAction(action, params, userId, q);
  }

  // ---- 聊天 / 仇敌 / 德比 / 队长：私服无真人，返回最小结构 ----
  if (action === 'friends@sendMsg' || action === 'friends@forceSpeak') return { state: 1, data: { state: 1 } };
  if (action === 'friends@getRelationInfo') return { state: 1, data: { isEnemy: false } };
  if (action === 'friends@getEnemyList' || action === 'friends@checkEnemy') return { state: 1, data: { enemyList: [] } };
  if (action === 'friends@addEnemy' || action === 'friends@delEnemy') return { state: 1, data: { state: 1 } };
  if (action === 'friends@getDebiInfo') return { state: 1, data: { speakTimes: 3, friendList: [] } };
  if (action === 'friends@getDebiFriendInfo') return { state: 1, data: { friendInfo: {} } };
  if (action === 'friends@searchDebi') return { state: 1, data: { searchResult: [] } };
  if (action === 'friends@getLeaderList') return { state: 1, data: { leaderList: [] } };
  if (action === 'friends@setTeamLeader' || action === 'friends@employTeamLeader') return { state: 1, data: { state: 1 } };

  return null;
}

async function loanReserved(userId, memberId) {
  const states = await db_get('friend_state',{userId});
  if (!states.length) return false;
  const out = rentRows(states[0]);
  return !out || states.length !== 1 || out.some(row => row.memberId === Number(memberId));
}
module.exports = { handle, getRentHelpers, settleRent, hasFriendApply, hasPraiseEnergy, loanReserved };
