'use strict';
// ============================================================
// pve@ — PVE 联赛（生涯模式）
// 客户端消费逻辑见 decompiled_1/enterArmy_caller_full.lua
//                decompiled_1/915a64b9442e79c7d84c325d23b82d89.lua
//                decompiled_2/0958f7357de850121db7c85c57262e9b.lua
// ============================================================
const { matchKits } = require('../match-kits');
const { randomInt } = require('node:crypto');
const fs = require('fs');
const path = require('path');
const { db_get, db_add, db_update, db_upsert, getPlayerResources } = require('../db');
const { getFull11Players, buildMatchMember, buildEngineMember, applyTeamExp, formationXToCol, formationLineToRow, getNPCFormation, NPC_FORMATION_ID, generateOpponent, getFormationById, getFormationInfo, FORMATION_TEMPLATES, assignFormationPositions, MEMBER_DB, ensureMemberDB, isTutorialGuideStep, TUTORIAL_FORMATION_ID } = require('../game-data');
const { rosterCard, rosterInventory } = require('./squad');
const { leagueMatchExp } = require('../progression-config');
const { generateMatchTurns, getMS, resetMS, setMatchContext, getMatchContext, clearMatchContext, assignMarking, calcPossession, seedMatchRoster } = require('../match-engine');
const { getCheerDataForMatch, matchCheerEffect, buildCheerHud } = require('./cheer');
const { normalizeBadge, playerBadge } = require('../badges');
const { applyCoachClubBonus, allEquipDefs } = require('../game-data');
const { applyCoachAttrToMembers, getCoachDataForMatch, buildCoachForMatch, COACH_DB, ensureCoachDB } = require('./coach');
const { addMail } = require('./mail');

// ---- 加载啦啦队模板 ----
let CHEER_DB = {};
try {
  const cheerPath = path.join(__dirname, '..', 'data', 'cheers.data.json');
  const cheerLines = fs.readFileSync(cheerPath, 'utf8').trim().split('\n').filter(Boolean);
  cheerLines.forEach(line => { const c = JSON.parse(line); CHEER_DB[c.cheerId] = c; });
  console.log('[PVE] Loaded ' + Object.keys(CHEER_DB).length + ' cheer templates');
} catch (e) { console.log('[PVE] cheers.data.json not available:', e.message); }

// ---- 虚拟 NPC 球员：属性为真实球员 10%，无技能 ----
// line: 0=GK, 1=DF, 2=MF, 3=AM, 4=FW
const NPC_POS_NAMES = { 0: 'GK', 1: 'DF', 2: 'CM', 3: 'AM', 4: 'FW' };
const NPC_POS_CN = { 0: '门将', 1: '后卫', 2: '中场', 3: '前腰', 4: '前锋' };

function buildVirtualNPCMember(line, x, npcLv, npcIdx, posIdx) {
  const mid = 900000 + npcIdx * 100 + posIdx;
  const quality = Math.max(1, Math.min(6, npcLv));
  // 真实基础属性（quality=1 时 hp=250, att=170 等），取 10%
  const base = {
    hp: 200 + quality * 50,
    att: 150 + quality * 20,
    def: 150 + quality * 20,
    keep: 80 + quality * 40,
    kick: 120 + quality * 20,
    intercept: 140 + quality * 20,
    endure: 160 + quality * 20,
    pass: 140 + quality * 20,
    resist: 150 + quality * 20,
  };
  // 按位置加成
  if (line === 0) { base.keep += 100; base.kick -= 30; base.att -= 30; base.def += 30; }
  else if (line === 1) { base.def += 50; base.keep -= 30; base.intercept += 30; }
  else if (line === 2) { base.pass += 30; base.intercept += 20; base.endure += 20; }
  else if (line === 3) { base.att += 50; base.kick += 30; base.def -= 20; }
  // 取 10%
  const stat = {};
  for (const [k, v] of Object.entries(base)) {
    stat[k] = Math.max(1, Math.round(v * 0.1));
  }
  const posName = NPC_POS_NAMES[line] || 'CM';
  const col = formationXToCol(x);
  const ability = Math.round(stat.hp * 0.5 + stat.att * 1.5 + stat.def * 1.2 + stat.keep * 0.8 + stat.kick + stat.intercept + stat.endure * 0.8 + stat.pass + stat.resist * 0.8);
  return {
    id: mid, memberId: mid, name: '对手' + NPC_POS_CN[line] + (posIdx > 0 ? posIdx : ''),
    pic: String(quality), num: posIdx + 1,
    hp: stat.hp, att: stat.att, def: stat.def,
    keep: stat.keep, kick: stat.kick, intercept: stat.intercept,
    endure: stat.endure, pass: stat.pass, resist: stat.resist,
    ability, quality, star: 1, line, x: col,
    posName, position: posName, zsFlag: 0, foot: 'R',
    skills: [], equipSkills: [], rawSkills: {},
    maxhp: stat.hp, maxStar: 3,
    skillAwake: 0, zs: 0, worthLv: quality,
    sceneEffect: null, coopEffect: null, goldenSkills: null, equipSlots: null,
    rightFoot: true, rightLine: true,
    type: 0, enemyLine: 0, yellowCard: 0, specialMember: 0,
  };
}

// ---- NPC 联赛球队阵容 ----
// 2026-10-29 重构：旧实现是「真实属性 10% + 品质被 npcLv 钳到 1..6 + 无技能」，
// 与球员模板完全不是一个量级。现在统一走 opponent-model（关卡曲线 + 真实 11 人阵容块）。
function buildVirtualNPCTeam(npcIdx, seasonLv, formation) {
  const OM = require('../opponent-model');
  const PC = require('../progression-config');
  const tier = Math.max(1, Math.min(PC.LEAGUE_DIFFICULTY.length, Math.floor(Number(seasonLv) || 1)));
  const perMember = PC.leagueOpponentAbility(seasonLv);
  const info = OM.describe(perMember);
  const slots = (formation || []).map(p => ({ line: p.line, x: p.x }));
  const lineup = OM.buildLineup({
    slots: slots.length ? slots : PC.NPC_SLOTS,
    growth: { chapter: Math.round(tier * 3.2), difficulty: PC.LEAGUE_DIFFICULTY[tier - 1], equipment: allEquipDefs },
    ability: perMember,
    squad: OM.pickSquad('league:' + (npcIdx || 0), { hiddenOnly: true }),
    quality: info.quality,
    star: info.star,
    seed: 'league:' + (npcIdx || 0) + ':' + (seasonLv || 1),
  });
  return lineup.members.map(p => buildMatchMember(p));
}

// ============================================================
// 大师联赛比赛上下文（2026-11-01 用户问题3/5）
// ------------------------------------------------------------
// 备战页（formation@getFormation, formationType=2）与真正开赛（pve@playGame）必须
// **完全同一套**对手/阵型/球员/队徽，否则会出现：
//   「上半场和备战页面的阵型不一样」「对方的阵型在备战页不显示」「球员又都不一样」。
// 旧实现里 playGame 自己建一套（联赛 NPC），备战页却把 args=matchId 当成排位赛 rank 解析
// （args 没有 ';' → _isArenaArgs1=true → 生成 rank 800 的机器人），两边必然对不上。
// 这里统一成一个入口，两边都调它。
// ============================================================
async function buildLeaguePrepare(userId, lp) {
  await ensureMemberDB();
  await ensureCoachDB();
  lp = lp || await getOrCreateLeagueProgress(userId);
  const round = (lp.wins || 0) + (lp.draws || 0) + (lp.losses || 0) + 1;
  const npcTeams = lp.npcTeams && lp.npcTeams.length > 0 ? lp.npcTeams : initNPCTeams(lp.seasonLv);
  const opponentIdx = (round - 1) % npcTeams.length;
  const opponent = npcTeams[opponentIdx] || npcTeams[0] || {};

  const rows = await db_get('members', { userId });
  const rows2 = await db_get('players', { userId });
  const playerData = rows2[0] || {};
  const playerStep = (playerData.guideStep || 't1').split('|')[0];
  // 阵型口径与 formation@getFormation/getPrepareFormation 完全一致（玩家换过阵型以玩家为准）
  const playerFormationId = (isTutorialGuideStep(playerData.guideStep) && !playerData.formationChanged ? TUTORIAL_FORMATION_ID : 0)
    || Number(playerData.formationId) || 1;
  const full11 = getFull11Players(playerStep, rows.filter(m => m.isSigned), playerFormationId, playerData.formationMembers, playerData.legendEquips);
  const pveFORM = getFormationById(playerFormationId);
  const pveFormPos = assignFormationPositions(pveFORM);
  const attMembers = full11.map((s, i) => {
    const m = buildEngineMember(Object.assign({}, s, { posName: pveFormPos[i] }), full11);
    const r = Object.assign({}, m, {
      id: m.memberId, clothes: String((i % 6) + 1),
      y: formationLineToRow(m.line), resistX: m.x,
      isOpen: true, isInMatch: true, isSelf: true, openLv: 1,
      rightFoot: true, rightLine: true, celebrate: '',
      lineInfo: { x: m.x, line: m.line },
    });
    return r;
  });

  // 联赛对手：虚拟 NPC 阵容（与 buildVirtualNPCTeam 同一套），阵型取 NPC 默认
  const npcPositions = getNPCFormation(pveFORM);
  const npcIdx = opponent.npcIdx !== undefined ? opponent.npcIdx : opponentIdx;
  const defRaw = buildVirtualNPCTeam(npcIdx, lp.seasonLv || 1, npcPositions);
  const defMembers = defRaw.map((m, i) => Object.assign({}, m, {
    // 3c982da6 检查 ~= 0。915a64b9 优先取非空客队任务表，即使全零也遮住玩家。
    // 只禁 NPC 的任务采集，保留号码、numSkillOpen 与战斗技能。
    numberSkillTask: 0,
    isSelf: false, clothes: String((i % 6) + 1),
    y: formationLineToRow(m.line), resistX: m.x, celebrate: '',
  }));

  attMembers.forEach(p => delete p.lineInfo);
  defMembers.forEach(p => delete p.lineInfo);
  assignMarking(attMembers, defMembers);
  assignMarking(defMembers, attMembers);

  const coachData = await getCoachDataForMatch(userId);
  applyCoachClubBonus(attMembers, coachData.clubBonus);
  applyCoachAttrToMembers(attMembers, coachData.coachs, coachData.guildTech);
  const possession = calcPossession(attMembers, defMembers);
  const turns = generateMatchTurns(possession.controlRate, 3);
  const pFormInfo = getFormationInfo(playerFormationId);
  const nFInfo = getFormationInfo(NPC_FORMATION_ID);
  const opponentTeamName = opponent.name || '未知球队';
  const npcCoach = buildNPCCoach(opponent.lv || 1);
  return {
    npcCoaches: npcCoach.id ? [npcCoach] : [],
    lp, round, opponent, npcTeams, opponentIdx, coachData,
    attMembers, defMembers, full11, playerStep,
    frozenGear: require('../game-data').matchLegendSkills(rows,playerData.legendEquips),
    playerFormationId, formationId: playerFormationId,
    defFormationId: NPC_FORMATION_ID,
    pFormInfo, nFInfo,
    possession, turns,
    playerData,
    playerTeamName: lp.clubName || playerData.name || '本地球队',
    opponentTeamName,
    oppBadge: normalizeBadge(opponent.badge, 'league:' + opponentTeamName + ':' + npcIdx),
    selfBadge: playerBadge(playerData.badge || playerData.clubBadge, userId),
  };
}

// ---- NPC 教练（从 COACH_DB 按 lv 选一个） ----
function buildNPCCoach(npcLv) {
  if (!COACH_DB || Object.keys(COACH_DB).length === 0) return {};
  const coaches = Object.values(COACH_DB);
  const idx = (npcLv - 1) % coaches.length;
  const tpl = coaches[idx];
  return buildCoachForMatch({
    id: tpl.coachId, coachId: tpl.coachId, name: tpl.name, pic: tpl.pic,
    quality: tpl.quality, appointType: 1, formationId: tpl.formationId || 442,
    skills: tpl.skills || [], breakSkill: tpl.breakSkill || [],
  });
}

// ---- NPC 啦啦队（从 CHEER_DB 按 lv 选一个） ----
function buildNPCCheer(npcLv) {
  const allCheers = Object.values(CHEER_DB);
  if (allCheers.length === 0) return { cheerLeading: [], cheers: [], cheerEffect: {} };
  const idx = (npcLv - 1) % allCheers.length;
  const tpl = allCheers[idx];
  const skillArray = (tpl.skills || []).map(s => ({
    id: s.skillNo, name: s.name, type: s.type, action: s.action, effect: matchCheerEffect(s.action, s.effect),
  }));
  const cheerEffect = {};
  for (const s of (tpl.skills || [])) {
    if (s.type === 'GuestBuff') {
      for (const [attr, val] of Object.entries(s.effect)) {
        cheerEffect[attr] = (cheerEffect[attr] || 0) + val;
      }
    }
  }
  const cheerEntry = { id: tpl.cheerId, name: tpl.name, location: 1, quality: tpl.quality || 1, lv: tpl.lv || 0, skillArray };
  return {
    cheerLeading: [cheerEntry],
    cheers: [{ id: tpl.cheerId, name: tpl.name, pic1: tpl.pic1 || '', pic2: tpl.pic2 || '', quality: tpl.quality || 1 }],
    cheerEffect,
  };
}

// ---- NPC 联赛球队：10 级 × 7 支真实俱乐部（badge 用 1.apk 真实 token）----
// 原版大师联赛是真实球队/球员，旧实现用「红星联队/蓝鹰FC」占位 + badge '1'..'40'
// 全落通用 FC 徽章。这里换成真实俱乐部，badge 直接走 normalizeBadge 白名单。
const NPC_TEAMS = [
  // F 级：西甲中下游
  { name: '莱万特', badge: 'levante', lv: 1 }, { name: '埃瓦尔', badge: 'eibar', lv: 1 },
  { name: '格拉纳达', badge: 'granada', lv: 1 }, { name: '拉斯帕尔马斯', badge: 'las-palmas', lv: 1 },
  { name: '巴列卡诺', badge: 'rayo-vallecano', lv: 1 }, { name: '希洪竞技', badge: 'sporting', lv: 1 },
  { name: '赫塔菲', badge: 'getafe', lv: 1 },
  // E 级
  { name: '塞尔塔', badge: 'celta', lv: 2 }, { name: '西班牙人', badge: 'espanyol', lv: 2 },
  { name: '拉科鲁尼亚', badge: 'deportivo', lv: 2 }, { name: '皇家贝蒂斯', badge: 'betis', lv: 2 },
  { name: '瓦伦西亚', badge: 'valencia', lv: 2 }, { name: '塞维利亚', badge: 'sevilla', lv: 2 },
  { name: '比利亚雷亚尔', badge: 'villarreal', lv: 2 },
  // D 级
  { name: '毕尔巴鄂竞技', badge: 'ath-club', lv: 3 }, { name: '毕尔巴鄂', badge: 'athletic', lv: 3 },
  { name: '马德里竞技', badge: 'atletico', lv: 3 }, { name: '巴塞罗那', badge: 'barcelona', lv: 3 },
  { name: '皇家马德里', badge: 'real-madrid', lv: 3 }, { name: '摩纳哥', badge: 'monaco', lv: 3 },
  { name: '波尔图', badge: 'porto', lv: 3 },
  // C 级
  { name: '拜仁慕尼黑', badge: 'bayern', lv: 4 }, { name: '多特蒙德', badge: 'dortmund', lv: 4 },
  { name: '勒沃库森', badge: 'leverkusen', lv: 4 }, { name: '沃尔夫斯堡', badge: 'wolfsburg', lv: 4 },
  { name: '尤文图斯', badge: 'juventus', lv: 4 }, { name: 'AC米兰', badge: 'milan', lv: 4 },
  { name: '国际米兰', badge: 'inter', lv: 4 },
  // B 级
  { name: '那不勒斯', badge: 'napoli', lv: 5 }, { name: '拉齐奥', badge: 'lazio', lv: 5 },
  { name: '佛罗伦萨', badge: 'fiorentina', lv: 5 }, { name: '乌迪内斯', badge: 'udinese', lv: 5 },
  { name: '曼彻斯特联', badge: 'manutd', lv: 5 }, { name: '切尔西', badge: 'chelsea', lv: 5 },
  { name: '阿森纳', badge: 'arsenal', lv: 5 },
  // A 级
  { name: '利物浦', badge: 'liverpool', lv: 6 }, { name: '曼彻斯特城', badge: 'mancity', lv: 6 },
  { name: '托特纳姆热刺', badge: 'tottenham', lv: 6 }, { name: '埃弗顿', badge: 'everton', lv: 6 },
  { name: '本菲卡', badge: 'benfica', lv: 6 }, { name: '阿贾克斯', badge: 'ajax', lv: 6 },
  { name: '费耶诺德', badge: 'feyenoord', lv: 6 },
  // S 级
  { name: '凯尔特人', badge: 'celtic', lv: 7 }, { name: '加拉塔萨雷', badge: 'galatasaray', lv: 7 },
  { name: '费内巴切', badge: 'fenerbahce', lv: 7 }, { name: '泽尼特', badge: 'zenit', lv: 7 },
  { name: '埃因霍温', badge: 'psv', lv: 7 }, { name: '博卡青年', badge: 'boca', lv: 7 },
  { name: '上海', badge: 'shanghai', lv: 7 },
  // 冠军 1 星
  { name: '山东', badge: 'shandong', lv: 8 }, { name: '上港', badge: 'shanggang', lv: 8 },
  { name: '北京', badge: 'beijing', lv: 8 }, { name: '广州', badge: 'guangzhou', lv: 8 },
  { name: '天津', badge: 'tianjin', lv: 8 }, { name: '河南', badge: 'henan', lv: 8 },
  { name: '重庆', badge: 'chongqing', lv: 8 },
  // 冠军 2 星
  { name: '江苏', badge: 'jiangsu', lv: 9 }, { name: '长春', badge: 'changchun', lv: 9 },
  { name: '辽宁', badge: 'liaoning', lv: 9 }, { name: '石家庄', badge: 'shijiazhuang', lv: 9 },
  { name: '富力', badge: 'fuli', lv: 9 }, { name: '申鑫', badge: 'shenxin', lv: 9 },
  { name: '上海二队', badge: 'shanghaiFake', lv: 9 },
  // 超神
  { name: '皇家马德里', badge: 'real-madrid', lv: 10 }, { name: '巴塞罗那', badge: 'barcelona', lv: 10 },
  { name: '拜仁慕尼黑', badge: 'bayern', lv: 10 }, { name: '曼彻斯特联', badge: 'manutd', lv: 10 },
  { name: '尤文图斯', badge: 'juventus', lv: 10 }, { name: '利物浦', badge: 'liverpool', lv: 10 },
  { name: 'AC米兰', badge: 'milan', lv: 10 },
];

// ---- 赞助商定义 ----
// 客户端期望格式: {sponsorId, pic, reward: [{type, num}], leftSeason}
// pic: 图片编号，对应 common/ad/qiuyi_%s.png（球衣）和 common/ad/%s.png（广告）
// 结构依据（9game/18touch 2015-2016 攻略）：
//   胸前广告（main）= 签约年限 1年/3年，签约金只在签约首季发放（邮件）
//   品牌赞助（vice）= 「每完成1场」/「每获胜1场」两种结算方式
// 数值原服不可得（TODO_VERIFY），按联赛等级 scale=1+0.5*(lv-1) 递增：
//   main 1年 60万、3年 150万（1年*3 > 3年，符合攻略「1年*3>3年」）
//   vice 每场 5万、每胜 10万
// reward.type: DropType — gold=1, diam=2, exp=3, player=4, equip=5, energy=6
function getSponsors(seasonLv) {
  const lv = Math.max(1, Number(seasonLv) || 1);
  const scale = 1 + 0.5 * (lv - 1);
  const main1 = Math.round(600000 * scale);
  const main3 = Math.round(1500000 * scale);
  const vicePre = Math.round(50000 * scale);
  const viceWin = Math.round(100000 * scale);
  return {
    main: [
      { sponsorId: 1, pic: '1', reward: [{ type: 1, num: main1 }], leftSeason: 1, mode: 'season', title: '胸前广告（1年）' },
      { sponsorId: 2, pic: '2', reward: [{ type: 1, num: main3 }], leftSeason: 3, mode: 'season', title: '胸前广告（3年）' },
    ],
    // bafd5e00 按数组下标显示。原 UI 左侧固定“每获胜1场”，右侧“每完成1场”。
    vice: [
      { sponsorId: 4, pic: '4', reward: [{ type: 1, num: viceWin }], leftSeason: 1, mode: 'win', title: '品牌赞助（每获胜1场）' },
      { sponsorId: 3, pic: '3', reward: [{ type: 1, num: vicePre }], leftSeason: 1, mode: 'pre', title: '品牌赞助（每完成1场）' },
    ],
  };
}
const SPONSORS = getSponsors(1);

// 三季从签约当季算起。旧档仅在仍有主约时沿用签约季，首次换季前补记原档位。
// 不从历史邮件复活已清空的合同。副约仍按当季档位单独签订。
function currentMainContract(lp) {
  if (integer(lp.sponsorMain) !== 2) return null;
  const season = integer(lp.seasonNum);
  const start = integer(lp.sponsorSeason ?? season);
  const level = integer(lp.sponsorLevel ?? lp.seasonLv);
  if (start < 1 || start > season || !leagueMatchExp(level)) return null;
  const offer = getSponsors(level).main.find(m => m.sponsorId === 2);
  const leftSeason = offer.leftSeason - (season - start);
  if (leftSeason <= 0) return null;
  return { start, level, offer: { ...offer, leftSeason, locked: true } };
}

// ---- 联赛段位体系（与客户端 League_getDisplayInfo 对齐） ----
const LEAGUE_LEVELS = [
  null,
  { name: 'F',    color: '#ffffff', key: 'lvF' },
  { name: 'E',    color: '#45ab0e', key: 'lvE' },
  { name: 'D',    color: '#00a9fc', key: 'lvD' },
  { name: 'C',    color: '#cb41d0', key: 'lvC' },
  { name: 'B',    color: '#df4a24', key: 'lvB' },
  { name: 'A',    color: '#ffff00', key: 'lvA' },
  { name: 'S',    color: '#fa9900', key: 'lvS' },
  { name: 'SS',   color: '#cb41d0', key: 'lvChampions' },
  { name: 'SSS',  color: '#df4a24', key: 'lvChampions1' },
  { name: 'SSSS', color: '#fa9900', key: 'lvChampions2' },
];

function getLeagueLevelInfo(lv) {
  return LEAGUE_LEVELS[Math.min(lv, LEAGUE_LEVELS.length - 1)] || LEAGUE_LEVELS[1];
}

// ---- drop 类型（与客户端 Match.dropType 对齐） ----
const DROP_TYPE = { gold: 1, diam: 2, exp: 3, player: 4, equip: 5, energy: 6, winScore: 22 };

// ==== 冠军点（winScore / championPoint）产出口径 ====
// 客户端唯一线索是资源说明文案（decompiled_1apk/hash/a1a602dd2cff4247c6f27a630c04b1e0.lua）：
//   :130  tips.res.winScore = "球队特殊资源，可通过冠军联赛和极限中国比赛获得，可在最佳传奇模块中进行使用。"
//   :171  campaign.xflj.winScore = "冠军点"        :1858 pvp.drop.championPoint = "冠军点数"
// 「冠军联赛」= 联赛等级 >= 8：leagueMatch.lv.8/9/10 三个等级的名字都是「冠军联赛」（同文件 :347/:604/:396，
//   lv.11 是「超神联赛」），LeagueLv 定义见 decompiled_1apk/hash/4e4b2ce3bfb53eb3227fb9925b6d3af1.lua:345-354。
// 消费端在「最佳传奇」（champion@*）：兑换商店标价 500~2000 冠军点，解锁球员/教练也是冠军点。
// TODO_VERIFY: 每场/每赛季具体给多少点，客户端没有任何依据（这本来就是服务端配置，原服已不可得）。
//   下面的数值是按「兑换商店最便宜一档 500 点 ≈ 打一个赛季」自定的档位，需要实机手感回调。
const CHAMPION_LV_MIN = 8;             // = LeagueLv.lvChampions（客户端 4e4b2ce3:354）
// 联赛等级（客户端 LeagueLv，4e4b2ce3:345-356）：
//   lvF=1 lvE=2 lvD=3 lvC=4 lvB=5 lvA=6 lvS=7 lvChampions=8 lvChampions1=9 lvChampions2=10
// 夺冠解锁（2026-10-31 用户口径 + ima 对照）：
//   B级联赛(lvB=5)夺冠   → 开启天梯赛（ima 127:28「新增天梯赛系统（大师联赛B级联赛冠军开启）」、
//                           126:17「B级联赛夺冠后开启」）
//   冠军1星(lvChampions1=9)夺冠 → 开启玩家联赛（ima 067:40/069:19）+ 荣誉奖杯（ima 047:23
//                           「荣誉奖杯开启条件：一星冠军联赛夺冠」）
const LEAGUE_LV_B = 5;
const LEAGUE_LV_CHAMP1 = 9;

// 赛季夺冠 → 写解锁标记（players.leagueBChampion / leagueChampion1，openFunctions 读它）
async function markLeagueChampion(userId, seasonLv, rank) {
  if (Number(rank) !== 1) return;
  const flag = Number(seasonLv) === LEAGUE_LV_B ? 'leagueBChampion'
    : (Number(seasonLv) === LEAGUE_LV_CHAMP1 ? 'leagueChampion1' : null);
  if (!flag) return;
  const pr = (await db_get('players', { userId }))[0] || {};
  if ([true,1,'1'].includes(pr[flag])) return;
  await db_update('players', { userId }, { [flag]: true });
  console.log('[PVE_SEASON] userId=' + userId + ' seasonLv=' + seasonLv + ' 夺冠 → ' + flag);
}
const CHAMPION_POINT_PER_MATCH = 20;  // TODO_VERIFY
const CHAMPION_POINT_SEASON = [0, 300, 220, 180, 140, 110, 90, 70, 50, 30, 20]; // 按名次 1~10，>10 取末位 TODO_VERIFY

// 赛季排名奖励：冠军联赛给冠军点（LeagueMatchOver 面板按 rewardType==DropItem.winScore 换成冠军点图标，
// decompiled_1apk/hash/926ddf19ba06fcb54d52efedf96ac01a.lua:36-48），其余等级维持金币。
// 显示（pve@getTeamBasicInfo 的 seasonInfo）与发放（pve@beginNewSeason）必须走同一个函数，避免对不上。
function seasonRankReward(seasonLv, rank) {
  const champ = (seasonLv || 1) >= CHAMPION_LV_MIN;
  if (champ) {
    const idx = Math.min(Math.max(rank || 10, 1), 10);
    return { rewardType: DROP_TYPE.winScore, rewardNum: CHAMPION_POINT_SEASON[idx] };
  }
  return { rewardType: rank === 1 ? 1 : 0, rewardNum: rank === 1 ? (1000 + (seasonLv || 1) * 300) : 500 };
}

// gl_49:14 为赛程，双包 91f10019:15 和 gl_108:116 为挑战余额。
const SEASON_MATCHES = 13;
const PVE_NATURAL_CAP = 5;
const { integer } = require('../equipment-inventory');

// 联赛和任务 8 共用冠军点余额。兼容早期十进制串，损坏或溢出时整次结算回滚。
function addChampionPoints(player, amount) {
  const old = integer(player.championPoint === undefined ? 0 : player.championPoint);
  const total = old + amount;
  if (old < 0 || !Number.isSafeInteger(total)) throw new Error('冠军点余额异常');
  return total;
}

// ==== 联赛挑战次数的自然恢复 ====
// 客户端 dc28678b6b1b784b238a30a8251e04fe.lua:114-148 的判断是：
//   Label_fight_num = currentTurnData.pveTimes          -- 「可挑战：N」里的 N（剩余次数）
//   if pveMaxTimes <= pveTimes then 红字 tip1（「已达上限」）
//   else 蓝字 tip2（"%s后+1"）+ 以 currentTurnData.leftMilSec 为基准倒计时，
//        到 0 就再拉一次 getLeagueCurrentTurn
// 所以语义确定是「剩余/上限」，而且**剩余次数必须会随时间恢复**，
// 否则 pveTimes < pveMaxTimes 时客户端的倒计时分支会一直归零、反复回刷。
const PVE_REGEN_MS = 6 * 60 * 60 * 1000;

// 「今日已购买 n/m 次」的"今日"：客户端文案 a1a602dd:271 `instance.notEnoughLeagueMatch`
// 明确写「今日已购买」，所以 buyTimes 按本地日历日重置。
function buyTimesDayKey() {
  const d = new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

/**
 * 把自然恢复结算到 lp 上（原地修改），并返回「距下一次 +1 的毫秒数」。
 * pveTimes 已到 pveMaxTimes 时返回 0（客户端此时不显示倒计时）。
 */
function applyPveRegen(lp) {
  const now = Date.now();
  const cur = integer(lp.pveTimes);
  if (cur < 0) return null;
  lp.pveMaxTimes = PVE_NATURAL_CAP;
  lp.pveTimes = cur;
  // 旧版多余场次、购买次数保留。达到上限后不积攒隐藏恢复时间。
  if (cur >= PVE_NATURAL_CAP) {
    lp.pveRegenAt = now;
    return 0;
  }
  const last = integer(lp.pveRegenAt);
  const start = last > 0 && last <= now ? last : now;
  const gained = Math.floor((now - start) / PVE_REGEN_MS);
  lp.pveTimes = Math.min(PVE_NATURAL_CAP, cur + gained);
  if (lp.pveTimes >= PVE_NATURAL_CAP) {
    lp.pveRegenAt = now;
    return 0;
  }
  lp.pveRegenAt = start + gained * PVE_REGEN_MS;
  return lp.pveRegenAt + PVE_REGEN_MS - now;
}

function leagueBalanceError() {
  return { state: 0, data: { msg: '请核对联赛次数或账户余额' } };
}

// ---- 获取或创建联赛进度 ----
function hasLeagueApplication(lp) {
  return typeof lp?.clubName === 'string' && lp.clubName.trim() !== '';
}

async function getLeagueProgress(userId) {
  const rows = await db_get('league_progress', { userId });
  if (rows.length > 0) return rows[0];
  return null;
}

async function getOrCreateLeagueProgress(userId) {
  const defaults = {
    userId,
    seasonState: 0,
    seasonLv: 1,
    clubName: '',
    wins: 0, draws: 0, losses: 0,
    goals: 0, fumbles: 0, points: 0,
    fans: 1000,
    pveTimes: PVE_NATURAL_CAP,
    pveMaxTimes: PVE_NATURAL_CAP,
    sponsorMain: -1,
    sponsorVice: -1,
    matchHistory: [],
    shooterStats: {},
    lastRoundResults: [],
    npcTeams: [],
    seasonNum: 1,
    buyTimes: 0,
    maxBuyTimes: 5,
    worldRank: 50,
  };
  const existing = await getLeagueProgress(userId);
  if (existing) {
    const lp = { ...defaults, ...existing };
    // 存量赛季数据自愈：旧版 11 NPC/38 场 → 原版 7 NPC（+自己=8 队）/13 场
    if (Array.isArray(lp.npcTeams) && lp.npcTeams.length > 7) lp.npcTeams = lp.npcTeams.slice(0, 7);
    // 存量队名/队徽自愈：旧版是「红星联队/蓝鹰FC」占位 + 裸数字 badge；
    // 按当前联赛等级换成本档真实俱乐部，保留积分/胜负等统计。
    if (Array.isArray(lp.npcTeams) && lp.npcTeams.length) {
      const fresh = initNPCTeams(lp.seasonLv);
      lp.npcTeams = lp.npcTeams.map((t, i) => {
        const f = fresh[i] || fresh[fresh.length - 1] || {};
        return { ...t, name: f.name || t.name, badge: f.badge || t.badge, lv: f.lv || t.lv, npcIdx: i };
      });
    }
    lp.pveMaxTimes = PVE_NATURAL_CAP;
    return lp;
  }
  return defaults;
}

// ---- 初始化 NPC 排名数据 ----
function initNPCTeams(playerLv) {
  // 原版大师联赛 8 队（7 NPC + 自己）/13 场（9game 659537）；按联赛等级取对应档真实俱乐部。
  const tier = Math.max(1, Math.min(10, Number(playerLv) || 1));
  let npcPool = NPC_TEAMS.filter(t => t.lv === tier);
  if (npcPool.length < 7) npcPool = NPC_TEAMS.filter(t => t.lv <= tier).slice(-7);
  const teams = [];
  for (let i = 0; i < Math.min(npcPool.length, 7); i++) {
    const npc = npcPool[i];
    teams.push({
      name: npc.name,
      // 队徽入库即归一化（2026-10-31 问题13「对手球队图标均为默认」）：
      // NPC_TEAMS 池里是 '1'..'40' 式裸值，只有 0/1 有图，其余全落默认 FC。
      badge: normalizeBadge(npc.badge, 'league:' + npc.name + ':' + i),
      lv: npc.lv,
      npcIdx: i,
      points: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      goals: 0,
      fumbles: 0,
    });
  }
  return teams;
}

function recordNpcScore(team, scored, conceded) {
  team.goals += scored;
  team.fumbles += conceded;
  if (scored > conceded) { team.wins++; team.points += 3; }
  else if (scored === conceded) { team.draws++; team.points++; }
  else team.losses++;
}

// 玩家固定在轮转表的一端，其余球队以本轮对手为中心对称配对。
function finishRound(teams, round, hostScore, guestScore) {
  const n = teams.length;
  const opponent = (round - 1) % n;
  recordNpcScore(teams[opponent], guestScore, hostScore);
  for (let i = 1; i * 2 < n; i++) {
    const a = Math.floor(Math.random() * 4), b = Math.floor(Math.random() * 3);
    recordNpcScore(teams[(opponent + i) % n], a, b);
    recordNpcScore(teams[(opponent - i + n) % n], b, a);
  }
}

function compareTeams(a, b) {
  return b.points - a.points || (b.goals - b.fumbles) - (a.goals - a.fumbles) ||
    Number(!!b.isSelf) - Number(!!a.isSelf);
}

function npcLevelChanges(teams, playerRank, level) {
  const sorted = [...teams].sort(compareTeams);
  return sorted.flatMap((npc, i) => {
    const rank = i + 1 + (i + 1 >= playerRank ? 1 : 0);
    const lvChange = leagueRankChange(rank, teams.length + 1, level);
    if (!lvChange) return [];
    const badge = normalizeBadge(npc.badge, 'league:' + npc.name + ':' + npc.npcIdx);
    return [{ teamId: badge, teamName: npc.name, badge, lvChange }];
  });
}

function calculateRank(playerPoints, playerGoals, playerFumbles, npcTeams) {
  let rank = 1;
  for (const npc of npcTeams) {
    if (npc.points > playerPoints) rank++;
    else if (npc.points === playerPoints && (npc.goals - npc.fumbles) > (playerGoals - playerFumbles)) rank++;
  }
  return rank;
}

// 4e4b2ce3:345–355、926ddf19:59。十档夺冠原级登顶，首档末名保级。
// 旧服本地档可能已保存越界的变化值。展示与换季共用边界，不回写快照。
function leagueRankChange(rank, teamCount, seasonLv, saved) {
  const change = saved == null
    ? (Number(rank) === 1 ? 1 : Number(rank) === Number(teamCount) ? -1 : 0)
    : Number(saved);
  if (change === 1 && Number(seasonLv) < 10) return 1;
  if (change === -1 && Number(seasonLv) > 1) return -1;
  return 0;
}

// 10cec43f:667 与 915a64b9:2399,2481–2523。结算入口在读缓存前也要用相同的场号。
function readLeagueFightResult(userId, q = {}, params = []) {
  const raw = q._rawBody;
  let body = {};
  if (raw) {
    if (typeof raw !== 'string') return null;
    if (/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
      return null; // 仅接受本地版的表单。
    } else {
      // TCP 同时保留原始表单和解析后的参数。普通表单不走会话解密。
      body = require('../frame').parseUrlEncoded(raw);
    }
  }
  const fields = {};
  for (const [i, key] of ['matchId', 'result', 'stat', 'memberScore', 'numTask'].entries()) {
    const values = [body[key], body['param' + (i + 1)], q[key], q['param' + (i + 1)], params[i]]
      .filter(v => v !== undefined && v !== '');
    if (key === 'matchId' && values.some(v => typeof v !== 'string' || v !== values[0])) return null;
    fields[key] = key === 'numTask' && values.some(v => v !== values[0]) ? '' : values[0] ?? '';
  }
  return fields;
}

// 原标记五项和副本备用结算三项均没有联赛场号。扩展字段只接受一致的字符串。
function optionalLeagueMatchId(q, params, index) {
  const ids = [q.matchId, params[index - 1], q['param' + index]].filter(v => v !== undefined && v !== '');
  return ids.every(v => typeof v === 'string' && v === ids[0]) ? ids[0] || '' : null;
}

// 原包 Match.NUM_TASK_TYPE（4d354dd2）。4.4 另有 9/12/16/18/19/23。
const NUMBER_TASKS = {
  1:'dinghaigoal', 2:'chashanggoal', 3:'qianchanggoal', 4:'zaoyuewei', 5:'fanjigoal',
  6:'shensusucc', 7:'chuqigoal', 8:'kuaisufanjigoal', 9:'shenfenhuiti', 11:'shanzhuan',
  12:'dalidandaogoal', 13:'tieshenjinbi', 14:'dandaogoal', 15:'renyigoalfail', 16:'qingdaofugoal',
  17:'renyigoal', 18:'kongmengoal', 19:'pomengoal', 20:'jinqiuhuiti', 22:'chujifailgoal', 23:'shenfengshashou',
};

// 正式赛果不带任务球员 ID。只保留当场已授号的有效分项，不据此直接发奖或指派给某张卡。
function leagueNumberTasks(live, report) {
  const roster = live._roster;
  const base = roster?.formationBase;
  if (!report.matchId || report.matchId !== live.matchId || live.matchKind !== 'league' ||
      base?.leagueId !== report.matchId || typeof report.numTask !== 'string' || !report.numTask ||
      !base.openingNumbers || roster.def.some(m => m.numberSkillTask !== 0)) return [];
  const eligible = new Map();
  for (const m of [...base.openingNumbers, ...roster.att]) {
    const num = integer(m.numberSkillTask);
    if (!NUMBER_TASKS[num] || integer(m.memberId) <= 0) continue;
    if (!eligible.has(num)) eligible.set(num, new Set());
    eligible.get(num).add(String(m.memberId));
  }
  const tasks = [];
  const rows = new Map();
  for (const part of report.numTask.split(';')) {
    const match = /^([1-9]\d?):(league_[a-z]+):([1-9]\d*)$/.exec(part);
    if (!match) continue;
    const number = Number(match[1]);
    const count = integer(match[3]);
    if (!eligible.has(number) || match[2] !== 'league_' + NUMBER_TASKS[number] || count <= 0) continue;
    tasks.push({ number, task: match[2], count });
    rows.set(number, (rows.get(number) || 0) + 1);
  }
  // 两个不同替补都可报一次。原人换位不能据相同号报两行。
  return tasks.filter(t => rows.get(t.number) <= eligible.get(t.number).size);
}

// ---- 主处理 ----
async function handle(action, params, userId, q) {
  q = q || {};
  // === 赛季信息 ===
  if (action === 'pve@getSeasonInfo') {
    // 报名指引不覆盖进行中的赛季。重进应回到已签约的联赛。
    const lp = await getOrCreateLeagueProgress(userId);
    // 存量存档自愈：旧 startNewLeague 直接把 seasonState 写成 1、赞助商 -1，
    // 客户端因此跳过 Opening→ChooseSponsor，永远没有赞助费/赞助奖励。
    // 发现「已开赛但没有赞助商」就退回未开赛，让客户端重新走选赞助流程。
    if (lp.seasonState === 1 && !(lp.sponsorMain > 0 ||
        (lp.seasonLv >= CHAMPION_LV_MIN && lp.sponsorMain === -1 && lp.sponsorVice > 0))) {
      lp.seasonState = 0;
      try { await db_upsert('league_progress', { userId }, { seasonState: 0 }); } catch (e) { /* ignore */ }
    }
    const npcTeams = lp.npcTeams && lp.npcTeams.length > 0 ? lp.npcTeams : initNPCTeams(lp.seasonLv);
    const teams = npcTeams.map(t => t.badge);
    // bafd5e00:71–142 单份主约原位居中，仍可选两个品牌赞助。
    const active = currentMainContract(lp);
    const offers = getSponsors(lp.seasonLv);
    const mainSponsors = active ? [active.offer] : offers.main;
    if (lp.seasonState === 0) {
      return {
        state: 1,
        data: {
          seasonState: 0,
          clearPlayer: false,
          seasonLv: lp.seasonLv,
          seasonName: getLeagueLevelInfo(lp.seasonLv).name,
          seasonNum: lp.seasonNum || 1,
          teams,
          mainSponsors,
          viceSponsors: offers.vice,
        },
      };
    }
    const totalGames = (lp.wins || 0) + (lp.draws || 0) + (lp.losses || 0);
    const seasonOver = totalGames >= SEASON_MATCHES;
    const lvInfo = getLeagueLevelInfo(lp.seasonLv);
    return {
      state: 1,
      data: {
        seasonState: 1,
        clearPlayer: seasonOver,
        seasonLv: lp.seasonLv,
        seasonName: lvInfo.name,
        seasonNum: lp.seasonNum,
        teams,
        mainSponsors,
        viceSponsors: offers.vice,
      },
    };
  }

  // === 比赛信息（当日赛程） ===
  if (action === 'pve@getGameInfo') {
    const lp = await getOrCreateLeagueProgress(userId);
    const priorAt = lp.pveRegenAt;
    const leftMilSec = applyPveRegen(lp);
    if (leftMilSec == null) return leagueBalanceError();
    if (leftMilSec && (integer(priorAt) <= 0 || integer(priorAt) > Date.now())) {
      // 旧档低于上限却未记起点。首次看面板要固定计时，否则重登后永远剩六小时。
      await db_update('league_progress', { userId }, { pveRegenAt: lp.pveRegenAt });
    }
    const round = (lp.wins || 0) + (lp.draws || 0) + (lp.losses || 0) + 1;
    const npcTeams = lp.npcTeams && lp.npcTeams.length > 0 ? lp.npcTeams : initNPCTeams(lp.seasonLv);
    const opponentIdx = (round - 1) % npcTeams.length;
    const opponent = npcTeams[opponentIdx] || npcTeams[0];

    // 计算排名（用于 attTeam/defTeam 的 rank 字段）
    const playerRank = calculateRank(lp.points || 0, lp.goals || 0, lp.fumbles || 0, npcTeams);
    // NPC 排名：按积分排序后找 opponent 的位置
    const sortedNPCs = [...npcTeams].sort(compareTeams);
    const npcRank = sortedNPCs.indexOf(opponent) + 1;
    const opponentRank = npcRank >= playerRank ? npcRank + 1 : npcRank;

    // gameType: 0=普通联赛(F~S), 1=冠军联赛(SS), 2=一星冠军联赛(SSS), 3=二星冠军联赛(SSSS)
    const gameType = lp.seasonLv <= 7 ? 0 : (lp.seasonLv - 7);

    // 队徽：客户端联赛主页直接 editorMgr:getBadge(attTeam.pic) / getBadge(defTeam.pic)
    // （decompiled_1apk/hash/dc28678b6b1b784b238a30a8251e04fe.lua:38-39），
    // 旧实现根本没发 pic → getBadge(nil) → 回落 icon_julebu_1.png（通用 FC 徽章）。
    // NPC 的 badge 存量可能是 '1'..'40'（其中 2..40 在 1.apk 里没有图），统一过 normalizeBadge。
    const _pRow1 = (await db_get('players', { userId }))[0];
    const _selfBadge1 = playerBadge(_pRow1 && _pRow1.badge, userId);
    const _oppBadge1 = normalizeBadge(opponent.badge, 'league:' + opponent.name + ':' + opponentIdx);
    // 球场容量 = 球场建筑总座位（field@getFieldInfo 同口径），不再等于球迷人数
    const _seatNum1 = await require('./field').getStadiumCapacity(userId);
    const attTeam = {
      id: Number(userId) || 1,
      name: lp.clubName || '我的球队',
      pic: _selfBadge1,
      isSelf: true,
      rank: playerRank,
      points: lp.points || 0,
      wins: lp.wins || 0,
      evens: lp.draws || 0,
      fails: lp.losses || 0,
    };
    const defTeam = {
      // LeagueCurrentTurn passes id to EditorManager:getTeamName, which compares it numerically.
      id: -(opponentIdx + 1),
      name: opponent.name || '未知球队',
      pic: _oppBadge1,
      isSelf: false,
      rank: opponentRank,
      points: opponent.points || 0,
      wins: opponent.wins || 0,
      evens: opponent.draws || 0,
      fails: opponent.losses || 0,
    };

    return {
      state: 1,
      data: {
        lv: lp.seasonLv,
        worldRank: lp.worldRank,
        seasonNum: lp.seasonNum,
        seatNum: _seatNum1,
        fans: lp.fans,
        cd: 0,
        // leftMilSec = 距下一次自然恢复 +1 的毫秒数（dc28678b:123/143 的倒计时基准）；
        leftMilSec,
        pveTimes: lp.pveTimes,
        pveMaxTimes: lp.pveMaxTimes,
        matchId: 'pve_' + userId + '_' + round,
        seasonInfo: {
          seasonOver: ((lp.wins || 0) + (lp.draws || 0) + (lp.losses || 0)) >= SEASON_MATCHES,
        },
        opponent: {
          name: opponent.name || '未知球队',
          badge: _oppBadge1,
          lv: opponent.lv || 1,
          power: (opponent.lv || 1) * 800 + 500,
        },
        currRound: round,
        gameType,
        attTeam,
        defTeam,
      },
    };
  }

  // === 球队基本信息 ===
  if (action === 'pve@getTeamBasicInfo') {
    const lp = await getOrCreateLeagueProgress(userId);
    const totalGames = (lp.wins || 0) + (lp.draws || 0) + (lp.losses || 0);
    const seasonOver = totalGames >= SEASON_MATCHES;
    const npcTeams = lp.npcTeams && lp.npcTeams.length > 0 ? lp.npcTeams : initNPCTeams(lp.seasonLv);
    // 赛季结束时优先使用 updateFightResult 存储的快照，避免重复计算导致不一致
    const rank = seasonOver && lp.seasonRank != null ? lp.seasonRank : calculateRank(lp.points || 0, lp.goals || 0, lp.fumbles || 0, npcTeams);

    const seasonInfo = { seasonOver };

    // 赛季结束时，客户端 LeagueMatchOver 面板需要额外字段
    if (seasonOver) {
      seasonInfo.lvChange = leagueRankChange(rank, (npcTeams || []).length + 1, lp.seasonLv, lp.seasonLvChange);
      seasonInfo.rank = rank;

      // 排名奖励：冠军联赛（seasonLv>=8）发冠军点，其余维持金币。
      // 显示走 LeagueMatchOver.setup：`if matchData.rewardType == DropItem.winScore then 图标换成 aoshitang（冠军点）`
      // （decompiled_1apk/hash/926ddf19ba06fcb54d52efedf96ac01a.lua:36-48），金额显示 rewardNum（:48）。
      const rankReward = seasonRankReward(lp.seasonLv, rank);
      seasonInfo.rewardType = rankReward.rewardType;
      seasonInfo.rewardNum = rankReward.rewardNum;

      // 最佳球员
      const shooterStats = lp.shooterStats || {};
      const shooterEntries = Object.entries(shooterStats);
      if (shooterEntries.length > 0) {
        const [bestId, bestGoals] = shooterEntries.sort((a, b) => b[1] - a[1])[0];
        const members = await db_get('members', { userId });
        const bestMember = members.find(m => String(m.memberId) === bestId);
        seasonInfo.bestPlayer = {
          id: parseInt(bestId),
          name: bestMember ? bestMember.name : '最佳球员',
          pic: bestMember ? bestMember.pic : bestId,
          quality: bestMember ? bestMember.quality : 1,
          teamBadge: playerBadge(((await db_get('players', { userId }))[0] || {}).badge, userId),
          zsFlag: 0,
          goals: bestGoals,
          rounds: totalGames,
          goalPerRound: totalGames > 0 ? Math.round((bestGoals / totalGames) * 100) / 100 : 0,
        };
      } else {
        seasonInfo.bestPlayer = {
          id: 0, name: '-', pic: '1', quality: 1, teamBadge: '', zsFlag: 0,
          goals: 0, rounds: totalGames, goalPerRound: 0,
        };
      }

      seasonInfo.upDownArray = npcLevelChanges(npcTeams, rank, lp.seasonLv);
    }

    return {
      state: 1,
      data: {
        lv: lp.seasonLv,
        worldRank: lp.worldRank,
        seasonNum: lp.seasonNum,
        seatNum: await require('./field').getStadiumCapacity(userId),
        fans: lp.fans,
        seasonInfo,
      },
    };
  }

  // === 联赛积分榜 ===
  if (action === 'pve@getLeagueRank') {
    const lp = await getOrCreateLeagueProgress(userId);
    let npcTeams = lp.npcTeams && lp.npcTeams.length > 0 ? lp.npcTeams : initNPCTeams(lp.seasonLv);
    // 客户端积分榜 setupRankItem 会调 editorMgr:getTeamName(row.id, row.name)，
    // id 缺失时 getTeamName 内部拿 nil 去做数值比较，直接抛 "attempt to compare nil with number"、
    // 整个积分榜空白。NPC 用负数 id（客户端约定 <0 表示非玩家、不显示可点的名字链接），
    // 自己用 userId。
    const teams = npcTeams.map((npc, idx) => ({
      id: -(idx + 1),
      name: npc.name,
      // 队徽 token 必须命中 1.apk 的 badge/icon_julebu_<token>.png（见 badges.js），
      // 存量 npc.badge 是 '1'..'40'，其中 2..40 没有图 → 全部渲染成通用 FC 徽章
      badge: normalizeBadge(npc.badge, 'league:' + npc.name + ':' + idx),
      wins: npc.wins,
      fails: npc.losses,
      evens: npc.draws,
      goals: npc.goals,
      fumbles: npc.fumbles,
      points: npc.points,
      isSelf: false,
    }));
    teams.push({
      id: Number(userId) || 1,
      name: lp.clubName || '我的球队',
      badge: playerBadge((await db_get('players', { userId }))[0] && (await db_get('players', { userId }))[0].badge, userId),
      wins: lp.wins || 0,
      fails: lp.losses || 0,
      evens: lp.draws || 0,
      goals: lp.goals || 0,
      fumbles: lp.fumbles || 0,
      points: lp.points || 0,
      isSelf: true,
    });
    teams.sort(compareTeams);
    return { state: 1, data: { teams } };
  }

  // === 射手榜 ===
  if (action === 'pve@getShootRank') {
    const lp = await getOrCreateLeagueProgress(userId);
    const shooters = [];
    const npcTeams = lp.npcTeams && lp.npcTeams.length > 0 ? lp.npcTeams : initNPCTeams(lp.seasonLv);
    // NPC 射手原来用 `pic = 队徽编号` 拼头像（bust_19.png 之类），客户端 Member_getCommonBust
    // 解析不到文件 → 射手榜全是灰色占位。改成从 members_db 里挑有真实立绘的前锋（排除玩家已有的），
    // 按 npcIdx 稳定分配，id/pic 都是客户端静态表里存在的，头像就能正常显示。
    await ensureMemberDB();
    const ownedIds = new Set((await db_get('members', { userId })).map(m => m.memberId));
    const _fwRaw = Object.values((MEMBER_DB && MEMBER_DB.memberById) || {})
      .filter(m => m && m.type === 4 && m.pic && m.pic !== 'unknown' && !ownedIds.has(m.memberId))
      .sort((a, b) => ((b.quality || 0) - (a.quality || 0)) || (a.memberId - b.memberId));
    // 同名球员（各队有重复模板）只保留一个，避免射手榜出现三个「苏亚雷斯」
    const _seenName = new Set();
    const fwPool = _fwRaw.filter(m => {
      if (_seenName.has(m.name)) return false;
      _seenName.add(m.name);
      return true;
    });
    // 2026-11-01 问题3「射手榜对应错乱」：射手要来自**该队真实阵容**。
    // 旧实现从全卡池挑前锋再按 npcIdx 轮转 → 射手名单与你在积分榜/比赛里看到的那支队伍
    // 完全对不上（同一名球员挂在别的队名下）。现在用 opponent-model 的同一条
    // pickSquad('league:idx') 取该 NPC 队的阵容块，优先取前锋(line=4)。
    const OMShoot = require('../opponent-model');
    for (let i = 0; i < npcTeams.length; i++) {
      const npc = npcTeams[i];
      if (!npc.goals) continue;
      const npcIdx = npc.npcIdx !== undefined ? npc.npcIdx : i;
      const squad = OMShoot.pickSquad('league:' + npcIdx, { hiddenOnly: true });
      let striker = null;
      if (squad && Array.isArray(squad.players)) {
        const _fw = squad.players.filter(p => Number(p.type) === 4);
        const _pool = _fw.length ? _fw : squad.players;
        striker = _pool[0] || null;
      }
      if (!striker && fwPool.length > 0) striker = fwPool[npcIdx % fwPool.length];
      const shooterId = striker ? striker.memberId : (900000 + npcIdx * 100 + 10);
      // teamPic/teamBadge：客户端射手榜 Image_team_flag 直接 editorMgr:getBadge(teamPic)
      // （552995a35bd1a1f7a92f775d0f799827.lua:56），teamBadge 进 Member_getCommonBust（:43）
      const _npcBadge = normalizeBadge(npc.badge, 'league:' + npc.name + ':' + npcIdx);
      shooters.push({
        id: shooterId,
        name: striker ? striker.name : (npc.name + '前锋'),
        pic: striker ? striker.pic : '',
        quality: striker ? (striker.quality || 1) : Math.max(1, Math.min(6, npc.lv || 1)),
        teamBadge: _npcBadge,
        zsFlag: 0,
        teamPic: _npcBadge,
        goal: Math.max(1, Math.floor(npc.goals * 0.6)),
        isSelf: false,
      });
    }
    // 玩家射手：从 DB 读真实名字
    const _selfBadgeShoot = playerBadge((await db_get('players', { userId }))[0] && (await db_get('players', { userId }))[0].badge, userId);
    const playerShooterEntries = Object.entries(lp.shooterStats || {});
    let playerShooter = null;
    if (playerShooterEntries.length > 0) {
      const memberRows = await db_get('members', { userId });
      const memberNameMap = {};
      for (const m of memberRows) {
        memberNameMap[String(m.memberId)] = m.name;
      }
      playerShooter = playerShooterEntries
        .map(([id, goal]) => {
          const mid = parseInt(id);
          const mInfo = memberRows.find(m => String(m.memberId) === id);
          return {
            id: mid,
            name: memberNameMap[id] || mInfo?.name || '我的球员',
            pic: mInfo?.pic || id,
            quality: mInfo?.quality || 1,
            teamBadge: _selfBadgeShoot,
            zsFlag: 0,
            teamPic: _selfBadgeShoot,
            goal,
            isSelf: true,
          };
        })
        .sort((a, b) => b.goal - a.goal)[0];
    }
    if (playerShooter) shooters.push(playerShooter);
    shooters.sort((a, b) => b.goal - a.goal);
    return { state: 1, data: { shooters } };
  }

  // === 上轮比赛结果 ===
  if (action === 'pve@getLastRoundResult') {
    const lp = await getOrCreateLeagueProgress(userId);
    // 客户端 LeagueLastTurn.setupResultItem 读 attTeam/defTeam 的 id/name/pic/score，
    // 并且调 editorMgr:getTeamName(team.id, team.name)：id 为 nil 时内部拿 nil 做数值比较直接抛错、
    // 整个「上轮赛果」页空白。这里把历史行统一补全（老数据只有 score）。
    // 队徽：客户端上轮赛果直接 editorMgr:getBadge(attTeam.pic)/(defTeam.pic)
    // （ff896e98bccc5b46c845e04d8d78341f.lua:34-35），空串会拼出不存在的 icon_julebu_.png
    const _lrSelfBadge = playerBadge((await db_get('players', { userId }))[0] && (await db_get('players', { userId }))[0].badge, userId);
    const normalize = (r) => {
      const a = (r && r.attTeam) || {};
      const d = (r && r.defTeam) || {};
      return {
        attTeam: {
          id: (typeof a.id === 'number') ? a.id : Number(userId) || 1,
          name: a.name || lp.clubName || '我的球队',
          pic: a.pic ? normalizeBadge(a.pic, 'lr:self:' + userId) : _lrSelfBadge,
          score: a.score || 0,
        },
        defTeam: {
          id: (typeof d.id === 'number') ? d.id : -1,
          name: d.name || '对手球队',
          pic: normalizeBadge(d.pic, 'lr:opp:' + (d.name || '')),
          score: d.score || 0,
        },
      };
    };
    // 无赛果就如实返回空数组：客户端 LeagueLastTurn.handlerLastRoundResult 会走
    // `leagueMatch.tip.nodata`（ff896e98:71-77）。原来这里塞了写死的 2:1 / 0:0 / 3:2 三条
    // 假赛果，把「没数据」伪装成「有数据」（CLAUDE.md 规则 8 同类问题）。
    const src = (lp.lastRoundResults || []);
    return { state: 1, data: { results: src.map(normalize) } };
  }

  // === 报名信息 ===
  if (action === 'pve@getApplyInfo') {
    const lp = await getLeagueProgress(userId);
    const [player] = await db_get('players', { userId });
    if (!player) return { state: 0, data: { msg: '请先创建球队' } };
    const applied = hasLeagueApplication(lp);
    const stamp = Number(lp?.createdAt);
    return {
      state: 1,
      data: {
        applied: applied ? 1 : 0,
        createTime: stamp > 0 && stamp <= 8640000000000000 ? new Date(stamp).toISOString().slice(0,10) : '',
        area: player.area || '中国',
        clubName: applied ? lp.clubName : player.name || '',
      },
    };
  }

  // === 开始新联赛（报名） ===
  if (action === 'pve@startNewLeague') {
    const [player] = await db_get('players', { userId });
    if (!player) return { state: 0, data: { msg: '请先创建球队' } };
    const names = [q.clubName, q.param1, params[0]].filter(v => v !== undefined);
    const raw = names[0] ?? '我的俱乐部';
    if (typeof raw !== 'string' || !raw.trim() || names.some(v => v !== raw)) {
      return { state: 0, data: { msg: '请核对俱乐部名称' } };
    }
    const clubName = Array.from(raw.trim()).slice(0,20).join('');
    const lp = await getOrCreateLeagueProgress(userId);
    // 旧版在进联赛时固定补报“我的俱乐部”。只确认已报名，不改名、不重开赛季。
    if (lp.clubName && typeof lp.clubName !== 'string') return { state: 0, data: { msg: '请核对联赛报名记录' } };
    if (hasLeagueApplication(lp)) {
      if (clubName !== lp.clubName && clubName !== '我的俱乐部') return { state: 0, data: { msg: '球队已报名' } };
      return { state: 1, data: { state: 1, clubName: lp.clubName } };
    }
    if (!lp.npcTeams?.length) lp.npcTeams = initNPCTeams(lp.seasonLv);
    await db_upsert('league_progress', { userId }, { ...lp, clubName, createdAt: lp.createdAt || Date.now() });
    return { state: 1, data: { state: 1, clubName } };
  }

  // === 开始新赛季（赛季结束后） ===
  if (action === 'pve@beginNewSeason') {
    const lp = await getOrCreateLeagueProgress(userId);
    const played = (lp?.wins || 0) + (lp?.draws || 0) + (lp?.losses || 0);
    if (lp?.seasonRank == null && played < SEASON_MATCHES) return { state: 1, data: { state: 1 } };
    if (applyPveRegen(lp) == null) return leagueBalanceError();

    // 计算升降级（优先使用 updateFightResult 存储的快照）
    const npcTeams = lp.npcTeams && lp.npcTeams.length > 0 ? lp.npcTeams : initNPCTeams(lp.seasonLv);
    const rank = lp.seasonRank != null ? lp.seasonRank : calculateRank(lp.points || 0, lp.goals || 0, lp.fumbles || 0, npcTeams);
    // 赛季夺冠 → 写解锁标记（幂等；updateFightResult 也会写一次，两处都留是防止只走其中一条路径）
    await markLeagueChampion(userId, lp.seasonLv, rank);
    const changeLv = leagueRankChange(rank, npcTeams.length + 1, lp.seasonLv, lp.seasonLvChange);
    const newLv = Number(lp.seasonLv) + changeLv;
    // 档位生效与清除旧报价同一事务。留级保留批次，升降后首次看市场免费生成。
    if (changeLv) await db_update('players', { userId }, { marketBatch: null });

    // 发放上赛季「排名奖励」—— LeagueMatchOver 面板上「排名奖励：」那一栏显示的就是它
    // （decompiled_1apk/hash/926ddf19ba06fcb54d52efedf96ac01a.lua:34,48），
    // 数值必须和 pve@getTeamBasicInfo 里下发的 seasonInfo.rewardType/rewardNum 一致（同一个 seasonRankReward）。
    // 防重复：seasonRank 只在 updateFightResult 赛季结束时写入，下面这行会把它清成 null，
    // 所以第二次调 beginNewSeason 时 seasonRank==null → 不再发放。
    if (lp.seasonRank != null) {
      const rw = seasonRankReward(lp.seasonLv, lp.seasonRank);
      const pr = (await db_get('players', { userId }))[0] || {};
      if (rw.rewardType === DROP_TYPE.winScore) {
        await db_update('players', { userId }, { championPoint: addChampionPoints(pr, rw.rewardNum) });
        console.log('[PVE_SEASON] userId=' + userId + ' 赛季排名奖励 冠军点+' + rw.rewardNum + ' rank=' + lp.seasonRank);
      } else if (rw.rewardNum > 0) {
        await db_update('players', { userId }, { gold: (pr.gold || 0) + rw.rewardNum });
        console.log('[PVE_SEASON] userId=' + userId + ' 赛季排名奖励 金币+' + rw.rewardNum + ' rank=' + lp.seasonRank);
      }
    }

    const active = currentMainContract(lp);
    const carry = active && active.offer.leftSeason > 1;
    await db_upsert('league_progress', { userId }, {
      seasonState: 0,
      seasonLv: newLv,
      wins: 0, draws: 0, losses: 0,
      goals: 0, fumbles: 0, points: 0,
      pveTimes: lp.pveTimes, pveMaxTimes: PVE_NATURAL_CAP, pveRegenAt: lp.pveRegenAt,
      sponsorMain: carry ? active.offer.sponsorId : -1,
      sponsorLevel: carry ? active.level : null,
      ...(carry ? { sponsorSeason: active.start } : {}),
      sponsorVice: -1,
      matchHistory: [],
      shooterStats: {},
      lastRoundResults: [],
      npcTeams: initNPCTeams(newLv),
      seasonNum: Number(lp.seasonNum || 1) + 1,
      // 换季不重置同日已购次数和价格阶梯。
      seasonRank: null,
      seasonLvChange: null,
    });
    return { state: 1, data: { state: 1, changeLv } };
  }

  // === 选择赞助商 ===
  if (action === 'pve@chooseSponsor') {
    function choice(name, index) {
      const raw = [q[name], q['param' + (index + 1)], params[index]].filter(v => v !== undefined);
      const ids = raw.map(v => typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v);
      return ids.length && ids.every(v => Number.isSafeInteger(v) && v === ids[0]) ? ids[0] : null;
    }
    if (!(await db_get('players', { userId })).length) return { state: 0, data: { msg: '请先创建球队' } };
    const requestedMain = choice('mainId', 0);
    const viceId = choice('viceId', 1);
    const lp = await getOrCreateLeagueProgress(userId);
    const sp = getSponsors(lp.seasonLv);
    const active = currentMainContract(lp);
    const mainId = active && requestedMain === -1 && lp.seasonLv >= CHAMPION_LV_MIN
      ? active.offer.sponsorId : requestedMain;
    if (active && mainId !== active.offer.sponsorId) {
      return { state: 0, data: { msg: '胸前广告尚未到期，请只选择品牌赞助' } };
    }
    const main = active?.offer || sp.main.find(s => s.sponsorId === mainId);
    // bafd5e00:233–237 冠军页仅有品牌赞助，主赞助传 -1。
    if ((!main && !(mainId === -1 && lp.seasonLv >= CHAMPION_LV_MIN)) ||
        !sp.vice.some(s => s.sponsorId === viceId)) return { state: 0, data: { msg: '赞助选择无效' } };
    if (lp.seasonState === 1 && (lp.sponsorMain > 0 || lp.sponsorVice > 0)) {
      if (Number(lp.sponsorMain) === mainId && Number(lp.sponsorVice) === viceId)
        return { state: 1, data: { state: 1 } };
      return { state: 0, data: { msg: '本赛季已签约' } };
    }
    const season = lp.seasonNum || 1;
    // 旧补丁可能只留下当季邮件和 sponsorSeason。根据现有凭据防重，不给历史缺信补发。
    const prefix = 'mail_sponsor_' + season + '_';
    const [inbox] = await db_get('mails', { userId });
    if (inbox?.mails != null && !Array.isArray(inbox.mails)) return { state: 0, data: { msg: '请核对签约邮件' } };
    const signed = (inbox?.mails || []).filter(m => String(m?.id).startsWith(prefix));
    if (signed.some(m => m.id !== prefix + mainId)) {
      return { state: 0, data: { msg: '本赛季已有签约邮件，请选择原胸前广告' } };
    }
    const issued = !!active || signed.length > 0 || Number(lp.sponsorSeason) === Number(season);
    if (!lp.npcTeams?.length) lp.npcTeams = initNPCTeams(lp.seasonLv);
    await db_upsert('league_progress', { userId }, {
      ...lp, sponsorMain: mainId, sponsorVice: viceId, sponsorSeason: active?.start ?? season,
      sponsorLevel: active?.level ?? lp.seasonLv, seasonState: 1,
    });
    // 签约与邮件同事务。寄信失败不能留下已签约标记。
    if (main && !issued) {
      await addMail(userId, {
        id: prefix + mainId,
        sender: '赞助商',
        title: '赞助商签约金',
        content: '新赛季「' + main.title + '」签约金 ' + main.reward[0].num + ' 金币，请查收。',
        isRead: false, isLock: false, rewardState: 0,
        items: main.reward.map(r => ({ type: r.type, num: r.num })),
        expireTime: Date.now() + 30 * 86400000,
        sendTime: Date.now(), additionInfo: { type: 0 }, source: [{ type: 1 }],
      });
    }
    return { state: 1, data: { state: 1 } };
  }

  // === 阵型推荐 ===
  if (action === 'pve@tip') {
    const lp = await getOrCreateLeagueProgress(userId);
    const tips = [
      '建议使用4-4-2阵型，攻守平衡',
      '建议使用4-3-3阵型，加强边路进攻',
      '建议使用3-5-2阵型，控制中场',
      '建议使用5-4-1阵型，稳固防守反击',
      '建议使用4-2-3-1阵型，现代足球经典',
    ];
    const tip = tips[(lp.seasonLv - 1) % tips.length];
    return { state: 1, data: { tip } };
  }

  // === 开始比赛 ===
  if (action === 'pve@playGame') {
    // 与备战页共用同一套上下文（对手/阵型/球员/队徽完全一致，见 buildLeaguePrepare 注释）
    const lp = await getOrCreateLeagueProgress(userId);
    if (!leagueMatchExp(lp.seasonLv) || integer(lp.seasonNum) < 1)
      return { state: 0, data: { msg: '请核对联赛赛季和档位' } };
    const prep = await buildLeaguePrepare(userId, lp);
    if (lp.wins + lp.draws + lp.losses >= SEASON_MATCHES) return { state: 0, data: { msg: '本赛季已结束' } };
    if (applyPveRegen(lp) == null) return leagueBalanceError();
    if (lp.pveTimes <= 0) return { state: 0, data: { msg: '挑战次数不足' } };
    const round = prep.round;
    const opponent = prep.opponent;
    const attMembers = prep.attMembers;
    const defMembers = prep.defMembers;
    const playerData = prep.playerData;
    const playerFormationId = prep.playerFormationId;
    const pFormInfo = prep.pFormInfo;
    const nFormInfo = prep.nFInfo;
    const playerTeamName = prep.playerTeamName;
    const opponentTeamName = prep.opponentTeamName;
    const _possRate = prep.possession.controlRate;
    const turnsArr = prep.turns;
    const totalTime = 180;
    // 同一轮可能在同一毫秒重开，场号必须能区分前一次开场。
    const previousId = getMS(userId).matchId;
    let matchId;
    do {
      matchId = 'pve_' + userId + '_' + round + '_' + randomInt(1, 2 ** 48);
    } while (matchId === previousId);

    // 标记本场为联赛：新开比赛先 resetMS，再通过 setMatchContext 统一收口分流标记
    if (lp.lastMark) await db_upsert('league_progress', { userId }, { lastMark: null });
    const msPlay = resetMS(userId);
    msPlay.matchId = matchId;
    setMatchContext(userId, 'league', { leagueRound: round, leagueOpponent: opponent.name || '',
      leagueSeason: { number: integer(lp.seasonNum), tier: integer(lp.seasonLv) } });
    // 玩家教练数据（提前获取以便一并写入 seedMatchRoster._coaches 与 attTeam.coach 全量数组）
    const { coachs: playerCoachs, myCoachs } = prep.coachData;

    // 玩家啦啦队数据
    const cheerDataPVE = await getCheerDataForMatch(userId);

    // 玩家队徽（注意：这里原来叫 playerBadge，会遮蔽 badges.js 导入的同名函数，改名）
    const _playerBadgeToken = prep.selfBadge;

    // NPC 教练和啦啦队
    const npcCheer = buildNPCCheer(opponent.lv || 1);

    // 我的可用阵型列表
    const myFormationList = Object.keys(FORMATION_TEMPLATES || {}).map(Number).filter(id => id > 0);

    const kits = matchKits(playerData);
    const attTeamObj = {
      teamId: Number(userId) || 1,
      score: 0, name: playerTeamName, isSelf: true, teamName: playerTeamName, controlRate: _possRate,
      canChangeNum: 3, badge: _playerBadgeToken, pic: _playerBadgeToken, playerId: String(userId),
      member: attMembers, members: attMembers,
      coach: playerCoachs, coachs: playerCoachs,
      cheerLeading: cheerDataPVE.cheerLeading, cheers: cheerDataPVE.cheers,
      // 联赛 11e31e5d / fc11d56f 只触发主队嘲讽、客队鼓舞，两者都作用于客队。
      buff: cheerDataPVE.cheerEffect, cheerEffect: [],
      clothes: kits.home,
      formationId: playerFormationId,
      formationEffect: pFormInfo.structure, formationName: pFormInfo.name,
    };
    const defTeamObj = {
      teamId: -(prep.opponentIdx + 1),
      score: 0, name: opponentTeamName, isSelf: false, teamName: opponentTeamName, controlRate: 1 - _possRate,
      canChangeNum: 0, badge: prep.oppBadge, pic: prep.oppBadge, playerId: '0',
      member: defMembers, members: defMembers,
      coach: prep.npcCoaches, coachs: prep.npcCoaches,
      cheerLeading: npcCheer.cheerLeading || {}, cheers: npcCheer.cheers || [],
      buff: npcCheer.cheerEffect, cheerEffect: buildCheerHud(npcCheer.cheerEffect, cheerDataPVE.cheerLeading),
      clothes: kits.rival,
      formationId: NPC_FORMATION_ID,
      formationEffect: nFormInfo.structure, formationName: nFormInfo.name,
    };

    // 名单存进 match state：半场重建（doUpdate HALF-TIME）与掉线重进（match@reEnterMatch）
    // 必须原样复用这份名单，否则下半场会换一套球员（2026-11-01 用户问题3）。
    // 重进沿用双方开场已相抵的面板，不能用当前派遣重新计算客队。
    const cheerFields = ({ cheerLeading, cheers, buff, cheerEffect }) => ({ cheerLeading, cheers, buff, cheerEffect });
    msPlay._guideStep = prep.playerStep;
    seedMatchRoster(msPlay, {
      formationBase: {
        leagueId: matchId, frozenGear: prep.frozenGear, players: prep.full11, opening: prep.full11, limit: 3, remaining: 3,
        openingNumbers: attMembers.filter(m => m.numberSkillTask > 0)
          .map(({ memberId, numberSkillTask }) => ({ memberId, numberSkillTask })),
        clubBonus: prep.coachData.clubBonus, guildTech: prep.coachData.guildTech, npcCoaches: prep.npcCoaches,
      },
      matchCheers: { att: cheerFields(attTeamObj), def: cheerFields(defTeamObj) },
      att: attMembers, def: defMembers,
      coaches: playerCoachs,
      controlRate: _possRate, mode: 3, turns: turnsArr,
      attName: playerTeamName, defName: opponentTeamName,
      attBadge: prep.selfBadge, defBadge: prep.oppBadge,
      formationId: playerFormationId, defFormationId: NPC_FORMATION_ID,
      attFormationEffect: pFormInfo.structure, defFormationEffect: nFormInfo.structure,
    });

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

    const dataObj = {
        state: 1,
        matchId, leagueLv: lp.seasonLv, round,
        totalTime, guestRate: 1 - _possRate, hostRate: _possRate, controlRate: _possRate, attType: 4,
        attTeam: attTeamObj, defTeam: defTeamObj,
        attTurn: attTurnCount, defTurn: defTurnCount, turns: turnsArr, targetId: String(userId),
        attCheerSkills: [], defCheerSkills: [],
        myFormationList, myCoachs,
        recordInfos, isAttack: true, gameState: 1, cd: 30, formationId: playerFormationId,
        clubName: lp.clubName || playerTeamName, fansNum: lp.fans || 1000,
        teamData: {
          canChangeNum: 3,
          totalTime,
          turns: turnsArr,
          attTurn: attTurnCount, defTurn: defTurnCount,
          attTeam: attTeamObj,
          defTeam: defTeamObj,
        },
        hostTeam: {
          attTeam: attTeamObj,
          defTeam: defTeamObj,
          attTurn: attTurnCount, defTurn: defTurnCount,
        },
        guestTeam: defTeamObj,
        // LeagueCurrentTurn 直接传原始响应给 LeagueEventScene，
        // 客户端读 response.matchData.data.*，需要非循环的 matchData 副本
        matchData: {
          data: {
            matchId, leagueLv: lp.seasonLv, round,
            totalTime, turns: turnsArr, attTurn: attTurnCount, defTurn: defTurnCount,
            teamData: {
              canChangeNum: 3, totalTime, turns: turnsArr,
              attTurn: attTurnCount, defTurn: defTurnCount,
              attTeam: attTeamObj,
              defTeam: defTeamObj,
            },
            attTeam: attTeamObj, defTeam: defTeamObj,
            clubName: lp.clubName || playerTeamName, fansNum: lp.fans || 1000,
            gameState: 1, formationId: playerFormationId,
          },
        },
        // MatchScene 需要 formationInfo（PrepareController 包装了，LeagueCurrentTurn 没有）
        formationInfo: { type: 2, uuid: matchId, matchId },
    };
    return { state: 1, data: dataObj };
  }

  // === 提交比赛结果 ===
  // ---- 联赛结算 ----
  // 正式端点 pve@updateFightResult；但 fix 系列客户端的 Application 补丁把所有比赛结束
  // 统一回调成 power@updateFightResult（只带 param2=净胜球）。这里两个入口都收，
  // 备用入口只读本场最后一次 markGame，不能沿用上场比分。
  if (action === 'pve@updateFightResult') {
    return await applyLeagueFightResult(userId, q, params);
  }
  if (action === 'power@updateFightResult') {
    const ctxLg = getMatchContext(userId);
    if (ctxLg.kind !== 'league') return null;
    const hist = (await getOrCreateLeagueProgress(userId)).lastMark;
    const matchId = optionalLeagueMatchId(q, params, 4);
    if (!hist || matchId === null || (matchId && hist.matchId !== matchId)) {
      return { state: 0, data: { msg: '等待本场比分' } };
    }
    // 2026-11-01 问题3：旧实现只解析 hist.result 里的 "3:0" 字符串，但 markGame 存的是
    // `result`（可能是数字 1/0/-1）+ `hostScore/guestScore` 两个独立字段 →
    // 永远解析出 0:0，联赛每场都按平局结算。现在优先用独立字段，再退回比分串。
    let hs = Number(hist.hostScore);
    let gs = Number(hist.guestScore);
    if (!Number.isFinite(hs) || !Number.isFinite(gs)) {
      const mm = String(hist.result || '').match(/(\d+)\s*[:：]\s*(\d+)/);
      hs = mm ? parseInt(mm[1]) : 0;
      gs = mm ? parseInt(mm[2]) : 0;
    }
    const res = hs > gs ? 1 : (hs === gs ? 0 : -1);
    console.log('[PVE_LEAGUE_RESULT] via power@updateFightResult score=' + hs + ':' + gs + ' result=' + res);
    return await applyLeagueFightResult(userId, { matchId, result: res, memberScore: hs + ':' + gs, stat: '' }, []);
  }

  // 3c982da6:165–198 按球员生成记录，915a64b9:2557–2593 以 1:/2: 分隔主客队。
  // 本地联赛玩家为主队。旧客户端也有省略队段的单串；不接纳混用、重复或残缺的报文。
  function leagueScorers(stat, goals, members) {
    if (typeof stat !== 'string' || !stat || !goals) return [];
    let home = stat;
    if (/[:;]/.test(stat)) {
      const sides = new Map();
      for (const section of stat.split(';')) {
        const part = /^([12]):(.+)$/.exec(section);
        if (!part || sides.has(part[1])) return [];
        sides.set(part[1], part[2]);
      }
      home = sides.get('1');
      if (!home) return [];
    }
    const owned = new Set(members.map(m => String(m.memberId)));
    const scorers = [];
    for (const event of home.split(',')) {
      if (/^y\|\d+\|\d+$/.test(event)) continue;
      const goal = /^(\d+)\|\d+$/.exec(event);
      if (!goal || !owned.has(goal[1])) return [];
      scorers.push(goal[1]);
    }
    return scorers.length === goals ? scorers : [];
  }

  async function applyLeagueFightResult(userId, q, params) {
    const report = readLeagueFightResult(userId, q, params);
    const live = getMS(userId);
    if (!report || (live.matchKind === 'league' && live.matchId && report.matchId && report.matchId !== live.matchId)) {
      return { state: 0, data: { msg: '比赛已过期' } };
    }
    const { matchId, stat: statStr } = report;
    // 两种传法都适用于明文与加密报文。原包 result 是比分，memberScore 是球员评分。
    // 旧版用 result 表示胜负，另将比分放在 memberScore。
    const resultRaw = String(report.result);
    const score = resultRaw.match(/^(\d+)\s*[:：]\s*(\d+)$/);
    const memberScoreStr = score ? score[1] + ':' + score[2] : String(report.memberScore);
    const result = score ? Math.sign(Number(score[1]) - Number(score[2])) : parseInt(resultRaw, 10) || 0;

    const lp = await getOrCreateLeagueProgress(userId);
    // 新比赛的赛季和档位随上下文持久化。旧档未带快照时只认当前服务端赛季。
    const ctx = getMatchContext(userId);
    const opened = ctx.leagueSeason;
    const matchExp = leagueMatchExp(opened ? opened.tier : lp.seasonLv);
    if (!matchExp || integer(lp.seasonNum) < 1 || (opened &&
        (opened.tier !== integer(lp.seasonLv) || opened.number !== integer(lp.seasonNum) ||
         ctx.leagueRound !== lp.wins + lp.draws + lp.losses + 1)))
      return { state: 0, data: { msg: '联赛赛季、档位或轮次已变更，请重新进入' } };
    if (lp.wins + lp.draws + lp.losses >= SEASON_MATCHES) return { state: 0, data: { msg: '本赛季已结束' } };
    // 兼容旧回调，也必须先有次数。避免无次数时写竞猜、赞助或比赛奖励。
    if (applyPveRegen(lp) == null) return leagueBalanceError();
    if (lp.pveTimes <= 0) return { state: 0, data: { msg: '挑战次数不足' } };
    // 沿用本地单数轮主场。看台与联赛共用票价，客场不发门票，也不重复乘档位。
    const incomeRound = lp.wins + lp.draws + lp.losses + 1;
    let ticketReward = 0;
    if (incomeRound % 2 === 1) {
      const totals = await require('./field').getStadiumTotals(userId);
      if (!totals) return { state: 0, data: { msg: '看台资料异常，请核对主场票款' } };
      ticketReward = totals.totalTicketIncome;
    }

    // 解析 memberScore: 客户端发送格式为 "hostScore:guestScore"（如 "2:1"）
    let hostScore = 0, guestScore = 0;
    if (memberScoreStr && memberScoreStr.includes(':')) {
      const parts = memberScoreStr.split(':');
      hostScore = parseInt(parts[0]) || 0;
      guestScore = parseInt(parts[1]) || 0;
    } else {
      // fallback: 从 stat 字符串尝试提取，或根据 result 推断
      hostScore = result === 1 ? 2 : (result === 0 ? 0 : 1);
      guestScore = result === 1 ? 0 : (result === 0 ? 2 : 1);
    }

    let { wins, draws, losses, goals, fumbles, points, pveTimes, fans, shooterStats, matchHistory, lastRoundResults, npcTeams } = lp;
    wins = wins || 0; draws = draws || 0; losses = losses || 0;
    goals = goals || 0; fumbles = fumbles || 0; points = points || 0;
    shooterStats = shooterStats || {}; matchHistory = matchHistory || [];
    lastRoundResults = lastRoundResults || [];
    npcTeams = npcTeams && npcTeams.length > 0 ? npcTeams : initNPCTeams(lp.seasonLv);

    // 判定胜负: result=1 表示玩家视角胜利
    const isWin = result === 1;
    const isDraw = hostScore === guestScore && !isWin;

    if (isWin) { wins++; points += 3; }
    else if (isDraw) { draws++; points += 1; }
    else { losses++; }

    // 竞猜结算：今日焦点战的注单按本场比分派奖（与联赛结算同源，不会出现两边不一致）
    try {
      const { settleQuiz } = require('./quiz');
      await settleQuiz(userId, hostScore, guestScore);
    } catch (e) {
      console.log('[QUIZ] 结算异常: ' + e.message);
    }

    goals += hostScore;
    fumbles += guestScore;
    // 仅首笔有效结算消耗一次，重复回调由 match_sessions 返回。
    pveTimes = lp.pveTimes - 1;
    fans = (fans || 1000) + (isWin ? 200 : 50);

    // 缺少可信进球明细时只记球队赛果。黄牌、客队或评分不能分配给本队射手。
    const playerMembers = await db_get('members', { userId });
    const signedMembers = playerMembers.filter(m => m.isSigned !== false);
    for (const mid of leagueScorers(statStr, hostScore, signedMembers)) {
      shooterStats[mid] = (Number(shooterStats[mid]) || 0) + 1;
    }

    // 记录历史
    const numberTasks = leagueNumberTasks(live, report);
    matchHistory.push({ hostScore, guestScore, result: isWin ? 1 : (isDraw ? 0 : -1), time: Date.now(),
      ...(numberTasks.length ? { numberTasks } : {}) });
    // 记录本轮对手（getGameInfo 用 round%npcTeams 选对手，这里按同一规则反推）
    const _roundNo = (wins || 0) + (draws || 0) + (losses || 0);
    const _opp = (npcTeams && npcTeams.length > 0) ? npcTeams[(_roundNo - 1 + npcTeams.length) % npcTeams.length] : {};
    lastRoundResults.push({
      attTeam: { id: Number(userId) || 1, name: lp.clubName || '我的球队', pic: '', score: hostScore },
      defTeam: { id: -1, name: (_opp && _opp.name) || '对手球队', pic: normalizeBadge(_opp && _opp.badge, 'league:' + ((_opp && _opp.name) || '') + ':' + ((_opp && _opp.npcIdx != null) ? _opp.npcIdx : 0)), score: guestScore },
    });
    if (lastRoundResults.length > 10) lastRoundResults = lastRoundResults.slice(-10);

    // 更新 NPC 排名（模拟 NPC 之间的比赛）
    finishRound(npcTeams, _roundNo, hostScore, guestScore);

    // 计算当前排名
    const rank = calculateRank(points, goals, fumbles, npcTeams);
    const totalGames = wins + draws + losses;
    const seasonOver = totalGames >= SEASON_MATCHES;
    // 赛季夺冠 → 写天梯赛/玩家联赛+荣誉奖杯的解锁标记（见 markLeagueChampion 注释）
    if (seasonOver) await markLeagueChampion(userId, lp.seasonLv, rank);

    // 计算升降级
    let lvChange = 0;
    if (seasonOver) lvChange = leagueRankChange(rank, npcTeams.length + 1, lp.seasonLv);

    // 构建 drop 奖励
    const drop = [];
    const baseGold = 1000 + lp.seasonLv * 200;
    // 冠军联赛（seasonLv>=8）每场奖励是「冠军点」而不是金币：客户端联赛结算面板两种只显示一种 ——
    //   setLeagueResult: `if rewardGold > 0 then 金币图标+数值 elseif rewardChampionPoint > 0 then
    //   冠军点图标(com_icon_aoshitang.png)+数值`（decompiled_1apk/hash/9199d2396104e650fbe90b74ebf1300f.lua:776-789）。
    // 「冠军点由冠军联赛产出」的依据见 CHAMPION_LV_MIN 处注释（tips.res.winScore）。
    const isChampionLv = (lp.seasonLv || 1) >= CHAMPION_LV_MIN;
    let rewardChampionPoint = 0;
    if (isChampionLv) {
      rewardChampionPoint = isWin ? CHAMPION_POINT_PER_MATCH : Math.floor(CHAMPION_POINT_PER_MATCH * 0.3);
      drop.push({ type: DROP_TYPE.winScore, id: 0, name: '冠军点', num: rewardChampionPoint });
    } else {
      drop.push({ type: DROP_TYPE.gold, id: 0, name: '金币', num: isWin ? baseGold : Math.floor(baseGold * 0.3) });
    }
    // 赞助商奖励（2026-11-01 修）：
    //   胸前广告（main）只在赛季开始发签约金（chooseSponsor 邮件），不按场发；
    //   品牌赞助（vice）按合同方式：pre=每完成1场都发，win=仅获胜场发。
    // 旧实现 main/vice 都只在胜场塞进 drop，且 vice 只发 50% → 奖励不对。
    const spNow = getSponsors(lp.seasonLv);
    let sponsorIncome = 0;
    let sponsorTitle = '';
    if (lp.sponsorVice > 0) {
      const vs = spNow.vice.find(s => String(s.sponsorId) === String(lp.sponsorVice));
      if (vs) {
        const mode = vs.mode || 'win';
        if (mode === 'pre' || isWin) {
          sponsorIncome = (vs.reward && vs.reward[0] && vs.reward[0].num) || 0;
          sponsorTitle = vs.title || '';
        }
      }
    }

    // 票款和本轮赞助一起投递。邮寄失败随比赛结算一并回滚。
    if (sponsorIncome > 0 || ticketReward > 0) {
      const totalIncome = sponsorIncome + ticketReward;
      const parts = [];
      if (sponsorIncome > 0) parts.push('赞助奖金 ' + sponsorIncome);
      if (ticketReward > 0) parts.push('门票收入 ' + ticketReward);
      if (!Number.isSafeInteger(totalIncome)) throw new Error('联赛收入超出范围');
      const sent = await addMail(userId, {
        id: 'mail_league_income_' + lp.seasonNum + '_' + incomeRound,
        sender: '最佳票务',
        title: '联赛收入',
        content: '本轮' + (sponsorTitle ? '「' + sponsorTitle + '」' : '联赛') + '：'
          + parts.join(' + ') + ' 金币，请查收。',
        isRead: false, isLock: false, rewardState: 0,
        items: [{ type: 1, num: totalIncome }],
        expireTime: Date.now() + 7 * 86400000,
        sendTime: Date.now(),
        additionInfo: { type: 0 },
        source: [{ type: 1 }],
      });
      if (!sent) throw new Error('本赛季该轮收入已投递');
    }

    // 大师联赛高评分掉落（tips.res.10：大师联赛、排位赛赛后高评分有机会获得
    // 「免声望赛前特训」）。评分字段拿不到 → 用 3 球以上大胜近似（TODO_VERIFY）：
    // 大胜 40%，普通胜利 15%，每场最多 1 个，直接进账号池 freeNormalTrain。
    if (isWin && Math.random() < (hostScore >= 3 ? 0.4 : 0.15)) {
      const prDrop = await db_get('players', { userId });
      const curFree = (prDrop[0] && prDrop[0].freeNormalTrain) || 0;
      await db_update('players', { userId }, { freeNormalTrain: curFree + 1 });
      drop.push({ type: 28, id: 28, name: '赛前特训', num: 1, quality: 1, pic: 'icon_normal_train.png' });
      console.log('[PVE_DROP] userId=' + userId + ' score=' + hostScore + ':' + guestScore + ' freeNormalTrain=' + (curFree + 1));
    }

    // 两包 LeagueOverEventsLayer 用 44 加载啦啦队立绘。普通胜场没有签约事件，
    // 已签球员的编号、头像和品质不能当作啦啦队素材，否则结算界面无法继续。
    const cheerBoost = [];

    // 构建 bestPlayer（从射手榜中选最佳）
    let bestPlayer = null;
    const shooterEntries = Object.entries(shooterStats);
    if (shooterEntries.length > 0) {
      const [bestId, bestGoals] = shooterEntries.sort((a, b) => b[1] - a[1])[0];
      const bestMember = signedMembers.find(m => String(m.memberId) === bestId);
      bestPlayer = {
        id: parseInt(bestId),
        name: bestMember ? bestMember.name : '最佳球员',
        pic: bestMember ? bestMember.pic : bestId,
        quality: bestMember ? bestMember.quality : 1,
        teamBadge: playerBadge(((await db_get('players', { userId }))[0] || {}).badge, userId),
        zsFlag: 0,
        goals: bestGoals,
        rounds: totalGames,
        goalPerRound: totalGames > 0 ? Math.round((bestGoals / totalGames) * 100) / 100 : 0,
      };
    }

    // 合影信息（赛季结束且排名第一）
    const photoInfo = (seasonOver && rank === 1) ? {
      teamName: lp.clubName || '我的球队',
      season: lp.seasonNum,
      leagueLv: lp.seasonLv,
      players: Object.keys(shooterStats).slice(0, 11),
    } : null;

    const upDownArray = seasonOver ? npcLevelChanges(npcTeams, rank, lp.seasonLv) : [];

    // 赛季排名奖励
    const rewardType = isWin ? 1 : 0;
    const rewardNum = isWin ? (1000 + lp.seasonLv * 300) : Math.floor(baseGold * 0.3);

    // 保存（赛季结束时记录排名和升降级，供 getTeamBasicInfo/beginNewSeason 使用）
    const saveData = {
      wins, draws, losses, goals, fumbles, points, pveTimes, fans,
      shooterStats, matchHistory, lastRoundResults, npcTeams,
      lastMark: null, pveRegenAt: lp.pveRegenAt, pveMaxTimes: PVE_NATURAL_CAP,
    };
    if (seasonOver) {
      saveData.seasonRank = rank;
      saveData.seasonLvChange = lvChange;
    }
    await db_upsert('league_progress', { userId }, saveData);

    // 结算完成，统一清理比赛上下文标记，避免影响后续副本/排位判断
    try { clearMatchContext(userId); } catch (e) {}

    // 联赛结算面板（MatchResultLayer.setLeagueResult）读的是：
    //   points / rank / fans / exp / rewardGold / rewardChampionPoint / ticketReward / lvChange / fansChange
    //   （decompiled_1apk/hash/9199d2396104e650fbe90b74ebf1300f.lua:733-810）
    // rewardGold / rewardChampionPoint 二选一显示（9199d239:776-789 的 if/elseif），冠军联赛只给冠军点。
    const rewardGold = isChampionLv ? 0 : ((drop.find(function (d) { return d.type === 1; }) || {}).num || 0);
    const pr = await db_get('players', { userId });
    if (pr[0]) {
      const _lv = applyTeamExp(pr[0].level, pr[0].exp, matchExp);
      // 结算奖励必须真的入账：面板显示的 rewardGold / rewardChampionPoint 就是这里发的。
      // 旧实现只显示不入账（players 里只有 level/exp 被更新）—— 那是「假结算」。
      // 冠军点存 players.championPoint，champion@* 商店的余额读的就是这个字段。
      const gain = { level: _lv.level, exp: _lv.exp };
      if (rewardGold > 0) gain.gold = (pr[0].gold || 0) + rewardGold;
      if (rewardChampionPoint > 0) gain.championPoint = addChampionPoints(pr[0], rewardChampionPoint);
      await db_update('players', { userId }, gain);
    }

    return {
      state: 1,
      data: {
        state: 1,
        recordId: matchId,
        cheerBoost,
        rank,
        seasonOver,
        season: lp.seasonNum,
        leagueLv: lp.seasonLv,
        photoInfo,
        drop,
        lvChange,
        bestPlayer,
        rewardType,
        rewardNum,
        upDownArray,
        // —— 联赛结果面板字段 ——
        points,
        fans,
        fansChange: isWin ? 1 : (isDraw ? 0 : -1),
        exp: matchExp,
        rewardGold,
        rewardChampionPoint,
        ticketReward: ticketReward,
        isWin: isWin ? 1 : 0,
      },
    };
  }

  // === 标记比赛完成（记录比赛过程数据） ===
  if (action === 'pve@markGame') {
    const matchId = optionalLeagueMatchId(q, params, 6);
    const live = getMS(userId);
    if (matchId === null || (matchId && (live.matchKind !== 'league' || live.matchId !== matchId))) {
      return { state: 0, data: { msg: '比赛已过期' } };
    }
    const result = q.result ?? params[0] ?? q.param1 ?? '';
    const statStr = q.stat || params[1] || q.param2 || '{}';
    const _hostTurn = parseInt(q && q.hostTurn);
    const hostTurn = isNaN(_hostTurn) ? (parseInt(params[2]) || 0) : _hostTurn;
    const _guestTurn = parseInt(q && q.guestTurn);
    const guestTurn = isNaN(_guestTurn) ? (parseInt(params[3]) || 0) : _guestTurn;
    const numTask = (q && q.numTask) || params[4] || '';

    let stat = {};
    try { stat = JSON.parse(statStr); } catch (e) {}

    const lp = await getOrCreateLeagueProgress(userId);
    // 注意：pve@markGame 是**每个回合**都会调一次的（915a64b9:2692-2740 markMatchRoundResult，
    // 每次进攻/防守回合结束都发）。旧实现往 matchHistory 里 push → 一场 24 条、
    // 50 条上限两场就顶满，还会污染「辉煌历程」战绩列表（player.js 读 matchHistory）。
    // 这里只存「本场最新一次标记」，结算时（power@updateFightResult 兜底分支）读它。
    const score = String(result).match(/^(\d+)[:：](\d+)$/);
    const lastMark = {
      ...(matchId ? { matchId } : {}),
      result, hostTurn, guestTurn, numTask,
      hostScore: stat.hostScore ?? stat.attScore ?? Number(score?.[1] || 0),
      guestScore: stat.guestScore ?? stat.defScore ?? Number(score?.[2] || 0),
      time: Date.now(),
    };
    await db_upsert('league_progress', { userId }, { lastMark });

    return { state: 1, data: { state: 1 } };
  }

  // === 获取所有成员（副本备战页使用，与主界面签约列表一致） ===
  if (action === 'pve@getMembers') {
    const members = await db_get('members', { userId });
    const signed = members.filter(m => m.isSigned !== false);
    const inventory = await rosterInventory(userId);
    const membersMap = {};
    for (const m of signed) {
      membersMap[m.memberId] = rosterCard(m, inventory);
    }
    return { state: 1, data: { members: membersMap } };
  }

  // === 购买比赛次数费用 ===
  // 客户端 PrvilegeInterface（f71ed0f3fd43c4f79eabfc5af8eda211.lua:80-95）只读
  // data.tipType / cost / totalTimes / buyTimes / addTime / nextVip：
  //   `if totalTimes <= buyTimes and addTime ~= -1 then` 就弹「今日已无购买次数」，
  //   否则弹 `instance.notEnoughLeagueMatch`＝"您可以使用 💎cost 购买 1 场联赛次数
  //   （今日已购买 buyTimes/totalTimes 次）"（a1a602dd:271）。
  // → cost 是**钻石**，buyTimes 是**今日已购次数**，totalTimes 是每日购买上限。
  if (action === 'pve@getBuyPveCost') {
    const lp = await getOrCreateLeagueProgress(userId);
    const buyTimes = lp.buyTimesDate === buyTimesDayKey() ? integer(lp.buyTimes ?? 0) : 0;
    const totalTimes = integer(lp.maxBuyTimes ?? 5);
    const cost = 50 + buyTimes * 20;
    if (buyTimes < 0 || totalTimes < 0 || !Number.isSafeInteger(cost)) return leagueBalanceError();
    return {
      state: 1,
      data: {
        tipType: 3,
        cost,
        totalTimes,
        buyTimes,
        addTime: 1,
        nextVip: 0,
      },
    };
  }

  // === 购买比赛次数 ===
  if (action === 'pve@buyPveTimes') {
    const lp = await getOrCreateLeagueProgress(userId);
    const _bd = buyTimesDayKey();
    const currentBuyTimes = lp.buyTimesDate === _bd ? integer(lp.buyTimes ?? 0) : 0;
    const maxBuy = integer(lp.maxBuyTimes ?? 5);
    if (currentBuyTimes < 0 || maxBuy < 0 || applyPveRegen(lp) == null ||
        !Number.isSafeInteger(lp.pveTimes + 1)) return leagueBalanceError();
    if (currentBuyTimes >= maxBuy) {
      // 客户端 f71ed0f3:87 提示 `instance.notEnoughLeagueMatchForBuy`（「今日已无购买次数」）
      return { state: 1, data: { state: 0, msg: '今日已无购买次数' } };
    }
    const cost = 50 + currentBuyTimes * 20;
    // 扣钻石：客户端确认框 `instance.notEnoughLeagueMatch` 里的 💎 就是 cost
    // （f71ed0f3:81 costDiamondCount = slot1.cost，:25 确认后才发请求）
    const playerRows = await db_get('players', { userId });
    const player = playerRows[0] || {};
    const currentDiam = integer(player.diam ?? 0);
    if (currentDiam < 0 || !Number.isSafeInteger(cost)) return leagueBalanceError();
    if (currentDiam < cost) {
      return { state: 1, data: { state: 0, msg: '钻石不足' } };
    }
    if (!await db_update('players', { userId }, { diam: currentDiam - cost })) throw new Error('联赛购买扣款失败');
    const buyTimes = currentBuyTimes + 1;
    const pveTimes = lp.pveTimes + 1;
    await db_upsert('league_progress', { userId }, {
      buyTimes, buyTimesDate: _bd, pveTimes, pveMaxTimes: PVE_NATURAL_CAP, pveRegenAt: lp.pveRegenAt,
    });
    const res = await getPlayerResources(userId);
    return { state: 1, data: { state: 1, pveTimes, gold: res.gold, diam: res.diam, energy: res.energy } };
  }

  return null;
}

module.exports = { handle, buildLeaguePrepare, readLeagueFightResult, hasLeagueApplication };
