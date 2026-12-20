'use strict';
// pvp.js — 天梯赛（服务端人机版）
// 客户端链路（1.apk）：
//   pvp@getPvpInfo → PVPEnroll 面板（point/lv/win/fail/chests）
//   pvp@getList    → 玩家竞技列表里的「天梯赛」条目
//   pvp@signUp     → PVPMatch 等待面板；服务端用 push@pvp {info} 推对手
//   PVPConnWidget  → 连 KFC host:port，发 match@enterMatch → 拿 formationInfo/teamData
//   pvp@syncFormationData（cmgr）→ 比赛过程同步
//   match@getMatchStat（KFC）→ 结束统计
//   pvp@getResultInfo（cmgr）→ 结算 currPoint/changePoint/item
const { createHash, randomUUID } = require('node:crypto');
const { db_get, db_update, db_upsert } = require('../db');
const { buildArenaMatchData } = require('./arena');
const { BREAKTHROUGH_EQUIPS, allEquipDefs, worthGradeName, getFormationInfo } = require('../game-data');
const { inventoryCopy, integer, addCertificate, addWhole, addBreakMaterial } = require('../equipment-inventory');
const { pushToUser } = require('../tcp-server');

// 模拟器用 ADB 反向转发到电脑本机。
const PVP_PUBLIC_HOST = '127.0.0.1';
const PVP_PORT = 8091;
const BOT_NAMES = ['绿茵猎手', '北看台', '老特拉福德', '蓝桥记忆', '安菲尔德之夜', '伯纳乌王子', '圣西罗', '南看台'];
const BOT_TEAMS = ['红魔联', '蓝月亮二队', '枪手青年', '斑马军团', '床单部队', '红黑骑士', '白百合', '海鸥军团'];
const BOT_SERVERS = ['跨服一区', '跨服二区', '跨服三区'];

const pendingMatches = new Map(); // matchId -> { userId, bot, result, rival }
const servedMatches = new Map(); // 首包重试复用当场阵容，结算或取消后释放。

function _hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function _pvpLevel(point) {
  if (point >= 1800) return 5;
  if (point >= 1500) return 4;
  if (point >= 1200) return 3;
  if (point >= 900) return 2;
  return 1;
}

function _bot(userId, point) {
  const h = _hash(String(userId) + ':' + Math.floor(Date.now() / 3600000));
  const name = BOT_NAMES[h % BOT_NAMES.length];
  const team = BOT_TEAMS[(h * 7 + 3) % BOT_TEAMS.length];
  const lv = 80 + (h % 70);
  const badge = String(1 + (h % 30));
  const botPoint = Math.max(600, point + ((h % 81) - 40));
  return {
    id: 'bot_' + h,
    name,
    teamName: team,
    lv,
    badge,
    serverName: BOT_SERVERS[h % BOT_SERVERS.length],
    point: botPoint,
  };
}

async function getState(userId) {
  const rows = await db_get('pvp_state', { userId });
  if (rows[0]) {
    const state = structuredClone(rows[0]);
    if (!Array.isArray(state.history)) state.history = [];
    return state;
  }
  return { userId, point: 1000, win: 0, fail: 0, rank: 9999, signUp: false, rival: null, lastMatchId: null, history: [] };
}

async function _save(st) {
  await db_upsert('pvp_state', { userId: st.userId }, st);
}

// ============================================================
// 天梯宝箱（pvp@unlockChest / pvp@clearChestCd / pvp@getReward）
// ============================================================
// 客户端契约（c0c28f4f:195-217 选箱、451-530 列表渲染、728-752 领奖）：
//   pvpInfo.chests[1..4] = { position, state, cd, unlockCdCost, drop:{ chestLv, pvpLv } }
//     state: 0=空 / 1=有箱子待解锁 / 2=解锁中(cd 倒计时) / 3=可领取
//   pvp@unlockChest&position=N   → 开始解锁（进 CD）
//   pvp@clearChestCd&position=N  → 花钻石清 CD
//   pvp@getReward&position=N     → data.reward = 掉落数组（Equip_playOpenBoxAnim({drop=reward})）
// 奖励口径（2026-10-31 用户）：**不只有突破道具**，还有教练、啦啦队、证书、装备、金币钻石。
// 图标口径（20b5d989:828-872）：突破道具 type=36 用 `icon_breakStar<breakStar>.png`（看 breakStar 字段，
//   不是 pic）；教练 type=29 走 Coach_getBustWithBackgournd(id,name,pic,quality)；
//   啦啦队 type=44 走 Cheers_createBust(id,pic1,pic2,quality)；证书 type=23 要带 worthLv。
const CHEST_SLOTS = 4;
// 两包 c0c28f4f:248–272 的 pvp.tactic.timeCost 按 chestLv 取初、中、高级，与段位无关。
const CHEST_DURATION_MS = [0, 3, 8, 12].map(hours => hours * 3600000);
const CHEST_CLEAR_CD_COST = 20;             // TODO_VERIFY：清 CD 钻石
const CHEST_DROP_RATE = { win: 0.75, lose: 0.4 };  // TODO_VERIFY：打完一场掉箱概率

// 掉箱只补确认为空的格。旧箱的状态、到期时间和内容由各自的领取请求处理。
function chestPositions(raw) {
  if (!Array.isArray(raw)) return null;
  const positions = new Map();
  for (const row of raw) {
    const pos = integer(row?.position);
    if (pos < 1 || pos > CHEST_SLOTS || positions.has(pos)) return null;
    positions.set(pos,row);
  }
  return positions;
}

function emptyChest(c) {
  return integer(c.state) === 0 && c.drop == null && integer(c.unlockAt ?? 0) === 0;
}

// 打完一场掉箱：进第一个空位；箱子等级按天梯段位给（段位越高箱越好）
function _dropChest(st, win, point) {
  const rate = win ? CHEST_DROP_RATE.win : CHEST_DROP_RATE.lose;
  if (Math.random() >= rate) return null;
  const positions = chestPositions(st.chests === undefined ? [] : st.chests);
  if (!positions) return null;
  const chests = Array.from({length:CHEST_SLOTS},(_,i) => positions.get(i+1) || {position:i+1,state:0});
  const slot = chests.find(emptyChest);
  if (!slot) return null;
  st.chests = chests;
  slot.position = integer(slot.position);
  const pvpLv = _pvpLevel(point);
  // 箱子档位 1..3：段位越高越好，低段位也有一定概率出好箱（不然教练/啦啦队前期永远见不到）
  const chestLv = Math.max(1, Math.min(3, 1 + (Math.random() < 0.3 ? 1 : 0) + (pvpLv >= 4 ? 1 : 0)));
  slot.chestId = randomUUID(); // 同格再次掉同档箱也必须能区分。
  slot.state = 1;
  slot.drop = { chestLv, pvpLv };
  slot.unlockCdCost = CHEST_CLEAR_CD_COST;
  return slot;
}

// 位置、状态、计时和奖励档位同时可确认时才允许改箱。只操作副本，避免提前改到 db_get 缓存。
function chestRecord(raw, position, now = Date.now()) {
  if (position < 1 || position > CHEST_SLOTS || !chestPositions(raw?.chests)) return null;
  const st = structuredClone(raw);
  const c = st.chests.find(x => integer(x.position) === position);
  const state = integer(c?.state);
  if (state < 1 || state > 3) return null;
  const due = integer(c.unlockAt ?? 0);
  if (due < 0 || (state === 1 && due !== 0) || (state === 2 && !due)) return null;
  const lv = integer(c.drop?.chestLv);
  const rank = integer(c.drop?.pvpLv ?? 1);
  if (lv < 1 || lv > 3 || rank < 1 || rank > 5) return null;
  c.position = position;
  c.state = state;
  c.drop = { ...c.drop, chestLv: lv, pvpLv: rank };
  if (state === 2 && due <= now) c.state = 3;
  return { st, c };
}

function ownedList(raw) {
  if (raw == null || raw === '') return [];
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!Array.isArray(raw) || raw.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return null;
  return raw.slice();
}

// 开箱奖励（含真正入包）：突破道具 / 教练 / 啦啦队 / 证书 / 装备 / 金币 / 钻石
async function _openChest(userId, p, c) {
  const chestLv = c.drop.chestLv;
  const reward = [];
  const invalid = { ok: false, msg: '奖励与现有库存不符，宝箱已保留' };
  const oldGold = integer(p.gold ?? 0);
  const oldDiam = integer(p.diam ?? 0);
  if (oldGold < 0 || oldDiam < 0) return invalid;
  const patch = {};
  const rnd = Math.random;

  // 1) 金币 + 钻石（保底）
  const gold = 5000 * chestLv, diam = 10 * chestLv;
  patch.gold = oldGold + gold;
  patch.diam = oldDiam + diam;
  reward.push({ type: 1, name: '金币', num: gold, pic: 'gold.png', quality: 1 });
  reward.push({ type: 2, name: '钻石', num: diam, pic: 'diam.png', quality: 1 });

  // 2) 只替换选材池。抽一次编号，再按原箱级判定是否命中。
  const members = await db_get('members', { userId });
  const _bePool = await require('./squad').chestBreakMaterials(members);
  const be = _bePool[Math.floor(rnd() * _bePool.length)] || BREAKTHROUGH_EQUIPS[0];
  if (rnd() < (0.4 + 0.2 * chestLv)) {
    const bag = inventoryCopy(p.equipBag);
    if (!bag || !addBreakMaterial(bag, be.id, 1)) return invalid;
    patch.equipBag = JSON.stringify(bag);
    reward.push({ type: 36, id: be.id, breakStar: be.breakStar, quality: be.quality, name: be.name, num: 1, intro: be.intro });
  }

  // 3) 教练（任何档位都可能出，箱子越好概率越高）
  if (rnd() < 0.12 + 0.12 * chestLv) {
    const all = await db_get('coaches', {});
    const pool = all.filter(c2 => c2 && !c2.hide && c2.pic && c2.pic !== 'unknown');
    const tpl = pool[Math.floor(rnd() * pool.length)];
    if (tpl) {
      const coaches = ownedList(p.coaches);
      if (!coaches) return invalid;
      if (!coaches.some(x => Number(x.coachId) === Number(tpl.coachId))) {
        coaches.push({ coachId: tpl.coachId, level: 1, exp: 0, appointType: 0 });
        patch.coaches = coaches;
        reward.push({ type: 29, id: tpl.coachId, name: tpl.name, pic: tpl.pic, quality: tpl.quality || 1, num: 1 });
      } else {
        reward.push({ type: 1, name: '金币', num: 20000, pic: 'gold.png', quality: 1 });
        patch.gold = (patch.gold || 0) + 20000;
      }
    }
  }

  // 4) 啦啦队（任何档位都可能出，箱子越好概率越高）
  if (rnd() < 0.08 + 0.1 * chestLv) {
    const all = await db_get('cheers', {});
    const tpl = all[Math.floor(rnd() * all.length)];
    if (tpl) {
      const cheers = ownedList(p.cheers);
      if (!cheers) return invalid;
      const cid = Number(tpl.cheerId || tpl.id);
      if (!cheers.some(x => Number(x.id) === cid || Number(x.cheerId) === cid)) {
        cheers.push({ id: cid, cheerId: cid, name: tpl.name, pic1: tpl.pic1 || '', pic2: tpl.pic2 || '', quality: tpl.quality || 1, level: 1, exp: 0 });
        patch.cheers = cheers;
        reward.push({ type: 44, id: cid, name: tpl.name, pic1: tpl.pic1 || '', pic2: tpl.pic2 || '', quality: tpl.quality || 1, num: 1 });
      }
    }
  }

  // 5) 证书（E/F 级，给属性培养用）
  if (rnd() < 0.3) {
    const grade = rnd() < 0.5 ? 2 : 3;    // 2=F? 实际下标见 game-data.WORTH_GRADE_NAMES（2=E、3=D）
    patch.certs = addCertificate(p.certs, grade, 1);
    if (!patch.certs) return invalid;
    reward.push({ type: 23, worthLv: grade, quality: grade, name: worthGradeName(grade) + '级证书', num: 1 });
  }

  // 6) 一件装备（按天梯段位给星级）
  if (rnd() < 0.4) {
    const gearStar = Math.max(1, Math.min(22, 3 + chestLv * 4 + (Number((c.drop || {}).pvpLv) || 1)));
    const defs = allEquipDefs.filter(e => e.starLevel === gearStar);
    const eq = defs[Math.floor(rnd() * defs.length)];
    if (eq) {
      const bag = inventoryCopy(patch.equipBag ?? p.equipBag);
      if (!bag || !addWhole(bag, { ...eq, type: 5, state: 0 })) return invalid;
      patch.equipBag = JSON.stringify(bag);
      reward.push({ type: 5, id: eq.id, name: eq.name, pic: eq.pic, quality: eq.quality, num: 1, starLevel: eq.starLevel });
    }
  }

  if (!Number.isSafeInteger(patch.gold) || !Number.isSafeInteger(patch.diam)) return invalid;
  // 开完箱：位置清空
  c.state = 0;
  c.drop = null;
  delete c.chestId;
  c.unlockAt = 0;
  await db_upsert('players', { userId }, patch);
  return { ok: true, reward };
}

// 仅校验本次展示的箱子和报价。读取旧箱不补写，换箱后由新箱号隔开。
function chestToken(st, c) {
  const version = [String(st.userId), c.position, c.chestId, c.state, c.drop.chestLv,
    c.drop.pvpLv, integer(c.unlockAt ?? 0), integer(c.unlockCdCost ?? CHEST_CLEAR_CD_COST)];
  return createHash('sha256').update(JSON.stringify(version)).digest('hex').slice(0, 32);
}

// 本地天梯奖励。ima 017、023 的冠军杯第八赛区从114级起，
// 每游戏日前三胜各100由本地设定。神奇点只进神奇商店，不合并天梯积分和冠军点。
const MAGIC_LEVEL = 114, MAGIC_LIMIT = 3, MAGIC_REWARD = 100;
function magicPoints(st, team, now) {
  const day = new Date(now + 3 * 3600000).toISOString().slice(0,10); // 北京时间 05:00
  const balance = team?.kfShopCurrency === undefined ? 0 : integer(team.kfShopCurrency);
  const daily = st.magicDaily;
  const valid = balance >= 0 && (daily === undefined ||
    (typeof daily?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(daily.day) && daily.day <= day &&
      Number.isFinite(Date.parse(daily.day)) && new Date(daily.day).toISOString().slice(0,10) === daily.day &&
      Number.isInteger(daily.wins) && daily.wins >= 1 && daily.wins <= MAGIC_LIMIT));
  const wins = valid && daily?.day === day ? daily.wins : 0;
  const eligible = valid && integer(team?.level) >= MAGIC_LEVEL && (qualified(team) || enteredLadder(st));
  return { balance:Math.max(0,balance), wins, limit:MAGIC_LIMIT, eligible, day, received:0 };
}

function _pvpInfoData(st,team) {
  const now = Date.now();
  return {
    pvpFuncOpen: false,             // 跳过冠军赛区选择（私服没有分区）
    hasSignUp: !!st.signUp,
    point: st.point,
    magicPoints: magicPoints(st,team,now),
    lv: _pvpLevel(st.point),
    win: st.win || 0,
    fail: st.fail || 0,
    rank: st.rank || 9999,
    worldRank: -1,
    legendPoint: 0,
    championcupRank: 0,
    formationName: getFormationInfo(Number(team?.formationId) || 1).name,
    chests: Array.from({length:CHEST_SLOTS}, (_,i) => {
      const position = i+1;
      const slot = chestRecord(st,position,now);
      if (!slot) {
        const occupied = Array.isArray(st.chests) && st.chests.some(c =>
          integer(c?.position) === position && !emptyChest(c));
        return { position, state:0, cd:0, drop:null, durationMs:0,
          unlockCdCost:CHEST_CLEAR_CD_COST, ...(occupied ? {unavailable:true} : {}) };
      }
      const {c} = slot;
      const cost = integer(c.unlockCdCost ?? CHEST_CLEAR_CD_COST);
      return { position, state:c.state, drop:c.drop, chestToken:chestToken(st, c),
        cd:c.state === 2 ? Number(c.unlockAt) - now : 0,
        durationMs:CHEST_DURATION_MS[c.drop.chestLv], unlockCdCost:Math.max(0,cost),
        ...(cost <= 0 && c.state === 2 ? {invalidCost:true} : {}) };
    }),
    pointLv: [],
    signZoneInfo: [],
    zoneInfo: st.signUp ? { zoneId: 1, signNum: 100 } : null,
  };
}

// gg_298、ima 127：B 级联赛夺冠开启天梯。旧版本已打过、持箱或在途的球队保留入口。
// 默认 1000 积分、9999 名和四个空格是查询结果，不代表参赛。
function enabled(value) {
  return value === true || value === 1 || value === '1';
}
function boundId(st) {
  const id = st.lastMatchId ?? (enabled(st.signUp) ? st.rival?.matchId : null);
  if (typeof id !== 'string' || !id.trim() || id === '0') return '';
  if (id.startsWith('pvp_') && !id.startsWith('pvp_' + st.userId + '_')) return '';
  if (st.rival?.matchId && st.rival.matchId !== id) return '';
  if (st.rival?.uuid && String(st.rival.uuid) !== String(st.userId)) return '';
  return id;
}
function qualified(team) {
  return enabled(team.leagueBChampion) || enabled(team.pvpEntered);
}
async function ladderOpen(userId, team, state) {
  if (!team) return false;
  return qualified(team) || enteredLadder(state || await getState(userId));
}
function enteredLadder(st) {
  if (integer(st.win) > 0 || integer(st.fail) > 0 || boundId(st)) return true;
  if (Array.isArray(st.history) && st.history.some(r => r && (r.matchId || (integer(r.fightTime) > 0 && /^\d+:\d+$/.test(r.score))))) return true;
  return Array.isArray(st.chests) && st.chests.some(c => chestRecord(st,integer(c?.position)));
}

function issueMatch(st) {
  // 同毫秒的重新报名（含取消后重报）不能复用旧回执。
  const previous = Math.max(integer(st.lastIssuedAt),integer(boundId(st).split('_').pop()));
  const stamp = previous < Number.MAX_SAFE_INTEGER ? Math.max(Date.now(),previous + 1) : Date.now();
  st.lastIssuedAt = stamp;
  return 'pvp_' + st.userId + '_' + stamp;
}

function forgetLadder(userId, id) {
  servedMatches.delete(id);
  const { MATCH_STATES } = require('../match-engine');
  const ms = MATCH_STATES.get(userId);
  if (ms?.matchKind === 'pvp' && ms._pvpMatchId === id) MATCH_STATES.delete(userId);
}

function currentMatch(st, id) {
  if (!id || boundId(st) !== id || st.history.some(r => r?.matchId === id)) return false;
  const pending = pendingMatches.get(id);
  return !pending || String(pending.userId) === String(st.userId);
}

async function handle(action, params, userId, q) {
  q = q || {};
  if (action === 'getSystemTime') return { state: 1, data: { sysTime: Date.now() } };
  if (!action.startsWith('pvp@')) return null;

  if (action === 'pvp@getPvpInfo') {
    const [team] = await db_get('players',{userId});
    const st = await getState(userId);
    return { state: 1, data: _pvpInfoData(st,team) };
  }

  if (action === 'pvp@getList' || action === 'pvp@signUp') {
    const st = await getState(userId);
    const [team] = await db_get('players', { userId });
    const goldCup = { isOpen: false, state: -1 }; // 4.4 列表直接读取，未开放报名。
    const kfArena = { open: require('./player').funcOpenState(100, team).isOpen };
    if (!await ladderOpen(userId,team,st)) {
      if (action === 'pvp@signUp') return { state: 0, data: { msg: 'B级联赛夺冠后开启天梯赛' } };
      return { state: 1, data: { kfArena, goldCup, playerPvp: {
        state: 0, signTime: 0, signCd: 0, uuid: '', opponent: { host: '', port: 0, matchId: '' },
      } } };
    }
    // HTTP 列表直进和报名轮询共用同一场。刷新列表时不要替换在途对手。
    const id = boundId(st);
    const reuse = currentMatch(st,id);
    const bot = (reuse && pendingMatches.get(id)?.bot) || _bot(userId,st.point);
    const matchId = reuse ? id : issueMatch(st);
    const opponent = {
      uuid: String(userId), host: PVP_PUBLIC_HOST, port: PVP_PORT, matchId,
      playerPoint: st.point, opponentPoint: bot.point,
      name: bot.name, lv: bot.lv, serverName: bot.serverName, badge: bot.badge,
      teamName: bot.teamName, seasonId: 1,
      ...(reuse ? st.rival : {}),
    };
    const sign = action === 'pvp@signUp';
    if (!reuse || (sign && !st.rival)) {
      st.lastMatchId = matchId;
      if (sign) {
        st.signUp = true;
        st.rival = opponent;
      }
      await _save(st);
      if (!reuse) pendingMatches.set(matchId,{userId,bot,rival:opponent,result:Math.random()<0.5?1:0});
    }
    if (sign) return { state: 1, data: { state: 1, currTimes: 1 } };
    return { state: 1, data: { kfArena, goldCup, playerPvp: {
      state: 4, point: st.point, signTime: 0, signCd: 0, seasonId: 1, uuid: String(userId), opponent,
    } } };
  }

  // 客户端 HTTP 桥没有 push 通道；等待面板用轮询拿对手。
  // 只返回一次并清掉 rival，避免轮询把 currPvpRival 反复写回、MatchScene 重复 enterMatch。
  if (action === 'pvp@getRival') {
    const st = await getState(userId);
    if (!enabled(st.signUp) || !st.rival || !currentMatch(st,st.rival.matchId)) return { state: 1, data: {} };
    const info = st.rival;
    st.lastMatchId = info.matchId;
    st.signUp = false;
    st.rival = null;
    await _save(st);
    return { state: 1, data: { info } };
  }

  if (action === 'pvp@cancelSign') {
    const st = await getState(userId);
    if (enabled(st.signUp) && st.rival) {
      const id = boundId(st);
      if (id && currentMatch(st,id)) {
        st.lastIssuedAt = Math.max(integer(st.lastIssuedAt),integer(id.split('_').pop()),0);
        st.lastMatchId = null;
        if (st.magicStart?.matchId === id) st.magicStart = null;
        const [team] = await db_get('players',{userId});
        if (team && !enabled(team.pvpEntered) && !enabled(team.leagueBChampion)) {
          await db_upsert('players',{userId},{pvpEntered:true});
        }
      }
      st.signUp = false;
      st.rival = null;
      await _save(st);
      if (id) {
        pendingMatches.delete(id);
        forgetLadder(userId,id);
      }
    }
    return { state: 1, data: { isCancel: true } };
  }

  if (action === 'pvp@getResultInfo') {
    const st = await getState(userId);
    const ids = [q.matchId,q.param1,params[0]].filter(v=>v!==undefined);
    const matchId = ids[0];
    const [team] = await db_get('players',{userId});
    if (!team || typeof matchId !== 'string' || !matchId || ids.some(v=>v!==matchId)) {
      return { state: 0, data: { msg: '未找到天梯比赛' } };
    }
    const prior = st.history.find(r => r?.matchId === matchId);
    const now = Date.now();
    const magic = magicPoints(st,team,now);
    // 新战报重放原场回执。历史战报没有发放凭据，只显示余额，绝不追补。
    if (prior?.result) return { state: 1, data: { magicPoints:magic, ...prior.result } };
    if (!currentMatch(st,matchId)) return { state: 0, data: { msg: '天梯比赛已过期或不匹配' } };
    const pm = pendingMatches.get(matchId);
    // Application.lua 带本地引擎主客比分。只有未传比分的旧客户端才允许复用内存中已生成的结果。
    const host = [q.param2,params[1]].filter(v=>v!==undefined).map(integer);
    const guest = [q.param3,params[2]].filter(v=>v!==undefined).map(integer);
    const hasScore = host.length > 0 || guest.length > 0;
    const [hs] = host, [gs] = guest;
    if (hasScore ? (!(hs >= 0 && gs >= 0) || host.some(v=>v!==hs) || guest.some(v=>v!==gs)) : !pm) {
      return { state: 0, data: { msg: '天梯比分无效，请核对当前比赛' } };
    }
    const win = hasScore ? Number(hs > gs) : pm.result;
    const change = hasScore ? (hs > gs ? 20 : (hs === gs ? 0 : -15)) : (win ? 20 : -15);
    const point = integer(st.point ?? 1000), wins = integer(st.win ?? 0), losses = integer(st.fail ?? 0);
    if (Math.min(point,wins,losses)<0 || !Number.isSafeInteger(point + change) ||
        !Number.isSafeInteger(wins + win) || !Number.isSafeInteger(losses + Number(change<0))) {
      return { state: 0, data: { msg: '请核对天梯记录' } };
    }
    const grant = { pvpEntered:true };
    if (hasScore && win && st.magicStart?.matchId === matchId && st.magicStart.eligible === true &&
        integer(team.level) >= MAGIC_LEVEL) {
      if (!magic.eligible || (magic.wins < MAGIC_LIMIT && !Number.isSafeInteger(magic.balance + MAGIC_REWARD))) {
        return { state:0, data:{msg:'请核对神奇点数和天梯胜场记录'} };
      }
      if (magic.wins < MAGIC_LIMIT) {
        magic.received = MAGIC_REWARD;
        magic.balance += magic.received;
        magic.wins++;
        grant.kfShopCurrency = magic.balance;
        st.magicDaily = {day:magic.day,wins:magic.wins};
      }
    }
    if (st.magicStart?.matchId === matchId) st.magicStart = null;
    st.point = Math.max(0, point + change);
    st.win = wins + win;
    st.fail = losses + Number(change<0);
    st.signUp = false;
    st.rival = null;
    // 战绩落库：客户端「战绩」面板（c0c28f4f:754-864 showMatchHistory）逐条读
    //   fightTime / pointChange / opponentBadge / opponentName / score("2:1") / isHost / opponentUuid
    // opponentUuid=-1 → 客户端不渲染可点的对手名字（私服对手是 bot，点了也查不到阵容）
    const botRec = pm ? pm.bot : _bot(userId, st.point);
    const result = {
      currPoint: st.point, changePoint: change, item: null, win, matchId, magicPoints:magic,
      hostScore: hasScore ? hs : 0, guestScore: hasScore ? gs : 0,
    };
    const rec = {
      matchId, result,
      fightTime: now,
      pointChange: change,
      opponentBadge: String((botRec && botRec.badge) || '1'),
      opponentName: (botRec && (botRec.teamName || botRec.name)) || '对手球队',
      score: hasScore ? (hs + ':' + gs) : '0:0',
      isHost: true,
      opponentUuid: -1,
      win,
    };
    st.history = [rec].concat(Array.isArray(st.history) ? st.history : []).slice(0, 50);
    // 打完一场有概率掉天梯宝箱（进第一个空位，天梯页 4 个箱子位）
    const awarded = _dropChest(st, win, st.point);
    if (awarded) result.item = { type: 27, num: 1, name: '宝箱', ...awarded.drop };
    // 参赛资格跨赛季保留，和教练组等级独立。
    // settlement.js 的 pvp@getResultInfo 事务同时提交余额、胜场、箱与回执。
    if (!await db_update('players', {userId,_id:team._id}, grant)) throw new Error('天梯球队已变化');
    await _save(st);
    pendingMatches.delete(matchId);
    forgetLadder(userId,matchId);
    console.log('[PVP] result user=' + userId + ' match=' + matchId + ' win=' + win +
      ' change=' + change + ' point=' + st.point + (hasScore ? (' score=' + hs + ':' + gs) : ' (no score)'));
    return { state: 1, data: { ...result } };
  }

  if (action === 'pvp@syncFormationData' || action === 'pvp@syncFriendFormationData') {
    if (action === 'pvp@syncFormationData') {
      const values = (key,i) => [q[key], q['param'+(i+1)], params[i]].filter(v=>v!==undefined);
      const types = values('formationType',0), ids = values('matchId',1), states = values('gameState',2);
      const consistent = (type,state) => types.length && ids.length && states.length &&
        types.every(v=>v===type || v===String(type)) &&
        states.every(v=>v===state || v===String(state)) && ids.every(v=>v===ids[0]);
      // 原大厅布阵完成只确认保存。中场必须仍绑当前场，不能用空号代替。
      if (consistent(9,0) && ids[0] === '') {
        const [team] = await db_get('players',{userId});
        if (!await ladderOpen(userId,team)) return {state:0,data:{msg:'B级联赛夺冠后开启天梯赛'}};
        return {state:1,data:{state:1}};
      }
      const {ladderFormationBase} = require('../match-builder');
      if (!consistent(4,2) || !ladderFormationBase(require('../match-engine').getMS(userId),ids[0])) {
        return {state:0,data:{msg:'本场天梯阵容不可用'}};
      }
    }
    return { state: 1, data: { state: 1 } };
  }

  // ---- 天梯宝箱：解锁 / 清 CD / 领奖 ----
  if (action === 'pvp@unlockChest' || action === 'pvp@clearChestCd' || action === 'pvp@getReward') {
    const ids = [q.position, q.param1, params[0]].filter(v => v !== undefined).map(integer);
    const position = ids[0];
    if (!ids.length || ids.some(v => v !== position)) return { state: 0, data: { msg: '宝箱位置无效' } };
    const [team] = await db_get('players', { userId });
    const [raw] = await db_get('pvp_state', { userId });
    const slot = chestRecord(raw, position);
    if (!team || !slot) return { state: 0, data: { msg: '没有可操作的宝箱，请刷新' } };
    const { st, c } = slot;
    const versions = [q.chestToken, q.param2, params[1]].filter(v => v !== undefined);
    // 旧包只传位置。新版使用看到的版本，过期不能作用于同格的新箱。
    if (versions.length) {
      const expected = chestToken(st, c);
      if (versions.some(v => v !== expected)) return { state:0, data:{ msg:'宝箱已变化，请刷新后重试' } };
    }
    if (action === 'pvp@unlockChest') {
      if (c.state === 1) {
        // 只限制新开始的研究。旧多箱到期、加速和领取仍按各箱原有记录处理。
        const now = Date.now();
        if (st.chests.some(other => integer(other.state) === 2 &&
            chestRecord(st, integer(other.position), now)?.c.state === 2)) {
          return { state: 0, data: { msg: '请先完成当前宝箱的解锁' } };
        }
        c.state = 2;
        c.unlockAt = now + CHEST_DURATION_MS[c.drop.chestLv];
        c.unlockCdCost ??= CHEST_CLEAR_CD_COST;
        await _save(st);
      }
      return { state: 1, data: _pvpInfoData(st,team) };
    }
    if (action === 'pvp@clearChestCd') {
      if (c.state !== 2) return { state: 0, data: { msg: '该宝箱不在解锁中' } };
      const cost = integer(c.unlockCdCost ?? CHEST_CLEAR_CD_COST);
      const diam = integer(team.diam ?? 0);
      if (cost <= 0 || diam < 0) return { state: 0, data: { msg: '请核对钻石余额和开箱费用' } };
      if (diam < cost) return { state: 0, data: { msg: '钻石不足（清 CD 需要 ' + cost + ' 钻）' } };
      await db_upsert('players', { userId }, { diam: diam - cost });
      c.state = 3;
      c.unlockAt = 0;
      await _save(st);
      return { state: 1, data: _pvpInfoData(st,team) };
    }
    if (c.state !== 3) return { state: 0, data: { msg: '请等待宝箱解锁' } };
    const r = await _openChest(userId, team, c);
    if (!r.ok) return { state: 0, data: { msg: r.msg } };
    // 旧档若只剩一个宝箱，领取后也不能被重新锁住。
    if (!enabled(team.pvpEntered)) await db_upsert('players',{userId},{pvpEntered:true});
    await _save(st);
    return { state: 1, data: { reward: r.reward, drop: r.reward } };
  }
  if (action === 'pvp@getFightRecord') {
    const st = await getState(userId);
    const record = (Array.isArray(st.history) ? st.history : []).slice();
    // 客户端自己会按 fightTime 倒序排（c0c28f4f:755），这里保持时间倒序便于阅读
    return { state: 1, data: { record, records: record } };
  }
  if (action === 'pvp@restart' || action === 'pvp@startNewTurn') {
    return { state: 1, data: { state: 1 } };
  }

  return null;
}

// KFC 服务器入口：客户端 PVPConnWidget 发 match@enterMatch（Actions.enterPvp）
async function handleKfc(action, params, q) {
  q = q || {};
  if (action === 'match@enterMatch') {
    const uuid = String(q.uuid || params.uuid || params[0] || '0');
    const matchId = String(q.matchId || params.matchId || params[1] || '');
    const st = await getState(uuid);
    if (!currentMatch(st,matchId)) return { state: 0, data: { msg: '未匹配到本队的天梯比赛' } };
    // 原包入场回调必须有 formationInfo。已在场内的 KFC 重连仍只恢复状态。
    const cached = servedMatches.get(matchId);
    const {getMS,resetMS} = require('../match-engine');
    if (cached) {
      if (!require('../match-builder').ladderFormationBase(getMS(uuid),matchId)) {
        return {state:0,data:{msg:'本场天梯已离开'}};
      }
      if (q.resumeOnly === true || q.resumeOnly === '1') return { state: 1, data: {state: 1, matchState: 1, matchId} };
      return { state: 1, data: structuredClone(cached) };
    }
    // 只在双方阵容构造成功后替换上一场，排位生成器不可提前写入当前战局。
    const prepared = {};
    const pm = pendingMatches.get(matchId);
    const bot = pm ? pm.bot : _bot(uuid, st.point);
    let arena;
    try {
      arena = await buildArenaMatchData(uuid, {
        playerId: bot.id, kfPlayerId: '', teamName: bot.teamName,
        // 对手强度按**我的排名**附近生成（2026-10-31 修「排位赛对手严重超标」：
        // 旧公式 rank=100-lv/2 恒落在 51~99，rankPower 曲线上是「准满级」档）
        rank: Math.max(1, Math.min(1000, (st.rank || 800) + (Math.floor(Math.random() * 7) - 3))),
        badge: bot.badge,
      }, false, Date.now(), prepared);
    } catch (e) {
      console.log('[PVP][KFC] buildArenaMatchData 失败: ' + e.message);
      return { state: 0, data: { msg: '匹配数据生成失败' } };
    }
    const d = arena.data || {};
    const attTeam = d.attTeam || {};
    const defTeam = d.defTeam || {};
    attTeam.playerId = String(uuid);
    defTeam.playerId = bot.id;
    defTeam.name = bot.name;
    defTeam.teamName = bot.teamName;
    defTeam.badge = bot.badge;
    // PVPBuffPanel 读 teamData.attTeam.buff 当数组（{#buff} / slots[i].pic）；
    // buildArenaMatchData 给的 buff 是 cheerEffect 对象，直接传会 “index a number value”
    attTeam.buff = [];
    defTeam.buff = [];
    const formationInfo = {
      attTeam, defTeam,
      attTurn: d.attTurn || 3, defTurn: d.defTurn || 2,
      controlRate: d.controlRate || 0.5,
      totalTime: d.totalTime || 180,
      turns: d.turns || [],
      recordInfos: d.recordInfos || { att: {}, def: {} },
    };

    // ---- 统一双方球员 id（2026-10-29 修，PVP 卡在 00:33 的根因）----
    // 客户端 MatchController.createMatchPlayer（915a64b9:509-536）用
    //   controller.formation[side][i].id 去匹配 startRound 事件里的
    //   attPlayers/defPlayers[].id
    // 而 formation 来自本次 enterMatch 下发的 attTeam/defTeam.member。
    // 之前 startRound 走 buildPE（PVE 名单，def id=100..110），enterMatch 走
    // buildArenaMatchData（def id 复用了 att 的 memberId），两套 id 零重叠
    // → 对手 11 人一个都创建不出来 → FormationManager 索引 nil →
    //   startRound 回调中断（被补丁 pcall 吞掉）→ onStartGame/doUpdate 永不发生。
    // 这里给对手独立 id 空间（900001+，和 att 的 6xxxxxx 不撞），并把这份
    // 名单存进 match state，后续 startRound/doUpdate 全部复用它。
    const normDef = (formationInfo.defTeam.member || []).map(function (m, i) {
      const nid = 900000 + i;
      m.id = nid;
      m.memberId = nid;
      return m;
    });
    formationInfo.defTeam.member = normDef;
    formationInfo.defTeam.members = normDef;
    if (formationInfo.recordInfos && formationInfo.recordInfos.def) {
      const riDef = {};
      normDef.forEach(function (m) {
        riDef[String(m.id)] = {
          hp: m.hp || 100, maxhp: m.maxhp || m.hp || 100,
          canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0,
        };
      });
      formationInfo.recordInfos.def = riDef;
      d.recordInfos = formationInfo.recordInfos;
    }
    const base = prepared._roster?.formationBase;
    if (!base || attTeam.member?.length !== 11 || normDef.length !== 11) {
      return {state:0,data:{msg:'天梯名单不完整'}};
    }
    delete base.arenaId;
    base.pvpId = base.matchId = matchId;
    base.attTurn = formationInfo.attTurn;
    base.defTurn = formationInfo.defTurn;
    prepared._roster.att = structuredClone(attTeam.member);
    prepared._roster.def = structuredClone(normDef);
    prepared._matchTeams.defName = defTeam.name;
    prepared._matchTeams.defBadge = defTeam.badge;
    // 列表和报名都会分配场号，只有双队阵容构造成功才是开场。
    // 持久化首次资格，断线重进不因跨级改变，也不回写旧比分或箱位。
    if (st.magicStart?.matchId !== matchId) {
      const [team] = await db_get('players',{userId:uuid});
      const magicStart = {matchId,eligible:integer(team?.level) >= MAGIC_LEVEL};
      if (!await db_update('pvp_state',{_id:st._id,userId:uuid,lastMatchId:st.lastMatchId},{magicStart})) {
        return {state:0,data:{msg:'天梯场次已变化'}};
      }
    }
    Object.assign(resetMS(uuid),prepared,{matchKind:'pvp',matchId,_pvp:true,_pvpMatchId:matchId,
      turnIdx:0,_guideStep:'No_Guide',_pvpAtt:prepared._roster.att,_pvpDef:prepared._roster.def});

    console.log('[PVP][KFC] enterMatch user=' + uuid + ' match=' + matchId +
      ' bot=' + bot.name + ' att=' + (attTeam.member || []).length + ' def=' + (defTeam.member || []).length);
    const result = {
      state: 1,
      data: {
        ...d,
        state: 1,
        uuid,
        matchId,
        sessionId: 'pvp_sess_' + matchId,
        matchState: 1,
        // MatchScene/NetController 的 PVP 重入字段（缺了会 arithmetic on nil）
        turnType: -1, hostScore: 0, guestScore: 0, currTurn: 1,
        turnFrameNum: 0, currFrameNum: 0, spotTurn: 0,
        hostSpotScore: 0, guestSpotScore: 0, hostSpotInfo: {}, guestSpotInfo: {},
        totalTime: d.totalTime || 180,
        turns: d.turns || [],
        attTurn: d.attTurn || 3,
        defTurn: d.defTurn || 2,
        controlRate: d.controlRate || 0.5,
        recordInfos: d.recordInfos || { att: {}, def: {} },
        formationInfo,
        teamData: formationInfo,
        forbidNumSkill: 0,
      },
    };
    servedMatches.set(matchId, structuredClone(result.data));
    return result;
  }
  if (action === 'match@getMatchStat') {
    return { state: 1, data: {} };
  }
  if (action === 'getSystemTime') {
    return { state: 1, data: { sysTime: Date.now() } };
  }
  return { state: 1, data: { state: 1 } };
}

module.exports = { handle, handleKfc, PVP_PORT, ladderOpen };
