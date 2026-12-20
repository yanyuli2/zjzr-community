'use strict';
// ============================================================
// 成长曲线数值模型（单一真相源）
// ------------------------------------------------------------
// 所有「由代码生成」的数值都从这里取常量/公式：
//   · 球员模板基础属性（scripts/design/gen-members.js）
//   · 羁绊搭档（同脚本）
//   · 关卡开放等级/消耗/奖励/掉落/敌人配置（scripts/design/gen-stages.js）
//   · PVE / 排位 / 公会 / 活动的 NPC 阵容（opponent-model.js）
//
// 设计口径（为什么是这个量级）：
//   1) 客户端把 member.endure 当「潜力等级」显示（buildSignMember 用 potentialLevel），
//      属性面板显示的是 base + 训练 + 装备；装备 +1~+22 星单件最高约 150 点、
//      被动技能 +10、状态技能 +5~10、关系技能 +5%~8%（skill-config.js 全部为扁平小数值）。
//      → 单属性必须是「百级」，单球员总属性「数千级」；旧种子 hp=85000 比这套体系大两个数量级，
//        导致装备/训练/技能全部无意义（见 docs/progression-audit-2026-10-29.json）。
//   2) talentMax = 300 + 120*star（attrCapUnits，客户端 showAttributeMaxTip 直接用它做上限提示）
//      → 0 星可训到 300，16 星可训到 2220，正好与「数千级总属性」同量级。
//   3) 评价门槛 WORTH_GRADE_UNITS = 100..900（F..SSSSS）→ 单项 100~900 是评价体系的量级。
//
// 证据与不确定项：
//   · 品质阶梯的绝对值无客户端表可查（客户端 Datas/Member 只有身份字段），
//     这里按「旧种子 ability 字段里保留的品质阶梯」（Q3≈2600 / Q4≈3650 / Q5≈4700 / Q6≈6150）
//     反推基础值并向下外推 Q1/Q2，标 TODO_VERIFY。
//   · 关卡→装备星级映射参考 docs/网上资料源盘点_2026-10-28.md §13 的贴吧表
//     （+5 → 4-1~5-9，+13 → 20-1~21-9），中段按该表线性化，两端外推，标 TODO_VERIFY。
// ============================================================

const ATTR_KEYS = ['hp', 'att', 'def', 'keep', 'kick', 'intercept', 'endure', 'pass', 'resist'];

// ============================================================
// 战力（ability）—— 2026-10-31 用户「换成客户端那套」
// ============================================================
// 原版 Formula.calcAbility（decompiled_1apk/hash/d7de3fbf:653-665）：
//   前锋(4)/前腰(3): 进攻 + 体力/10 + 射门 + 传球 + 对抗
//   后卫(1)/后腰(2): 防守*1.6 + 体力*1.6/10 + 拦截*1.8
//   门将(0):         守门*2.5 + 体力*2.5/10
//   战力 = floor(raw^e * k)，(e,k) 按品质（同文件 :28-53 ABILITY_RATIO）：
//     白{0.35,2} 绿{0.35,3} 蓝{0.35,4} 紫{0.24,10} 红{0.2,16} 黄{0.15,27}
// 位置编号与 MatchConstants（40c6e180:2-6）一致：0 GK / 1 BACK / 2 DEF_MIDFIELD /
//   3 ATT_MIDFIELD / 4 FOWARD。
// 注意：endure（潜力）**不参与**战力；客户端建比赛成员时会用本公式覆盖服务端下发的
// ability（e8f7dc2d:71），所以服务端必须同一套，面板/比赛/难度模型三者才一致。
const ABILITY_RATIO = [[0, 0], [0.35, 2], [0.35, 3], [0.35, 4], [0.24, 10], [0.2, 16], [0.15, 27]];
// 公式里的 raw（战力开方前的线性项），按位置取不同词条
function abilityRaw(s, line) {
  if (!s) return 0;
  const ln = (line === undefined || line === null)
    ? ((s.line !== undefined && s.line !== null) ? Number(s.line) : 2)
    : Number(line);
  const hp = (Number(s.hp) || 0) / 10;
  if (ln === 3 || ln === 4) {
    return (Number(s.att) || 0) + hp + (Number(s.kick) || 0) + (Number(s.pass) || 0) + (Number(s.resist) || 0);
  }
  if (ln === 1 || ln === 2) {
    return (Number(s.def) || 0) * 1.6 + hp * 1.6 + (Number(s.intercept) || 0) * 1.8;
  }
  return (Number(s.keep) || 0) * 2.5 + hp * 2.5;
}
function calcAbility(s, line, quality) {
  if (!s) return 0;
  const qSrc = (quality === undefined || quality === null) ? s.quality : quality;
  const q = Math.max(1, Math.min(6, Math.floor(Number(qSrc) || 1)));
  const r = ABILITY_RATIO[q] || ABILITY_RATIO[1];
  return Math.max(0, Math.floor(Math.pow(Math.max(0, abilityRaw(s, line)), r[0]) * r[1]));
}

// 品质强化上限（与 game-data.QUALITY_MAX_STAR / squad.js 完全一致）
const QUALITY_MAX_STAR = { 1: 1, 2: 2, 3: 4, 4: 7, 5: 11, 6: 16 };
// 品质对应装备槽数（QUALITY_EQUIP_SLOTS）
const QUALITY_EQUIP_SLOTS = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 };

// ---- 1. 球员基础属性 ----
// 2026-10-31 用户口径（示例范围）：**基础属性按品质落在固定区间**
//   白 Q1 10-15 / 绿 Q2 20-30 / 蓝 Q3 50-70 / 紫 Q4 100-150 / 红 Q5 300-400 / 黄 Q6 700-800，
//   门将约为其他球员的 1.5 倍。
// 旧口径是「品质基准战力(620/950/…)按位置配比归一化」，白卡单项能到 130+，
// 比用户口径高一个数量级，低品质卡毫无「白卡」的感觉。
// ------------------------------------------------------------
// 区间里怎么分布：8 项非体力属性按「位置配比 × 风格系数 × 确定性噪声」做 min-max 拉伸，
//   最强项 ≈ hi、最弱项 ≈ lo（同品质内前锋射门高、后卫抢断高，观感才对）。
// 体力 = 10 × 最强项（原版口径 hp≈8~12×单项主属性，见 docs/伤害公式逆向_2026-10-30.md §9；
//   客户端「体」显示的就是 hp/10，所以 10-15 的口径对 体力 也成立）。
// 2026-11-01 用户「装备属性÷5左右，且基础属性也高（已到原作蓝卡初始水平）」：
// 两张表同除以 5，整体回落到原作初始量级（客户端 getAttributeMax 品质表 34/88/165/436/682/975
// 是满级上限，初始值应远低于上限）。体力仍 = 10×最强项。
// 2026-11-01（页游 37 样本校准）：37 的顶级卡是 体力1000 / 单项 80~100（贝克汉姆、舒梅切尔等），
// 且客户端 getAttributeMax 品质上限表 34/88/165/436/682/975 的比例是
// Q1:Q2:Q3:Q4:Q5:Q6 ≈ 3.5 : 9 : 17 : 45 : 70 : 100。
// 这里取该表的 10% 作为「0 星基础值」，Q6 = [93,100] → hp=1000，和 37 样本对齐；
// 低品质按同一比例缩放（Q1 极点≈3~4，hp≈40），不再用旧的 2/4/10/20/60/140 突跳曲线。
const QUALITY_ATTR_BAND = {
  1: [3, 4], 2: [8, 9], 3: [16, 18], 4: [43, 47], 5: [66, 72], 6: [93, 100],
};
const GK_ATTR_MULT = 1.0;   // 37 样本里门将 keep 100 = 外场最强项 100，不再额外 ×1.5

// 品质 → 0 星 0 培养 0 装备时的「战力」（= calcAbility(该品质中位基础属性)）。
// 仅供期望战力/对手强度/身价等派生口径使用；具体球员的 ability 一律
// 用 calcAbility(实际 baseAttr) 算，保证面板与实际一致。
function _bandAbility(q) {
  const b = QUALITY_ATTR_BAND[q] || QUALITY_ATTR_BAND[1];
  const mid = (b[0] + b[1]) / 2;
  const a = { hp: 10 * b[1] };
  for (const k of ATTR_KEYS) if (k !== 'hp') a[k] = mid;
  // 用前锋(4)当代表位置：同一批属性在不同位置下战力不同（公式按位置取不同词条），
  // 这里只作「该品质大致多强」的参考值，具体球员一律用 calcAbility(实际属性, 位置, 品质)。
  return calcAbility(a, 4, q);
}
const QUALITY_BASE_ABILITY = [0, _bandAbility(1), _bandAbility(2), _bandAbility(3), _bandAbility(4), _bandAbility(5), _bandAbility(6)];
// 球员模板价（金币）：与 market/signMember 的扣费一致。
// 校准：新号起手 2 万金币，Q1 3000（可买 6 个）/ Q2 8000（可买 2 个），Q6 40 万留住后期目标。
const QUALITY_BASE_PRICE = [0, 3000, 8000, 20000, 45000, 90000, 160000];

// 位置 → 九维配比（未归一化，生成时归一化到目标和）。
// 设计：门将守门/防守、后卫防守/拦截、中场传球/拦截、前腰突破/传球、前锋射门/突破/对抗。
// hp 项 = 其余主属性的 ~10 倍（2026-10-30 伤害公式逆向，docs/伤害公式逆向_2026-10-30.md §9）：
//   · 原版 hp≈8~12× 单项主属性（ima 007：血量 6000 / 弹跳 600；ima 052：体力 8500 / 射门 894）；
//   · 客户端 calcAbility 里 hp/10 与单属性同权重（d7de3fbf:655），FBPlayer effect buff
//     +1 属性 = +10 hp（011e0580:877）双印证；
//   · 一次对抗伤害 0.6×att / 0.4×def，hp≈10×属性 时一回合只掉 3~7% 血。
// 旧口径 hp≈1×属性 → 一次突破掉半血、教程 1v5 车轮战一回合打空 → 「无法通关」。
// 归一化时 ABILITY_W.hp=0.05 抵消 10 倍放大，各属性输出与战力值均不变，仅 hp ×10。
const POSITION_PROFILE = {
  0: { hp: 1700, att: 50, kick: 50, pass: 90, def: 110, keep: 260, intercept: 100, resist: 90, endure: 80 }, // GK
  1: { hp: 1800, att: 70, kick: 60, pass: 100, def: 200, keep: 30, intercept: 170, resist: 120, endure: 70 }, // DF
  2: { hp: 1700, att: 100, kick: 85, pass: 175, def: 150, keep: 20, intercept: 165, resist: 95, endure: 75 }, // DM/CM
  3: { hp: 1500, att: 180, kick: 170, pass: 190, def: 70, keep: 15, intercept: 80, resist: 110, endure: 85 }, // AM
  4: { hp: 1500, att: 170, kick: 230, pass: 110, def: 55, keep: 15, intercept: 70, resist: 130, endure: 90 }, // FW
};

// 球员风格（在位置配比上乘系数）。按 pic（英文名）匹配；匹配不到用位置默认。
// 只影响「属性怎么分配」，不影响总战力 —— 总战力永远等于该品质的基准值。
const STYLE_RULES = [
  // ---- 门将 ----
  { re: /neuer|ter[_-]?stegen|ederson|alisson|allison|onana|men[dt]y|bravo|reina/, style: 'gk_sweeper' },
  { re: /buffon|casillas|cech|kahn|oblak|courtois|de[_-]?gea|navas|lloris|szczesny|handanovic|hart|begovic|butland/, style: 'gk_wall' },
  // ---- 后卫 ----
  { re: /marcelo|jordi[_-]?alba|dani[_-]?alves|cafu|roberto[_-]?carlos|ashley[_-]?cole|lahm|maicon|alaba|carvajal|walker|trippier|robertson|arnold|evra|sagna|clichy|zabaleta|ivanovic/, style: 'fb_attack' },
  { re: /ramos|pique|maldini|nesta|cannavaro|ferdinand|terry|puyol|vidic|kompany|thiago[_-]?silva|godin|varane|hummels|boateng|chiellini|bonucci|barzagli|alderweireld|vertonghen|koulibaly|van[_-]?dijk|carvalho|samuel|lucio|mertesacker|per|mascherano/, style: 'cb_rock' },
  // ---- 中场 ----
  { re: /busquets|casemiro|kante|makelele|vieira|gattuso|davids|essien|yaya|matuidi|khedira|mascherano|keane|senna|cambiasso|motta|schweinsteiger|paul/, style: 'dm_anchor' },
  { re: /pirlo|xavi|alonso|kroos|modric|iniesta|scholes|gerrard|lampard|fabregas|ozil|de[_-]?bruyne|silva|isco|rakitic|koke|pogba|ballack|vidal|veron|beckham/, style: 'cm_playmaker' },
  // ---- 前腰 / 边锋 ----
  { re: /zidane|modric|iniesta|de[_-]?bruyne|ozil|riquelme|rui[_-]?costa|pirlo|totti|koke|rakitic|silva|isco|fabregas|beckham|figo/, style: 'am_creator' },
  { re: /kaka|messi|neymar|ronaldinho|rooney|baggio|del[_-]?piero|maradona|hazard|robben|ribery|salah|mane|cristiano|james|coutinho/, style: 'am_dribbler' },
  // ---- 前锋 ----
  { re: /klose|drogba|ibrahimovic|haaland|toni|llorente|giroud|crouch|koller|carroll|benteke|lukaku|kane|mandzukic|morata|gomez|huntelaar/, style: 'fw_target' },
  { re: /messi|cristiano|suarez|lewandowski|benzema|aguero|henry|mbappe|ronaldo|van[_-]?nistelrooy|shevchenko|inzaghi|inzhagi|eto|torres|villa|higuain|cavani|firmino|salah|mane|tevez|rooney|neymar/, style: 'fw_poacher' },
];

const STYLE_DEFAULT_BY_TYPE = { 0: 'gk_wall', 1: 'cb_rock', 2: 'cm_playmaker', 3: 'am_creator', 4: 'fw_poacher' };

// 风格系数（>1 加强，<1 削弱；最终会归一化，所以只有相对意义）
const STYLE_MOD = {
  gk_wall:      { keep: 1.15, def: 1.10, pass: 0.85, att: 0.80 },
  gk_sweeper:   { keep: 1.05, pass: 1.20, att: 1.05, def: 0.95 },
  cb_rock:      { def: 1.15, intercept: 1.15, resist: 1.10, pass: 0.80, att: 0.75 },
  fb_attack:    { att: 1.20, pass: 1.15, def: 0.90, intercept: 0.95 },
  dm_anchor:    { intercept: 1.20, def: 1.10, resist: 1.05, att: 0.80, kick: 0.75 },
  cm_playmaker: { pass: 1.20, att: 1.05, kick: 0.85, def: 0.90 },
  am_creator:   { pass: 1.15, att: 1.10, kick: 1.05, def: 0.75, intercept: 0.75 },
  am_dribbler:  { att: 1.20, kick: 1.10, pass: 1.00, def: 0.70, intercept: 0.70 },
  fw_poacher:   { kick: 1.15, att: 1.05, pass: 0.85, resist: 0.95, def: 0.80 },
  fw_target:    { kick: 1.10, resist: 1.20, hp: 1.15, pass: 0.80, att: 0.85 },
};

function pickStyle(type, pic) {
  const p = String(pic || '').toLowerCase();
  for (const r of STYLE_RULES) if (r.re.test(p)) return r.style;
  return STYLE_DEFAULT_BY_TYPE[Number(type)] || 'cm_playmaker';
}

// 确定性噪声：同一个 memberId 永远得到同一组系数（±noise）
function hashStr(str) {
  let h = 2166136261 >>> 0;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
function noiseFor(memberId, key) {
  const h = hashStr(String(memberId) + ':' + key);
  // 0..1 → -1..1
  return ((h % 2001) / 1000) - 1;
}

// 位置 → 单项修正（2026-11-01 页游 37 样本）：
//   37 斯科尔斯（后腰）守门 10、舒梅切尔（门将）抢断/拦截 80；
//   而 min-max 归一化会把「最弱项」也拉到品质下限（Q6≈93），所以归一化后再按位置压回去。
//   同一位置/品质仍然共用同一组系数（用户口径：同位置同品质差不多就行）。
const POS_STAT_FACTOR = {
  0: { att: 0.20, kick: 0.20, pass: 0.40, def: 0.70, intercept: 0.70, resist: 0.70, endure: 0.70 },
  1: { att: 0.70, kick: 0.60, keep: 0.12, pass: 0.90 },
  2: { att: 0.80, kick: 0.60, keep: 0.12, pass: 1.00 },
  3: { def: 0.50, intercept: 0.50, keep: 0.12, resist: 1.00 },
  4: { def: 0.45, intercept: 0.45, keep: 0.12, resist: 1.00 },
};

// 由品质/位置/风格/球员 id 生成基础属性（2026-10-31 重写：按品质区间分布，见 QUALITY_ATTR_BAND）
//   · 8 项非体力属性 min-max 拉伸到 [lo, hi]（门将整体 ×1.5）
//   · hp = 10 × 最强项
//   · opts.targetAbility 给定时整体缩放到该战力（**只给 NPC/对手用**，普通球员不要传，
//     否则会把属性拉出品质区间）
function buildBaseAttrs(quality, type, memberId, pic, opts) {
  const q = Math.max(1, Math.min(6, Math.floor(quality || 1)));
  const t = Math.max(0, Math.min(4, Number(type)));
  const profile = POSITION_PROFILE[t] || POSITION_PROFILE[2];
  const style = (opts && opts.style) || pickStyle(type, pic);
  const mod = STYLE_MOD[style] || {};
  const noiseAmp = (opts && opts.noise) !== undefined ? opts.noise : 0.10;

  const raw = {};
  let mn = Infinity, mx = -Infinity;
  for (const k of ATTR_KEYS) {
    if (k === 'hp') continue;
    const base = profile[k] || 0;
    const m = (mod[k] !== undefined) ? mod[k] : 1;
    const n = 1 + noiseAmp * noiseFor(memberId, k);
    raw[k] = Math.max(0.001, base * m * n);
    if (raw[k] < mn) mn = raw[k];
    if (raw[k] > mx) mx = raw[k];
  }
  const band = QUALITY_ATTR_BAND[q] || QUALITY_ATTR_BAND[1];
  const posFactor = POS_STAT_FACTOR[t] || {};
  const out = {};
  let strongest = 0;
  for (const k of ATTR_KEYS) {
    if (k === 'hp') continue;
    const u = (mx > mn) ? (raw[k] - mn) / (mx - mn) : 0.5;
    const f = (posFactor[k] !== undefined) ? posFactor[k] : 1;
    out[k] = Math.max(1, Math.round((band[0] + (band[1] - band[0]) * u) * f));
    if (out[k] > strongest) strongest = out[k];
  }
  // 体力 = 10 × 最强项（客户端「体」显示 hp/10）
  out.hp = Math.max(10, Math.round(10 * strongest));

  // NPC/对手：整体缩放到目标战力（保持形状）。
  // 战力 = raw^e × k 且 raw 与属性线性 ⇒ 要达到 target，把属性按 (target/k)^(1/e)/raw 缩放即可精确命中。
  const target = Number(opts && opts.targetAbility) || 0;
  if (target > 0) {
    const r = ABILITY_RATIO[q] || ABILITY_RATIO[1];
    const rawTarget = Math.pow(Math.max(1, target) / r[1], 1 / r[0]);
    const rawCur = abilityRaw(out, t);
    if (rawCur > 0 && Math.abs(rawTarget - rawCur) > 0.001) {
      const s = rawTarget / rawCur;
      for (const k of ATTR_KEYS) out[k] = Math.max(1, Math.round(out[k] * s));
    }
  }
  return { attrs: out, style };
}

// ---- 2. 强化/培养对属性的贡献（参考值，用于算「期望战力」与 NPC 展示）----
// 训练上限：attrCapUnits(star) = 300 + 120*star（单属性上限，8 项训练属性各自独立）
// 训练是「本地普通 200 声望/次、净 +1 属性」的慢循环（squad.js member@train），实际不会 8 项全满；
// 这里按「主培养属性练到上限的 60%」折算成战力，用于展示/模拟的期望值。
const TRAIN_FILL_RATE = 0.60;
// 装备：11 人队 6 槽，单件属性 ≈ 8*star 体力 + 3~6*star 各项（game-data.allEquipDefs 口径）
function trainCapPerAttr(star) { return 300 + 120 * Math.max(0, Math.floor(star || 0)); }
// 训练（属性培养）要强化 +5 才解锁（game-data.TRAIN_UNLOCK_STAR），低星球员练不了
const TRAIN_UNLOCK_STAR_MODEL = 5;
// 期望训练加成 → **属性**（8 项训练属性各自独立，hp 是 10 倍口径）
function expectedTrainAttrs(star) {
  if ((star || 0) < TRAIN_UNLOCK_STAR_MODEL) return null;
  const t = Math.round(trainCapPerAttr(star) * TRAIN_FILL_RATE);
  return { hp: t * 10, att: t, kick: t, pass: t, def: t, keep: t, intercept: t, resist: t, endure: 0 };
}
// 兼容旧口径：把期望训练折算成「战力增量」（只用于展示/估算；精确值走 expectedPlayerAbility）
function expectedTrainAbility(star) {
  const a = expectedTrainAttrs(star);
  if (!a) return 0;
  return calcAbility(a, 4, 1);
}
// ---- 2.1 装备属性（2026-10-31 用户口径）----
// 「每级强化依照装备属性决定」：强化加成 = 被消耗装备的属性，**多件累加**。
// 「前期装备属性加成较低，可能就是十几，后期可能是几百甚至上千」→ 单件装备的单条词条：
//   1 星 10-15（十几）→ 22 星 700-1000（几百甚至上千）。
// 实现在 handlers/squad.js member@increaseStar：把被消耗装备的属性并进 members 行的基础属性。
// 2026-11-01 用户「装备给的属性有点多，需要除以 5 倍左右」：÷5（1 星 2-3 → 22 星 140-200）
const EQUIP_STAR_BAND = {
  1: [2, 3], 2: [4, 6], 3: [10, 14], 4: [20, 30], 5: [60, 80], 6: [140, 200],
};
// 单件装备的单条词条数值（装备星级 1..22 → 档位 1..6，档内线性插值）
function equipStatAt(gearStar) {
  const s = Math.max(1, Math.min(22, Math.floor(gearStar || 1)));
  const tier = Math.min(6, Math.ceil(s / 4));      // 1-4→1 … 21-22→6
  const tierStart = (tier - 1) * 4 + 1;
  const tierLen = Math.min(4, 22 - tierStart + 1); // 最后一档只有 2 星
  const f = tierLen > 1 ? (s - tierStart) / (tierLen - 1) : 0;
  const b = EQUIP_STAR_BAND[tier] || EQUIP_STAR_BAND[1];
  return Math.round(b[0] + (b[1] - b[0]) * f);
}
// 每强化 1 级的单属性加成 = 被消耗装备的属性**累加**（2026-10-31 用户口径「多件累加」）。
// 消耗几件就加几件（Q1 1 槽、…、Q6 6 槽，见 QUALITY_EQUIP_SLOTS）：
//   前期 1 星装 1 件 → 每级 +10~15（十几）；
//   后期 22 星装 6 件 → 每级 +4200~6000（一件 700~1000，累加后上千）。
// 实现在 handlers/squad.js member@increaseStar：把被消耗装备的属性逐件加进球员基础属性。
function attrGainPerStar(gearStar, slotCount) {
  const n = Math.max(1, Math.floor(Number(slotCount) || 1));
  return equipStatAt(gearStar) * n;
}
// 单件装备折算成战力增量（粗略估算用；精确值随位置/品质不同）
function equipAbilityAt(gearStar) {
  return Math.round(equipStatAt(gearStar) * 2.5);
}
// 「跟得上进度」的球员在 (quality, star, gearStar) 下的**期望属性**
//   = 基础 + 强化(每级=装备属性累加) + 训练
// 代表位置取前锋(4)，与 _bandAbility 同口径（同一批属性在不同位置战力不同）。
function expectedPlayerAttrs(quality, star, gearStar) {
  const q = Math.max(1, Math.min(6, Math.floor(quality || 1)));
  const st = Math.max(0, Math.floor(star || 0));
  const { attrs } = buildBaseAttrs(q, 4, q * 10 + 4, '');
  const gain = attrGainPerStar(gearStar, QUALITY_EQUIP_SLOTS[q]) * st;
  const out = {};
  for (const k of ATTR_KEYS) out[k] = (Number(attrs[k]) || 0) + gain;
  const train = expectedTrainAttrs(st);
  if (train) for (const k of ATTR_KEYS) out[k] += (Number(train[k]) || 0);
  return { attrs: out, quality: q, line: 4 };
}
function expectedPlayerAbility(quality, star, gearStar) {
  const r = expectedPlayerAttrs(quality, star, gearStar);
  return calcAbility(r.attrs, r.line, r.quality);
}
// 在「期望属性」上乘难度系数后算战力。
// ⚠️ 系数必须乘在**属性**上，不能乘在战力上：战力 = raw^e × k 是压缩函数（e≈0.15~0.35），
// 「战力 ×2」等价于「属性 ×2^(1/e)」≈100 倍 —— 那不是难度，是碾压。
function scaledAbility(quality, star, gearStar, diff) {
  const r = expectedPlayerAttrs(quality, star, gearStar);
  const d = Math.max(0.01, Number(diff) || 1);
  const s = {};
  for (const k of ATTR_KEYS) s[k] = r.attrs[k] * d;
  return calcAbility(s, r.line, r.quality);
}

// ---- 3. 关卡曲线 ----
const CHAPTER_COUNT = 39;
const STAGES_PER_CHAPTER = 9;
const TEAM_MAX_LEVEL = 150;   // 官方上限 150（game-data.TEAM_MAX_LEVEL 同源）

// 章节 → 期望球队等级（开放门槛）。c1=1，c39=90。
// 指数 1.35 让前 10 章升得快（新手 3 天内能连开几章），后段变缓（每天推 1 章左右）。
function stageOpenLv(chapter) {
  const c = Math.max(1, Math.min(CHAPTER_COUNT, Math.floor(chapter || 1)));
  const t = (c - 1) / (CHAPTER_COUNT - 1);
  return Math.max(1, Math.min(90, Math.round(1 + 89 * Math.pow(t, 1.35))));
}

// 章节 → 掉落装备星级（1..22）
// 真相源：data/equip_stage_map.json（贴吧实证表，ch4~21 = +5~+13；ch22~39 按「每 2 章 1 星」外推）。
// ch1~3 按 data/equip_stage_map.json 的 earlyChapters 还原方案：Ch1 掉 +1、Ch2 掉 +2、Ch3 掉 +4
// （原帖「+4 的装备前 3 章都能解决」；+3 由 Ch3 的「次一级」掉落补齐）。
// TODO_VERIFY：ch1~3 与 ch22+ 属还原方案，不是原帖逐关数据。
const GEAR_STAR_BY_CHAPTER = (() => {
  let map = {};
  try { map = require('./data/equip_stage_map.json').chapterStar || {}; } catch (e) { map = {}; }
  const EARLY = [0, 1, 2, 4];
  const out = [0];
  for (let c = 1; c <= CHAPTER_COUNT; c++) {
    let s = Number(map[String(c)]) || 0;
    if (!s) s = c <= 3 ? EARLY[c] : Math.min(22, 13 + Math.floor((c - 20) / 2));
    out.push(s);
  }
  return out;
})();

// 关卡体力消耗：随章节缓慢上涨，1~3 章 5 点（新手），后段 27 点封顶。
// 依据：旧种子 5→27 的梯度（regen_stages.js 时期）保留量级，这里重排成单调曲线。
function stageCost(chapter) {
  const c = Math.max(1, Math.min(CHAPTER_COUNT, Math.floor(chapter || 1)));
  return Math.max(5, Math.min(27, Math.round(5 + (c - 1) * 0.58)));
}

// 关卡金币/经验：经验是球队等级的主要来源，必须与 openLv 曲线对齐
// （见 scripts/design/simulate.js：按 90 天/每天 30 场推演）。
function stageGold(chapter, stageNum) {
  const c = Math.max(1, chapter || 1), i = Math.max(1, stageNum || 1);
  return Math.round((220 + 80 * (c - 1)) * (1 + 0.06 * (i - 1)) / 10) * 10;
}
// ============================================================
// 球队经验（2026-10-31 用户口径「对应修改经验获得方式和数量」）
// ============================================================
// 方式：**副本给主要经验** + **大师联赛给额外经验**（官方 2016-10-23 更新公告
//   「大师联赛增加经验产出」/「完成大师联赛，将获得额外经验奖励」，ima 155:69,97）。
// 数量：与 stageOpenLv 自洽 —— 一章 9 关的经验 = 从本章开放等级升到下一章开放等级
//   所需的全部经验。这样「关卡开放等级」和「玩家实际等级」不会脱节
//   （旧口径 stageExp≈90~1750/关，打完全 39 章只到 60 级上下，而 ch39 要 90 级才开）。
//   TODO_VERIFY：每级所需经验 = level*200 是既有实现反推值，原服公式不可得。
function expNeedForLevel(level) {
  const lv = Math.max(1, Math.floor(level || 1));
  return Math.max(200, lv * 200);
}
// 一章（9 关）的经验预算：从本章开放等级升到下一章开放等级所需经验
function chapterExpBudget(chapter) {
  const c = Math.max(1, Math.min(CHAPTER_COUNT, Math.floor(chapter || 1)));
  const lv0 = stageOpenLv(c);
  const lv1 = Math.max(lv0 + 1, stageOpenLv(Math.min(CHAPTER_COUNT, c + 1)));
  let total = 0;
  for (let k = lv0; k < lv1; k++) total += expNeedForLevel(k);
  return total;
}
function stageExp(chapter, stageNum) {
  const c = Math.max(1, Math.min(CHAPTER_COUNT, Math.floor(chapter || 1)));
  const i = Math.max(1, Math.min(STAGES_PER_CHAPTER, Math.floor(stageNum || 1)));
  const base = chapterExpBudget(c) / STAGES_PER_CHAPTER;
  // 章内 0.90 ~ 1.08 微调（第 9 关最多），3/6/9 关（精英/首领）再 +3%
  let f = 0.90 + 0.0225 * (i - 1);
  if (i === 3 || i === 6 || i === 9) f += 0.03;
  return Math.round(base * f / 5) * 5;
}
// 关卡内敌人/推荐战力的章内系数：0.92..1.08，3/6/9 关（精英/首领）**+8%** ——
// 首领关明显更硬，是「卡关」的主要落点（2026-10-31 用户口径「符合网游设定」）
function stageInnerFactor(stageNum) {
  const i = Math.max(1, Math.min(STAGES_PER_CHAPTER, Math.floor(stageNum || 1)));
  let f = 0.92 + 0.02 * (i - 1);
  if (i === 3 || i === 6 || i === 9) f += 0.08;
  return f;
}
// fix100 本地运营设定。个人主线胜场固定，强攻沿用双倍，公会继续读取关卡经验表。
const PERSONAL_WIN_XP = 10;

// 大师联赛额外球队经验。ima 155:69、97 和两包帮助只证来源。
// fix100 本地运营表按开场联赛档位计，同档胜平负一致，不与球队等级联动。
const LEAGUE_MATCH_XP = [250, 500, 800, 1100, 1300, 1500, 2000, 2600, 3300, 4100];
function leagueMatchExp(seasonLv) {
  if (typeof seasonLv === 'string' && /^\d+$/.test(seasonLv)) seasonLv = Number(seasonLv);
  return Number.isSafeInteger(seasonLv) ? LEAGUE_MATCH_XP[seasonLv - 1] || 0 : 0;
}

// 关卡 → 敌人强度（单个 NPC 的期望战力）
// 2026-10-31 重写：不再用固定指数（470*1.075^(c-1)），而是**跟着玩家的成长曲线走** ——
// 球员属性口径改成「品质区间 + 强化按装备加成」后，旧的绝对值基准（620/456…）全部作废，
// 与其手工重标，不如直接由同一套模型推出：
//   敌人 = 同章节「期望球员」战力 × 比例(0.72 → 1.02) × 章内系数
// 这样任何时候改属性区间/装备曲线，关卡难度都自动跟上，不会又出现「打不过/碾压」。
// 章内第 1 关 0.97×、第 9 关 1.03×，3/6/9 关（精英/首领）+0.5%（保持单调）。
// TODO_VERIFY：0.72→1.02 的难度梯度需实机校准（scripts/design/simulate.js 会给胜率）。
const ENEMY_PLAYER_RATIO_START = 0.55;
const ENEMY_PLAYER_RATIO_END = 1.0;
// 2026-10-31 用户口径「符合网游设定：前期顺、后期卡关」——比例不再是线性 0.55→1.0，
// 而是前段更松、后段更紧（0.50 → 0.85 → 1.25）：前期关卡随便打，
// 后期敌人强于「自然成长期望」，不刷装备/练人就推不动（卡关）。
function enemyRatioAt(chapter) {
  const c = Math.max(1, Math.min(CHAPTER_COUNT, Math.floor(chapter || 1)));
  const t = (c - 1) / (CHAPTER_COUNT - 1);          // 0..1
  // 三段插值：t<=0.5 时 0.50→0.85，t>0.5 时 0.85→1.25（后段更陡）
  if (t <= 0.5) return ENEMY_PLAYER_RATIO_START + (0.85 - ENEMY_PLAYER_RATIO_START) * (t / 0.5);
  return 0.85 + (1.25 - 0.85) * ((t - 0.5) / 0.5);
}

// ============================================================
// 大师联赛对手强度（2026-10-31 用户口径「前期升级快、后期夺冠难、需要卡关」）
// ============================================================
// 对手战力 = 「该联赛等级对应的自然成长期望」× 联赛难度系数：
//   · 自然成长 = 关卡曲线里对应章节的期望战力（一个联赛等级 ≈ 3.2 章，
//     联赛是和推图并行的，10 个联赛等级对应 1~32 章）；
//   · 难度系数 0.35 → 2.00：前 3 级（D/E/F）对手明显偏弱、升级很快；
//     越往后越强，S 级/冠军联赛要 1.3~2.0 倍于自然成长，不刷装备就夺不了冠。
//     （自然成长 = 「该章节已按品质强化满 + 当章装备」的期望，实际刚到这章的玩家会更弱，
//       所以前期系数取 0.35~0.6 保证头几级联赛是白给的「升级快」体验。）
// 与副本一样：对手是**固定难度**，卡关时去刷装备/练人就能过（网游式成长）。
const LEAGUE_DIFFICULTY = [0.35, 0.45, 0.60, 0.80, 0.95, 1.10, 1.30, 1.50, 1.70, 2.00];
function leagueOpponentAbility(seasonLv) {
  const n = Math.max(1, Math.min(LEAGUE_DIFFICULTY.length, Math.floor(Number(seasonLv) || 1)));
  const ch = Math.max(1, Math.min(CHAPTER_COUNT, Math.round(n * 3.2)));
  return scaledChapterAbility(ch, LEAGUE_DIFFICULTY[n - 1]);
}

// 副本经验的**等级限制**（2026-10-31 用户口径）：
//   副本不是打完就不打了，还要反复刷装备；刷装备本身会掉经验，若每次都给满经验，
//   玩家会靠刷装备把等级刷穿。所以超过关卡开放等级后经验递减、再高就不再给：
//     ≤ +3 级：全额；+4 ~ +7 级：每高 1 级少 20%；≥ +8 级：0（装备照掉，只是没经验）。
function stageExpForPlayer(expReward, openLv, playerLevel) {
  const full = Math.max(0, Math.floor(Number(expReward) || 0));
  const over = (Number(playerLevel) || 1) - Math.max(1, Number(openLv) || 1);
  if (over <= 3) return full;
  if (over >= 8) return 0;
  return Math.round(full * (1 - (over - 3) / 5));
}
// 章节 → 期望球员品质（1..6 线性爬坡：c1 白 … c39 金）
function chapterPlayerQuality(chapter) {
  const c = Math.max(1, Math.min(CHAPTER_COUNT, Math.floor(chapter || 1)));
  return Math.max(1, Math.min(6, 1 + (c - 1) * 5 / (CHAPTER_COUNT - 1)));
}
// 同章节「跟得上进度」的球员期望战力（品质 → 强化上限 → 当章装备星级）
// 品质是连续值 1..6，在相邻两档之间插值 —— 直接取整会让相邻几章共用同一档、
// 关卡曲线出现平台甚至回退（gen-stages 的单调性自检会打回来）。
function expectedChapterPlayerAbility(chapter) {
  const c = Math.max(1, Math.min(CHAPTER_COUNT, Math.floor(chapter || 1)));
  const gear = GEAR_STAR_BY_CHAPTER[c] || 1;
  const qf = chapterPlayerQuality(c);
  const q0 = Math.max(1, Math.min(6, Math.floor(qf)));
  const q1 = Math.min(6, q0 + 1);
  const t = Math.max(0, Math.min(1, qf - q0));
  const a0 = expectedPlayerAbility(q0, QUALITY_MAX_STAR[q0] || 1, gear);
  const a1 = expectedPlayerAbility(q1, QUALITY_MAX_STAR[q1] || 1, gear);
  return Math.round(a0 + (a1 - a0) * t);
}
// 同章节在「难度系数」下的战力（系数乘在**属性**上，见 scaledAbility 注释）
function scaledChapterAbility(chapter, diff) {
  const c = Math.max(1, Math.min(CHAPTER_COUNT, Math.floor(chapter || 1)));
  const gear = GEAR_STAR_BY_CHAPTER[c] || 1;
  const qf = chapterPlayerQuality(c);
  const q0 = Math.max(1, Math.min(6, Math.floor(qf)));
  const q1 = Math.min(6, q0 + 1);
  const t = Math.max(0, Math.min(1, qf - q0));
  const a0 = scaledAbility(q0, QUALITY_MAX_STAR[q0] || 1, gear, diff);
  const a1 = scaledAbility(q1, QUALITY_MAX_STAR[q1] || 1, gear, diff);
  return Math.round(a0 + (a1 - a0) * t);
}
const ENEMY_BASE_POWER = 470;  // 旧口径遗留（仅兼容导出，enemyPowerAt 已不再用它）
const ENEMY_GROWTH = 1.075;    // 同上
function enemyPowerAt(chapter, stageNum) {
  const c = Math.max(1, Math.min(CHAPTER_COUNT, Math.floor(chapter || 1)));
  return scaledChapterAbility(c, enemyRatioAt(c) * stageInnerFactor(stageNum));
}
// 推荐战力 = 敌方 11 人总战力 × 1.05（面板提示「建议达到这个战力再来」）
function stageRecommendPower(chapter, stageNum) {
  return Math.round(enemyPowerAt(chapter, stageNum) * 11 * 1.05 / 10) * 10;
}

// 把「期望战力」翻译成面板展示用的 (quality, star)。
// 玩家面板同时看到品质和强化等级，两者必须和实际属性对得上：
//   找 q 使 base(q) <= power，再算 star 让 base(q)*(1+train+gear 的等效比例) ≈ power。
function describePlayerPower(power) {
  const p = Math.max(1, power || 1);
  // 目标战力低于 Q1 基准时按 Q1 0 星展示（不能默认落到 Q6）
  let q = 1;
  for (let i = 1; i <= 6; i++) { if (QUALITY_BASE_ABILITY[i] <= p) q = i; }
  const maxStar = QUALITY_MAX_STAR[q] || 1;
  // 反解星级：从 0 星往上找第一个「期望战力 >= p」的（期望战力与实际同一套原版公式）
  let star = 0;
  for (let s = 0; s <= maxStar; s++) {
    star = s;
    if (expectedPlayerAbility(q, s, Math.min(22, Math.round(s * 1.3) + 1)) >= p) break;
  }
  return { quality: q, star, ability: expectedPlayerAbility(q, star, Math.min(22, Math.round(star * 1.3) + 1)) };
}

// ---- 4. 技能槽位的选取规则（球员模板与 NPC 共用）----
// 依据 skill-config：ACTIVE_SKILLS 按 condition 分触发场景（3=传球 5=对抗 6=射门 7=门将扑救），
// PASSIVE_SKILLS 全位置通用；NUM_SKILLS 只有 23 个基础号码有配置，按位置挑可用号码。
const ACTIVE_BY_STYLE = {
  gk_wall: 'menqiang', gk_sweeper: 'yuhuo_chongsheng',
  cb_rock: 'JZQD', fb_attack: 'CCCD',
  dm_anchor: 'JZQD', cm_playmaker: 'CCCD',
  am_creator: 'CCCD', am_dribbler: 'MSTP',
  fw_poacher: 'JZCS', fw_target: 'TQBK',
};
const PASSIVE_BY_STYLE = {
  gk_wall: 'keep_up', gk_sweeper: 'keep_up',
  cb_rock: 'intercept_up', fb_attack: 'def_up',
  dm_anchor: 'resist_up', cm_playmaker: 'pass_up',
  am_creator: 'pass_up', am_dribbler: 'att_up',
  fw_poacher: 'kick_up', fw_target: 'jump_up',
};
const NUM_POOL = {
  0: ['1', '22', '23'],
  1: ['2'],
  2: ['4', '5', '6', '8', '12', '13', '14', '15', '16', '17', '21'],
  3: ['4', '5', '6', '8', '12', '13', '14', '15', '16', '17', '21'],
  4: ['3', '9', '10', '11', '18', '19', '20', '29'],
};
const STATE_BY_QUALITY = { 1: 'QZGS', 2: 'QZGS', 3: 'SUDZ', 4: 'SUDZ', 5: 'SUDJ', 6: 'SUDJ' };
const ULTIMATE_ACTION = 'formation_1';

function pickSkillActions(type, quality, seed) {
  const t = Math.max(0, Math.min(4, Number(type) || 0));
  const style = pickStyle(t, '');
  const numArr = NUM_POOL[t] || NUM_POOL[2];
  return {
    active: ACTIVE_BY_STYLE[style] || 'CCCD',
    passive: PASSIVE_BY_STYLE[style] || 'pass_up',
    num: numArr[hashStr(String(seed) + ':num') % numArr.length],
    state: STATE_BY_QUALITY[Math.max(1, Math.min(6, quality || 1))] || 'QZGS',
    ultimate: ULTIMATE_ACTION,
  };
}

// ---- 5. 关卡掉落用到的装备部位名（客户端 Equip 图标按 pos 取）----
const GEAR_POS_NAMES = ['球鞋', '球衣', '护腿', '道具', '球袜', '配饰'];
// NPC 默认阵型（4-3-3，与 game-data.getNPCFormation 的 x 网格一致；x 范围 1..33）
const NPC_SLOTS = [
  { line: 0, x: 17 },
  { line: 1, x: 3 }, { line: 1, x: 10 }, { line: 1, x: 24 }, { line: 1, x: 31 },
  { line: 2, x: 11 }, { line: 2, x: 17 }, { line: 2, x: 23 },
  { line: 4, x: 8 }, { line: 4, x: 17 }, { line: 4, x: 26 },
];
// 39 章章名（前 16 章沿用 game-data.CHAPTERS 的既有命名，后 23 章按强度递进补名）
const CHAPTER_NAMES = [
  '红色征程', '名将远征', '初步发展', '星月北欧', '征战南美', '冲向欧洲', '白雪世界杯', '欧洲冠军杯',
  '银河战舰', '王朝崛起', '传奇之路', '巅峰对决', '世界之巅', '宇宙杯', '全明星挑战', '永恒传说',
  '黄金一代', '铁血防线', '艺术足球', '全攻全守', '链式防守', '两翼齐飞', '中场绞杀', '锋线王朝',
  '门神时代', '巨星摇篮', '冠军之心', '王者归来', '不败之师', '三冠王朝', '梦之队', '银河纪元',
  '世界之巅·极', '传奇殿堂', '神话再临', '终极对决', '荣耀之巅', '不朽传说', '永恒王者',
];

// ---- 6. 阵型编号（最终奥义/阵型技能的匹配口径）----
// 客户端 match/MatchConstants: FORMATION=6；FormationResistSkill 用 effect 里的 formation=<id>
// 与 team.formationId 比对，ALL_FORMATION=100 表示全阵型。
// 官方资料里的阵型代号（3232/4222/3133/5311/4321）对应 FORMATION_INFOS 的 1~5；
// 6~13 是 APK `skills/<结构>.png` 里另外 8 张阵型图（3-1-2-4 / 3-1-4-2 / 3-2-2-3 /
// 3-3-1-3 / 3-3-2-2 / 3-3-3-1 / 4-1-3-2 / 6-2-1-1）。
const ALL_FORMATION_ID = 100;
const FORMATION_CODE_MAP = {
  '4321': 1, '3133': 2, '5311': 3, '4222': 4, '3232': 5,
  '3124': 6, '3142': 7, '3223': 8, '3313': 9, '3322': 10, '3331': 11, '4132': 12, '6211': 13, '4123': 14, '5212': 15,
  'all': ALL_FORMATION_ID, '全阵型': ALL_FORMATION_ID, '': ALL_FORMATION_ID,
};
const FORMATION_ID_NAME = {
  1: '4-3-2-1', 2: '3-1-3-3', 3: '5-3-1-1', 4: '4-2-2-2', 5: '3-2-3-2',
  6: '3-1-2-4', 7: '3-1-4-2', 8: '3-2-2-3', 9: '3-3-1-3', 10: '3-3-2-2',
  11: '3-3-3-1', 12: '4-1-3-2', 13: '6-2-1-1', 14: '4-1-2-3', 15: '5-2-1-2',
  100: '任意阵型',
};
function formationIdFromCode(code) {
  const c = String(code === undefined || code === null ? '' : code).trim();
  const id = FORMATION_CODE_MAP[c];
  return id === undefined ? ALL_FORMATION_ID : id;
}

// ---- 6.5 阵型解锁 ----
// type: initial=初始就有 / level=等级解锁 / club=集卡解锁（同队 11 人）。
// 集卡队伍来自官方 241 人表的「体系」列（data/member_clubs.json），只有这 241 人带俱乐部信息。
const FORMATION_UNLOCKS = {
  1:  { type: 'initial' },
  4:  { type: 'initial' },
  5:  { type: 'initial' },
  9:  { type: 'level', needLv: 25 },
  7:  { type: 'level', needLv: 35 },
  8:  { type: 'level', needLv: 50 },
  13: { type: 'level', needLv: 60 },
  11: { type: 'level', needLv: 70 },
  6:  { type: 'level', needLv: 85 },
  2:  { type: 'club', needLv: 20, club: '巴萨', count: 11 },
  3:  { type: 'club', needLv: 20, club: '马竞', count: 11 },
  10: { type: 'club', needLv: 20, club: 'AC米兰', count: 11 },
  12: { type: 'club', needLv: 20, club: '皇马', count: 11 },
  14: { type: 'level', needLv: 30 },
  15: { type: 'level', needLv: 55 },
};

// ---- 7. 新号起始配置 ----
// 新号只给一套能打第 1 关的 Q1/Q2 阵容（不再下发全部 655 人）。
// 依据：progression-90day-design.md「入门 1-3 天：11 人合理位置首发」。
const STARTER_TEMPLATE = {
  level: 1,
  // 主席开场支票写的是「壹仟万元整」，原版新号就是 1000 万启动资金（用来签 11 人）。
  // 之前按 90 天成长曲线给 2 万，导致「收集11人」根本签不起，教程也走不到市场。
  gold: 10000000,
  diam: 300,
  energy: 120,
  maxEnergy: 120,
  point: 200,          // 声望（赛前特训货币）
  vip: 0,
  teamWorth: 0,
  // 首发 11 人：1 GK + 4 DF + 3 CM + 1 AM + 2 FW（与默认阵型 4-3-3 的 line 数一致）
  roster: [
    { type: 0, quality: 1 }, { type: 1, quality: 1 }, { type: 1, quality: 1 },
    { type: 1, quality: 1 }, { type: 1, quality: 1 }, { type: 2, quality: 1 },
    { type: 2, quality: 2 }, { type: 2, quality: 1 }, { type: 3, quality: 2 },
    { type: 4, quality: 1 }, { type: 4, quality: 2 },
    // 2 名替补（客户端阵容页需要可换人）
    { type: 2, quality: 1 }, { type: 4, quality: 1 },
  ],
};

// fix100 用户确认的本地运营设定。只管球队声望，天梯积分、跨服教练书、进修点数独立。
const REPUTATION = Object.freeze({ limit: 5000, arenaWin: 200, playerTraining: 200, coachTraining: 500 });

function reputationBalance(p) {
  const balance = p.point === undefined ? STARTER_TEMPLATE.point : p.point;
  return readReputation(balance);
}

function readReputation(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function reputationLimit(p) {
  if (p.maxPoint === undefined) return REPUTATION.limit;
  const saved = readReputation(p.maxPoint);
  return saved === null ? null : Math.min(saved, REPUTATION.limit);
}

// 旧档低上限（含 0）仍生效。余额超限时不裁减，也不把本次应发的数报成实收。
function reputationCredit(p, award) {
  const current = reputationBalance(p);
  const limit = reputationLimit(p);
  if (current === null || limit === null || readReputation(award) === null) return null;
  const received = Math.min(award, Math.max(0, limit - current));
  return { received, patch: received ? { lastPoint: current, point: current + received } : {} };
}

// ---- 5. 阵容/阵型 ----
const DEFAULT_FORMATION_ID = 1;

module.exports = {
  ATTR_KEYS, ABILITY_RATIO, abilityRaw, calcAbility,
  QUALITY_MAX_STAR, QUALITY_EQUIP_SLOTS, QUALITY_BASE_ABILITY, QUALITY_BASE_PRICE,
  QUALITY_ATTR_BAND, GK_ATTR_MULT, EQUIP_STAR_BAND, equipStatAt, attrGainPerStar,
  chapterPlayerQuality, expectedChapterPlayerAbility,
  POSITION_PROFILE, STYLE_RULES, STYLE_MOD, STYLE_DEFAULT_BY_TYPE, pickStyle,
  buildBaseAttrs, hashStr, noiseFor,
  TRAIN_FILL_RATE, trainCapPerAttr, expectedTrainAbility, expectedTrainAttrs, equipAbilityAt, expectedPlayerAbility,
  expectedPlayerAttrs, scaledAbility, scaledChapterAbility,
  CHAPTER_COUNT, STAGES_PER_CHAPTER, TEAM_MAX_LEVEL,
  stageOpenLv, GEAR_STAR_BY_CHAPTER, stageCost, stageGold, stageExp,
  expNeedForLevel, chapterExpBudget, PERSONAL_WIN_XP, leagueMatchExp, stageInnerFactor,
  enemyRatioAt, leagueOpponentAbility, LEAGUE_DIFFICULTY, stageExpForPlayer,
  ENEMY_BASE_POWER, ENEMY_GROWTH, enemyPowerAt, stageRecommendPower, describePlayerPower,
  ACTIVE_BY_STYLE, PASSIVE_BY_STYLE, NUM_POOL, STATE_BY_QUALITY, ULTIMATE_ACTION, pickSkillActions,
  GEAR_POS_NAMES, NPC_SLOTS, CHAPTER_NAMES,
  ALL_FORMATION_ID, FORMATION_CODE_MAP, FORMATION_ID_NAME, formationIdFromCode, FORMATION_UNLOCKS,
  STARTER_TEMPLATE, DEFAULT_FORMATION_ID,
  REPUTATION, reputationBalance, reputationLimit, reputationCredit,
};
