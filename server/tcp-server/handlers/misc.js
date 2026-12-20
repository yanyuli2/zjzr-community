'use strict';
// misc.js — 杂项端点（friends/club/member/系统 等所有未被其他 handler 覆盖的端点）
const { db_get, db_add, db_update, getMemberDB } = require('../db');
const { getPlayerPic } = require('../game-data');
const { buildDetailSkillsArray, relationOwner } = require('../skill-config');

// ============================================================
// 球队图鉴：10 级联赛 × 8 支球队 + 各自 11 人名单
// ------------------------------------------------------------
// 客户端 EditorLeagueTeamLayer.updateTeam 读 teamInfo[1..8]，每项要
// {teamId, teamName, badge, members:[{memberId}]}；badge 必须是 1.apk 里
// 真实存在的 `badge/icon_julebu_<token>.png`（见 badges.js 审计）。
// 2026-11-01 用户反馈「每一级联赛都是那些球队和球员，且没有队徽」：
//   旧实现忽略 leagueLv、永远回同 8 支球队。现在按联赛等级分 10 套（低级西甲
//   中下游 → 高级欧陆豪门 → 顶级传奇/中超），每级 8 支；名单优先按
//   data/member_clubs.json 的俱乐部归属取该队 11 人，没有归属的队按
//   token+等级 做确定性散列从全部可见球员里挑（同一队每次一致、不同级不同）。
// 原版各级联赛的具体球队表不可得（TODO_VERIFY），这套是按俱乐部强度排的重建。
// ============================================================
const { hashStr } = require('../badges');
const GALLERY_LEVELS = [
  // 1 F级
  ['levante', 'eibar', 'granada', 'las-palmas', 'rayo-vallecano', 'sporting', 'getafe', 'malaga'],
  // 2 E级
  ['celta', 'espanyol', 'deportivo', 'betis', 'valencia', 'sevilla', 'villarreal', 'real-sociedad'],
  // 3 D级
  ['ath-club', 'athletic', 'atletico', 'barcelona', 'real-madrid', 'realmadrid', 'monaco', 'porto'],
  // 4 C级
  ['bayern', 'dortmund', 'leverkusen', 'wolfsburg', 'juventus', 'milan', 'inter', 'roma'],
  // 5 B级
  ['napoli', 'lazio', 'fiorentina', 'udinese', 'manutd', 'chelsea', 'arsenal', 'liverpool'],
  // 6 A级
  ['mancity', 'tottenham', 'everton', 'benfica', 'ajax', 'feyenoord', 'celtic', 'galatasaray'],
  // 7 S级
  ['fenerbahce', 'zenit', 'psv', 'shanghai', 'shandong', 'shanggang', 'beijing', 'guangzhou'],
  // 8 冠军联赛
  ['tianjin', 'henan', 'chongqing', 'jiangsu', 'changchun', 'liaoning', 'shijiazhuang', 'fuli'],
  // 9 冠军联赛（二星）
  ['shenxin', 'shanghaiFake', 'shandongFake', 'shanggangFake', 'beijingFake', 'guangzhouFake', 'boca', 'porto'],
  // 10 超神联赛
  ['real-madrid', 'barcelona', 'bayern', 'manutd', 'juventus', 'liverpool', 'milan', 'inter'],
];
const TOKEN_NAMES = {
  'levante': '莱万特', 'eibar': '埃瓦尔', 'granada': '格拉纳达', 'las-palmas': '拉斯帕尔马斯',
  'rayo-vallecano': '巴列卡诺', 'sporting': '希洪竞技', 'getafe': '赫塔菲', 'malaga': '马拉加',
  'celta': '塞尔塔', 'espanyol': '西班牙人', 'deportivo': '拉科鲁尼亚', 'betis': '皇家贝蒂斯',
  'valencia': '瓦伦西亚', 'sevilla': '塞维利亚', 'villarreal': '比利亚雷亚尔', 'real-sociedad': '皇家社会',
  'ath-club': '毕尔巴鄂竞技', 'athletic': '毕尔巴鄂', 'atletico': '马德里竞技', 'barcelona': '巴塞罗那',
  'real-madrid': '皇家马德里', 'realmadrid': '皇家马德里', 'monaco': '摩纳哥', 'porto': '波尔图',
  'bayern': '拜仁慕尼黑', 'dortmund': '多特蒙德', 'leverkusen': '勒沃库森', 'wolfsburg': '沃尔夫斯堡',
  'juventus': '尤文图斯', 'milan': 'AC米兰', 'inter': '国际米兰', 'roma': '罗马',
  'napoli': '那不勒斯', 'lazio': '拉齐奥', 'fiorentina': '佛罗伦萨', 'udinese': '乌迪内斯',
  'manutd': '曼彻斯特联', 'chelsea': '切尔西', 'arsenal': '阿森纳', 'liverpool': '利物浦',
  'mancity': '曼彻斯特城', 'tottenham': '托特纳姆热刺', 'everton': '埃弗顿', 'benfica': '本菲卡',
  'ajax': '阿贾克斯', 'feyenoord': '费耶诺德', 'celtic': '凯尔特人', 'galatasaray': '加拉塔萨雷',
  'fenerbahce': '费内巴切', 'zenit': '泽尼特', 'psv': '埃因霍温', 'shanghai': '上海',
  'shandong': '山东', 'shanggang': '上港', 'beijing': '北京', 'guangzhou': '广州',
  'tianjin': '天津', 'henan': '河南', 'chongqing': '重庆', 'jiangsu': '江苏',
  'changchun': '长春', 'liaoning': '辽宁', 'shijiazhuang': '石家庄', 'fuli': '富力',
  'shenxin': '申鑫', 'shanghaiFake': '上海二队', 'shandongFake': '山东二队', 'shanggangFake': '上港二队',
  'beijingFake': '北京二队', 'guangzhouFake': '广州二队', 'boca': '博卡青年',
};
// token → data/member_clubs.json 里的中文俱乐部名（只有这些队有真实归属）
const TOKEN_CLUB = {
  'real-madrid': '皇马', 'realmadrid': '皇马', 'barcelona': '巴萨', 'atletico': '马竞',
  'bayern': '拜仁', 'manutd': '曼联', 'juventus': '尤文', 'milan': 'AC米兰', 'inter': '国米',
  'villarreal': '比利亚雷尔', 'valencia': '瓦伦西亚', 'celta': '塞尔塔维戈', 'malaga': '马拉加',
  'ath-club': '毕尔巴鄂竞技', 'athletic': '毕尔巴鄂竞技', 'sevilla': '塞维利亚',
};
let _galleryClubs = null;
let _galleryTeamsCache = new Map();
function buildGalleryTeams(leagueLv) {
  const lv = Math.max(1, Math.min(10, Number(leagueLv) || 1));
  if (_galleryTeamsCache.has(lv)) return _galleryTeamsCache.get(lv);
  if (!_galleryClubs) {
    try {
      _galleryClubs = JSON.parse(require('fs').readFileSync(
        require('path').join(__dirname, '..', 'data', 'member_clubs.json'), 'utf8'));
    } catch (e) { _galleryClubs = {}; }
  }
  const clubs = _galleryClubs;
  const mdb = getMemberDB();
  const all = mdb ? Object.values(mdb.byId) : [];
  const pool = all.filter(m => !m.hide);
  const tokens = GALLERY_LEVELS[lv - 1] || GALLERY_LEVELS[0];
  const out = [];
  tokens.forEach((token, i) => {
    const clubName = TOKEN_CLUB[token];
    const picked = [];
    const pickedIds = new Set();
    if (clubName) {
      const own = pool
        .filter(m => clubs[m.name] === clubName)
        .sort((a, b) => (b.quality || 0) - (a.quality || 0) || (b.ability || 0) - (a.ability || 0));
      for (const m of own) { if (picked.length >= 11) break; picked.push(m); pickedIds.add(String(m.memberId)); }
    }
    if (picked.length < 11) {
      // 确定性散列：同一 (等级, token) 每次同一套 11 人；不同等级换人
      const rest = pool
        .filter(m => !pickedIds.has(String(m.memberId)))
        .map(m => ({ m, k: hashStr(lv + ':' + token + ':' + m.memberId) }))
        .sort((a, b) => a.k - b.k);
      for (const it of rest) { if (picked.length >= 11) break; picked.push(it.m); pickedIds.add(String(it.m.memberId)); }
    }
    out.push({
      teamId: i + 1,
      teamName: TOKEN_NAMES[token] || token,
      badge: token,
      members: picked.map(m => ({
        memberId: m.memberId, name: m.name || '', pic: m.pic || String(m.memberId), quality: m.quality || 1,
      })),
    });
  });
  _galleryTeamsCache.set(lv, out);
  return out;
}

// 成功回调会触发领奖、切换场景或刷新界面。未实现的操作不能进入成功回调。
function unavailable(action, feature) {
  console.log('[STUB] ' + action);
  return { state: 0, data: { stub: true, msg: '本地版暂未开放' + feature } };
}

async function handle(action, params, userId, q) {
  q = q || {};

  // ================================================================
  // friends@ 好友系统（单机私服：空数据，无崩溃）
  // ================================================================
  if (action === 'friends@getBlackList') return { state: 1, data: { blackList: [] } };
  if (action === 'friends@recoverBlack') return { state: 1, data: { state: 1 } };
  // 好友租借动态：客户端 handlerRentDynamic 读 data.recentRent（不是 rentDynamic），nil 会让
  // FriendLeaseLayer.showRentDynamic 崩在 pairs(nil)
  if (action === 'friends@getRecentRentDynamic') return { state: 1, data: { recentRent: [] } };
  // 好友租借信息：客户端 handlerRentInfo 直接把 data 传给 showRentInfo，
  // 需要 data.leftRentPos / data.friendRent / data.playerRent 三个字段都是表
  if (action === 'friends@getRentInfo') {
    return { state: 1, data: { cost: 0, costType: 1, leftRentPos: 0, friendRent: [], playerRent: [] } };
  }
  if (action === 'friends@addRentNum') return { state: 1, data: { state: 1 } };
  if (action === 'friends@getDebiInfo') return { state: 1, data: { debiInfo: {} } };
  if (action === 'friends@sendMsg') return { state: 1, data: { state: 1 } };
  if (action === 'friends@forceSpeak') return { state: 1, data: { state: 1 } };
  if (action === 'friends@rent') return { state: 1, data: { state: 1 } };
  if (action === 'friends@cancelRent') return { state: 1, data: { state: 1 } };
  if (action === 'friends@getDebiFriendInfo') return { state: 1, data: { friendInfo: {} } };
  if (action === 'friends@searchDebi') return { state: 1, data: { searchResult: [] } };
  if (action === 'friends@getLeaderList') return { state: 1, data: { leaderList: [] } };
  if (action === 'friends@setTeamLeader') return { state: 1, data: { state: 1 } };
  if (action === 'friends@blackPlayer') return { state: 1, data: { state: 1 } };
  if (action === 'friends@clearFriend') return { state: 1, data: { state: 1 } };
  if (action === 'friends@getEnemyList') return { state: 1, data: { enemyList: [] } };
  if (action === 'friends@addEnemy') return { state: 1, data: { state: 1 } };
  if (action === 'friends@delEnemy') return { state: 1, data: { state: 1 } };
  if (action === 'friends@getRelationInfo') return { state: 1, data: { relationInfo: { isEnemy: false } } };
  if (action === 'friends@checkEnemy') return { state: 1, data: { state: 1 } };
  if (action === 'friends@playGame' || action === 'friends@updateFightResult') return unavailable(action, '好友德比');

  // ================================================================
  // club@ 俱乐部系统（单机私服：无俱乐部）
  // 注意：club-instance.js 在 handler 链中先于 misc.js，已处理的 club@ 端点不会到达这里
  // 这里只处理 club-instance.js 未覆盖的俱乐部管理类端点
  // ================================================================
  if (action.startsWith('club@')) {
    // 客户端 UnionsController（93678436…:18-28）读 { createClubCost, clubId:[...] }，
    // clubId 缺失会让 table.concat(nil) 崩掉整个公会页；这里给空数组。
    // TODO_VERIFY createClubCost：原服数值无从查证，先给 50000（客户端只用来显示价格）
    if (action === 'club@getClubsId') return { state: 1, data: { createClubCost: 50000, clubId: [] } };
    if (action === 'club@getClubInfo') return { state: 1, data: { clubInfo: null } };
    if (action === 'club@getClubs') return { state: 1, data: { clubs: [] } };
    if (action === 'club@getClubTeamList') {
      // f0bf3d6d 建会读 teams；f5b48732 入会后另需变更费用，未核价不进入付费流程。
      const [player] = await db_get('players', { userId });
      if (player?.clubId) return unavailable(action, '公会队徽与宿敌变更');
      const { data } = await require('./player').handle('player@getTeamSetting', ['-1'], userId, {});
      const teams = data.teams.map(({ teamId, badge, name }) => ({ teamId, badge, name: TOKEN_NAMES[badge] || name }));
      return { state: 1, data: { teams } };
    }
    if (action === 'club@getClubMembers') return { state: 1, data: { members: [] } };
    if (action === 'club@getClubTechInfo') return { state: 1, data: { techInfo: {} } };
    if (action === 'club@creatClub') return { state: 1, data: { state: 1 } };
    if (action === 'club@apply') return { state: 1, data: { state: 1 } };
    if (action === 'club@cancelApply') return { state: 1, data: { state: 1 } };
    if (action === 'club@quit') return { state: 1, data: { state: 1 } };
    if (action === 'club@fire') return unavailable(action, '该公会成员操作');
    if (action === 'club@changeClubName') return unavailable(action, '公会改名');
    if (action === 'club@setNotice') return { state: 1, data: { state: 1 } };
    if (action === 'club@setEnemyTeam') return unavailable(action, '设置公会宿敌');
    if (action === 'club@setIdolTeam') return { state: 1, data: { state: 1 } };
    if (action === 'club@increaseTechLv') return { state: 1, data: { state: 1 } };
    if (action === 'club@accept') return unavailable(action, '该公会成员操作');
    if (action === 'club@refuse') return unavailable(action, '该公会成员操作');
    if (action === 'club@invite') return unavailable(action, '该公会成员操作');
    if (action === 'club@acceptInvite') return unavailable(action, '该公会成员操作');
    if (action === 'club@appoint') return unavailable(action, '该公会成员操作');
    if (action === 'club@leavePost') return unavailable(action, '该公会成员操作');
    if (action === 'club@sendMsg') return unavailable(action, '公会聊天');
    if (action === 'club@getChellengeClubInfo') return { state: 1, data: { clubInfo: {} } };
    if (action === 'club@chellenge') return { state: 1, data: { state: 1, matchId: 'club_' + Date.now() } };
    if (action === 'club@buyChallengeTimes') return { state: 1, data: { state: 1 } };
    if (action === 'club@updateChellengeResult') return { state: 1, data: { state: 1 } };
    if (action === 'club@getPlayerMemberList') return { state: 1, data: { memberList: [] } };
    if (action === 'club@setPlayerMember') return { state: 1, data: { state: 1 } };
    if (action === 'club@cancelPlayerMember') return { state: 1, data: { state: 1 } };
    if (action === 'club@getClubPlayerMemberList') return { state: 1, data: { memberList: [] } };
    if (action === 'club@selfRecommend') return unavailable(action, '该公会成员操作');
    if (action === 'club@agentPresident') return unavailable(action, '该公会成员操作');
    if (action === 'club@acceptRecommend') return unavailable(action, '该公会成员操作');
    if (action === 'club@refuseRecommend') return unavailable(action, '该公会成员操作');
    if (action === 'club@applyMerge') return unavailable(action, '公会合并');
    if (action === 'club@cancelMergeApply') return unavailable(action, '公会合并');
    if (action === 'club@refuseMergeApply') return unavailable(action, '公会合并');
    if (action === 'club@acceptMergeApply') return unavailable(action, '公会合并');
    if (action === 'club@getDailyReward') return { state: 1, data: { state: 1, rewards: [] } };
    if (action === 'club@getResource') return { state: 1, data: { state: 1 } };
    if (action === 'club@cancelResource') return unavailable(action, '公会资源申请');
    if (action === 'club@applyResource') return unavailable(action, '公会资源申请');
    if (action === 'club@getGroupChellengeInfo') return { state: 1, data: { challengeInfo: {} } };
    if (action === 'club@getResourceApplyInfo') return { state: 1, data: { applyInfo: {} } };
    if (action === 'club@markGame') return { state: 1, data: { state: 1 } };
    // 兜底
    return { state: 1, data: { state: 1 } };
  }

  // ================================================================
  // kfleague@ / gmsKfLeague@ 跨服联赛
  // ================================================================
  if (action === 'gmsKfLeague@getInfo') return unavailable(action, '跨服联赛');
  if (action === 'gmsKfLeague@getReward') return unavailable(action, '跨服联赛领奖');
  if (action === 'gmsKfLeague@syncFormationData') return unavailable(action, '跨服联赛阵容同步');
  if (action === 'gmsKfLeague@getHistory') return { state: 1, data: { history: [] } };
  if (action === 'kfleague@getInfo') return unavailable(action, '跨服联赛');

  // ================================================================
  // kfcc@ 跨服冠军
  // ================================================================
  // e12cfa54:163–185、283–300、791 要求实际分组、轮次与 schedules。
  if (action === 'kfcc@getQualifyInfo' || action === 'kfcc@getGroupInfo' || action === 'kfcc@getPlayerSchedule') {
    return unavailable(action, '跨服冠军赛');
  }

  // ================================================================
  // member@ 未覆盖端点
  // ================================================================
  if (action === 'member@getCommunicateList') {
    return { state: 1, data: { list: [] } };
  }
  if (action === 'member@getCommunicateInfo') {
    return { state: 1, data: { communicateInfo: {} } };
  }
  if (action === 'member@communicate') {
    return { state: 1, data: { state: 1 } };
  }
  if (action === 'member@getCommunicateBaseAtt') {
    return { state: 1, data: { baseAtt: {} } };
  }
  if (action === 'member@getCommunicateBaseSkills') {
    return { state: 1, data: { skills: {} } };
  }
  // player.js 关闭 photoShareOpen，squad.js 返回 share=-1（noShare）。
  // 无有效分享订单时，不能凭 orderId 占用任务 24 或发钻。
  if (action === 'member@sharePhoto' || action === 'member@getShareReward') return unavailable(action, '合影分享奖励');
  if (action === 'member@getUnSignedMemberInfo') {
    const mid = parseInt(q.memberId || q.param1 || params[0]) || 0;
    const memberDB = getMemberDB();
    const def = (memberDB && memberDB.byId[mid]) || {};
    return {
      state: 1,
      data: {
        id: mid, name: def.name || '球员', pic: getPlayerPic(mid),
        quality: def.quality || 1, star: 0, type: def.type || 1,
        foot: def.foot || 'R', height: def.height || 180,
        ability: def.ability || 0, price: def.price || 0,
        baseAttr: def.baseAttr || {},
        skills: def.skills || {},
      }
    };
  }
  // cc9243c8:99、401 要求可选球队 list，费用与可选范围尚未核实。
  if (action === 'member@getMemberTeamList' || action === 'member@changeTeam') return unavailable(action, '球员更换队徽');
  if (action === 'member@getNpcMemberInfo') {
    // 图鉴/编辑器点开球员 → EditorMemberInfo（54e5cf90）→ 本端点。
    // 旧实现永远回一个假 NPC（名字「NPC球员」、全属性 50、skills={}）→
    // 「从图鉴点球员看不到具体真实信息」（2026-11-01 用户反馈）。
    // 现在按 memberId 取真实模板（members_db / MEMBER_DB），输出与球员详情同口径：
    // 基础属性、ability、星级/品质、号码技能、按品质裁剪的技能列表。
    const npcId = parseInt(q.npcId || q.param1 || params[0]) || 0;
    const gd = require('../game-data');
    const MDB = getMemberDB();
    let tpl = (MDB && MDB.getMemberData) ? MDB.getMemberData(npcId) : null;
    if (!tpl) {
      const rows = await db_get('members_db', { memberId: npcId });
      tpl = rows[0] || null;
    }
    if (!tpl) return { state: 0, data: { msg: '球员不存在' } };
    const qual = Number(tpl.quality) || 1;
    const line = tpl.type !== undefined ? Number(tpl.type) : gd.getPlayerLine(npcId);
    const st = gd.calcPlayerStats(qual, line);
    const ba = tpl.baseAttr || st;
    const name = tpl.name || gd.getPlayerName(npcId);
    const pic = getPlayerPic(npcId);
    const numSk = (tpl.skills && tpl.skills.num) || {};
    const numAction = parseInt(numSk.action) || 0;
    const skills = buildDetailSkillsArray(tpl.skills || {}, Number(tpl.star) || 0, qual, {
      selfName: relationOwner(tpl, tpl.skills), jerseyNum: numAction,
      recommandAdd: Number(tpl.recommandAdd) || 0, type: line,
    });
    return {
      state: 1,
      data: {
        id: npcId, memberId: npcId, name, realName: gd.getPlayerRealName(npcId), pic,
        clubs: gd.memberClubs(tpl), club: gd.memberClubs(tpl).join('、'),
        quality: qual, star: Number(tpl.star) || 0,
        maxStar: Number(tpl.maxStar) || ({ 1: 1, 2: 2, 3: 4, 4: 7, 5: 11, 6: 16 }[qual] || 16),
        type: line, memberType: line, foot: tpl.foot || 'R',
        specialMember: 0, teamBadge: '', zsFlag: 0,
        hp: ba.hp || st.hp, att: ba.att || st.att, def: ba.def || st.def,
        keep: ba.keep || st.keep, kick: ba.kick || st.kick,
        intercept: ba.intercept || st.intercept, endure: gd.potentialLevel(qual),
        pass: ba.pass || st.pass, resist: ba.resist || st.resist,
        ability: Number(tpl.ability) || gd.calcAbility(ba, line, qual),
        price: Number(tpl.price) || 0,
        // 客户端 showPlayerMainAttribute 会读 additionalX（nil 时有 or 0 兜底）
        additionalHp: 0, additionalAtt: 0, additionalDef: 0, additionalKeep: 0,
        additionalKick: 0, additionalIntercept: 0, additionalEndure: 0,
        additionalPass: 0, additionalResist: 0,
        skills,
      }
    };
  }

  // ================================================================
  // team@ 图鉴端点
  // ================================================================
  // 客户端图鉴页（球队/球员/教练三个分区）读的是：
  //   EditorController.handlerInfo: data.activeTeamNum / totalTeamNum /
  //   acviveMemberNum / totalMemberNum / activeCoachNum / totalCoachNum
  // 之前只返回 tuJianList，页面三个分区标题后面直接显示 nil。
  if (action === 'team@getBasicTuJianInfo') {
    const memberDB = getMemberDB();
    const all = memberDB ? Object.values(memberDB.byId) : [];
    const list = all.map(m => ({ id: m.memberId, name: m.name, quality: m.quality, pic: getPlayerPic(m.memberId) }));

    // 已签约球员数 / 客户端图鉴**实际能列出来的**球员数。
    // 2026-11-01 用户口径：图鉴显示全部可见模板（hide==false），共 4291 条
    //（Q1 184 / Q2 244 / Q3 336 / Q4 260 / Q5 536 / Q6 2731）。
    // 客户端补丁 Application.lua 去掉了原版「memberId 以 1/6 开头」的基准卡过滤；
    // 服务端分母必须同步，否则页面还是 255。
    const listableCount = all.filter(m => !m.hide).length || all.length;

    let signedCount = 0;
    try {
      const rows = await db_get('members', { userId }) || [];
      signedCount = new Set(rows.map(r => r.memberId)).size;
    } catch (e) {}

    // 教练：已拥有 / 教练表总数
    const { COACH_DB, getPlayerCoaches } = require('./coach');
    const owned = await getPlayerCoaches(userId);
    const coachOwn = new Set(owned.filter(c => COACH_DB[c.coachId]).map(c => Number(c.coachId))).size;
    const coachTotal = Object.keys(COACH_DB).length;

    // 球队图鉴：按联赛等级算（当前赛季等级 / 10 个等级）
    let leagueLv = 1;
    try {
      const lp = await db_get('league_progress', { userId });
      if (lp && lp[0]) leagueLv = lp[0].seasonLv || 1;
    } catch (e) {}

    return {
      state: 1,
      data: {
        tuJianList: list,
        totalNum: list.length,
        activeTeamNum: leagueLv,
        totalTeamNum: 10,
        acviveMemberNum: signedCount,
        totalMemberNum: listableCount,
        cheerIds: Object.keys(require('./cheer').CHEER_DB).map(Number),
        activeCoachNum: coachOwn,
        totalCoachNum: coachTotal,
      },
    };
  }
  if (action === 'team@getLeagueTuJianInfo') {
    // 球队图鉴：EditorLeagueTeamLayer.updateTeam（88edbc61:51-64）读的是
    // `data.teamInfo[1..8]`，每项 {teamId, teamName, badge, members[]}；
    // 点进某支球队后 EditorPlayerLayer.loadTeam 再用 members[].memberId 去模板里取人。
    // 旧实现忽略 leagueLv、每级回同一批 8 队 →「每一级联赛都是那些球队和球员」。
    // 现在按 leagueLv（Actions: editorTeamInfo = leagueLv=%s）返回对应等级的一套。
    const lvRaw = parseInt(q.leagueLv || q.param1) || parseInt(params[0]) || 1;
    const leagueLv = Math.max(1, Math.min(10, lvRaw));
    const teams = buildGalleryTeams(leagueLv);
    return { state: 1, data: {
      tuJianList: teams.map(t => ({ id: t.teamId, name: t.teamName, done: 1 })),
      teamInfo: teams,
      totalNum: 10,
      doneNum: leagueLv,
      leagueLv,
    }};
  }
  if (action === 'team@getHonorTuJianInfo') {
    // 教练图鉴：教练模板共 91 个（data/coaches.data.json），已签约的在 players.coaches 里
    let catalog = [];
    try {
      const fs = require('fs');
      const path = require('path');
      const text = fs.readFileSync(path.join(__dirname, '..', 'data', 'coaches.data.json'), 'utf8');
      catalog = text.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    } catch (e) { catalog = []; }

    let owned = [];
    try {
      const rows = await db_get('players', { userId });
      owned = (rows[0] && rows[0].coaches) || [];
    } catch (e) {}
    const ownedIds = new Set(owned.map(c => c.coachId || c.id));

    const { coachBadge } = require('./coach');
    const list = catalog.map(c => ({
      id: c.coachId,
      name: c.name || '',
      quality: c.quality || 1,
      type: c.type || 1,
      pic: c.pic || ('coach_' + c.coachId),
      teamBadge: coachBadge(c),
      owned: ownedIds.has(c.coachId) ? 1 : 0,
    }));
    const byQuality = {};
    list.forEach(c => { byQuality[c.quality] = (byQuality[c.quality] || 0) + 1; });

    return {
      state: 1,
      data: {
        tuJianList: list,
        totalNum: list.length,
        activeNum: ownedIds.size,
        qualityCount: byQuality,
      },
    };
  }

  // ================================================================
  // 系统端点
  // ================================================================
  if (action === 'reconnect') {
    return { state: 1, data: { sessionId: 'sess_' + userId } };
  }
  if (action === 'getSystemTime') {
    return { state: 1, data: { time: Date.now() } };
  }
  if (action === 'gm@gmcommand') return unavailable(action, 'GM 指令');
  if (action === 'getReport' || action === 'uploadReport') return unavailable(action, '战报上传与查询');
  if (action === 'statistic@helpEntered') {
    return { state: 1, data: { state: 1 } };
  }
  // 1bec1658:13，只看外层 state 就会显示兑换成功。
  if (action === 'gift@getGiftByCode') return unavailable(action, '礼包码兑换');

  // ================================================================
  // push@ 兜底（push.js 已覆盖，这里作为安全网）
  // ================================================================
  if (action.startsWith('push@')) return { state: 1, data: {} };

  // ================================================================
  // player@ 变体（player.js 未覆盖的）
  // ================================================================
  if (action === 'player@getChatCacheInfo') return { state: 1, data: { chatCache: {} } };

  // ================================================================
  // 其他未匹配端点 — 返回合理默认值
  // ================================================================

  // 世界赛变体
  if (action === 'worldCup@getTeamsInfo') return { state: 1, data: { chooseTeamState: 0, leftTime: 86400, resetCost: 100, worldCupScore: 0, myTeam: null } };
  if (action === 'worldCup@chooseTeam') return { state: 1, data: { state: 1 } };
  if (action === 'worldCup@getDynamic') return { state: 1, data: { dynamic: [] } };
  if (action === 'worldCup@getMatchSchedule') return { state: 1, data: { schedules: [] } };
  if (action === 'worldCup@getRankInfo') return { state: 1, data: { rankList: [] } };
  if (action === 'worldCup@resetTeam') return { state: 1, data: { state: 1 } };
  if (action === 'worldCup@fight') return { state: 1, data: { state: 1, matchId: 'wc_' + Date.now() } };
  if (action === 'worldCup@updateFightResult') return { state: 1, data: { state: 1 } };
  if (action === 'worldCup@getGroupRankInfo') return { state: 1, data: { groupRank: [] } };
  if (action === 'worldCup@getWorldCupRule') return { state: 1, data: { rule: '' } };
  if (action === 'worldCup@upgradeInGroup') return { state: 1, data: { state: 1 } };
  if (action === 'worldCup@getGroupRankReward') return { state: 1, data: { state: 1, rewards: [] } };
  if (action === 'worldCup@markGame') return { state: 1, data: { state: 1 } };
  if (action === 'worldCup@getShopInfo') return { state: 1, data: { championPoint: 0, items: [] } };

  // groupmatch / yaZhouBei
  // 9af08782:158、5d5bf6d1:57 直接遍历 matchs。淘汰赛 643b2595:117 还需要真实轮次。
  if (action === 'groupmatch@getSchedule' || action === 'yaZhouBei@getSchedule') return { state: 1, data: { matchs: [] } };
  if (action === 'yaZhouBei@startTaoTai' || action === 'yaZhouBei@getTaoTaiSchedule') return unavailable(action, '亚洲杯淘汰赛');
  if (action === 'yaZhouBei@reSet') return unavailable(action, '亚洲杯重置');
  if (action === 'yaZhouBei@getRank') return { state: 1, data: { teams: [] } };

  // ================================================================
  // pvp@getList — 玩家竞技列表
  // 客户端 PVPMatchList.setupPVPMatchList 读 data.playerPvp（state/signTime/signCd/uuid/
  // opponent{host,port,matchId}/seasonId），缺了整页空白。真实实时对战需要独立匹配服，
  // 这里先回「未报名」状态让入口可用：面板可见、点进去走 pvp@signUp。
  // ================================================================
  if (action === 'pvp@getList') {
    const pvpPlayers = await db_get('players', { userId });
    const pp = pvpPlayers[0] || {};
    return { state: 1, data: {
      seasonId: Math.floor(Date.now() / (7 * 86400000)),
      playerPvp: {
        state: pp.pvpState || 0,
        signTime: pp.pvpSignTime || 0,
        signCd: 0,
        uuid: '',
        opponent: { host: '', port: 0, matchId: '' },
      },
    }};
  }

  // ================================================================
  // pvp@getPvpInfo — 天梯赛面板
  // 客户端 showPvpInfo（c0c28f4f:405-593）读：
  //   pvpFuncOpen / hasSignUp / signZoneInfo[] / chests[]{position,state,cd,drop} /
  //   point / lv / legendPoint / formationName / championcupRank / worldRank
  // 报名前（pvpZone 未设置）：pvpFuncOpen=true 且 hasSignUp=false → 客户端弹「选赛区」面板
  //   （showSelectZone → setupZoneInfo 读 signZoneInfo[i].zoneId / signNum）；
  // 报名后：hasSignUp=true → 不再弹赛区，面板显示积分/等级/4 个宝箱位（暂无宝箱数据 → 「未开启」）。
  if (action === 'pvp@getPvpInfo') {
    const pvpPlayers = await db_get('players', { userId });
    const p = pvpPlayers[0] || {};
    const zone = parseInt(p.pvpZone) || 0;
    const seed = String(userId).split('').reduce(function (a, c) { return (a * 31 + c.charCodeAt(0)) >>> 0; }, 7);
    const base = {
      pvpFuncOpen: true,
      chests: [],
      point: p.pvpPoint || 0,
      lv: p.pvpLv || 1,
      legendPoint: p.pvpLegendPoint || 0,
      formationName: '',
      championcupRank: 0,
      worldRank: -1,
      // 战绩面板 showMatchHistory（c0c28f4f:754-782）读 _pvpInfo.win / .fail 算胜率，缺了会 nil 相加
      win: p.pvpWin || 0,
      fail: p.pvpFail || 0,
      draw: p.pvpDraw || 0,
    };
    if (!zone) {
      return { state: 1, data: Object.assign({}, base, {
        hasSignUp: false,
        signZoneInfo: [
          { zoneId: 1, signNum: 1200 + (seed % 800) },
          { zoneId: 2, signNum: 600 + (seed % 400) },
        ],
      }) };
    }
    return { state: 1, data: Object.assign({}, base, { hasSignUp: true, signZoneInfo: [] }) };
  }

  // 匹配对手：客户端 Button_enroll（界面上就是「匹配对手」）→ registPvpMatch
  //   → actions.registPvp → pvp@signUp；成功后 registPvpHandler（c0c28f4f:922-926）
  //   只看 state，然后 pushPanel(Interfaces.PVPMatch) 打开「匹配对手中」面板。
  //
  // ⚠ 2026-10-28 结论：真正开始比赛这一步做不了，卡在架构而不是工作量：
  //   匹配成功的方式是服务端**主动推送** `push@pvp`（PVPMatch 面板只等推送、不轮询），
  //   推送里带 `pvpInfo{uuid,host,port,matchId,playerPoint,opponentPoint}`，
  //   客户端据此创建 PVPConnWidget 去连 host:port 打**实时 PVP**（见 9427d902:299-311）。
  //   我们的私服用 HTTP 请求/响应桥接，没有推送通道，也没有 PVP 中继服务。
  //   所以这里维持明确拒绝，避免把玩家丢进一个永远等不到对手的死界面。
  //   要做完天梯赛，需二选一：① 实现 PVP 中继协议；② 客户端补丁把天梯赛改走 PVE 比赛流程。
  if (action === 'pvp@signUp') {
    return { state: 0, data: { msg: '天梯赛实时对战服务尚未开放，敬请期待' } };
  }
  // 取消匹配：PVPMatch 面板 onCancelSign 读 data.isCancel（9427d902:290-293），
  // 置 true 才会关闭面板；这条留着防止玩家卡在匹配中界面
  if (action === 'pvp@cancelSign') {
    return { state: 1, data: { isCancel: true } };
  }

  // ================================================================
  // 公会（球队公会）—— 客户端 UnionsController（hash 93678436…:18-28）
  //   第一步 club@getClubsId 必须回 { createClubCost, clubId:[...] }：
  //   `slot0.unionsIDs = data.clubId` 之后直接 `table.concat(slot0.unionsIDs, ",")`，
  //   clubId 缺失就是 `bad argument #1 to 'concat' (table expected, got nil)`，整页渲染中断。
  // 私服还没有公会数据，给空数组 + 建会费用占位，保证页面能进、不崩。
  // TODO_VERIFY createClubCost：原服数值无从查证，先给 50000（客户端只用来显示价格）
  if (action === 'club@getClubsId') return { state: 1, data: { createClubCost: 50000, clubId: [] } };
  if (action === 'club@getClubs') return { state: 1, data: { clubs: [] } };
  if (action === 'club@apply') return { state: 0, data: { msg: '暂无可加入的公会' } };
  if (action === 'club@quit') return { state: 1, data: { state: 1 } };

  // ================================================================
  // 推送设置 —— 客户端 SettingLayer（hash 27a4c093…:16-30）读 data.setting[]，
  // 每条要 { pushId, tip, isOpen }：`pairs(data.setting)` 缺表直接
  // `bad argument #1 to 'pairs' (table expected, got nil)` 崩掉整页。
  // updateSettingItem 再用 item.tip 当行标题、item.pushId 当开关 tag。
  if (action === 'player@getPushSetting') {
    const [player] = await db_get('players', { userId });
    const flags = player?.pushStr || '1101';
    const tips = ['比赛开始提醒', '体力恢复提醒', '好友消息提醒', '活动开启提醒'];
    const setting = tips.map((tip, i) => ({ pushId: i + 1, tip, isOpen: flags[i] === '1' }));
    return { state: 1, data: { setting } };
  }
  // 27a4c093:17–34、79–83，按 pushId 拼接 0/1。只保存本地偏好，不注册推送。
  if (action === 'player@setPush') {
    const pushStr = q.pushStr ?? q.param1 ?? params[0];
    if (typeof pushStr !== 'string' || !/^[01]{4}$/.test(pushStr)) return { state: 0, data: { msg: '推送设置无效' } };
    if (!await db_update('players', { userId }, { pushStr })) return { state: 0, data: { msg: '球队不存在' } };
    return { state: 1, data: { state: 1 } };
  }

  // 战绩列表：客户端 showMatchHistory（c0c28f4f:754-782）先 `table.sort(data.record, ...)`，
  // 字段名必须是 `record`（stubs 里给的 `fightRecord` 对不上，缺 record 会 table.sort(nil) 崩）
  if (action === 'pvp@getFightRecord') return { state: 1, data: { record: [] } };

  // cc@ 冠军联赛
  // 2aea5a0f:244-284 要求真实赛季和连接参数。空对象会触发 gameInfo.data 空引用。
  if (action === 'cc@getGameInfo') return unavailable(action, '冠军联赛');
  if (action === 'cc@getQuizInfo') return unavailable(action, '冠军联赛竞猜');
  if (action === 'cc@getShopInfo' || action === 'cc@getShopState' || action === 'cc@openBuffShop') {
    return unavailable(action, '冠军联赛增益商店');
  }
  if (action === 'cc@playQuiz') return unavailable(action, '冠军联赛竞猜');
  if (action === 'cc@buyEffect') return unavailable(action, '冠军联赛增益购买');
  if (action === 'cc@getQuizReward') return unavailable(action, '冠军联赛竞猜领奖');
  if (action === 'cc@getCCupSchedule') return unavailable(action, '冠军联赛赛程');
  if (action === 'cc@syncFormationData') return unavailable(action, '冠军联赛阵容同步');
  // 赛区奖励预览：客户端 setupZoneInfo（c0c28f4f:634-645）读 data.reward[i]（i=1..6），
  // 缺 reward 会 `data.reward[4]` 索引 nil 报错；空数组时 6 个奖励位自动隐藏
  if (action === 'cc@getRewardInfo') return { state: 1, data: { reward: [] } };
  // c0c28f4f:648-669 的冠军赛报名没有开放赛季，不能写成 pvp@signUp 的天梯赛区。
  if (action === 'cc@signUp') return unavailable(action, '冠军联赛报名');
  if (action === 'cc@getChampionHistory') return { state: 1, data: { list: [] } };
  if (action === 'cc@enterGame') return unavailable(action, '冠军联赛对战');
  if (action === 'cc@getHistoryFinalSchedule') return unavailable(action, '冠军联赛决赛回顾');

  return null;
}

module.exports = { handle };
