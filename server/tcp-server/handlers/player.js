'use strict';
// player.js — player@getPlayerInfo（核心端点，95+ 字段）
const { matchKits } = require('../match-kits');
const { db_get, db_add, db_upsert, getMemberDB } = require('../db');
const { rosterWorth, getPlayerPic, getDefaultRecommandAdd, getTalentPoint, buildPhotoInfo, applyTeamExp, potentialLevel, attrCapUnits, isTutorialGuideStep, normalizeEquipLook, trainingQuote } = require('../game-data');
const { teamBadgeToken, playerBadge } = require('../badges');
const PC = require('../progression-config');

// ============================================================
// 功能解锁流程（2026-10-31 用户口径：新号不该一注册就全解锁，要有解锁流程）
// ============================================================
// 原服的 openFunctions 是**服务端数据**、已不可得；客户端 `User:updateFunctions`
// 只吃 `bigFunc`（a96fe8fa:294-295），把每个条目写进 `openFunctions[id]`
// （`openLv = 条目.lv`、`condition = 条目.condition`、`isOpen = 条目.isOpen`，:701-720）。
// 下面是客户端里查得到的**硬证据** + 重建值：
//   7  转会市场 8 级   CustomFunc「提示 8级开启转会市场后可获得」(060a02b5:58)
//   8  球员探索 10 级  CustomFunc「提示 10级开启球员探索后可获得」(060a02b5:45)
//   27 好友 15 级      lang「15级开启好友后可获得技能点」(a1a602dd:2698)
//   14 排行榜 16 级    主菜单 tile 表 openLv=16 (4c7a0b39:157)
//   4  排位赛 25 级    lang legend.source.rankingNotOpen「25级开启排位赛」(a1a602dd:1969)
//   42 公会 30 级      ima 155:39「球队达到30级开启球队公会」(与 CustomFunc「30级开启公会」一致)
//   11 啦啦队 140 级   ima 068:18「经理人等级达到140级可开启拉拉队系统」
//   39 属性培养        CustomFunc「任意球员强化至+5开启属性培养」(060a02b5:64) → 条件解锁
//   47 教练组 75 级     ima 120:33「等级到达75级开启第一位教练」/087:15「从75级开始…可以聘用教练」
//                       三位教练 = 75/85/90 级（ima 120，4月19日最终口径；coach.js condDefs 同步）
//                       ⚠️ 客户端 lang coach.open.tip 仍写「进入天梯赛时开放」（旧口径，纯文案）
//   49 天梯赛          ima 127:28「新增天梯赛系统（大师联赛B级联赛冠军开启）」/126:17「B级联赛夺冠后开启」
//   50 玩家联赛        ima 067:40、069:19「玩家需要获得一星冠军联赛冠军后才可开启玩家联赛」
//   15 荣誉奖杯        ima 047:23「荣誉奖杯开启条件：一星冠军联赛夺冠」
//   1 副本 / 2 大师联赛 / 5 球员 / 20 目标 / 30 相框 …… 教程 t3~t23 就要用，开局就开
//   34 预设阵容 —— 无原始表，按 tile 表 + 重建值定档，**TODO_VERIFY**。
// 联赛等级口径（客户端 LeagueLv 4e4b2ce3:345-356）：B级=5、冠军1星=9（见 pve.js LEAGUE_LV_*）。
// 注：教练组另有 ima 变体（120「75级第一位教练/85级第二位/90级第三位」、129「天梯巨星级」），
//     但客户端自己的提示是「进入天梯赛时开放」，两者不一致时以客户端为准（TODO_VERIFY）。
// ============================================================
const FUNC_OPEN_LV = {
  // 开局就有（教程要用）
  1: 1, 2: 1, 5: 1, 6: 1, 12: 1, 13: 1, 16: 1, 20: 1, 24: 1, 25: 1, 26: 1,
  30: 1, 43: 1, 44: 1,
  // 等级解锁（★ = 有客户端/ima 证据）
  7: 8,      // ★ 转会市场 8 级   CustomFunc 060a02b5:58
  8: 10,     // ★ 球员探索 10 级  CustomFunc 060a02b5:45
  22: require('../energy').COFFEE_LEVEL, // 0b1a5a1c:85 咖啡杯
  34: 12,    //    预设阵容 TODO_VERIFY
  27: 15,    // ★ 好友 15 级      lang a1a602dd:2698
  14: 16,    // ★ 排行榜 16 级    tile 表 4c7a0b39:157
  10: require('./train').TEAM_TRAIN_LEVEL, // 球队科技，与新增和升级校验一致
  4: 25,     // ★ 排位赛 25 级    lang a1a602dd:1969
  42: 30,    // ★ 公会 30 级      ima 155:39「球队达到30级开启球队公会」
  47: 75,    // ★ 教练组 75 级    ima 120:33「等级到达75级开启第一位教练」、087:15「从75级开始…可以聘用教练」
  11: 140,   // ★ 啦啦队 140 级   ima 068:18「经理人等级达到140级可开启拉拉队系统」
  100: 150,  // 跨服排位，与 B 冠天梯各自判定
  51: 141,   // ce3de2be:309 开启啦啦队后，欧美探索切换为选秀
};
// 条件解锁（**不带 lv**，客户端 getFunctionOpenLimit 才会走 FuncOpenType.ConditionOpen 分支）
const FUNC_OPEN_COND = {
  6:  { intro: '任意球员强化至+4开启球衣号码' },  // 球衣分配：未到 +4 不解锁（2026-11-01 用户问题4）
  39: { intro: '任意球员强化至+5开启属性培养' },   // 任意球员强化 +5（TRAIN_UNLOCK_STAR）
  52: { intro: '球队150级并集齐旧版名人堂球员后手动开启' },
  49: { intro: 'B级联赛夺冠开启天梯赛，球队150级开启跨服排位' },              // 大师联赛 B 级夺冠（players.leagueBChampion）
  50: { intro: '冠军1星联赛夺冠后开启' },          // 冠军1星联赛夺冠（players.leagueChampion1）
  15: { intro: '一星冠军联赛夺冠后开启' },         // 同上（ima 047:23「荣誉奖杯开启条件」）
};
const TRAIN_UNLOCK_STAR_FUNC = 5;   // 与 game-data.TRAIN_UNLOCK_STAR 同口径
const JERSEY_UNLOCK_STAR_FUNC = 4;  // 球衣号码：与 skill-config.SLOT_UNLOCK_STAR.num 同口径

function funcOpenState(id, player, members) {
  const lv = Number(player && player.level) || 1;
  // 教程例外：t3 的「前往」要进转会市场签满 11 人，而市场正常是 8 级解锁
  // （FUNC_OPEN_LV[7]=8）。教程期间强制开市场，教程结束（t23/No_Guide）后恢复等级门槛。
  // 2026-11-01 客户端补丁改成尊重服务端 openFunctions 后，不放行会导致 t3 卡住。
  if (id === 7 && isTutorialGuideStep(player && player.guideStep)) {
    return { id, isOpen: true, condition: '', conditionIntro: '' };
  }
  const cond = FUNC_OPEN_COND[id];
  if (cond) {
    let open = false;
    if (id === 6) open = (members || []).some(m => (Number(m.star) || 0) >= JERSEY_UNLOCK_STAR_FUNC);
    else if (id === 39) open = (members || []).some(m => (Number(m.star) || 0) >= TRAIN_UNLOCK_STAR_FUNC);
    else if (id === 52) open = player?.legend2Opened === true;
    else if (id === 49) open = lv >= 150 || player?.ladderOpen === true || [true,1,'1'].includes(player?.leagueBChampion) || [true,1,'1'].includes(player?.pvpEntered);
    else if (id === 50 || id === 15) open = !!(player && player.leagueChampion1);
    // 注意：条件解锁**不能带 lv**（Lua 里 0 也是真值，会走成「等级解锁」）
    return { id, isOpen: open, condition: cond.intro, conditionIntro: cond.intro };
  }
  const need = FUNC_OPEN_LV[id] || 1;
  return {
    id, lv: need, isOpen: lv >= need,
    condition: '', conditionIntro: need > 1 ? (need + '级开启') : '',
  };
}

// bigFunc：客户端 User:updateFunctions（a96fe8fa:294/701）用它建 openFunctions 表，
// 并对每个模块条目执行 openModules[id].isOpen = 条目.isOpen（User.lua:706，**无条件覆盖**）。
// 底部导航四个按钮（btnMatch/btnPlayer/btnTeam/btnManager）只认
// gmgr.user.openModules[10001..10004].isOpen（08a4c6d9:195-214 → GameManager.checkModuleOpen:766），
// 而 openModules[10001..10004] 只在登录时被强填一次（3apk_LoginTestLayer:368-380）。
// 若 bigFunc 不含 10001-10004 条目，任何一次带 bigFunc 的 updateUser 都无法给它们「续期」，
// 一旦被刷成 false/nil → 「比赛」按钮灰色、必须退出重登才恢复（2026-10-31 用户反馈）。
// 因此 bigFunc 必须包含 10001-10004 全部 isOpen:true 的模块条目（每次 updateUser 自愈），
// 同时保留 smallFunc 1..60（getFunctionOpenLimit(id) 在 openFunctions[id] 缺失时只回 2 值，
// 调用方按 3 值接第三值 → nil → 副本关卡面板 string.match(nil) 崩，见 d6456738:154-158）。
// **模块条目永远 isOpen:true**（四个底部按钮不能灰），灰的是里面的具体功能。
function buildBigFunc(player, members) {
  const mk = (id, moduleId) => {
    const st = funcOpenState(id, player, members);
    st.moduleId = moduleId;
    return st;
  };
  const smallFuncAll = [];
  for (let id = 1; id <= 60; id++) smallFuncAll.push(mk(id, 1));
  return [
    { id: 10001, name: "比赛", lv: 1, isOpen: true, condition: "", conditionIntro: "", smallFunc: [1, 3, 20, 32, 33, 36, 37, 40, 41, 46].map(id => mk(id, 10001)) },
    { id: 10002, name: "球员", lv: 1, isOpen: true, condition: "", conditionIntro: "", smallFunc: [2, 5, 7, 8, 16, 25, 26, 29, 51].map(id => mk(id, 10002)) },
    { id: 10003, name: "球队", lv: 1, isOpen: true, condition: "", conditionIntro: "", smallFunc: [4, 6, 9, 10, 12, 22, 42].map(id => mk(id, 10003)) },
    { id: 10004, name: "经理", lv: 1, isOpen: true, condition: "", conditionIntro: "", smallFunc: [11, 13, 14, 15, 17, 18, 19, 21, 23, 24, 27, 28, 30, 31, 34, 35, 38, 39, 43, 44, 45, 47, 48, 49, 50, 52, 100].map(id => mk(id, 10004)) },
    { id: 1, isOpen: true, lv: 1, name: '功能组', conditionIntro: "", smallFunc: smallFuncAll },
  ];
}

// 与 bigFunc 同一口径的 openFunctions 表（客户端不读它，但接口/测试按它对账）
function buildOpenFunctions(player, members) {
  const out = {};
  for (const id of [...Array.from({length:60}, (_, i) => i + 1), 100]) {
    const st = funcOpenState(id, player, members);
    out[id] = { id, isOpen: st.isOpen, new: false, lv: st.lv, condition: st.condition || '', conditionIntro: st.conditionIntro || '' };
    if (st.lv === undefined) delete out[id].lv;   // 条件解锁不带 lv
  }
  [10001, 10002, 10003, 10004].forEach(id => { out[id] = { id, isOpen: true, new: false, lv: 1, condition: '', conditionIntro: '' }; });
  return out;
}

async function handle(action, params, userId, q) {
  const PLAYER_ACTIONS = [
    'player@getPlayerInfo', 'player@getMainPageInfo', 'player@getProgress',
    'player@getTeamSetting', 'progress@getInfo',
  ];
  if (PLAYER_ACTIONS.indexOf(action) < 0) return null;
  q = q || {};

  const uid = String(userId);
  // 体力自然恢复：顶栏/主界面每次拉取时懒结算，否则体力用完就永久卡死
  let p = null;
  if (action === 'player@getPlayerInfo' || action === 'player@getMainPageInfo') {
    p = await require('../energy').syncEnergy(uid);
  }
  if (!p) {
    const rows = await db_get('players', { userId: uid });
    p = rows[0];
  }
  let rows = p ? [p] : [];

  // 队徽选择（dbfcf6d9 TeamInfoIcon）：
  // 客户端按 VIP 分组请求 player@getTeamSetting&vip=N（-1=俱乐部），
  // 回调读 data.clubTeam(bool) + data.teams[]（每项 {badge,vip}），
  // 并用 teams[1].vip 作为当前分组显示 VIP 左右箭头。
  if (action === 'player@getTeamSetting') {
    const vipRaw = parseInt(q.vip !== undefined ? q.vip : (q.param1 !== undefined ? q.param1 : params[0]));
    const isClub = vipRaw === -1;
    const vip = isClub ? -1 : Math.max(0, Math.min(10, isNaN(vipRaw) ? 0 : vipRaw));
    const base = isClub ? 1 : vip * 3 + 1;
    const teams = [];
    for (let i = 0; i < 10; i++) {
      const id = ((base + i - 1) % 30) + 1;
      // badge 必须是 1.apk 里真实存在的**球队**徽章 token（dbfcf6d9:99/140 直接
      // getBadge(teams[i].badge)）。旧实现回 String(id) = "1".."30"：除 1 全无图，
      // 选了也只会显示通用 FC 占位图（2026-11-01 用户问题6）。
      teams.push({ teamId: id, badge: teamBadgeToken(id), vip: isClub ? 0 : vip, name: '队徽' + id });
    }
    return { state: 1, data: { clubTeam: isClub, teams } };
  }

  // 辉煌历程（LegendHistoryLayer → progress@getInfo&page=N，页号从 0 开始）
  // 客户端（754b60f3:25-141）只读 data.maxPage 和 data.things[]，每条：
  //   type=1 大事件：time(msg 左侧时间标签) / msg / quality / requestType(5/6=颜色)
  //   type=2 小事件：id + picType + pic + quality + msg / requestType
  //     picType=1 → Member_getCommonBust(id) 用球员立绘；否则找 FamousHallHistory_<pic>.png
  //     （APK 里没有 FamousHallHistory_* 资源，所以小事件一律 picType=1，避免空白图标）
  if (action === 'progress@getInfo') {
    const page = Math.max(0, parseInt(q.page !== undefined ? q.page : (q.param1 !== undefined ? q.param1 : params[0])) || 0);
    return { state: 1, data: await _buildProgressHistory(uid, page) };
  }

  // 辉煌历程（HistoryRecord 控制器 decodeData）：
  // 必填 teamName/establishTime/clubName/totalSeat/totalWin/totalEven/totalFail/maxFansOnGame/...
  // 其中 totalSeat 参与 math.ceil(totalSeat/10000)、clubName 参与 string.format，
  // 缺任何一个都会在 decodeData 里抛错 → 整页空白（之前 stubs 只回了半数字段）
  if (action === 'player@getProgress') {
    let lp = {};
    try {
      const lpRows = await db_get('league_progress', { userId: uid });
      lp = (Array.isArray(lpRows) && lpRows[0]) || {};
    } catch (e) { lp = {}; }
    const established = p && p.roleCreateTime ? new Date(p.roleCreateTime * 1000) : new Date();
    const ymd = d => d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    return {
      state: 1,
      data: {
        teamName: (p && p.name) || '我的球队',
        establishTime: ymd(established),
        clubName: (p && p.clubName) || (p && p.name) || '私服联队',
        totalSeat: (p && p.totalSeat) || 30000,
        totalWin: lp.wins || 0,
        totalEven: lp.draws || 0,
        totalFail: lp.losses || 0,
        mostUseMember: '',
        mostGoalMember: '',
        fastGoalMember: '',
        maxFansOnGame: lp.fans || 0,
        maxWinSteak: lp.maxWinStreak || 0,
        maxUnbeaten: lp.maxUnbeaten || 0,
        bestMatch: '',
        worstMatch: '',
        bestPvpRank: 0,
        bestPvpWinStreak: 0,
      },
    };
  }

  // 无 player 记录 → 走和其它入口一致的「新号初始化」（1 级 + 初始 13 人，不再给全卡池）
  if (!p) {
    await require('./auth')._initNewPlayer(uid, '经理');
    p = (await db_get('players', { userId: uid }))[0] || {};
  }

  // 获取全部已签约球员
  // 球队等级：经验满 nextLvExp 就升级（game-data.applyTeamExp）
  const _teamLv = applyTeamExp(p.level, p.exp, 0);
  const hall = await require('./legend').hallAccess(uid,p);
  const effectivePlayer = { ...p, level: _teamLv.level, legend2Opened:hall.opened, ladderOpen: await require('./pvp').ladderOpen(uid,p) };
  let allMembers = await db_get('members', { userId: uid });

  // 有 player 记录但没有球员（数据缺失/老号清档）→ 补初始阵容，不再一次性发全卡池
  if (allMembers.length === 0) {
    const n = await require('./auth').initStarterMembers(uid);
    console.log(`[PLAYER] Auto-created ${n} starter members for userId=${uid}`);
    allMembers = await db_get('members', { userId: uid });
  }

  const signedMembers = allMembers.filter(m => m.isSigned);
  const signedCount = signedMembers.length;
  const maxQuality = allMembers.reduce((mx, m) => Math.max(mx, m.quality || 0), 0);

  // 构建第一个已签约球员的 member 对象
  let memberData = null;
  const firstSigned = signedMembers[0];
  if (firstSigned) {
    memberData = _buildMember(firstSigned, p);
  }

  // 组装完整响应
  const isMainPage = action === 'player@getMainPageInfo';
  // 原包 b58c65fb:131–164 缺前一步时默认 t1，单段 No_Guide 因此会续到 t2。
  // 只补回包，保留已有教程步骤、完成记录和存档原文。
  const guideParts = String(p.guideStep || 'No_Guide').split('|');
  if (guideParts[0] === 'No_Guide') {
    if (!guideParts[1]) guideParts[1] = 'No_Guide';
    // 58994160:642–647 已建队进首页也会派发 createTeamEnd。185e05b6 的第 1 项仅代表建队。
    if (guideParts[1] === 'No_Guide' && p.name && !guideParts.includes('1', 2)) guideParts.push('1');
  }
  const guide = guideParts.join('|');
  const kits = matchKits(p);
  return {
    state: 1,
    data: {
      // === player@getMainPageInfo 专属字段 ===
      // 首页小相框（mainUI_photo_frame_small）也用 photoInfo 贴 11 张头像；
      // 之前这里回的是玩家库里空的 p.photoInfo，导致首页相框全是 "?" 剪影。
      ...(isMainPage ? { leagueLv: p.leagueLv || 1, photoInfo: buildPhotoInfo(allMembers) } : {}),
      // === Tier 1: 核心标识 ===
      userId: uid,
      playerId: uid,
      playerName: p.name || "经理",
      playerLv: _teamLv.level,
      level: _teamLv.level,
      // 经验条：客户端用 32 位整型渲染，超过 2^31 会显示成负数（实测 -454201992/30000）。
      // 这里把 exp 夹在 [0, nextLvExp] 内，满级/脏数据都不会再出现负值。
      exp: _teamLv.exp,
      nextLvExp: _teamLv.nextLvExp,
      gold: p.gold || 0,
      diam: p.diam || 0,
      energy: p.energy ?? 120,
      maxEnergy: p.maxEnergy || 120,
      vip: p.vip || 0,
      teamWorth: rosterWorth(allMembers, p.teamWorth),
      formationId: p.formationId || 1,
      // 新手引导进度：客户端 GameManager:enterGame → guide:updateGuideId(guideInfo)，
      // updateGuideId 按 "cur|pre|已完成任务…" 拆分。新建角色时写的是 "t1|No_Guide"，
      // 之后 client 每完成一步用 player@addGuide 回写，服务端原样保存。
      guide,
      guideInfo: guide,
      // TeamInfoLayer 会拼 area（如 '服务器: ' .. area），缺了会 attempt to concatenate field 'area'
      area: p.area || '中国',
      areaId: p.areaId || 1,
      serverName: "私服",
      serverId: "1",
      zoneId: "1",
      hasName: true,
      // 自己的队徽：客户端把这里的 badge 存进 gmgr.user.teamIcon（24895e73:52、
      // 20b5d989:3016 等都直接 getBadge(gmgr.user.teamIcon)）。旧实现写死 "1"（通用 FC），
      // 于是副本/大师联赛/排位赛/公会里自己的球队图标永远是默认图（2026-11-01 用户问题6）。
      badge: playerBadge(p.badge, uid),
      yx: "ast",
      roleCreateTime: p.roleCreateTime || Math.floor(Date.now() / 1000),
      clothes1: kits.home,
      clothes2: kits.away,

      // === Tier 2: 功能系统 ===
      // bigFunc/openModules 只在下方各写一次（同对象字面量双写靠「后者覆盖」是事故隐患，
      // 2026-10-31 清理：bigFunc 见底部 buildBigFunc()，openModules 见下方）
      openFunctions: buildOpenFunctions(effectivePlayer, allMembers),
      signed: signedCount >= 1,
      elevenMember: signedCount >= 11,
      memberNum: signedCount,
      canMemberNum: 50,
      teamCapacity: 50,
      canEquipNum: Math.max(2, Math.min(6, maxQuality)),
      coffee: require('../energy').canDrinkCoffee(p) ? 1 : 0,
      picType: 1,
      badgeType: 1,
      member: memberData,

      // === Tier 3: 各种开关和状态（防下游报错） ===
      // a96fe8fa:51、485，旧档没有这两项时客户端从 0 开始。
      coachBook: Number(p.coachBook) || 0,
      coachBreakExp: Number(p.coachBreakExp) || 0,
      // 客户端 User.updateInfo 只认 zan/maxZan（a96fe8fac:227-235：zan→point、maxZan→maxPoint），
      // 之前 zan:0/maxZan:0 会把顶栏声望刷成 0/0（2026-10-31 修）。point/maxPoint/lastPoint
      // 保留给直读这些字段的旧代码路径。
      zan: PC.reputationBalance(p) ?? 0,
      // 声望：属性培养「赛前特训」每次消耗 50（客户端 41961a2a:483-490）
      // TODO_VERIFY：初始值/上限无据可查，先给 200 / 10000
      point: PC.reputationBalance(p) ?? 0,
      lastPoint: p.lastPoint ?? PC.reputationBalance(p) ?? 0,
      maxPoint: PC.reputationLimit(p) ?? 0,
      maxZan: PC.reputationLimit(p) ?? 0,
      oldPlayer: false,
      animationOpen: true,
      isAnimationOpen: true,
      newMissionOver: true,
      hasFinishTask: (await require('../task-status').taskState(uid, p, allMembers)).hasFinishTask,
      hasFinishNewMission: false,
      canUpgradeSkill: false,
      canUpgradeField: false,
      wholeFieldBuildCD: await require('./field').getFieldBuildCD(uid),
      hasClothNumMember: 1,
      hasQuizReward: false,
      canQianDao: true,
      photoShareOpen: false,
      gameEvaluateOpen: false,
      giftCodeOpen: false,
      wapPayEnable: false,
      reviewOpen: false,
      holleweenOpen: false,
      levelActivityOpen: false,
      inviteCodeState: 0,
      // 公会状态：客户端 a96fe8fa:402-413 里 clubState==1 → hasUnions=true；clubType → 自己在公会的职位
      // （UnionsPosition: putong=1 / guanyuan=10 / fuhuizhang=99 / huizhang=100，见 4e4b2ce3）
      clubState: p.clubId ? 1 : 0,
      clubType: p.clubPos || 0,
      currApply: 0,
      isNewCreateRole: false,
      unsignedMembers: [],
      pvpInfo: null,
      friendPvpInfo: null,
      championPvpInfo: null,
      friends: { hasApply: await require('./friends').hasFriendApply(userId), hasRentMember: false, hasEnergyReward: await require('./friends').hasPraiseEnergy(userId), playerFriends: [] },
      activities: { shouChongTip: false, moneyTreeOpen: false, backActivityOpen: false, hasTip: false, vipZXTip: false },
      zjzrTask: { hasFinishFormationTask: false, type: 0, page: 0 },
      tip: {},
      AsiaExplore: require('./explore').asiaExploreLogin(p),
      tradeEvent: { state: 0, inStore: false },
      unreadMail: 0,
      unreadBonusMail: 0,
      fullReward: null,
      maxPassArmyId: 0,
      hasLegendMerge: false,
      newLegend: false,
      newLegendCanOpen: hall.ready,
      equipBag: (() => {
        let bag;
        try { bag = typeof p.equipBag === 'string' ? JSON.parse(p.equipBag) : p.equipBag; } catch { return {}; }
        const result = {};
        for (const [key, entry] of Object.entries(bag || {})) {
          result[key] = entry && typeof entry === 'object' ? normalizeEquipLook({ ...entry }) : entry;
        }
        return result;
      })(),
      // 四个底部模块（10001 比赛/10002 球员/10003 球队/10004 经理）永远 isOpen:true：
      // 它们是底部导航按钮，灰了就是「比赛按钮变灰」老 bug（详见文件顶部注释）。
      openModules: {
        10001: { id: 10001, isOpen: true, new: false }, 10002: { id: 10002, isOpen: true, new: false },
        10003: { id: 10003, isOpen: true, new: false }, 10004: { id: 10004, isOpen: true, new: false },
      },
      // bigFunc 必须含 10001-10004 模块条目（每次 updateUser 自愈 openModules），
      // 且 smallFunc 覆盖全部功能 id（getFunctionOpenLimit 缺条目时只回 2 值致下游崩）。
      // 详见文件顶部 buildBigFunc 注释。
      bigFunc: buildBigFunc(effectivePlayer, allMembers),
    }
  };
}

// 构建 member 子对象（对应 Member.lua:updateData 消费的字段）
function _buildMember(m, player) {
  // 登录和首页首卡复用签约列表的升星判定，只读取当前阶段的材料与券。
  const { starProgress, starTickets, buildGrowthCard, previewEquipBag } = require('./squad');
  const { star, maxStar, wake } = starProgress(m);
  const growth = buildGrowthCard({
    memberId: m.memberId, quality: m.quality, line: m.line, star, maxStar, wake,
    breakStarItemNum: m.breakStarItemNum, _breakStarItems: starTickets(player.breakStarItems),
    _equipBag: previewEquipBag(player.equipBag),
  });
  const line = m.line !== undefined ? m.line : ({ 0:0, 1:1, 2:2, 3:3, 4:4 })[m.type] ?? 2;
  return {
    id: m.memberId,
    memberId: m.memberId,
    name: m.name || '球员',
    pic: getPlayerPic(m.memberId, m.pic),
    quality: m.quality || 1,
    star, maxStar, realStar: growth.realStar,
    type: m.type !== undefined ? m.type : 0,
    memberType: m.type !== undefined ? m.type : 0,
    foot: m.foot || 'R',
    height: m.height || 180,
    speed: m.speed || 100,
    num: m.jerseyNum || m.num || 1,
    line: line,
    x: m.posX || 17,
    posName: m.posName || 'CM',
    // 属性
    hp: m.hp || 0, att: m.att || 0, def: m.def || 0,
    keep: m.keep || 0, kick: m.kick || 0,
    intercept: m.intercept || 0, endure: potentialLevel(m.quality || 1, m.wake),
    pass: m.pass || 0, resist: m.resist || 0,
    ability: m.ability || 0,
    // additional 属性（全部默认 0）
    additionalAtt: 0, additionalDef: 0, additionalHp: 0,
    additionalPass: 0, additionalEndure: 0,
    additionalIntercept: 0, additionalKick: 0,
    additionalKeep: 0, additionalResist: 0,
    // 技能
    skills: m.skills || {},
    // 装备
    equipList: [],
    ...require('../legend-equipment').legendPanel(m, player.legendEquips),
    // 经济
    price: m.price || 0,
    // 评级显示门槛（2026-10-31 用户口径）：强化 +5 前不显示评级，+5 起显示初始 F
    worthLv: require('../game-data').worthLvVisible(m.star || 0, m.worthLv),
    nextWorthLv: (Number(m.worthLv) || 1) + 1,
    // 天赋
    talentPoint: (m.talentPoint > 0) ? m.talentPoint : getTalentPoint(m.quality || 1, m.star || 0), talentMax: attrCapUnits(m.star || 0),
    recommandAdd: m.recommandAdd !== undefined ? m.recommandAdd : getDefaultRecommandAdd(m.type !== undefined ? m.type : 0, (getMemberDB().memberById && getMemberDB().memberById[m.memberId]) || {}),
    talentAttribute: m.talentAttribute || '0,0,0,0,0,0,0,0', talentUp: '',
    rentMax: 50,
    ...trainingQuote(m, player),
    // 技能点
    skillPoint: m.skillPoint ?? m.star ?? 0,
    canUpdate: false,
    // 突破
    increaseQualityState: growth.increaseQualityState,
    increaseQualityCost: 0,
    increaseQualityRate: growth.increaseQualityRate,
    breakStar: wake?.breakStar || 0,
    breakStarItemNum: growth.breakStarItemNum,
    popQualityWindow: false,
    // 编号
    memberNum: m.memberNum || 0,
    activeNum: m.activeNum || 0,
    // 其他
    isSigned: !!m.isSigned,
    isNew: false,
    wake: (wake && Object.keys(wake).length > 0)
      ? { ...wake, nowAddLv: wake.nowAddLv || 0, inheritFlag: wake.inheritFlag || undefined }
      : null,
    zsFlag: m.zsFlag !== undefined ? m.zsFlag : 0,
    teamBadge: m.teamBadge || '',
    rentAttribute: '0,0,0,0,0,0,0,0',
  };
}

// ============================================================
// 辉煌历程数据（progress@getInfo）
//   数据来源（都取真实落库数据，不臆造比赛结果）：
//     1. 建队时间        players.roleCreateTime
//     2. 章节通关        instance_progress 里某章 9 关全部 attacked
//     3. 大师联赛        league_progress.matchHistory[]
//     4. 天梯赛          pvp_state.history[]（pvp@getResultInfo 结算时写入）
//     5. 荣誉杯          honorcups.history[]（createTime/param/msg/hostScore/guestScore）
//     6. 球员加入        members[]（取前 30 名，作为小事件/立绘）
//   分页：每页 20 条，page 从 0 开始（客户端传 param1=0/1/2…）
// ============================================================
const HISTORY_PAGE_SIZE = 20;
function _fmtDay(ms) {
  const d = new Date(Number(ms) || Date.now());
  const p = n => (n < 10 ? '0' + n : String(n));
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

async function _buildProgressHistory(uid, page) {
  const p = (await db_get('players', { userId: uid }))[0] || {};
  const now = Date.now();
  const roleMs = p.roleCreateTime ? Number(p.roleCreateTime) * 1000 : (now - 30 * 86400000);
  const events = [];

  // 1) 建队
  events.push({
    ts: roleMs, type: 1, time: _fmtDay(roleMs),
    msg: '球队「' + (p.name || '我的球队') + '」正式成立，传奇之路由此开始',
    quality: 5, requestType: 5,
  });

  // 2) 章节通关（9 关全清）
  try {
    const rows = await db_get('instance_progress', { userId: uid });
    const byPower = {};
    for (const r of rows) {
      if (!r || !r.attacked) continue;
      byPower[r.powerId] = (byPower[r.powerId] || 0) + 1;
    }
    const totalCh = PC.CHAPTER_NAMES.length;
    for (const [pidStr, cnt] of Object.entries(byPower)) {
      if (cnt < 9) continue;
      const pid = parseInt(pidStr, 10) || 0;
      const ts = now - (totalCh - pid + 1) * 86400000;
      events.push({
        ts, type: 1, time: _fmtDay(ts),
        msg: '通关「' + (PC.CHAPTER_NAMES[pid - 1] || ('第' + pid + '章')) + '」全部 9 关',
        quality: 5, requestType: 5,
      });
    }
  } catch (e) { /* 没进度就不出章节事件 */ }

  // 3) 大师联赛
  try {
    const lp = (await db_get('league_progress', { userId: uid }))[0] || {};
    for (const m of (lp.matchHistory || [])) {
      if (!m || !m.time) continue;
      const hs = m.hostScore || 0, gs = m.guestScore || 0;
      const res = hs > gs ? '胜利' : (hs === gs ? '战平' : '失利');
      events.push({
        ts: Number(m.time), type: 1, time: _fmtDay(m.time),
        msg: '大师联赛 ' + res + '，比分 ' + hs + ':' + gs,
        quality: 5, requestType: 5,
      });
    }
  } catch (e) { /* ignore */ }

  // 4) 天梯赛
  try {
    const pv = (await db_get('pvp_state', { userId: uid }))[0] || {};
    for (const m of (pv.history || [])) {
      if (!m || !m.fightTime) continue;
      const ch = Number(m.pointChange) || 0;
      events.push({
        ts: Number(m.fightTime), type: 1, time: _fmtDay(m.fightTime),
        msg: '天梯赛 ' + (m.score || '0:0') + ' ' + (m.win ? '胜利' : '失败') +
          '，积分 ' + (ch > 0 ? '+' : '') + ch + '（对手：' + (m.opponentName || '对手') + '）',
        quality: 5, requestType: 5,
      });
    }
  } catch (e) { /* ignore */ }

  // 5) 荣誉杯
  try {
    const hc = (await db_get('honorcups', { userId: uid }))[0] || {};
    for (const h of (hc.history || [])) {
      if (!h || !h.createTime) continue;
      events.push({
        ts: Number(h.createTime) * 1000, type: 1, time: _fmtDay(Number(h.createTime) * 1000),
        msg: [h.param, h.msg, (h.hostScore !== undefined ? (h.hostScore + ':' + (h.guestScore || 0)) : '')]
          .filter(Boolean).join(' '),
        quality: 5, requestType: 5,
      });
    }
  } catch (e) { /* ignore */ }

  // 6) 球员加入（小事件，带立绘）
  try {
    const ms = await db_get('members', { userId: uid });
    const list = ms.filter(m => m && m.isSigned).slice(0, 30);
    list.forEach((m, i) => {
      const ts = roleMs + (i + 1) * 60000;
      events.push({
        ts, type: 2, time: '', id: Number(m.memberId) || 0, pic: '', picType: 1,
        msg: (m.name || '球员') + ' 加入球队', quality: m.quality || 1, requestType: 5,
      });
    });
  } catch (e) { /* ignore */ }

  // 时间倒序（新的在上）；同时间按 type（大事件优先）稳定排序
  events.sort((a, b) => (b.ts - a.ts) || (a.type - b.type));
  const things = events.map(e => {
    const o = {
      type: e.type, time: e.time || '', msg: e.msg || '',
      id: e.id || 0, pic: e.pic || '', picType: e.picType || 0,
      quality: e.quality || 1, requestType: e.requestType || 5,
    };
    return o;
  });
  const maxPage = Math.max(1, Math.ceil(things.length / HISTORY_PAGE_SIZE));
  const start = page * HISTORY_PAGE_SIZE;
  return {
    maxPage,
    page,
    total: things.length,
    things: things.slice(start, start + HISTORY_PAGE_SIZE),
  };
}

module.exports = { handle, buildBigFunc, funcOpenState };
