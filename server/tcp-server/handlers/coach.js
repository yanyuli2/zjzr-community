'use strict';
// ============================================================
// Coach handlers — coach@* endpoints
// ============================================================
const fs = require('fs');
const path = require('path');
const { isBadgeToken } = require('../badges');
const { trainStaff, validAmount } = require('../staff-growth');
const { REPUTATION, reputationBalance } = require('../progression-config');
const { db_get, db_update, getPlayerResources } = require('../db');

// 教练俱乐部（现实对应，见 data/coach_clubs.json）：用于官方「俱乐部加成三型」
const COACH_CLUBS = (() => {
  try {
    const arr = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'coach_clubs.json'), 'utf8'));
    const m = {};
    for (const x of arr) m[x.coach] = { club: x.club, type: Number(x.type) || 2 };
    return m;
  } catch (e) { return {}; }
})();
// 三型加成（百分比）
const CLUB_BONUS_BY_TYPE = {
  1: { resist: 0.08, kick: 0.08 },
  2: { hp: 0.08, keep: 0.08, intercept: 0.04 },
  3: { att: 0.08, pass: 0.08, intercept: 0.08, def: 0.08 },
};

// 教练俱乐部「体系」技能：客户端教练详情/预设阵型有 3 个技能位（17576308:209-255），
// 旧数据只有「打法(AI)+阵型」2 个，体系只作为 club/clubType 隐形字段，第 3 格永远空着。
// 这里按俱乐部补一条 type=5 的体系技能（效果与 applyCoachClubBonus 一致），供显示/说明。
const CLUB_ATTR_NAMES = { hp: '体力', att: '突破', kick: '射门', pass: '传球', def: '抢断', intercept: '拦截', keep: '守门', resist: '弹跳' };
function buildClubSystemSkill(club, clubType, sample) {
  const bonus = CLUB_BONUS_BY_TYPE[clubType] || CLUB_BONUS_BY_TYPE[2];
  const parts = Object.keys(bonus).map(k => CLUB_ATTR_NAMES[k] + '+' + Math.round(bonus[k] * 100) + '%');
  return {
    skillId: 7000 + (Number(clubType) || 2),
    action: 'club_system_' + (Number(clubType) || 2),
    name: club + '体系',
    pic: (sample && sample.pic) || '3002',
    effect: Object.keys(bonus).map(k => k + '_p=' + bonus[k]).join('&'),
    intro: '同俱乐部 ' + club + ' 球员 ≥6 人时，全队 ' + parts.join('、') + '（教练 LV30 开启）',
    type: 5,
    mutex: '',
  };
}

// 加载教练模板库
const COACH_DB = {};
const COACH_DB_PATH = path.join(__dirname, '..', 'data', 'coaches.data.json');
try {
  const text = fs.readFileSync(COACH_DB_PATH, 'utf8');
  text.trim().split('\n').filter(Boolean).forEach(line => {
    const c = JSON.parse(line);
    COACH_DB[c.coachId] = c;
  });
  console.log('[COACH] Loaded ' + Object.keys(COACH_DB).length + ' coach templates');
} catch (e) {
  console.log('[COACH] coaches.data.json not available:', e.message);
}

// 与教练体系的 club 同源。badge 和 badge_2 均有图，未核实的地区不按散列分配队徽。
const CLUB_BADGE = new Map(Object.entries({
  皇马: 'real-madrid', 尤文: 'juventus', 龙之队: 'china', 巴萨: 'barcelona',
  瓦伦西亚: 'valencia', 塞维利亚: 'sevilla', 曼联: 'manutd', 拜仁: 'bayern',
  马竞: 'atletico', 马拉加: 'malaga', 毕尔巴鄂竞技: 'ath-club', 塞尔塔维戈: 'celta',
  AC米兰: 'milan', 比利亚雷尔: 'villarreal', 国米: 'inter',
}));
function coachBadge(coach) {
  const template = COACH_DB[coach.coachId || coach.id] || coach;
  if (isBadgeToken(coach.teamBadge)) return coach.teamBadge;
  if (isBadgeToken(template.teamBadge)) return template.teamBadge;
  return CLUB_BADGE.get(COACH_CLUBS[template.name]?.club || coach.club || template.club);
}

// 异步 DB fallback：文件加载失败时从 coaches 集合加载
let _coachDbInitPromise = null;
async function ensureCoachDB() {
  if (Object.keys(COACH_DB).length > 0) return;
  if (_coachDbInitPromise) return _coachDbInitPromise;
  _coachDbInitPromise = (async () => {
    try {
      const rows = await db_get('coaches', {});
      if (rows.length > 0) {
        rows.forEach(c => { COACH_DB[c.coachId] = c; });
        console.log('[COACH] Loaded ' + rows.length + ' coach templates from coaches collection');
      }
    } catch (e) { console.log('[COACH] Failed to load coaches from collection:', e.message); }
  })();
  return _coachDbInitPromise;
}

// 旧号和无效席位仅在显示时过滤。整表追加和定点修改必须使用未过滤的副本。
function knownCoach(c) {
  return validAmount(c?.coachId) && Object.hasOwn(COACH_DB, c.coachId);
}

function visibleCoaches(rows) {
  return rows.filter(knownCoach).map(c => ({
    ...c, appointType: validAmount(c.appointType) && Number(c.appointType) <= 3 ? Number(c.appointType) : 0,
  }));
}

async function getPlayerCoaches(userId, { preserveUnknown = false, readOnly = false } = {}) {
  const [p = {}] = await db_get('players', { userId });
  const raw = p.coaches ?? [];
  if (!Array.isArray(raw)) return [];
  if (raw.length || readOnly) return preserveUnknown ? structuredClone(raw) : visibleCoaches(raw);
  if (coachPositions(p, [])[0].state === 0) return [];
  const starterId = COACH_DB[10301] ? 10301 : Number(Object.keys(COACH_DB)[0]);
  if (!starterId) return [];
  const coaches = [{ coachId: starterId, level: 1, exp: 0, appointType: 1 }];
  await db_update('players', { userId }, { coaches });
  return coaches;
}

// 合并模板 + 玩家数据，输出客户端兼容的教练对象
// 字段名对齐客户端反编译代码：26d5af43.lua + c2ffbdb2.lua
// 2 号 AI 技能（breakSkill）40 级开放（2016-10-20 爆料：教练 40 级技能开放）
function filterBreakByLevel(breakSkills, lv) {
  if (!Array.isArray(breakSkills)) return [];
  const openLv = 40;
  return (Number(lv) || 1) >= openLv ? breakSkills.map(s => Object.assign({}, s, { openLv })) : [];
}

const { COACH_SKILLS } = require('../skill-config');
// ima 015、012 与 860149cf：按风格挑选二阶段 AI，沿用原号码图和技能 ID。
// 进攻的 coach_gsjb 只有展示映射，5ff985b0 的工厂未实现它。
const aiGroups = {
  1: ['csqc', 'lqdb', 'dlss', 'fyw', 'kbtq', 'zqyh'],
  2: ['hczhg', 'tqjw', 'jzyp', 'mfqy', 'qdf', 'jqss', 'hflx'],
  3: ['ksfj', 'dlss', 'mfqy', 'csqc', 'lldh', 'wczs', 'cdsm'],
};
const breakTemplates = Object.fromEntries(Object.values(COACH_DB).flatMap(c =>
  (c.breakSkill || []).map(s => [s.action, s])));

function aiOption(action, choose) {
  const { skillId, pic } = breakTemplates[action];
  const { name, intro, effect } = COACH_SKILLS[action];
  return { id: skillId, skillId, action, name, description: name, intro: '主帅任命后，' + intro, pic, effect, skillType: 2, choose };
}

function aiOptions(info) {
  const selected = info.breakSkill.find(s => s.choose && s.skillType === 2)?.action;
  const innate = info.skills.find(s => s.type === 6)?.action;
  return (aiGroups[info.style] || []).filter(key => 'coach_' + key !== innate)
    .map(key => aiOption('coach_' + key, selected === 'coach_' + key));
}

// fix122 本地推算。沿用 4222 阵型的 5 个射正百分点。两包 3291122f 的
// formation_1 在原引擎按本方指定战线人数增减，每次回合独立应用，不能提前加到面板。
const formationEffects = [
  { id: 400001, name: '前锋协同', effect: 'kicke=0.04&effect=2,4,0.01',
    intro: '阵型匹配时，前锋射正率提高4个百分点。第2名前锋起，每多1人再提高1个百分点。攻防训练无效。' },
  { id: 400002, name: '门将施压', effect: 'kicke=-0.05&effect=1,0,0',
    intro: '阵型匹配时，门将使对方射正率降低5个百分点。攻防训练无效。' },
];
function formationOptions(style, pic, selected) {
  if (!pic || ![1,2,3].includes(style)) return [];
  return formationEffects.filter((_, i) => style === 3 || style === i + 1).map(x => ({
    ...x, skillId: x.id, description: x.name, action: 'formation_1', skillType: 4,
    pic, choose: selected === x.id,
  }));
}

// ima 020、015：40、50 级分别精修到下一档。老档超过门槛的等级不回退。
const REFINE_EXP = [100, 200]; // 保留项目已有经验档
function refineState(t, u) {
  const level = u.level ?? u.lv ?? t.level ?? 1;
  const lv = validAmount(level) && Number(level) > 0 ? Number(level) : 1;
  const inferred = lv > 50 ? 2 : lv > 40 ? 1 : 0;
  const star = u.breakStar ?? u.breakLv ?? inferred;
  const stage = validAmount(star) && Number(star) <= REFINE_EXP.length && lv >= 30 + Number(star) * 10
    ? Math.max(inferred, Number(star)) : inferred;
  // 旧档允许只记 lv 或 breakLv，超过旧上限的等级也不回退。冲突字段不能用较大值解锁。
  const valid = ['level', 'lv'].every(k => u[k] === undefined || (validAmount(u[k]) && Number(u[k]) === lv)) &&
    ['breakStar', 'breakLv'].every(k => u[k] === undefined || (validAmount(u[k]) && Number(u[k]) === stage)) &&
    (u.breakExp === undefined || (validAmount(u.breakExp) && Number(u.breakExp) <= (REFINE_EXP[stage] ?? 0)));
  // 阵型标记与打法共用数组。保留唯一的旧选，不按数组顺序代选，也不把对象原型当技能。
  const learned = u.breakSkillLearned === undefined ? [] : u.breakSkillLearned;
  const known = Array.isArray(learned) && learned.every(key => typeof key === 'string' &&
    (/^formation_[1-9]\d*$/.test(key) || Object.hasOwn(breakTemplates, key)));
  const actions = known ? learned.filter(key => Object.hasOwn(breakTemplates, key)) : [];
  // 历史 formation_1 没有写入选项，不能替玩家猜选进攻或防守。
  const choice = u.formationAwakeId;
  const validChoice = choice === undefined || (stage >= 1 && validAmount(choice) &&
    formationOptions(t.style, t.skills?.find(s => s.type === 4)?.pic, Number(choice)).some(s => s.choose));
  const ok = valid && validChoice && known && new Set(learned).size === learned.length && actions.length <= 1 &&
    (!actions.length || (stage > 0 && actions[0] !== t.breakSkill?.[0]?.action));
  return { lv, stage, valid: ok, selected: ok && actions[0] };
}

function buildCoachInfo(template, userData, player = {}, refinement) {
  const t = template || {};
  const u = userData || {};
  const { lv, stage, valid, selected } = refinement || refineState(t, u);
  const maxLv = valid ? Math.max(lv, Math.min(t.maxLv || 30, 40 + 10 * stage)) : lv;
  // c2ffbdb2:62–72 直接比较两个数值。仅在回包中转换旧数字串，不清洗旧档。
  const exp = validAmount(u.exp) ? Number(u.exp) : Number(t.exp || 0);
  const expToNext = validAmount(u.expToNext) && Number(u.expToNext) > 0
    ? Number(u.expToNext) : Number(t.expToNext || 500);
  const star = u.star !== undefined ? u.star : (t.star || 0);
  const exchanged = exchangeProfile(t,u);
  const teamBadge = exchanged ? exchanged.teamBadge : coachBadge(t);
  const club = exchanged?.club || COACH_CLUBS[t.name]?.club || t.club || '';
  // 10626 与高指导均为防守风格、4222、射门精通，龙之队沿用其第三型数值及现有名单。
  const clubType = exchanged ? exchanged.clubType : t.coachId === 10614 ? 3 : COACH_CLUBS[t.name]?.type || 0;
  const style = aiGroups[t.style] ? t.style : 0;
  const innate = t.breakSkill?.[0];
  const breakSkills = filterBreakByLevel(innate ? [innate] : [], lv);
  if (selected) {
    breakSkills.push(aiOption(selected, true));
  }
  const coachSkills = (exchanged?.skills || t.skills || []).map(s => ({ ...s }));
  if (club && !coachSkills.some(s => Number(s.type) === 5)) {
    const sys = buildClubSystemSkill(club, clubType, coachSkills[0]);
    coachSkills.push(sys);
  }
  // 40 级前展示锁定格。模板中的其他候选不自动进入比赛。
  if (innate && !coachSkills.some(s => Number(s.type) === 6)) {
    const cfg = COACH_SKILLS[innate.action];
    coachSkills.push({ ...innate, type: 6, name: cfg?.name || innate.name, intro: cfg?.intro || innate.intro || '' });
  }
  const unlock = { 4: 10, 2: 20, 5: 30, 6: 40 };
  for (const s of coachSkills) {
    if (t.coachId === 10614 && s.action === 'club_system') {
      const system = buildClubSystemSkill(club, clubType, s);
      Object.assign(s, { intro: '场上有6名龙之队球员时，全队突破、传球、拦截、抢断各提高8%。',
        effect: system.effect, learn: true });
    }
    if (t.coachId === 10614 && s.action === 'point_reduce') {
      // 对照本人高举高打和精通，反向使用5%。只由原主帅引擎执行一次。
      Object.assign(s, { learn: true, effect: 'att_p=-0.05', intro: '担任主教练时，对方全队突破降低5%。' });
    }
    if (s.type === 5 && teamBadge) s.teamBadge = teamBadge;
    // 详情与实战共用同一增量，阵型原始表里的 1.05/1.1 包含基础值。
    const cfg = COACH_SKILLS[s.action];
    // b5d6b8ef：普通决策和场内阵型技只取主帅。精通在服务器按任命席位逐项计入。
    const action = s.action;
    if (action === 'ai_6' && (exchanged ? Number(u.exchangeOrigins.ai) : t.coachId) === 10614) s.name = '高举高打'; // 官网新闻 451
    if (cfg && /^ai_[1-8]$/.test(action)) {
      // e8319b75、9f0b326e、1ec48f6c、3b535f6c 均读取各教练下发的 effect。
      const pct = Number(new URLSearchParams(normalizeCoachSkillEffect(action, s.effect)).get('effect')) * 100;
      const ai = {
        ai_1: '前锋自动时优先用技能，其次选强力射门。强力选项额外增加基础威力的' + pct + '%。',
        ai_3: '前锋自动时优先用技能，其次选精准射门。精准选项射正率额外增加' + pct + '个百分点。',
        ai_4: '门将自动时优先用可用技能。选择扑救时守门值提高' + pct + '%。',
        ai_5: '按当前球路优先传给能发动突破或射门技能的前锋。',
        ai_6: '前腰传高空球，优先找能发动高球技能的前锋。突破时额外计入传球值的' + pct + '%。',
      };
      s.intro = '主帅指挥，' + (ai[action] || cfg.intro);
    } else if (s.type === 6 && cfg && action.startsWith('coach_')) {
      s.intro = '主帅任命后，' + cfg.intro;
    } else if (action === 'defence') {
      s.intro = '主帅指挥，双方同时耗尽体力时，防守方优先断球。';
    } else if (s.attribute && action.startsWith('mastery_')) {
      s.intro = '主帅或助教任命后，' + s.intro;
    } else if (cfg && action.startsWith('formation_') && normalizeCoachSkillEffect(action, s.effect) === cfg.effect) {
      const delta = Number(cfg.effect.split(',')[1]);
      s.intro = '主帅指挥，' + cfg.intro;
      if (action === 'formation_turn_change') s.intro = '主帅使用 3-1-3-3 阵型时增加' + delta + '次进攻。';
      if (action === 'formation_def_change' || action === 'formation_intercept_change') {
        s.intro += Math.round(delta * 100) + '%。';
      }
    }
    if (valid && s.type === 4 && stage >= 1) {
      const choices = formationOptions(style, s.pic, Number(u.formationAwakeId));
      if (choices.length && u.formationAwakeId === undefined && (!validAmount(player.level) || Number(player.level) < 150)) {
        s.intro = (s.intro || '') + '球队150级可选阵型觉醒。';
      } else if (choices.length) {
        s.breakSkills = choices.filter(item => item.choose);
        s.breakSkillState = s.breakSkills.length ? 2 : 1;
        breakSkills.push(...s.breakSkills);
      } else s.intro = (s.intro || '') + '暂无可选阵型觉醒。';
    }
    s.openLv = unlock[s.type] || 1;
    s.learn = lv >= s.openLv && s.learn !== 0 && s.learn !== false;
    if (valid && s.type === 2 && (style || selected) && lv >= 50 && stage === 2) {
      s.breakSkills = selected ? [aiOption(selected, true)] : [];
      s.breakSkillState = selected ? 2 : 1;
    }
  }
  coachSkills.sort((a, b) => a.openLv - b.openLv);
  const info = {
    id: t.coachId,                          // 客户端读 .id
    name: t.name || '',
    aliases: t.aliases || [],
    quality: t.quality || 1,
    pic: t.pic || ('coach_' + t.coachId),   // 头像资源key
    pic1: t.pic1 || t.pic || ('coach_' + t.coachId), // 列表头像
    teamBadge,
    type: t.type || 1,                      // 教练类型: 1=保守 2=均衡 3=激进 4=全部
    lv: lv,                                 // 客户端读 .lv
    maxLv,
    worthLv: Math.min(9, u.worthLv || t.worthLv || t.quality || 1), // 评价等级
    exp: exp,
    upgradeExp: expToNext,                  // 客户端读 .upgradeExp
    star: star,
    maxStar: t.maxStar || 3,
    breakStar: stage,
    // c2ffbdb2:227 直接判断真值，数字 0 也会把精修按钮盖到训练按钮上。
    inBreakLv: valid && validAmount(player.level) && Number(player.level) >= 150 && stage < REFINE_EXP.length && lv === 40 + 10 * stage,
    formationId: exchanged?.formationId || inferCoachFormationId(t),
    style,
    isMaster: t.quality === 6 && lv >= 20, // ima 085、c2ffbdb2:575，大师交流
    club: club,
    clubType: clubType,
    skills: coachSkills,
    breakSkill: breakSkills,
    appointType: u.appointType || 0,        // 0=未任命, 1=进攻主教练, 2=防守主教练, 3=助理教练
    bookPiece: Number(player.coachBook) || 0,
    maxBookPiece: t.maxBookPiece || 0,
    addExpCost: t.addExpCost || 100,
    normalCoachTrain: Number(u.normalCoachTrain ?? t.normalCoachTrain ?? 5),
    coachTrain: Number(u.coachTrain ?? t.coachTrain ?? 3),
    // attrsSelectInfo 必须是 8 位**字符串**（每位=对应属性是否勾选一键培养，客户端
    // updateOneKeySelectAtt 按 string.sub 拆 8 字符，c2ffbdb2:867-877；Actions.lua:594
    // 请求里也是 %s）。发空表 {} 会让 string.len 抛错、详情页回调在渲染前就崩 ——
    // 2026-10-31 用户反馈「查看教练详情会发现全部不可见」的根因。
    attrsSelectInfo: (typeof u.attrsSelectInfo === 'string' && /^[01]{8}$/.test(u.attrsSelectInfo)) ? u.attrsSelectInfo : '00000000',
    // 属性加成三件套：客户端 parseTrainData（c2ffbdb2:2363-2383）按逗号拆 8 个数字，
    // 缺失时属性区显示 "+nil%"。
    // 教练初始培养属性：模板 baseAdd 优先（2026-11-01 用户口径：
    // 恩里克 Q6 = 体力5%/射门5%/突破6%/传球6%，每降 1 品 ÷3；有原文数据的教练单独覆盖）
    baseAdd: (trainingVector(u.baseAdd, false) || trainingVector(t.baseAdd, false) || Array(8).fill(0)).join(','),
    extraAdd: savedTraining(t, u),
    addUp: NO_TRAIN,
    maxTalent: t.maxTalent || 100,
    needAdd: t.needAdd || 0,
    // 官网 gg_455 与原包 c2ffbdb2:966、1016 的单次价格一致。
    trainZanCost: REPUTATION.coachTraining,
    trainDiamCost: 50,
    maxNormalCoachTrainNum: t.maxNormalCoachTrainNum !== undefined ? t.maxNormalCoachTrainNum : 5,
    maxCoachTrainNum: t.maxCoachTrainNum !== undefined ? t.maxCoachTrainNum : 3,
    isTeacher: t.quality === 5 && lv >= 20,
  };
  // cb260b8b:83，精修成功弹窗按 totalAdd 拆出八项属性再排序。
  info.totalAdd = Object.values(coachAttributes(info)).join(',');
  return info;
}

// effect 格式转换：对象 {"att":5} → 字符串 "att=5"（Lua SkillAttribute:addEffect 要求字符串）
function normalizeEffect(effect) {
  if (typeof effect === 'string') return effect;
  if (effect && typeof effect === 'object') {
    return Object.entries(effect).map(([k, v]) => k + '=' + v).join('&');
  }
  return '';
}

// 从教练阵型技能推导出真实阵型 id（1=4321, 2=3133, 3=5311, 4=4222, 5=3232），
// 替代早期遗留的假 id 442（客户端 AddLineKicke/Formation* 用 1..5 匹配 team.formationId）。
const COACH_FORMATION_BY_ACTION = {
  formation_def_change: 1,
  formation_turn_change: 2,
  formation_hp_change: 3,
  formation_kicke_change: 4,
  formation_intercept_change: 5,
};
function inferCoachFormationId(coachData) {
  const cur = Number(coachData && coachData.formationId);
  if (cur >= 1 && cur <= 15) return cur;
  const skills = (coachData && coachData.skills) || [];
  for (const s of skills) {
    if (!s || !s.action) continue;
    if (COACH_FORMATION_BY_ACTION[s.action]) return COACH_FORMATION_BY_ACTION[s.action];
    if (String(s.action).startsWith('formation_')) {
      const m = String(s.effect || '').match(/effect=(\d+)/);
      if (m) { const fid = parseInt(m[1], 10); if (fid >= 1 && fid <= 15) return fid; }
    }
  }
  return 4; // 4-2-2-2
}

// 教练技能 effect 对齐 1.apk 反编译客户端类读取的真实键（2026-12-11）：
//   ai_1/2/3/4/6/7 (9f0b326e/e8319b75等) 读 getEffect("effect", 0)；
//   coach_* 突破技 (b88572d3) 读 getEffect("effect", 0) 作概率（coach_zqyh 读 kicke，coach_wczs 读分钟）；
//   旧种子里的 "att=5"/"def=5"/"kick=5" 会让客户端读到 0、技能永不触发。数值标 TODO_VERIFY。
const COACH_AI_DEFAULT_EFFECT = {
  ai_1: 'effect=0.1',
  ai_2: 'effect=0.1',
  ai_3: 'effect=0.1',
  ai_4: 'effect=0.1',
  ai_6: 'effect=0.1',
  ai_7: 'effect=0.1',
  jiaolianshensu: 'effect=0.5',
  tiexuejiaotou: 'effect=60',
  chenshengzhuiji: 'effect=0.15',
  zhongchangjiaosha: 'effect=0.5',
  changbiantixing: 'effect=1.0',
  ban_num: 'num=10,1',
};
function normalizeCoachSkillEffect(action, rawEffect) {
  const s = normalizeEffect(rawEffect);
  const act = String(action || '');
  // ae511c9b / 53944166 的结果在 d7de3fbf 又加回基础值，模板的总倍率需转成增量。
  if (act === 'formation_def_change' && s === 'effect=1,1.05') return 'effect=1,0.05';
  if (act === 'formation_intercept_change' && s === 'effect=5,1.1') return 'effect=5,0.1';
  if (act.startsWith('formation_')) return s || 'effect=4,1.05';
  if (act === 'coach_zqyh' || act === 'coach_wczs') return COACH_SKILLS[act].effect;
  if (act.startsWith('coach_')) return /effect=/.test(s) ? s : 'effect=0.5';
  if (act === 'ban_num') return /num=/.test(s) ? s : 'num=10,1';
  if (COACH_AI_DEFAULT_EFFECT[act]) {
    return /effect=/.test(s) ? s : COACH_AI_DEFAULT_EFFECT[act];
  }
  return s;
}

function coachAttributes(info) {
  const sum = [0, 0, 0, 0, 0, 0, 0, 0];
  for (const str of [info.baseAdd, info.extraAdd, info.addUp]) {
    if (!str) continue;
    String(str).split(',').forEach((v, i) => { if (i < 8) sum[i] += Number(v) || 0; });
  }
  return { hp: sum[0], att: sum[1], kick: sum[2], pass: sum[3], def: sum[4], keep: sum[5], intercept: sum[6], resist: sum[7] };
}

// 构建比赛用的教练对象（对齐 MatchEngine e8f7dc2d:97-121 + Coach.lua 732452bc:33-66）
function buildCoachForMatch(coachData) {
  const combatSkills = (coachData.skills || [])
    .filter(s => s && s.learn !== false && !s.attribute &&
      (Number(s.type) === 2 || Number(s.type) === 4 || s.action === 'defence' || s.action === 'point_reduce'))
    .map(s => ({
      skillId: s.skillId,
      name: s.name,
      type: ['defence', 'point_reduce'].includes(s.action) ? 4 : Number(s.type),
      action: s.action,
      mutex: s.mutex || '',
      effect: normalizeCoachSkillEffect(s.action, s.effect),
    }));
  const breakSkills = filterBreakByLevel(coachData.breakSkill, coachData.lv || coachData.level || 1).map(s => ({
    skillId: s.skillId,
    skillName: s.skillName || s.name,
    skillType: Number(s.skillType || s.type || 2),
    action: s.action,
    mutex: s.mutex || '',
    effect: normalizeCoachSkillEffect(s.action, s.effect),
  }));
  return {
    id: coachData.id || coachData.coachId,
    coachId: coachData.id || coachData.coachId, // 备战 showMainCoach 按 coachId 查自定义头像
    name: coachData.name,
    type: coachData.appointType === 1 ? 1 : 0,
    formationId: inferCoachFormationId(coachData),
    club: coachData.club, clubType: coachData.clubType,
    mastery: coachData.skills?.find(s => s.attribute && s.learn)?.attribute,
    // 比赛内 ReportLayer.initCoachPanel 会读 lv/quality/pic/teamBadge：
    // 缺 lv 会直接 "attempt to compare number with nil"，整场比赛渲染中断
    lv: coachData.lv || coachData.level || 1,
    level: coachData.lv || coachData.level || 1,
    maxLv: coachData.maxLv || 60,
    quality: coachData.quality || 1,
    pic: coachData.pic || ('coach_' + (coachData.id || coachData.coachId)),
    teamBadge: coachData.club ? CLUB_BADGE.get(coachData.club) : coachBadge(coachData),
    star: coachData.star || 0,
    breakStar: coachData.breakStar || 0,
    inBreakLv: !!coachData.inBreakLv,
    style: coachData.style ?? 1,
    isMaster: !!coachData.isMaster,
    appointType: coachData.appointType || 0,
    attrPct: coachAttributes(coachData),
    skills: combatSkills,
    breakSkill: breakSkills,
  };
}

// 旧档 addUp 是累计整数点。c2ffbdb2:725、1596、2363 只把待确认的变化放在响应 addUp。
const NO_TRAIN = '0,0,0,0,0,0,0,0';
function trainingRate(points) {
  return points.map(v => v / 10000).join(',');
}

function trainingVector(value, integer = true) {
  const parts = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(parts) || parts.length !== 8) return null;
  const numbers = [];
  for (const part of parts) {
    const v = typeof part === 'string' ? part.trim() : part;
    if (typeof v !== 'number' && !(typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v))) return null;
    const n = Number(v);
    if (integer ? !Number.isSafeInteger(n) : !Number.isFinite(n) || Math.abs(n * 10000) > Number.MAX_SAFE_INTEGER) return null;
    numbers.push(n);
  }
  return numbers;
}

function pendingTraining(row) {
  const points = trainingVector(row._pendingTrain?.addUp);
  // 单次待确认值取自 trainCoach 的普通、特殊两种区间。批量结果不走此处。
  return points && points.every(v => v >= -3 && v <= 10) ? points : null;
}

function savedTraining(t, u) {
  const extra = trainingVector(u.extraAdd, false) || trainingVector(t.extraAdd, false) || Array(8).fill(0);
  const points = trainingVector(u.addUp) || Array(8).fill(0);
  return extra.map((v, i) => (v * 10000 + points[i]) / 10000).join(',');
}

function applyTraining(row, tpl, delta) {
  const points = (trainingVector(row.addUp) || Array(8).fill(0)).map((v, i) => v + delta[i]);
  if (!points.every(Number.isSafeInteger)) return false;
  row.addUp = points.join(',');
  // 沿用本地评价算法。客户端等级图最高为 9（c2ffbdb2:2408、2432）。
  const total = points.reduce((sum, v) => sum + Math.max(0, v), 0);
  row.worthLv = Math.min(99, (tpl.quality || 1) + Math.floor(total / 20));
  return true;
}

async function trainCoach(action, params, userId, q) {
  const reject = msg => ({ state: 0, data: { state: 0, msg } });
  const requested = q.coachId ?? params[0];
  if (!validAmount(requested)) return reject('教练编号异常');
  const coachId = Number(requested);
  const tpl = COACH_DB[coachId];
  const [player] = await db_get('players', { userId });
  const coaches = Array.isArray(player?.coaches) ? player.coaches.slice() : [];
  const matches = c => knownCoach(c) && Number(c.coachId) === coachId;
  if (coaches.filter(matches).length > 1) return reject('教练记录不唯一');
  const index = coaches.findIndex(matches);
  if (!tpl || index < 0) return reject('尚未聘用该教练');
  const row = { ...coaches[index] };
  coaches[index] = row;
  const info = buildCoachInfo(tpl, row, player);

  const pending = pendingTraining(row);
  if ((row._pendingTrain != null && !pending) ||
      (row.addUp != null && !trainingVector(row.addUp)) ||
      (row.baseAdd != null && !trainingVector(row.baseAdd, false)) ||
      (row.extraAdd != null && !trainingVector(row.extraAdd, false))) {
    return reject('教练培养记录不完整，已保留原记录');
  }
  if (action === 'coach@saveTrain') {
    if (!pending) return reject('没有待保存的培养结果');
    if (!applyTraining(row, tpl, pending)) return reject('教练培养数值超出范围');
    delete row._pendingTrain;
    const coachInfo = buildCoachInfo(tpl, row, player);
    await db_update('players', { userId }, { coaches });
    return { state: 1, data: {
      baseAdd: info.baseAdd, extraAdd: coachInfo.extraAdd, addUp: NO_TRAIN,
      nextWorthLv: coachInfo.worthLv + 1, coachInfo: { ...coachInfo, coachId },
    } };
  }

  const batch = action === 'coach@trainOneKey';
  const type = Number(q.type ?? params[1]);
  const times = batch ? Number(q.times ?? params[3]) : 1;
  const mask = batch ? (q.attrsSelectInfo ?? params[2]) : '11111111';
  if (type !== 1 && type !== 2) return reject('无效的培养方式');
  // 原包 c2ffbdb2:933-1048。逐次请求或直接结算剩余次数，一批只显示一种消耗。
  const normal = type === 1;
  if (!Number.isInteger(times) || times < 1 || times > (normal ? 10 : 20)) return reject('无效的培养次数');
  if (typeof mask !== 'string' || !/^[01]{8}$/.test(mask) || !mask.includes('1')) return reject('请选择培养属性');
  const item = normal ? 'normalCoachTrain' : 'coachTrain';
  const currency = normal ? 'point' : 'diam';
  if (![info.normalCoachTrain, info.coachTrain].every(n => Number.isSafeInteger(n) && n >= 0)) {
    return reject('培养道具数量异常');
  }
  const free = info[item] > 0;
  const price = free ? 1 : normal ? info.trainZanCost : info.trainDiamCost;
  // 缺声望的旧档与 player.js:323、user-update.js:67 同口径，已存的 0 不能重置。
  const balance = normal ? reputationBalance(player) : Number(player.diam ?? 0);
  if (!free && !Number.isSafeInteger(balance)) return reject('培养余额异常');
  if (free && times > info[item]) return reject('培养道具不足，请重新选择次数');
  if (!free && !(balance >= price * times)) return reject(normal ? '声望不足' : '钻石不足');

  const limit = info.maxTalent * 10000;
  const current = info.extraAdd.split(',').map(v => Math.round(Number(v) * 10000));
  const selectedFull = () => current.every((v, i) => mask[i] === '0' || v >= limit);
  if (selectedFull()) return reject('所选属性已满');
  const sum = Array(8).fill(0);
  const results = [];
  delete row._pendingTrain;
  if (batch) row.attrsSelectInfo = mask;
  for (let n = 0; n < times; n++) {
    // 保留原有随机区间。gg_570：勾选任一属性提高才保存该轮全部变化。
    const delta = current.map(v => {
      const change = Math.floor(Math.random() * 10) - 3 + (normal ? 0 : Math.floor(Math.random() * 5));
      return Math.min(change, Math.max(0, limit - v));
    });
    if (!batch) {
      row._pendingTrain = { addUp: delta.join(',') };
      break;
    }
    const canSave = delta.some((v, i) => mask[i] === '1' && v > 0);
    if (canSave) {
      delta.forEach((v, i) => { current[i] += v; sum[i] += v; });
    }
    results.push({ trainResult: trainingRate(delta), canSave, isAttrFull: current.map(v => Number(v >= limit)).join('') });
    if (selectedFull()) break;
  }
  if (results.some(r => r.canSave) && !applyTraining(row, tpl, sum)) return reject('教练培养数值超出范围');

  // 同一条玩家记录一次写入道具、货币和培养结果。放弃不退费，保存不再扣费。
  const cost = price * (batch ? results.length : 1);
  const patch = { coaches };
  if (free) row[item] = info[item] - cost;
  else {
    patch[currency] = balance - cost;
    if (normal) patch.lastPoint = balance;
  }
  await db_update('players', { userId }, patch);
  const data = {
    normalCoachTrain: info.normalCoachTrain, coachTrain: info.coachTrain,
    costType: type * 2 - Number(free), cost, worthLv: Math.min(9, row.worthLv || info.worthLv),
  };
  if (free) data[item] = row[item];
  if (batch) return { state: 1, data: { ...data, results, talentAddUp: trainingRate(sum), isSelectedAttrFull: selectedFull() } };
  return { state: 1, data: {
    ...data, baseAdd: info.baseAdd, extraAdd: info.extraAdd, addUp: trainingRate(row._pendingTrain.addUp.split(',').map(Number)),
  } };
}

// ima 120：75/85/90 级开放。价格沿用本地版，已有任命的旧档保留席位。
// Lua 下标 1 对应 JSON 数组首项。state 0 等级不足，1 待解锁，2 已开放。
function coachPositions(player, coaches) {
  return [75, 85, 90].map((needPlayerLv, i) => {
    const open = (Array.isArray(player.unlockedCoachTypes) && player.unlockedCoachTypes.some(v => Number(v) === i + 1))
      || coaches.some(c => c.appointType === i + 1);
    return { needPlayerLv, unlockCost: [0, 100, 200][i], state: open ? 2 : player.level >= needPlayerLv ? 1 : 0 };
  });
}

// routeAction 已串行。直接调用时也不能让两个请求用同一份旧名单确认不同选择。
const growthPending = new Set();
const growthActions = new Set(['coach@addExp', 'coach@addExpByDiam', 'coach@increaseLv',
  'coach@getBreakLvInfo', 'coach@addBreakExp', 'coach@getBreakSkillGroupInfo', 'coach@chooseBreakSkill']);

// 预览与最终确认共用折算。ima 098/085 明示红教练20级，087 提及红传金。
// 沿用 staff-growth 的逐级取整曲线，不能把模板首级经验当作当前级经验。
function tutorCandidate(row) {
  const tpl = COACH_DB[row.coachId];
  const state = refineState(tpl, row);
  if (!state.valid || state.stage || state.lv > 40 || row._pendingTrain != null ||
      Number(row.breakExp ?? 0) !== 0 || row.breakSkillLearned?.length ||
      (row.exp !== undefined && !validAmount(row.exp)) ||
      (row.expToNext !== undefined && (!validAmount(row.expToNext) || !Number(row.expToNext))) ||
      (row.worthLv !== undefined && !validAmount(row.worthLv)) ||
      (row.addUp !== undefined && !trainingVector(row.addUp)) ||
      (row.extraAdd !== undefined && !trainingVector(row.extraAdd, false)) ||
      (row.baseAdd !== undefined && !trainingVector(row.baseAdd, false))) return null;
  const info = buildCoachInfo(tpl, row, {}, state);
  let need = Number(tpl.expToNext), total = info.exp;
  for (let lv = 1; lv < info.lv; lv++) {
    total += need;
    need = Math.floor(need * 120 / 100);
  }
  // 旧档缺门槛时，下一次加经验会把首级门槛写回。历史投入仍按等级曲线估计，
  // 学员往后升级使用实际面板门槛。其它自定义曲线无法反算，不作承诺。
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(need) || need < 1 ||
      info.exp > info.upgradeExp || ![need, Number(tpl.expToNext)].includes(info.upgradeExp)) return null;
  const standardNeed = need === info.upgradeExp;
  need = info.upgradeExp;
  const raw = info.extraAdd.split(',').map(n => Number(n) * 10000);
  const points = raw.map(Math.round);
  if (!points.every((n,i) => Number.isSafeInteger(n) && Math.abs(n-raw[i]) < 1e-7 &&
      Math.abs(n) <= info.maxTalent * 10000)) return null;
  return { row, tpl, info, points, total, need, standardNeed };
}

// 经验类比同游戏精修交流（ima 020:43），培养逐项取高类比球员交流（126:37）。
// 这些不是原服传承数表。超出普通上限只提示，不折书，不替学生升级或改变任命。
function tutorPreview(teacher, student, combine = false) {
  const { info, row, tpl, points } = student;
  let toLv = info.lv, need = student.need, toExp = info.exp + teacher.total;
  while (toLv < info.maxLv && toExp >= need) {
    toExp -= need;
    need = Math.floor(need * 120 / 100);
    toLv++;
  }
  const overflowExp = toLv === info.maxLv ? toExp : 0;
  const delta = combine ? teacher.points : points.map((v, i) => Math.max(0, teacher.points[i] - v));
  if (delta.some((v, i) => Math.abs(points[i] + v) > info.maxTalent * 10000)) return null;
  const projected = { ...row };
  if (!applyTraining(projected, tpl, delta)) return null;
  const preview = {
    previewOnly: true, coachId: info.id, id: info.id, name: info.name, pic: info.pic,
    quality: info.quality, teamBadge: info.teamBadge, lv: info.lv, toLv,
    toExp: toExp - overflowExp, overflowExp, worthLv: info.worthLv,
    toWorthLv: Math.max(info.worthLv, Math.min(9, projected.worthLv)),
    baseAdd: info.baseAdd, extraAdd: info.extraAdd, toExtraAdd: savedTraining(tpl, projected),
  };
  projected.level = toLv;
  if (row.lv !== undefined) projected.lv = toLv;
  projected.exp = preview.toExp;
  projected.expToNext = need;
  projected.worthLv = Math.max(projected.worthLv, Number(row.worthLv || 0), preview.toWorthLv);
  return { preview, projected };
}

// 确认只对本次进程、本账号、当前两份原档与同一折算有效。退役与版本同时保存，
// 即使重新聘用相同编号，也不能用旧回执再次传承。
const crypto = require('node:crypto');
const tutorKey = crypto.randomBytes(32);
function tutorBlock(owner, legends, teacher, student, preview) {
  const id = teacher.info.id;
  const names = ['id','pId','coachId'];
  if (preview.overflowExp) return '经验超出40级上限，不能传承';
  if (!student.standardNeed) return '学员旧经验门槛待核，仅可试算';
  // 冠军商店新聘教练只存编号和空席位，模板给一级。含其它进度的缺级档不能当作新聘。
  const initial = Number(student.row.appointType) === 0 &&
    Object.keys(student.row).every(k => k === 'coachId' || k === 'appointType');
  if (!validAmount(owner.coachTutorRevision ?? 0) || Number(owner.coachTutorRevision) >= Number.MAX_SAFE_INTEGER ||
      !owner.coaches.every(r => validAmount(r?.coachId)) ||
      (!initial && !validAmount(student.row.level ?? student.row.lv)) ||
      [teacher,student].some(({row}) =>
        (row.appointType !== undefined && (!validAmount(row.appointType) || Number(row.appointType)>3)))) {
    return '教练记录异常，仅可试算';
  }
  if (Number(teacher.row.appointType) > 0 || Number(owner.mainCoachId) === id) return '请先解除导师任命';
  const seat = Number(student.row.appointType);
  if (seat && owner.coaches.some(r => r !== student.row && Number(r.appointType) === seat)) return '学员席位有冲突';
  for (const list of [owner.preFormations, owner.tactics]) {
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.some(r => !r || typeof r !== 'object' ||
        ['skillCoachId','skill4CoachId','strategyId','coachId'].some(k => Number(r[k]) === id))) return '请先核对导师的预设战术';
  }
  if (legends.some(r => require('./legend').registeredCoach(r, id)) ||
      legends.some(({addedCoach:c}) => c && (Number(c) === id ||
      names.some(k => Number(c[k]) === id)))) return '导师已登记名人堂';
  return '';
}

function tutorStudents(owner, legends, teacherId) {
  const roster = owner?.coaches;
  if (!Array.isArray(roster)) return null;
  const unique = new Map();
  for (const row of roster) {
    if (!knownCoach(row)) continue;
    const id = Number(row.coachId);
    unique.set(id, unique.has(id) ? null : row);
  }
  const mentor = unique.get(teacherId);
  const teacher = mentor && tutorCandidate(mentor);
  if (!teacher?.info.isTeacher) return null;
  const students = [];
  for (const row of unique.values()) {
    if (!row || COACH_DB[row.coachId].quality !== 6) continue;
    const student = tutorCandidate(row);
    if (!student || student.info.lv >= teacher.info.lv) continue;
    const plan = tutorPreview(teacher, student);
    if (!plan) continue;
    const { preview, projected } = plan;
    const reason = tutorBlock(owner, legends, teacher, student, preview);
    if (reason) preview.teachBlock = reason;
    else preview.teachToken = crypto.createHmac('sha256', tutorKey).update(JSON.stringify([
      owner.userId, owner.coachTutorRevision, mentor, row, preview, projected,
    ])).digest('hex');
    students.push(plan);
  }
  return students.sort((a,b) => a.preview.lv - b.preview.lv);
}


// ima 098、085 与 47184974。只保存三格和俱乐部的原始模板编号，
// 重新交流时展开来源，避免前一位教练退役后依赖其存档或复制旧技能数值。
function exchangeProfile(t, row) {
  const refs = row.exchangeOrigins;
  if (!refs) return null;
  const templates = ['team','formation','ai','system'].map(k => validAmount(refs[k]) && COACH_DB[refs[k]]);
  if (templates.some(src => src?.quality !== 6)) return null;
  const [team, form, ai, system] = templates;
  const club = COACH_CLUBS[team.name]?.club || team.club;
  const clubType = system.coachId === 10614 ? 3 : COACH_CLUBS[system.name]?.type;
  const first = form.skills.find(s => s.type === 4);
  const second = ai.skills.find(s => s.type === 2);
  if (!club || !CLUB_BONUS_BY_TYPE[clubType] || !first || !second) return null;
  const skills = [first, second, buildClubSystemSkill(club, clubType, first),
    ...t.skills.filter(s => ![4,2,5].includes(s.type))];
  return { skills, club, clubType, teamBadge:coachBadge(team), formationId:inferCoachFormationId(form) };
}

// 详情和交流只翻译展示副本，比赛协议仍使用原模板的技能名。
function displayCoach(info) {
  const skills = info.skills.map(skill => {
    if (skill.name !== 'PassAI' && skill.name !== 'LinePassAI') return skill;
    return { ...skill, name: COACH_SKILLS[skill.action]?.name || skill.name };
  });
  return { ...info, skills };
}

const exchangeFields = ['formation','ai','system'];
function exchangeSide(candidate) {
  const {row} = candidate;
  const info = displayCoach(candidate.info);
  const skills = [4,2,5].map(type => info.skills.find(s => s.type === type));
  if (skills.some(s => !s || !s.pic || !validAmount(s.skillId)) || !info.club || !info.clubType ||
      (row.exchangeOrigins !== undefined && !exchangeProfile(candidate.tpl, row))) return null;
  const source = row.exchangeOrigins || {};
  return { ...info, coachId:info.id, team:info.id, formation:info.id,
    formationName:skills[0].pic,
    skills:skills.map(s => ({...s, id:Number(s.skillId), lv:1})).concat(info.skills.filter(s => s.type === 6)),
    origins:Object.fromEntries(['team',...exchangeFields].map(k => [k,Number(source[k] ?? info.id)])) };
}

async function exchangeCoach(userId, q, params, execute) {
  const reject = msg => ({ state:0, data:{ state:0, msg } });
  const raw = [q.jsonData,q.param1,params[0]].filter(x => x !== undefined);
  if (!raw.length || raw.some(x => typeof x !== 'string' || x !== raw[0] || x.length > 2048)) return reject('请核对交流资料');
  let cfg;
  try { cfg = JSON.parse(raw[0]); } catch { return reject('请重新选择两名教练'); }
  const steps = [q.step,q.param2,params[1]].filter(x => x !== undefined);
  const step = execute ? 4 : Number(steps[0]);
  if (!cfg || ![1,2,3,4].includes(step) || steps.some(x => !validAmount(x) || Number(x) !== step) ||
      ![cfg.coachId1,cfg.coachId2,cfg.finalCoachId].every(validAmount)) return reject('请核对交流步骤与教练');
  const ids = [Number(cfg.coachId1),Number(cfg.coachId2)];
  const keep = ids.indexOf(Number(cfg.finalCoachId));
  if (keep < 0 || ids[0] === ids[1]) return reject('请选择两名不同的教练');
  const owners = await db_get('players',{userId});
  if (owners.length !== 1) return reject('球队记录异常');
  const owner = owners[0];
  const roster = owner.coaches;
  if (!Array.isArray(roster)) return reject('请先聘用教练');
  const pair = ids.map(id => {
    const rows = roster.filter(r => Number(r?.coachId) === id);
    return rows.length === 1 && knownCoach(rows[0]) && COACH_DB[id]?.quality === 6 && tutorCandidate(rows[0]);
  });
  if (pair.some(c => !c) || pair[0].info.lv < 20 || pair[1].info.lv !== 1)
    return reject('普通交流需要未精修的20级以上金色大师和1级金色教练，请先确认培养结果');
  const [master, newcomer] = pair;
  const target = pair[keep], retiring = pair[1-keep];
  // 培养按原文 coach.tip.exchangeTip 相加，经验按同类传承曲线。绝不截掉多余经验。
  const plan = tutorPreview(retiring, target, true);
  if (!plan) return reject('合计培养超出上限，已保留两位教练');
  const {preview,projected} = plan;
  if (preview.overflowExp || !master.standardNeed || !newcomer.standardNeed)
    return reject('合计经验超限或升级门槛待核，已保留两人');
  const legends = await db_get('user_legends',{userId});
  for (const i of [0,1]) {
    const block = tutorBlock(owner, legends, pair[i], pair[1-i], preview);
    if (block) return reject(block.replace(/导师|学员/g, '教练'));
  }
  const sides = pair.map(exchangeSide);
  if (sides.some(s => !s)) return reject('俱乐部或技能来源不全，无法交流');
  const byId = value => validAmount(value) && sides[ids.indexOf(Number(value))];
  const club = byId(cfg.team ?? ids[0]);
  const formation = byId(cfg.formation ?? ids[0]);
  if (!club || !formation || !validAmount(cfg.skill4 ?? 0) || Number(cfg.skill4 ?? 0)) return reject('请重新核对俱乐部和阵型，第四项不参与交流');
  const {toLv,toWorthLv} = preview;
  if (step === 1) return {state:1,data:{coach1:sides[0],coach2:sides[1],toLv,toWorthLv,leftPiece:0,leftBreakExp:0}};
  if (step === 2) return {state:1,data:{baseAdd:preview.baseAdd,extraAdd:preview.toExtraAdd}};
  if (step === 3) {
    // 俱乐部决定徽章，第三格独立选择该俱乐部提供的加成种类。
    const options = sides.map(side => {
      const skills = side.skills.slice(0,3).map(s => ({...s,learn:toLv >= s.openLv}));
      skills[2] = {...skills[2], ...buildClubSystemSkill(club.club,side.clubType,skills[0]), teamBadge:club.teamBadge};
      return {skills};
    });
    return {state:1,data:{coach1:options[0],coach2:options[1]}};
  }
  const origins = {team:club.origins.team};
  for (const [i, key] of exchangeFields.entries()) {
    const tag = cfg['skill'+(i+1)];
    const src = validAmount(tag) && sides[Number(tag)%10-1];
    if (!src || src.skills[i].id !== Math.floor(Number(tag)/10)) return reject('技能与来源不符，请重新选择');
    if (i === 0 && src !== formation) return reject('阵型与第一格选择不一致，请重新预览');
    origins[key] = src.origins[key];
  }
  projected.exchangeOrigins = origins;
  const result = displayCoach(buildCoachInfo(target.tpl, projected, owner));
  const fourth = result.skills.find(s => s.type === 6)?.action;
  if (['defence','point_reduce'].includes(fourth) && !result.skills[0].attribute)
    return reject('该阵型与保留教练的第四技能冲突，请换一项');
  const token = crypto.createHmac('sha256',tutorKey).update(JSON.stringify([
    'exchange',userId,owner.coachTutorRevision,master.row,newcomer.row,keep,
    cfg.team,cfg.formation,cfg.skill1,cfg.skill2,cfg.skill3,projected,
  ])).digest('hex');
  result.skills = result.skills.map(s => ({...s,lv:1}));
  if (!execute) return {state:1,data:{...result,preFormationActive:true,retireId:retiring.info.id,
    retireName:retiring.info.name,exchangeToken:token}};
  if (cfg.exchangeToken !== token) return reject('交流信息已变化，请重新预览并确认退役');
  const coaches = roster.filter(r => r !== retiring.row).map(r => r === target.row ? projected : r);
  const coachTutorRevision = Number(owner.coachTutorRevision ?? 0)+1;
  const saved = await db_update('players',{userId},{coaches,coachTutorRevision});
  if (!saved || saved.coachTutorRevision !== coachTutorRevision ||
      JSON.stringify(saved.coaches) !== JSON.stringify(coaches)) throw Error('教练交流保存失败');
  return {state:1,data:result};
}

async function handle(action, params, userId, q) {
  if (!action.startsWith('coach@')) return null;
  // gg_468 仅允许批量解雇闲置教练。c2ffbdb2:2110 和 26d5af43:1237 预览的是经验书，
  // 返书与实战经验数目尚无依据，不能删人后改发金币。
  if (action === 'coach@getFireInfo' || action === 'coach@fire' || action === 'coach@oneKeyFire') {
    return { state: 0, data: { msg: '教练解雇返还尚未开放，已保留教练' } };
  }

  q = q || {};
  await ensureCoachDB();
  if (action === 'coach@train' || action === 'coach@saveTrain' || action === 'coach@trainOneKey') {
    return trainCoach(action, params, userId, q);
  }
  if (growthActions.has(action)) {
    if (growthPending.has(userId)) return { state: 0, data: { state: 0, msg: '教练进度更新中，请刷新' } };
    growthPending.add(userId);
    try {
      return await coachGrowth(action, params, userId, q);
    } finally {
      growthPending.delete(userId);
    }
  }
  const reject = msg => ({ state: 0, data: { state: 0, msg } });
  // c2ffbdb2:1665–1714、1951、1970。默认学员直接返回一条，切换头像从列表读取。
  if (action === 'coach@getStudentList' || action === 'coach@getDefaultStudent' || action === 'coach@teach') {
    const ids = [q.teacherId, q.coachId, q.param1, params[0]].filter(v => v !== undefined);
    if (!ids.length || !ids.every(v => validAmount(v) && Number(v) === Number(ids[0]))) {
      return reject('请核对传承导师编号');
    }
    // 不走 getPlayerCoaches，空名单预览不应触发初始教练签入。
    const owners = await db_get('players', { userId });
    if (owners.length !== 1) return reject('球队记录异常');
    const owner = owners[0], teacherId = Number(ids[0]);
    const plans = tutorStudents(owner, await db_get('user_legends', { userId }), teacherId);
    if (!plans) return reject('传承需已聘用且记录有效的20级以上红色教练，请先确认培养结果');
    if (action === 'coach@teach') {
      const targets = [q.studentId, q.param2, params[1]].filter(v => v !== undefined);
      const tokens = [q.teachToken, q.param3, params[2]].filter(v => v !== undefined);
      if (!targets.length || !targets.every(v => validAmount(v) && Number(v) === Number(targets[0]))) return reject('请核对学员编号');
      const studentId = Number(targets[0]);
      const plan = plans.find(p => p.preview.coachId === studentId);
      if (!plan) return reject('学员已变化，请重新选择');
      const { preview, projected } = plan;
      if (!preview.teachToken) return reject(preview.teachBlock);
      if (!tokens.length || !tokens.every(t => t === preview.teachToken)) return reject('请重新查看传承结果并确认导师退役');
      const coaches = owner.coaches.filter(r => Number(r.coachId) !== teacherId)
        .map(r => Number(r.coachId) === studentId ? projected : r);
      const coachTutorRevision = Number(owner.coachTutorRevision ?? 0) + 1;
      const saved = await db_update('players', { userId }, { coaches, coachTutorRevision });
      if (!saved || saved.coachTutorRevision !== coachTutorRevision ||
          JSON.stringify(saved.coaches) !== JSON.stringify(coaches)) throw Error('教练传承保存失败');
      const { teachToken, ...result } = preview;
      return { state:1, data:{ ...result, state:1, previewOnly:false, teacherId } };
    }
    const students = plans.map(p => p.preview);
    const msg = students.length ? '传承为本地推算预览，未消耗教练或资源' : '暂无可预览传承的金色教练';
    if (action === 'coach@getDefaultStudent') return students.length
      ? { state: 1, data: students[0] } : reject(msg);
    return { state: 1, data: { students, previewOnly: true, msg } };
  }
  if (action === 'coach@getCommunicateList') {
    // gg_506:64–78、ima 020:39–51。只列本人持有的交流对象，不预选或结算。
    const id = q.coachId ?? q.param1 ?? params[0];
    const [owner] = await db_get('players', { userId });
    const playerCoaches = visibleCoaches(Array.isArray(owner?.coaches) ? owner.coaches : []);
    const candidates = playerCoaches.filter(c => COACH_DB[c.coachId].quality === 6 &&
      playerCoaches.filter(other => Number(other.coachId) === Number(c.coachId)).length === 1 &&
      refineState(COACH_DB[c.coachId], c).valid).map(c => buildCoachInfo(COACH_DB[c.coachId], c));
    const master = validAmount(id) && candidates.find(c => c.id === Number(id));
    if (!master?.isMaster) return reject('金色神话教练达到20级才可交流');
    const list = candidates.filter(c => c.id !== master.id &&
      (master.breakStar ? c.breakStar > 0 || c.lv === 40 : c.lv === 1))
      .map(c => ({ ...displayCoach(c), coachId: c.id, type: c.appointType }));
    return { state: 1, data: { list } };
  }
  if (action === 'coach@getCommunicateInfo' || action === 'coach@communicate') {
    return exchangeCoach(userId, q, params, action === 'coach@communicate');
  }

  const roster = await getPlayerCoaches(userId, { preserveUnknown: true });
  const playerCoaches = visibleCoaches(roster);
  const occupiedByUnknown = type => roster.some(c => !knownCoach(c) && Number(c?.appointType) === type);

  // 26d5af43:271、402、745：列表 type 指任命位置，阵容与已聘用页共用三个席位。
  if (action === 'coach@getSignCoachList' || action === 'coach@getOnGameCoachList' || action === 'coach@getAppointList') {
    const [p] = await db_get('players', { userId });
    const all = playerCoaches.map(uc => ({
      ...buildCoachInfo(COACH_DB[uc.coachId], uc, p), type: uc.appointType,
    }));
    if (action === 'coach@getAppointList') return { state: 1, data: { coach: all } };
    const appointed = all.filter(c => c.type > 0);
    const totals = coachPercentages(appointed.map(buildCoachForMatch));
    return { state: 1, data: {
      coach: action === 'coach@getSignCoachList' ? all : appointed,
      totalAdd: Object.values(totals).join(','),
      pvpLv: p.pvpLv || 0,
      openCodition: coachPositions(p, playerCoaches),
      preFormationSize: p.preFormations?.length || 0,
      hasCoachAppoint: appointed.length > 0,
      oneKeyFireBook: 0,
    }};
  }

  // === 获取指定教练详情 ===
  // 客户端把 data 本身当作 coachInfo，不读 data.coachInfo
  if (action === 'coach@getPlayerCoachInfo') {
    const coachId = parseInt(q.coachId) || parseInt(params[0]) || 0;
    const tpl = COACH_DB[coachId];
    const ud = playerCoaches.find(c => Number(c.coachId) === coachId);
    // 模板缺失必须回 state:0：客户端 onGetPlayerCoachInfo 会索引 coachInfo.id
    //（editorMgr:getCoach(id).name，c2ffbdb2:33），data:{} 直接崩
    if (!tpl) return { state: 0, data: { msg: '教练不存在' } };
    const [player] = await db_get('players', { userId });
    const info = displayCoach(buildCoachInfo(tpl, ud, player));
    // 只有详情恢复未确认的预览。不能将它计入总属性或列表。
    const pending = ud && pendingTraining(ud);
    if (pending) info.addUp = trainingRate(pending);
    return { state: 1, data: info };
  }

  if (action === 'coach@appoint' || action === 'coach@appointDefaultCoach') {
    const auto = action === 'coach@appointDefaultCoach';
    const seat = q.type ?? params[auto ? 0 : 1] ?? (auto ? 1 : undefined);
    if (!validAmount(seat) || Number(seat) > 3 || (auto && Number(seat) === 0)) return reject('教练席位异常');
    const type = Number(seat);
    const [player] = await db_get('players', { userId });
    const seats = coachPositions(player, playerCoaches);
    if (type && occupiedByUnknown(type)) return reject('旧教练占用该席位，已保留原任命');
    if (type && seats[type - 1]?.state !== 2) return reject('请先解锁该教练席位');
    const assigned = roster.filter(c => knownCoach(c) && Number(c.appointType) === type);
    if (type && assigned.length > 1) return reject('同一席位有多名教练');
    if (auto && assigned.length) return { state: 1, data: { state: 1 } };
    const id = auto ? playerCoaches.find(c => !c.appointType)?.coachId : q.coachId ?? params[0];
    if (!validAmount(id)) return reject('没有可任命的教练');
    const targets = roster.filter(c => knownCoach(c) && Number(c.coachId) === Number(id));
    if (targets.length !== 1) return reject('未聘用该教练或记录不唯一');
    // 传承和交流仍核对旧主帅编号。仅在原编号唯一对应当前主帅且本次明确改任时同步。
    const patch = { coaches: roster, unlockedCoachTypes: seats.flatMap((s, i) => s.state === 2 ? [i + 1] : []) };
    if (!auto && validAmount(player.mainCoachId) && Number(player.mainCoachId) > 0) {
      const linked = roster.filter(r => Number(r?.coachId) === Number(player.mainCoachId));
      const heads = roster.filter(r => Number(r?.appointType) === 1);
      if (linked.length === 1 && heads.length === 1 && linked[0] === heads[0] &&
          knownCoach(heads[0]) && validAmount(heads[0].appointType) && (type === 1 || targets[0] === heads[0])) {
        const next = type === 1 ? Number(id) : 0;
        patch.mainCoachId = typeof player.mainCoachId === 'string' ? String(next) : next;
      }
    }
    if (type && assigned.length) assigned[0].appointType = 0;
    targets[0].appointType = type;
    await db_update('players', { userId }, patch);
    return { state: 1, data: { state: 1 } };
  }

  if (action === 'coach@promote') {
    const id = q.coachId ?? params[0];
    if (!validAmount(id) || !COACH_DB[id]) return reject('教练编号异常');
    const targets = roster.filter(c => knownCoach(c) && Number(c.coachId) === Number(id));
    if (targets.length !== 1) return reject('未聘用该教练或记录不唯一');
    const [ud] = targets;
    const curStar = ud.star === undefined ? COACH_DB[id].star : ud.star;
    if (!validAmount(curStar)) return reject('教练星级异常');
    if (Number(curStar) >= (COACH_DB[id].maxStar || 7)) return reject('教练已满星');
    ud.star = Number(curStar) + 1;
    await db_update('players', { userId }, { coaches: roster });
    return { state: 1, data: { state: 1, star: ud.star } };
  }

  // === 阵型上的教练信息 ===
  if (action === 'coach@getCoachOnFormation') {
    const coachId = parseInt(q.coachId) || parseInt(params[0]) || 0;
    const tpl = COACH_DB[coachId];
    const ud = playerCoaches.find(c => Number(c.coachId) === coachId);
    if (!tpl) return { state: 0, data: { msg: '教练不存在' } };
    const [p] = await db_get('players', { userId });
    return { state: 1, data: buildCoachInfo(tpl, ud, p) };
  }

  // === 编辑器获取所有教练 ===
  // 客户端 a0ceb4bd:220 对 data.coachs 做 string.split(coachs, ",") —— 必须是
  // 逗号分隔的 id 字符串，发对象数组会让 split(表) 报错（教练图鉴页崩，2026-10-31 修）
  if (action === 'coach@getPlayerCoachs') {
    const [player] = await db_get('players', { userId });
    const coachList = playerCoaches.map(uc => {
      const tpl = COACH_DB[uc.coachId];
      return tpl ? buildCoachInfo(tpl, uc, player) : null;
    }).filter(Boolean);
    return { state: 1, data: { coachs: coachList.map(c => String(c.id)).join(','), coach: coachList } };
  }

  // === 未签约教练信息（签约界面用） ===
  if (action === 'coach@getUnsignCoachInfo') {
    const coachId = parseInt(q.coachId) || parseInt(params[0]) || 0;
    const tpl = COACH_DB[coachId];
    if (!tpl) return { state: 0, data: { msg: '教练不存在' } };
    return { state: 1, data: buildCoachInfo(tpl, { appointType: 0 }) };
  }

  // === 解锁教练位置 ===
  if (action === 'coach@unlockType') {
    const seat = q.type ?? params[0];
    if (!validAmount(seat) || Number(seat) < 1 || Number(seat) > 3) return reject('教练席位异常');
    const type = Number(seat);
    if (occupiedByUnknown(type)) return reject('旧教练占用该席位，已保留原任命');

    const rows = await db_get('players', { userId });
    const p = rows[0] || {};
    const playerLevel = p.level;
    const diam = p.diam === undefined ? 0 : p.diam;

    const cond = coachPositions(p, playerCoaches)[type - 1];
    if (cond.state === 2) return { state: 1, data: { state: 1, diam } };
    if (!validAmount(diam) || !validAmount(playerLevel) ||
        (p.unlockedCoachTypes != null && !Array.isArray(p.unlockedCoachTypes))) return reject('席位或余额记录异常');
    const unlockedTypes = [...(p.unlockedCoachTypes || [])];
    if (playerLevel < cond.needPlayerLv) return { state: 0, data: { state: 0, errorCode: 1, msg: '等级不足：' + cond.needPlayerLv + ' 级开启' } };
    if ((cond.unlockCost || 0) > 0 && diam < cond.unlockCost) {
      return { state: 0, data: { state: 0, errorCode: 2, msg: '钻石不足（解锁需要 ' + cond.unlockCost + ' 钻）' } };
    }

    unlockedTypes.push(type);
    await db_update('players', { userId }, { unlockedCoachTypes: unlockedTypes, diam: diam - cond.unlockCost });

    const res = await getPlayerResources(userId);
    return { state: 1, data: { state: 1, gold: res.gold, diam: res.diam, energy: res.energy } };
  }

  return null;
}

async function coachGrowth(action, params, userId, q) {
  const reject = msg => ({ state: 0, data: { state: 0, msg } });
  // HTTP、TCP 和旧调用的同一参数必须一致，避免用另一人的编号扣实战经验。
  function argument(name, index) {
    const values = [q[name], q['param' + (index + 1)], params[index]].filter(x => x !== undefined);
    return values.every(v => validAmount(v) && Number(v) === Number(values[0])) ? values[0] : undefined;
  }
  const coachId = argument('coachId', 0);
  if (!validAmount(coachId) || !COACH_DB[coachId]) return reject('教练编号异常');
  // 不走名单自愈。拒绝时不能补签默认教练、丢弃其它行或修改数据库缓存。
  const [player] = await db_get('players', { userId });
  const roster = player?.coaches;
  if (!Array.isArray(roster) || !roster.every(c => validAmount(c?.coachId))) return reject('教练记录异常');
  const rows = roster.filter(c => Number(c.coachId) === Number(coachId));
  if (!rows.length) return reject('尚未聘用该教练');
  if (rows.length > 1) return reject('教练记录不唯一');
  const [uc] = rows;
  const tpl = COACH_DB[coachId];
  const refinement = refineState(tpl, uc);
  if (!refinement.valid) return reject('精修记录异常，已保留原进度');
  const info = buildCoachInfo(tpl, uc, player, refinement);
  if (action === 'coach@addExp' || action === 'coach@addExpByDiam' || action === 'coach@increaseLv') {
    // 显示值有安全回退，写操作只信原始经验。
    if ((uc.exp !== undefined && !validAmount(uc.exp)) ||
        (uc.expToNext !== undefined && (!validAmount(uc.expToNext) || Number(uc.expToNext) === 0))) {
      return reject('教练经验记录异常，未扣除资源');
    }
    return trainStaff(userId, action, roster, uc, info, player);
  }
  const replace = patch => roster.map(c => c === uc ? { ...c, ...patch } : c);
  if (action === 'coach@getBreakLvInfo' || action === 'coach@addBreakExp') {
    if (!info.inBreakLv) return reject('球队达到150级，教练满40级或50级可精修');
    const breakStar = info.breakStar;
    const breakExp = Number(uc.breakExp ?? 0);
    if (player.coachBreakExp !== undefined && !validAmount(player.coachBreakExp)) return reject('实战经验异常');
    const needBreakExp = REFINE_EXP[breakStar];
    const cost = 1;
    if (action === 'coach@addBreakExp') {
      // 9de44dcc:338，满进度后的确认与最后一次加点是两次请求。
      const done = breakExp === needBreakExp;
      const stock = Number(player.coachBreakExp) || 0;
      if (!done && stock < cost) return { state: 0, data: { msg: '教练突破材料不足' } };
      const next = done
        ? { breakExp: 0, breakStar: breakStar + 1, breakLv: breakStar + 1 }
        : { breakExp: breakExp + 1 };
      const coachBreakExp = done ? stock : stock - cost;
      await db_update('players', { userId }, { coaches: replace(next), coachBreakExp });
      return { state: 1, data: { state: 1, ...next, needBreakExp, coachBreakExp } };
    }

    return { state: 1, data: {
      breakLv: breakStar, breakExp, currBreakExp: breakExp, breakStar,
      minLv: info.maxLv, maxLv: info.maxLv + 10,
      maxBreakLv: REFINE_EXP.length,
      breakSkills: breakStar === 1 ? aiOptions(info) :
        formationOptions(info.style, info.skills.find(s => s.type === 4)?.pic),
      cost, needBreakExp,
    }};
  }

  if (action === 'coach@getBreakSkillGroupInfo' || action === 'coach@chooseBreakSkill') {
    const rawType = argument('type', 1);
    if (!validAmount(rawType)) return reject('技能类型异常');
    const type = Number(rawType);
    const base = info.skills.find(s => s.type === type);
    if (type === 4 && (!validAmount(player.level) || Number(player.level) < 150 || !base?.breakSkillState))
      return reject('需球队150级，教练首次精修并有可用的阵型觉醒');
    if (type !== 4 && (type !== 2 || !base?.breakSkillState)) return reject('未开启打法技能觉醒');
    const breakSkills = type === 4 ? formationOptions(info.style, base.pic, Number(uc.formationAwakeId)) : aiOptions(info);
    if (action === 'coach@getBreakSkillGroupInfo') {
      // c2ffbdb2:380、522 首选免费。原服更换价格未核实，暂不开放付费更换。
      if (base.breakSkillState > 1) return reject('已觉醒，更换效果暂未开放');
      return { state: 1, data: { breakSkills, exchange: 0 } };
    }
    const id = argument('breakSkillIdStr', 2);
    const skill = validAmount(id) && breakSkills.find(s => s.id === Number(id));
    if (!skill) return reject('该效果不属于当前教练风格');
    if (base.breakSkillState > 1 && !skill.choose) return reject('已觉醒，更换效果暂未开放');
    if (!skill.choose) {
      const patch = type === 4 ? { formationAwakeId: skill.id }
        : { breakSkillLearned: [...(uc.breakSkillLearned || []), skill.action] };
      await db_update('players', { userId }, { coaches: replace(patch) });
    }
    return { state: 1, data: { state: 1 } };
  }

  return null;
}

// 获取比赛用的教练数据（coachs 数组 + myCoachs 数组）
// 供 game.js / match.js / pve.js 调用，注入到比赛响应中
async function getCoachDataForMatch(userId, { readOnly = false } = {}) {
  await ensureCoachDB();
  const playerCoaches = await getPlayerCoaches(userId, { readOnly });
  const [player] = await db_get('players', { userId });
  const coachList = playerCoaches.map(uc => {
    const tpl = COACH_DB[uc.coachId];
    if (!tpl) return null;
    const info = buildCoachInfo(tpl, uc, player);
    return buildCoachForMatch(info);
  }).filter(Boolean);
  // 俱乐部加成：教练 LV30 开启（ima 098）；每个教练的俱乐部 → 该俱乐部 6 人以上时全队加成
  const clubBonus = {};
  // 原包 PrepareControler 读取 coachs[1] 为主帅，不能按入队时间排列。
  const appointed = coachList.filter(c => c.appointType > 0).sort((a,b) => a.appointType - b.appointType);
  for (const c of appointed) {
    if (!c.club || !c.clubType) continue;
    if (Number(c.lv || c.level || 1) < 30) continue;
    const bonus = CLUB_BONUS_BY_TYPE[c.clubType] || CLUB_BONUS_BY_TYPE[2];
    clubBonus[c.club] = clubBonus[c.club] || {};
    for (const [k, pct] of Object.entries(bonus)) {
      clubBonus[c.club][k] = Math.max(clubBonus[c.club][k] || 0, pct);
    }
  }
  // coachs: 仅任命教练（比赛引擎用）
  // myCoachs: 阵型界面用的教练列表
  const guildTech = await require('../club-tech').getClubTechBonus(userId);
  // 两套固定加值共用当场快照，换人和重进沿用该快照。
  const training = await require('./train').getTeamTrainingBonus(userId);
  for (const k of Object.keys(training)) guildTech[k] += training[k];
  return { coachs: appointed, myCoachs: coachList, clubBonus, guildTech };
}

// 把教练「培养属性」按百分比加到全队（2026-11-01 用户口径）：
//   主教练（appointType=1）100%，其它已任命教练（2 防守主教练 / 3 助理）50%
function coachPercentages(coachs) {
  const pct = { hp: 0, att: 0, kick: 0, pass: 0, def: 0, keep: 0, intercept: 0, resist: 0 };
  for (const c of coachs) {
    if (!c || !c.attrPct) continue;
    const at = Number(c.appointType) || 0;
    if (at <= 0) continue;                 // 未任命教练不生效
    const w = at === 1 ? 1 : 0.5;
    for (const k of Object.keys(pct)) pct[k] += (Number(c.attrPct[k]) || 0) * w;
  }
  return pct;
}

function applyCoachAttrToMembers(members, coachs, guildTech) {
  if (!Array.isArray(members) || !Array.isArray(coachs)) return members;
  const pct = coachPercentages(coachs);
  const fid = Number(members[0]?.teamFormationId);
  for (const coach of coachs) {
    if (!coach.mastery || !coach.appointType || coach.formationId !== fid) continue;
    if (coach.mastery === 'control') members[0].controlBonus = 0.05;
    else pct[coach.mastery] += 0.05;
  }
  const hasBonus = Object.values(pct).some(v => v) || Object.values(guildTech || {}).some(Boolean);
  const avgPct = (pct.hp + pct.att + pct.kick + pct.pass) / 4;
  for (const m of members) {
    if (!m) continue;
    for (const k of Object.keys(pct)) {
      // 公会科技是独立的固定值，不参与教练及俱乐部的百分比换算。
      const add = guildTech?.[k] || 0;
      if ((!pct[k] && !add) || m[k] == null) continue;
      m[k] = Math.max(0, Math.round((Number(m[k]) || 0) * (1 + pct[k])) + add);
    }
    // 备战的分析按钮读取 analyze1/2。俱乐部和教练结算后同步原控件的值，不重加属性。
    for (const field of ['analyze1','analyze2']) {
      const key = typeof m[field] === 'string' && m[field].split('|')[0];
      if (key && Object.hasOwn(pct, key) && Number.isFinite(m[key])) m[field] = key + '|' + m[key];
    }
    if (!hasBonus) continue;
    if (m.maxhp !== undefined) m.maxhp = m.hp;
    if (m.maxHP !== undefined) m.maxHP = m.hp;
    // ability 按四维平均涨幅同步（不重算公式：calcAbility 需要完整字段，直接重算会掉值）
    if (m.ability !== undefined) m.ability = Math.round((Number(m.ability) || 0) * (1 + avgPct));
  }
  return members;
}

module.exports = { handle, clubBadge: name => CLUB_BADGE.get(name), coachBadge, buildCoachInfo, displayCoach, buildCoachForMatch, applyCoachAttrToMembers, getPlayerCoaches, getCoachDataForMatch, ensureCoachDB, COACH_DB };
