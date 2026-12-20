'use strict';
const { isHallKing } = require('../hall-roster');
const { db_get } = require('../db');
// ============================================================
// Stub handlers — 返回最小可用数据
// ============================================================

// 少数「不是兜底」的实现寄居在本文件里，不打 stub 标记
const REAL_IN_STUBS = new Set([
  'player@secretInfo',
  'piece@getMemberByWay',   // 真的按 members/members_db 给出录用进度与来源（Employ/PieceInfo 页）
  'piece@negotiateMember',  // 真的把交涉成功的球员写进 members（交涉 → 获得球员闭环）
]);

// 4.4 的 10cec43f 新增了这些请求。只在前置 handler 未处理时拒绝，
// 避免 route.js 默认成功触发报名、绑定等回调。push@goldCup 是下行通知。
const UNAVAILABLE_44 = new Set([
  'goldCup@getInfo', 'goldCup@sign', 'goldCup@getZoneMatchInfo', 'goldCup@getFinalMatchInfo',
  'goldCup@getTimeSchedule', 'goldCup@getFinalTimeSchedule', 'goldCup@getTopTeam', 'goldCup@getHistory',
  'goldCup@getWinnerReward', 'goldCup@syncFormationData', 'goldCup@enterGame',
  'worldCup@resetInGroupPharse', 'worldCup@resetInFinalPharse',
  'activity@sendCode', 'activity@checkCode', 'activity@linkageCode',
  'bag@equipMemberAfter40', 'member@increaseLvAfter40',
]);

async function _handleRaw(action, params, userId, q) {
  q = q || {};
  if (UNAVAILABLE_44.has(action)) return { state: 0, data: { msg: '本地版暂未开放该功能' } };

  // ---- player@ 类 stub / REAL_IN_STUBS ----
  if (action === 'player@getTeamInfoList') {
    // c60513a3:139–149 直接用 badge 拼资源路径，与建档或现有玩家的队徽一致。
    const [player] = await db_get('players', { userId });
    const { playerBadge, normalizeBadge } = require('../badges');
    const badge = player ? playerBadge(player.badge, userId) : normalizeBadge(null, 'player:' + userId);
    return { state: 1, data: { teams: [{ teamId: player?.teamId || 1, teamName: '主队', badge }] } };
  }
  if (action === 'player@mark') return { state: 1, data: { state: 1 } };
  if (action === 'player@registerSID') return { state: 1, data: { state: 1 } };
  // 仅支持配套本地版。旧客户端的密钥交换协议不在交流版内。
  if (action === 'player@secretInfo') return { state: 0, data: { msg: '请使用配套本地版本' } };
  if (action === 'player@getPhoto') return { state: 1, data: { photoInfo: {} } };
  if (action === 'player@getHBReward') return { state: 0, data: { msg: '本地版暂未开放该活动奖励' } };
  if (action === 'player@simulateUnfinishGame') return { state: 0, data: { msg: '本地版暂不支持代打未完成比赛' } };
  if (action === 'player@enterInviteCode') return { state: 0, data: { msg: '本地版暂不支持邀请码兑换' } };
  if (action === 'player@regPushToken') return { state: 1, data: { state: 1 } };
  if (action === 'player@reportInfo') return { state: 1, data: { state: 1 } };
  if (action === 'player@checkNpcName') {
    const name = q.npcName ?? q.param1 ?? params[0];
    if (typeof name !== 'string' || !name.trim()) return { state: 0, data: { msg: '名称不能为空' } };
    return { state: 1, data: { state: 1 } };
  }

  // ---- 商店 ---- shop@getShopList 客户端不存在（1.apk/4.4 均无 shop@ 前缀），保留空 stub
  if (action === 'shop@getShopList') return { state: 1, data: {} };

  // HTTP 桥无法向另一台设备推送比赛，避免客户端进入永远等不到对手的倒计时。
  if (action === 'pvp@openFriendRoom' || action === 'pvp@joinFriendRoom' || action === 'pvp@cancelFriendRoom') {
    return { state: 0, data: { msg: '本地版暂不支持好友实时对战，可进入天梯赛与电脑对战' } };
  }
  // ==== 球员录用（Employ）→ 碎片/来源详情 与 交涉 ====
  // 页面：Scenes/Main/SubPanel/Employ/PieceInfo（Interfaces.PieceInfo，dd335f98:15），
  // 从「球员录用」列表 pushPanel("PieceInfo", memberId) 进来（13052d6f:75）。
  // 参数同样落在 param1（私服 HTTP 桥只发 param1..N，client-patch/Application.lua:541-545）。
  //
  // 录用进度条：客户端 setupMemberAttribute 里 811/820 行
  //   `slot10:setPercent(slot1.currPiece / slot1.maxPiece * 100)`、`string.format("%s/%s", currPiece, maxPiece)`
  //   （decompiled_1apk/hash/2c692c8e6fc47502585d9321ab8ea0ed.lua）——
  //   这两个字段缺一个就是 attempt to perform arithmetic on nil，整页半截报错。
  // TODO_VERIFY: 碎片总量（maxPiece）原版是服务端配置，客户端没有静态表；私服没有碎片系统，
  //   这里按「交涉一次即录用」取 1，currPiece 用真实状态（已录用=1/1，未录用=0/1），不再写死 5/10。
  const PIECE_MAX = 1;
  // 与转会市场相同，按持有记录查重。挂牌期间也不能再次录用同一人。
  const ownsMember = async mid => (await db_get('members', { userId }))
    .some(m => String(m.memberId) === String(mid));

  if (action === 'piece@getMemberByWay') {
    const mid = Number(q.memberId ?? q.param1 ?? params[0]);
    if (isHallKing(mid)) return { state: 0, data: { msg: '这位球王只能在名人堂获得' } };
    const [def] = await db_get('members_db', { memberId: mid });
    if (!def) return { state: 0, data: { msg: '球员不存在' } };
    const ba = def.baseAttr || {};
    const owned = await ownsMember(mid);
    return {
      state: 1,
      data: {
        id: mid, pic: def.pic || String(mid), quality: def.quality || 1,
        name: def.name || '球员', foot: def.foot || 'R', teamBadge: '', zsFlag: 0,
        star: def.star || 0, type: def.type || 1, specialMember: 0,
        hp: ba.hp || 50, att: ba.att || 50, def: ba.def || 50,
        keep: ba.keep || 50, kick: ba.kick || 50, intercept: ba.intercept || 50,
        endure: ba.endure || 50, pass: ba.pass || 50, resist: ba.resist || 50,
        ability: def.ability || 1000, skills: def.skills || {},
        // —— showTalkPanel（2c692c8e:461-513）读的来源字段 ——
        // sourceType: 1=副本掉落(要 source[] 两个关卡) 2=探索 3=交涉谈判
        // 私服只把 3 这条链接通（下面 piece@negotiateMember），1/2 无对应玩法 → 不假装给关卡来源。
        sourceType: 3,
        negotiateState: 1,   // 1 = 可交涉 → showNegotiatePanel（:508-509）
        negotiateStateCd: 0,
        source: [],
        currPiece: owned ? PIECE_MAX : 0,
        maxPiece: PIECE_MAX,
      },
    };
  }
  if (action === 'piece@negotiateMember') {
    // 客户端 onActionClick（2c692c8e:522-528）→ handlerNegotiate(:516-520)：
    //   data.member → Drop_getMember(data.member)（交涉成功弹「获得球员」，随后 pushPanel 球队管理，:584-607）
    //   data.flag   → beginTalk(flag, cd)：flag==1 走成功台词，否则失败台词 + 冷却（:638-667）
    //   data.cd     → 失败后的冷却秒数
    // flag=1 即交涉成功。TODO_VERIFY: 原版交涉是否有消耗/成功率没有依据（客户端只按 flag 挑台词），
    //   这里做成「一次交涉即录用」，与 piece@getMemberByWay 的 currPiece/maxPiece 口径一致；
    //   成功必须真的写进 members（客户端随后就跳球队管理页看这名球员），否则就是假闭环。
    const mid = Number(q.memberId ?? q.param1 ?? params[0]);
    if (isHallKing(mid)) return { state: 0, data: { msg: '这位球王只能在名人堂获得' } };
    const [def] = await db_get('members_db', { memberId: mid });
    if (!def) return { state: 0, data: { msg: '球员不存在' } };
    if (await ownsMember(mid)) return { state: 0, data: { msg: '已录用该球员' } };
    const [owner] = await db_get('players', { userId });
    const roster = await db_get('members',{userId});
    if (!require('./squad').canAddSquadMember(owner, roster)) {
      return { state: 0, data: { msg: '球员仓位不足，未签入球员' } };
    }
    const ba = def.baseAttr || {};
    // 入队只给普通号码（≠ 签名号）：号码技能要玩家在「球衣分配」授予后才激活（2026-10-31 问题4）
    const jn = require('../game-data').incomingJersey(roster, Math.floor(Math.random() * 99) + 1, def);
    await require('../db').db_add('members', {
      userId, memberId: mid, name: def.name || '球员', pic: def.pic || String(mid),
      quality: def.quality || 1, type: def.type || 0, line: def.type !== undefined ? def.type : 2,
      posX: 17, posName: def.position || 'FW',
      star: def.star || 0, maxStar: def.maxStar || 1, level: 1, exp: 0,
      jerseyNum: jn, foot: def.foot || 'R',
      speed: def.speed || 100, height: def.height || 175, skills: def.skills || {},
      hp: ba.hp || 50, att: ba.att || 50, def: ba.def || 50, keep: ba.keep || 50,
      kick: ba.kick || 50, intercept: ba.intercept || 50, endure: ba.endure || 50,
      pass: ba.pass || 50, resist: ba.resist || 50,
      ability: def.ability || 1000, price: def.price || 0, isSigned: true,
      wake: def.wake || null, girlFriend: def.girlFriend || { zsFlag: 0 }, zsFlag: def.zsFlag || 0,
    });
    // data.member = Drop_getMember 的入参（20b5d989:2610-2647 读 memberNum/id/name/pic/quality
    // 与 Member_getMemberMainAttribute 的属性字段）。
    return {
      state: 1,
      data: {
        flag: 1,
        cd: 0,
        member: {
          id: mid, pic: def.pic || String(mid), quality: def.quality || 1,
          name: def.name || '球员', foot: def.foot || 'R', teamBadge: '', zsFlag: 0,
          star: def.star || 0, type: def.type || 1, specialMember: 0,
          memberNum: jn,
          currPiece: PIECE_MAX, maxPiece: PIECE_MAX,
          hp: ba.hp || 50, att: ba.att || 50, def: ba.def || 50,
          keep: ba.keep || 50, kick: ba.kick || 50, intercept: ba.intercept || 50,
          endure: ba.endure || 50, pass: ba.pass || 50, resist: ba.resist || 50,
          ability: def.ability || 1000,
        },
      },
    };
  }
  // 充值页（PayLayer.handlerPayInfo → showPayInfo + showGoods）
  // 私服没有支付渠道，但不返回这些字段会让 showGoods 直接索引 nil → CALLBACK ERROR、整页半渲染。
  // 口径：给出真实的 vip / nextVip，nextCost 故意不给（客户端走「已达最高 VIP」分支，不会 0/0），
  // diamGood 给空数组让货架空转。
  if (action === 'pay@info') {
    const rows = await db_get('players', { userId });
    const p = rows[0] || {};
    const vip = p.vip || 0;
    return {
      state: 1,
      data: {
        vip,
        nextVip: vip + 1,
        // nextCost/toNextCost/currCost 故意不返回：客户端 `if slot0.nextVipCost then` 为 nil
        // → 走「已达最高 VIP」分支（隐藏进度条），避免 0/0 或 nil 比较。
        diamGood: [],
      },
    };
  }
  if (['pay@createPayOrder', 'pay@createClubPayOrder', 'pay@createMeizuOrder'].includes(action)) {
    return { state: 0, data: { msg: '本地版未接入支付，不会创建订单' } };
  }
  if (action === 'pay@vipInfo') return { state: 1, data: { vipInfo: {} } };
  // 0db18673:39–45 把 diamGood 交给公会代充列表。保留旧字段。
  if (action === 'pay@clubInfo') return { state: 1, data: { clubInfo: {}, diamGood: [] } };
  // dbc82684:287–320 联想和三星即使空列表也会调用支付。咪咕只在匹配商品后调用。
  if (action === 'pay@getLenovoIdInfo' || action === 'pay@getSamsungInfo') {
    return { state: 0, data: { msg: '本地版未接入该支付渠道' } };
  }
  if (action === 'pay@getMiguIdInfo') return { state: 1, data: { info: [] } };

  // ---- 系统心跳 ----
  if (action === 'system@heartbeat') return { state: 1, data: {} };

  return null; // not handled by this module
}

// 兜底统一标记（CLAUDE.md 规则 8）：未实现端点必须带 stub:true 并打 [STUB] 日志，
// 否则「返回空数据」会被当成「功能正常」——2026-10 探索页「维修中」、排位商店空列表
// 都是被纯 {state:1,data:{}} 藏了两周。
async function handle(action, params, userId, q) {
  const res = await _handleRaw(action, params, userId, q);
  if (!res) return null;
  if (!REAL_IN_STUBS.has(action) && res.data && typeof res.data === 'object' && !Array.isArray(res.data)) {
    res.data.stub = true;
    console.log('[STUB] ' + action);
  }
  return res;
}

module.exports = { handle, isUnavailable44: action => UNAVAILABLE_44.has(action) };
