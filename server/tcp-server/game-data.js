'use strict';
// ============================================================
// 游戏数据 — 球员计算 / 阵型辅助 / 常量
// ============================================================
const fs = require('fs');
const path = require('path');
const { db_get } = require('./db');
const { DUAL_CLUB_ACTION, relationOwner, learnedVariant, evolutionBranch, evolutionState, buildMatchSkillsArray, buildDetailSkillsArray, playerSkillAction, evolveAction, renderSkillIntro, SLOT_UNLOCK_STAR, slotVisibleForQuality, SLOT_MAX_LEVEL, EQUIP_SKILLS, getSkillConfig } = require('./skill-config');
const PC = require('./progression-config');

// 球员默认俱乐部：data/member_clubs.json（名称 → 俱乐部）。
// 关系技能升星进修后会变成「俱乐部属性」，需要按俱乐部统计同队 3 人激活。
function getMemberClubByName(name) {
  return MEMBER_CLUBS[name] || '';
}

function hasDualClub(m) {
  return Number(m.memberId) === 6460027 || m.skills?.group?.action === DUAL_CLUB_ACTION ||
    (!m.memberId && m.name === '典藏C罗');
}

// 原包昵称卡按卡号和头像资源名校对，不能按用户自定义的名字匹配。
const MEMBER_ALIASES = require('./data/member_aliases.json');
const MEMBER_PORTRAITS = require('./data/member_portraits.json');
function getPlayerRealName(mid) {
  const card = MEMBER_DB?.memberById[mid];
  const old = card?.old_id && MEMBER_DB.memberById[card.old_id];
  // 赛季复刻沿用原卡外号。珍藏卡等另起卡名的版本不能连带继承体系。
  return MEMBER_ALIASES[mid] || (old && old.name === card.name && MEMBER_ALIASES[card.old_id]) || card?.name || '';
}

// 同名异人。原卡及队友顺序可排除皇马旧号，尚无依据指定其他体系。
const DISTINCT_CLUB_CARDS = new Set([3100509, 3020301, 4020301, 7010201, 3090511, 4090511]);
function memberClubs(m) {
  if (hasDualClub(m)) return ['皇马', '尤文'];
  if (m.skills?.group?.exchangeClub) return [m.skills.group.exchangeClub];
  if (DISTINCT_CLUB_CARDS.has(Number(m.memberId ?? m.id))) return [];
  const name = getPlayerRealName(m.memberId) || m.name || '';
  const club = getMemberClubByName(name);
  return club ? [club] : [];
}

const QUALITY_EQUIP_SLOTS = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 };
// 品质 → maxStar（突破星级阈值）
const QUALITY_MAX_STAR = { 1: 1, 2: 2, 3: 4, 4: 7, 5: 11, 6: 16 };

// ============================================================
// 潜力系统常量
// ============================================================

// 品质 → 每星潜力值（star >= 5 起，每升1星增加）
// 规律: 品质*16, HP增量=品质*20, 其他属性增量=品质*2
const POTENTIAL_PER_STAR = { 1: 16, 2: 24, 3: 32, 4: 48, 5: 64, 6: 80 };

// 训练（属性培养）解锁门槛: star >= 5（2026-10-31 用户二次确认「是强化加 5，不是 4」）
// 与客户端文案一致：060a02b5:64「任意球员强化至+5开启属性培养」、
// a1a602dd:2622 playerAttrDetail.train.none「请将球员强化至+5」。
// 影响：+5 之前球员详情**不显示评级**，到 +5 解锁属性培养才显示初始 F 评级（worthLvVisible）；
// 蓝卡(Q3)强化上限 +4 < 5，所以蓝卡要先突破到紫卡才可能进属性培养 —— 而突破道具
// 后期天梯赛解锁后才拿得到（副本首领关也有掉）。
const TRAIN_UNLOCK_STAR = 5;

// 身价等级: 推荐属性每+WORTH_LEVEL_STEP点，worthLv+1
const WORTH_LEVEL_STEP = 100;

// 位置type → 默认推荐属性index
// talentAttribute顺序: [0]hp [1]att [2]kick [3]pass [4]def [5]keep [6]intercept [7]resist
const POSITION_RECOMMAND = { 0: 0, 1: 6, 2: 4, 3: 3, 4: 7 };

// 品质 → 潜力等级描述
const POTENTIAL_NAMES = { 1: '一般', 2: '一般', 3: '较好', 4: '优秀', 5: '极佳', 6: '无穷' };

// 潜力乘数（品质→乘数，HP=乘数*20, 其他=乘数*2）
const POTENTIAL_LEVEL_MAP = { 1: 2, 2: 3, 3: 4, 4: 6, 5: 8, 6: 10 };

// ============================================================
// 评价（评级）规则  TODO_VERIFY 数值
//   客户端证书表 Equip_getCertiInfo（20b5d989:2722-2771）下标 1..12：
//     1=无 2=F 3=E 4=D 5=C 6=B 7=A 8=S 9=SS 10=SSS 11=SSSS 12=SSSSS
//   客户端图片 level/level_<n>.png（n=1..9）实际是 F/E/D/C/B/A/S/SS/SSS，
//   与 worthLv 一一对应 → worthLv 1=F 2=E 3=D 4=C 5=B 6=A 7=S 8=SS 9=SSS。
//   门槛依据（攻略，2016 游民星空《最佳阵容属性培养介绍》）：
//     「当体力+1000时，评价升至E级」→ E 门槛 = 100（体力是其它属性的 10 倍）
//     「用S证书，对抗+100 和 +10 都一样，都是到 500」→ S 门槛 = 500
//   其余档位原表不可得，按等差补齐（TODO_VERIFY，后续有依据再整表替换）。
const WORTH_GRADE_NAMES = ['无', 'F', 'E', 'D', 'C', 'B', 'A', 'S', 'SS', 'SSS', 'SSSS', 'SSSSS'];
// 下标 = 等级；数值 = 推荐属性门槛（非体力单位；体力 ×10）
// 依据：2016-04 官方更新公告「当前最高 S 证书增加 500 属性点；SS 证书 600；SSS 证书 700」
//   → S=500 / SS=600 / SSS=700 是硬数据；E=100 来自官方攻略「门将体力+1000→E」；
//   D/C/B/A 与 SSSS/SSSSS 无原表，按等差补齐（TODO_VERIFY）
const WORTH_GRADE_UNITS = [0, 0, 100, 150, 200, 300, 400, 500, 600, 700, 800, 900];
const WORTH_GRADE_THRESHOLDS = WORTH_GRADE_UNITS;  // 兼容旧导出名
const WORTH_NO_LIMIT_GRADE = 9;           // SSS（level_9）起不再有属性上限
const ATTR_CAP_BASE = 300;                // 0 星时单属性上限（非体力单位）
const ATTR_CAP_PER_STAR = 120;            // 每强化 1 星 +120
const HP_ATTR_INDEX = 0;                  // talentAttribute[0] = 体力

// worthLv 与名字表同下标：1=F 2=E 3=D 4=C 5=B 6=A 7=S 8=SS 9=SSS（0=无）
function worthGradeName(lv) { return WORTH_GRADE_NAMES[Math.max(0, Math.min(WORTH_GRADE_NAMES.length - 1, Math.floor(lv || 0)))]; }

// 体力是其它属性的 10 倍：客户端属性培养面板对 index=1（体力）显示 maxPoint*10
function attrScale(attrIdx) { return Number(attrIdx) === HP_ATTR_INDEX ? 10 : 1; }
function gradeUnits(lv) { return WORTH_GRADE_UNITS[Math.max(0, Math.min(WORTH_GRADE_UNITS.length - 1, Math.floor(lv || 0)))] || 0; }
// 某评价等级的属性门槛（按属性换算成原始数值）
function worthThresholdRaw(worthLv, attrIdx) { return gradeUnits(worthLv) * attrScale(attrIdx); }

// 单属性上限（原始数值）：SSS 级解除限制
function attrCapByStar(star, worthLv, attrIdx) {
  if ((worthLv || 0) >= WORTH_NO_LIMIT_GRADE) return Infinity;
  return (ATTR_CAP_BASE + ATTR_CAP_PER_STAR * Math.max(0, Math.floor(star || 0))) * attrScale(attrIdx);
}

// 推荐属性值 → 评价等级（超出强化上限的部分不算）
function evalWorthLv(recommandValue, star, curWorthLv, attrIdx) {
  const idx = attrIdx === undefined ? HP_ATTR_INDEX + 1 : attrIdx;
  const capped = Math.min(Math.max(0, recommandValue || 0), attrCapByStar(star, curWorthLv, idx));
  let lv = 1;
  for (let i = 0; i < WORTH_GRADE_UNITS.length; i++) {
    if (capped >= worthThresholdRaw(i, idx)) lv = i;
  }
  return lv;
}

// 距离下一级还差多少推荐属性值（原始数值，客户端直接显示；已算上强化上限；到顶返回 0）
// 注意：客户端文案是「任意属性+%s时，评价提升至X」——这里的 %s 是「总属性目标值」，
// 不是「还差多少」（2026-10-29 用户确认：评级看加完后的总属性，不看单次加多少）。
function worthNeedAtb(recommandValue, star, worthLv, attrIdx) {
  const idx = attrIdx === undefined ? HP_ATTR_INDEX + 1 : attrIdx;
  const cur = Math.max(1, worthLv || 1);
  const nextLv = Math.min(WORTH_GRADE_UNITS.length - 1, cur + 1);
  if (nextLv <= cur) return 0;
  const target = worthThresholdRaw(nextLv, idx);
  const cap = attrCapByStar(star, cur, idx);
  // 强化上限低于目标时，先告诉玩家目标值（真正卡住会在办证时提示先强化）
  if (cap !== Infinity && cap < target) return target;
  return target;
}

// ============================================================
// 证书（DropItem.credi = 23，见客户端 Datas/DropItems）
//   证书等级 = 使用后可达到的评价等级（E..S，即 2..7；更高档位留扩展）
//   证书属性点数 maxPoint = 该等级门槛（非体力单位；体力 ×10）：
//     客户单 41961a2a 里 `trainAttributes[idx] = currCertiInfo.maxPoint`（体力 ×10）
//     攻略：「S证书……都是 +到 500」
//   使用规则（客户端 playerAttrDetail.certi.tip/tip2 + 攻略）：
//     · 评价等级提升到证书等级（只升不降）
//     · 所选属性直接拉到 maxPoint（同样只升不降）
//     · 受强化上限约束：属性撑不到的等级不能办（闸门）
// ============================================================
const CERT_GRADES = [2, 3, 4, 5, 6, 7, 8, 9];   // E D C B A S SS SSS
function certMaxPoint(grade) { return gradeUnits(grade); }
function certAttrValue(grade, attrIdx) { return worthThresholdRaw(grade, attrIdx); }
function isCertGrade(grade) { return CERT_GRADES.indexOf(Number(grade)) >= 0; }

// 证书背包：players.certs 存 JSON `{"2":3,"3":1}`（等级 → 数量）
function parseCertInventory(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return { ...raw };
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : {};
  } catch (e) { return {}; }
}
function addCertToInventory(raw, grade, num) {
  const inv = parseCertInventory(raw);
  const g = String(grade);
  inv[g] = (parseInt(inv[g]) || 0) + (parseInt(num) || 0);
  return inv;
}
function consumeCertFromInventory(raw, grade) {
  const inv = parseCertInventory(raw);
  const g = String(grade);
  const n = parseInt(inv[g]) || 0;
  if (n <= 0) return { ok: false, inv };
  inv[g] = n - 1;
  if (inv[g] <= 0) delete inv[g];
  return { ok: true, inv };
}

// ============================================================
// 潜力/训练辅助函数
// ============================================================

function getTalentPoint(quality, star) {
  // TODO: 正式上线时改为 star>=5 才解锁（max(0, star-TRAIN_UNLOCK_STAR+1)）
  const effectiveStars = Math.max(1, star - TRAIN_UNLOCK_STAR + 1);
  return effectiveStars * (POTENTIAL_PER_STAR[quality] || 0);
}

// 潜力等级（客户端 playerDetail.endure.lvN，N=1..10）：
//   1 一般 2 较好 3 优秀 4 极佳 5 无穷 6-10 超神1-5
// 官方攻略（游民星空 20160205）：优秀=Q4、极佳=Q5、无穷=Q6；Q1/Q2 一般、Q3 较好
// 注意：客户端把 member.endure 当「潜力等级」显示（89fe608c:3749），不是耐力属性值！
function potentialLevel(quality, wake) {
  wake = parseWake(wake);
  const q = Math.max(1, Math.min(6, Math.floor(quality || 1)));
  const bonus = Number(wake?.awake?.nowAddEndure ?? wake?.nowAddEndure) || 0;
  return Math.min(10, (q <= 2 ? 1 : q - 1) + bonus);
}

// 推荐培养属性（recommandAdd）：
//   0体力 1突破 2射门 3传球 4抢断 5守门 6拦截 7弹跳
// 之前只按 type 一刀切（所有门将体力、所有后卫拦截…），与实际球员定位不符。
// 现在：① 先按 pic（英文名）匹配现实风格；② 没匹配到的按位置给默认值。
// 规则只覆盖常见球星，其余球员用位置默认（TODO_VERIFY：原服务端每个球员的推荐属性表不可得）。
const RECOMMAND_DEFAULT_BY_TYPE = { 0: 5, 1: 4, 2: 3, 3: 1, 4: 2 }; // GK守门 DF抢断 MF传球 AM突破 FW射门
const RECOMMAND_PIC_RULES = {
  // 门将：体力型（清道夫/出击） vs 守门型
  0: [
    { re: /neuer|ter[_-]?stegen|ederson|bravo|reina|lloris|alisson|allison|onana|men[dt]y|raut/, add: 0 },
  ],
  // 后卫：拦截型（中卫/清道夫） vs 抢断型（边卫/盯人）
  1: [
    { re: /ramos|pique|maldini|nesta|cannavaro|ferdinand|terry|puyol|vidic|kompany|thiago[_-]?silva|godin|varane|hummels|boateng|chiellini|bonucci|barzagli|alderweireld|vertonghen|koulibaly|van[_-]?dijk|carvalho|samuel|lucio|mertesacker|per/, add: 6 },
    { re: /marcelo|jordi[_-]?alba|dani[_-]?alves|cafu|roberto[_-]?carlos|ashley[_-]?cole|lahm|maicon|alaba|carvajal|walker|trippier|robertson|arnold|evra|cole|sagna|clichy|zabaleta|ivanovic/, add: 4 },
  ],
  // 中场：拦截型（后腰） / 抢断型 / 传球型（组织核心）
  2: [
    { re: /busquets|casemiro|kante|makelele|vieira|gattuso|davids|essien|yaya|matuidi|khedira|mascherano|keane|senna|cambiasso|motta|schweinsteiger/, add: 6 },
    { re: /pirlo|xavi|alonso|kroos|modric|iniesta|scholes|gerrard|lampard|fabregas|ozil|de[_-]?bruyne|silva|isco|rakitic|koke|pogba|ballack|vidal|veron|beckham/, add: 3 },
  ],
  // 前腰：传球型 / 射门型 / 突破型
  3: [
    { re: /zidane|modric|iniesta|de[_-]?bruyne|ozil|riquelme|rui[_-]?costa|pirlo|totti|koke|rakitic|silva|isco|fabregas|beckham|figo/, add: 3 },
    { re: /kaka|messi|neymar|ronaldinho|rooney|baggio|del[_-]?piero|maradona|hazard|robben|ribery|salah|mane|cristiano|james|coutinho/, add: 1 },
  ],
  // 前锋：射门型 / 弹跳型（高中锋）
  4: [
    { re: /klose|drogba|ibrahimovic|haaland|toni|llorente|giroud|crouch|koller|carroll|benteke|lukaku|kane|mandzukic|morata|gomez|huntelaar/, add: 7 },
    { re: /messi|cristiano|suarez|lewandowski|benzema|aguero|henry|mbappe|ronaldo|van[_-]?nistelrooy|shevchenko|inzaghi|inzhagi|eto|torres|villa|higuain|cavani|firmino|salah|mane|tevez|rooney|neymar/, add: 2 },
  ],
};

function pickRecommandAdd(member) {
  if (!member) return 0;
  const t = Number(member.type);
  const pic = String(member.pic || '').toLowerCase();
  const rules = RECOMMAND_PIC_RULES[t] || [];
  for (const r of rules) {
    if (r.re.test(pic)) return r.add;
  }
  return RECOMMAND_DEFAULT_BY_TYPE[t] !== undefined ? RECOMMAND_DEFAULT_BY_TYPE[t] : 0;
}

function getDefaultRecommandAdd(type, member) {
  if (member) return pickRecommandAdd(member);
  return POSITION_RECOMMAND[type] || 0;
}

// 单属性上限（非体力单位；体力在客户端 ×10）。客户端的 talentMax 用的就是这个值：
//   showAttributeMaxTip(attrIndex, talentMax, ...) 里 attrIndex==1 时 talentMax*10
function attrCapUnits(star) {
  return ATTR_CAP_BASE + ATTR_CAP_PER_STAR * Math.max(0, Math.floor(star || 0));
}

// 当前强化等级最多能撑到的评价等级（证书/自动评级的硬上限）
function capGrade(star) {
  const cap = attrCapUnits(star);
  let lv = 1;
  for (let i = 1; i < WORTH_GRADE_UNITS.length; i++) {
    if (cap >= WORTH_GRADE_UNITS[i]) lv = i;
  }
  return lv;
}

// 评价等级：总属性（推荐属性）→ 等级，受强化上限截断；只升不降
// 2026-10-31 用户口径：**初始就是 F 评级**（不要「不低于品质」那条下限），
// 且强化 +5 解锁属性培养之前详情页根本不显示评级（见 worthLvVisible）。
function resolveWorthLv(attrValue, star, storedWorthLv, quality, attrIdx) {
  const cur = Math.max(storedWorthLv || 0, 1);
  return Math.max(cur, evalWorthLv(attrValue || 0, star, cur, attrIdx));
}

// 评级（worthLv）的显示门槛（2026-10-31 用户口径）：
//   「球员详情初始的时候不会显示评级，除非到 +5 解锁属性培养，才会显示初始的 F 评级」。
//   客户端 worthLv=0 → WORTH_GRADE_NAMES[0]='无'（level_ 图 1=无），1=F 2=E … 9=SSS。
function worthLvVisible(star, worthLv) {
  return (Number(star) || 0) >= TRAIN_UNLOCK_STAR ? Math.max(1, Number(worthLv) || 1) : 0;
}

// 兼容旧接口（无 star 信息时按 0 星处理；新代码请直接用 evalWorthLv/worthNeedAtb）
function calcWorthLv(quality, recommandAttrValue, attrIdx) {
  return Math.max(1, evalWorthLv(recommandAttrValue, 0, 1, attrIdx));
}

function calcNeedAtb(worthLv, recommandAttrValue, quality, attrIdx) {
  return worthNeedAtb(recommandAttrValue, 0, worthLv || 1, attrIdx);
}

// 升一级身价涨多少（客户端面板显示「身价 + %s」）
// TODO_VERIFY：原版没有公式可查；这里按「等级越高涨得越多」的线性档位给：
//   lv0-4 → 2 万/级，lv5+ → 60 万/级（原来 >=5 级一次性给 3000 万，等于升级不加身价）
function calcAddWorth(worthLv) {
  const lv = Math.max(0, Math.floor(worthLv || 0));
  return lv >= 5 ? 600000 : 20000;
}

// 强化每级「激发」的培养点分配（8 项，顺序 hp,att,kick,pass,def,keep,intercept,resist；体力 ×10）
// 官方口径（docs/关键信息汇总_2026-10-29.md §2.1，2026-10-29 workbuddy 考证）：
//   优秀(Q4) 48 点 = 体力 +60、其余各 +6
//   极佳(Q5) 64 点 = 体力 +80、其余各 +8
//   无穷(Q6) 80 点 = 体力 +100、其余各 +10
// 即 [pl*20, pl*2 ×7]，其中 pl = 潜力等级（potentialLevel）。Q1-Q3 官方未给，按同一公式外推（TODO_VERIFY）。
function getPotentialPerStarDistribution(quality, wake) {
  const pl = potentialLevel(quality, wake);
  return [pl * 20, pl * 2, pl * 2, pl * 2, pl * 2, pl * 2, pl * 2, pl * 2];
}

// 生成训练结果（新逻辑：赛前特训/名师指点）
// type=1 赛前特训: 随机3属性, 1个+3(HP+30), 2个-1(HP-10)
// type=2 名师指点: 随机4属性, 2个+5(HP+50), 2个-3(HP-30)
function generateTrainResult(type) {
  const result = [0, 0, 0, 0, 0, 0, 0, 0];
  const indices = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  if (type === 2) {
    for (let i = 0; i < 2; i++) {
      const idx = indices[i];
      result[idx] = idx === 0 ? 50 : 5;
    }
    for (let i = 2; i < 4; i++) {
      const idx = indices[i];
      result[idx] = idx === 0 ? -30 : -3;
    }
  } else {
    const idx0 = indices[0];
    result[idx0] = idx0 === 0 ? 30 : 3;
    for (let i = 1; i < 3; i++) {
      const idx = indices[i];
      result[idx] = idx === 0 ? -10 : -1;
    }
  }
  return result;
}

// 球员模板库（可选）
// 优先从文件加载，文件不存在时从数据库加载
let MEMBER_DB = null;

function _buildMemberDB(members) {
  const _memberById = {};
  members.forEach(m => { _memberById[m.memberId] = m; });
  return {
    memberById: _memberById,
    MEMBERS: members,
    getMemberData: (mid) => _memberById[mid] || null,
    getMemberName: (mid) => { const m = _memberById[mid]; return m ? m.name : ''; },
    getMemberPic(mid) {
      const card = _memberById[mid];
      // 两张阿兰原表误用同队郜林图。只隔离模板值，保留玩家保存的图片和原始属性。
      const wrong = (card?.memberId === 3020109 || card?.memberId === 4020109) && card.pic === 'GAOL';
      return MEMBER_PORTRAITS[mid] || (wrong ? 'unknown' : card?.pic) || 'unknown';
    },
    getMemberLine: (mid) => { const m = _memberById[mid]; if (!m) return 2; return ({0:0,1:1,2:2,3:3,4:4})[m.type] ?? 2; },
    getMemberPosName: (mid) => { const m = _memberById[mid]; return m ? (m.position || 'CM') : 'CM'; },
    seedMembers: async (db) => {
      if (!db) return { ok: false, msg: 'no database connection' };
      const col = db.collection('members_db');
      let done = 0, errors = 0;
      for (let i = 0; i < members.length; i += 8) {
        const batch = members.slice(i, i + 8);
        const results = await Promise.allSettled(batch.map(m => col.add({ ...m, createdAt: Date.now() })));
        results.forEach(r => { if (r.status === 'fulfilled') done++; else errors++; });
      }
      return { ok: true, done, errors, total: members.length };
    },
  };
}

// 尝试从文件加载
try {
  const _ndjsonPath = path.join(__dirname, 'data', 'members_db.data.json');
  const _ndjson = fs.readFileSync(_ndjsonPath, 'utf8');
  const _members = _ndjson.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  MEMBER_DB = _buildMemberDB(_members);
  console.log('[DATA] Loaded ' + _members.length + ' players from members_db.data.json');
} catch(e) { console.log('[DATA] members_db.data.json not available:', e.message); }

// 异步初始化：如果文件加载失败，从数据库加载
let _dbInitPromise = null;
async function ensureMemberDB() {
  if (MEMBER_DB) return MEMBER_DB;
  if (_dbInitPromise) return _dbInitPromise;
  _dbInitPromise = (async () => {
    try {
      const rows = await db_get('members_db', {});
      if (rows.length > 0) {
        MEMBER_DB = _buildMemberDB(rows);
        console.log('[DATA] Loaded ' + rows.length + ' players from members_db collection');
        return MEMBER_DB;
      }
    } catch(e) { console.log('[DATA] Failed to load members_db from collection:', e.message); }
    return null;
  })();
  return _dbInitPromise;
}

// ---- 属性计算 ----
// 品质基础总属性池（基于原版最佳阵容属性规模推导）
const QUALITY_BASE = [0, 200, 520, 1000, 2000, 3200, 5600];
// 位置百分比分配（来源：足球大玩家真实NPC数据交叉验证）
const LINE_PCT = {
  0: { hp:0.18, att:0.09, kick:0.09, pass:0.09, def:0.14, keep:0.18, intercept:0.14, resist:0.09, endure:0 },  // GK
  1: { hp:0.18, att:0.09, kick:0.09, pass:0.09, def:0.14, keep:0.14, intercept:0.18, resist:0.09, endure:0 },  // DF
  2: { hp:0.18, att:0.09, kick:0.09, pass:0.09, def:0.14, keep:0.14, intercept:0.18, resist:0.09, endure:0 },  // MF
  3: { hp:0.18, att:0.14, kick:0.17, pass:0.16, def:0.09, keep:0,    intercept:0.09, resist:0.17, endure:0 },  // FW/AM
};
const LINE_MULT = { 0: 1.05, 1: 1.00, 2: 1.02, 3: 0.97 };
function calcPlayerStats(q, line) {
  // 2026-10-31：改用 progression-config 的品质区间口径（白 10-15 … 黄 700-800，门将 1.5×），
  // 与 members_db.baseAttr 完全同一套生成逻辑，只是这里不带球员 id 的噪声。
  // 旧实现（QUALITY_BASE×LINE_PCT）的白卡单项能到 130+，与用户口径差一个数量级。
  // 非法品质/线路回退 Q1 / 线路 2（与旧实现的 `|| QUALITY_BASE[1]` / `|| LINE_PCT[2]` 一致）。
  const PC = require('./progression-config');
  const qn = Math.floor(Number(q) || 1);
  const ln = Math.floor(Number(line));
  const q2 = (qn >= 1 && qn <= 6) ? qn : 1;
  const t = (ln >= 0 && ln <= 4) ? ln : 2;
  const { attrs } = PC.buildBaseAttrs(q2, t, (q2 * 10 + t), '');
  return {
    hp: attrs.hp,
    att: attrs.att,
    def: attrs.def,
    keep: attrs.keep,
    kick: attrs.kick,
    intercept: attrs.intercept,
    endure: attrs.endure,
    pass: attrs.pass,
    resist: attrs.resist,
  };
}

// 战力（ability）= 原版 Formula.calcAbility（d7de3fbf:653-665），实现在 progression-config.js
// （唯一口径：按位置取词条 → 按品质 floor(raw^e × k)）。必须传 line/quality，
// 否则会落到默认的「后腰+Q1」分支，和客户端自己算的对不上。
function calcAbility(s, line, quality) {
  return require('./progression-config').calcAbility(s, line, quality);
}

const ATTR_KEYS = ['hp','att','def','keep','kick','intercept','endure','pass','resist'];
const { trainingValues } = require('./player-attributes');
const { applyRecommendation } = require('./recommendation');
const TALENT_ATTR_KEYS = ['hp','att','kick','pass','def','keep','intercept','resist']; // talentAttribute 顺序

// 老成品的射门可能只写在 shoot。两列指向同一属性，显式 kick=0 不能被覆盖。
function equipmentStats(item) {
  const stats = {};
  for (const k of ATTR_KEYS) {
    let value = (k === 'kick' ? item.kick ?? item.shoot : item[k]) ?? 0;
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    if (!Number.isSafeInteger(value) || value < 0) return null;
    stats[k] = value;
  }
  return stats;
}

function calcTotalAttributes(member, dbData) {
  // 2026-10-31：quality/line 必须像 buildFullMemberInfo 一样**回退到模板**。
  // 成员行里可能根本没有这两个字段（比如只在 members_db 里有、玩家没签过），
  // 旧口径的加权和不看位置/品质所以没露馅；换成原版公式（按位置取词条 + 品质压缩）后，
  // 退回 q=1/line=2 会把战力算成另一个数（实测云端 6420003 显示 10 而不是 16）。
  const q = member.quality || (dbData && dbData.quality) || 1;
  const _typeToLine = (t) => { const n = Number(t); return (n >= 0 && n <= 4) ? n : 2; };
  const line = (member.line !== undefined && member.line !== null)
    ? member.line
    : ((dbData && dbData.line !== undefined && dbData.line !== null)
      ? dbData.line
      : _typeToLine(dbData && dbData.type));
  const ba = (dbData && dbData.baseAttr) || {};
  const st = calcPlayerStats(q, line);

  // 1. 基础属性：优先用 members 行里的值（训练负增长会扣到这里），没有再用模板/品质基准
  const base = {};
  for (const k of ATTR_KEYS) {
    const mv = member[k];
    base[k] = (mv !== undefined && mv !== null && Number(mv) > 0) ? Number(mv) : (ba[k] || st[k]);
  }

  // 穿戴、预览和强化都按单件数值计算。读到坏档保留原文，写入方必须检查 equipValid。
  const equip = require('./equipment-inventory').inventoryCopy(member.equip);
  const equipBonus = Object.fromEntries(ATTR_KEYS.map(k => [k, 0]));
  let equipValid = !!equip;
  for (let i = 1; i <= 6; i++) {
    const item = equip?.[i];
    if (!item?.id) continue;
    // 错放在普通栏的神装不应提供一份普通装备属性或被强化吸收。
    const magic = require('./legend-equipment').isLegendSlot(item);
    const stats = magic ? null : equipmentStats(item);
    if (i > (QUALITY_EQUIP_SLOTS[q] || 6) || !stats ||
        ATTR_KEYS.some(k => !Number.isSafeInteger(base[k] + equipBonus[k] + stats[k]))) {
      equipValid = false;
      continue;
    }
    for (const k of ATTR_KEYS) equipBonus[k] += stats[k];
  }

  // 3. 训练加成：从 talentAttribute 解析（顺序：hp,att,kick,pass,def,keep,intercept,resist）
  const talentVals = trainingValues(member) || [];
  const trainBonus = {};
  for (const k of ATTR_KEYS) trainBonus[k] = 0;
  TALENT_ATTR_KEYS.forEach((k, i) => { trainBonus[k] = talentVals[i] || 0; });

  // 4. 觉醒加成：nowAddEndure 加 endure
  const wake = parseWake(member.wake);
  const awake = wake.awake || {};
  const awakeEndure = Number(awake.nowAddEndure ?? wake.nowAddEndure) || 0;

  // 总属性 = 基础 + 装备 + 训练 + 觉醒
  const total = {};
  for (const k of ATTR_KEYS) {
    total[k] = base[k] + equipBonus[k] + trainBonus[k];
  }
  total.endure += awakeEndure;

  // additionalXxx = 装备加成 + 觉醒加成
  const additional = { ...equipBonus };
  additional.endure += awakeEndure;

  return { total, base, additional, ability: calcAbility(total, line, q), equipBonus, equipValid };
}

function getRealStats(mid, quality, line) {
  if (MEMBER_DB && MEMBER_DB.memberById) {
    const m = MEMBER_DB.memberById[mid];
    if (m && m.baseAttr) return { hp: m.baseAttr.hp, att: m.baseAttr.att, def: m.baseAttr.def, keep: m.baseAttr.keep, kick: m.baseAttr.kick, intercept: m.baseAttr.intercept, endure: m.baseAttr.endure, pass: m.baseAttr.pass, resist: m.baseAttr.resist, ability: calcAbility(m.baseAttr, line, quality) };
  }
  const st = calcPlayerStats(quality, line);
  return { hp: st.hp, att: st.att, def: st.def, keep: st.keep, kick: st.kick, intercept: st.intercept, endure: st.endure, pass: st.pass, resist: st.resist, ability: calcAbility(st, line, quality) };
}

async function getRealStatsAsync(mid, quality, line) {
  const dbRows = await db_get('members_db', { memberId: mid });
  if (dbRows.length > 0 && dbRows[0].baseAttr) {
    const ba = dbRows[0].baseAttr;
    return { hp: ba.hp, att: ba.att, def: ba.def, keep: ba.keep, kick: ba.kick, intercept: ba.intercept, endure: ba.endure, pass: ba.pass, resist: ba.resist, ability: calcAbility(ba, line, quality) };
  }
  return getRealStats(mid, quality, line);
}

// ---- 球员查找 ----
function getPlayerName(mid) {
  if (MEMBER_DB) return MEMBER_DB.getMemberName(mid);
  return '';
}
function getPlayerPic(mid, saved) {
  // 仅替换旧存档的占位图和大小写错误。原模板 pic 仍供推荐培养属性使用。
  const pic = MEMBER_DB?.getMemberPic(mid) || 'unknown';
  if (!saved || saved === 'unknown' || String(saved).toLowerCase() === pic.toLowerCase()) return pic;
  if (/^TONGYONG(?:[23][123]|_[BH])$/.test(saved) && pic !== 'unknown') return pic;
  return saved;
}
function getPlayerLine(mid) {
  if (MEMBER_DB) return MEMBER_DB.getMemberLine(mid);
  return 2;
}
function getPlayerPosName(mid) {
  if (MEMBER_DB) return MEMBER_DB.getMemberPosName(mid);
  return 'CM';
}

// ---- 阵型位置模板 ----
// x 坐标范围 1-33，与客户端 fieldX=33 网格对齐（球门中心 17）。同线球员 x 值必须互不相同，
// 否则客户端 getNearestTarget 按 resistX 距离匹配时会跳过中场球员（等距并列取遍历序首个）。
// ---- 阵型模板 ----
// APK 里 `skills/<结构>.png` 一共 13 张阵型图（4-3-2-1 / 4-2-2-2 / 3-1-3-3 / 5-3-1-1 / 3-2-3-2 /
// 3-1-2-4 / 3-1-4-2 / 3-2-2-3 / 3-3-1-3 / 3-3-2-2 / 3-3-3-1 / 4-1-3-2 / 6-2-1-1），
// 说明原版就是这 13 种。客户端 Datas/Formations.lua 提供了「一条线上 N 人时」的 x 坐标表，
// 直接用这张表按结构生成模板：GK + 每个分段一行。
// 2026-10-31 坐标彻查（docs/坐标体系彻查_2026-10-31.md §8.C1）后收紧为「均匀 + 全安全区」：
//   · 同线间距均匀、以 17 对称；人数≥4 时压缩间距换安全。
//   · 全部落在安全区 x=10..24（|x-17|≤7，客户端 calcShootFooterProb 无脚罚、getPos 非 POS_FAR），
//     消除旧表 3/4/31/30 等边界位的「左右脚误判 + 射门折扣 + 对抗簇拉边线」。
//   · 6 人线均匀与全安全不可兼得（全安全只能叠卡），保 ⚑7/27 两个远位（6-2-1-1 翼卫，不吃射门罚）。
const FORMATION_LINE_X = {
  1: [17],
  2: [12, 22],
  3: [10, 17, 24],
  4: [11, 15, 19, 23],
  5: [11, 14, 17, 20, 23],
  6: [7, 11, 15, 19, 23, 27],
};
const FORMATION_STRUCTURES = {
  1: '4-3-2-1', 2: '3-1-3-3', 3: '5-3-1-1', 4: '4-2-2-2', 5: '3-2-3-2',
  6: '3-1-2-4', 7: '3-1-4-2', 8: '3-2-2-3', 9: '3-3-1-3', 10: '3-3-2-2',
  11: '3-3-3-1', 12: '4-1-3-2', 13: '6-2-1-1', 14: '4-1-2-3', 15: '5-2-1-2',
};
function buildFormationTemplate(structure) {
  const segs = String(structure).split('-').map(Number).filter(n => n > 0);
  const tpl = [{ line: 0, x: 17 }];   // GK
  segs.forEach((n, i) => {
    const xs = FORMATION_LINE_X[n] || FORMATION_LINE_X[1];
    for (const x of xs) tpl.push({ line: i + 1, x });
  });
  return tpl;
}
const FORMATION_TEMPLATES = {};
for (const [id, structure] of Object.entries(FORMATION_STRUCTURES)) {
  FORMATION_TEMPLATES[id] = buildFormationTemplate(structure);
}

// ---- 阵型效果（仅阵型介绍，无属性加成）----
// 用户口径（2026-10-30）：备战页球队名下面那行只是介绍「当前用的是什么阵型」，
// 没有属性加成；属性/全阵容加成属于球员六槽的「阵型技能」（ultimate），两者分开。
// 客户端 getFormationEffectText（441ec2bc:667）：formationEffect 为空时直接显示 formationName，
// 所以这里统一返回空串，label 显示 4-3-2-1 / 3-1-3-3 等阵型名。
function getFormationEffect(fid) {
  return '';
}
// 官方 241 人表的「体系」列 → 俱乐部（data/member_clubs.json），用于「凑齐 11 名同队球员」解锁阵型
let MEMBER_CLUBS = {};
try {
  MEMBER_CLUBS = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'member_clubs.json'), 'utf8'));
} catch (e) { MEMBER_CLUBS = {}; }

function countMemberClubs(rows) {
  const out = {};
  for (const r of (rows || [])) {
    if (!r || !r.isSigned) continue;
    for (const club of memberClubs(r)) out[club] = (out[club] || 0) + 1;
  }
  return out;
}

function formationUnlockState(fid, level, clubCounts) {
  const u = PC.FORMATION_UNLOCKS[fid] || { type: 'initial' };
  const lv = Number(level) || 1;
  const base = { type: u.type, needLv: u.needLv || 1, unlockClub: u.club || '', unlockCount: u.count || 0, progress: 0 };
  if (u.type === 'initial') return Object.assign(base, { isOpen: true, unlockText: '初始阵型' });
  if (u.type === 'level') {
    return Object.assign(base, { isOpen: lv >= (u.needLv || 1), unlockText: (u.needLv || 1) + ' 级解锁' });
  }
  const have = (clubCounts && clubCounts[u.club]) || 0;
  const lvOk = lv >= (u.needLv || 1);
  const clubOk = have >= (u.count || 11);
  return Object.assign(base, {
    isOpen: lvOk && clubOk,
    progress: have,
    unlockText: '需 ' + (u.needLv || 1) + ' 级 + 凑齐 ' + (u.count || 11) + ' 名' + u.club + '球员（当前 ' + have + '/' + (u.count || 11) + '）',
  });
}

// 神奇/传奇装备（DropItem.legendEquip=37）图标：items/equip_<短名>.png，APK 里真实存在 23 张
// （101/201/…/2301，逐张看图 logs/equip_icon_sheet.png）：古书·绿背心·金盾·金人·金哨·墨镜·
//  G 球·荧光球鞋·白球鞋·金球鞋·红黑球鞋·天眼·蓝球鞋·欧冠徽章·黑护腿·黄牌·纸条·金盾·
//  建议·徽章·显示器·冰袋·金牌 —— 全部带发光/特效，是原作「神奇装备」的专属美术。
// 取图规则（重建值，TODO_VERIFY）：
//   ① 与普通装备的 6 位名图标**彻底分开**（普通=138 张档位图，神奇=23 张特效图）；
//   ② 同一部位内按品质 1..6 取不同张，保证「每一档图标不一样」；
//   ③ 优先取与部位美术亲和的（球鞋槽给球鞋、护腿槽给护腿），其余用奖章/徽记类顶替。
const MAGIC_EQUIP_PIC_BY_POS = {
  // 2026-10-31 二轮调序：品质 6（神话）档取「部位亲和」图收尾，避免前两组 q6 都落在
  // 金牌 '2301' 上（名字叫「神话球鞋/神话战袍」却都画金牌 = 图标与名字对不上）。
  1: ['2301', '801', '901', '1001', '1101', '1301'],            // 球鞋：q6=红黑球鞋
  2: ['2301', '201', '301', '1801', '1401', '2001'],            // 球衣/徽记：q6=金盾
  3: ['601', '2101', '2201', '1601', '1201', '1501'],           // 护腿/防护：q6=黑护腿
  4: ['101', '1701', '1901', '2101', '2201', '701'],            // 道具：古书→传真→建议→显示器→冰袋→G球
  5: ['2301', '401', '501', '601', '1201', '2001'],             // 球袜（无专图，用奖章/哨/镜类顶替）
  6: ['401', '601', '1401', '1801', '2001', '301'],             // 配饰：金人→墨镜→欧冠徽章→金盾→徽章→金盾
};
function magicEquipPic(pos, quality, variant) {
  const arr = MAGIC_EQUIP_PIC_BY_POS[Number(pos)] || MAGIC_EQUIP_PIC_BY_POS[1];
  const q = Math.max(1, Math.min(arr.length, Number(quality) || 1));
  // variant（0/1/2 = 前场/后卫/门将）：同部位同品质的不同位置组错开取图。
  // 2026-10-31 修「图标与名字对应错乱」：18 件神器全按 pos+quality 取图 →
  // 三个位置组同部位共用一张图（如全是金牌），名字却各叫「前锋/后卫/门将·神话之履」。
  return arr[(q - 1 + (Number(variant) || 0) * 2) % arr.length];
}

const NPC_FORMATION_ID = 3; // 5-3-1-1 铁桶阵

// ============================================================
// 新手教程阶段判定 + 教程初始阵型（2026-10-31 用户口径）
// ------------------------------------------------------------
// 「教程初始双方均改为 4222」：教程阶段（guideStep = t1..t23_3）里，
// 我方和对手都用 4-2-2-2（FORMATION_INFOS[4]），不再出现 5-3-1-1。
// t23 是教程结束后的落点（QA_新手教程与技能_2026-10-30 §十五），
// 'No_Guide'/其它值都不算教程。
// ============================================================
const TUTORIAL_FORMATION_ID = 4;   // 4-2-2-2
// 教程对手属性 = 我方初始球员属性 × 0.6（用户口径 2026-10-31「教程演示属性大致为
// 我方初始球员属性的 0.6 倍左右」）。之前用 0.85/0.92/1.0 且因 ability 口径偏高
// 被算成 x3 反把对手做强，2026-10-30 直接关掉了；现在统一按这个比例缩放。
const TUTORIAL_OPPONENT_RATIO = 0.6;
// 7bb31448 的 goto 顺序。t3_1 是旧存档支持的过渡步，t23 是终点。
const GUIDE_ORDER = ('t1 t2 t3 t3_1 t4 t4_1 t5 t6 t7 t7_1 t7_2 t7_3 t8 t9 t9_1 t10 ' +
  't11 t11_3 t12 t13 t14 t15 t15_1 t15_3 t16 t17 t18 t19 t20 t21 t22 t23_2 t23_3 t23_1 t23').split(' ');
function guideIndex(guideStep) {
  return GUIDE_ORDER.indexOf(String(guideStep || '').split('|')[0]);
}
function isTutorialGuideStep(guideStep) {
  const i = guideIndex(guideStep);
  return i >= 0 && i < GUIDE_ORDER.length - 1;
}

// 阵型信息（structure / name 均为带连字符的显示格式，与 skills/<结构>.png 的图标名一致）
const FORMATION_INFOS = {};
for (const [id, structure] of Object.entries(FORMATION_STRUCTURES)) {
  FORMATION_INFOS[id] = { structure, name: structure };
}

function getFormationInfo(fid) {
  return FORMATION_INFOS[fid] || FORMATION_INFOS[1];
}

function getFormationById(fid) {
  return FORMATION_TEMPLATES[fid] || FORMATION_TEMPLATES[1];
}
function getNPCFormation(playerFormation) {
  // NPC 使用独立阵型模板，不做 x 镜像。
  // 客户端通过 area-based lookup tables（进攻方 1/7/17/31/41，防守方 52/46/36/22/12）
  // 分离两队的水平位置，x 坐标只影响同列内的垂直排列。
  return FORMATION_TEMPLATES[NPC_FORMATION_ID].map(p => ({ line: p.line, x: p.x }));
}

// ---- 关卡敌方阵型（2026-10-31 问题3「副本敌方全员 5-3-1-1」修复）----
// 按 (powerId, armyId) 确定性选 1..13 号阵型：同一关永远同阵型（可复现、可背板），
// 不同关卡阵型不同，副本敌队不再是清一色 5-3-1-1。
// 只用 1..13 —— 14/15（4-1-2-3 / 5-2-1-2）没有 skills/<结构>.png 阵型图，
// 客户端 Skill_getPic 取不到图会显示空白。
// 返回 {id, slots, info}：slots 供 buildStageOpponentMembers 铺站位，
// id/info 供 defTeam.formationId/formationName/formationEffect 下发
// （客户端 FormationResistSkill 按 team.formationId 匹配奥义；NPC 奥义统一 all，不受影响）。
function stageNPCFormation(stage) {
  const st = stage || {};
  const key = 'npcf:' + (st.powerId || 0) + ':' + (st.armyId || st.stageNum || 0);
  const IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  const id = IDS[PC.hashStr(key) % IDS.length];
  return {
    id,
    slots: FORMATION_TEMPLATES[id].map(p => ({ line: p.line, x: p.x })),
    info: getFormationInfo(id),
  };
}

// ---- 阵型位置推算 ----
// 根据阵型中每条线的球员数量和 x 坐标，分配细分类位置名
const POS_BY_LINE_COUNT = {
  0: { 1: ['GK'] },
  1: { 2: ['CB','CB'], 3: ['LB','CB','RB'], 4: ['LB','CB','CB','RB'], 5: ['LB','CB','CB','CB','RB'] },
  2: { 2: ['CM','CM'], 3: ['LM','CM','RM'], 4: ['LM','CM','CM','RM'], 5: ['LM','LW','CM','RW','RM'] },
  3: { 1: ['AM'], 2: ['AM','AM'], 3: ['LW','AM','RW'], 4: ['LW','AM','AM','RW'] },
  4: { 1: ['ST'], 2: ['CF','ST'], 3: ['LW','ST','RW'] },
};
function assignFormationPositions(formation) {
  const byLine = {};
  formation.forEach((p, idx) => {
    if (!byLine[p.line]) byLine[p.line] = [];
    byLine[p.line].push(idx);
  });
  const positions = new Array(formation.length);
  for (const [lineStr, indices] of Object.entries(byLine)) {
    const line = parseInt(lineStr);
    indices.sort((a, b) => formation[a].x - formation[b].x);
    const posArr = POS_BY_LINE_COUNT[line] && POS_BY_LINE_COUNT[line][indices.length];
    indices.forEach((idx, i) => { positions[idx] = posArr ? posArr[i] : ['GK','DF','MF','AM','FW'][line] || 'MF'; });
  }
  return positions;
}

// ---- 阵型坐标转换 ----
function formationXToCol(x) {
  if (x === undefined || x === null) return 17;
  return Math.max(1, Math.min(33, Math.round(x)));
}
// 教练俱乐部加成：原版（ima 098）教练 LV30 开启、同俱乐部 ≥6 人时**场上 11 人全部**享受。
// 旧实现只给同俱乐部球员加，且没有 6 人门槛；这里按俱乐部计数，达到 6 人后全队加。
function activeCoachClubs(members, clubBonus) {
  if (!Array.isArray(members) || !clubBonus) return [];
  const counts = {};
  for (const m of members) {
    if (!m || m.isInMatch === false) continue;
    for (const club of m.clubs || memberClubs(m)) counts[club] = (counts[club] || 0) + 1;
  }
  return Object.keys(counts).filter(c => counts[c] >= 6 && Object.hasOwn(clubBonus, c));
}

// 43727e35 显示已实际生效的教练体系。体力键与比赛属性不同。
function coachSkill3Info(members, clubBonus) {
  return activeCoachClubs(members, clubBonus).flatMap(club => {
    const teamBadge = require('./handlers/coach').clubBadge(club);
    const effect = Object.entries(clubBonus[club]).filter(([k, pct]) =>
      TALENT_ATTR_KEYS.includes(k) && Number.isFinite(pct) && pct > 0)
      .map(([k,pct]) => (k === 'hp' ? 'max_hp' : k) + '_p=' + pct).join('&');
    return teamBadge && effect ? [{ teamBadge, effect }] : [];
  });
}

function applyCoachClubBonus(members, clubBonus) {
  const active = activeCoachClubs(members, clubBonus);
  if (!active.length) return members;
  for (const m of members) {
    if (!m) continue;
    for (const club of active) {
      const bonus = clubBonus[club];
      for (const [k, pct] of Object.entries(bonus)) {
        if (typeof m[k] === 'number' && m[k] > 0) {
          m[k] = Math.round(m[k] * (1 + pct));
          if (k === 'hp' && m.maxhp > 0) m.maxhp = Math.round(m.maxhp * (1 + pct));
        }
      }
    }
  }
  return members;
}

function validateFormationLines(members, template) {
  const arr = Array.isArray(members) ? members : [];
  const tpl = Array.isArray(template) ? template : null;
  if (!arr.length) return { ok: false, reason: '没有球员' };
  const lines = {};
  for (const m of arr) {
    const l = tpl ? Number(m.line) : Number(m.line);
    if (Number.isFinite(l)) lines[l] = (lines[l] || 0) + 1;
  }
  const need = tpl ? Array.from(new Set(tpl.map(p => Number(p.line)))) : [0, 1, 2, 3, 4];
  if (!lines[0]) return { ok: false, reason: '缺门将' };
  for (const l of need) {
    if (l > 0 && !lines[l]) return { ok: false, reason: '第 ' + l + ' 条线没有球员' };
  }
  return { ok: true };
}

function formationLineToRow(line) {
  if (line === undefined || line === null) return 2;
  // 客户端 getAttPositionInPix 用 y 做 heightDataAtt 索引（0-4），直接返回 line
  return Math.max(0, Math.min(4, Math.round(line)));
}

// ---- 获取首发 11 人 ----
// 教程（t1~t17）强制把 6420003 青训C罗放进首发：客户端 t6/t9/t17 的
// showKeeper(playerId=6420003) 要求他持球；5-3-1-1 / 已保存阵容都可能把他挤到替补。
// 两个分支（已保存阵容 / 自动选人）返回前都走这里兜一次。
function ensureTutorialStar(result, guideStep, signedMembers) {
  const step = String(guideStep || '').split('|')[0];
  if (!/^t(?:[1-9]|1[0-7])(?:_|$)/.test(step)) return result;
  if (!Array.isArray(result) || result.length === 0) return result;
  const starIdx0 = result.findIndex(m => String(m && m.memberId) === '6420003');
  // 持球人必须在 FW(line=4) 线上：客户端 recvPushData 按「持球人 area」分派
  // （decompiled_2/ed16e347…:271-276：area==forward → createForwardAnimInfo），
  // 而 showDuelLayer（→ShootDuel→Events.showKeeper）只在 createForwardAnimInfo 里调用
  // （ed16e347…:4165，全模块唯一一处）；AM(line=3) 持球只会走 createMidForwardAnimInfo，
  // 射门面板不出现、t6/t9/t17 的 showKeeper 永远等不到（2026-10-31 实测 09:19:49）。
  // 所以：把他放进 FW 槽（已在 FW 就不动），否则与最弱的 FW 互换槽位。
  let fwIdx = -1, fwBest = Infinity;
  for (let i = 0; i < result.length; i++) {
    const line = Number(result[i] && result[i].line);
    if (line === 4) {
      const ab = Number((result[i] && result[i].ability) || 0);
      if (ab < fwBest) { fwBest = ab; fwIdx = i; }
    }
  }
  if (starIdx0 >= 0) {
    if (Number(result[starIdx0].line) === 4 || fwIdx < 0) return result;
    // 注意：line/x 是条目自己的字段（不随数组下标变），要互换的是这两个位置字段；
    // 数组顺序保持不变（createPowerMatch 按下标配 posName）。
    const s0 = result[starIdx0], s1 = result[fwIdx];
    const tLine = s0.line, tX = s0.x;
    s0.line = s1.line; s0.x = s1.x;
    s1.line = tLine; s1.x = tX;
    console.log('[TUTORIAL_SQUAD] 6420003 换入 FW 槽 idx=' + fwIdx + ' line=' + s0.line);
    return result;
  }
  const star = (signedMembers || []).find(m => String(m && m.memberId) === '6420003');
  if (!star) return result;
  let idx = fwIdx;
  let best = fwBest;
  if (idx < 0) {
    // 没有 FW 槽的阵型才退而求其次：挑最弱的 line>=3 槽
    best = Infinity;
    for (let i = 0; i < result.length; i++) {
      const line = Number(result[i] && result[i].line);
      if (line >= 3) {
        const ab = Number((result[i] && result[i].ability) || 0);
        if (ab < best) { best = ab; idx = i; }
      }
    }
  }
  if (idx < 0) idx = result.length - 1;
  const slot = result[idx] || {};
  const dbEntry = (MEMBER_DB && MEMBER_DB.memberById) ? (MEMBER_DB.memberById[6420003] || {}) : {};
  const ba = dbEntry.baseAttr || {};
  result[idx] = Object.assign({}, slot, {
    ...battleFields(star, dbEntry), memberId: 6420003,
    name: star.name || dbEntry.name || '青训C罗',
    quality: star.quality || dbEntry.quality || 2,
    star: star.star !== undefined ? star.star : 0,
    jerseyNum: assignedJersey(star), _displayJersey: 11,
    hp: star.hp || ba.hp || 300, att: star.att || ba.att || 150, def: star.def || ba.def || 150,
    keep: star.keep || ba.keep || 100, kick: star.kick || ba.kick || 100,
    intercept: star.intercept || ba.intercept || 150, endure: star.endure || ba.endure || 150,
    pass: star.pass || ba.pass || 150, resist: star.resist || ba.resist || 150,
    ability: star.ability || dbEntry.ability || 3000, foot: star.foot || dbEntry.foot || 'R',
    skills: star.skills || dbEntry.skills || {}, zsFlag: trainingRelation(star)?.zsFlag ?? 0,
    wake: star.wake || {}, equip: star.equip, equipSkills: star.equipSkills || [],
  });
  return result;
}

// 旧存档有 JSON 字符串形式的 ID 数组。保留 0 占的槽位，部分换人不能挪动其他人。
function formationSlots(saved) {
  if (typeof saved === 'string') {
    try { saved = JSON.parse(saved); } catch { return []; }
  }
  if (!Array.isArray(saved)) return [];
  return saved.map(slot => ({ memberId: Number(slot?.memberId ?? slot) || 0 }));
}

// 神装跟随原持有人。援将已从出借方投影，不能再拿借入方的库存覆盖。
function withLegendSkills(rows, raw, frozen) {
  if (!Array.isArray(rows)) return rows;
  const { readLegend, wornBy, legacyLegendSkills } = require('./legend-equipment');
  const legacy = raw == null || raw === '';
  const items = frozen ? [] : readLegend(raw) || [];
  return rows.map(m => !m || (m.helpMember === true && m.isRent === true) ? m : ({
    ...m, equipSkills: frozen ? (frozen[m.memberId] || []) : legacy ? legacyLegendSkills(m) : buildEquipSkillsFromLegendEquips(m.memberId, wornBy(items, m.memberId)),
  }));
}

// 开场时连替补一并锁定，只存有效的技能。空表也代表已锁定，防止中场转移后两人同穿。
function matchLegendSkills(rows, raw) {
  const roster = rows.filter(m=>[true,1,'1'].includes(m.isSigned) && validCount(m.memberId));
  return Object.fromEntries(withLegendSkills(roster,raw)
    .filter(m=>m.equipSkills?.length).map(m=>[m.memberId,m.equipSkills]));
}

function getFull11Players(guideStep, signedMembers, formationId, formationMembers, legendEquips, frozen) {
  signedMembers = withLegendSkills(signedMembers, legendEquips, frozen);
  const tpl = getFormationById(formationId || 1);
  const LINES = tpl.map(p => p.line);
  const XS    = tpl.map(p => p.x);

  // 如果有已保存的阵容配置（来自 changeMember），优先使用
  // 支持部分保存：已保存的位置用保存值，空位自动填充
  const validFormationMembers = formationSlots(formationMembers);
  const hasSavedSlots = validFormationMembers.some(fm => fm.memberId);
  if (hasSavedSlots) {
    const memberById = {};
    if (signedMembers) {
      // id 统一按字符串索引：formationMembers 里是 number（JSON 存回来也可能是 string），
      // members 行的 memberId 也可能是 string；混用会让 usedIds.has() 判空失败 →
      // 同一个球员被补进两个槽位（客户端表现就是「首发里出现重复卡」）。
      for (const sm of signedMembers) memberById[String(sm.memberId)] = sm;
    }
    const POS_BY_LINE = { 0: 'GK', 1: 'DF', 2: 'CM', 3: 'AM', 4: 'FW' };
    // 按线路分组未使用的签约球员，用于自动填充空位
    const usedIds = new Set();
    const signedByLine = {0:[], 1:[], 2:[], 3:[], 4:[]};
    if (signedMembers) {
      for (const sm of signedMembers) {
        const sl = Number(sm.line);
        if (sl >= 0 && sl <= 4) signedByLine[sl].push(sm);
      }
    }
    for (const line in signedByLine) {
      signedByLine[line].sort(function(a, b) {
        const qa = a.quality || 0, qb = b.quality || 0;
        if (qa !== qb) return qb - qa;
        return (b.ability || 0) - (a.ability || 0);
      });
    }
    const result = [];
    // 两阶段分配，避免「同一人两个槽」：
    //   1) 先按顺序认领已保存的槽位：同一 memberId 只认第一次出现，重复的槽视为空；
    //   2) 再给空槽补人（同线优先），补人时跳过所有已认领的球员。
    // 之前是一边遍历一边补空位，前面的空槽会把后面已保存的球员抢走 → 首发重复卡。
    const slotIds = new Array(11).fill(0);
    for (let i = 0; i < 11; i++) {
      const fm = validFormationMembers[i];
      const mid0 = fm && fm.memberId;
      if (mid0 && memberById[String(mid0)] && !usedIds.has(String(mid0))) {
        slotIds[i] = String(mid0);
        usedIds.add(String(mid0));
      }
    }
    // 空位补人：先按同线补，同线补不到就跨线借一个未使用的签约球员。
    // 目的：**永不下发 memberId:0** —— 客户端 PlayerItem 对 id==0 的卡片会把名字/号码/能力
    // 全部隐藏、只剩一个金框（decompiled_1apk/hash/18535c34…:574-589），
    // 表现就是「备战页空金框」。只有全队签约人数都不够 11 人时才会留下 0（由开赛前的校验兜底）。
    function takeUnusedAnyLine() {
      for (const ln of [0, 1, 2, 3, 4]) {
        const arr = signedByLine[ln] || [];
        while (arr.length > 0) {
          const cand = arr.shift();
          if (!usedIds.has(String(cand.memberId))) return cand.memberId;
        }
      }
      return 0;
    }
    for (let i = 0; i < 11; i++) {
      if (slotIds[i]) continue;
      const line = tpl[i] ? tpl[i].line : 2;
      const candidates = signedByLine[line] || [];
      let mid = 0;
      while (candidates.length > 0) {
        const cand = candidates.shift();
        if (!usedIds.has(String(cand.memberId))) { mid = cand.memberId; break; }
      }
      if (!mid) mid = takeUnusedAnyLine();
      if (mid) { slotIds[i] = String(mid); usedIds.add(String(mid)); }
    }
    for (let i = 0; i < 11; i++) {
      const mid = slotIds[i] || 0;
      const s = memberById[String(mid)];
      const line = tpl[i] ? tpl[i].line : (s ? s.line : 2);
      const x = tpl[i] ? tpl[i].x : 17;
      const posName = (s && (s.position || s.posName)) || POS_BY_LINE[line] || 'MF';
      const dbEntry = (MEMBER_DB && MEMBER_DB.memberById) ? (MEMBER_DB.memberById[mid] || MEMBER_DB.memberById[String(mid)] || MEMBER_DB.memberById[Number(mid)] || {}) : {};
      result.push({
        memberId: mid, teamFormationId: Number(formationId) || 1, name: (s && s.name) || dbEntry.name || getPlayerName(mid),
        ...battleFields(s, dbEntry),
        quality: (s && s.quality) || dbEntry.quality || 4, star: (s && s.star !== undefined) ? s.star : (dbEntry.star || 0),
        line, posName, x, jerseyNum: assignedJersey(s), _displayJersey: i + 1,
        hp: (s && s.hp) || (dbEntry.baseAttr ? dbEntry.baseAttr.hp : 0) || 300,
        att: (s && s.att) || (dbEntry.baseAttr ? dbEntry.baseAttr.att : 0) || 150,
        def: (s && s.def) || (dbEntry.baseAttr ? dbEntry.baseAttr.def : 0) || 150,
        keep: (s && (s.keep || s.keepStat)) || (dbEntry.baseAttr ? dbEntry.baseAttr.keep : 0) || 100,
        kick: (s && s.kick) || (dbEntry.baseAttr ? dbEntry.baseAttr.kick : 0) || 100,
        intercept: (s && s.intercept) || (dbEntry.baseAttr ? dbEntry.baseAttr.intercept : 0) || 150,
        endure: (s && s.endure) || (dbEntry.baseAttr ? dbEntry.baseAttr.endure : 0) || 150,
        pass: (s && (s.pass || s.passStat)) || (dbEntry.baseAttr ? dbEntry.baseAttr.pass : 0) || 150,
        resist: (s && s.resist) || (dbEntry.baseAttr ? dbEntry.baseAttr.resist : 0) || 150,
        ability: (s && s.ability) || dbEntry.ability || 3000, foot: (s && s.foot) || dbEntry.foot || 'R',
        skills: (s && s.skills) || dbEntry.skills || {}, skillAwake: (s && s.wake && s.wake.awake && s.wake.awake.extraActiveSkillTimes) || 0, zs: (s && s.zs) || 0,
        zsFlag: trainingRelation(s)?.zsFlag ?? 0,
        wake: (s && s.wake) || {}, equip: s && s.equip, equipSkills: (s && s.equipSkills) || [],
      });
    }
    return ensureTutorialStar(result, guideStep, signedMembers);
  }

  // 自动选人：按线路分组，品质降序
  const signedByLine = {0:[], 1:[], 2:[], 3:[], 4:[]};
  if (signedMembers && signedMembers.length > 0) {
    for (const sm of signedMembers) {
      const sl = sm.line;
      if (sl >= 0 && sl <= 4) signedByLine[sl].push(sm);
    }
  }
  // 按品质降序排列，同品质按 ability 降序
  for (const line in signedByLine) {
    signedByLine[line].sort(function(a, b) {
      const qa = a.quality || 0, qb = b.quality || 0;
      if (qa !== qb) return qb - qa;
      return (b.ability || 0) - (a.ability || 0);
    });
  }

  // 教程强制首发：t1~t17 必须让 6420003（青训C罗）在场上。
  // 否则客户端 t6/t9/t17 的 showKeeper(playerId=6420003) 永远等不到（2026-10-30 实测：
  // 5-3-1-1 阵型按品质选人时他会被挤到替补，准备页首发里没有他）。
  const _tutStep = String(guideStep || '').split('|')[0];
  const _forceTutStar = /^t(?:[1-9]|1[0-7])(?:_|$)/.test(_tutStep);
  let _tutRow = null;
  if (_forceTutStar && signedMembers) {
    _tutRow = signedMembers.find(function (m) { return String(m.memberId) === '6420003'; }) || null;
    if (_tutRow) {
      for (const ln in signedByLine) {
        signedByLine[ln] = signedByLine[ln].filter(function (m) { return String(m.memberId) !== '6420003'; });
      }
    }
  }
  const _tutSlot = (function () {
    // 2026-11-01 用户「青训C罗应该是前锋不是前腰」：旧取「第一个 line>=3（前腰）槽」，
    // 教程 4-2-2-2 的第一个是 AM 槽 → 他的站位/位置名被槽位盖成前腰。优先放 FW（line 4）槽。
    for (let i = 0; i < LINES.length; i++) if (LINES[i] >= 4) return i;
    for (let i = 0; i < LINES.length; i++) if (LINES[i] >= 3) return i;
    return LINES.length - 1;
  })();
  let _tutPlaced = false;

  const result = [];
  for (let i = 0; i < 11; i++) {
    const line = LINES[i];
    let s = null;
    if (_tutRow && !_tutPlaced && i === _tutSlot) {
      s = _tutRow;
      _tutPlaced = true;
    } else if (signedByLine[line] && signedByLine[line].length > 0) s = signedByLine[line].shift();
    // 同线没人就跨线借：宁可让人打不熟的位置，也不下发 memberId:0（客户端会画成空金框）
    if (!s) {
      for (const ln of [0, 1, 2, 3, 4]) {
        if (signedByLine[ln] && signedByLine[ln].length > 0) { s = signedByLine[ln].shift(); break; }
      }
    }

    if (s) {
      const mid = s.memberId;
      const dbEntry = (MEMBER_DB && MEMBER_DB.memberById) ? (MEMBER_DB.memberById[mid] || {}) : {};
      const posName = s.position || s.posName || getPlayerPosName(mid);
      result.push({
        memberId: mid, teamFormationId: Number(formationId) || 1, name: s.name || dbEntry.name || getPlayerName(mid),
        ...battleFields(s, dbEntry),
        quality: s.quality || dbEntry.quality || 4, star: s.star !== undefined ? s.star : (dbEntry.star || 0),
        line, posName, x: XS[i], jerseyNum: assignedJersey(s), _displayJersey: i + 1,
        hp: s.hp || (dbEntry.baseAttr ? dbEntry.baseAttr.hp : 0) || 300,
        att: s.att || (dbEntry.baseAttr ? dbEntry.baseAttr.att : 0) || 150,
        def: s.def || (dbEntry.baseAttr ? dbEntry.baseAttr.def : 0) || 150,
        keep: s.keep || s.keepStat || (dbEntry.baseAttr ? dbEntry.baseAttr.keep : 0) || 100,
        kick: s.kick || (dbEntry.baseAttr ? dbEntry.baseAttr.kick : 0) || 100,
        intercept: s.intercept || (dbEntry.baseAttr ? dbEntry.baseAttr.intercept : 0) || 150,
        endure: s.endure || (dbEntry.baseAttr ? dbEntry.baseAttr.endure : 0) || 150,
        pass: s.pass || s.passStat || (dbEntry.baseAttr ? dbEntry.baseAttr.pass : 0) || 150,
        resist: s.resist || (dbEntry.baseAttr ? dbEntry.baseAttr.resist : 0) || 150,
        ability: s.ability || dbEntry.ability || 3000, foot: s.foot || dbEntry.foot || 'R',
        skills: s.skills || dbEntry.skills || {}, skillAwake: (s.wake && s.wake.awake && s.wake.awake.extraActiveSkillTimes) || 0, zs: s.zs || 0,
        zsFlag: trainingRelation(s)?.zsFlag ?? 0,
        wake: s.wake || {}, equip: s.equip, equipSkills: s.equipSkills || [],
      });
    }
  }
  return ensureTutorialStar(result, guideStep, signedMembers);
}

// ---- 惯用脚 + 位置约束 ----
// 阈值对齐客户端真实惩罚区间（d7de3fbf:441-457 calcShootFooterProb）：
//   |x-17| < 8（即 x=10..24）为安全区，无任何惩罚；
//   x≤9 时右脚罚 −0.2 射正、x≥25 时左脚罚 −0.2 射正（另 POS_FAR 射门基础率 −0.1）。
// 旧阈值 15/19 无出处（臆造），会把 x=10..14 的右脚、x=20..24 的左脚全误报成不匹配。
function canPlayPosition(foot, x) {
  if (foot === 'LR' || foot === 'RL') return true;
  const leftSide = x < 10;
  const rightSide = x > 24;
  const center = !leftSide && !rightSide;
  if (foot === 'L') return leftSide || center;
  if (foot === 'R') return rightSide || center;
  return true;
}

// posName → line 映射，用于判断球员自然位置
const POS_TO_LINE = { GK: 0, DF: 1, CM: 2, MF: 2, DM: 2, AM: 3, FW: 4 };

// ---- 构建比赛/签约球员 ----
// 球衣号码分配（2026-10-31 用户口径：「没有…分配球衣时，不应该…显示其号码技能」）。
// 球员入队只给一个**非号码技能**的普通号码；签名号（skills.num.action / numberSkill）
// 必须玩家在「球衣分配」里「授予」后才生效（member@grantNumber / team@changeNumber /
// team@active）。创建时直接发签名号 = 号码技能出生即激活，绕过了整个分配玩法（旧 bug）。
function plainJerseyNum(preferred, sigNum) {
  let n = Math.max(1, Math.min(99, Math.floor(preferred) || 1));
  const sig = Math.floor(sigNum) || 0;
  if (sig > 0 && n === sig) n = n >= 99 ? 1 : n + 1;
  return n;
}

// 位置名规范化（2026-11-01 用户「青训C罗应该显示前锋不是前腰」）：
// 存档/模板里的 position 字段历史上有 MF/AM/CM/ST/SS/CDM 等混杂写法，
// 客户端位置标签其实由 **type** 决定（Member_getMemberPos：0门将 1后卫 2后腰 3前腰 4前锋）。
// 统一口径：posName 一律按 type 兜正成 GK/DF/CM/AM/FW，杜绝「type=4 却显示前腰」。
const POSNAME_BY_TYPE = { 0: 'GK', 1: 'DF', 2: 'CM', 3: 'AM', 4: 'FW' };
function canonPosName(pn, type) {
  const byType = POSNAME_BY_TYPE[Number(type)];
  if (byType) return byType;
  const s = String(pn || '').toUpperCase();
  const alias = { ST: 'FW', CF: 'FW', SS: 'AM', MF: 'AM', DM: 'CM', CDM: 'CM', CB: 'DF', LB: 'DF', RB: 'DF' };
  return POSNAME_BY_TYPE[({ GK: 0, DF: 1, CB: 1, LB: 1, RB: 1, CM: 2, DM: 2, CDM: 2, AM: 3, MF: 3, SS: 3, FW: 4, ST: 4, CF: 4 })[s]] || alias[s] || 'CM';
}

// 旧档可能只存 num。保留签约时的实际授号，阵容补位序号只用于显示。
function assignedJersey(row) {
  const value = row?.jerseyNum;
  const raw = value == null || value === 0 || value === '0' || value === '' ? row?.num : value;
  if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+$/.test(raw))) return 0;
  const number = Number(raw);
  return Number.isInteger(number) && number >= 1 && number <= 99 ? number : 0;
}

// 只分配入队普通号码，签名号须由玩家手动授予。挂牌期间保留原号。
function incomingJersey(rows, preferred, template) {
  const signature = parseInt(template.skills?.num?.action,10) || Number(template.numberSkill) || 0;
  const taken = new Set(rows.filter(m => m.marketListing || ![false,0,'0'].includes(m.isSigned)).map(assignedJersey));
  const first = plainJerseyNum(preferred, signature);
  if (!taken.has(first)) return first;
  for (let i=1;i<=99;i++) if (i!==signature && !taken.has(i)) return i;
  return 0;
}

// 展示用占位号与实际授号分开。详情、签约、换号和比赛共用同一解锁条件。
function jerseyStatus(row, skills, star, quality) {
  const skill = skills?.num;
  const numAction = parseInt(skill?.action, 10) || 0;
  const assignedNum = assignedJersey(row);
  const unlocked = numAction > 0 && numAction <= 99 && slotVisibleForQuality('num', quality) && star >= SLOT_UNLOCK_STAR.num;
  const numSkillOpen = unlocked && assignedNum === numAction;
  const action = unlocked && playerSkillAction('num',skill,star);
  const cfg = action && getSkillConfig('num', evolveAction('num', action, star));
  return {
    assignedNum, numAction, numSkillOpen, numSkillName: cfg?.name || '',
    canActive: unlocked && !numSkillOpen ? 1 : 0,
    jerseyNum: assignedNum || plainJerseyNum(1, numAction),
  };
}

// 缺字段的旧档可从空记录开始，损坏的 JSON 不能当空记录覆盖。
function growthRecord(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (e) { return null; }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : null;
}

// 旧档允许十进制整数字符串，不能把布尔值、数组或残缺字符串折算成道具。
function validCount(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0;
}

// 旧档可能只存一侧。0 是未设置，两个非零状态不一致时不能据此扣发或退役。
function trainingRelation(m) {
  const gf = growthRecord(m?.girlFriend);
  if (!gf || !validCount(gf.zsFlag ?? 0) || !validCount(m?.zsFlag ?? 0)) return null;
  const inner = Number(gf.zsFlag ?? 0);
  const outer = Number(m?.zsFlag ?? 0);
  if (inner > 4 || outer > 4 || (inner && outer && inner !== outer)) return null;
  return { ...gf, zsFlag: inner || outer };
}

// 布阵从原卡取值，不能把交易状态或队伍的 attType 当作个人属性。
function battleFields(row, template) {
  const m = row || {};
  return {
    type: m.type ?? template.type, maxStar: m.maxStar, breakStar: m.breakStar,
    skillState: m.skillState, memberAttType: m.memberAttType, attType: m.attType,
    trainAttributes: m.trainAttributes, talentAttribute: m.talentAttribute, extraAttribute: m.extraAttribute,
    recommandAdd: m.recommandAdd, recommandManual: m.recommandManual, worthLv: m.worthLv,
    ultimateFormation: m.ultimateFormation,
  };
}

function displayState(row, skills) {
  if ([1, 2, '1', '2'].includes(row.skillState)) return Number(row.skillState);
  const action = skills.find(sk => Number(sk.type) === 5)?.action;
  if (/^(QSGZ|SDJS)(_1)?$/.test(action)) return 1;
  return /^(SDZ|JUES)(_1)?$/.test(action) ? 2 : 0;
}

// fix118 本地试行。原包按本人培养量结算，不在这里直接改对手数值。
function trainingResistance(row, template, skills) {
  if (trainingRelation(row)?.zsFlag !== 4 || Array.isArray(skills)) return skills;
  const type = row.type ?? template.type ?? row.line;
  const chosen = row.recommandAdd ?? getDefaultRecommandAdd(type, template);
  const core = ['keep', 'intercept', 'def', 'pass', 'kick'][type];
  const trained = trainingValues(row);
  if (!trained) return skills;
  let result = skills;
  for (const [slot, attr] of [['state', TALENT_ATTR_KEYS[chosen]], ['ultimate', core]]) {
    const raw = skills[slot];
    if (!raw || !attr || attr === 'hp' || /(?:^|&)(?:att|def|keep|kick|intercept|resist|pass)1=/.test(raw.effect)) continue;
    if (trained[TALENT_ATTR_KEYS.indexOf(attr)] <= 0) continue;
    result = { ...result, [slot]: { ...raw, effect: attr + '1=0.1' } };
  }
  return result;
}

function formationSkills(s, dbEntry) {
  const skills = s.skills && Object.keys(s.skills).length ? s.skills : dbEntry.skills || {};
  // 大师交流也复制本函数的返回值。禁止在原始技能上写入仅供本次显示与开赛的系数。
  if (!skills.ultimate) return skills;
  const formation = s.ultimateFormation ?? dbEntry.ultimateFormation ?? skills.ultimate.formation ?? PC.ALL_FORMATION_ID;
  return { ...skills, ultimate: { ...skills.ultimate, formation } };
}

// 同名球员可能有多张卡。按该版本的搭档编号检查上阵条件，缺失时才查通用技能。
function relationPartnerId(member, template, skills, star) {
  const group = skills?.group;
  if (!(Number(star) >= SLOT_UNLOCK_STAR.group) || !group?.action || group.selfLinked ||
      hasDualClub(member) || hasDualClub(template)) return 0;
  const cfg = getSkillConfig('group', learnedVariant(group) || group.action);
  if (cfg?.clubAttr) return 0;
  const original = group.action === template.skills?.group?.action;
  const id = Number((original && template.needMember) || cfg?.needMember || member.needMember ||
    member.relationId || template.relationId);
  return Number.isSafeInteger(id) && id > 0 && id !== Number(member.memberId || template.memberId) ? id : 0;
}

function buildEngineMember(s, teamIds, formationId, bannedNumbers) {
  return buildMatchMember(s, teamIds, formationId, bannedNumbers, true);
}

function buildMatchMember(s, teamIds, formationId, bannedNumbers, engine = false) {
  const zsFlag = trainingRelation(s)?.zsFlag ?? 0;
  if (typeof s.wake === 'string') s = { ...s, wake: parseWake(s.wake) };
  const mid = s.memberId;
  const name = s.name || getPlayerName(mid);
  const pic = getPlayerPic(mid, s.pic);
  const line = s.line !== undefined ? Math.max(0, Math.min(4, s.line)) : getPlayerLine(mid);
  const LINE_TO_POS = { 0: 'GK', 1: 'DF', 2: 'CM', 3: 'AM', 4: 'FW' };
  const posName = s.posName || (MEMBER_DB && MEMBER_DB.memberById && MEMBER_DB.memberById[mid] ? getPlayerPosName(mid) : LINE_TO_POS[line]) || 'CM';
  const st = calcPlayerStats(s.quality, line);
  const ba = (MEMBER_DB && MEMBER_DB.memberById && MEMBER_DB.memberById[mid] && MEMBER_DB.memberById[mid].baseAttr) || {};
  const dbEntry = (MEMBER_DB && MEMBER_DB.memberById) ? (MEMBER_DB.memberById[mid] || {}) : {};
  const rawSkills = formationSkills(s, dbEntry);
  const rawSkillsObj = rawSkills && !Array.isArray(rawSkills) ? rawSkills : {};
  // enhanceLv = 球员强化等级(star)，用于技能进化判断
  // star >= 11 → 主动技能进化, star >= 22 → 传奇技能
  // 2026-11-01 用户问题4「对方的球员技能没修正，没解锁却显示技能」：
  // 旧实现对 NPC（isNpc）在没有星级时强填 11 → 6 个技能全部「已解锁」下发/生效，
  // 而客户端面板上这名 NPC 明明显示 0 星。现在双方同一口径：技能只看 star，
  // NPC 的星级由对手模型按难度曲线给出（不再是 0）。
  const enhanceLv = Number(s.star) > 0 ? Number(s.star) : 0;
  const evolveBranch = evolutionBranch(s.wake);   // 个性：可二次进阶的分支
  const reborn = zsFlag === 4;
  let matchSkills = buildMatchSkillsArray(trainingResistance(s, dbEntry, rawSkills), enhanceLv, 0, 0, evolveBranch, s.wake?.awake?.skillEvolved, reborn, relationOwner(dbEntry, rawSkills));
  matchSkills = applyRecommendation(s, matchSkills);
  // 最终奥义是「阵型技能」：只有本队使用该球员适配的阵型时才生效（100=全阵型）。
  // 客户端 FormationResistSkill 靠 effect 里的 formation= 与 team.formationId 比对；
  // 我们在服务端先按同一口径过滤，保证「面板写的阵型」和「实战生效」一致。
  // 门槛同奥义槽解锁（SLOT_UNLOCK_STAR.ultimate=11，2026-10-31「其他的技能也类似，
  // 不应该生效或显示」）。
  const _ultForm = Number(s.ultimateFormation ?? dbEntry.ultimateFormation ?? rawSkillsObj.ultimate?.formation) || PC.ALL_FORMATION_ID;
  const _teamForm = (formationId !== undefined && formationId !== null && Number(formationId) > 0)
    ? Number(formationId)
    : ((s.teamFormationId !== undefined && s.teamFormationId !== null) ? Number(s.teamFormationId) : 0);
  const _ultActive = !_teamForm || _teamForm === PC.ALL_FORMATION_ID || _ultForm === PC.ALL_FORMATION_ID || _ultForm === _teamForm;
  if (!_ultActive) {
    // 原引擎半场复用对象，只重验阵型。预挂对位条件，不发未激活的自身增益。
    const sixth = engine && reborn && matchSkills.find(sk => Number(sk.type) === 6);
    matchSkills = matchSkills.filter(sk => Number(sk.type) !== 6);
    if (sixth) {
      const keys = sixth.effect.split('&').filter(v => /^(att|kick|pass|def|keep|intercept|resist)1=/.test(v));
      if (keys.length) matchSkills.push({ ...sixth, effect: ['formation=' + _ultForm, ...keys].join('&') });
    }
  }
  // 奥义绑定了具体阵型时，图标复用该阵型的阵型图（skills/<结构>.png）
  if (_ultForm && _ultForm !== PC.ALL_FORMATION_ID) {
    const _ultPic = PC.FORMATION_ID_NAME[_ultForm];
    if (_ultPic) for (const sk of matchSkills) { if (Number(sk.type) === 6) sk.pic = _ultPic; }
  }
  const groupSkillRaw = rawSkillsObj.group || {};
  const needMemberId = relationPartnerId(s, dbEntry, rawSkillsObj, enhanceLv);
  // 关系技能（羁绊）门槛：搭档不在同一套首发里 → 这场不生效（进 战报/引擎前剔除，不影响球员详情页展示）
  // teamIds 由调用方传入本方 11 人的 memberId；不传则保持旧行为（无门槛）
  if (teamIds) {
    const lineup = new Map();
    for (const entry of teamIds) {
      const row = typeof entry === 'object' && entry ? entry : { memberId: entry };
      if (row.memberId && row.isInMatch !== false) lineup.set(String(row.memberId), row);
    }
    const ids = new Set(lineup.keys());
    const before = matchSkills.length;
    matchSkills = matchSkills.filter(sk => {
      if (!sk || Number(sk.type) !== 4) return true;
      const gcfg = getSkillConfig('group', sk.action);
      if (groupSkillRaw.selfLinked || gcfg?.clubAttr) return true;   // 俱乐部属性只按同俱乐部人数判定
      const need = needMemberId || sk.needMember || (gcfg && gcfg.needMember) || 0;
      if (!need) return true;                       // 关系配置里搭档缺席（或搭档就是自己）→ 不做门槛
      return ids.has(String(need));
    });
    if (matchSkills.length !== before) {
      console.log(`[RELATION] ${name}(${mid}) 羁绊未激活：剔除关系技能 ${before - matchSkills.length} 项（搭档不在首发）`);
    }
    // 关系技能升星进修 → 俱乐部属性：要求首发 11 人里同俱乐部 ≥3 人
    const _club = memberClubs(s)[0];
    {
      const _clubCount = _club ? Array.from(ids).filter(function (id) {
        return memberClubs(lineup.get(id)).includes(_club);
      }).length : 0;
      if (_clubCount < 3) {
        matchSkills = matchSkills.filter(function (sk) {
          if (!sk || Number(sk.type) !== 4) return true;
          const gcfg = getSkillConfig('group', sk.action);
          return !(gcfg && gcfg.clubAttr);
        });
      }
    }
  }
  // 已投影的空数组也是明确结论，禁止从普通栏恢复卸下或已转移的技能。
  const matchEquipSkills = Array.isArray(s.equipSkills) ? s.equipSkills : require('./legend-equipment').legacyLegendSkills(s);
  const numSkill = rawSkillsObj.num || {};
  const { assignedNum, numSkillOpen: assignedSkillOpen, numSkillName, canActive } =
    jerseyStatus(s, rawSkillsObj, enhanceLv, s.quality);
  const jerseyNum = assignedNum || s._displayJersey || 1;
  const numSkillUnlocked = assignedSkillOpen && !bannedNumbers?.includes(assignedNum);
  if (!numSkillUnlocked) matchSkills = matchSkills.filter(sk => Number(sk.type) !== 3);
  const numSkillTask = numSkillUnlocked ? jerseyNum : 0;
  const sceneEffectStr = _ultActive && matchSkills.find(sk => Number(sk.type) === 6)?.effect || null;
  const activeName = String(matchSkills.find(sk => Number(sk.type) === 1)?.name || '').replace(/\|/g, '');
  // 关系技能搭档（羁绊）：客户端布阵页 `isPlayerInFormation(member.needMember, isSelf, id)` 用它判断
  // 「搭档在场」星标；needMemberId 已在函数前部按「模板优先」算好，这里直接复用。
  //
  // 实战属性口径：必须用「基础 + 装备 + 训练 + 觉醒」的总属性（calcTotalAttributes），
  // 否则详情页写着 830+72、比赛里却只按 830 打——训练和装备在实战里全部无效，
  // 成长曲线只存在于面板上。NPC 伪球员没有 equip/talent，算出来等于原值，不受影响。
  const _tot = calcTotalAttributes(s, dbEntry).total;
  // 两种原包技能固定触发，不读数值。仅新链升级按档补体力，旧金装保持原值。
  for (const [id,action] of [[940386,'quxiaohuangpai'],[940394,'jiaolianzhitiao']]) {
    const item = matchEquipSkills.find(e=>Number(e?.id)===id && e.action===action);
    const rank = Number(item?.quality);
    if (Number.isInteger(rank) && rank >= 3 && rank <= 5) _tot.hp += (rank - 2) * 100;
  }
  // Lua 只保留一个 buffSkill (011e0580:164)，由状态技能使用。已解锁的永久被动
  // 与符合阵型的自身固定加成在此计入一次，战力和实战共用，不写回球员存档。
  for (const sk of matchSkills) {
    if (sk.type !== 2 && sk.type !== 6) continue;
    for (const [attr, value] of new URLSearchParams(sk.effect)) {
      if (ATTR_KEYS.includes(attr)) _tot[attr] += Number(value);
    }
  }
  // 关系技能加成：客户端 GroupSkill 是空实现（不应用 effect），所以由服务端在这里折算。
  // 只有搭档在本方首发时，matchSkills 里才保留这个 type=4 技能（上面的 teamIds 过滤）。
  let _relMul = null;
  for (const _sk of matchSkills) {
    if (!_sk || Number(_sk.type) !== 4 || !_sk.effect) continue;
    _relMul = {};
    for (const _kv of String(_sk.effect).split('&')) {
      const _p = _kv.split('=');
      const _m = /^([a-z]+)_p$/.exec(_p[0] || '');
      if (!_m) continue;
      const _pct = parseFloat(_p[1]) || 0;
      if (_pct > 0) _relMul[_m[1]] = 1 + _pct;
    }
  }
  const _attr = (k) => {
    const base = (Number(_tot[k]) > 0 ? _tot[k] : (s[k] || ba[k] || st[k] || 0));
    const mul = (_relMul && _relMul[k]) ? _relMul[k] : 1;
    return mul === 1 ? base : Math.round(base * mul);
  };
  return {
    id: mid, hp: _attr('hp'), att: _attr('att'), def: _attr('def'),
    name, pic, zsFlag, num: jerseyNum,
    line, x: formationXToCol(s.x || s.posX || 17), quality: s.quality, star: s.star !== undefined ? s.star : 0,
    posName: canonPosName(posName, s.type), position: canonPosName(posName, s.type),
    keep: _attr('keep'), kick: _attr('kick'),
    intercept: _attr('intercept'), endure: _attr('endure'),
    pass: _attr('pass'), resist: _attr('resist'),
    ability: (() => {
      if (!_relMul) return calcAbility(_tot, line, s.quality);
      const boosted = Object.assign({}, _tot);
      for (const k of Object.keys(boosted)) if (_relMul[k]) boosted[k] = Math.round(Number(boosted[k]) * _relMul[k]);
      return calcAbility(boosted, line, s.quality);
    })(), extraAttribute: (trainingValues(s.talentAttribute === undefined && s.trainAttributes === undefined
      ? { talentAttribute: s.extraAttribute } : s) || Array(8).fill(0)).map(v => Math.max(0, v)).join(','),
    // 关系技能门槛（2026-11-01 用户「第一次进关卡青训梅西/C罗的关系技能就被激活」）：
    // 组合（关系）槽按 SLOT_UNLOCK_STAR.group=强化+7 解锁——解锁前 needMember 发 0，
    // 客户端 isPlayerInFormation(0) 恒 false → 「搭档在场」徽标/关系激活不再提前亮。
    needMember: needMemberId, club: memberClubs(s).join('、'), clubs: memberClubs(s),
    attType: require('./handlers/squad').memberAttTypeOf(s, dbEntry) || 1, numberSkillTask: numSkillTask, foot: s.foot || 'R', memberId: mid,
    rawSkills: rawSkillsObj,
    numSkillOpen: numSkillTask > 0,
    // 战斗层要用的号码技能 action/effect（例如 20 号 +20% 射门威力）
    numSkillAction: numSkillUnlocked ? playerSkillAction('num', numSkill, enhanceLv) : 0,
    numSkillEffect: numSkillUnlocked ? (() => {
      const rawAction = playerSkillAction('num', numSkill, enhanceLv);
      if (!rawAction) return '';
      const cfg = getSkillConfig('num', evolveAction('num', rawAction, enhanceLv));
      return cfg ? (cfg.effect || '') : '';
    })() : '',
    numSkillName, canActive,
    // analyze1-4: 字符串格式（兼容旧消费方）
    analyze1: 'hp|' + _attr('hp'),
    analyze2: (() => {
      const posAttr = { 0: {k:'keep',v:_attr('keep')}, 1: {k:'intercept',v:_attr('intercept')}, 2: {k:'intercept',v:_attr('intercept')}, 3: {k:'pass',v:_attr('pass')}, 4: {k:'kick',v:_attr('kick')} };
      const pa = posAttr[line] || posAttr[2];
      return pa.k + '|' + pa.v;
    })(),
    analyze3: jerseyNum + '|' + (numSkillTask > 0 ? 'true' : 'false') + '|' + numSkillName.replace(/\|/g, ''),
    analyze4: activeName,
    firActiveSkill: activeName,
    clothNum: jerseyNum,
    skillAwake: (s.wake && s.wake.awake && s.wake.awake.extraActiveSkillTimes) || 0, zs: s.zs || 0,
    // 评级显示门槛（2026-10-31 用户口径）：强化 +5 前不显示评级，+5 起显示初始 F
    worthLv: worthLvVisible(s.star !== undefined ? s.star : 0, s.worthLv),
    sceneEffect: sceneEffectStr, coopEffect: null, goldenSkills: null,
    // 该球员最终奥义适配的阵型（100=全阵型）；客户端 formationId 字段也用它
    formationId: _ultForm, teamFormationId: _teamForm,
    equipSlots: null,
    skills: matchSkills, equipSkills: matchEquipSkills,
    rightFoot: canPlayPosition(s.foot || 'R', formationXToCol(s.x || s.posX || 17)),
    rightLine: (POS_TO_LINE[posName] !== undefined) ? (POS_TO_LINE[posName] === line) : true,
    maxhp: _attr('hp'), maxStar: QUALITY_MAX_STAR[s.quality] || 30,
    state: displayState(s, matchSkills), isSelf: true, open: true, isOpen: true, isInMatch: true, openLv: 1,
    // x：客户端 PlayerData.updateData 直接读 `slot1.x`（2885048a:69 `slot0.x = slot1.x or slot0.x`）。
    // 2026-11-01 问题5：旧实现只发 resistX 不发 x → 对手/事件球员 x 全是 0，
    // 备战页对手 11 人全部叠在最左列（看起来「对方阵型不显示」）。
    x: formationXToCol(s.x || s.posX || 17),
    type: s.type !== undefined ? s.type : (dbEntry.type !== undefined ? dbEntry.type : line), resistX: formationXToCol(s.x || s.posX || 17), y: formationLineToRow(line),
    // enemyLine/markY：盯防对象的行号（客户端 PlayerData.updateData 2885048a:69-74
    // 读 markY ← enemyLine）。旧值写死 0 → 布阵盯防连线全落 0 行（门将行）、「线乱飞」。
    // 未配对者给自身行（GK 自身 line=0 是真实值，其余球员不得为 0）。
    enemyLine: formationLineToRow(line), yellowCard: 0, specialMember: 0,
    lineInfo: { x: formationXToCol(s.x || s.posX || 17), line },
    // markX/markY 与 resistX/enemyLine 同步（部分消费方直读 markX）。
    // assignMarking 配对后会把两者都改成「盯防对象的 x/line」。
    markX: formationXToCol(s.x || s.posX || 17), markY: formationLineToRow(line),
    subAttributeValue: s.subAttributeValue || calcAbility(_tot, line, s.quality) || 0,
    subData: '1|' + (s.subAttributeValue || calcAbility(_tot, line, s.quality) || 0),
    // 生成比赛成员后只剩 id 与展示名，先保留原卡和明确交换计算的体系。
    breakState: !!s.breakState, clubMember: !!s.clubMember,
    teamBadge: hasDualClub(s) ? 'juventusFake&real-madrid' : require('./handlers/coach').clubBadge(memberClubs(s)[0]),
    teamSkillOpen: !!teamIds && matchSkills.some(sk => Number(sk.type) === 4 &&
      (getSkillConfig('group', sk.action)?.clubAttr || sk.action === DUAL_CLUB_ACTION)),
    formationSkillOn: _ultActive && matchSkills.some(sk => Number(sk.type) === 6),
    breakStar: Number(require('./handlers/squad').starProgress(s).wake?.breakStar ?? s.breakStar ?? 0),
    // 注意：客户端用 Lua 真值判断 isSuperSubMember（0 也是 true），为 0 时会走
    // setString(string.format("(%s)", superSubMemberName))，名字下方会显示 "(nil)"。
    // 统一下发 boolean。
    isSuperSubMember: !!s.isSuperSubMember, isRent: !!s.isRent,
  };
}

// 从原始 equip JSON + 品质 + 背包 构建 equipList（与 buildFullMemberInfo 逻辑一致）
function _buildEquipListFromRaw(equipRaw, quality, equipBag, posGroup, target) {
  const { inventoryCopy, availableEquip } = require('./equipment-inventory');
  const equipData = inventoryCopy(equipRaw) || {};
  Object.values(equipData).forEach(it => normalizeEquipLook(it));
  const slots = [];
  const maxSlots = QUALITY_EQUIP_SLOTS[quality] || 1;

  // 定义表查找必须带位置组（2026-11-01 用户问题2「门将强化对应前场装备」）：
  // allEquipDefs 的生成顺序是 fw→df→gk，旧实现只按 pos/quality 找，
  // 门将（或后卫）的空槽/旧快照会命中**前场**那条定义（名字、图标、描述全错）。
  const _findDef = (pos, quality, pg) => {
    if (pg) {
      const hit = allEquipDefs.find(e => e.pos === pos && e.quality === quality && e.posGroup === pg);
      if (hit) return hit;
    }
    return allEquipDefs.find(e => e.pos === pos && e.quality === quality) || null;
  };
  for (let i = 1; i <= maxSlots; i++) {
    const item = equipData[i] || equipData[String(i)] || null;
    if (item && item.id) {
      const eqDef = allEquipDefs.find(e => e.id === item.id) || _findDef(i, item.quality || 1, posGroup);
      // dropSource 一律优先用定义表重算（2026-10-31 问题2：老存档旧格式 item.dropSource
      // 会短路出「无名称无图标」的获取途径行）
      const dropSrc = (eqDef && eqDef.dropSource && eqDef.dropSource.length > 0) ? eqDef.dropSource : ((item.dropSource && item.dropSource.length > 0) ? item.dropSource : []);
      const intro = item.intro || (eqDef ? eqDef.intro : '');
      const equipIntro = item.equipIntro || (eqDef ? eqDef.equipIntro : '');
      slots.push({ id: item.id, name: item.name || '', pic: item.pic || '', quality: item.quality || 1, type: item.type || 5, pos: i, posGroup: item.posGroup || (eqDef ? eqDef.posGroup : ''), starLevel: item.starLevel || (eqDef ? eqDef.starLevel : 0), state: 1, att: item.att || 0, def: item.def || 0, hp: item.hp || 0, keep: item.keep || 0, pass: item.pass || 0, shoot: item.shoot || item.kick || 0, intercept: item.intercept || 0, endure: item.endure || 0, resist: item.resist || 0, kick: item.kick || 0, num: item.num || 1, intro, equipIntro, intro2: item.intro2 || equipIntro, useLevel: item.userlv || (eqDef ? eqDef.userlv : 1), dropSource: dropSrc, source: dropSrc });
    } else {
      const bag = equipBag || {};
      const canEquipItem = availableEquip(bag, i, posGroup, target);
      if (canEquipItem && canEquipItem.id) {
        // 背包条目也是旧口径快照，先归一化（2026-10-31 问题2：旧名字/旧描述曾盖住定义表新文案）
        normalizeEquipLook(canEquipItem);
        const eqDef = allEquipDefs.find(e => e.id === canEquipItem.id) || _findDef(i, canEquipItem.quality || 1, posGroup);
        const dropSrc = (eqDef && eqDef.dropSource && eqDef.dropSource.length > 0) ? eqDef.dropSource : ((canEquipItem.dropSource && canEquipItem.dropSource.length > 0) ? canEquipItem.dropSource : []);
        slots.push({ id: canEquipItem.id, name: canEquipItem.name || '', pic: canEquipItem.pic || '', quality: canEquipItem.quality || 1, type: canEquipItem.type || 5, pos: i, posGroup: canEquipItem.posGroup || (eqDef ? eqDef.posGroup : ''), starLevel: canEquipItem.starLevel || (eqDef ? eqDef.starLevel : 0), state: 2, att: canEquipItem.att || 0, def: canEquipItem.def || 0, hp: canEquipItem.hp || 0, keep: canEquipItem.keep || 0, pass: canEquipItem.pass || 0, shoot: canEquipItem.shoot || canEquipItem.kick || 0, intercept: canEquipItem.intercept || 0, endure: canEquipItem.endure || 0, resist: canEquipItem.resist || 0, kick: canEquipItem.kick || 0, num: canEquipItem.num || 1, intro: canEquipItem.intro || (eqDef ? eqDef.intro : ''), equipIntro: canEquipItem.equipIntro || (eqDef ? eqDef.equipIntro : ''), intro2: canEquipItem.intro2 || canEquipItem.equipIntro || (eqDef ? eqDef.equipIntro : ''), useLevel: canEquipItem.userlv || (eqDef ? eqDef.userlv : 1), dropSource: dropSrc, source: dropSrc });
      } else {
        slots.push(nextEquipSlot(bag, i, posGroup, target));
      }
    }
  }
  return slots;
}

// 最终奥义已按实际适配阵型生成描述，图标也须优先用交流后继承的阵型。
function applyUltimateFormationText(skills, dbEntry) {
  if (!Array.isArray(skills) || !dbEntry) return skills;
  for (const sk of skills) {
    if (sk && Number(sk.type) === 6) {
      const raw = Number(sk.formation ?? dbEntry.ultimateFormation);
      if (!raw || raw === PC.ALL_FORMATION_ID) continue;
      const name = PC.FORMATION_ID_NAME[raw] || String(raw);
      sk.formationName = name;
      // 绑定了具体阵型时，图标直接复用该阵型的阵型图（客户端 skills/<结构>.png）
      sk.pic = name;
    }
  }
  return skills;
}

// 历史存档有 JSON 字符串，直接展开会把精修记录拆成字符。
function parseWake(wake) {
  if (typeof wake === 'string') {
    try { wake = JSON.parse(wake); } catch (e) { return {}; }
  }
  // cc2d4c20:154–159 按 Lua 真值判断继承。只规范化展示副本，不改持久化对象。
  if (wake?.inheritFlag === '0' || typeof wake?.nowAddLv === 'string') {
    wake = { ...wake };
    if (wake.inheritFlag === '0') delete wake.inheritFlag;
    if (typeof wake.nowAddLv === 'string') wake.nowAddLv = Number(wake.nowAddLv);
  }
  return wake || {};
}

// 与客户端 Member.updateData 一致，私教和继承赠送等级不占真实强化上限。
function realStar(star, wake) {
  wake = parseWake(wake);
  return Number(star || 0) - Number(wake?.nowAddLv || 0) - (wake?.inheritFlag ? 10 : 0);
}

// 89fe608c:3670 根据当前突破星级显示下一星的券。旧档的两个通用券字段是同一份库存。
function breakTicketStock(member, wake, items) {
  const star = Number(wake.breakStar || 0) + 1;
  const personal = Number(wake.breakStarItemNum ?? member.breakStarItemNum ?? 0);
  const shared = Number(items?.[star] || 0);
  const valid = items !== null && validCount(wake.breakStarItemNum ?? member.breakStarItemNum ?? 0) &&
    validCount(items?.[star] ?? 0) && validCount(personal + shared);
  const total = member.quality >= 6 && valid && (star === 1 || star === 2) ? personal + shared : 0;
  return { star, personal, shared, total };
}

// gg_452、ima 120 和 111：真实 +16 升一星基础概率 50%。gg_492 只说明失败后提升，
// 每次加 5 个百分点、二星及资质突破的基础概率仍沿用本地重建值。
const BREAK_FAIL_RATE_STEP = 5;
function breakRatePercent(quality, breakStar, failed) {
  const stage = quality < 6 ? quality : Number(breakStar || 0) + 5;
  const base = quality >= 6 && stage === 5 ? 50 : Math.max(30, 100 - (stage - 1) * 12);
  return Math.min(100, base + (failed || 0) * BREAK_FAIL_RATE_STEP);
}

function canCommunicate(m) {
  const state = Number(m?.girlFriend?.zsFlag || m?.zsFlag || 0);
  // ima 007 的世界杯 +22 与转生 +30/+40 专用交流另有技能优先级，不能走普通取高合并。
  return !!m && m.isSigned !== false && m.isSigned !== 0 && m.quality >= 6 && m.star >= 11 && state === 0;
}

// PlayerList 读 fullPm，PlayerDetail 分读 fullSkill / fullAdSkill，私教安排和转生共用。
function privateTrainingStatus(member, base) {
  if (member.isSigned === false || member.isSigned === 0 || realStar(member.star, member.wake) < 22 ||
      Number(member.girlFriend?.zsFlag || member.zsFlag) === 4) {
    return { fullSkill: false, fullAdSkill: false, fullPm: false };
  }
  // 以满级配置枚举应学分支，避免未解锁的分支被误当作已完成。
  const skills = { ...base.skills, ...member.skills };
  const maxed = Object.fromEntries(Object.entries(skills).map(([k, sk]) => [k, { ...sk, level: SLOT_MAX_LEVEL[k] }]));
  const required = buildDetailSkillsArray(maxed, 22, member.quality ?? base.quality, {
    recommandAdd: member.recommandAdd ?? base.recommandAdd ?? 0, type: member.type ?? base.type,
  });
  // a1a602dd:2351 要求所有技能满级，包含无进修分支的半场与阵型技能。
  // 已绑定私教的旧档可以按原状态技上限续训，不补等级。新配对仍需满 16。
  const paired = [1, 2, 3].includes(Number(member.girlFriend?.zsFlag || member.zsFlag));
  const fullSkill = required.length > 0 && required.every(sk => {
    const needed = paired && sk.slot === 'state' ? 15 : SLOT_MAX_LEVEL[sk.slot];
    return skills[sk.slot].level >= needed;
  });
  const branches = required.filter(sk => sk.upgradeSkill?.length);
  const fullAdSkill = branches.length > 0 && branches.every(sk => sk.upgradeSkill.every(v => v.learn > 0));
  return { fullSkill, fullAdSkill, fullPm: fullSkill && fullAdSkill };
}

// 41961a2a:448–550、1390–1452：报价的 costType 是图标号，结算另有四种类型。
// 老卡仅在账户没有对应字段时提供次数。损坏的值按零展示，培养请求必须拒绝。
function trainingQuote(row, player = {}, strict = false) {
  const { freeTrain = 0, freeNormalTrain = freeTrain, freeSpecialTrain = 0 } = row;
  const { freeNormalTrain: normal = freeNormalTrain, freeSpecialTrain: special = freeSpecialTrain } = player;
  const count = v => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) &&
    Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : null;
  const n = count(normal), s = count(special);
  if (strict && (n === null || s === null)) return null;
  return {
    normalTrainCost: { costType: 3, cost: PC.REPUTATION.playerTraining }, specialTrainCost: { costType: 2, cost: 20 },
    freeTrain: n ?? 0, freeNormalTrain: n ?? 0, freeSpecialTrain: s ?? 0,
  };
}

function buildSignMember(s) {
  const relation = trainingRelation(s);
  const zsFlag = relation?.zsFlag ?? 0;
  s = { ...s, girlFriend: relation, zsFlag };
  if (s.wake) s = { ...s, wake: parseWake(s.wake) };
  const mid = s.memberId;
  const name = s.name || getPlayerName(mid);
  const pic = getPlayerPic(mid, s.pic);
  const line = s.line !== undefined ? Math.max(0, Math.min(4, s.line)) : getPlayerLine(mid);
  const pos = s.posName || getPlayerPosName(mid);
  const dbEntry = (MEMBER_DB && MEMBER_DB.memberById) ? (MEMBER_DB.memberById[mid] || {}) : {};
  // type: 0=GK, 1=DF, 2=MF/DM, 3=AM, 4=FW — 与客户端 Member_getMemberPos 映射一致
  const type = s.type !== undefined ? s.type : (dbEntry.type !== undefined ? dbEntry.type : (line === 0 ? 0 : line === 1 ? 1 : line === 2 ? 2 : line === 3 ? 3 : 4));
  const st = calcPlayerStats(s.quality, line);
  const ba = dbEntry.baseAttr || {};
  let rawSkills = formationSkills(s, dbEntry);
  // 如果用户技能为空对象，fallback 到模板
  if (!rawSkills || (typeof rawSkills === 'object' && !Array.isArray(rawSkills) && Object.keys(rawSkills).length === 0)) {
    rawSkills = dbEntry.skills || {};
  }
  const isOwned = !!(s.userId || s.isSigned || s._isOwned);
  // 签约列表与详情主属性均计入培养。探索掉落直接用模板写入新卡，不能把培养并入基础值。
  if (isOwned && (s.talentAttribute !== undefined || s.trainAttributes !== undefined || s._equip != null)) {
    // 能力取穿戴后的总值，客户端主属性旁另列装备增量。
    const trained = calcTotalAttributes({ ...s, keep: s.keep || s.keepStat, pass: s.pass || s.passStat, equip: s._equip ?? s.equip }, dbEntry);
    const main = { ...trained.total };
    for (const key of ATTR_KEYS) main[key] -= trained.equipBonus[key];
    s = { ...s, ...main, ability: trained.ability };
  }
  const starVal = s.star !== undefined ? s.star : 0;
  // maxStar 以 DB 为准：Q6 神话每次突破后上限 = 突破时星级 + 3（见 member@increaseQuality），
  // 静态 QUALITY_MAX_STAR 表只覆盖品质档，直接用表会把 22 星玩家判成「没满级」。
  const maxStarVal = s.maxStar || QUALITY_MAX_STAR[s.quality] || 30;
  const _wake0 = parseWake(s.wake);
  // realStar：客户端 Member.updateData（cc2d4c20:150-158）按
  //   star - wake.nowAddLv - (wake.inheritFlag 真值 ? 10 : 0)
  // 算「真实强化等级」，满级判定 realStar == maxStar（89fe608c:3597）用它。
  const realStarVal = realStar(starVal, _wake0);
  const potential = potentialLevel(s.quality || dbEntry.quality, _wake0);
  // 是否满级（强化至当前上限）：与客户端「满级图标/强化按钮隐藏」同一口径
  const isMaxStar = realStarVal >= maxStarVal;
  const _bs0 = Number(_wake0.breakStar || 0);
  const ticketCount = breakTicketStock(s, _wake0, s._breakStarItems).total;
  const breakGroup = Object.keys(POSGROUP_LINE).find(key => POSGROUP_LINE[key].includes(line)) || 'df';
  const { def: _be0, ready: hasBreakItem } = resolveBreakMaterial(s._equipBag || {}, s.quality || 1, _bs0, breakGroup);

  // 技能处理：buildDetailSkillsArray + 按强化星级解锁槽位
  // 规则：star >= SLOT_UNLOCK_STAR[slot] 才算激活（品质通过 maxStar 间接限制）。
  // 之前用「品质→槽位数」的重建表，Q6/0 星球员六个技能全被标成 isActivate=true。
  const slotNames = ['active', 'passive', 'num', 'group', 'state', 'ultimate'];
  const { assignedNum, jerseyNum, numAction, numSkillOpen, numSkillName, canActive } =
    jerseyStatus(s, rawSkills, starVal, s.quality);
  const reborn = zsFlag === 4;
  let processedSkills = buildDetailSkillsArray(trainingResistance(s, dbEntry, rawSkills), starVal, s.quality, {
    reborn, wake: _wake0,
    selfName: relationOwner(dbEntry, rawSkills), jerseyNum: assignedNum,
    recommandAdd: s.recommandAdd !== undefined ? s.recommandAdd : (dbEntry.recommandAdd || 0),
    type: s.type !== undefined ? s.type : dbEntry.type,
  });
  const skillPoint = s.skillPoint ?? (isOwned ? starVal : 0);
  processedSkills = processedSkills.map((sk, i) => {
    const slotName = sk.slot || slotNames[i] || '';
    const unlockStar = SLOT_UNLOCK_STAR[slotName] || 0;
    const shouldActivate = (starVal || 0) >= unlockStar;
    // 优先使用玩家选择的变体 action（activeVariant）
    const slotRaw = rawSkills[slotName] || {};
    const action = reborn && (slotName === 'state' || slotName === 'ultimate') ? sk.action :
      playerSkillAction(slotName, slotRaw, starVal, evolutionBranch(_wake0), _wake0.awake?.skillEvolved) || sk.action;
    // 用变体 action 的 config name 覆盖基础名
    const evolvedCfg = action !== sk.action ? getSkillConfig(slotName, action) : null;
    const skName = evolvedCfg ? evolvedCfg.name : sk.name;
    const skLv = sk.lv || 1;
    const skIntro = evolvedCfg
      ? renderSkillIntro(slotName, evolvedCfg, skLv, action, { selfName: relationOwner(dbEntry, rawSkills), jerseyNum: assignedNum })
      : sk.skillIntro;
    const slotMaxLv = SLOT_MAX_LEVEL[slotName] || 12;
    const effectiveMax = (typeof starVal === 'number' && starVal > 0 && starVal < slotMaxLv) ? starVal : slotMaxLv;
    let canUpgradeVal = sk.canUpgrade;
    if (canUpgradeVal === 0 || canUpgradeVal === 1) {
      canUpgradeVal = (shouldActivate && skLv < effectiveMax) ? 1 : 0;
    }
    const needStar = Math.min(skLv + 1, slotMaxLv);
    const upgradeSkillNeedLv = sk.upgradeSkillNeedLv || 12;
    return { ...sk, isActivate: shouldActivate, activateState: shouldActivate ? 1 : 0, state: shouldActivate ? 1 : 3, action, name: skName, skillName: skName, intro: skIntro, skillIntro: skIntro, needStar, openStar: unlockStar, lv: skLv, canUpgrade: canUpgradeVal, upgradeSkillNeedLv, skillPoint, cost: 1 };
  });

  // 推荐属性下标（客户端 recommandAdd）
  const _recommandIdx = (s.recommandAdd !== undefined ? s.recommandAdd : getDefaultRecommandAdd(s.type !== undefined ? s.type : dbEntry.type, dbEntry));

  processedSkills = applyRecommendation(s, processedSkills);
  const _trainAttrs = trainingValues(s) || Array(8).fill(0);
  const canChoose = isOwned && require('./handlers/squad').recommendationOpen(s);

  // 培养评级从 F 起。模板上的 worthLv 是品质占位，不作为已获得的评级。
  const _worthLvCalc = resolveWorthLv(_trainAttrs[_recommandIdx] || 0, starVal, s.worthLv, s.quality, _recommandIdx);
  for (const sk of processedSkills) if (sk.currWorthLv !== undefined) sk.currWorthLv = worthLvVisible(starVal, _worthLvCalc);

  return {
    memberId: mid, name, realName: getPlayerRealName(mid), pic,
    quality: s.quality, level: s.level || 1,
    ability: s.ability || (ba.hp ? calcAbility(ba, line, s.quality) : calcAbility(st, line, s.quality)), line, type, id: mid,
    memberType: type,
    hp: s.hp || ba.hp || st.hp, att: s.att || ba.att || st.att, def: s.def || ba.def || st.def,
    keep: s.keep || s.keepStat || ba.keep || st.keep,
    kick: s.kick || ba.kick || st.kick, pass: s.pass || s.passStat || ba.pass || st.pass,
    intercept: s.intercept || ba.intercept || st.intercept, endure: potential,
    resist: s.resist || ba.resist || st.resist,
    position: canonPosName(pos, type), posName: canonPosName(pos, type), star: starVal, maxStar: maxStarVal,
    foot: s.foot || 'R', jerseyNum, num: jerseyNum, memberNum: jerseyNum,
    speed: s.speed || dbEntry.speed || 100, height: s.height || dbEntry.height || 175, skills: applyUltimateFormationText(processedSkills, dbEntry),
    // 最终奥义适配阵型（100=全阵型）：客户端 formationId 字段用同一个值
    formationId: Number(rawSkills.ultimate?.formation ?? dbEntry.ultimateFormation) || PC.ALL_FORMATION_ID,
    specialMember: s.specialMember || 0,
    increaseQualityState: (() => {
      // 2026-10-31 用户口径：「对于强化至满级的球员……就算获得了突破道具，也应该是
      // 突破按钮而不是强化按钮」——满级 + 有突破道具即进突破态，不再要求装备栏满。
      // 客户端 89fe608c:3646 按 breakState 分支画「突破/升星/强突」按钮；
      // 满级且无道具时客户端自己隐藏强化按钮（realStar == maxStar，3597/3637），
      // 这里回 0 即可（此时装备栏槽位也一并隐藏，见下方 equipList）。
      // 列表、详情与提交共用选料规则，实际扣料时再核对库存。
      const ticketOnly = s.quality === 6 && _bs0 === 1 && realStarVal === 19 && ticketCount > 0;
      if (!isMaxStar || !(hasBreakItem || ticketOnly) || realStarVal >= 22) return 0;
      if ((s.quality || 1) < 6) return 1;
      return _bs0 >= 1 ? 3 : 1;
    })(),
    increaseQualityRate: breakRatePercent(s.quality || 1, _bs0, _wake0.breakFailCount) / 100,
    talentPoint: validCount(s.talentPoint) ? Number(s.talentPoint) : getTalentPoint(s.quality, starVal), talentMax: attrCapUnits(starVal),
    ...trainingQuote(s, s._training),
    skillPoint, upgradeSkillCost: s.upgradeSkillCost || 0, upgradeSkillFlag: s.upgradeSkillFlag || 0,
    // 满级显示突破框。真实 +22 已无下一次突破，PlayerList 用空槽显示私教。
    equipList: isMaxStar ? (realStarVal < 22 ? breakDisplaySlots(_be0, hasBreakItem, s.quality, _wake0.breakFailCount) : []) : (s.equipList || (() => {
      let _pg = 'df';
      for (const [_k, _lines] of Object.entries(POSGROUP_LINE)) { if (_lines.includes(line)) { _pg = _k; break; } }
      return _buildEquipListFromRaw(s._equip, s.quality, s._equipBag, _pg, realStarVal + 1);
    })()), legendEquipList: s.legendEquipList || [], legendEquipNum: s.legendEquipNum || 0,
    // 身价：基础价（用户值 → 模板值 → 品质基准）+ 强化加成（每级 +5% 基础价）TODO_VERIFY
    price: (() => { const base = Number(s.price) || Number(dbEntry.price) || ((s.quality || 1) * 50000); return base + Math.round(base * 0.05 * (starVal || 0)); })(),
    trainAttributes: _trainAttrs,
    girlFriend: { ...relation, zsFlag, ...privateTrainingStatus(s, dbEntry) },
    // 评级显示门槛（2026-10-31）：强化 +5 前不显示评级，+5 起显示初始 F（worthLvVisible）
    worthLv: worthLvVisible(starVal, _worthLvCalc),
    // canUpdate → 客户端 member.canUpgrade（cc2d4c20:328-329），驱动：
    //   ① 强化按钮高亮 lightAnim（89fe608c:3974）② 新手教程「可强化」判定（b58c65fb:934）。
    // 2026-10-31 用户口径：满级球员的强化按钮「不应该存在且高亮」→ 满级必须 false。
    // 旧实现按技能点/技能可升级算（skillPoint>0 && ...），满级但有技能点时仍高亮。
    canUpdate: isOwned && !isMaxStar,
    // 技能点不足时的钻石补价（客户端 playerDetail.tip.skillTrainCost 用）；TODO_VERIFY：无原始数值
    upgradeSkillCost: s.upgradeSkillCost || 50,
    // >0 时客户端跳过「去好友页」分支，直接弹钻石补价确认
    upgradeSkillFlag: (s.upgradeSkillFlag !== undefined ? s.upgradeSkillFlag : 1),
    // 客户端 Member:updateData 期望的额外字段
    wake: (() => {
      const _w = _wake0;
      const _wakeOut = { ..._w, wakeState: reborn && !Number(_w.awake?.extraActiveSkillTimes),
        addSkill: evolutionBranch(_w), addSkillState: reborn && evolutionBranch(_w) > 0 && evolutionState(_w.awake?.skillEvolved) === false, nowAddLv: _w.nowAddLv || 0 };
      if (Number(s.girlFriend?.zsFlag || s.zsFlag) === 4) {
        _wakeOut.nowAddEndure = potential;
        _wakeOut.awake = { ..._w.awake, nowAddEndure: _w.awake?.nowAddEndure ?? _w.nowAddEndure ?? 0 };
      }
      // 客户端 Member.updateData（cc2d4c20:150-158）：
      //   if slot1.wake and slot1.wake.inheritFlag then realStar = star - nowAddLv - 10 end
      // Lua 里 0 是**真值** —— 发 inheritFlag:0 也会被减 10，realStar != maxStar，
      // 满级判定失效、强化按钮常驻（2026-10-31 问题1根因）。只有真正转生继承
      // （cheer@inherit 设的 inheritFlag=1）才发这个字段，其余删掉。
      if (!_wakeOut.inheritFlag) delete _wakeOut.inheritFlag;
      return _wakeOut;
    })(), rentAttribute: s.rentAttribute || '0,0,0,0,0,0,0,0', talentAttribute: _trainAttrs.join(','),
    talentUp: s._talentUp || '', rentMax: s.rentMax || 0,
    increaseQualityCost: s.increaseQualityCost || 0, breakStar: (s.wake && s.wake.breakStar) || 0, popQualityWindow: s.popQualityWindow !== undefined ? s.popQualityWindow : true, zsFlag: s.zsFlag || false,
    legend: s.legend || null, relationId: s.relationId || dbEntry.relationId || 0, relation: s.relation || dbEntry.relation || null,
    team: memberClubs(s)[0] || s.team || '', club: memberClubs(s).join('、'), clubs: memberClubs(s),
    needMember: relationPartnerId(s, dbEntry, rawSkills, starVal),
    isTeacher: !!s.isTeacher || (Number(s.quality) === 5 && realStarVal === 11 && Number(maxStarVal) === 11), hasStudent: s.hasStudent || false,
    teamBadge: s.teamBadge || '', changeTeamState: s.changeTeamState || 0,
    maxAutoTrainTimes: s.maxAutoTrainTimes || 0, attrsSelectInfo: s.attrsSelectInfo || '11111111',
    changeRecommandState: canChoose ? 1 : 0, changeRecommandCost: 0, changeTeamCost: s.changeTeamCost || 0,
    upgradeTalentPoint: s.upgradeTalentPoint || 0, recommandAdd: Number(_recommandIdx),
    canCommunicate: isOwned && canCommunicate(s), hasCommunicateList: !!s.hasCommunicateList,
    isNew: s.isNew || false, forgetSkillCost: s.forgetSkillCost || 0, memberAttType: require('./handlers/squad').memberAttTypeOf(s, dbEntry),
    nextWorthLv: _worthLvCalc + 1,
    // 下一级还差多少推荐属性（已算强化上限）；到顶给 0
    needAtb: worthNeedAtb(_trainAttrs[_recommandIdx] || 0, starVal, _worthLvCalc, _recommandIdx),
    addWorth: calcAddWorth(_worthLvCalc),
    breakStarItemNum: ticketCount,
    activeNum: numAction > 0 ? numAction : (s.activeNum || 0),
    inheritFlag: s.inheritFlag || 0,
    numberSkillTask: numSkillOpen ? assignedNum : 0,
    numSkillName, canActive, numSkillOpen,
    skillName: processedSkills.find(sk => sk.slot === 'group')?.skillName || '',
    skillIntro: processedSkills.find(sk => sk.slot === 'group')?.skillIntro || '',
  };
}

// ---- 对手阵容（备战页 formation@getFormation 与实战 power@enterArmy 共用）----
// 2026-10-29 重构：统一走 opponent-model（同一套 progression 预算 + 客户端静态表里的真实 11 人阵容块）。
// 旧实现用 QUALITY_BASE × enemyScale，单个 NPC 只有几百战力，与球员模板（旧种子 85000 血）差两个数量级。
// 2026-10-31 问题3：slots 不传时按关卡选阵型（stageNPCFormation），敌队不再全员 5-3-1-1；
// 返回的数组挂 formationId/formationName/formationEffect，供 defTeam 下发同名同图。
function buildStageOpponentMembers(stage, slots, formationId, personal = false) {
  const OM = require('./opponent-model');
  const PC = require('./progression-config');
  const st = stage || {};
  const ch = parseInt(st.powerId) || 1;
  const num = parseInt(st.stageNum) || ((parseInt(st.armyId) || 1) % 1000) || 1;
  const opp = OM.stageOpponent(ch, num);
  const stForm = stageNPCFormation({ powerId: ch, armyId: st.armyId, stageNum: num });
  // formationId / stage.forceFormation：调用方指定阵型（新手教程双方都要 4-2-2-2，见 TUTORIAL_FORMATION_ID）。
  // 指定阵型时站位槽必须跟着换，否则「阵型名 4-2-2-2、实际站位是别的阵型」就对不上了。
  const forcedFid = Number(formationId) || Number(st.forceFormation) || 0;
  const forcedSlots = (forcedFid && FORMATION_TEMPLATES[forcedFid])
    ? FORMATION_TEMPLATES[forcedFid].map(p => ({ line: p.line, x: p.x }))
    : null;
  const useSlots = (Array.isArray(slots) && slots.length) ? slots : (forcedSlots || stForm.slots);
  const fid = forcedFid || ((Array.isArray(slots) && slots.length) ? NPC_FORMATION_ID : stForm.id);
  const lineup = OM.buildLineup({
    slots: useSlots,
    ability: opp.power,
    squad: opp.squad,
    quality: st.enemyQuality || opp.quality,
    // enemyStar 为 0/空表示「按难度曲线反解」（2026-11-01 问题4）：关卡种子里的
    // enemyStar 恒为 0，旧实现原样下发 → NPC 面板 0 星却带着 6 个技能。
    star: (Number(st.enemyStar) > 0 ? Number(st.enemyStar) : opp.star),
    seed: 'stage:' + ch + ':' + num,
    growth: personal && ch >= 3 && !forcedFid && {
      chapter: ch, equipment: allEquipDefs, difficulty: PC.enemyRatioAt(ch) * PC.stageInnerFactor(num),
    },
  });
  const out = lineup.members.map(function (p, i) {
    const m = buildMatchMember(p);
    const r = Object.assign({}, m, {
      id: p.memberId, memberId: p.memberId, isSelf: false,
      clothes: String((i % 6) + 1),
      y: formationLineToRow(p.line), resistX: formationXToCol(p.x),
      teamName: opp.teamName,
    });
    // 统一删 lineInfo（2026-10-31 坐标彻查 §8.C2.4）：客户端 resetPlayersInfo
    // （915a64b9:2229-2249）会在事件流里用 lineInfo.x 覆盖「客户端自己镜像后」的 x，
    // 双方球员被拉回原始列 → 站位分离。match-builder.js:59-62 早已删，这里补齐其余路径。
    delete r.lineInfo;
    return r;
  });
  // 阵型元信息随数组下发（generateOpponent 的 teamName 同款做法），
  // defTeam.formationId/Name/Effect 用它 → 面板阵型图与实际站位一致。
  out.formationId = fid;
  out.formationName = (getFormationInfo(fid) || {}).name || '5-3-1-1';
  out.formationEffect = (getFormationInfo(fid) || {}).structure || '5-3-1-1';
  return out;
}

// 排位赛对手阵容（按排名强度 + 可获取卡里的真实 11 人阵容块）
function buildArenaOpponentMembers(rank, opponentId, slots, formationId) {
  const OM = require('./opponent-model');
  const PC = require('./progression-config');
  const opp = OM.rankOpponent(rank, opponentId);
  const useSlots = (Array.isArray(slots) && slots.length) ? slots : PC.NPC_SLOTS;
  const lineup = OM.buildLineup({
    slots: useSlots, ability: opp.power, squad: opp.squad,
    quality: opp.quality, star: opp.star, seed: 'arena:' + (opponentId || rank),
  });
  return lineup.members.map(function (p, i) {
    const m = buildMatchMember(p);
    return Object.assign({}, m, {
      id: p.memberId, memberId: p.memberId, isSelf: false,
      clothes: String((i % 6) + 1),
      y: formationLineToRow(p.line), resistX: formationXToCol(p.x),
      lineInfo: { x: formationXToCol(p.x), line: p.line },
    });
  });
}

function buildNpcTeamMembers(npcForm, npcPositions, quality, star, idBase) {
  const base = idBase || 100;
  const st = (star === undefined || star === null) ? 1 : star;
  return npcForm.map(function(p, i) {
    const npc = {
      memberId: base + i, quality: quality, star: st,
      line: p.line, x: p.x, num: i + 1,
      name: '对手' + (i + 1), posName: npcPositions[i],
    };
    const m = buildMatchMember(npc);
    return Object.assign({}, m, {
      id: base + i, isSelf: false, clothes: String((i % 6) + 1),
      y: formationLineToRow(p.line), resistX: formationXToCol(p.x),
      lineInfo: { x: formationXToCol(p.x), line: p.line },
    });
  });
}

function generateOpponent(powerId, armyId, stage, personal = false) {
  const st = Object.assign({ powerId: powerId, armyId: armyId }, stage || {});
  if (!st.stageNum) st.stageNum = (parseInt(armyId) || 1) % 1000 || 1;
  const members = buildStageOpponentMembers(st, null, 0, personal);
  const name = (stage && stage.opponentName)
    || (members[0] && members[0].teamName)
    || '对手球队';
  members.teamName = name;
  // 旧存档里的推荐战力仍按旧属性曲线生成。关卡预览按当前标准阵容计算。
  members.recommendPower = Math.round(require('./opponent-model').teamPower(members) * 1.05 / 10) * 10;
  return members;
}

// ---- 任务定义 ----
const taskDefs = [
  { taskId: 40001, name: "收集11人",    intro: "签约或购买11名不同的球员组成球队", type: 4, need: 11, cat: "player", rewards: [{ name: "钻石", num: 200, type: 2, pic: "diam.png", quality: 1 }] },
  { taskId: 2,     name: "完成训练赛1-1", intro: "进入副本完成红色征程第1关",     type: 1, need: 1, cat: "match",  rewards: [{ name: "金币", num: 500, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 3,     name: "球员突破到二星", intro: "让一名球员突破到二星",       type: 2, need: 2, cat: "player", rewards: [{ name: "普通培养", num: 5, type: 28, pic: "icon_normal_train", quality: 1 }] },
  { taskId: 4,     name: "完成训练赛1-2", intro: "进入副本完成红色征程第2关",     type: 1, need: 1, cat: "match",  rewards: [{ name: "金币", num: 500, type: 1, pic: "gold.png", quality: 1 }] },
  // 原包 achi=5 的实际图标写着“每周任务”，一次性冠军使用无周期的支线图标。
  { taskId: 5,     name: "D级联赛冠军",  intro: "在联赛中取得D级冠军",            type: 2, need: 1, cat: "match",  rewards: [{ name: "钻石", num: 500, type: 2, pic: "diam.png", quality: 1 }] },
  { taskId: 6,     name: "C级联赛冠军",  intro: "在联赛中取得C级冠军",            type: 2, need: 1, cat: "match",  rewards: [{ name: "钻石", num: 1000, type: 2, pic: "diam.png", quality: 1 }] },
  { taskId: 7,     name: "B级联赛冠军",  intro: "在联赛中取得B级冠军",            type: 2, need: 1, cat: "match",  rewards: [{ name: "钻石", num: 2000, type: 2, pic: "diam.png", quality: 1 }] },
  { taskId: 8,     name: "A级联赛冠军",  intro: "在联赛中取得A级冠军",            type: 2, need: 1, cat: "match",  rewards: [{ name: "冠军点", num: 10, type: 22, pic: "aoshitang", quality: 1 }] },
  { taskId: 9,     name: "尝试4-4-2阵型", intro: "使用4-4-2阵型赢得一场比赛",     type: 4, need: 1, cat: "team",   rewards: [{ name: "金币", num: 300, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 10,    name: "尝试3-4-3阵型", intro: "使用3-4-3阵型赢得一场比赛",     type: 4, need: 1, cat: "team",   rewards: [{ name: "金币", num: 300, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 11,    name: "签约一名球员",  intro: "在转会市场签约一名球员",         type: 2, need: 1, cat: "player", rewards: [{ name: "亚非探索券", num: 1, type: 18, exploreType: 0, pic: "icon_plane", quality: 1 }] },
  { taskId: 12,    name: "球队训练",     intro: "将已解锁的球队科技升级1次",                  type: 2, need: 1, cat: "team",   rewards: [{ name: "金币", num: 200, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 13,    name: "装备球员",     intro: "为一名球员穿上装备",             type: 2, need: 1, cat: "manager",rewards: [{ name: "金币", num: 200, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 14,    name: "穿戴装备",     intro: "穿戴1件用于强化到+2的装备",            type: 2, need: 2, cat: "manager",rewards: [{ name: "金币", num: 500, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 15,    name: "合成装备",     intro: "用同号碎片合成装备，返还该装备碎片",                 type: 2, need: 1, cat: "manager",rewards: [{ name: "同号碎片", num: 5, type: 5, pic: "piece", quality: 1 }] },
  { taskId: 16,    name: "突破球员",     intro: "完成一次球员品质突破",           type: 2, need: 1, cat: "manager",rewards: [{ name: "钻石", num: 300, type: 2, pic: "diam.png", quality: 1 }] },
  { taskId: 17,    name: "完成训练赛1-3", intro: "进入副本完成红色征程第3关",     type: 1, need: 1, cat: "match",  rewards: [{ name: "金币", num: 600, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 18,    name: "完成训练赛1-5", intro: "进入副本完成红色征程第5关",     type: 1, need: 1, cat: "match",  rewards: [{ name: "金币", num: 800, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 19,    name: "完成训练赛1-9", intro: "进入副本完成红色征程第9关",     type: 1, need: 1, cat: "match",  rewards: [{ name: "钻石", num: 200, type: 2, pic: "diam.png", quality: 1 }] },
  { taskId: 20,    name: "球场扩建",     intro: "完成一次球场扩建",               type: 2, need: 1, cat: "home",   rewards: [{ name: "金币", num: 200, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 21,    name: "完成训练赛2-1", intro: "进入副本完成名将远征第1关",     type: 1, need: 1, cat: "match",  rewards: [{ name: "金币", num: 1000, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 22,    name: "添加好友",     intro: "添加一名好友",                   type: 2, need: 1, cat: "home",   rewards: [{ name: "金币", num: 100, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 23,    name: "签到1次",      intro: "完成每日签到",                   type: 2, need: 1, cat: "home",   rewards: [{ name: "金币", num: 100, type: 1, pic: "gold.png", quality: 1 }] },
  { taskId: 24,    name: "分享合影",     intro: "分享一次球队合影",               type: 0, need: 1, cat: "home",   rewards: [{ name: "钻石", num: 100, type: 2, pic: "diam.png", quality: 1 }] },
  { taskId: 25,    name: "球员训练",     intro: "完成一次球员训练",               type: 2, need: 1, cat: "home",   rewards: [{ name: "名师指点", num: 1, type: 15, pic: "icon_train.png", quality: 1 }] },
  { taskId: 26,    name: "学习技能",     intro: "学会一支进阶技能，返还对应材料",           type: 2, need: 1, cat: "home",   rewards: [{ name: "分支材料", num: 1, type: 24, pic: "icon_gift", quality: 3 }] },
  { taskId: 27,    name: "参加排位赛",   intro: "参加一次排位赛",                 type: 2, need: 1, cat: "home",   rewards: [{ name: "钻石", num: 50, type: 2, pic: "diam.png", quality: 1 }] },
  { taskId: 28,    name: "探索球员",     intro: "探索获得一名新球员",               type: 2, need: 1, cat: "home",   rewards: [{ name: "亚非探索券", num: 1, type: 18, exploreType: 0, pic: "icon_plane", quality: 1 }] },
  { taskId: 29,    name: "S级联赛冠军",  intro: "在联赛中取得S级冠军",            type: 2, need: 1, cat: "home",   rewards: [{ name: "钻石", num: 5000, type: 2, pic: "diam.png", quality: 1 }] },
];

// 合影相框（PhotoFrameLayer / 首页小相框）的数据：11 名首发 → {id, pic, num, quality, name, x}
// 客户端 getMemberPicXijiaFirst(id, pic) 只认客户端静态表里的 id；服务端早期是 6 位 id，
// 所以用 data/member_client_ids.json（pic 小写 → 客户端 id/token）换一次，换不到就原样下发。
let PHOTO_CLIENT_IDS = null;
function loadPhotoClientIds() {
  if (PHOTO_CLIENT_IDS) return PHOTO_CLIENT_IDS;
  PHOTO_CLIENT_IDS = {};
  try {
    PHOTO_CLIENT_IDS = require('./data/member_client_ids.json');
  } catch (e) { PHOTO_CLIENT_IDS = {}; }
  return PHOTO_CLIENT_IDS;
}

function buildPhotoInfo(members) {
  if (!Array.isArray(members) || members.length === 0) return [];
  const cid = loadPhotoClientIds();
  const starters = members
    .filter(m => m && m.isInMatch !== false && m.isSigned !== false)
    .sort((a, b) => {
      const la = (typeof a.line === 'number') ? a.line : 2;
      const lb = (typeof b.line === 'number') ? b.line : 2;
      if (la !== lb) return la - lb;
      return (a.posX || 0) - (b.posX || 0);
    })
    .slice(0, 11);
  return starters.map((m, i) => {
    const key = String(m.pic || '').toLowerCase();
    // 旧六位编号才需要按图反查。不同赛季的七位卡可用同图，必须保留原卡号。
    const mapped = MEMBER_DB?.getMemberData(m.memberId) ? null : cid[key];
    return {
      id: mapped ? mapped.id : m.memberId,
      pic: (mapped && mapped.token) || getPlayerPic(m.memberId, m.pic),
      num: m.jerseyNum || 1,
      quality: m.quality || 1,
      name: m.name || '',
      x: i,          // 控件节点名是 Image_head_0..10（0 基）
      y: i,
    };
  });
}

// friendPartner.data.json 仅保留给旧数据核查，比赛只计算正式关系技。
let FRIEND_PARTNER = null;
function loadFriendPartner() {
  if (FRIEND_PARTNER) return FRIEND_PARTNER;
  FRIEND_PARTNER = {};
  try {
    const fpPath = path.join(__dirname, 'data', 'friendPartner.data.json');
    const text = require('fs').readFileSync(fpPath, 'utf8');
    text.trim().split('\n').filter(Boolean).forEach(line => {
      const o = JSON.parse(line);
      FRIEND_PARTNER[o.playerId] = o.partnerId;
    });
  } catch (e) { /* file not found, no bonus */ }
  return FRIEND_PARTNER;
}

// 获取 MEMBER_DB（同步，可能为 null）
function getMemberDB() { return MEMBER_DB; }

// ============================================================
// 装备定义（按位置组 + 强化阶段，共 396 个）
// 22 阶段 × 6 槽位 × 3 位置组(fw/df/gk)
// ============================================================
// 六个部位 —— 按 APK 里 119 张真实装备图（items/equip_<band><pos>.png）辨认出来的：
//   0001 手套(守门手套) / 0002 球衣(训练背心) / 0003 球鞋 /
//   0004 道具(球员卡·战术本·洞察) / 0005 球袜 / 0006 配饰(帽子·袖标·卡片)
// 6 个部位：逐张看图确认过（logs/equip_1112.png、logs/equip_2221.png）
//   档位 11/12/21/22/31/32 这 6 组的 0001~0006 顺序完全一致：
//   0001 球鞋 / 0002 球衣(背心) / 0003 护腿(护腿板·护膝) / 0004 道具(录像带·水瓶·战术本·眼睛·饮料·战术板) /
//   0005 球袜 / 0006 配饰(帽子·水壶·圆环·卡片·毛巾·哨子)
//   档位 10/20/30 是另一套顺序（0001 是守门手套），留给后续「门将专用装备」用，暂不参与
const equipPositions = {
  1: { name: "球鞋", key: "shoes",    attrs: ["kick","pass","speed"] },
  2: { name: "球衣", key: "jersey",   attrs: ["hp","att","resist"] },
  3: { name: "护腿", key: "shinguard",attrs: ["def","endure","resist"] },
  4: { name: "道具", key: "item",     attrs: ["pass","intercept","att"] },
  5: { name: "球袜", key: "socks",    attrs: ["endure","resist","def"] },
  6: { name: "配饰", key: "accessory",attrs: ["intercept","hp","keep"] },
};
const equipQualityNames = {1:"职业",2:"著名",3:"大牌",4:"巨星",5:"传奇",6:"神话"};
const POS_GROUP_LABEL = { fw: "前场球员", df: "后场球员", gk: "门将" };
const { equipmentName, pictureGroup } = require('./equipment-names');
const STAT_LABEL = { hp:'体力',att:'突破',def:'抢断',keep:'守门',pass:'传球',kick:'射门',intercept:'拦截',resist:'弹跳' };

// 标题只放物品名。位置与强化级别放在长按说明，区分不同等级的同名装备。
function buildEquipIntro(posGroup, name, star, stats) {
  const intro = Object.keys(STAT_LABEL)
    .filter(k => stats[k] > 0)
    .sort((a,b) => stats[b] - stats[a])
    .slice(0,4).map(k => STAT_LABEL[k] + '+' + stats[k]).join(';');
  const equipIntro = name + '，适用于' + POS_GROUP_LABEL[posGroup] + '。装备等级 +' + star + '。';
  return { intro, equipIntro };
}

// 位置组装备名称池
const EQUIP_POS_NAMES = {
  fw: {
    1: ["疾风战靴","闪电钉鞋","追风者","猎鹰之足","冠军战靴","神话之履"],
    2: ["射手手套","精准手套","锐利之握","鹰眼手套","传奇射手手套","神话射手之握"],
    3: ["突击护板","敏捷护腿","疾风护板","利刃护板","传奇突击护板","神话突击之壁"],
    4: ["进攻战袍","锋线战袍","精英锋线战衣","王者战袍","传奇进攻战袍","神话锋线之铠"],
    5: ["鹰眼头带","洞察头带","精准头带","猎鹰之冠","传奇鹰眼头带","神话猎鹰之冠"],
    6: ["利爪勋章","锐利护腕","精英攻击勋章","王者利爪勋章","传奇利爪勋章","神话利爪之徽"],
  },
  df: {
    1: ["铁壁战靴","坚盾钉鞋","守护者","长城之足","冠军防守战靴","神话守护之履"],
    2: ["坚壁手套","铁壁手套","铜墙手套","铁闸手套","传奇坚壁手套","神话坚壁之握"],
    3: ["钢铁护板","铁壁护腿","守护者护板","不破之盾","传奇钢铁护板","神话钢铁之壁"],
    4: ["坚盾战袍","防线战袍","精英防线战衣","王者防线战袍","传奇防线战袍","神话防线之铠"],
    5: ["铁壁头带","防线头带","钢铁头带","壁垒之冠","传奇铁壁头带","神话壁垒之冠"],
    6: ["坚韧勋章","力量护腕","精英防守勋章","王者坚韧勋章","传奇坚韧勋章","神话坚韧之徽"],
  },
  gk: {
    1: ["守护者之靴","门神钉鞋","铁闸之靴","天盾之足","冠军门神战靴","神话天盾之履"],
    2: ["铁闸手套","门神手套","天盾手套","圣手手套","传奇门神手套","神话圣手之握"],
    3: ["门神护板","守护护腿","天盾护板","圣盾护板","传奇门神护板","神话门神之壁"],
    4: ["守望战袍","门神战袍","精英门将战衣","王者守望战袍","传奇守望战袍","神话守望之铠"],
    5: ["预判头带","门神头带","天盾头带","神预判之冠","传奇预判头带","神话预判之冠"],
    6: ["守护勋章","门神护腕","精英门将勋章","王者守护勋章","传奇守护勋章","神话守护之徽"],
  },
};

const allEquipDefs = [];
// ============================================================
// 装备图标（2026-10-31 全量重查，逐张看图定档）
// ------------------------------------------------------------
// APK 里真实存在的 `items/equip_*.png` 共 **161 张**（枚举工具 tools/equip_enum_all.py，
// 拼图 logs/equip_icon_sheet.png / logs/equip_grid2.png）：
//  ① 普通装备 138 张：命名 `<档位4位><部位2位>`，18 档 × 6 部位
//     档位 = `<系列1..6><档0/1/2>`：
//       系列 1..6 = 「一级比一级高」的递进（新手→传说）；
//       档0   = **门将排布**：01手套 / 02球衣 / 03球鞋 / 04道具 / 05球袜 / 06配饰
//       档1/2 = **场上排布**：01球鞋 / 02球衣 / 03护腿 / 04道具 / 05球袜 / 06配饰
//     另有 3004/3104/3204 三张变体档（场上排布）与 12 张 `<档位>00`（重复图，不用）。
//  ② 神奇/传奇装备 23 张：101/201/…/2301，带发光特效的特殊道具（奖杯·哨子·天眼·金牌…）。
// 旧实现只用 6 档（1100..3200）去盖 22 个星级，且 game.js 把**所有** type=5 装备的图标
// 强制改写成 ② 的短名图（注释把 type=5 误当「神奇装备」，实际 5=普通、37=legendEquip），
// 于是普通/神奇图标混用、且看不出「一级比一级高」。
// ============================================================
// 场上球员（fw/df）12 档：系列1..6 × 档1/2，从新手到传说均匀递进
const EQUIP_TIERS_OUTFIELD = [
  '1100', '1200', '2100', '2200', '3100', '3200',
  '4100', '4200', '5100', '5200', '6100', '6200',
];
// 门将（gk）7 档：1000/2000/3000/3004/4000/5000/6000（档0 系列 + 3004 变体）
const EQUIP_TIERS_GK = ['1000', '2000', '3000', '3004', '4000', '5000', '6000'];
// ============================================================
// 完整编号空间（2026-10-31 第二轮全数字暴力，tools/brute_equip_numbers.py）：
//   `items/equip_<数字>.png` 共 **496 张** = 23（神奇 101..2301）
//     + 392（6 位）+ 81（7 位奖杯/奖座 7200201..7622006）。
//   6 位名 = `<档次><位置组><星级><部位>`，例如 611301 = 档次6 · 前场 · 13星 · 球鞋：
//     档次 1..6   —— 递进段（新手→传说）
//     位置组 0/1/2 —— 0=门将排布(01手套/03球鞋)、1=前场、2=后场（01球鞋/03护腿）
//     星级 00/04/06/07/09/10/11/13..22 —— **强化星级变体，就是「每级图标不一样」**
//     部位 01..06
//   各档次可用的星级变体（美术就做了这些）：
//     1x/2x: 00 | 3x: 00,04 | 4x: 00,06,07 | 5x: 00,09,10,11 | 6x: 00,13..22
//   少数 (6x, 18..22, 部位04) 缺图 → 查表兜底（data/equip_icon_names.json）。
// ============================================================
// 星级 1..22 → [档次, 星级变体]（每级一个**互不相同**的图，2026-11-01 用户问题7）
// 素材里可用的 (档次,变体) 正好 22 个：
//   1x:00 | 2x:00 | 3x:00,04 | 4x:00,06,07 | 5x:00,09,10,11 | 6x:00,13..22
// 旧映射 1~5 星只用了 3 个图、6~8 星共用 4x07，副本掉落的 +1~+4 装备看起来是同一件。
// 现在按档次从低到高逐个占用，1~22 星各有一张不同的图。
const EQUIP_STAR_TO_TIER = [
  [1, '00'], [2, '00'], [3, '00'], [3, '04'], [4, '00'],       // 1~5 星
  [4, '06'], [4, '07'], [5, '00'], [5, '09'], [5, '10'],       // 6~10 星
  [5, '11'], [6, '00'], [6, '13'], [6, '14'], [6, '15'],       // 11~15 星
  [6, '16'], [6, '17'], [6, '18'], [6, '19'], [6, '20'],       // 16~20 星
  [6, '21'], [6, '22'],                                        // 21~22 星
];
const EQUIP_POS_GROUP_CODE = { gk: 0, fw: 1, df: 2 };
// 编号清单（tools/gen_equip_icon_manifest.py 生成，496 个），用来查表兜底
let _equipIconNames = null;
function _equipIconHas(name) {
  if (!_equipIconNames) {
    try {
      _equipIconNames = new Set(require('./data/equip_icon_names.json'));
    } catch (e) { _equipIconNames = new Set(); }
  }
  return _equipIconNames.size === 0 || _equipIconNames.has(String(name));
}
// 部位名按档位排布分两套（名字必须和图标对得上，否则「球鞋」槽显示手套）
const EQUIP_SLOT_NAMES = {
  outfield: { 1: '球鞋', 2: '球衣', 3: '护腿', 4: '道具', 5: '球袜', 6: '配饰' },
  gk:       { 1: '手套', 2: '球衣', 3: '球鞋', 4: '道具', 5: '球袜', 6: '配饰' },
};

function equipSlotName(pos, posGroup) {
  const tbl = EQUIP_SLOT_NAMES[posGroup === 'gk' ? 'gk' : 'outfield'];
  return tbl[pos] || '装备';
}

// 星级(1..22) → 图标编号；pos 1..6 → 部位两位（01..06）
// 编号 = <档次><位置组><星级变体><部位>，例如 22 星前场球鞋 → 621301? 不：6/2/22/01 = 622201。
// 优先用「当前星级」的变体；缺图（少数 6x 18..22 的部位04）时回退到该档次基础图，再回退新手图。
function equipIconPic(pos, posGroup, star) {
  const s = Math.max(1, Math.min(22, Number(star) || 1));
  const pad = pos < 10 ? '0' + pos : String(pos);
  const [seg, variant] = EQUIP_STAR_TO_TIER[s - 1];
  const grp = EQUIP_POS_GROUP_CODE[pictureGroup(posGroup, Number(pos), s)] ?? 1;
  const candidates = [
    String(seg) + grp + variant + pad,          // 首选：当前档次 + 当前星级
    String(seg) + grp + '00' + pad,             // 回退：同档次基础图
    '1' + grp + '00' + pad,                     // 回退：新手档
    '11000' + pad,                              // 兜底：场上基础图
  ];
  for (const c of candidates) if (_equipIconHas(c)) return c;
  return candidates[0];
}

// 存档里的装备是旧口径（pic/name 是快照），下发前统一按当前规则归一化，
// 免得老背包永远显示旧图标/旧名字。
function normalizeEquipLook(item) {
  if (!item || typeof item !== 'object') return item;
  // 装备碎片条目：保留碎片标志与「·碎片」后缀，复用目标装备图标与属性描述
  if (isEquipPieceEntry(item)) {
    const pDef = getEquipPieceDef(item.id) || getEquipPieceDef(item.targetId);
    const targetId = item.targetId || (pDef && pDef.targetId) || 0;
    const targetDef = allEquipDefs.find(e => e.id === Number(targetId));
    const pieceNum = Number(item.pieceNum !== undefined ? item.pieceNum : (item.num || 0));
    const maxNum = Number(item.maxNum || (pDef && pDef.maxNum) || (targetDef ? (EQUIP_PIECE_MAX_NUM[targetDef.quality] || 10) : 10));
    if (targetDef) {
      item.targetId = targetDef.id;
      item.pos = targetDef.pos;
      item.posGroup = targetDef.posGroup;
      item.quality = targetDef.quality;
      item.starLevel = targetDef.starLevel;
      item.pic = targetDef.pic;
      item.name = targetDef.name + '·碎片';
      item.intro = targetDef.intro;
      item.equipIntro = targetDef.equipIntro;
      item.intro2 = targetDef.intro2 || targetDef.equipIntro;
      item.att = targetDef.att; item.def = targetDef.def; item.hp = targetDef.hp; item.keep = targetDef.keep;
      item.pass = targetDef.pass; item.kick = targetDef.kick; item.shoot = targetDef.shoot || targetDef.kick;
      item.intercept = targetDef.intercept; item.endure = targetDef.endure; item.resist = targetDef.resist;
    }
    item.type = 5;
    item.combineByPiece = true;
    item.isPiece = true;
    item.pieceNum = pieceNum;
    item.num = pieceNum;
    item.maxNum = maxNum;
    item.combine = [{ num: pieceNum, maxNum }];
    item.state = pieceNum >= maxNum ? 3 : 4;
    return item;
  }
  if (item.type && Number(item.type) !== 5) return item;
  // 展示使用调用方的副本。缺失的属性不能从同编号新模板补给已保存的旧件。
  const values = equipmentStats(item);
  if (values) Object.assign(item, values, { shoot: values.kick });
  let def = _equipDefByIdMap[item.id];
  // 成品升品会保留旧 ID，以新模板的 userlv、品质、部位与位置共同识别。
  if (def && def.id >= 140001 && item.quality > def.quality && item.userlv) {
    const upgraded = allEquipDefs.find(e => e.starLevel === Number(item.userlv) &&
      e.quality === Number(item.quality) && e.pos === def.pos && e.posGroup === def.posGroup);
    if (upgraded) def = upgraded;
  }
  if (def) {
    // 旧档可能缺位置或级别。以 ID 查外观，不覆盖已保存的属性、数量和穿戴状态。
    item.name = def.name;
    item.pic = def.pic;
    item.equipIntro = item.intro2 = def.equipIntro;
    item.intro = def.intro;
    if (Number(def.id) >= 140001) {
      item.intro = values ? buildEquipIntro(def.posGroup, def.name, def.starLevel, values).intro : '装备属性异常';
    }
  } else if (item.pos && item.starLevel && item.posGroup && !item.action &&
             (!item.id || (Number(item.type) === 5 && (!item.name || /^(前场|后场|门将)·|球鞋|球衣|手套|护腿|球袜|配饰|道具/.test(item.name))))) {
    // 旧档自编号或无编号的普通装备预览按位置和等级识别，保留不相干的自定义名称。
    const pos = Number(item.pos);
    const level = Number(item.starLevel);
    const group = item.posGroup;
    if (POS_GROUP_LABEL[group] && Number.isInteger(level) && level >= 1 && level <= 22 &&
        Number.isInteger(pos) && pos >= 1 && pos <= 6) {
      item.pic = equipIconPic(pos, group, level);
      item.name = equipmentName(group, pos, level, item.pic);
      item.intro2 = item.equipIntro = buildEquipIntro(group, item.name, level, item).equipIntro;
    }
  }
  return item;
}

// 客户端加载: string.format("items/equip_%s.png", pic) → pic 只填数字部分
let _equipIdCounter = 140000;
for (let star = 1; star <= 22; star++) {
  for (const posGroup of ['fw', 'df', 'gk']) {
    for (let pos = 1; pos <= 6; pos++) {
      const id = ++_equipIdCounter;
      const q = Math.min(6, Math.max(1, Math.ceil(star / 4))); // 星级→品质: 1-4→1, 5-8→2, 9-12→3, 13-16→4, 17-20→5, 21-22→6
      // 2026-10-31 装备属性改按 progression-config.EQUIP_STAR_BAND（用户口径）：
      //   单条词条 1 星 ~8-12（十几）→ 22 星 700-1000（几百甚至上千）；
      //   体力 = 10 × 词条（与球员 hp=10×属性 同口径）；部位加成 3 项 ×1.3。
      // 强化时这些数值会被并进球员基础属性（squad.js member@increaseStar），
      // 所以「每级强化加成」的量级就等于装备属性本身。
      const _eqV = PC.equipStatAt(star);
      const baseStats = { hp: _eqV * 10, att: _eqV, def: _eqV, keep: _eqV, pass: _eqV, kick: _eqV, intercept: _eqV, endure: _eqV, resist: _eqV };
      const boost = equipPositions[pos].attrs || [];
      boost.forEach(a => { if (baseStats[a] !== undefined) baseStats[a] = Math.round(baseStats[a] * 1.3); });
      const pic = equipIconPic(pos, posGroup, star);
      const name = equipmentName(posGroup, pos, star, pic);
      const { intro, equipIntro } = buildEquipIntro(posGroup, name, star, baseStats);
      allEquipDefs.push({
        id, name, pic,
        type: 5, quality: q, pos, posGroup, starLevel: star, state: 0,
        att: baseStats.att, def: baseStats.def, hp: baseStats.hp, keep: baseStats.keep,
        pass: baseStats.pass, shoot: baseStats.kick, intercept: baseStats.intercept,
        endure: baseStats.endure, resist: baseStats.resist, kick: baseStats.kick,
        num: 1, maxNum: 1, pieceNum: 0, combineByPiece: false, userlv: Math.max(1, star),
        intro, equipIntro,
        // intro2 = 长按 Tips 的描述框字段（894db383:254 updateShowEquip 读 data.intro2），
        // 服务端此前从不下发 →「描述为空/只剩加成字样」（2026-10-31 问题2）
        intro2: equipIntro,
        dropSource: [], combineSource: [],
        equipPicList: null, breakStar: 0,
      });
    }
  }
}

// 新手教程装备（120101 / 120102）
// 依据：客户端主线目标表 decompiled_2/185e05b6…:33-45 写死
//   ["5"] = { memberId = 6420003, itemId = 120101, condition = "wearEquip" }
//   ["6"] = { memberId = 6420003, itemId = 120102, condition = "wearEquip" }
// 这两件是「青训C罗」的教程装备，原始服务端数据不可得；数值先按同档 Q1 1 星装备
// （hp8/att4/def4/keep3/pass3/kick3/intercept3/endure3/resist3）重建，标 TODO_VERIFY。
allEquipDefs.push(
  {
    id: 120101, name: '新手球鞋', pic: '110001',
    type: 5, quality: 1, pos: 1, posGroup: 'fw', starLevel: 1, state: 0,
    att: 10, def: 10, hp: 100, keep: 10, pass: 13, shoot: 13, kick: 13,
    intercept: 10, endure: 10, resist: 10, num: 1, maxNum: 1,
    userlv: 1, intro: '体力+100;传球+13;射门+13;进攻+10;防守+10;守门+10;拦截+10;耐力+10;对抗+10',
    equipIntro: '前场球员的基础装备·球鞋（教程用），提升射门、传球、体力',
    intro2: '前场球员的基础装备·球鞋（教程用），提升射门、传球、体力', dropSource: [], combineSource: [],
    equipPicList: null, breakStar: 0,
  },
  {
    id: 120102, name: '新手球衣', pic: '110002',
    type: 5, quality: 1, pos: 2, posGroup: 'fw', starLevel: 1, state: 0,
    att: 13, def: 10, hp: 130, keep: 10, pass: 10, shoot: 10, kick: 10,
    intercept: 10, endure: 10, resist: 13, num: 1, maxNum: 1,
    userlv: 1, intro: '体力+130;进攻+13;对抗+13;防守+10;守门+10;传球+10;射门+10;拦截+10;耐力+10',
    equipIntro: '前场球员的基础装备·球衣（教程用），提升体力、进攻、对抗',
    intro2: '前场球员的基础装备·球衣（教程用），提升体力、进攻、对抗', dropSource: [], combineSource: [],
    equipPicList: null, breakStar: 0,
  }
);

// 从 players.legendEquips 数组构建指定球员的战斗 equipSkills（对齐客户端 Player:addEquipSkill 与 48f94bda:201）
function buildEquipSkillsFromLegendEquips(memberId, legendEquips, legacySlots = false) {
  const mid = Number(memberId) || 0;
  if (!mid || !Array.isArray(legendEquips) || legendEquips.length === 0) return [];
  const out = [];
  for (let i = 0; i < legendEquips.length; i++) {
    const le = legendEquips[i];
    if (!le || Number(le.memberId) !== mid) continue;
    const { validLegendItem, validLegendAction } = require('./legend-equipment');
    // 允许直接构造独立的动作描述。实际穿戴必须有商品号，且同一格不能归两件物品。
    if (le.id == null && le.pos == null) {
      if (!validLegendAction(le)) continue;
    } else {
      if (!validLegendItem(le) || (!legacySlots && ![1, 2].includes(require('./equipment-inventory').integer(le.pos)))) continue;
      if (legendEquips.some((other, j) => j !== i && Number(other?.memberId) === mid &&
          (Number(other.pos) === Number(le.pos) || Number(other.id) === Number(le.id)))) continue;
    }
    const cfg = require('./magic-grades').skillFor(le,EQUIP_SKILLS[le.action]);
    if (!cfg) continue;
    out.push({
      id: Number(le.id) || (i + 1),
      name: cfg.name || le.name || '',
      quality: le.quality || 6,
      action: le.action,
      pic: cfg.pic || le.pic || '',
      mutex: '',
      effect: cfg.effect || '',
    });
  }
  return out;
}

// ============================================================
// 装备碎片定义与工具函数（docs/装备碎片系统设计_2026-10-31.md）
// ------------------------------------------------------------
// 契约（decompiled_1apk/hash）：
//   · Equip.updateData（a379e73e:65-70）：下发 combine=[{num,maxNum}] 自动进碎片模式
//   · Equip_getEquipPiece（20b5d989:693-730）：客户端按目标装备 pic + quality 自动画碎片底框
//   · Equip_state（4e4b2ce3:184-190）：3=canCombine（出「合成」按钮），4=noEquipNeedCombine
//   · handleCombine（89fe608c:2195 → cc2d4c20:580）：updateEquipById(data.id, data) 按槽位 id 匹配
// ============================================================
// TODO_VERIFY: 原服各品质合成所需碎片数量无素材，按品质 1..6 设为 10/15/20/25/30/40
const EQUIP_PIECE_MAX_NUM = { 1: 10, 2: 15, 3: 20, 4: 25, 5: 30, 6: 40 };

const equipPieces = [];
const equipPieceById = {};
const equipPieceByTargetId = {};
const _equipDefByIdMap = {};
for (const eq of allEquipDefs) _equipDefByIdMap[eq.id] = eq;

(function loadEquipPieceDefs() {
  const piecePath = path.join(__dirname, 'data', 'equip_pieces.data.json');
  let loaded = null;
  try {
    if (fs.existsSync(piecePath)) {
      const lines = fs.readFileSync(piecePath, 'utf8').trim().split('\n').filter(Boolean);
      loaded = lines.map(l => JSON.parse(l));
    }
  } catch (e) {
    loaded = null;
  }
  const source = Array.isArray(loaded) && loaded.length > 0
    ? loaded
    : allEquipDefs
        .filter(eq => Number(eq.id) >= 140001 && Number(eq.id) < 200000)
        .map(eq => ({
          id: 900000 + (Number(eq.id) - 140000),
          targetId: Number(eq.id),
          pos: eq.pos,
          posGroup: eq.posGroup,
          quality: eq.quality,
          starLevel: eq.starLevel,
          maxNum: EQUIP_PIECE_MAX_NUM[eq.quality] || 10,
          pic: eq.pic,
          name: eq.name + '·碎片',
        }));
  for (const row of source) {
    const targetDef = _equipDefByIdMap[row.targetId];
    const rec = {
      id: Number(row.id),
      targetId: Number(row.targetId),
      pos: row.pos || (targetDef ? targetDef.pos : 1),
      posGroup: row.posGroup || (targetDef ? targetDef.posGroup : 'fw'),
      quality: row.quality || (targetDef ? targetDef.quality : 1),
      starLevel: row.starLevel || (targetDef ? targetDef.starLevel : 1),
      maxNum: Number(row.maxNum) || EQUIP_PIECE_MAX_NUM[row.quality || 1] || 10,
      pic: (targetDef && targetDef.pic) || row.pic || '110001',
      name: (targetDef ? (targetDef.name + '·碎片') : (row.name || '装备·碎片')),
    };
    equipPieces.push(rec);
    equipPieceById[rec.id] = rec;
    equipPieceByTargetId[rec.targetId] = rec;
  }
})();

function isEquipPieceEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  // 神奇/传奇装备(type=37, 940xxx) 与突破道具(type=36, 130xxx) 绝不是普通装备碎片
  if (Number(entry.type) === 37 || Number(entry.type) === 36) return false;
  const id = Number(entry.id) || 0;
  return !!(entry.combineByPiece || entry.isPiece || (id >= 900001 && id < 910000) || equipPieceById[id]);
}

function getEquipPieceDef(idOrTargetId) {
  const n = Number(idOrTargetId) || 0;
  return equipPieceById[n] || equipPieceByTargetId[n] || null;
}

function buildPieceBagItem(pieceDef, pieceNum) {
  if (!pieceDef) return null;
  const targetDef = _equipDefByIdMap[pieceDef.targetId] || null;
  const cur = Math.max(0, Number(pieceNum) || 0);
  const maxNum = Number(pieceDef.maxNum) || (targetDef ? (EQUIP_PIECE_MAX_NUM[targetDef.quality] || 10) : 10);
  const dropSrc = (targetDef && targetDef.dropSource) ? targetDef.dropSource : [];
  return {
    id: pieceDef.id,
    targetId: pieceDef.targetId,
    type: 5,
    dropType: 26,
    combineByPiece: true,
    isPiece: true,
    pos: pieceDef.pos,
    posGroup: pieceDef.posGroup,
    quality: pieceDef.quality,
    starLevel: pieceDef.starLevel,
    pic: targetDef ? targetDef.pic : pieceDef.pic,
    name: targetDef ? (targetDef.name + '·碎片') : pieceDef.name,
    pieceNum: cur,
    num: cur,
    maxNum,
    combine: [{ num: cur, maxNum }],
    state: cur >= maxNum ? 3 : 4,
    att: targetDef ? targetDef.att : 0,
    def: targetDef ? targetDef.def : 0,
    hp: targetDef ? targetDef.hp : 0,
    keep: targetDef ? targetDef.keep : 0,
    pass: targetDef ? targetDef.pass : 0,
    kick: targetDef ? targetDef.kick : 0,
    shoot: targetDef ? (targetDef.shoot || targetDef.kick) : 0,
    intercept: targetDef ? targetDef.intercept : 0,
    endure: targetDef ? targetDef.endure : 0,
    resist: targetDef ? targetDef.resist : 0,
    intro: targetDef ? targetDef.intro : '',
    equipIntro: targetDef ? targetDef.equipIntro : '',
    intro2: targetDef ? (targetDef.intro2 || targetDef.equipIntro) : '',
    useLevel: targetDef ? (targetDef.userlv || 1) : 1,
    dropSource: dropSrc,
    source: dropSrc,
  };
}

// 只读原始行。旧档可只有一个数量字段；两项都有时须一致，不能让旧行自订合成门槛。
function pieceInteger(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : -1;
}

function equipPieceCount(entry, key) {
  const def = equipPieceById[key];
  if (!def || !entry || typeof entry !== 'object' || Array.isArray(entry) ||
      pieceInteger(entry.id) !== def.id || (entry.type !== undefined && pieceInteger(entry.type) !== 5) ||
      (entry.targetId !== undefined && pieceInteger(entry.targetId) !== def.targetId) ||
      (entry.maxNum !== undefined && pieceInteger(entry.maxNum) !== def.maxNum)) return -1;
  const n = pieceInteger(entry.pieceNum === undefined ? entry.num : entry.pieceNum);
  return entry.num !== undefined && pieceInteger(entry.num) !== n ? -1 : n;
}

function addEquipPieceToBag(bag, targetOrPieceId, delta) {
  if (!bag || typeof bag !== 'object' || Array.isArray(bag)) return null;
  const pDef = getEquipPieceDef(targetOrPieceId);
  if (!pDef) return null;
  const add = pieceInteger(delta);
  const prevNum = Object.hasOwn(bag, pDef.id) ? equipPieceCount(bag[pDef.id], pDef.id) : 0;
  if (prevNum < 0 || add < 1 || !Number.isSafeInteger(prevNum + add)) return null;
  const item = buildPieceBagItem(pDef, prevNum + add);
  bag[pDef.id] = item;
  return item;
}

function findBestPieceForSlot(bag, pos, posGroup) {
  if (!bag || typeof bag !== 'object') return null;
  let best = null;
  let bestScore = -1;
  for (const [key, eq] of Object.entries(bag)) {
    const pieceNum = equipPieceCount(eq, key);
    if (pieceNum <= 0) continue;
    const pDef = equipPieceById[key];
    if (pDef.pos !== pos || (posGroup && pDef.posGroup !== posGroup)) continue;
    const maxNum = pDef.maxNum;
    const craftable = pieceNum >= maxNum ? 1 : 0;
    const ratio = maxNum > 0 ? Math.min(1, pieceNum / maxNum) : 0;
    const star = pDef.starLevel;
    const score = craftable * 10000 + ratio * 1000 + star;
    if (score > bestScore) {
      bestScore = score;
      best = { entry: eq, def: pDef, pieceNum, maxNum, craftable: !!craftable };
    }
  }
  return best;
}

// 未穿且无可用整件时，列表和详情都按真实强化等级的下一档取目标。
// 低档旧片仍可合成。已有整件、已穿槽和突破不经过这里。
function nextEquipSlot(bag, pos, group, target) {
  const def = allEquipDefs.find(e => equipPieceByTargetId[e.id] && e.pos === pos &&
    e.posGroup === group && e.starLevel === target);
  const piece = def && equipPieceByTargetId[def.id];
  const available = piece && equipPieceCount(bag?.[piece.id], piece.id) > 0;
  if (available) return buildEquipPieceSlot({ [piece.id]: bag[piece.id] }, pos, group);
  const dropSource = def?.dropSource || [];
  const slot = {
    id: def?.id || 0, name: def?.name || '', pic: def?.pic || '320001', type: 5, pos, posGroup: group || '',
    quality: def?.quality || 0, starLevel: def?.starLevel || 0, useLevel: def?.userlv || 1, state: 0,
    att: 0, def: 0, hp: 0, keep: 0, pass: 0, shoot: 0, intercept: 0, endure: 0, resist: 0, kick: 0, num: 0,
    intro: def?.intro || '', equipIntro: def?.equipIntro || '', intro2: def?.intro2 || def?.equipIntro || '',
    dropSource, source: dropSource,
  };
  if (piece && target >= 4) Object.assign(slot, {
    isPiece: true, combineByPiece: true, pieceId: piece.id, targetId: def.id,
    pieceNum: 0, maxNum: piece.maxNum, combine: [{ num: 0, maxNum: piece.maxNum }],
  });
  return slot;
}

// 89fe608c:2227–2236，type=7 直接跳天梯。原包仅在 open 严格等于 false 时提示未开放。
// 按整份回包读取一次参赛资格，不能用跨服排位共用的 150 级菜单开关代替。
async function applyBreakSources(userId, player, slots) {
  const missing = slots.filter(s => s?.type === 5 && s.id === 0 && s.state === 0 &&
    s.pos === 1 && s.starLevel === 0 && s.dropSource?.[0]?.type === 7);
  if (!missing.length) return;
  const team = player ?? (await db_get('players', { userId }))[0];
  const open = await require('./handlers/pvp').ladderOpen(userId, team);
  for (const slot of missing) slot.dropSource = slot.source = [{ ...slot.dropSource[0], open }];
}

// 原包按 open 布尔值启用跳转，star>0 直入单关，未过关先看章节。
// 只改回包中新建的槽位，绝不把玩家进度写进共享模板或背包。
async function applyEquipSources(userId, player, slots) {
  await applyBreakSources(userId, player, slots);
  const targets = slots.filter(s => s?.type === 5 && s.dropSource?.length && s.dropSource[0]?.type !== 7);
  if (!targets.length) return;
  const { personalGate, stageCleared, stageLevelError } = require('./energy');
  const progress = await db_get('instance_progress', { userId });
  const completed = new Map(progress.filter(stageCleared).map(r => [r.armyId, Number(r.star) || 1]));
  const entries = new Map();
  for (const slot of targets) {
    const sources = [];
    for (const source of slot.dropSource) {
      if (source.type !== 5 || !source.armyId) { sources.push(source); continue; }
      const key = source.armyId + ':' + (source.choice || 0);
      if (!entries.has(key)) {
        const gate = await personalGate(userId, player, source, progress);
        entries.set(key, { ...source, open: !stageLevelError(player, gate),
          openCondition: gate.openLv, star: completed.get(source.armyId) || 0 });
      }
      sources.push(entries.get(key));
    }
    slot.dropSource = slot.source = sources;
  }
}

// 为球员空装备槽构建碎片展示对象：
// 关键：id 用目标装备 id（140xxx），以便 PlayerDetail.handleCombine（89fe608c:2195 →
// updateEquipById(data.id, data)）合成后原地把槽位刷成 state=2（canEquip）并支持直接穿戴，
// 同时对齐 926e6dd8:190 selectedEquipId 集齐提示；pieceId 保留 900xxx 供追踪。
function buildEquipPieceSlot(bag, pos, posGroup) {
  const hit = findBestPieceForSlot(bag, pos, posGroup);
  if (!hit) return null;
  const targetId = (hit.def && hit.def.targetId) || hit.entry.targetId || hit.entry.id;
  const targetDef = _equipDefByIdMap[targetId] || null;
  const dropSrc = (targetDef && targetDef.dropSource && targetDef.dropSource.length > 0)
    ? targetDef.dropSource
    : ((hit.entry.dropSource && hit.entry.dropSource.length > 0) ? hit.entry.dropSource : []);
  const pieceNum = hit.pieceNum;
  const maxNum = hit.maxNum;
  return {
    id: targetDef ? targetDef.id : targetId,
    pieceId: hit.def.id,
    targetId: targetDef ? targetDef.id : targetId,
    name: targetDef ? targetDef.name : (hit.entry.name || ''),
    pic: targetDef ? targetDef.pic : (hit.entry.pic || '110001'),
    quality: targetDef ? targetDef.quality : (hit.entry.quality || 1),
    type: 5,
    pos,
    posGroup: targetDef ? targetDef.posGroup : (hit.entry.posGroup || posGroup || ''),
    starLevel: targetDef ? targetDef.starLevel : (hit.entry.starLevel || 1),
    state: hit.craftable ? 3 : 4,
    combineByPiece: true,
    isPiece: true,
    pieceNum,
    maxNum,
    combine: [{ num: pieceNum, maxNum }],
    num: pieceNum,
    att: targetDef ? targetDef.att : (hit.entry.att || 0),
    def: targetDef ? targetDef.def : (hit.entry.def || 0),
    hp: targetDef ? targetDef.hp : (hit.entry.hp || 0),
    keep: targetDef ? targetDef.keep : (hit.entry.keep || 0),
    pass: targetDef ? targetDef.pass : (hit.entry.pass || 0),
    shoot: targetDef ? (targetDef.shoot || targetDef.kick) : (hit.entry.shoot || hit.entry.kick || 0),
    intercept: targetDef ? targetDef.intercept : (hit.entry.intercept || 0),
    endure: targetDef ? targetDef.endure : (hit.entry.endure || 0),
    resist: targetDef ? targetDef.resist : (hit.entry.resist || 0),
    kick: targetDef ? targetDef.kick : (hit.entry.kick || 0),
    intro: targetDef ? targetDef.intro : (hit.entry.intro || ''),
    equipIntro: targetDef ? targetDef.equipIntro : (hit.entry.equipIntro || ''),
    intro2: targetDef ? (targetDef.intro2 || targetDef.equipIntro) : (hit.entry.intro2 || hit.entry.equipIntro || ''),
    useLevel: targetDef ? (targetDef.userlv || 1) : (hit.entry.userlv || 1),
    dropSource: dropSrc,
    source: dropSrc,
  };
}

// 突破装备定义
const BREAKTHROUGH_EQUIPS = [
  // 白→绿 (Q1→Q2)
  { id:130001, name:"绿色突破·战靴",  quality:1, posGroup:"fw",  pic:"130001", fromQ:1, toQ:2, intro:"前场球员白色品质突破道具", type:36, breakStar:1, dropSource:[] },
  { id:130002, name:"绿色突破·护板",  quality:1, posGroup:"df",  pic:"130002", fromQ:1, toQ:2, intro:"后场球员白色品质突破道具", type:36, breakStar:1, dropSource:[] },
  { id:130003, name:"绿色突破·手套",  quality:1, posGroup:"gk",  pic:"130003", fromQ:1, toQ:2, intro:"门将白色品质突破道具", type:36, breakStar:1, dropSource:[] },
  // 绿→蓝 (Q2→Q3)
  { id:130004, name:"蓝色突破·徽章",  quality:2, posGroup:"fw",  pic:"130004", fromQ:2, toQ:3, intro:"前场球员绿色品质突破道具", type:36, breakStar:1, dropSource:[] },
  { id:130005, name:"蓝色突破·奖牌",  quality:2, posGroup:"df",  pic:"130005", fromQ:2, toQ:3, intro:"后场球员绿色品质突破道具", type:36, breakStar:1, dropSource:[] },
  { id:130006, name:"蓝色突破·护腕",  quality:2, posGroup:"gk",  pic:"130006", fromQ:2, toQ:3, intro:"门将绿色品质突破道具", type:36, breakStar:1, dropSource:[] },
  // 蓝→紫 (Q3→Q4)
  { id:130007, name:"紫色突破·之心",  quality:3, posGroup:"fw",  pic:"130007", fromQ:3, toQ:4, intro:"前场球员蓝色品质突破道具", type:36, breakStar:2, dropSource:[] },
  { id:130008, name:"紫色突破·盾牌",  quality:3, posGroup:"df",  pic:"130008", fromQ:3, toQ:4, intro:"后场球员蓝色品质突破道具", type:36, breakStar:2, dropSource:[] },
  { id:130009, name:"紫色突破·头盔",  quality:3, posGroup:"gk",  pic:"130009", fromQ:3, toQ:4, intro:"门将蓝色品质突破道具", type:36, breakStar:2, dropSource:[] },
  // 紫→红 (Q4→Q5)
  { id:130010, name:"红色突破·皇冠",  quality:4, posGroup:"fw",  pic:"130010", fromQ:4, toQ:5, intro:"前场球员紫色品质突破道具", type:36, breakStar:2, dropSource:[] },
  { id:130011, name:"红色突破·勋章",  quality:4, posGroup:"df",  pic:"130011", fromQ:4, toQ:5, intro:"后场球员紫色品质突破道具", type:36, breakStar:2, dropSource:[] },
  { id:130012, name:"红色突破·圣物",  quality:4, posGroup:"gk",  pic:"130012", fromQ:4, toQ:5, intro:"门将紫色品质突破道具", type:36, breakStar:2, dropSource:[] },
  // 红→金 (Q5→Q6)
  { id:130013, name:"金色突破·传奇靴",quality:5, posGroup:"fw",  pic:"130013", fromQ:5, toQ:6, intro:"前场球员红色品质突破道具", type:36, breakStar:2, dropSource:[] },
  { id:130014, name:"金色突破·传奇盾",quality:5, posGroup:"df",  pic:"130014", fromQ:5, toQ:6, intro:"后场球员红色品质突破道具", type:36, breakStar:2, dropSource:[] },
  { id:130015, name:"金色突破·传奇冠",quality:5, posGroup:"gk",  pic:"130015", fromQ:5, toQ:6, intro:"门将红色品质突破道具", type:36, breakStar:2, dropSource:[] },
  // 本地二星配方。仅真实 +19 按位置使用，不与一星或红卡共池。
  ...['fw','df','gk'].map((posGroup, i) => {
    const line = ['前场','后场','门将'][i];
    return { id:130016+i, name:line+'二星徽章', quality:6, posGroup, pic:String(130016+i),
      fromQ:6, toQ:6, intro:line+'球员 +19 升二星，成功消耗1枚。用二星券时不消耗徽章',
      type:36, breakStar:2, dropSource:[] };
  }),
];

// gg_468 / ima 114：橙色以下升品不分位置，橙色 +16 仍按位置。
// 旧库按三组存放，不迁移编号。原组优先，缺少时只有一个可确认的同档编号才能代扣。
// Q5 与橙色第一星复用同一档，不能只按 fromQ 判断是否通用。
function resolveBreakMaterial(bag, quality, breakStar, group) {
  const { breakMaterialCount } = require('./equipment-inventory');
  const shared = quality < 6;
  const fromQ = shared ? Number(quality) : 5 + Number(breakStar);
  const defs = BREAKTHROUGH_EQUIPS.filter(e => e.fromQ === fromQ && (shared || e.posGroup === group));
  const preferred = defs.find(e => e.posGroup === group);
  if (!preferred) return { ready: false };
  const owned = [];
  let issue;
  for (const def of defs) {
    const n = breakMaterialCount(bag, def);
    if (n < 0) issue = '突破材料库存异常，请核对后重试';
    if (n > 0) owned.push(def);
  }
  let def = preferred;
  if (!issue && !owned.includes(preferred)) {
    if (owned.length === 1) def = owned[0];
    else if (owned.length > 1) {
      issue = '同档有多种替代材料，点首格选择一种再确认升品';
      def = { ...def, choices: owned.map(item => ({
        id:item.id, name:item.name, pic:BREAK_SLOT_PIC[item.id], num:breakMaterialCount(bag, item)
      })) };
    }
  }
  const ready = !issue && owned.length > 0;
  if (shared) {
    const sources = defs.flatMap(item => item.dropSource || []);
    const intro = issue || '橙色以下同档升品材料通用，优先消耗原位置材料';
    def = { ...def, intro, dropSource: sources };
  }
  return { def, ready, issue };
}

// 满级球员装备栏的「突破装备框」（2026-11-01 用户「满级后应该是突破装备的装备框，
// 不是私教的装备框」）：满级后普通装备槽失去意义，改显示**突破所需材料**本身——
// 拥有则整框亮出（state=1 显示图标+名字），没有则显示「获取」框（state=0，
// 点击进获取途径）。槽位渲染只吃 items/equip_<pic>.png（89fe608c:3005、
// 70da4d29:305），突破道具自身编号 1300xx 不在 496 张真实图内 → 用 23 张
// 神奇装备图里主题相近的做展示图（TODO_VERIFY 原版展示图不可得）。
const BREAK_SLOT_PIC = {
  130001: '801', 130002: '1501', 130003: '501',      // 绿色：战靴/护板/手套
  130004: '1801', 130005: '2301', 130006: '2001',    // 蓝色：徽章/奖牌/护腕
  130007: '1201', 130008: '1401', 130009: '2101',    // 紫色：之心/盾牌/头盔
  130010: '401', 130011: '601', 130012: '101',       // 红色：皇冠/勋章/圣物
  130016: '7622005', 130017: '7612005', 130018: '7602005', // 二星位置展示借用同组现有图
  130013: '1301', 130014: '2001', 130015: '701',     // 金色：传奇靴/盾/冠
};
// 图511 仍显示本品质的普通格数。只把已知材料放到第一格，其余是空位，不生成配方。
function breakDisplaySlots(be, hasItem, quality, failed = 0) {
  const first = buildBreakSlot(be, hasItem);
  if (!first) return [];
  if (be.choices) {
    first.source[0].attempt = Number(failed) + 1;
    first.source[0].loseWorn = process.env.BREAK_LOSE_EQUIP !== '0';
  }
  const slots = [first];
  for (let i = 2; i <= QUALITY_EQUIP_SLOTS[quality]; i++) {
    slots.push({ ...first, pos:i, state:0, id:0, num:0, name:'', pic:'', intro:'', equipIntro:'', intro2:'',
      dropSource:[], source:[] });
  }
  return slots;
}

function buildBreakSlot(be, hasItem) {
  if (!be) return null;
  // a379e73e:61 从 source 取值。只有缺件首格可跳天梯，资格在异步回包时核对。
  const sources = hasItem ? [] : [{ type: 7, open: false, ...(be.choices ? {choices:be.choices} : {}) }];
  const intro = (be.intro || '') + (hasItem ? '' : '。天梯宝箱有机会开出突破材料');
  return {
    id: hasItem ? be.id : 0, name: be.name || '', pic: BREAK_SLOT_PIC[be.id] || '2301',
    quality: be.quality || 1, type: 5, pos: 1, posGroup: be.posGroup || '', starLevel: 0,
    state: hasItem ? 1 : 0,
    att: 0, def: 0, hp: 0, keep: 0, pass: 0, shoot: 0, intercept: 0, endure: 0, resist: 0, kick: 0,
    num: hasItem ? 1 : 0,
    intro, equipIntro: intro, intro2: intro,
    useLevel: 1,
    dropSource: sources, source: sources,
  };
}

const POSGROUP_LINE = { fw:[3,4], df:[1,2], gk:[0] };

// 计算每个装备的 dropSource（哪些关卡掉落该装备）
// 客户端 Equip.updateData 读 slot1.source → dropSource
// 客户端 dropSource 面板期望字段：armyName, powerName, powerPic, armyPic, open, powerId, armyId
const CHAPTERS = { 1:{name:"红色征程",pic:"china"},2:{name:"名将远征",pic:"asia"},3:{name:"初步发展",pic:"europe"},4:{name:"星月北欧",pic:"laliga"},5:{name:"征战南美",pic:"america"},6:{name:"冲向欧洲",pic:"europe2"},7:{name:"白雪世界杯",pic:"worldcup"},8:{name:"欧洲冠军杯",pic:"champions"},9:{name:"银河战舰",pic:"galaxy"},10:{name:"王朝崛起",pic:"dynasty"},11:{name:"传奇之路",pic:"legend"},12:{name:"巅峰对决",pic:"summit"},13:{name:"世界之巅",pic:"worldtop"},14:{name:"宇宙杯",pic:"universe"},15:{name:"全明星挑战",pic:"allstar"},16:{name:"永恒传说",pic:"eternal"},
  // 17-39：2026-10-28 按贴吧表扩章时新增，章节名无原始依据（TODO_VERIFY），先用「第N章」占位
  17:{name:"第17章",pic:"worldtop"},18:{name:"第18章",pic:"worldtop"},19:{name:"第19章",pic:"worldtop"},20:{name:"第20章",pic:"worldtop"},21:{name:"第21章",pic:"worldtop"},22:{name:"第22章",pic:"worldtop"},23:{name:"第23章",pic:"universe"},24:{name:"第24章",pic:"universe"},25:{name:"第25章",pic:"universe"},26:{name:"第26章",pic:"universe"},27:{name:"第27章",pic:"universe"},28:{name:"第28章",pic:"universe"},29:{name:"第29章",pic:"allstar"},30:{name:"第30章",pic:"allstar"},31:{name:"第31章",pic:"allstar"},32:{name:"第32章",pic:"allstar"},33:{name:"第33章",pic:"allstar"},34:{name:"第34章",pic:"allstar"},35:{name:"第35章",pic:"eternal"},36:{name:"第36章",pic:"eternal"},37:{name:"第37章",pic:"eternal"},38:{name:"第38章",pic:"eternal"},39:{name:"第39章",pic:"eternal"} };
try {
  const { stageBadgeToken } = require('./badges');
  const stagesPath = path.join(__dirname, 'data', 'instance_stages.data.json');
  const stagesData = fs.readFileSync(stagesPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const { personalGearSources } = require('./equip-stage-map');
  const stagesById = new Map(stagesData.map(stage => [stage.armyId, stage]));
  for (const eq of allEquipDefs) {
    if (!equipPieceByTargetId[eq.id]) continue;
    const sources = personalGearSources(eq.id);
    // 主材料来源优先，另一副材料的 choice 由缺件跳转带到预览。
    const rank = source => Number(stagesById.get(source.armyId).drop.find(d => d.type === 5)?.id !== eq.id);
    for (const {armyId,choice} of [...sources].sort((a,b)=>rank(a)-rank(b) || a.armyId-b.armyId)) {
      const stage = stagesById.get(armyId);
      const ch = CHAPTERS[stage.powerId];
      eq.dropSource.push({
        choice, powerId: stage.powerId, armyId, armyName: stage.stageName, powerName: ch.name,
        powerPic: ch.pic, armyPic: stageBadgeToken(stage.powerId, armyId),
        open: true, type: 5, star: 0, openCondition: stage.openLv || 1, openLv: stage.openLv || 1,
      });
    }
  }
  // 与贴吧实证表（+5~+13，见 equip-stage-map.js）比对：只告警，不改任何玩法数值
  try {
    const stageMap = require('./equip-stage-map');
    const vr = stageMap.verifyStages(stagesData);
    if (vr.mismatchChapters.length) {
      const brief = vr.mismatchChapters.slice(0, 6).map(x => `Ch${x.chapter} 期望+${x.expected} 实为+${x.actual.join('/')}`);
      console.warn(`[EQUIP-MAP] ${vr.mismatchChapters.length} 章与贴吧对照表不一致：${brief.join('；')}${vr.mismatchChapters.length > 6 ? ' …' : ''}`);
    }
  } catch (e) { /* 校验失败不影响启动 */ }
} catch(e) { /* ignore if stages file not available */ }

// ============================================================
// 排位赛 AI 对手球员生成 — 与 arena.js buildAIOpponentTeam 逻辑一致
// ============================================================
let _arenaAllPlayers = null;
function _loadArenaPlayers() {
  if (_arenaAllPlayers) return _arenaAllPlayers;
  _arenaAllPlayers = [];
  try {
    const ndjsonPath = path.join(__dirname, 'data', 'members_db.data.json');
    const ndjson = fs.readFileSync(ndjsonPath, 'utf8');
    ndjson.trim().split('\n').filter(Boolean).forEach(function(line) {
      _arenaAllPlayers.push(JSON.parse(line));
    });
  } catch (e) { /* 加载失败静默 */ }
  return _arenaAllPlayers;
}
function _playersByLine() {
  const all = _loadArenaPlayers();
  const byLine = { 0: [], 1: [], 2: [], 3: [] };
  all.forEach(function(p) {
    const t = p.type || 0;
    const l = t === 0 ? 0 : t === 1 ? 1 : t === 2 ? 2 : 3;
    byLine[l].push(p);
  });
  return byLine;
}
function _mulberry32(seed) {
  return function() {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function _hashStr(str) {
  var h = 0;
  for (var i = 0; i < str.length; i++) { h = ((h << 5) - h) + str.charCodeAt(i) | 0; }
  return h;
}
function _calcArenaOpponentStats(baseHp, line) {
  const pct = { 0: { hp:1, att:0.45, kick:0.45, pass:0.45, def:0.70, keep:0.90, intercept:0.70, resist:0.45 },
                1: { hp:1, att:0.45, kick:0.45, pass:0.45, def:0.85, keep:0.60, intercept:0.90, resist:0.55 },
                2: { hp:1, att:0.55, kick:0.55, pass:0.65, def:0.75, keep:0.50, intercept:0.85, resist:0.60 },
                3: { hp:1, att:0.80, kick:0.90, pass:0.85, def:0.45, keep:0,    intercept:0.50, resist:0.65 } };
  const lp = pct[line] || pct[2];
  return {
    hp: Math.round(baseHp * lp.hp),
    att: Math.round(baseHp * lp.att),
    def: Math.round(baseHp * lp.def),
    keep: Math.round(baseHp * lp.keep),
    kick: Math.round(baseHp * lp.kick),
    intercept: Math.round(baseHp * lp.intercept),
    pass: Math.round(baseHp * lp.pass),
    resist: Math.round(baseHp * lp.resist),
  };
}
function buildArenaOpponentPlayers(oppQuality, rank, opponentId) {
  const lineNeeds = [1, 4, 3, 3];
  const members = [];
  let memberIdCounter = 800000;
  const rankNorm = (1000 - (rank || 500)) / 999;
  const baseHp = Math.round(500 + rankNorm * rankNorm * 14500);
  const rng = _mulberry32(_hashStr(opponentId || ('bot_' + rank)));
  const poolByLine = _playersByLine();
  for (let line = 0; line < 4; line++) {
    const pool = poolByLine[line];
    if (!pool || pool.length === 0) {
      for (let j = 0; j < lineNeeds[line]; j++) {
        memberIdCounter++;
        const stats = _calcArenaOpponentStats(baseHp, line);
        members.push({
          memberId: memberIdCounter,
          name: '对手' + memberIdCounter,
          quality: oppQuality, star: 0, line: line, x: 17,
          num: memberIdCounter % 99 + 1,
          posName: ['GK', 'CB', 'CM', 'ST'][line] || 'MF',
          hp: stats.hp, att: stats.att, def: stats.def, keep: stats.keep,
          kick: stats.kick, intercept: stats.intercept, endure: 0,
          pass: stats.pass, resist: stats.resist,
        });
      }
      continue;
    }
    const shuffled = pool.slice();
    for (let k = shuffled.length - 1; k > 0; k--) {
      const r = Math.floor(rng() * (k + 1));
      const tmp = shuffled[k]; shuffled[k] = shuffled[r]; shuffled[r] = tmp;
    }
    for (let j = 0; j < lineNeeds[line]; j++) {
      const src = shuffled[j % shuffled.length];
      memberIdCounter++;
      const stats = _calcArenaOpponentStats(baseHp, line);
      members.push({
        memberId: src.memberId,
        name: src.name || '对手' + memberIdCounter,
        quality: oppQuality, star: 0, line: line, x: 17,
        num: (members.length + 1),
        posName: src.position || ['GK', 'CB', 'CM', 'ST'][line] || 'MF',
        pic: src.pic, foot: src.foot || 'R', height: src.height || 175,
        worthLv: oppQuality, speed: src.speed || 100,
        hp: stats.hp, att: stats.att, def: stats.def, keep: stats.keep,
        kick: stats.kick, intercept: stats.intercept, endure: 0,
        pass: stats.pass, resist: stats.resist,
      });
    }
  }
  return members;
}

// ------------------------------------------------------------
// 球队等级（经验 → 等级）
//   客户端顶栏显示「LV.x」，数据来自 player@getPlayerInfo 的 playerLv/exp/nextLvExp
//   （User:updateInfo a96fe8fa:192-201 读 playerLv / exp / nextLvExp）
//   TODO_VERIFY：每级所需经验 = level*200、上限 200 级，都是从既有实现/展示反推的，
//   原服务端公式不可得；若以后从客户端找到公式表再替换。
// 球队等级上限：官方资料为 150（docs/关键信息汇总_2026-10-29.md §四.5，2016 口径）。
// 关卡开放等级最高只到 90（progression-config.stageOpenLv），所以 150 不会卡主线。
const TEAM_MAX_LEVEL = 150;
// 每级所需经验统一放 progression-config（关卡经验/联赛经验/等级曲线同一口径）
function expNeedForLevel(level) {
  return require('./progression-config').expNeedForLevel(level);
}
// 加经验并把溢出部分转成升级；返回 { level, exp, nextLvExp, leveled }
function applyTeamExp(level, exp, addExp) {
  let lv = Math.max(1, Math.floor(level || 1));
  // gg_545、ima 068：140 可留在原赛区，只有主动开启啦啦队才进入 141～150。
  const cap = lv <= 140 ? 140 : TEAM_MAX_LEVEL;
  let cur = Math.max(0, Math.floor(exp || 0)) + Math.max(0, Math.floor(addExp || 0));
  let leveled = 0;
  while (lv < cap && cur >= expNeedForLevel(lv)) {
    cur -= expNeedForLevel(lv);
    lv += 1;
    leveled += 1;
  }
  if (lv >= cap) cur = Math.min(cur, expNeedForLevel(lv) - 1);
  return { level: lv, exp: cur, nextLvExp: expNeedForLevel(lv), leveled };
}

// 沿用主页的队员身价合计与缺价回退。列表仅查询已入榜球队，不补建球队或初始球员。
function rosterWorth(members, stored) {
  if (!members.length) return Number(stored) || 0;
  return members.reduce((sum, m) => sum + (Number(m.price) || (Number(m.quality) || 1) * 50000), 0);
}

module.exports = {
  rosterWorth,
  parseWake, realStar, canCommunicate, privateTrainingStatus, breakTicketStock, breakRatePercent, BREAK_FAIL_RATE_STEP,
  MEMBER_DB, getMemberDB, ensureMemberDB,
  calcPlayerStats, calcAbility, calcTotalAttributes, equipmentStats, getRealStats, getRealStatsAsync,
  getPlayerName, getPlayerRealName, getPlayerPic, getPlayerLine, getPlayerPosName,
  formationXToCol, formationLineToRow, formationSlots, getFull11Players, withLegendSkills, matchLegendSkills, canPlayPosition,
  buildMatchMember, buildEngineMember, coachSkill3Info, buildSignMember, trainingQuote, generateOpponent, formationSkills, trainingResistance, growthRecord, validCount, trainingRelation, relationPartnerId, assignedJersey, jerseyStatus, applyUltimateFormationText,
  buildStageOpponentMembers, buildArenaOpponentMembers,
  taskDefs, FORMATION_TEMPLATES, NPC_FORMATION_ID, validateFormationLines, applyCoachClubBonus, MAGIC_EQUIP_PIC_BY_POS, magicEquipPic, getFormationById, getNPCFormation, stageNPCFormation, MEMBER_CLUBS, countMemberClubs, formationUnlockState,
  TUTORIAL_FORMATION_ID, TUTORIAL_OPPONENT_RATIO, isTutorialGuideStep, guideIndex,
  FORMATION_INFOS, getFormationInfo, getFormationEffect,
  assignFormationPositions, loadFriendPartner, buildPhotoInfo,
  allEquipDefs, equipPositions, EQUIP_POS_NAMES, equipQualityNames, BREAKTHROUGH_EQUIPS, POSGROUP_LINE,
  buildEquipSkillsFromLegendEquips,
  EQUIP_PIECE_MAX_NUM, equipPieces, equipPieceById, equipPieceByTargetId,
  isEquipPieceEntry, getEquipPieceDef, equipPieceCount, buildPieceBagItem, addEquipPieceToBag, findBestPieceForSlot, buildEquipPieceSlot, nextEquipSlot, applyEquipSources, applyBreakSources,
  plainJerseyNum, incomingJersey, canonPosName, buildBreakSlot, breakDisplaySlots, resolveBreakMaterial,
  equipIconPic, equipSlotName, normalizeEquipLook,
  buildArenaOpponentPlayers, buildNpcTeamMembers,
  // 潜力/训练系统
  POTENTIAL_PER_STAR, TRAIN_UNLOCK_STAR, WORTH_LEVEL_STEP,
  POSITION_RECOMMAND, POTENTIAL_NAMES, POTENTIAL_LEVEL_MAP,
  getTalentPoint, getDefaultRecommandAdd, pickRecommandAdd, calcWorthLv, calcNeedAtb, calcAddWorth, potentialLevel, getMemberClubByName, memberClubs, hasDualClub,
  getPotentialPerStarDistribution, generateTrainResult,
  // 评价（评级）规则
  WORTH_GRADE_NAMES, WORTH_GRADE_UNITS, WORTH_GRADE_THRESHOLDS, worthGradeName,
  attrCapByStar, attrCapUnits, attrScale, gradeUnits, worthThresholdRaw, evalWorthLv, worthNeedAtb, resolveWorthLv, worthLvVisible, capGrade,
  // 证书（DropItem.credi=23）
  CERT_GRADES, certMaxPoint, certAttrValue, isCertGrade,
  parseCertInventory, addCertToInventory, consumeCertFromInventory,
  // 球队等级（经验→等级）
  TEAM_MAX_LEVEL, expNeedForLevel, applyTeamExp,
};
