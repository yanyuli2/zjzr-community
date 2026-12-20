'use strict';
// ============================================================
// 技能配置表 — action → 比赛引擎所需的完整技能对象
// 数据来源：反编译代码 5ff985b09594772a6bf4414c2d4bfcdd.lua (技能工厂)
//          + c3f5337f14e5c5999aca6fdf42cdeab3.lua (测试mock)
//          + members_db 数据库实际使用的技能
// ============================================================

const SKILL_TYPE = {
  active: 1, static: 2, number: 3, group: 4, buff: 5, halo: 6, activePower: 11, extraActive: 12,
};

const SKILL_DEFAULTS = {
  quality: 0, state: 2, passType: '', mutex: '', skillQualityLv: 0, turn: 1, pic: '',
};

// ============================================================
// 号码技能 (num) — type=3
// condition = 原包 40c6e180 的位置码：0=GK 1=后卫 2=后腰 3=前腰 4=前锋
// effect 基础技能全场只触发一次（skillState→STATE_3），概率=1.0
// 不需要概率的技能（用 keep_p/kicke/pass_p/prob 等其他 key）不加 effect key
// ============================================================
const NUM_SKILLS = {
  // --- 1 定海神针 (GK 点球扑救) — 用 keep_p，不需要 effect key ---
  '1':   { name: '定海神针', condition: '0', effect: 'keep_p=0.10', intro: '每次选择扑救额外 +10% 守门值（每级 +1%，Lv16 达 25%）', pic: '1', turn: 1 },
  '1_1':   { name: '定海进阶', condition: '0', effect: 'keep_p=0.30', intro: '每次选择扑救额外 +30% 守门值（进修后固定）', pic: '1', turn: 1 },
  '1_2':   { name: '牢牢定海', condition: '0', effect: 'keep_p=0.25', intro: '+25% 守门值，20% 概率扑住射门并触发反击（进修后固定）', pic: '1', turn: 1 },
  '1_3':   { name: '出其杀手', condition: '0', effect: 'keep_p=0.25', intro: '+25% 守门值，体力未耗尽时 50% 概率扑住中场「出其不意」远射，且不触发抢点补射（进修后固定）', pic: '1', turn: 1 },
  '1_mix':   { name: '定海神针·传奇', condition: '0', effect: 'effect=1.0,1.0&def_p=0.15&intercept_p=0.1', intro: '大力手抛球+扑住远射，攻防一体传奇后卫。抢断+15%、拦截+10%', pic: '1', turn: 1 },
  // --- 2 插上助攻 (BACK 拦截助攻) — 用 getEffectArray("effect",2)[2] ---
  '2':   { name: '插上助攻', condition: '1', effect: 'effect=1.0', intro: '后卫插上，把自身属性折算成控球率；进阶可在任意位置插上，或与前腰二过一。', pic: '2', turn: 1 },
  '2_1':   { name: '插上助攻·进阶', condition: '1', effect: 'effect=1.0,1.0&def_p=0.1&intercept_p=0.15', intro: '及时补位填补防线空当，攻守转换无缝衔接。抢断+10%、拦截+15%', pic: '2', turn: 1 },
  '2_2':   { name: '插上助攻·自由', condition: '1', effect: 'effect=1.0,1.0&def_p=0.1&intercept_p=0.15', intro: '自由插上填补防线空当，灵活跑位覆盖更大范围。抢断+10%、拦截+15%', pic: '2', turn: 1 },
  '2_3':   { name: '能攻善守', condition: '1', effect: 'effect=1.0,1.0', intro: '后卫位也能把自身属性折算成控球率，并可与前腰二过一。', pic: '2', turn: 1 },
  '2_mix':   { name: '插上助攻·传奇', condition: '1', effect: 'effect=1.0,1.0&def_p=0.1&intercept_p=0.15', intro: '攻守兼备传奇后卫，断球助攻一气呵成。抢断+10%、拦截+15%', pic: '2', turn: 1 },
  // --- 3 攻守兼备 (FORWARD 传球/射门) ---
  '3':   { name: '攻守兼备', condition: '4', effect: 'effect=1.0', intro: '攻守兼备：后卫位也能把属性折算成控球率；进阶可全场插上或超级边卫二过一。', pic: '3', turn: 1 },
  '3_1':   { name: '攻守兼备·进阶', condition: '4', effect: 'effect=1.0&pass_p=0.15&att_p=0.1', intro: '前场组织进攻，创造传球空间撕开防线。传球+15%、突破+10%', pic: '3', turn: 1 },
  '3_2':   { name: '攻守兼备·自由', condition: '4', effect: 'effect=1.0&pass_p=0.15&att_p=0.1', intro: '攻守自由切换，根据场上形势灵活应变。传球+15%、突破+10%', pic: '3', turn: 1 },
  '3_3':   { name: '能攻善守', condition: '4', effect: 'effect=1.0,1.0', intro: '后卫位也能把自身属性折算成控球率，并可与前腰二过一。', pic: '3', turn: 1 },
  '3_mix':   { name: '攻守兼备·传奇', condition: '4', effect: 'effect=1.0&pass_p=0.15&att_p=0.1', intro: '前场攻守兼备，传奇中场全能战士。传球+15%、突破+10%', pic: '3', turn: 1 },
  // --- 4 后场指挥官 (DEF_MIDFIELD 造越位) — 用 prob/pass_p，不需要 effect key ---
  '4':   { name: '后场指挥官', condition: '3', effect: 'effect=0.2', intro: '对抗时造越位；进阶可让被越位方前腰传球值下降，或改为全后卫/后腰拦截加成。', pic: '4', turn: 1 },
  '4_1':   { name: '后场进阶', condition: '3', effect: 'effect=1.0&pass_p=0.2', intro: '造越位后，对方传球前腰的传球值下降 20%。', pic: '4', turn: 1 },
  '4_2':   { name: '进球申诉', condition: '3', effect: 'effect=1.0', intro: '抢点补射进球后，有概率申诉对方越位，取消进球。', pic: '4', turn: 1 },
  '4_3':   { name: '后场中坚', condition: '3', effect: 'effect=1.0&intercept_p=0.2', intro: '回合开始时，所有后卫和后腰拦截 +20%；代价是原号码的造越位不再生效。', pic: '4', turn: 1 },
  // ima 005:24–30、b91c0702。仅已有传奇号码，依次为造越位基础概率、补射申诉概率。
  '4_mix':   { name: '后场指挥官·传奇', condition: '1', effect: 'effect=0.2,0.5&intercept_p=0.2&pass_p=-0.2', intro: '己方后卫和后腰拦截提高20%。有50%概率申诉取消对方的抢点补射进球。以20%的基础概率制造越位，使对方传球前腰的传球值降低20%。', pic: '4', turn: 1 },
  // --- 5 头球解围 (DEF_MIDFIELD 高空球) — 用 slot0.prob ---
  '5':   { name: '头球解围', condition: '3', effect: 'effect=0.4', intro: '40% 概率高空球解围，最多 1 次；进阶可解围后反击，或整场降低对方弹跳。', pic: '5', turn: 1 },
  '5_1':   { name: '解围进阶', condition: '3', effect: 'effect=1.0', intro: '增加每场可解围次数，最多 2 次。', pic: '5', turn: 1 },
  '5_2':   { name: '解围反击', condition: '3', effect: 'effect=1.0', intro: '头球解围后，有概率立即发动反击。', pic: '5', turn: 1 },
  '5_3':   { name: '空中干扰', condition: '3', effect: 'effect=1.0&resist_p=0.2', intro: '解围后干扰进攻球员，整场比赛弹跳值降低。', pic: '5', turn: 1 },
  // 显式旧档保留两次和反击。66d744c1 对缺失的 resist_p 默认取 0，
  // 82fd6d1e 对 kick_p 没有默认值，须显式传无增减，不能套用 _3 的倍率。
  '5_mix':   { name: '头球解围·传奇', condition: '3', effect: 'effect=1.0,1.0', intro: '最多解围 2 次，非训练赛解围后发动反击。', pic: '5', turn: 1 },
  // --- 6 精准预判 (DEF_MIDFIELD 地面球) — 用 slot0.prob ---
  '6':   { name: '精准预判', condition: '3', effect: 'effect=0.4', intro: '40% 概率破坏地面球，最多 1 次；进阶可预判后反击，或整场降低对方射门。', pic: '6', turn: 1 },
  '6_1':   { name: '预判进阶', condition: '3', effect: 'effect=1.0,1.0', intro: '增加每场可预判次数，最多 2 次。', pic: '6', turn: 1 },
  '6_2':   { name: '预判反击', condition: '3', effect: 'effect=1.0', intro: '精准预判后，有概率立即发动反击。', pic: '6', turn: 1 },
  '6_3':   { name: '压制射门', condition: '3', effect: 'effect=1.0&kick_p=0.2', intro: '预判后干扰进攻球员，整场比赛射门值降低。', pic: '6', turn: 1 },
  '6_mix':   { name: '精准预判·传奇', condition: '3', effect: 'effect=1.0,1.0&kick_p=0', intro: '最多预判 2 次，非训练赛预判后发动反击。', pic: '6', turn: 1 },
  // --- 7 乱中取胜/出其不意 (FORWARD 射门) — 用 slot0.prob ---
  '7_1':   { name: '乱中取胜', action: '7_1', condition: '4', effect: 'effect=1.0', intro: '传球时触发乱中取胜，后卫越多越容易折射乌龙；进阶全能7号/乱中高手/张弓搭箭。', pic: '7', turn: 1 },
  '7_2':   { name: '出其不意', action: '7_2', condition: '4', effect: 'effect=1.0', intro: '射门时触发出其不意，无人防守时中场远射；进阶全能7号/乱中高手/张弓搭箭。', pic: '7', turn: 1 },
  // 7 号是「一个号码、两种基础形态」：前锋位=乱中取胜、前腰位=出其不意（ima 115/116）。
  // 玩家进阶只选 3 条分支（全能7号/乱中高手/张弓搭箭），不再把 7_1/7_2 当分支二选一。
  '7':     { name: '7号·乱中取胜/出其不意', action: '7', condition: '3,4', effect: 'effect=1.0', intro: '前锋位触发乱中取胜，前腰位触发出其不意；进阶可选全能7号/乱中高手/张弓搭箭。', pic: '7', turn: 1 },
  '7_1_1':   { name: '全能7号', condition: '4', effect: 'effect=0.2,0.6', intro: '前锋 3 人防守 20% 乱中取胜；前腰无人防守 60% 出其不意。', pic: '7', turn: 1 },
  '7_1_2':   { name: '张弓搭箭', condition: '4', effect: 'effect=0.6', intro: '面对 1 名后腰也有 60% 起脚远射，无后腰时更高。', pic: '7', turn: 1 },
  '7_1_3':   { name: '乱中高手', condition: '4', effect: 'effect=0.2', intro: '面对 2 名后卫也有 20% 折射造成乌龙，后卫越多概率越高。', pic: '7', turn: 1 },
  '7_2_1':   { name: '全能7号', condition: '4', effect: 'effect=0.2,0.6', intro: '前锋 3 人防守 20% 乱中取胜；前腰无人防守 60% 出其不意。', pic: '7', turn: 1 },
  '7_2_2':   { name: '张弓搭箭', condition: '4', effect: 'effect=0.6', intro: '面对 1 名后腰也有 60% 起脚远射，无后腰时更高。', pic: '7', turn: 1 },
  '7_2_3':   { name: '乱中高手', condition: '4', effect: 'effect=0.2', intro: '面对 2 名后卫也有 20% 折射造成乌龙，后卫越多概率越高。', pic: '7', turn: 1 },
  '7_mix':   { name: '传奇7号', condition: '3,4', effect: 'effect=0.2,0.6,0.2', intro: '传奇7号：后卫太多触发乌龙、无人防守中场远射、2 人防守也能远射造乌龙。', pic: '7', turn: 1 },
  // --- 8 快速反击 (DEF_MIDFIELD 拦截反击) — 用 slot0.prob ---
  '8':   { name: '快速反击', condition: '3', effect: 'effect=0.4', intro: '断球后有 40% 概率快速反击。进阶可选精准反击（射门加成）或反击身后（单刀）。', pic: '8', turn: 1 },
  '8_1':   { name: '快速反击·进阶', condition: '3', effect: 'effect=1.0&att_p=0.2&pass_p=0.1', intro: '断球后立即发动反击，快速转换攻防节奏。突破+20%、传球+10%', pic: '8', turn: 1 },
  '8_2':   { name: '精准反击', condition: '3', effect: 'effect=1.0,1.0', intro: '后腰断球反击时，给前锋的射门附加拦截值威力。', pic: '8', turn: 1 },
  '8_3':   { name: '反击身后', condition: '3', effect: 'effect=1.0,1.0', intro: '断球后立即反击，并给前锋一次单刀（仅后腰）。', pic: '8', turn: 1 },
  '8_mix':   { name: '快速反击·传奇', condition: '3', effect: 'effect=1.0,0&att_p=0.2&pass_p=0.1', intro: '断球反击+前锋单刀，传奇反击大师。突破+20%、传球+10%', pic: '8', turn: 1 },
  // --- 9 神锋射术 (FORWARD 999999伤害) — 用 slot0.prob ---
  '9':   { name: '神锋射术', condition: '4', effect: 'effect=1.0&kick_p=0.3', intro: '对抗成功后触发，射门+30%。顶级射手的致命一击，穿透门将防守', pic: '9', turn: 1 },
  '9_1':   { name: '神锋射术·进阶', condition: '4', effect: 'effect=1.0&kick_p=0.3', intro: '即使1人防守也能打出致命射门，穿透防线。射门+30%', pic: '9', turn: 1 },
  '9_2':   { name: '神锋射术·回体', condition: '4', effect: 'effect=1.0&kick_p=0.3', intro: '神锋破门后前场全体体力回满，越射越有劲。射门+30%', pic: '9', turn: 1 },
  '9_3':   { name: '神锋射术·溃败', condition: '4', effect: 'effect=1.0&kick_p=0.3', intro: '进球后门将全场体力上限降低，击溃士气。射门+30%', pic: '9', turn: 1 },
  // --- 10 模范球员 (FORWARD 造犯规) — 用 slot0.prob ---
  '10':   { name: '模范球员', condition: '4', effect: 'effect=0.5', intro: '被侵犯造犯规；进阶可给黄牌、后场也造犯规，或倒地后下次进攻体力 200%。', pic: '10', turn: 1 },
  '10_1':   { name: '模范球员·进阶', condition: '4', effect: 'effect=1.0&att_p=0.15&resist_p=0.15', intro: '倒地造犯规对方吃黄牌，以智取胜。突破+15%、对抗+15%', pic: '10', turn: 1 },
  '10_2':   { name: '防守模范', condition: '4', effect: 'effect=0.5', intro: '后场穿戴号码时，有 50% 概率吹罚进攻方犯规，进攻终结并获得黄牌一张。', pic: '10', turn: 1 },
  '10_3':   { name: '模范球员·回体', condition: '4', effect: 'effect=1.0&att_p=0.15&resist_p=0.15', intro: '造犯规后下次进攻体力200%，越造越猛。突破+15%、对抗+15%', pic: '10', turn: 1 },
  // --- 11 灵巧闪躲 (FORWARD 躲避铲球) — 用 slot0.prob ---
  '11':   { name: '灵巧躲避', condition: '4', effect: 'effect=1.0', intro: '点球时躲避铲球，把球护给前锋；后续仍有被抢断风险。', pic: '11', turn: 1 },
  '11_1':   { name: '突破分球', condition: '4', effect: 'effect=1.0', intro: '躲避 1 号位防守伤害后，增加传球值。', pic: '11', turn: 1 },
  '11_2':   { name: '愈挫愈勇', condition: '4', effect: 'effect=1.0&hp=20', intro: '每次触发躲避，恢复自身体力 20%。', pic: '11', turn: 1 },
  '11_3':   { name: '闪转腾挪', condition: '4', effect: 'effect=1.0', intro: '有几率躲避所有防守队员的伤害。', pic: '11', turn: 1 },
  '11_mix':   { name: '灵巧躲避·传奇', condition: '4', effect: 'effect=1.0,0&att_p=0.2&resist_p=0.1', intro: '躲避所有铲球并回复体力，传奇舞者。突破+20%、对抗+10%', pic: '11', turn: 1 },
  // --- 12 大力水手 (DEF_MIDFIELD 拦截) — 用 slot0.prob ---
  '12':   { name: '大力水手', condition: '3', effect: 'effect=0.2', intro: '大力水手界外球；进阶提高触发率、直接投进禁区造单刀，或防对方贴身紧逼。', pic: '12', turn: 1 },
  '12_1':   { name: '大力水手·进阶', condition: '3', effect: 'effect=1.0&intercept_p=0.2&att_p=0.1', intro: '断球后造出界获得界外球权，掌握球权。拦截+20%、突破+10%', pic: '12', turn: 1 },
  '12_2':   { name: '大力水手·单刀', condition: '3', effect: 'effect=1.0&intercept_p=0.2&att_p=0.1', intro: '大力边线球直塞，前锋反越位获得单刀。拦截+20%、突破+10%', pic: '12', turn: 1 },
  '12_3':   { name: '大力防紧逼', condition: '3', effect: 'effect=0.2', intro: '对方触发贴身紧逼时，根据双方突破和抢断值，有 20% 概率不被逼迫转移球，继续带球对抗。', pic: '12', turn: 1 },
  // --- 13 贴身紧逼 (DEF_MIDFIELD 封堵传球) — 用 slot0.prob ---
  '13':   { name: '贴身紧逼', condition: '3', effect: 'effect=1.0', intro: '贴身紧逼逼迫对方传球；进阶降前锋射正、逼传给屠夫或反击队友。', pic: '13', turn: 1 },
  '13_1':   { name: '贴身紧逼·干扰', condition: '3', effect: 'effect=1.0&resist_p=0.2&def_p=0.1', intro: '逼迫对手传球转移，打乱进攻节奏。对抗+20%、抢断+10%', pic: '13', turn: 1 },
  '13_2':   { name: '屠夫配合', condition: '3', effect: 'effect=1.0', intro: '后腰线有屠夫队友时，每次逼迫自己防区的前腰把球传给屠夫球员盯防的前腰。', pic: '13', turn: 1 },
  '13_3':   { name: '反击配合', condition: '3', effect: 'effect=1.0', intro: '后腰线有反击进阶队友时，每次逼迫自己防区的前腰把球传给快速反击队友盯防的前腰。', pic: '13', turn: 1 },
  '13_mix':   { name: '贴身紧逼·传奇', condition: '3', effect: 'effect=1.0&resist_p=0.2&def_p=0.1', intro: '始终盯防当前目标不松懈，如影随形。对抗+20%、抢断+10%', pic: '13', turn: 1 },
  // --- 14 反越位 (DEF_MIDFIELD 造越位) — 用 slot0.prob ---
  '14':   { name: '反越位', condition: '3', effect: 'effect=0.3', intro: '反越位获得单刀。进阶可选择每场触发两次，或在对应球路的反击单刀中封住门将主动技能。', pic: '14', turn: 1 },
  '14_1':   { name: '反越位进阶', condition: '3', effect: 'effect=0.3', intro: '每场比赛可以触发 2 次反越位（触发率 30%）。', pic: '14', turn: 1 },
  '14_2':   { name: '沉着单刀·地', condition: '3', effect: 'effect=0.3', intro: '接应地面反击单刀时，若反越位尚未触发，对方门将本次无法使用主动技能。前锋使用主动技能仍需剩余次数。', pic: '14', turn: 1 },
  '14_3':   { name: '沉着单刀·空', condition: '3', effect: 'effect=0.3', intro: '接应高空反击单刀时，若反越位尚未触发，对方门将本次无法使用主动技能。前锋使用主动技能仍需剩余次数。', pic: '14', turn: 1 },
  '14_mix':   { name: '反越位·传奇', condition: '3', effect: 'effect=1.0&att_p=0.25&kick_p=0.1', intro: '单刀赴会门将禁言，传奇反越位大师。突破+25%、射门+10%', pic: '14', turn: 1 },
  // --- 15 指挥人墙/防守人墙 (DEF_MIDFIELD 任意球) — 用 getEffect("effect",0) ---
  '15':   { name: '指挥人墙', condition: '3', effect: 'effect=1.0', intro: '任意球防守：人墙、门将屏障/减伤；进阶人墙增至 6 人。', pic: '15', turn: 1 },
  '15_1':   { name: '六人人墙', condition: '3', effect: 'effect=1.0', intro: '防守任意球时，人墙人数增加到 6 人。', pic: '15', turn: 1 },
  '15_2':   { name: '门将屏障', condition: '3', effect: 'effect=1.0', intro: '防守任意球时，门将的扑救范围增加。', pic: '15', turn: 1 },
  '15_3':   { name: '任意球防御', condition: '3', effect: 'effect=1.0', intro: '防守任意球时，门将所受的伤害降低。', pic: '15', turn: 1 },
  '15_mix':   { name: '指挥人墙·传奇', condition: '3', effect: 'effect=1.0&def_p=0.2&keep_p=0.1', intro: '6人人墙+门将减伤+扑救范围增大，铜墙铁壁。抢断+20%、守门+10%', pic: '15', turn: 1 },
  // --- 16 清道夫 (DEF_MIDFIELD 补位) — 用 slot0.prob ---
  '16':   { name: '清道夫', condition: '3', effect: 'effect=0.6', intro: '清道夫到无人区补防；进阶可协防、防守成功反击，或给对位前腰伤势。', pic: '16', turn: 1 },
  '16_1':   { name: '清道夫·进阶', condition: '3', effect: 'effect=1.0&def_p=0.25&intercept_p=0.1', intro: '到任意防区协防，无死角覆盖全场。抢断+25%、拦截+10%', pic: '16', turn: 1 },
  '16_2':   { name: '清道夫·反击', condition: '3', effect: 'effect=1.0&def_p=0.25&intercept_p=0.1', intro: '补防断球后发动反击，防守即进攻。抢断+25%、拦截+10%', pic: '16', turn: 1 },
  '16_3':   { name: '清道夫·屠夫', condition: '3', effect: 'effect=1.0&def_p=0.25&intercept_p=0.1', intro: '凶狠铲断，对方体力上限-50%。抢断+25%、拦截+10%', pic: '16', turn: 1 },
  '16_mix': { name: '清道夫·传奇', condition: '3', effect: 'effect=1.0&def_p=0.25&intercept_p=0.1', intro: '到任意防区协防，传奇清道夫。抢断+25%、拦截+10%', pic: '16', turn: 1 },
  // --- 17 人墙干扰 (DEF_MIDFIELD 任意球) — 用 slot0.prob ---
  '17':   { name: '人墙干扰', condition: '3', effect: 'effect=1.0', intro: '本队罚任意球时，在对方人墙中制造空当。', pic: '17', turn: 1 },
  '17_1':   { name: '人墙倒地', condition: '3', effect: 'effect=1.0', intro: '任意球未进，可能造点。', pic: '17', turn: 1 },
  '17_2':   { name: '战术任意球·地', condition: '3', effect: 'effect=1.0', intro: '接人墙队友回传打地面球。', pic: '17', turn: 1 },
  '17_3':   { name: '战术任意球·空', condition: '3', effect: 'effect=1.0', intro: '接人墙队友回传打高空球。', pic: '17', turn: 1 },
  '17_mix':   { name: '人墙干扰·传奇', condition: '3', effect: 'effect=1.0&def_p=0.15&intercept_p=0.1', intro: '倒地造点球+战术配合，传奇人墙大师。抢断+15%、拦截+10%', pic: '17', turn: 1 },
  '17_c':   { name: '人墙干扰·消除', condition: '3', effect: 'effect=1.0', intro: '直接消除整条人墙，破除任意球防守。', pic: '17', turn: 1 },
  // --- 18 抢点补射 (FORWARD 补射) — 用 slot0.prob ---
  '18':   { name: '抢点补射', condition: '4', effect: 'effect=0.8', intro: '抢点补射；进阶可连续补射、定位球补射，或中柱后补空门。', pic: '18', turn: 1 },
  '18_1':   { name: '抢点补射·进阶', condition: '4', effect: 'effect=1.0,1.0&kick_p=0.2&att_p=0.1', intro: '补射被扑后再补，连续抢点不放弃。射门+20%、突破+10%', pic: '18', turn: 1 },
  '18_2':   { name: '抢点补射·定位', condition: '4', effect: 'effect=1.0&kick_p=0.2&att_p=0.1', intro: '任意球/点球被扑也能补射，定位球杀手。射门+20%、突破+10%', pic: '18', turn: 1 },
  '18_3':   { name: '抢点补射·空门', condition: '4', effect: 'effect=1.0&kick_p=0.2&att_p=0.1', intro: '射中门柱后补射空门，运气也是实力。射门+20%、突破+10%', pic: '18', turn: 1 },
  // --- 19 直取要害 (FORWARD 射门增强) — 用 kicke，不需要 effect key ---
  '19':   { name: '直取要害', condition: '4', effect: 'effect=0.7&kicke=0.7', intro: '推射/头球额外 70% 射正；进阶舍威求证、门柱先生或推射回体。', pic: '19', turn: 1 },
  '19_1':   { name: '直取要害·进阶', condition: '4', effect: 'intercept_p=0.2&att_p=0.1', intro: '断球后直插要害，精准打击对方软肋。拦截+20%、突破+10%', pic: '19', turn: 1 },
  '19_2':   { name: '直取要害·门柱', condition: '4', effect: 'intercept_p=0.2&att_p=0.1', intro: '射门时门柱命中率-15%，减少运气因素。拦截+20%、突破+10%', pic: '19', turn: 1 },
  '19_3':   { name: '直取要害·回体', condition: '4', effect: 'intercept_p=0.2&att_p=0.1', intro: '首次推射/头球进球后体力回满，越射越猛。拦截+20%、突破+10%', pic: '19', turn: 1 },
  // --- 20 威力大增 (FORWARD 射门) — 用 slot0.prob ---
  '20':   { name: '威力大增', condition: '4', effect: 'effect=0.2&kick_p=0.125', intro: '抽射或凌空攻门威力额外增加 20%。可进修威力进阶、点球手或抽射回体。', pic: '20', turn: 1 },
  '20_1':   { name: '威力大增·进阶', condition: '4', effect: 'effect=1.0&kick_p=0.25&att_p=0.1', intro: '混乱中大力射门，乱战一击致命。射门+25%、突破+10%', pic: '20', turn: 1 },
  '20_2':   { name: '威力大增·点球', condition: '4', effect: 'effect=1.0&kick_p=0.25&att_p=0.1', intro: '抽射或凌空攻门威力额外增加 10%。比赛中获判点球时主罚。门将扑对方向也要靠小纸条才有机会扑出。点球大战中此特效不生效。', pic: '20', turn: 1 },
  '20_3':   { name: '威力大增·回体', condition: '4', effect: 'effect=1.0&kick_p=0.25&att_p=0.1', intro: '首次抽射/凌空进球后门将体力回满。射门+25%、突破+10%', pic: '20', turn: 1 },
  // ima 004:24–30，6e6cd7d8:19–25 只取 effect 首项乘基础伤害。029:29–32 补充小纸条例外。
  '20_mix':   { name: '威力大增·传奇', condition: '4', effect: 'effect=0.2&kick_p=0.25&att_p=0.1', intro: '抽射或凌空攻门威力额外增加 20%。比赛中获判点球时主罚，可被扑对方向的小纸条克制。点球大战中此特效不生效。首次进球后，己方后卫和门将回满体力。', pic: '20', turn: 1 },
  // --- 21 卧草战术 (DEF_MIDFIELD 拖延时间) — 用 getEffect("effect",0) 作时间阈值 ---
  '21':   { name: '卧草战术', condition: '3', effect: 'effect=82.5', intro: '卧草拖延时间；进阶提前卧草、平局躺到结束，或对方反击回合也能卧。', pic: '21', turn: 1 },
  '21_1':   { name: '卧草战术·领先', condition: '3', effect: 'effect=1.0&def_p=0.15&resist_p=0.15', intro: '己方领先时倒地拖延时间，锁定胜局。抢断+15%、对抗+15%', pic: '21', turn: 1 },
  '21_2':   { name: '卧草战术·机智', condition: '3', effect: 'effect=1.0&def_p=0.15&resist_p=0.15', intro: '自主决定是否装死拖延，见机行事。抢断+15%、对抗+15%', pic: '21', turn: 1 },
  '21_3':   { name: '卧草战术·反击卧', condition: '3', effect: 'effect=1.0&def_p=0.15&resist_p=0.15', intro: '对手反击回合也能倒地拖延，攻守皆可。抢断+15%、对抗+15%', pic: '21', turn: 1 },
  // --- 22 果断出击 (GK 出击) — 用 kicke，不需要 effect key ---
  '22':   { name: '果断出击', condition: '0', effect: 'effect=0.2', intro: '出击降低对方射正；进阶减 25%、打飞后嘲讽再减，或乱中取胜也能扑。', pic: '22', turn: 1 },
  '22_1':   { name: '果断出击·进阶', condition: '0', effect: 'keep_p=0.25&def_p=0.1', intro: '出击化解单刀，果断判断时机精准。守门+25%、抢断+10%', pic: '22', turn: 1 },
  '22_2':   { name: '果断出击·嘲讽', condition: '0', effect: 'keep_p=0.25&def_p=0.1', intro: '出击后嘲讽干扰对方心态，心理战大师。守门+25%、抢断+10%', pic: '22', turn: 1 },
  '22_3':   { name: '果断出击·扑乌龙', condition: '0', effect: 'keep_p=0.25&def_p=0.1', intro: '出击扑出乌龙球，化解自家危机。守门+25%、抢断+10%', pic: '22', turn: 1 },
  '22_mix':   { name: '果断出击·传奇', condition: '0', effect: 'keep_p=0.25&def_p=0.1', intro: '出击化解单刀+扑乌龙，传奇出击门将。守门+25%、抢断+10%', pic: '22', turn: 1 },
  // --- 23 RP爆发 (GK 门柱保命) — 352c0ab7 将 effect 加到门柱概率，原服加成未知，留空走原包基础判定。 ---
  '23':   { name: 'RP爆发', condition: '0', effect: '', intro: '门柱保命；进阶分别针对神锋、溃败、穿裆，被破门后触发不同保命效果。', pic: '23', turn: 1 },
  '23_1':   { name: '神锋杀手', condition: '0', effect: '', intro: '防守神锋：对方神锋把门将打死后必定触发，球中门柱；进阶效果每场 1 次。', pic: '23', turn: 1 },
  '23_2':   { name: '溃败杀手', condition: '0', effect: '', intro: '防守溃败：对方溃败射门/倒钩把门将打死后，无视后续扣血；每场 1 次。', pic: '23', turn: 1 },
  '23_3':   { name: '胯下不辱', condition: '0', effect: '', intro: '防守穿裆：对方穿裆射门/头球把门将打死后，守方全体体力回满；每场 1 次。', pic: '23', turn: 1 },
  // --- 29 神锋郜林 (FORWARD 与9号共享引擎类) — 用 slot0.prob ---
  '29':   { name: '神锋郜林', condition: '4', effect: 'effect=1.0&kick_p=0.3', intro: '对抗成功后触发，射门+30%。无视门将防御，999999伤害', pic: '29', turn: 1 },
};

// 号码技能名称按 docs/号码技能手册.md 校正（旧表不少变体名是臆造的，和手册/客户端字节码对不上）
(function fixNumSkillNames() {
  const FIX = {
    '2_1': '频繁插上', '2_2': '积极进攻', '2_3': '能攻善守',
    '3_1': '边路走廊', '3_2': '攻防好手', '3_3': '超级边卫',
    '4_1': '后场进阶', '4_2': '进球申诉', '4_3': '后场中坚',
    '5_2': '解围反击', '5_3': '空中干扰',
    '6_2': '预判反击', '6_3': '压制射门',
    '7_1_1': '全能7号', '7_1_2': '张弓搭箭', '7_1_3': '乱中高手',
    '7_2_1': '全能7号', '7_2_2': '张弓搭箭', '7_2_3': '乱中高手',
    '8_1': '反击进阶', '8_2': '精准反击', '8_3': '反击身后',
    '9_1': '神锋进阶', '9_2': '神锋回体', '9_3': '溃败神锋',
    '10_1': '模范进阶', '10_2': '防守模范', '10_3': '模范回体',
    '11': '灵巧躲避', '11_1': '突破分球', '11_2': '愈挫愈勇', '11_3': '闪转腾挪',
    '12_1': '大力进阶', '12_2': '大力单刀', '12_3': '大力防紧逼',
    '13_1': '贴身干扰', '13_2': '屠夫配合', '13_3': '反击配合',
    '14_1': '反越位进阶', '14_2': '沉着单刀·地', '14_3': '沉着单刀·空',
    '15': '指挥人墙', '15_1': '六人人墙', '15_2': '门将屏障', '15_3': '任意球防御',
    '16_1': '清道夫进阶', '16_2': '进攻清道夫', '16_3': '屠夫',
    '17_1': '人墙倒地', '17_2': '战术任意球·地', '17_3': '战术任意球·空',
    '18_1': '补射进阶', '18_2': '定位补射', '18_3': '空门补射',
    '19_1': '舍威求证', '19_2': '门柱先生', '19_3': '推射回体',
    '20_1': '威力进阶', '20_2': '点球手', '20_3': '抽射回体',
    '21_1': '卧草进阶', '21_2': '机智卧草', '21_3': '反击卧草',
    '22_1': '出击进阶', '22_2': '出击嘲讽', '22_3': '乱中出击',
    '23_1': '神锋杀手', '23_2': '溃败杀手', '23_3': '胯下不辱',
  };
  for (const [k, name] of Object.entries(FIX)) {
    if (NUM_SKILLS[k]) NUM_SKILLS[k].name = name;
  }
  // 号码技能基础描述按 ima 115/116/100/106/107/108/079/080 校正；
  // 数值仍按 effect 当前等级缩放（renderSkillIntro 会替换百分比）。
  const INTRO = {
    '1': '每次选择扑救提升守门值；进阶可扑住后反击，或直接拿住出其不意、不给补射。',
    '2': '在后卫位置可将自身 80% 属性用于提升控球率。进阶可在任意位置插上，或与前腰二过一。',
    '3': '在后卫位置可将自身 80% 属性用于提升控球率。进阶可全场插上或与前腰二过一。',
    '4': '20% 概率造越位；进阶可让被越位方前腰传球值下降，或改为全后卫/后腰拦截加成。',
    '5': '40% 概率高空球解围，最多 1 次；进阶可解围后反击，或整场降低对方弹跳。',
    '6': '40% 概率破坏地面球，最多 1 次；进阶可预判后反击，或整场降低对方射门。',
    '7': '传球触发乱中取胜、射门触发出其不意；进阶可全能7号、乱中高手或张弓搭箭。',
    '8': '断球后有 40% 概率快速反击。进阶可选精准反击（射门加成）或反击身后（单刀）。',
    '9': '对抗成功后射门+30%；进阶可 1 后卫也触发、进球回满前场体力，或降低门将体力上限。',
    '10': '50% 概率被侵犯造犯规；进阶可给黄牌、后场也造犯规，或倒地后下次进攻体力 200%。',
    '11': '50% 概率点球时躲避铲球；进阶可突破分球、每次躲避回 20% 体力，或躲避所有防守。',
    '12': '大力水手界外球；进阶提高触发率、直接投进禁区造单刀，或防对方贴身紧逼。',
    '13': '贴身紧逼逼迫对方传球；进阶降前锋射正、逼传给屠夫或反击队友。',
    '14': '反越位获得单刀。进阶可选择每场触发两次，或在对应球路的反击单刀中封住门将主动技能。',
    '15': '任意球防守：人墙、门将屏障/减伤；进阶人墙增至 6 人。',
    '16': '60% 概率清道夫补防；进阶可协防、防守成功反击，或给对位前腰伤势。',
    '17': '本队罚任意球时，在对方人墙中制造空当。',
    '18': '抢点补射；进阶可连续补射、定位球补射，或中柱后补空门。',
    '19': '推射/头球额外 70% 射正；进阶舍威求证、门柱先生或推射回体。',
    '20': '抽射或凌空攻门威力额外增加 20%。可进修威力进阶、点球手或抽射回体。',
    '21': '82.5 分钟卧草拖延时间；进阶提前卧草、平局躺到结束，或对方反击回合也能卧。',
    '22': '出击降低对方射正；进阶减 25%、打飞后嘲讽再减，或乱中取胜也能扑。',
    '23': '门柱保命；进阶分别针对神锋、溃败、穿裆，被破门后触发不同保命效果。',
  };
  for (const [k, intro] of Object.entries(INTRO)) {
    if (NUM_SKILLS[k]) NUM_SKILLS[k].intro = intro;
  }

  // 号码技能三个进阶分支的官方描述（ima 100/106/107/108/115/116/079/080）。
  // 旧配置是“进阶/自由/终极”这类泛化文案，玩家看起来三个分支没区别；这里逐条换成原文机制。
  const BRANCH_INTRO = {
    '1_1': '每次选择扑救额外增加 30% 守门值。',
    '1_2': '每次扑救额外增加 25% 守门值；如果扑住，20% 概率触发反击。',
    '1_3': '每次选择扑救额外增加 25% 守门值；出其不意没破门时 50% 概率不触发抢点补射。',
    '2_1': '后卫位置也可将自身 90% 属性用于提升控球率。',
    '2_2': '任意位置都可将自身 80% 属性用于提升控球率。',
    '2_3': '后卫位置也可将自身 80% 属性用于提升控球率，15% 概率插上前场配合前腰二过一。',
    '3_1': '后卫位置也可将自身 90% 属性用于提升控球率。',
    '3_2': '任意位置都可将自身 80% 属性用于提升控球率；在中场算一次基础战斗力，算一次技能。',
    '3_3': '后卫位置也可将自身 80% 属性用于提升控球率，15% 概率插上前场配合前腰二过一；没有防守队员时不会触发。',
    '4_1': '20% 概率造成对方前锋越位，后卫越少效果越好；越位后对方传球前腰传球值降低 20%。',
    '4_2': '抢点补射进球后，有 50% 概率申诉对方越位，取消进球。',
    '4_3': '原号码不再造越位，但所有后卫、后腰拦截值提高 20%。',
    '5_1': '40% 概率破坏高空球，之后还有 20% 概率触发第二次解围。',
    '5_2': '40% 概率破坏高空球并发动反击。',
    '5_3': '40% 概率破坏高空球，该前锋整场比赛弹跳值降低 20%。',
    '6_1': '40% 概率破坏地面球，之后还有 20% 概率触发第二次预判。',
    '6_2': '40% 概率破坏地面球并发动反击。',
    '6_3': '40% 概率破坏地面球，该前锋整场比赛射门值降低 20%。',
    '7_1_1': '前锋位置面对 3 人防守时 20% 触发乱中取胜；前腰无人防守时 60% 触发出其不意。',
    '7_2_1': '前锋位置面对 3 人防守时 20% 触发乱中取胜；前腰无人防守时 60% 触发出其不意。',
    '8_1': '断球后 40% 概率立刻发动反击，额外获得一次进攻机会；一场比赛最多触发 2 次。',
    // ima 106 为早期传球描述。两包 ae4c1a0f、abfb6fb0 实际把拦截值加到前锋射门面板。
    '8_2': '后腰断球后有 40% 概率立即反击。前锋射门时，按断球队员的拦截值附加威力。',
    '8_3': '断球后 40% 概率立刻反击，并给前锋一次单刀球机会；只有后腰起效。',
    '9_1': '神锋面对 1 个后卫防守时也可以触发。',
    '9_2': '神锋触发且进球后，回满所有前场球员的体力。',
    '9_3': '神锋触发且进球后，对方门将之后比赛体力上限下降 20%。',
    '10_1': '50% 概率触发模范球员后，对方球员还会受到黄牌警告。',
    '10_2': '后场穿戴号码时，有 50% 概率吹罚进攻方犯规，进攻终结并获得黄牌一张。',
    '10_3': '50% 概率触发模范球员，造犯规成功后体力恢复至上限的 200%。',
    '11_1': '50% 概率触发闪避，并额外增加 30% 传球值。',
    '11_2': '50% 概率触发闪避，每次恢复自身体力 20%。',
    '11_3': '40% 概率躲避所有防守队员的伤害。',
    '12_1': '大力水手触发概率从 20% 提高到 35%。',
    '12_2': '大力水手触发时可以直接把球投进禁区，让前锋直接反越位形成一次单刀。',
    '12_3': '对方触发贴身紧逼时，根据双方突破和抢断值，有 20% 概率不被逼迫转移球，继续带球对抗。',
    '13_1': '原号码技能失效，降低前锋 20% 射正率。',
    '13_2': '后腰线有屠夫队友时，每次逼迫自己防区的前腰把球传给屠夫球员盯防的前腰。',
    '13_3': '后腰线有反击进阶队友时，每次逼迫自己防区的前腰把球传给快速反击队友盯防的前腰。',
    '14_1': '每场比赛可以触发 2 次反越位（触发率 30%）。',
    // a643800c、958e4004：同一主动技能次数池。旧预告 079 的额外一次未在两版回放中出现。
    '14_2': '沉着单刀·地：接应地面反击单刀时，若反越位尚未触发，对方门将本次无法使用主动技能。前锋使用主动技能仍需剩余次数。',
    '14_3': '沉着单刀·空：接应高空反击单刀时，若反越位尚未触发，对方门将本次无法使用主动技能。前锋使用主动技能仍需剩余次数。',
    '15_1': '防守任意球时，派出的人墙人数达到 6 人。',
    '15_2': '防守任意球时，门将的扑救范围增加。',
    '15_3': '防守任意球时，门将所受的伤害降低。',
    '16_1': '60% 概率对无人防守区域补防，并有概率到有人防守区域协助防守。',
    '16_2': '60% 概率对无人防守区域补防；防守成功则触发快速反击。',
    '16_3': '60% 概率补防；每场第一次防守的前腰，按防守人数给轻/中/重伤（1/2/3 后腰）。',
    '17_1': '任意球未进，可能造点。',
    '17_2': '接人墙队友回传打地面球。',
    '17_3': '接人墙队友回传打高空球。',
    '18_1': '出其不意触发后 80% 概率补射；补射被门将扑出后，还有 15% 概率继续补射。',
    '18_2': '出其不意触发后 80% 概率补射；任意球或点球被门将扑出后，也有 50% 概率补射。',
    '18_3': '出其不意触发后 80% 概率补射；击中门柱后，也有 50% 概率补射。',
    '19_1': '每次推射或头球攻门，额外增加 70% 射正率，但威力降低 10%。',
    '19_2': '每次推射或头球攻门，额外增加 10% 射正率；门柱概率降低 15%。',
    '19_3': '每次推射或头球攻门，额外增加 10% 射正率；第一次推射/头球进球时体力回复 100%。',
    '20_1': '每次抽射或凌空攻门，额外增加 20% 射门/高空威力，射正率降低 25%。',
    '20_2': '抽射或凌空攻门威力额外增加 10%。比赛中获判点球时主罚。门将扑对方向也要靠小纸条才有机会扑出。点球大战中此特效不生效。',
    '20_3': '每次抽射或凌空攻门额外增加 10% 威力；第一次抽射/凌空进球时门将体力回复 100%。',
    '21_1': '再次提前卧草可触发的时间（81 分钟即触发）。',
    '21_2': '在可触发时间段内平局时触发；可站起来继续比赛，也可直接躺到结束（按赛制看点球）。',
    '21_3': '在可触发时间段内，对方反击回合也能触发卧草。',
    '22_1': '果断出击进阶：减少 25% 射正。',
    '22_2': '除果断出击 -20% 射正外，对方打飞时有概率触发嘲讽，再造成 -5% 射正。',
    '22_3': '除果断出击 -20% 射正外，对方触发乱中取胜也能扑出；不点出击也可触发。',
    '23_1': '防守神锋：对方神锋把门将打死后必定触发，球中门柱；进阶效果每场 1 次。',
    '23_2': '防守溃败：对方溃败射门/倒钩把门将打死后，无视后续扣血；每场 1 次。',
    '23_3': '防守穿裆：对方穿裆射门/头球把门将打死后，守方全体体力回满；每场 1 次。',
  };
  for (const [k, intro] of Object.entries(BRANCH_INTRO)) {
    if (NUM_SKILLS[k]) NUM_SKILLS[k].intro = intro;
  }

  // 数值来源：高手游 2017-07-19《最佳阵容所有号码进阶点评》给出各分支的最终百分比
  // （https://m.gaoshouyou.com/zjzr/gonglue/83782），和 37 网游 2016-12-29 的点评互相印证。
  // 客户端反编译文件只有行为类/effect key，没有服务端技能数值表；这些值是网上唯一能查到的成表数据。
  // 2026-11-01 用户口径：进阶技能没有升级、进修获取即最终值 → 这里直接填最终值，
  // computeEffectByLevel 对 _数字/_mix 的进阶 action 不再按等级缩放。
  const EFFECT_FIX = {
    // 2026-11-01 用户口径：进阶技能「没有升级，只需要进修获取」，所以这里直接填**满级最终值**，
    // computeEffectByLevel 对带 _数字/_mix 的进阶 action 不再做等级缩放。
    '1_1': 'keep_p=0.30', '1_2': 'keep_p=0.25', '1_3': 'keep_p=0.25',
    // ima-sync/cards/37_series.json 卡纳瓦罗、卡福、罗伯特卡洛斯投稿记载基础 80%，未见原服分级表。
    '2': 'effect=0.8', '3': 'effect=0.8',
    '2_1': 'effect=0.9', '2_2': 'effect=0.8', '2_3': 'effect=0.8,0.15',
    '3_1': 'effect=0.9', '3_2': 'effect=0.8', '3_3': 'effect=0.8,0.15',
    // 原包 011e0580.addEffectByPair 直接相加，对手减益必须传负值。见 ima 087、100、107。
    '4_1': 'effect=0.2&pass_p=-0.2', '4_2': 'effect=0.5', '4_3': 'effect=1.0&intercept_p=0.2',
    '5_1': 'effect=0.4,0.2', '5_2': 'effect=0.4', '5_3': 'effect=0.4&resist_p=-0.2',
    '6_1': 'effect=0.4,0.2', '6_2': 'effect=0.4', '6_3': 'effect=0.4&kick_p=-0.2',
    '7_1_1': 'effect=0.2,0.6', '7_1_2': 'effect=0.6', '7_1_3': 'effect=0.2',
    '7_2_1': 'effect=0.2,0.6', '7_2_2': 'effect=0.6', '7_2_3': 'effect=0.2',
    // da059e62、8b56fa93 触发后均乘以 effect 第二项。8_3 和旧档 8_mix 缺原服系数，
    // 补零只关闭无依据的附加伤害，保留原触发参数、追加回合和 8_2 的既有双值。
    '8_1': 'effect=0.4', '8_2': 'effect=0.4,1.0', '8_3': 'effect=0.4,0',
    // 07895ef8 读取第二项作为门将上限扣减比例（ima 080），第一项沿用原触发值。
    '9_3': 'effect=1.0,0.2',
    '10_1': 'effect=0.5', '10_2': 'effect=0.5', '10_3': 'effect=0.5&hp_p=2',
    '11': 'effect=0.5', '11_1': 'effect=0.5&pass_p=0.3', '11_2': 'effect=0.5&hp_p=0.2', '11_3': 'effect=0.4',
    '12': 'effect=0.2', '12_1': 'effect=0.35', '12_2': 'effect=0.2', '12_3': 'effect=0.2',
    '13_1': 'effect=1.0&kicke=-0.2',
    '14_1': 'effect=0.3', '14_2': 'effect=0.3', '14_3': 'effect=0.3',
    '16_1': 'effect=0.6,0.6', '16_2': 'effect=0.6', '16_3': 'effect=0.6',
    // 97bea6d0 使用第二项。18_2 图集标 25%，版本未定，保留现有回包的 50%。
    '18_1': 'effect=0.8,0.15', '18_2': 'effect=0.8,0.5', '18_3': 'effect=0.8,0.5',
    '19_1': 'effect=0.7&kicke=0.7', '19_2': 'effect=0.1&kicke=0.1&menzhu=-0.15', '19_3': 'effect=0.1&kicke=0.1',
    '20_1': 'effect=0.2&kick_p=0.125&kicke=-0.25', '20_2': 'effect=0.1&kick_p=0.025', '20_3': 'effect=0.1&kick_p=0.025',
    '21': 'effect=82.5', '21_1': 'effect=81', '21_2': 'effect=82.5', '21_3': 'effect=82.5',
    '22': 'effect=0.2', '22_1': 'effect=0.25', '22_2': 'effect=0.2,0.05', '22_3': 'effect=0.2',
  };
  for (const [k, effect] of Object.entries(EFFECT_FIX)) {
    if (NUM_SKILLS[k]) NUM_SKILLS[k].effect = effect;
  }
  // TriggerNumSkill.canPlaySkill 检查球员当前站位，见原包 71cac006、c3f5337f 和 ima 082/084/087/115。
  const lines = { 3: '1', 4: '1', 5: '1', 6: '1', 8: '2', 11: '3,4', 13: '2', 14: '4', 16: '2' };
  for (const [action, skill] of Object.entries(NUM_SKILLS)) {
    const line = lines[action.split('_')[0]];
    if (line) skill.condition = line;
    if (action === '2_2' || action === '3_2') skill.condition = '0,1,2,3,4';
    if (/^7_[12]_1$/.test(action)) skill.condition = '3,4';
    if (action === '7_2' || /^7_[12]_2$/.test(action)) skill.condition = '3';
  }
})();

// ============================================================
// 按技能家族分组，每组含 base + 变体
// effect 格式: "stat_p=value&kicke=value" (百分比修饰 + 消耗)
//
// ┌─────────────────────────────────────────────────────────────┐
// │                    主动技能系统完整说明                        │
// ├─────────────────────────────────────────────────────────────┤
// │                                                             │
// │  一、触发条件（condition 字段）                                │
// │    condition 同时承载位置条件和球状态条件：                      │
// │    - 位置码 "0"-"4"：0=门将 1=后卫 2=后腰 3=前腰 4=前锋       │
// │    - 球状态码 "5"-"7"：5=地面球 6=高空球 7=特殊(门将扑救)       │
// │    判定优先级：先匹配位置码 → 再匹配球状态码                     │
// │    位置码 0-4 与球状态码 5-7 天然不冲突                         │
// │                                                             │
// │  二、触发概率（calcActiveSkillProb）                           │
// │    概率不随强化等级变化，仅取决于位置和技能类型：                  │
// │    - 门将(line=0) 或 前锋(line=4)：100%                       │
// │    - CCD/JZCQ 系列（任意位置）：100%                           │
// │    - 其他中场位置的主动技能：50%                                │
// │                                                             │
// │  三、强化等级对属性加成的影响（scaleEffectByLevel）              │
// │    公式：scale = 1 + (lv - 1) × 0.05                         │
// │    - 只缩放 _p 后缀的百分比键（resist_p, att_p, kick_p 等）     │
// │    - 不缩放 kicke（体力消耗）和其他绝对值                       │
// │    - Lv1=100%  Lv5=120%  Lv10=145%  Lv11=150%  Lv20=195%    │
// │    示例：resist_p=0.29 在 Lv11 时变为 0.29×1.5=0.435          │
// │                                                             │
// │  四、进化系统（强化等级驱动）                                   │
// │    - EVOLVE_LEVEL=11：技能满级后自动进化为第一个变体              │
// │    - LEGEND_LEVEL=22：解锁极技能（额外使用次数）                 │
// │    进化链示例：                                                │
// │      CCD → CCD_JQ → CCD_JQ_1                                 │
// │      TQBK → TQBK_CD → TQBK_CD_1                    │
// │    进化只改变 action 映射的 Class，effect 数值由配置表决定        │
// │    基础变体 stat_p=0.29，进阶 _1 变体 stat_p=0.35（+20.7%）    │
// │                                                             │
// │  五、变体技能系统（玩家选择）                                   │
// │    - ADVANCE_UNLOCK_LV=11：技能满级后解锁变体选择                │
// │    - 每个家族有 3-4 个可选变体，玩家选择一个激活                  │
// │    - 变体有独立的训练进度（upgradeSkill 数组）                   │
// │    - 选中的变体存入 activeVariant 字段                         │
// │                                                             │
// │  六、极技能（传奇技能）机制                                     │
// │    - 解锁条件：realStar >= 22（觉醒系统）                       │
// │    - 效果：extraActiveSkillTimes > 0                          │
// │    - 正常主动技能一场比赛只能用一次（用后 SKILL_STATE_3）         │
// │    - 极技能可额外使用 N 次（N = skillAwake 值）                 │
// │    - 使用优先级：freeActiveSkill → extraActiveSkillTimes → 消耗 │
// │                                                             │
// │  七、CCD/JZCQ 特殊机制                                        │
// │    - 这两个是唯一的位置限定技能（condition="3"，仅前腰可用）      │
// │    - 使用后不消耗状态（slot7=false），可重复使用                  │
// │    - 其他主动技能使用后进入 SKILL_STATE_3（已用完）               │
// │                                                             │
// │  八、GK 专属技能（condition="7"）                               │
// │    - 浴火重生：体力回复 29%（对付中等前锋大杀器，BT前锋占下风）│
// │    - 门墙：守门 +29%（对付BT前锋很实用）                       │
// │    - 激光笔：守门 +29%（减命中，面对头球容易不起作用）          │
// │    - 仅在门将扑救时触发（STEP_SHOOT_GKRESIST_AFTER）            │
// │                                                             │
// │  九、前锋地空路线                                               │
// │    - 平地前锋：主射门(kick)，技能=精准抽射/暴力抽射/暴力突破   │
// │    - 高空前锋：主对抗(resist)，技能=头球暴扣/倒挂金钩/嗜血     │
// │    - 前腰必须匹配：平地前锋配精准长传，高空前锋配长传冲吊      │
// │    - 不匹配时技能无法触发，属性打折                             │
// │                                                             │
// └─────────────────────────────────────────────────────────────┘
// ============================================================
// 旧卡的拼音基础名与客户端动作同义。选定进修前，显示、成长和实战都用基础码。
const ACTIVE_BASE_ALIAS = {
  menqiang: 'YDM', yuhuo_chongsheng: 'CXZR', jiguangbi: 'HWX',
  qiangduan: 'JZQD', changchuan: 'CCCD', baoli_tupo: 'MSTP', zhisai: 'JZCQ',
  touqiu_baokou: 'TQBK', jingzhun_choushe: 'JZCS', jiashuai: 'JS',
  daogua_jingou: 'DGJG', baoli_choushe: 'BLCS',
};
function baseActiveAction(action) {
  return Object.hasOwn(ACTIVE_BASE_ALIAS, action) ? ACTIVE_BASE_ALIAS[action] : action;
}

// 另有单独命名的分支和特殊动作，不作为基础名归并。
const ACTION_REMAP = {
  ...ACTIVE_BASE_ALIAS,
  'zuse': 'BLCS_KB', 'shufu_weiqiu': 'CCCD_SF',
  'SXTQ': 'BLCS_SX',         'GJCL': 'MSTP_MS',
};

const ACTIVE_SKILLS = {
  // CCCD 长传冲吊，默认高空球。
  // 2026-12-11 对齐 docs/主动技能进阶_图文佐证_2026-10-29.md §3.6 官方截图 + 客户端 Shufuweiqiu/Shimingbida/Cuibujifang 类
  'CCCD':        { name: '长传冲吊',       action: 'CCCD', condition: '3',  effect: 'pass_p=0.10&kicke=0.3',                 pic: '1003' , intro: '通过高空球将球传给前锋，同时提升 10% 传球值', passType: '6', },
  'CCCD_CS':     { name: '猝不及防',       condition: '3',  effect: 'pass_p=0.10&kicke=0.3&effect=1.0',      pic: '1003' , intro: '若对方后腰体力耗尽，下回合无法参与防守', passType: '6', },
  'CCCD_CS_1':   { name: '猝不及防',       condition: '3',  effect: 'pass_p=0.10&kicke=0.3&effect=1.0',      pic: '1003' , intro: '若对方后腰体力耗尽，下回合无法参与防守（极）', passType: '6', },
  'CCCD_JQ':     { name: '使命必达',       condition: '3',  effect: 'pass_p=0.10&kicke=0.10',                pic: '1003' , intro: '前锋射正率额外 +10%', passType: '6', },
  'CCCD_JQ_1':   { name: '使命必达',       condition: '3',  effect: 'pass_p=0.10&kicke=0.15',                pic: '1003' , intro: '前锋射正率额外 +15%（极）', passType: '6', },
  'CCCD_SF':     { name: '手术刀传球',     condition: '3',  effect: 'pass_p=0.10&pass_e=0.2&effect=0.2',     pic: '1003' , intro: '传球值的 20% 转换成射门威力给前锋加成', passType: '6', },
  'CCCD_SF_1':   { name: '手术刀传球',     condition: '3',  effect: 'pass_p=0.10&pass_e=0.25&effect=0.25',   pic: '1003' , intro: '传球值的 25% 转换成射门威力给前锋加成（极）', passType: '6', },

  // ---- JZCS 精准抽射家族 (对抗时触发，condition=5) ---- 平地前锋首选，加命中加威力
  // 2026-12-11 对齐 §3.3 截图 + Jiachuanzhenshe(bb61e1a6) 读 getEffect("effect",0)=0.6
  'JZCS':        { name: '精准抽射',       action: 'JZCS', condition: '5',  effect: 'kick_p=0.28&kicke=0.3',                 pic: '3015' , intro: '精准抽射：此次射门增加28%射门值' },
  'JZCS_CD':     { name: '穿裆射门',       condition: '5',  effect: 'kick_p=0.28&kicke=0.3',                 pic: '3015' , intro: '+39% 射门值；破门则全队受到鼓舞，体力值回满' },
  'JZCS_CD_1':   { name: '穿裆射门',       condition: '5',  effect: 'kick_p=0.28&kicke=0.3',                 pic: '3015' , intro: '+39% 射门值，破门后全队体力恢复至上限的120%（极）' },
  'JZCS_HX':     { name: '弧线射门',       condition: '5',  effect: 'kick_p=0.28&kicke=0.3',                 pic: '3015' , intro: '+39% 射门值、30% 射正率，射正率溢出的部分转化为射门威力' },
  'JZCS_HX_1':   { name: '弧线射门',       condition: '5',  effect: 'kick_p=0.28&kicke=0.3',                 pic: '3015' , intro: '+39% 射门值、30% 射正率，射正率溢出的部分转化为射门威力（极）' },
  'JZCS_JS':     { name: '假射真传',       condition: '5',  effect: 'kick_p=0.28&kicke=0.3&effect=0.6',      pic: '3015' , intro: '佯装射门，将球分给锋线搭档，接球前锋获得自己射门值 60% 的威力加成' },
  'JZCS_JS_1':   { name: '假射真传',       condition: '5',  effect: 'kick_p=0.28&kicke=0.3&effect=0.7',      pic: '3015' , intro: '佯装射门，将球分给锋线搭档，接球前锋获得自己射门值 70% 的威力加成（极）' },

  // JZCQ 地面直塞，默认地面球。
  // 2026-12-11 对齐 §3.7 官方截图：舒服喂球 / 精确制导 / 传身后球
  'JZCQ':        { name: '地面直塞',       action: 'JZCQ', condition: '3',  effect: 'pass_p=0.10&kicke=0.3',                 pic: '3007' , intro: '通过地面球将球传给前锋，同时提升 10% 传球值', passType: '5', },
  'JZCQ_SM':     { name: '精确制导',       condition: '3',  effect: 'pass_p=0.10&kicke=0.10',                pic: '3007' , intro: '前锋射正率额外 +10%', passType: '5', },
  'JZCQ_SM_1':   { name: '精确制导',       condition: '3',  effect: 'pass_p=0.10&kicke=0.15',                pic: '3007' , intro: '前锋射正率额外 +15%（极）', passType: '5', },
  'JZCQ_SS':     { name: '舒服喂球',       condition: '3',  effect: 'pass_p=0.10&pass_e=0.2&effect=0.2',     pic: '3007' , intro: '传球值的 20% 转换成高空威力给前锋加成', passType: '5', },
  'JZCQ_SS_1':   { name: '舒服喂球',       condition: '3',  effect: 'pass_p=0.10&pass_e=0.25&effect=0.25',   pic: '3007' , intro: '传球值的 25% 转换成高空威力给前锋加成（极）', passType: '5', },
  'JZCQ_CB':     { name: '传身后球',       condition: '3',  effect: 'pass_p=0.10&kicke=0.3&effect=1.0',      pic: '3007' , intro: '若对方后腰体力耗尽，下回合无法参与防守', passType: '5', },
  'JZCQ_CB_1':   { name: '传身后球',       condition: '3',  effect: 'pass_p=0.10&kicke=0.3&effect=1.0',      pic: '3007' , intro: '若对方后腰体力耗尽，下回合无法参与防守（极）', passType: '5', },

  // ---- JZQD 精准抢断家族 (对抗时触发，condition=5) ----
  // 2026-12-11 对齐 §3.8 官方截图：坚定信心(30%吸血) / 后防领袖 / 正义申诉(40%)
  'JZQD':        { name: '精准抢断',       action: 'JZQD', condition: '5',  effect: 'resist_p=0.17&kicke=0.3&effect=1.0',    pic: '3001' , intro: '精准抢断：使此次铲球额外提升17%抢断值' },
  'JZQD_JD':     { name: '坚定信心',       condition: '5',  effect: 'resist_p=0.17&kicke=0.3&effect=0.3',    pic: '3001' , intro: '+28% 抢断值，并将本次铲球伤害的 30% 转化为体力补充给自己' },
  'JZQD_JD_1':   { name: '坚定信心',       condition: '5',  effect: 'resist_p=0.17&kicke=0.3&effect=0.4',    pic: '3001' , intro: '+28% 抢断值，并将本次铲球伤害的 40% 转化为体力补充给自己（极）' },
  'JZQD_HF':     { name: '后防领袖',       condition: '5',  effect: 'resist_p=0.10&intercept_p=0.28&kicke=0.3', pic: '3001' , intro: '本次防守回合中，指挥其他防区的队友来自己区域协同防守' },
  'JZQD_HF_1':   { name: '后防领袖',       condition: '5',  effect: 'resist_p=0.10&intercept_p=0.36&kicke=0.3', pic: '3001' , intro: '本次防守回合中，指挥其他防区的队友来自己区域协同防守（极）' },
  'JZQD_ZY':     { name: '正义申诉',       condition: '5',  effect: 'resist_p=0.17&effect=0.4&kicke=0.3',    pic: '3001' , intro: '参与防守时可对模范球员造犯规提出申诉，成功率 40%。申诉失败本身不招致黄牌。' },
  // e5f63e41 首次失败后再判一次。原服第二概率未证实，补零防止与 nil 比较。
  'JZQD_ZY_1':   { name: '正义申诉',       condition: '5',  effect: 'resist_p=0.17&effect=0.5,0&kicke=0.3',    pic: '3001' , intro: '参与防守时可对模范球员造犯规提出申诉，首次成功率 50%。申诉失败本身不招致黄牌。（极）' },
  'JZQD_CJ':     { name: '精准抢断·超级后卫', condition: '5',  effect: 'resist_p=0.17&kicke=0.3', pic: '3001' , intro: '精准抢断·超级后卫：提升17%抢断值。被对方进攻时触发，提升拦截和协防' },
  'JZQD_CJ_1':   { name: '精准抢断·超级后卫', condition: '5',  effect: 'resist_p=0.17&kicke=0.3', pic: '3001' , intro: '精准抢断·超级后卫极：提升17%抢断值。更强的拦截和协防' },

  // ---- TQBK 头球暴扣家族 (射门时触发，condition=6) ---- 高空前锋首选，加命中加威力
  // 2026-12-11 对齐 §3.4 官方截图：穿裆头球 / 头球吊射 / 空中接力(60%弹跳威力)
  'TQBK':        { name: '头球暴扣',       action: 'TQBK', condition: '6',  effect: 'resist_p=0.28&kicke=0.3',               pic: '3016' , intro: '头球暴扣：此次射门增加28%弹跳值' },
  'TQBK_CD':     { name: '穿裆头球',       condition: '6',  effect: 'resist_p=0.28&kicke=0.3',               pic: '3016' , intro: '+39% 弹跳值；破门则全队体力回满' },
  'TQBK_CD_1':   { name: '穿裆头球',       condition: '6',  effect: 'resist_p=0.28&kicke=0.3',               pic: '3016' , intro: '+39% 弹跳值，破门后全队体力恢复至上限的120%（极）' },
  'TQBK_TQ':     { name: '头球吊射',       condition: '6',  effect: 'resist_p=0.28&kicke=0.3',    pic: '3016' , intro: '+39% 弹跳值、30% 射正率，溢出的射正率转化为高空威力' },
  'TQBK_TQ_1':   { name: '头球吊射',       condition: '6',  effect: 'resist_p=0.28&kicke=0.3',    pic: '3016' , intro: '+39% 弹跳值、30% 射正率，溢出的射正率转化为高空威力（极）' },
  'TQBK_KZ':     { name: '空中接力',       condition: '6',  effect: 'resist_p=0.28&kicke=0.3&effect=0.6',    pic: '3016' , intro: '佯装射门，头球摆渡给锋线搭档，接球前锋获得自己弹跳值 60% 的威力加成' },
  'TQBK_KZ_1':   { name: '空中接力',       condition: '6',  effect: 'resist_p=0.28&kicke=0.3&effect=0.7',    pic: '3016' , intro: '佯装射门，头球摆渡给锋线搭档，接球前锋获得自己弹跳值 70% 的威力加成（极）' },

  // ---- DGJG 倒挂金钩家族 (对空射门，condition=6) ----
  // 2026-12-11 对齐 §3.2 截图：嗜血倒钩 Lv12 +80%（Lv1 0.69 + 0.11 = 0.80）
  'DGJG':        { name: '倒挂金钩',       action: 'DGJG', condition: '6',  effect: 'kick_p=0.39&kicke=0.3',                 pic: '3010' , intro: '倒挂金钩：此次射门额外增加39%弹跳值' },
  'DGJG_SX':     { name: '嗜血倒钩',       condition: '6',  effect: 'kick_p=0.69&kicke=0.3',                 pic: '3010' , intro: '体力降至 1 点，大幅提高 80% 高空威力' },
  'DGJG_SX_1':   { name: '嗜血倒钩',       condition: '6',  effect: 'kick_p=0.79&kicke=0.3',      pic: '3010' , intro: '体力降至 1 点，大幅提高 90% 高空威力（极）' },
  'DGJG_DL':     { name: '大力倒钩',       condition: '6',  effect: 'kick_p=0.39&kicke=0.3',                 pic: '3010' , intro: '只要射正球门，无视防御，对方门将只剩 1 点体力' },
  'DGJG_DL_1':   { name: '大力倒钩',       condition: '6',  effect: 'kick_p=0.39&kicke=0.3',      pic: '3010' , intro: '只要射正球门，无视防御，对方门将只剩 1 点体力（极）' },
  'DGJG_KB':     { name: '溃败倒钩',       condition: '6',  effect: 'kick_p=0.39&kicke=0.3',                 pic: '3010' , intro: '额外 +50% 弹跳值；破门则对方门将体力只恢复 50%' },
  'DGJG_KB_1':   { name: '溃败倒钩',       condition: '6',  effect: 'kick_p=0.39&kicke=0.3',      pic: '3010' , intro: '额外 +50% 弹跳值；破门则对方门将体力只恢复 50%（极）' },

  // ---- BLCS 暴力抽射家族 (对地射门，condition=5) ---- 与DGJG(对空)平行
  // 2026-12-11 对齐 §3.1 截图：嗜血射门 Lv12 +80%（Lv1 0.69 + 0.11 = 0.80）
  'BLCS':        { name: '暴力抽射',       action: 'BLCS', condition: '5',  effect: 'kick_p=0.39&kicke=0.3',                 pic: '3010' , intro: '暴力抽射：此次射门额外增加39%射门值' },
  'BLCS_SX':     { name: '嗜血射门',       condition: '5',  effect: 'kick_p=0.69&kicke=0.3',                 pic: '3010' , intro: '消耗自己体力，使体力降至 1 点，并大幅提高 80% 射门威力' },
  'BLCS_SX_1':   { name: '嗜血射门',       condition: '5',  effect: 'kick_p=0.79&kicke=0.3',      pic: '3010' , intro: '消耗自己体力，使体力降至 1 点，并大幅提高 90% 射门威力（极）' },
  'BLCS_CB':     { name: '残暴射门',       condition: '5',  effect: 'kick_p=0.39&kicke=0.3',                 pic: '3010' , intro: '只要射正球门，无视防御，对方门将只剩 1 点体力' },
  'BLCS_CB_1':   { name: '残暴射门',       condition: '5',  effect: 'kick_p=0.39&kicke=0.3',      pic: '3010' , intro: '只要射正球门，无视防御，对方门将只剩 1 点体力（极）' },
  'BLCS_KB':     { name: '溃败射门',       condition: '5',  effect: 'kick_p=0.39&kicke=0.3',                 pic: '3010' , intro: '额外 +50% 射门值；若破门得分，对方门将信心受打击，体力只恢复 50%' },
  'BLCS_KB_1':   { name: '溃败射门',       condition: '5',  effect: 'kick_p=0.39&kicke=0.3',      pic: '3010' , intro: '额外 +50% 射门值；若破门得分，对方门将信心受打击，体力只恢复 50%（极）' },

  // ---- MSTP 暴力突破/马赛回旋家族 (对抗时触发，condition=5) ----
  // 2026-12-11 对齐 §3.5 截图 + Shixuetupo(68bec83f) 读 getEffect("effect",0)=0.8（80%吸血）
  'MSTP':        { name: '暴力突破',       action: 'MSTP', condition: '5',  effect: 'att_p=0.45&kicke=0.3',                  pic: '3002' , intro: '此次突破额外增加 45% 突破值' },
  'MSTP_MS':     { name: '马赛回旋',       condition: '5',  effect: 'att_p=0.45&kicke=0.3',                  pic: '3002' , intro: '额外 +45% 突破值，对当前所有盯防球员造成伤害' },
  'MSTP_MS_1':   { name: '马赛回旋',       condition: '5',  effect: 'att_p=0.45&kicke=0.3',                  pic: '3002' , intro: '额外 +45% 突破值，伤害所有盯防者。倒地者在对位球员接球时缺防 1 次（极）' },
  'MSTP_SX':     { name: '嗜血突破',       condition: '5',  effect: 'att_p=0.45&kicke=0.3&effect=0.8',       pic: '3002' , intro: '额外 +45% 突破值。自身未倒地时，按对主防球员预计伤害的 80% 回复体力' },
  'MSTP_SX_1':   { name: '嗜血突破',       condition: '5',  effect: 'att_p=0.45&kicke=0.3&effect=0.9',       pic: '3002' , intro: '额外 +45% 突破值。自身未倒地时，按预计伤害的 90% 回复体力。主防倒地后，在对位球员接球时缺防 1 次（极）' },
  'MSTP_WT':     { name: '蛙跳过人',       condition: '5',  effect: 'att_p=0.45&kicke=0.3',                  pic: '3002' , intro: '额外 +45% 突破值。主防倒地后，在对位球员接球时缺防 1 次' },
  'MSTP_WT_1':   { name: '蛙跳过人',       condition: '5',  effect: 'att_p=0.45&kicke=0.3',                  pic: '3002' , intro: '额外 +45% 突破值。主防倒地后，在对位球员接球时缺防 2 次（极）' },

  // ---- NSTP 牛尾巴家族 (对抗时触发，condition=5) ----
  'NSTP':        { name: '牛尾巴',         action: 'NSTP', condition: '5',  effect: 'att_p=0.45&kicke=0.3&effect=1.0',   pic: '3002' , intro: '内少盘带（内马尔限定）：此次突破额外增加45%突破值。突破造成全额伤害并吸取血量，延迟回复' },
  'NSTP_HX':     { name: '牛尾巴·弧线',   condition: '5',  effect: 'att_p=0.45&kicke=0.3&effect=1.0,1.0',   pic: '3002' , intro: '内少盘带·弧线（内马尔限定）：此次突破额外增加45%突破值。过人后提升攻击，伤害部分转化为额外射门伤害，延迟回血' },
  'NSTP_HX_1':   { name: '牛尾巴·弧线',   condition: '5',  effect: 'att_p=0.45&kicke=0.3&effect=1.0,1.0',   pic: '3002' , intro: '内少盘带·弧线极（内马尔限定）：此次突破额外增加45%突破值。过人后攻击提升+射门伤害替换+延迟回血，额外增强' },
  'NSTP_WT':     { name: '牛尾巴·舞步',   condition: '5',  effect: 'att_p=0.45&kicke=0.3&effect=1.0,1.0&effect_hp=1.0',   pic: '3002' , intro: '内少盘带·蛙跳（内马尔限定）：此次突破额外增加45%突破值。过人后加攻击和传球，击败防守者施加受伤debuff并延迟回血' },
  'NSTP_WT_1':   { name: '牛尾巴·舞步',   condition: '5',  effect: 'att_p=0.45&kicke=0.3&effect=1.0,1.0,1.0,1.0&effect_hp=1.0&pass_p=0.10',   pic: '3002' , intro: '内少盘带·蛙跳极（内马尔限定）：此次突破额外增加45%突破值。额外将传球属性转化为射门伤害替换值，击败防守者施加受伤debuff' },
  'NSTP_GR':     { name: '牛尾巴·过人',   condition: '5',  effect: 'att_p=0.45&kicke=0.3&effect=1.0,1.0',   pic: '3002' , intro: '内少盘带·过人（内马尔限定）：此次突破额外增加45%突破值。过人成功立即回血；击败防守者触发与门将的1v1对决' },
  'NSTP_GR_1':   { name: '牛尾巴·过人',   condition: '5',  effect: 'att_p=0.45&kicke=0.3&effect=1.0,1.0',   pic: '3002' , intro: '内少盘带·过人极（内马尔限定）：此次突破额外增加45%突破值。过人回血更多；击败防守者触发更强的门将对决' },

  // ---- HWX 激光笔家族 (门将射门对抗，condition=6) ----
  // 2026-12-11 对齐 §3.11 官方截图：闪光弹降95%（Lv1 0.84+0.11=0.95）、元神出击50%守门伤害、嘲讽降60%+后续削弱
  'HWX':         { name: '激光笔',         action: 'HWX', condition: '6',  effect: 'kicke=0.49',               pic: '3012' , intro: '激光笔：使对方球员本次射门额外降低49%射正率' },
  'HWX_SG':      { name: '闪光弹',         condition: '6',  effect: 'kicke=0.84',               pic: '3012' , intro: '降低对方 95% 射正率，同时自己无法守门' },
  'HWX_SG_1':    { name: '闪光弹',         condition: '6',  effect: 'kicke=0.89',               pic: '3012' , intro: '降低对方 100% 射正率，同时自己无法守门（极）' },
  'HWX_YS':      { name: '元神出击',       condition: '6',  effect: 'kicke=0.49&effect=0.5',    pic: '3012' , intro: '弃门而出，对方前锋受到守门值 50% 的伤害；若对方无体力则成功扑救' },
  'HWX_YS_1':    { name: '元神出击',       condition: '6',  effect: 'kicke=0.49&effect=0.6',    pic: '3012' , intro: '弃门而出，对方前锋受到守门值 60% 的伤害（极）' },
  'HWX_CF':      { name: '嘲讽',           condition: '6',  effect: 'kicke=0.49,0.15',          pic: '3012' , intro: '降低对方 60% 射正率并嘲讽；若对方射飞，该球员本场射正率持续下降' },
  'HWX_CF_1':    { name: '嘲讽',           condition: '6',  effect: 'kicke=0.49,0.20',          pic: '3012' , intro: '降低对方 60% 射正率并嘲讽；若对方射飞，该球员本场射正率大幅下降（极）' },

  // ---- CXZR 浴火重生家族 (门将，condition=5) ----
  // 2026-12-11 对齐 §3.10 官方截图（+0.02/级，Lv12 = +0.22）：
  //   鼓舞防线 87%/50% → Lv1 0.65,0.28；集中精力 70%突破上限 → Lv1 0.48；分散精力 每次扑救前35% → Lv1 0.13
  'CXZR':        { name: '浴火重生',       action: 'CXZR', condition: '5',  effect: 'hp_p=0.65,0.65&kicke=0.3', pic: '3008' , intro: '浴火重生：使门将恢复65%体力值' },
  'CXZR_GW':     { name: '鼓舞防线',       condition: '5',  effect: 'hp_p=0.65,0.28&kicke=0.3', pic: '3008' , intro: '门将恢复 87% 体力，所有后卫也恢复 50% 体力' },
  'CXZR_GW_1':   { name: '鼓舞防线',       condition: '5',  effect: 'hp_p=0.75,0.38&kicke=0.3', pic: '3008' , intro: '门将恢复 97% 体力，所有后卫也恢复 60% 体力（极）' },
  'CXZR_JZ':     { name: '集中精力',       condition: '5',  effect: 'hp_p=0.48&kicke=0.3',      pic: '3008' , intro: '体力立刻恢复 70%，并且可以突破上限，丢球后上限恢复正常' },
  'CXZR_JZ_1':   { name: '集中精力',       condition: '5',  effect: 'hp_p=0.58&kicke=0.3',      pic: '3008' , intro: '体力立刻恢复 80%，并且可以突破上限（极）' },
  'CXZR_FS':     { name: '分散精力',       condition: '5',  effect: 'hp_p=0.13&kicke=0.3',      pic: '3008' , intro: '每次扑救前恢复 35% 体力' },
  'CXZR_FS_1':   { name: '分散精力',       condition: '5',  effect: 'hp_p=0.20&kicke=0.3',      pic: '3008' , intro: '每次扑救前恢复 42% 体力（极）' },

  // ---- YDM 门墙家族 (门将，condition=5) ----
  // 2026-12-11 对齐 §3.9 官方截图（+0.03/级，Lv12 = +0.33）：高接低挡50% / 集体堵门125%+80% / 牢牢扑住80%+反击
  'YDM':         { name: '门墙',           action: 'YDM', condition: '5',  effect: 'keep_p=0.92&kicke=0.3',                 pic: '3011' , intro: '门墙：使此次扑救额外提升92%守门值' },
  'YDM_GJ':      { name: '高接低挡',       condition: '5',  effect: 'keep_p=0.17&kicke=0.3',                 pic: '3011' , intro: '每次扑救前使用「小门墙」，提升 50% 守门值' },
  'YDM_GJ_1':    { name: '高接低挡',       condition: '5',  effect: 'keep_p=0.20,0.17&kicke=0.3',            pic: '3011' , intro: '每次扑救前双层守门提升，提升 53% 守门值（极）' },
  'YDM_JT':      { name: '集体堵门',       condition: '5',  effect: 'keep_p=0.92&intercept_p=0.8&kicke=0.3', pic: '3011' , intro: '门将 +125% 守门值，同时防区内其他后卫 +80% 拦截值' },
  'YDM_JT_1':    { name: '集体堵门',       condition: '5',  effect: 'keep_p=0.92&intercept_p=0.9&kicke=0.3', pic: '3011' , intro: '门将 +125% 守门值，同时防区内其他后卫 +90% 拦截值（极）' },
  'YDM_LL':      { name: '牢牢扑住',       condition: '5',  effect: 'keep_p=0.47&kicke=0.3',                 pic: '3011' , intro: '门将 +80% 守门值；若守住此次攻门，立刻发动反击' },
  'YDM_LL_1':    { name: '牢牢扑住',       condition: '5',  effect: 'keep_p=0.56&kicke=0.3',                 pic: '3011' , intro: '门将 +89% 守门值；若守住此次攻门，立刻发动反击（极）' },

  // ---- JS 假摔家族 (对抗时触发，condition=5) ---- 地空都触发，赌人品技能，不太推荐做主力
  'JS':          { name: '假摔',           condition: '5',  effect: 'kicke=0.3&effect=0.065',              pic: '3009' , intro: '假摔：有6.5%额外机率欺骗裁判，失败则自己吃黄牌' },
  'JS_TD':       { name: '假摔·跳地',     condition: '5',  effect: 'kicke=0.3&effect=0.065',              pic: '3009' , intro: '假摔·态度诚恳：6.5%机率欺骗裁判。概率获得点球机会，若假摔失败则免除黄牌；极版触发时回满全部血量' },
  'JS_TD_1':     { name: '假摔·跳地',     condition: '5',  effect: 'kicke=0.3&effect=0.065',             pic: '3009' , intro: '假摔·态度诚恳极：6.5%机率欺骗裁判。触发时回满血，失败免黄牌' },
  'JS_SQ':       { name: '假摔·摔倒',     condition: '5',  effect: 'kicke=0.3&effect=0.065',              pic: '3009' , intro: '假摔·神奇禁区：6.5%机率欺骗裁判。在禁区外假摔也视为禁区内，直接判点球而非任意球；极版触发时回满全部血量' },
  'JS_SQ_1':     { name: '假摔·摔倒',     condition: '5',  effect: 'kicke=0.3&effect=0.065',             pic: '3009' , intro: '假摔·神奇禁区极：6.5%机率欺骗裁判。触发时回满血' },
  'JS_YD':       { name: '假摔·移动',     condition: '5',  effect: 'kicke=0.3&effect=0.065',              pic: '3009' , intro: '假摔·影帝：6.5%机率欺骗裁判。假摔造犯规获得点球/任意球，失败自己黄牌；极版触发时回满全部血量' },
  'JS_YD_1':     { name: '假摔·移动',     condition: '5',  effect: 'kicke=0.3&effect=0.065',             pic: '3009' , intro: '假摔·影帝极：6.5%机率欺骗裁判。触发时回满血' },

  // ---- 特殊主动技能 ----
  'SXTQ':        { name: '嗜血头顶',       action: 'BLCS_SX', condition: '6',  effect: 'resist_p=0.28&kicke=0.3', pic: '3016' , intro: '嗜血头顶：此次射门增加28%弹跳值。把自己的体力降为1，获得强大的射门属性提升' },
  'GJCL':        { name: '过人策略',       action: 'MSTP_MS', condition: '5',  effect: 'att_p=0.45&kicke=0.3',   pic: '3002' , intro: '过人策略：此次突破额外增加45%突破值。过人后闪避所有射门抵抗' },
  'KDNA':        { name: '技术DNA',        condition: '5',  effect: 'kicke=0.3',              pic: '3009' , intro: '技术DNA：对抗时触发，用纯技术压制对手' },
  'BLNA':        { name: '暴力DNA',        condition: '5',  effect: 'kicke=0.3',              pic: '3009' , intro: '暴力DNA：对抗时触发，用身体和气势压制对手' },
};

// ============================================================
// 被动技能 (passive) — type=2, 永久生效
// ============================================================
const PASSIVE_SKILLS = {
  'hp_up':        { name: '体力强化',   condition: '0,1,2,3,4', effect: 'hp=10',        pic: '2001', turn: 0, intro: '被动技能：属性加成，能够增加自身10点体力值' },
  'intercept_up': { name: '拦截强化',   condition: '0,1,2,3,4', effect: 'intercept=10', pic: '2002', turn: 0, intro: '被动技能：属性加成，能够增加自身10点拦截值' },
  'resist_up':    { name: '对抗强化',   condition: '0,1,2,3,4', effect: 'resist=10',    pic: '2003', turn: 0, intro: '被动技能：属性加成，能够增加自身10点对抗值' },
  'def_up':       { name: '防守强化',   condition: '0,1,2,3,4', effect: 'def=10',       pic: '2004', turn: 0, intro: '被动技能：属性加成，能够增加自身10点抢断值' },
  'kick_up':      { name: '射门强化',   condition: '0,1,2,3,4', effect: 'kick=10',      pic: '2005', turn: 0, intro: '被动技能：属性加成，能够增加自身10点射门值' },
  'pass_up':      { name: '传球强化',   condition: '0,1,2,3,4', effect: 'pass=10',      pic: '2006', turn: 0, intro: '被动技能：属性加成，能够增加自身10点传球值' },
  'att_up':       { name: '突破强化',   condition: '0,1,2,3,4', effect: 'att=10',       pic: '2007', turn: 0, intro: '被动技能：属性加成，能够增加自身10点突破值' },
  'keep_up':      { name: '守门强化',   condition: '0,1,2,3,4', effect: 'keep=10',      pic: '2008', turn: 0, intro: '被动技能：属性加成，能够增加自身10点守门值' },
  'jump_up':      { name: '弹跳强化',   condition: '0,1,2,3,4', effect: 'resist=10',    pic: '2009', turn: 0, intro: '被动技能：属性加成，能够增加自身10点弹跳值' },
};

// ============================================================
// 关系/群体技能 (group) — type=4
// 当特定球员组合在场时触发的属性加成
// ============================================================
const GROUP_SKILLS = {
  'rel_neuer_mule': {'name':'拜仁队魂','condition':'0,1,2,3,4','effect':'keep_p=0.06&kick_p=0.05','pic':'8001','turn':0,'intro':'关系技能：拜仁队魂，如果球场上自己和穆勒同时在场，守门增加6%、射门增加5%', 'needMember':5020206, 'partner':'穆勒'},
  'rel_buffon_chi': {'name':'尤文防线','condition':'0,1,2,3,4','effect':'keep_p=0.06&def_p=0.06','pic':'8001','turn':0,'intro':'关系技能：尤文防线，如果球场上自己和基耶利尼同时在场，守门增加6%、抢断增加6%', 'needMember':2284003, 'partner':'基耶利尼'},
  'rel_courtois_kdb': {'name':'比利时双壁','condition':'0,1,2,3,4','effect':'keep_p=0.06&resist_p=0.05','pic':'8001','turn':0,'intro':'关系技能：比利时双壁，如果球场上自己和德布劳内同时在场，守门增加6%、对抗增加5%', 'needMember':2284009, 'partner':'德布劳内'},
  'rel_terstegen_m10': {'name':'巴萨守护神','condition':'0,1,2,3,4','effect':'keep_p=0.07&pass_p=0.05','pic':'8001','turn':0,'intro':'关系技能：巴萨守护神，如果球场上自己和梅西同时在场，守门增加7%、传球增加5%', 'needMember':6460015, 'partner':'梅西'},
  'rel_oblak_ramos': {'name':'西甲双雄','condition':'0,1,2,3,4','effect':'keep_p=0.06&resist_p=0.06','pic':'8001','turn':0,'intro':'关系技能：西甲双雄，如果球场上自己和拉莫斯同时在场，守门增加6%、对抗增加6%', 'needMember':6160009, 'partner':'拉莫斯'},
  'rel_alisson_vvd': {'name':'红军双闸','condition':'0,1,2,3,4','effect':'keep_p=0.06&def_p=0.06','pic':'8001','turn':0,'intro':'关系技能：红军双闸，如果球场上自己和范迪克同时在场，守门增加6%、抢断增加6%'},
  'rel_ddg_pique': {'name':'斗牛士防线','condition':'0,1,2,3,4','effect':'keep_p=0.06&resist_p=0.05','pic':'8001','turn':0,'intro':'关系技能：斗牛士防线，如果球场上自己和皮克同时在场，守门增加6%、对抗增加5%', 'needMember':6160013, 'partner':'皮克'},
  'rel_lloris_griez': {'name':'高卢雄鸡','condition':'0,1,2,3,4','effect':'keep_p=0.06&resist_p=0.06','pic':'8001','turn':0,'intro':'关系技能：高卢雄鸡，如果球场上自己和格列兹曼同时在场，守门增加6%、对抗增加6%', 'needMember':9090110, 'partner':'格列兹曼'},
  'rel_wang_zhang': {'name':'国门双雄','condition':'0,1,2,3,4','effect':'keep_p=0.05&resist_p=0.05','pic':'8001','turn':0,'intro':'关系技能：国门双雄，如果球场上自己和张琳芃同时在场，守门增加5%、对抗增加5%', 'needMember':3020104, 'partner':'张琳芃'},
  'rel_cheng_feng': {'name':'国足铁壁','condition':'0,1,2,3,4','effect':'keep_p=0.05&def_p=0.05','pic':'8001','turn':0,'intro':'关系技能：国足铁壁，如果球场上自己和冯潇霆同时在场，守门增加5%、抢断增加5%', 'needMember':3020103, 'partner':'冯潇霆'},
  'rel_ramos_cr7': {'name':'皇马传奇','condition':'0,1,2,3,4','effect':'def_p=0.07&resist_p=0.07','pic':'8001','turn':0,'intro':'关系技能：皇马传奇，如果球场上自己和C罗同时在场，抢断增加7%、对抗增加7%', 'needMember':2074010, 'partner':'C罗'},
  'rel_vvd_alaba': {'name':'欧陆铁闸','condition':'0,1,2,3,4','effect':'def_p=0.06&intercept_p=0.06','pic':'8001','turn':0,'intro':'关系技能：欧陆铁闸，如果球场上自己和阿拉巴同时在场，抢断增加6%、拦截增加6%', 'needMember':1160007, 'partner':'阿拉巴'},
  'rel_pique_busi': {'name':'梦三余晖','condition':'0,1,2,3,4','effect':'def_p=0.06&pass_p=0.05','pic':'8001','turn':0,'intro':'关系技能：梦三余晖，如果球场上自己和布斯克茨同时在场，抢断增加6%、传球增加5%', 'needMember':6260002, 'partner':'布斯克茨'},
  'rel_chi_ibra': {'name':'意甲传奇','condition':'0,1,2,3,4','effect':'def_p=0.06&resist_p=0.06','pic':'8001','turn':0,'intro':'关系技能：意甲传奇，如果球场上自己和伊布同时在场，抢断增加6%、对抗增加6%', 'needMember':2284011, 'partner':'伊布'},
  'rel_marcelo_ney': {'name':'桑巴双翼','condition':'0,1,2,3,4','effect':'def_p=0.05&att_p=0.06','pic':'8001','turn':0,'intro':'关系技能：桑巴双翼，如果球场上自己和内马尔同时在场，抢断增加5%、突破增加6%', 'needMember':2281009, 'partner':'内马尔'},
  'rel_alaba_lew': {'name':'德甲之星','condition':'0,1,2,3,4','effect':'def_p=0.06&resist_p=0.05','pic':'8001','turn':0,'intro':'关系技能：德甲之星，如果球场上自己和莱万同时在场，抢断增加6%、对抗增加5%', 'needMember':3070710, 'partner':'莱万'},
  'rel_silva_ney': {'name':'桑巴防线','condition':'0,1,2,3,4','effect':'def_p=0.06&intercept_p=0.06','pic':'8001','turn':0,'intro':'关系技能：桑巴防线，如果球场上自己和内马尔同时在场，抢断增加6%、拦截增加6%', 'needMember':2281009, 'partner':'内马尔'},
  'rel_boat_neuer': {'name':'德意志堡垒','condition':'0,1,2,3,4','effect':'def_p=0.06&resist_p=0.06','pic':'8001','turn':0,'intro':'关系技能：德意志堡垒，如果球场上自己和诺伊尔同时在场，抢断增加6%、对抗增加6%', 'needMember':1060003, 'partner':'诺伊尔'},
  'rel_hummels_robben': {'name':'德甲铁卫','condition':'0,1,2,3,4','effect':'def_p=0.06&intercept_p=0.05','pic':'8001','turn':0,'intro':'关系技能：德甲铁卫，如果球场上自己和罗本同时在场，抢断增加6%、拦截增加5%', 'needMember':1460011, 'partner':'罗本'},
  'rel_feng_wulei': {'name':'国足长城','condition':'0,1,2,3,4','effect':'def_p=0.05&intercept_p=0.05','pic':'8001','turn':0,'intro':'关系技能：国足长城，如果球场上自己和武磊同时在场，抢断增加5%、拦截增加5%', 'needMember':9331019, 'partner':'武磊'},
  'rel_zhang_zheng': {'name':'恒大脊梁','condition':'0,1,2,3,4','effect':'def_p=0.05&resist_p=0.05','pic':'8001','turn':0,'intro':'关系技能：恒大脊梁，如果球场上自己和郑智同时在场，抢断增加5%、对抗增加5%', 'needMember':3020106, 'partner':'郑智'},
  'rel_md_kros': {'name':'典礼中场','condition':'0,1,2,3,4','effect':'pass_p=0.08&resist_p=0.05','pic':'8001','turn':0,'intro':'关系技能：典礼中场，如果球场上自己和克罗斯同时在场，传球增加8%、对抗增加5%', 'needMember':6260005, 'partner':'克罗斯'},
  'rel_kros_benz': {'name':'皇马节拍器','condition':'0,1,2,3,4','effect':'pass_p=0.07&kick_p=0.06','pic':'8001','turn':0,'intro':'关系技能：皇马节拍器，如果球场上自己和本泽马同时在场，传球增加7%、射门增加6%', 'needMember':6460005, 'partner':'本泽马'},
  'rel_kante_hazard': {'name':'蓝军双星','condition':'0,1,2,3,4','effect':'intercept_p=0.07&att_p=0.05','pic':'8001','turn':0,'intro':'关系技能：蓝军双星，如果球场上自己和阿扎尔同时在场，拦截增加7%、突破增加5%', 'needMember':6360010, 'partner':'阿扎尔'},
  'rel_busi_ini': {'name':'巴萨双核','condition':'0,1,2,3,4','effect':'pass_p=0.07&resist_p=0.05','pic':'8001','turn':0,'intro':'关系技能：巴萨双核，如果球场上自己和伊涅斯塔同时在场，传球增加7%、对抗增加5%', 'needMember':6360009, 'partner':'伊涅斯塔'},
  'rel_rakitic_m10': {'name':'梅吹群主','condition':'0,1,2,3,4','effect':'pass_p=0.06&resist_p=0.06','pic':'8001','turn':0,'intro':'关系技能：梅吹群主，如果球场上自己和梅西同时在场，传球增加6%、对抗增加6%', 'needMember':6460015, 'partner':'梅西'},
  'rel_kdb_aguero': {'name':'曼城双核','condition':'0,1,2,3,4','effect':'pass_p=0.07&kick_p=0.06','pic':'8001','turn':0,'intro':'关系技能：曼城双核，如果球场上自己和阿圭罗同时在场，传球增加7%、射门增加6%', 'needMember':1460007, 'partner':'阿圭罗'},
  'rel_ini_m10': {'name':'梦幻连线','condition':'0,1,2,3,4','effect':'pass_p=0.08&att_p=0.06','pic':'8001','turn':0,'intro':'关系技能：梦幻连线，如果球场上自己和梅西同时在场，传球增加8%、突破增加6%', 'needMember':6460015, 'partner':'梅西'},
  'rel_paul_oscar': {'name':'桑巴铁腰','condition':'0,1,2,3,4','effect':'resist_p=0.06&att_p=0.05','pic':'8001','turn':0,'intro':'关系技能：桑巴铁腰，如果球场上自己和奥斯卡同时在场，对抗增加6%、突破增加5%'},
  'rel_veratti_ibra': {'name':'巴黎连线','condition':'0,1,2,3,4','effect':'pass_p=0.06&resist_p=0.06','pic':'8001','turn':0,'intro':'关系技能：巴黎连线，如果球场上自己和伊布同时在场，传球增加6%、对抗增加6%', 'needMember':2284011, 'partner':'伊布'},
  'rel_david_aguero': {'name':'蓝月传奇','condition':'0,1,2,3,4','effect':'pass_p=0.07&att_p=0.05','pic':'8001','turn':0,'intro':'关系技能：蓝月传奇，如果球场上自己和阿圭罗同时在场，传球增加7%、突破增加5%', 'needMember':1460007, 'partner':'阿圭罗'},
  'rel_ozil_cr7': {'name':'银河战舰','condition':'0,1,2,3,4','effect':'pass_p=0.07&kick_p=0.06','pic':'8001','turn':0,'intro':'关系技能：银河战舰，如果球场上自己和C罗同时在场，传球增加7%、射门增加6%', 'needMember':2074010, 'partner':'C罗'},
  'rel_oscar_elke': {'name':'中超魔术师','condition':'0,1,2,3,4','effect':'pass_p=0.05&att_p=0.05','pic':'8001','turn':0,'intro':'关系技能：中超魔术师，如果球场上自己和埃尔克森同时在场，传球增加5%、突破增加5%'},
  'rel_zheng_goulart': {'name':'恒大传奇','condition':'0,1,2,3,4','effect':'resist_p=0.05&pass_p=0.05','pic':'8001','turn':0,'intro':'关系技能：恒大传奇，如果球场上自己和高拉特同时在场，对抗增加5%、传球增加5%', 'needMember':3020108, 'partner':'高拉特'},
  'rel_m10_suarez': {'name':'MSN连线','condition':'0,1,2,3,4','effect':'att_p=0.08&kick_p=0.08','pic':'8001','turn':0,'intro':'关系技能：MSN连线，如果球场上自己和苏亚雷斯同时在场，突破增加8%、射门增加8%', 'needMember':6460017, 'partner':'苏亚雷斯'},
  'rel_ney_m10': {'name':'巴西魔术','condition':'0,1,2,3,4','effect':'att_p=0.07&pass_p=0.06','pic':'8001','turn':0,'intro':'关系技能：巴西魔术，如果球场上自己和梅西同时在场，突破增加7%、传球增加6%', 'needMember':6460015, 'partner':'梅西'},
  'rel_hazard_benz': {'name':'皇马新星','condition':'0,1,2,3,4','effect':'att_p=0.06&kick_p=0.06','pic':'8001','turn':0,'intro':'关系技能：皇马新星，如果球场上自己和本泽马同时在场，突破增加6%、射门增加6%', 'needMember':6460005, 'partner':'本泽马'},
  'rel_griez_suarez': {'name':'拉丁杀手','condition':'0,1,2,3,4','effect':'att_p=0.06&kick_p=0.06','pic':'8001','turn':0,'intro':'关系技能：拉丁杀手，如果球场上自己和苏亚雷斯同时在场，突破增加6%、射门增加6%', 'needMember':6460017, 'partner':'苏亚雷斯'},
  'rel_griez_lew': {'name':'高卢连线','condition':'0,1,2,3,4','effect':'att_p=0.06&kick_p=0.05','pic':'8001','turn':0,'intro':'关系技能：高卢连线，如果球场上自己和莱万同时在场，突破增加6%、射门增加5%', 'needMember':3070710, 'partner':'莱万'},
  'rel_dima_m10': {'name':'阿根廷之翼','condition':'0,1,2,3,4','effect':'att_p=0.07&pass_p=0.05','pic':'8001','turn':0,'intro':'关系技能：阿根廷之翼，如果球场上自己和梅西同时在场，突破增加7%、传球增加5%', 'needMember':6460015, 'partner':'梅西'},
  'rel_robben_lew': {'name':'荷兰飞翼','condition':'0,1,2,3,4','effect':'att_p=0.07&kick_p=0.06','pic':'8001','turn':0,'intro':'关系技能：荷兰飞翼，如果球场上自己和莱万同时在场，突破增加7%、射门增加6%', 'needMember':3070710, 'partner':'莱万'},
  'rel_wulei_elke': {'name':'中超锋线','condition':'0,1,2,3,4','effect':'att_p=0.05&kick_p=0.05','pic':'8001','turn':0,'intro':'关系技能：中超锋线，如果球场上自己和埃尔克森同时在场，突破增加5%、射门增加5%'},
  'rel_cr7_benz': {'name':'BBC组合','condition':'0,1,2,3,4','effect':'kick_p=0.08&att_p=0.07','pic':'8001','turn':0,'intro':'关系技能：BBC组合，如果球场上自己和本泽马同时在场，射门增加8%、突破增加7%', 'needMember':6460005, 'partner':'本泽马'},
  'rel_suarez_ney': {'name':'南美双煞','condition':'0,1,2,3,4','effect':'kick_p=0.07&att_p=0.06','pic':'8001','turn':0,'intro':'关系技能：南美双煞，如果球场上自己和内马尔同时在场，射门增加7%、突破增加6%', 'needMember':2281009, 'partner':'内马尔'},
  'rel_lew_mule': {'name':'波兰战车','condition':'0,1,2,3,4','effect':'kick_p=0.07&resist_p=0.06','pic':'8001','turn':0,'intro':'关系技能：波兰战车，如果球场上自己和穆勒同时在场，射门增加7%、对抗增加6%', 'needMember':5020206, 'partner':'穆勒'},
  'rel_ibra_cava': {'name':'北欧风暴','condition':'0,1,2,3,4','effect':'kick_p=0.07&resist_p=0.06','pic':'8001','turn':0,'intro':'关系技能：北欧风暴，如果球场上自己和卡瓦尼同时在场，射门增加7%、对抗增加6%', 'needMember':2101010, 'partner':'卡瓦尼'},
  'rel_aguero_dima': {'name':'阿根廷双星','condition':'0,1,2,3,4','effect':'kick_p=0.06&att_p=0.06','pic':'8001','turn':0,'intro':'关系技能：阿根廷双星，如果球场上自己和迪马利亚同时在场，射门增加6%、突破增加6%', 'needMember':1360007, 'partner':'迪马利亚'},
  'rel_cava_suarez': {'name':'乌拉圭双枪','condition':'0,1,2,3,4','effect':'kick_p=0.06&att_p=0.06','pic':'8001','turn':0,'intro':'关系技能：乌拉圭双枪，如果球场上自己和苏亚雷斯同时在场，射门增加6%、突破增加6%', 'needMember':6460017, 'partner':'苏亚雷斯'},
  'rel_benz_cr7': {'name':'BBC搭档','condition':'0,1,2,3,4','effect':'kick_p=0.07&att_p=0.06','pic':'8001','turn':0,'intro':'关系技能：BBC搭档，如果球场上自己和C罗同时在场，射门增加7%、突破增加6%', 'needMember':2074010, 'partner':'C罗'},
  'rel_mule_neuer': {'name':'拜仁之魂','condition':'0,1,2,3,4','effect':'kick_p=0.06&resist_p=0.06','pic':'8001','turn':0,'intro':'关系技能：拜仁之魂，如果球场上自己和诺伊尔同时在场，射门增加6%、对抗增加6%', 'needMember':1060003, 'partner':'诺伊尔'},
  'rel_elke_wulei': {'name':'上港双枪','condition':'0,1,2,3,4','effect':'kick_p=0.05&att_p=0.05','pic':'8001','turn':0,'intro':'关系技能：上港双枪，如果球场上自己和武磊同时在场，射门增加5%、突破增加5%', 'needMember':9331019, 'partner':'武磊'},
  'rel_goulart_paul': {'name':'桑巴锋线','condition':'0,1,2,3,4','effect':'kick_p=0.05&resist_p=0.05','pic':'8001','turn':0,'intro':'关系技能：桑巴锋线，如果球场上自己和保利尼奥同时在场，射门增加5%、对抗增加5%', 'needMember':3020107, 'partner':'保利尼奥'},
};

// 关系技能升星进修（ima 098）：3 分支（大师联赛/公会挑战/排位&天梯），
// 进修成功后关系技能变为「俱乐部属性」，3 名同俱乐部球员在场激活。
// 数值参考 ima 092 的三种俱乐部加成（a 进攻 8% 弹跳/射门；b 防守 8% 体力/扑救 +4% 拦截；
// c 全能 4 项 8%），玩家具体用哪套原表不可得，标 TODO_VERIFY。
const RELATION_ADVANCE_STAR = 16;
const RELATION_CLUB_BRANCHES = [
  { action: 'rel_master', name: '大师联赛·俱乐部', effect: 'kick_p=0.08&resist_p=0.08',
    intro: '进修后变为俱乐部属性：3 名同俱乐部球员在场时，弹跳、射门 +8%。' },
  { action: 'rel_guild', name: '公会挑战·俱乐部', effect: 'hp_p=0.08&keep_p=0.08&intercept_p=0.04',
    intro: '进修后变为俱乐部属性：3 名同俱乐部球员在场时，体力、扑救 +8%、拦截 +4%。' },
  { action: 'rel_rank', name: '排位天梯·俱乐部', effect: 'att_p=0.08&pass_p=0.08&intercept_p=0.08&def_p=0.08',
    intro: '进修后变为俱乐部属性：3 名同俱乐部球员在场时，突破、传球、拦截、抢断 +8%。' },
];
for (const b of RELATION_CLUB_BRANCHES) {
  GROUP_SKILLS[b.action] = {
    name: b.name, condition: '0,1,2,3,4', effect: b.effect,
    pic: '8001', turn: 0, intro: b.intro, clubAttr: true,
  };
}

// ============================================================
// 状态技能 (state) — type=5
// ============================================================
// 保留存档中的键。原版 BuffSkill (9184538d) 按 action 选择时段，TimeBuff 用
// AIObj.addEffectByPair (011e0580) 的 effect 加七项属性及十倍体力。
const STATE_SKILLS = {
  // QZGS: 全神贯注 — 全场生效，全属性+5（每级+4）
  'QZGS':  { name: '全神贯注', action: 'QSGZ', condition: '0,1,2,3,4', half: 0, effect: 'effect=5', pic: '4001', turn: 0, intro: '状态技能：全神贯注，球员额外增加各项能力5点，全场有效' },
  // JIESHA: 绝杀 — 下半场生效，全属性+8（每级+9）
  'JIESHA': { name: '绝杀',     action: 'JUES', condition: '0,1,2,3,4', half: 2, effect: 'effect=8', pic: '4002', turn: 0, intro: '状态技能：绝杀，球员额外增加各项能力8点，只能在比赛的下半场有效' },
  // SUDJ: 闪电绝杀 — 全场生效，全属性+10（每级+8）
  'SUDJ':  { name: '闪电绝杀', action: 'SDJS', condition: '0,1,2,3,4', half: 0, effect: 'effect=10', pic: '4003', turn: 0, intro: '状态技能：闪电绝杀，球员额外增加各项能力10点，全场有效' },
  // SUDZ: 闪电战 — 上半场生效，全属性+10（每级+8）
  'SUDZ':  { name: '闪电战',   action: 'SDZ', condition: '0,1,2,3,4', half: 1, effect: 'effect=10', pic: '4004', turn: 0, intro: '状态技能：闪电战，球员额外增加各项能力10点，只能在比赛的上半场有效' },
};

// ============================================================
// 终极/阵型技能 (ultimate) — type=6 (光环)
// ============================================================
const ULTIMATE_SKILLS = {
  // formation_1: 全阵容强化 — 任意阵型在场，全属性+5（每级+11）
  'formation_1': { name: '全阵容强化', condition: '0,1,2,3,4', effect: 'att=5&def=5&kick=5&pass=5&intercept=5&resist=5&keep=5', pic: '5006', turn: 0, intro: '阵型技能：全阵容强化，使用任意阵型的时候各项属性值增加5点' },
};

// ---- 球员「阵型技能」数值口径（2026-10-30 用户确认）----
// 客户端 SkillFactory.createFormationSkill 只认 action='formation_1'（FormationResistSkill），
// 是否生效由 effect 里的 formation=<阵型id> 决定（bea09fad:11/22，100=全阵型）；
// 37 单人攻略：指定阵型下该球员各项属性提升。满级 +160。
// 之前的 effect 没有 formation 键，客户端 formationId 读到 0 → 该技能实战里从不生效。
const FORM_SKILL_STEP = 10;      // 每级加成（改这里即可；用户口径 16 级=160）
const FORM_SKILL_MAX_LV = 16;    // 终极槽满级
const { FORMATION_ID_NAME } = require('./progression-config');
function getFormationSkillMeta(slotData) {
  const raw = slotData && slotData.formation !== undefined ? slotData.formation : 'all';
  const fid = (raw === 'all' || String(raw) === '100') ? 100 : (parseInt(raw, 10) || 100);
  const lv = Math.max(1, Math.min(FORM_SKILL_MAX_LV, parseInt(slotData && slotData.level, 10) || 1));
  const val = FORM_SKILL_STEP * lv;
  const fname = FORMATION_ID_NAME[fid] || '全阵型';
  const isAll = fid === 100;
  const name = isAll ? '全阵容强化' : (fname + '阵型强化');
  const intro = isAll
    ? ('使用任意阵型时自身体力 +' + val * 10 + '，其他七项各 +' + val)
    : ('仅使用 ' + fname + ' 阵型时生效，自身体力 +' + val * 10 + '，其他七项各 +' + val);
  const keys = ['att', 'def', 'kick', 'pass', 'intercept', 'resist', 'keep'];
  // att1、def1 等由 Match.updatePlayerResistAttribute (d2db667f:710) 施加给对手。
  const effect = 'formation=' + fid + '&hp=' + val * 10 + '&' + keys.map(k => k + '=' + val).join('&');
  return { fid: fid, fname: fname, lv: lv, val: val, name: name, intro: intro, effect: effect };
}

// ============================================================
// 装备技能 (equip) — type=1, 由装备槽触发
// 2026-12-11 按 1.apk 反编译 match/skill/equip/*.lua 对齐客户端真实读取的 effect 键
// （旧版写 att=10/def=10/hp=10，客户端对应类根本不读这些键，导致技能概率/数值全为 0）。
// 具体数值原服表不可得，按合理实战幅度重建并标 TODO_VERIFY。
// ============================================================
const EQUIP_SKILLS = {
  // Qiaosheruhuang (60408e81): 抵消黄牌，不读 effect
  'quxiaohuangpai':   { name: '取消黄牌',   condition: '5',  effect: 'effect=1.0',               pic: '6001', trigger: '每场生效一次', intro: '免去佩戴者本场的第一张黄牌。' },
  // ima 094:110、86c38373、b5d6b8ef：进球加分前比较比分，沿用本地 hp_p，原服比例未证。
  'menjianghuixue':   { name: '生命之水',   condition: '7',  effect: 'hp_p=0.5',                 pic: '6002', trigger: '门将失球后本队落后时', intro: '额外恢复最大体力的50%，可超过体力上限。每名门将每场一次。' },
  // Mojing (8ed916dd): kickeRate = getEffect("effect", 0)，门将造成的射正率降幅乘 (1-kickeRate)  TODO_VERIFY
  'mojing':           { name: '魔镜',       condition: '5',  effect: 'effect=0.25',              pic: '6003', trigger: '射手受到门将干扰时', intro: '对方使用激光笔、闪光弹或嘲讽时，佩戴者的射正率降幅减少25%。' },
  // Duizhangxiubiao (be02471c): prob = getEffect("effect", 0)，无视卧草战术  TODO_VERIFY
  'duizhang':         { name: '队长',       condition: '0,1,2,3,4', effect: 'effect=0.5',        pic: '6004', trigger: '对方发动卧草战术时', intro: '有50%概率阻止对方拖延时间，让比赛继续。对进阶版也有效。同一球员戴两枚只判定一次。' },
  // AddKicke (04c813ff): addBuff("kicke", getEffect("kicke", 0))  TODO_VERIFY
  'jiachengshezheng': { name: '加持效果',   condition: '5',  effect: 'kicke=0.1',                pic: '6005', trigger: '给射门球员佩戴', intro: '每回合射正率提高10个百分点。' },
  // Guangsuxie (0d91d1b9): getEffectArray("effect", 3) [prob, prob1, pass_p] + pass_e  TODO_VERIFY
  'guangsuxie':       { name: '光速鞋',     condition: '5',  effect: 'effect=0.4,0.2,0.5&pass_e=0.2', pic: '6006', trigger: '前腰传球未被拦截时', intro: '无人盯防40%自射，单人盯防20%。自射或传锋，射门威力加前腰传球值的50%，同类取最高。' },
  // Lansebizhang (553b66de): prob = getEffect("effect", 0)  TODO_VERIFY
  'lansebizhang':     { name: '蓝色臂章',   condition: '5',  effect: 'effect=0.4',               pic: '6007', trigger: '本队常规进攻时', intro: '最左侧后卫有40%概率插上前场，牵制对方一名后腰或后卫。' },
  // Dumenhouyao (6de3d0b1): getEffectArray("effect", 2)  TODO_VERIFY
  'dumenhouyao':      { name: '堵门高手',   condition: '5',  effect: 'effect=0.4,0.2',           pic: '6008', trigger: '主防对方前腰时', intro: '后腰佩戴，全队控球率加1个百分点，同类不叠加。主防前腰时有40%概率封堵射门，拦截越高抵消越多。' },
  // Xiaozhitiao (69815806): addRate = getEffect("effect", 0)  TODO_VERIFY
  'xiaozhitiao':      { name: '小纸条',     condition: '5',  effect: 'effect=0.1',               pic: '6009', trigger: '门将扑点球时', intro: '扑对方向后，扑救成功率提高10个百分点。对点球手也有效。' },
  // Nengliangping (77b79c59): getEffectArray("effect", 3)[1] * deltaMin * maxHP  TODO_VERIFY
  'nengliangping':    { name: '能量瓶',     condition: '5',  effect: 'effect=0.01,0,0',          pic: '6010', trigger: '每分钟恢复1%最大体力', intro: '前锋和前腰在本队进攻时恢复，其他位置在本队防守时恢复。首次只记时，攻防训练无效。' },
  // Jinquzhihu (87ddb828): getEffectArray("effect", 3) [prob, perDefRate]  TODO_VERIFY
  'jinquzhihu':       { name: '禁区之狐',   condition: '5',  effect: 'effect=0.2,0.1,0',         pic: '6011', trigger: '佩戴者射门时', intro: '对方拦截抵消的射门威力减少20%，每有一人参与拦截，再减10个百分点。' },
  // JiaoLianZhiTiao (e5efdb0b): 不读 effect
  'jiaolianzhitiao':  { name: '教练纸条',   condition: '5',  effect: 'effect=1.0',               pic: '6012', trigger: '落后时半场换入佩戴纸条的前锋', intro: '下半场开场多一次进攻，队友优先传球给他。' },
  // VAR (418d7290): getEffectArray("effect", 2) [prob, prob1]  TODO_VERIFY
  'varjishu':         { name: 'VAR技术',    condition: '5',  effect: 'effect=0.35,0.35',         pic: '6013', trigger: '每人判定一次，攻防训练无效', intro: '前锋射失有35%概率获得点球。后卫有35%概率取消对方进球，点球和任意球回合除外。' },
  // Honglangyinji (a44528f3): addBuff("all_p", getEffect("all_p", 0))  TODO_VERIFY
  'honglangyinji':    { name: '红狼印记',   condition: '5',  effect: 'all_p=0.15',               pic: '6014', trigger: '主场比赛开场时', intro: '佩戴者本场所有属性提高15%。' },
  // Zhongchangzhifei (be2eb349): effect * hp / 10 -> shoot_dam  TODO_VERIFY
  'zhongchangzhifei': { name: '中场之肺',   condition: '5',  effect: 'effect=0.1',               pic: '6015', trigger: '前腰传球给前锋时', intro: '全队控球率加1个百分点，同类不叠加。按前腰剩余体力的1%增加射门威力，满体力封顶。' },
  // Fanjiangjunhuiji (5cead727): getEffectArray("effect", 2)[1]  TODO_VERIFY
  'fanjiangjunhuiji': { name: '范将军徽记', condition: '5',  effect: 'effect=0.15,0',            pic: '6016', trigger: '前锋首次接到前腰传球时', intro: '前锋摆脱防守。若还有主动技次数，可消耗一次主动技发动鱼跃冲顶。体力降至1，进球则回满。' },
};

// ============================================================
// 教练技能 (coach) — 由教练系统触发
// 2026-12-11 按 1.apk 反编译 match/skill/coach/breakSkill/*.lua 对齐：
//   CoachBreakSkill.ctor (b88572d3:11) 统一读 slot2:getEffect("effect", 0) 作为触发概率 prob；
//   CoachZhiquyaohai (6ddb7f8e:248) 读 getEffect("kicke", 0)；
//   CoachWocaozhanshu (9607a912:280) 读 getEffect("effect", 0) * 60（分钟阈值）；
//   旧版写 def=5/att=5/kick=5 导致客户端 prob 恒为 0、永远不触发。数值标 TODO_VERIFY。
// ============================================================
const COACH_SKILLS = {
  // ima 015、012，名称参照原包 5ff985b0 分派的类。未公布的触发概率沿用本地配置。
  'coach_hczhg': { name: '后场指挥官', condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7001', intro: '指挥后卫造越位，终结对方进攻' },
  'coach_tqjw':  { name: '头球解围',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7002', intro: '指挥后卫解围高空传球' },
  'coach_jzyp':  { name: '精准预判',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7003', intro: '指挥后卫解围地面传球' },
  'coach_mfqy':  { name: '模范球员',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7004', intro: '被断球后申诉获得任意球或点球' },
  'coach_csqc':  { name: '能攻善守',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7005', intro: '指挥边后卫与前腰配合二过一' },
  'coach_lqdb':  { name: '灵巧躲避',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7006', intro: '使持球人突破时免受主防伤害' },
  'coach_dlss':  { name: '大力水手',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7007', intro: '被断球后争取界外球，重开进攻' },
  'coach_fyw':   { name: '反越位',     condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7008', intro: '指挥前锋反越位获得单刀' },
  'coach_ksfj':  { name: '快速反击',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7009', intro: '断球后立即发动快速反击' },
  'coach_qdf':   { name: '清道夫',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7010', intro: '指挥后腰补防空位前腰' },
  'coach_jqss':  { name: '进球申诉',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7011', intro: '对方进球后申诉越位，取消进球' },
  'coach_hflx':  { name: '后方领袖',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7012', intro: '调动后卫协防持球前锋' },
  'coach_kbtq':  { name: '溃败',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7013', intro: '进球后对方门将的体力恢复减半' },
  'coach_lldh':  { name: '牢牢定海',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7014', intro: '门将扑住射门后发动反击' },
  'coach_wczs':  { name: '卧草战术',   condition: '0,1,2,3,4', effect: 'effect=82.5',   pic: '7015', intro: '82分30秒后领先时，防守方可向裁判施压结束比赛' },
  'coach_cdsm':  { name: '穿裆射门',   condition: '0,1,2,3,4', effect: 'effect=0.5',  pic: '7016', intro: '进球后全队回满体力' },
  'coach_zqyh':  { name: '直取要害',   condition: '0,1,2,3,4', effect: 'kicke=0.7',  pic: '7017', intro: '我方前锋首次推射或头球攻门时射正率增加70个百分点' },
  'zhongchangjiaosha': { name: '中场绞杀', condition: '0,1,2,3,4', effect: 'effect=0.5', pic: '7018', intro: '教练战术：50%概率指挥前腰夹击中场绞杀' },
  'changbiantixing':   { name: '场边提醒', condition: '0,1,2,3,4', effect: 'effect=1.0', pic: '7019', intro: '教练战术：前腰直塞接球时解除防线盯防' },
};

// ============================================================
// 主动技能进化映射 — base action → evolved action (强化11+)
// 只列出有明确进化路径的技能。未列出的技能在进化时追加 _1 后缀
//
// 进化规则：
//   - enhanceLv < 11 → 不进化
//   - enhanceLv >= 11 → 沿 ACTIVE_EVOLVE_MAP 链追踪
//   - 遇到 _1 后缀即停止（_1 是最终进化形态）
//   - 无显式链则追加 _1 后缀
//
// 各家族进化链：
//   CCD 精准长传:  CCD → CCD_JQ → CCD_JQ_1
//                  变体: CCD_CS → CCD_CS_1, CCD_SF → CCD_SF_1
//   JZCS 精准射门: JZCS → JZCS_CD → JZCS_CD_1
//                  变体: JZCS_HX → JZCS_HX_1, JZCS_JS → JZCS_JS_1
//   JZCQ 精准传球: JZCQ → JZCQ_SM → JZCQ_SM_1
//                  变体: JZCQ_SS → JZCQ_SS_1, JZCQ_CB → JZCQ_CB_1
//   JZQD 精准抢断: JZQD → JZQD_JD → JZQD_JD_1
//                  变体: JZQD_HF → JZQD_HF_1, JZQD_ZY → JZQD_ZY_1
//   TQBK 头球暴扣: TQBK → TQBK_CD → TQBK_CD_1
//                  变体: TQBK_KZ → TQBK_KZ_1, TQBK_TQ → TQBK_TQ_1
//   DGJG 倒挂金钩: DGJG → DGJG_SX → DGJG_SX_1
//                  变体: DGJG_DL → DGJG_DL_1, DGJG_KB → DGJG_KB_1
//   BLCS 暴力抽射: BLCS → BLCS_SX → BLCS_SX_1  (对地射门，与DGJG对空平行)
//                  变体: BLCS_CB → BLCS_CB_1, BLCS_KB → BLCS_KB_1
//   MSTP 马赛回旋: MSTP → MSTP_MS → MSTP_MS_1
//                  变体: MSTP_SX → MSTP_SX_1, MSTP_WT → MSTP_WT_1
//   NSTP 牛尾巴:   NSTP → (无自动进化，走 _1 通用路径)
//                  变体: NSTP_HX → NSTP_HX_1, NSTP_WT → NSTP_WT_1, NSTP_GR → NSTP_GR_1
//   HWX 蝎子摆尾:  HWX → HWX_SG → HWX_SG_1
//                  变体: HWX_YS → HWX_YS_1, HWX_CF → HWX_CF_1
//   CXZR 冲锋钻入: CXZR → CXZR_GW → CXZR_GW_1
//                  变体: CXZR_JZ → CXZR_JZ_1, CXZR_FS → CXZR_FS_1
//   YDM 远射:      YDM → YDM_GJ → YDM_GJ_1
//                  变体: YDM_JT → YDM_JT_1, YDM_LL → YDM_LL_1
//   JS 假摔:       JS → (无自动进化，走 _1 通用路径)
//                  变体: JS_TD → JS_TD_1, JS_SQ → JS_SQ_1, JS_YD → JS_YD_1
//   SXTQ 嗜血头顶: → BLCS_SX → BLCS_SX_1 (通过 ACTION_REMAP)
//   GJCL 过人策略: → MSTP_MS → MSTP_MS_1 (通过 ACTION_REMAP)
// ============================================================
const ACTIVE_EVOLVE_MAP = {
  // BLCS/DGJG 家族
  'BLCS_SX': 'BLCS_SX_1', 'DGJG_SX': 'DGJG_SX_1',
  'BLCS_CB': 'BLCS_CB_1', 'DGJG_DL': 'DGJG_DL_1',
  'BLCS_KB': 'BLCS_KB_1', 'DGJG_KB': 'DGJG_KB_1',
  // JZCS/TQBK 家族
  'JZCS_CD': 'JZCS_CD_1', 'TQBK_CD': 'TQBK_CD_1',
  'JZCS_JS': 'JZCS_JS_1', 'TQBK_KZ': 'TQBK_KZ_1',
  'JZCS_HX': 'JZCS_HX_1', 'TQBK_TQ': 'TQBK_TQ_1',
  // CCCD/JZCQ 家族
  'CCCD_JQ': 'CCCD_JQ_1', 'JZCQ_SM': 'JZCQ_SM_1',
  'CCCD_SF': 'CCCD_SF_1', 'JZCQ_SS': 'JZCQ_SS_1',
  'CCCD_CS': 'CCCD_CS_1', 'JZCQ_CB': 'JZCQ_CB_1',
  // JZQD 家族
  'JZQD_CJ': 'JZQD_CJ_1',
  'JZQD_JD': 'JZQD_JD_1', 'JZQD_HF': 'JZQD_HF_1', 'JZQD_ZY': 'JZQD_ZY_1',
  // MSTP 家族
  'MSTP_MS': 'MSTP_MS_1', 'MSTP_SX': 'MSTP_SX_1', 'MSTP_WT': 'MSTP_WT_1',
  // NSTP 家族
  'NSTP_HX': 'NSTP_HX_1', 'NSTP_WT': 'NSTP_WT_1', 'NSTP_GR': 'NSTP_GR_1',
  // HWX 家族
  'HWX_SG': 'HWX_SG_1', 'HWX_YS': 'HWX_YS_1', 'HWX_CF': 'HWX_CF_1',
  // CXZR 家族
  'CXZR_GW': 'CXZR_GW_1', 'CXZR_JZ': 'CXZR_JZ_1', 'CXZR_FS': 'CXZR_FS_1',
  // YDM 家族
  'YDM_GJ': 'YDM_GJ_1', 'YDM_JT': 'YDM_JT_1', 'YDM_LL': 'YDM_LL_1',
  // JS 家族
  'JS_TD': 'JS_TD_1', 'JS_SQ': 'JS_SQ_1', 'JS_YD': 'JS_YD_1',
};

// ============================================================
// 变体技能映射 — 主动技能 base action → 可选变体 action 列表
// 客户端 SkillFactory 硬编码了这些变体，服务端需同步返回
//
// 变体系统规则：
//   - ADVANCE_UNLOCK_LV = 11：技能满级后解锁变体选择
//   - 每个家族有 3-4 个可选变体，玩家通过 chooseAdvanceSkill 端点选择
//   - 选中的变体存入 slotData.activeVariant，优先于自动进化
//   - 变体有独立训练进度：learn(是否已学), point(当前进度), maxPoint(满点)
//   - canUpgrade 值：0=锁定/满级, 1=可升级, 3=满级且有变体可训练
//
// 各家族变体说明：
//   CCD 精准长传: CS=超神, JQ=精巧, SF=释放  (全系 condition=3, pass_p)
//   JZCS 精准射门: CD=穿透, HX=弧线, JS=极速  (全系 condition=5, kick_p)
//   JZCQ 精准传球: SM=神妙, SS=神速, CB=超变  (全系 condition=3, pass_p)
//   JZQD 精准抢断: JD=截断, HF=横飞, ZY=转移  (全系 condition=5, resist_p)
//   TQBK 头球暴扣: CD=穿透, KZ=控制, TQ=跳起  (全系 condition=6, resist_p)
//   DGJG 倒挂金钩: SX=嗜血, DL=大力, KB=溃败  (condition=6，kick_p 成长后战斗转 resist_p)
//   BLCS 嗜血/残暴/溃败: SX=嗜血, CB=残暴, KB=溃败 (condition=5，kick_p；嗜血头顶另走高球)
//   MSTP 马赛回旋: MS=魔术, SX=嗜血, WT=舞步  (全系 condition=5, att_p)
//   NSTP 牛尾巴: HX=弧线, WT=舞步, GR=过人  (全系 condition=5, att_p)
//   HWX 蝎子摆尾: SG=闪光, YS=延伸, CF=触发  (全系 condition=6, kick_p)
//   CXZR 冲锋钻入: GW=过网, JZ=卷入, FS=飞身  (全系 condition=5, resist_p)
//   YDM 远射: GJ=攻击, JT=劲射, LL=力量  (全系 condition=5, kick_p)
//   JS 假摔: TD=跳地, SQ=摔倒, YD=移动  (全系 condition=5, 仅 kicke)
// ============================================================
const ADVANCE_SKILL_MAP = {
  // 精准长传家族：JQ=使命必达 / SF=舒服喂球 / CS=猝不及防（顺序对齐三条行为类）
  'CCCD': ['CCCD_JQ', 'CCCD_SF', 'CCCD_CS'],
  // 精准射门家族
  'JZCS': ['JZCS_CD', 'JZCS_HX', 'JZCS_JS'],
  // 精准传球家族
  'JZCQ': ['JZCQ_SM', 'JZCQ_SS', 'JZCQ_CB'],
  // 精准抢断家族（官方截图 §3.8 为 3 分支：坚定信心/后防领袖/正义申诉；JZQD_CJ 保留于 ACTIVE_SKILLS 兼容旧档）
  'JZQD': ['JZQD_JD', 'JZQD_HF', 'JZQD_ZY'],
  // 头球暴扣家族：CD=穿裆 / TQ=弧线 / KZ=假射真传
  'TQBK': ['TQBK_CD', 'TQBK_TQ', 'TQBK_KZ'],
  // 倒挂金钩家族
  'DGJG': ['DGJG_SX', 'DGJG_DL', 'DGJG_KB'],
  // 马赛回旋家族
  'MSTP': ['MSTP_MS', 'MSTP_SX', 'MSTP_WT'],
  // 牛尾巴家族
  'NSTP': ['NSTP_HX', 'NSTP_WT', 'NSTP_GR'],
  // 蝎子摆尾家族
  'HWX':  ['HWX_SG', 'HWX_YS', 'HWX_CF'],
  // 冲锋钻入家族
  'CXZR': ['CXZR_GW', 'CXZR_JZ', 'CXZR_FS'],
  // 远射家族
  'YDM':  ['YDM_GJ', 'YDM_JT', 'YDM_LL'],
  // 假摔家族
  'JS':   ['JS_TD', 'JS_SQ', 'JS_YD'],
  // BLCS 暴力抽射家族（对地射门，与DGJG对空平行）
  'BLCS':  ['BLCS_SX', 'BLCS_CB', 'BLCS_KB'],
  'BLCS_SX': ['BLCS_SX', 'BLCS_CB', 'BLCS_KB'],
  'BLCS_CB': ['BLCS_SX', 'BLCS_CB', 'BLCS_KB'],
  'BLCS_KB': ['BLCS_SX', 'BLCS_CB', 'BLCS_KB'],
  // 特殊技能的变体映射
  'SXTQ':  ['BLCS_SX', 'BLCS_CB', 'BLCS_KB'],
  // pinyin 重映射后的别名
  'qiangduan': ['JZQD_JD', 'JZQD_HF', 'JZQD_ZY'],
  'changchuan': ['CCCD_JQ', 'CCCD_SF', 'CCCD_CS'],
  'baoli_tupo': ['MSTP_MS', 'MSTP_SX', 'MSTP_WT'],
  'zuse': ['BLCS_SX', 'BLCS_CB', 'BLCS_KB'],
  'zhisai': ['JZCQ_SM', 'JZCQ_SS', 'JZCQ_CB'],
  'shufu_weiqiu': ['CCCD_JQ', 'CCCD_SF', 'CCCD_CS'],
  'touqiu_baokou': ['TQBK_CD', 'TQBK_TQ', 'TQBK_KZ'],
  'jingzhun_choushe': ['JZCS_CD', 'JZCS_HX', 'JZCS_JS'],
  'jiashuai': ['JS_TD', 'JS_SQ', 'JS_YD'],
  'daogua_jingou': ['DGJG_SX', 'DGJG_DL', 'DGJG_KB'],
  'baoli_choushe': ['BLCS_SX', 'BLCS_CB', 'BLCS_KB'],
};

// ============================================================
// 号码技能变体映射 — base action → 可选变种列表
// Lv16 解锁变种选择，玩家通过 chooseAdvanceSkill 自主选择 _1/_2/_3 中的一个
// Lv22 后已选变种自动进化到 _mix（传奇版）
// ============================================================
const NUM_ADVANCE_SKILL_MAP = {
  '1':  ['1_1', '1_2', '1_3'],
  '2':  ['2_1', '2_2', '2_3'],
  '3':  ['3_1', '3_2', '3_3'],
  '4':  ['4_1', '4_2', '4_3'],
  '5':  ['5_1', '5_2', '5_3'],
  '6':  ['6_1', '6_2', '6_3'],
  '7':  ['7_1_1', '7_1_2', '7_1_3'],
  '7_1': ['7_1_1', '7_1_2', '7_1_3'],
  '7_2': ['7_2_1', '7_2_2', '7_2_3'],
  '8':  ['8_1', '8_2', '8_3'],
  '9':  ['9_1', '9_2', '9_3'],
  '10': ['10_1', '10_2', '10_3'],
  '11': ['11_1', '11_2', '11_3'],
  '12': ['12_1', '12_2', '12_3'],
  '13': ['13_1', '13_2', '13_3'],
  '14': ['14_1', '14_2', '14_3'],
  '15': ['15_1', '15_2', '15_3'],
  '16': ['16_1', '16_2', '16_3'],
  '17': ['17_1', '17_2', '17_3'], // 18527f5c 的 17_c 是本次消除人墙的演出，不是第四支。
  '18': ['18_1', '18_2', '18_3'],
  '19': ['19_1', '19_2', '19_3'],
  '20': ['20_1', '20_2', '20_3'],
  '21': ['21_1', '21_2', '21_3'],
  '22': ['22_1', '22_2', '22_3'],
  '23': ['23_1', '23_2', '23_3'],
};

// 变体技能固定解锁等级
const ADVANCE_UNLOCK_LV = 12;     // 主动技能：Lv11 满级后，Lv12 解锁第1变体选择
const NUM_ADVANCE_UNLOCK_LV = 16; // 号码技能：Lv16 解锁变种路线选择（_1/_2/_3）
// 进修满点上限：原版 14 张界面截图实证为 0/100（docs/主动技能进阶_图文佐证_2026-10-29.md），
// 每次消耗 1 个进修道具随机 +1/+2/+5/+10（期望 2.0），约 50 个道具练满一条分支。
const ADVANCE_MAX_POINT = 100;

// 进化等级阈值
const EVOLVE_LEVEL = 22;   // 主动技能觉醒进化（Lv22 触发极技能进化）
const LEGEND_LEVEL = 22;   // 传奇/极技能开始（解锁 _mix 进化 + extraActiveSkillTimes）
//
// 强化等级与技能阶段对照：
//   主动技能 (type=1)：
//     Lv1-10  ：基础阶段（训练）
//     Lv11    ：满级
//     Lv12    ：解锁第1变体选择
//     Lv13    ：解锁第2变体选择
//     Lv14    ：全变体解锁
//     Lv22    ：觉醒/极技能进化
//   号码技能 (type=3)：
//     Lv1-15  ：基础阶段，不进化
//     Lv16    ：解锁变种路线选择（_1/_2/_3 三选一）
//     Lv17-21 ：变种训练阶段
//     Lv22    ：已选变种解锁 _mix 传奇进化
//
// 属性加成缩放公式：scale = 1 + (lv-1) × 0.05
//   Lv1  = 100% (base)
//   Lv5  = 120%
//   Lv10 = 145%
//   Lv11 = 150% (满级)
//   Lv20 = 195%
//   Lv22 = 205% (觉醒进化时)
//
// 注意：kicke（体力消耗）不受缩放影响，始终为配置表原始值

// ============================================================
// 根据强化等级进化技能 action
// - num 技能 (type=3)：玩家通过 chooseAdvanceSkill 自主选择变种，Lv22+ 自动进化 _mix
// - active 技能 (type=1)：查 ACTIVE_EVOLVE_MAP 或追加 _1
// - 其他类型不进化
// ============================================================

// 判断某个变体码属于家族的第几条分支（1 起）；无法判断返回 -1
function variantBranchIndex(action) {
  if (!action || !action.includes('_')) return -1;
  const fam = action.split('_')[0];
  const arr = ADVANCE_SKILL_MAP[fam] || NUM_ADVANCE_SKILL_MAP[fam];
  if (!Array.isArray(arr)) return -1;
  const i = arr.findIndex(a => action === a || action.startsWith(a));
  return i >= 0 ? i + 1 : -1;
}

function evolveAction(slotName, action, enhanceLv, evolveBranch) {
  if (!action) return action;

  // 基础家族码**不**自动落到第一变体：
  // 客户端 SkillFactory.createActiveSkill 对未匹配的 action 有 ActiveSkillClass 兜底，
  // 基础技能（TQBK/JZCS/CCCD…）可以正常释放；只有玩家通过进修选择了 activeVariant 才走变体。
  // 旧实现把所有基础码强制映射到 ADVANCE_SKILL_MAP[0]，导致「所有人的头球暴扣都变成同一个
  // 穿裆头球」——这是 2026-10-30 用户反馈的第 8 条问题，别再改回来。
  if (enhanceLv < EVOLVE_LEVEL) return action;

  // 号码技能：变种为玩家自主选择，不自动进化
  // - 基础技能（如 "14"）：保持不变，除非玩家通过 chooseAdvanceSkill 选择了变种
  // - 已选变种（如 "14_2"）：Lv22+ 自动进化到 _mix（传奇版）
  // - 7_1/7_2 特殊处理：它们是 7 的子分裂，Lv16 后各自有 _1/_2/_3 子变种
  if (slotName === 'num') {
    // 已经是 _mix 则不继续
    if (/_mix$/.test(action)) return action;
    // 已选变种（含 _1/_2/_3）：Lv22+ 进化到 _mix
    if (/_\d+$/.test(action) && enhanceLv >= 22) {
      var mix = action + '_mix';
      if (NUM_SKILLS[mix]) return mix;
    }
    // 7_1/7_2 子分裂：Lv16 后各自有 _1/_2/_3 子变种（通过 chooseAdvanceSkill 选择）
    var num7SubEvo = { '7_1': true, '7_2': true };
    if (num7SubEvo[action]) return action; // 不自动进化，等玩家选择
    // 基础技能：不自动进化，保持原样
    return action;
  }

  // 主动技能进化
  if (slotName === 'active') {
    // 已经是进化版本（_1 后缀）则不继续进化
    if (/_1$/.test(action)) return action;
    // 先做 pinyin→abbreviated 重映射
    var real = ACTION_REMAP[action] || action;
    // 旧档可能把基础动作也记成 activeVariant，只有具体分支才可精修。
    const branches = ADVANCE_SKILL_MAP[real];
    if (branches?.length && !branches.includes(real)) return real;
    // 个性限制：只有 wake.evolveBranch 对应分支才允许二次进阶（_1）
    if (evolveBranch && evolveBranch > 0) {
      var _bi = variantBranchIndex(real);
      if (_bi > 0 && _bi !== evolveBranch) return real;
    }
    // 沿 ACTIVE_EVOLVE_MAP 链追踪（如 TQBK_CD → TQBK_CD_1）
    var cur = real;
    while (ACTIVE_EVOLVE_MAP[cur]) {
      cur = ACTIVE_EVOLVE_MAP[cur];
      if (/_1$/.test(cur)) return cur;
    }
    // 通用：追加 _1 后缀
    var generic = cur + '_1';
    return ACTIVE_SKILLS[generic] ? generic : cur;
  }

  return action;
}

// ============================================================
// 槽位 → skillType 映射
// ============================================================
const SLOT_TYPE_MAP = {
  active:   SKILL_TYPE.active,   // 1 — 主动技能
  passive:  SKILL_TYPE.static,   // 2 — 固定加成，不能占用唯一的状态技能槽
  num:      SKILL_TYPE.number,   // 3 — 号码技能
  group:    SKILL_TYPE.group,    // 4 — 关系/群体技能
  state:    SKILL_TYPE.buff,     // 5 — 状态技能
  ultimate: SKILL_TYPE.halo,     // 6 — 阵型技能
};
const SLOT_UI_TYPE = SLOT_TYPE_MAP;

// ============================================================
// 按槽位查找技能配置
// ============================================================
// ============================================================
// 技能图标补齐
// 客户端图标只有 skills/<pic>.png 这 80 张：
//   1-23/29-83（号码技能，图标上就印着号码）、1001-1009（动作）、2001-2009（动作）、
//   3001-3007/3010/3014-3016（特殊技能）、4001、5001-5003、6001
// 3008/3009/3011/3012/4002-4004/5006 在 1.apk、4.4.apk、fix31 三个包里都不存在，
// 客户端会走 Skill_getPic 的兜底（显示默认剪影），所以这里映射到语义最接近的现存图标。
// 早期图标缺图时的替代映射已清空：现在所有槽位都用真实存在的图标（见 applySkillIcons）
const SKILL_PIC_REMAP = {
  // 6002~6016（装备）/ 7001~7019（教练）在 APK 里确实没有图，仍由客户端 Skill_getPic 兜底到 1002.png
};

function remapSkillPic(cfg) {
  if (!cfg) return cfg;
  const dst = SKILL_PIC_REMAP[cfg.pic];
  if (!dst) return cfg;
  return Object.assign({}, cfg, { pic: dst });
}

// 2018-08-21 典藏C罗公告。旧存档中的原始四号技能也使用此标识。
const DUAL_CLUB_ACTION = 'rel_fill_6460027_6450003';
const dualClubSkill = { name: '皇马·尤文双体系', pic: '5006', effect: '',
  intro: '同时计入皇马和尤文，各有另外5名体系队友时，两套教练体系可以同时生效。' };

function getSkillConfig(slotName, action) {
  if (slotName === 'group' && action === DUAL_CLUB_ACTION) return dualClubSkill;
  const tables = {
    num: NUM_SKILLS, active: ACTIVE_SKILLS, passive: PASSIVE_SKILLS,
    group: GROUP_SKILLS, state: STATE_SKILLS, ultimate: ULTIMATE_SKILLS,
    equip: EQUIP_SKILLS, coach: COACH_SKILLS,
  };
  const table = tables[slotName];
  if (!table || !action) return null;
  // 主动技能：先查原 action，找不到则尝试 pinyin→abbreviated 重映射
  if (table === ACTIVE_SKILLS && !table[action] && ACTION_REMAP[action]) {
    return remapSkillPic(table[ACTION_REMAP[action]] || null);
  }
  return remapSkillPic(table[action] || null);
}

// ============================================================
// 将 members_db 的六技能槽 object 转为比赛引擎需要的 skills 数组
// ============================================================
// 老存档可能把正在训练的分支写进 activeVariant。无分支表的预设技能保持兼容。
function learnedVariant(slot) {
  if (!slot.activeVariant || !Array.isArray(slot.upgradeSkill)) return slot.activeVariant;
  const learned = slot.upgradeSkill.filter(v => v?.learn > 0);
  return (learned.find(v => v.pos === slot.activeVariant) || learned[0] || {}).pos;
}

// 号码图仅看已学且选用的本系分支。7_1、7_2 自身是基础动作，_mix 的
// 传奇特效仍由原包 6d1a5f21 和 89fe608c 对数字图号调用 tonumber。
function numberSkillPic({ action, activeVariant, upgradeSkill, legendNumber }, pic) {
  if (legendAction({action,legendNumber})) return pic;
  const variants = NUM_ADVANCE_SKILL_MAP[action];
  if (!Array.isArray(variants) || !variants.includes(activeVariant) || !Array.isArray(upgradeSkill)) return pic;
  const learned = upgradeSkill.some(v => v?.pos === activeVariant && evolutionState(v.learn) === true);
  return learned ? pic + '_1' : pic;
}

// 89fe608c 用 addSkill 作为主动树下标。兼容只保留了该值的旧精修记录，不写回原档。
function evolutionBranch(wake) {
  const current = wake?.evolveBranch;
  const branch = current == null || current === 0 || current === '0' || current === ''
    ? wake?.awake?.addSkill : current;
  return branchNumber(branch);
}

function branchNumber(branch) {
  return (typeof branch === 'number' || typeof branch === 'string') && /^[123]$/.test(branch) ? Number(branch) : 0;
}

// 老档保留数字或数字串。损坏的标记既不授予极版，也不能当成未完成再次扣料。
function evolutionState(value) {
  if (value === true || value === 1 || value === '1') return true;
  if (value == null || value === false || value === 0 || value === '0') return false;
  return null;
}

// 列表、球员详情、实战共用。只允许已学且通过私教觉醒的主动分支二次进阶。
// 本地继承映射。1.apk 没有 10_mix，使用原包能执行的模范进阶。
function legendAction(data) {
  const n = data.legendNumber;
  if (![8,10,11].includes(n) || String(data.action).split('_')[0] !== String(n)) return '';
  return n === 10 ? '10_1' : n + '_mix';
}

function playerSkillAction(slot, data, star, evolveBranch, skillEvolved) {
  if (slot === 'num' && legendAction(data)) return legendAction(data);
  if (slot === 'active' && data.legendEvolved === true) {
    const pos = learnedVariant(data);
    if (ADVANCE_SKILL_MAP[data.action]?.includes(pos) && data.upgradeSkill?.some(v=>v.pos === pos && v.learn>0))
      return evolveAction('active', pos, EVOLVE_LEVEL, 0);
  }
  const chosen = slot === 'passive' ? null : learnedVariant(data);
  const action = chosen || data.action;
  if (slot === 'active') {
    // 转生已在 +22 判定进化，强化重置后保留私教对应的分支。
    const branch = branchNumber(evolveBranch);
    if (!evolutionState(skillEvolved) || !chosen || !branch) return baseActiveAction(action);
    return evolveAction(slot, chosen, EVOLVE_LEVEL, branch);
  }
  return evolveAction(slot, action, star, evolveBranch);
}

// d7de3fbf 从持有者培养值换算对位减益。只保留槽位已有的有效倍率；
// 旧阵型曾把固定点数误写成 att1 等，大于 4 会被原包直接加给对手。
function resistEffect(effect) {
  let result = '';
  if (typeof effect !== 'string') return result;
  // Formula:503–569 直接分隔原串。URL 解码会把 att%31 变成 att1，也会吞掉指数中的 +。
  for (const part of effect.split('&')) {
    const [key, value] = part.split('=', 2);
    if (!value || !/^(att|kick|pass|def|keep|intercept|resist)1$/.test(key)) continue;
    const first = value.split(',', 1)[0].trim();
    if (/^0[bo]/i.test(first)) continue; // LuaJIT tonumber 不识别 JS 的二、八进制前缀。
    const ratio = Number(first);
    if (ratio > 0 && ratio <= 4) {
      result += '&' + key + '=' + ratio;
    }
  }
  return result;
}

// 5ff985b0.getStep 只把字符串 "0" 的门将主动技放到扑救阶段。
// 同一处理用于结构化技能和旧版比赛数组。未知动作及其他槽不套用门将规则。
function keeperActive(skill) {
  return Number(skill?.type) === SLOT_TYPE_MAP.active && /^(YDM|CXZR|HWX)(_|$)/.test(skill.action)
    && Object.hasOwn(ACTIVE_SKILLS, skill.action);
}

function matchSkillPacket(skill) {
  // fae46b12 按上限乘 hp_p 再减当前体力，旧数组缺键时目标为零。
  if (Number(skill?.type) === 3 && skill.action === '10_3' && skill.effect === 'effect=0.5') {
    return { ...skill, effect: NUM_SKILLS['10_3'].effect };
  }
  // 仅兼容旧版显式传奇号码的完整错误签名，保留其他自定义参数和普通进修。
  if (Number(skill?.type) === 3 && skill.action === '20_mix' && skill.effect === 'effect=1.0&kick_p=0.25&att_p=0.1') {
    return { ...skill, effect: NUM_SKILLS['20_mix'].effect };
  }
  if (Number(skill?.type) === 3 && skill.action === '4_mix' && skill.effect === 'def_p=0.2&intercept_p=0.1') {
    return { ...skill, effect: NUM_SKILLS['4_mix'].effect };
  }
  // 旧存档也可能直接保存战斗数组。仅清掉已知占位，保留显式比例。
  if (Number(skill?.type) === 3 && /^23(?:_[123])?$/.test(skill.action) && skill.effect === 'effect=1.0') {
    return { ...skill, effect: '' };
  }
  // e5f63e41、015e973c、6b0e3241、1753a416、9efe7a30 直接使用第二项。
  // 仅给单值回包补零防止 nil 运算。12_3 仍按突破与拦截差修正。
  if (typeof skill?.effect === 'string' && ((Number(skill.type) === 1 && skill.action === 'JZQD_ZY_1')
    || (Number(skill.type) === 3 && ['11_mix', '12_3', '15_mix', '17_mix'].includes(skill.action)))) {
    const effect = skill.effect.replace(/(^|&)effect=(\d+(?:\.\d+)?)(?=&|$)/, '$1effect=$2,0');
    return { ...skill, effect };
  }
  if (Number(skill?.type) === 1 && typeof skill.effect === 'string') {
    const action = skill.action === 'zuse' ? ACTION_REMAP.zuse : skill.action;
    const ground = /^BLCS(?:_(?:SX|CB|KB)(?:_1)?)?$/.test(action);
    const high = /^DGJG(?:_(?:SX|DL|KB)(?:_1)?)?$/.test(action);
    const lob = /^TQBK_TQ(?:_1)?$/.test(action);
    if (ground || high || lob) {
      // 248a5f44 将极版占位读作扣除全部上限。头球吊射另会带入 TurnBuff，空中接力不在此列。
      let effect = skill.effect;
      if (lob || action.endsWith('_1')) effect = effect.split('&').filter(pair => pair !== 'effect=1.0').join('&');
      // d7de3fbf 高球读弹跳。先按原表完成等级成长，保留同名嗜血头顶的高球和弹跳。
      let condition = skill.condition;
      if (high) {
        condition = '6';
        if (!/(^|&)resist_p=/.test(effect)) effect = effect.replace(/(^|&)kick_p=/, '$1resist_p=');
      } else if (ground && /(^|&)kick_p=/.test(effect)) condition = '5';
      return { ...skill, action, condition, effect };
    }
  }
  if (!keeperActive(skill)) return skill;
  const packet = { ...skill, condition: '0' };
  if (typeof skill.effect !== 'string') return packet;
  // d7de3fbf 把双方 kicke 相加。激光笔扣射正，重进不反转。门墙和回血不加射正。
  packet.effect = skill.effect.split('&').flatMap(pair => {
    if (!pair.startsWith('kicke=')) return [pair];
    if (!skill.action.startsWith('HWX')) return [];
    return ['kicke=' + pair.slice(6).split(',').map(v =>
      v.trim() && Number.isFinite(Number(v)) ? -Math.abs(Number(v)) : v).join(',')];
  }).join('&');
  return packet;
}

function buildMatchSkillsArray(dbSkills, enhanceLv, half, formationId, evolveBranch, skillEvolved, reborn, selfName) {
  if (!dbSkills || typeof dbSkills !== 'object') return [];
  if (Array.isArray(dbSkills)) {
    // 已组装的旧战斗数组只对齐明确的基础动作码，保留自定义效果与明确的分支。
    return dbSkills.map(sk => Number(sk?.type) === SLOT_TYPE_MAP.active && Object.hasOwn(ACTIVE_BASE_ALIAS, sk.action)
      ? { ...sk, action: baseActiveAction(sk.action) } : sk
    ).filter(sk => !keeperActive(sk) || enhanceLv >= SLOT_UNLOCK_STAR.active).map(matchSkillPacket);
  }
  const result = [];
  const slotNames = ['active', 'passive', 'num', 'group', 'state', 'ultimate'];
  let idCounter = 45000001;
  half = half || 0;
  formationId = formationId || 0;

  for (const slot of slotNames) {
    const slotData = dbSkills[slot];
    if (!slotData || !slotData.action) continue;

    // 槽位解锁门槛：强化等级不足时该技能这场不生效
    // 依据：SLOT_UNLOCK_STAR（active 1 / passive 2 / num 4 / group 7 / state 9 / ultimate 11）
    // 客户端详情页按同一套门槛显示锁定，之前只在展示层做、战斗层没过滤 →
    // 0 星球员在战斗里六技能全生效，强化升星带来的战力成长形同虚设。
    const unlockStar = SLOT_UNLOCK_STAR[slot] || 0;
    if ((enhanceLv || 0) < unlockStar) continue;

    // state 半场过滤：half=1(上半场) / half=2(下半场)，按技能自身有效期过滤
    // STATE_SKILLS[x].half: 0=全场, 1=仅上半场, 2=仅下半场
    if (slot === 'state' && half > 0) {
      const stateAction = slotData.action;
      const cfgHalf = (STATE_SKILLS[stateAction] && STATE_SKILLS[stateAction].half) || 0;
      if (cfgHalf === 1 && half === 2) continue;
      if (cfgHalf === 2 && half === 1) continue;
    }

    // ultimate 阵型匹配：有 formationId 时检查 slotData.formation 字段
    if (slot === 'ultimate' && formationId > 0) {
      const formation = slotData.formation;
      if (formation && formation !== 'all' && Number(formation) !== 100 && Number(formation) !== Number(formationId)) continue;
    }

    const evolvedAction = playerSkillAction(slot, slotData, enhanceLv || 0, evolveBranch, skillEvolved);
    if (slot === 'group' && slotData.action === DUAL_CLUB_ACTION) continue;
    let cfg = getSkillConfig(slot, evolvedAction);
    // 关系技能：战斗和详情按同一名球员的有向记录选择加成项
    if (slot === 'group' && cfg) cfg = normalizeGroupSkillConfig(cfg, selfName);

    // 球员阵型技能：action 固定 formation_1（客户端只实现这个类），
    // 用 effect 里的 formation=<id> 区分生效阵型，数值按技能等级 10/级（16级=160）。
    // 名称/描述也按阵型区分，不能所有球员都叫「全阵容强化」。
    if (slot === 'ultimate') {
      const meta = getFormationSkillMeta(slotData);
      result.push({
        id: idCounter++,
        name: meta.name,
        type: SLOT_TYPE_MAP[slot] || 6, action: 'formation_1',
        condition: '0,1,2,3,4', turn: 0,
        effect: meta.effect + (reborn ? resistEffect(slotData.effect) : ''),
        pic: (cfg && cfg.pic) || '5006',
        quality: (cfg && cfg.quality) || 0, state: (cfg && cfg.state) || 2,
        passType: '', mutex: '', skillQualityLv: 0,
        formation: meta.fid,
      });
      continue;
    }

    if (!cfg) {
      // 分裂技能（如 7→7_1/7_2）：取第一个分支的 action，避免客户端加载不存在的 No7 模块
      let fallbackAction = slotData.action;
      if (slot === 'num' && NUM_ADVANCE_SKILL_MAP[slotData.action]) {
        const firstBranch = NUM_ADVANCE_SKILL_MAP[slotData.action][0];
        const branchCfg = getSkillConfig(slot, firstBranch);
        if (branchCfg) {
          result.push({
            id: idCounter++, name: branchCfg.name || slotData.name || slotData.action,
            type: SLOT_TYPE_MAP[slot] || 0, action: branchCfg.action || firstBranch,
            condition: branchCfg.condition || '0,1,2,3,4',
            turn: branchCfg.turn !== undefined ? branchCfg.turn : 1,
            effect: computeEffectByLevel(branchCfg.effect || 'effect=1.0', slotData.level || 1, slot, firstBranch), pic: branchCfg.pic || '',
            quality: branchCfg.quality || 0, state: branchCfg.state || 2,
            passType: branchCfg.passType || '', mutex: branchCfg.mutex || '',
            skillQualityLv: branchCfg.skillQualityLv || 0,
          });
          continue;
        }
      }
      result.push({
        id: idCounter++, name: slotData.name || slotData.action,
        type: SLOT_TYPE_MAP[slot] || 0, action: fallbackAction,
        condition: '0,1,2,3,4', turn: 1, effect: computeEffectByLevel('effect=1.0', slotData.level || 1, slot, fallbackAction),
        pic: '', quality: 0, state: 2, passType: '', mutex: '', skillQualityLv: 0,
      });
      continue;
    }

    const battleName = cfg.name || slotData.name || slotData.action;
    const action = cfg.action || evolvedAction;
    const effect = cfg.clubAttr ? cfg.effect : computeEffectByLevel(cfg.effect ?? 'effect=1.0', slotData.level || 1, slot, evolvedAction || slotData.action)
      + (slot === 'state' && reborn ? resistEffect(slotData.effect) : '');
    result.push(matchSkillPacket({
      id: idCounter++,
      name: battleName,
      ...(slot === 'active' ? {
        lv: Math.max(1, Math.min(16, parseInt(slotData.level, 10) || 1)),
        advanceSkill: Object.values(ADVANCE_SKILL_MAP).some(branches =>
          branches.includes(evolvedAction.replace(/_1$/, ''))),
      } : {}),
      type: SLOT_TYPE_MAP[slot] || 0,
      // 官网 gg_545：转生必定进阶五、六号。原包 9184538d 识别状态 _1，
      // 六号仍用 formation_1。对位属性及系数由原服另发，缺少依据时不填。
      action: slot === 'state' && reborn ? cfg.action + '_1' : action,
      condition: cfg.condition || '0,1,2,3,4',
      turn: cfg.turn !== undefined ? cfg.turn : 1,
      effect,
      pic: slot === 'num' ? numberSkillPic(slotData, cfg.pic) : cfg.pic || '',
      quality: cfg.quality || 0, state: cfg.state || 2,
      passType: cfg.passType || '', mutex: cfg.mutex || '',
      skillQualityLv: cfg.skillQualityLv || 0,
    }));

    // 基础被动与进修是独立来源。同一已学分支在旧记录中重复出现时也只追加一次。
    if (slot === 'passive' && Array.isArray(slotData.upgradeSkill)) {
      const applied = new Set();
      for (const v of slotData.upgradeSkill) {
        if (!(v?.learn > 0)) continue;
        const attr = String(v.pos || '').replace(/^passive_/, '');
        if (!ATTR_ORDER.includes(attr) || applied.has(attr)) continue;
        // 部分旧档只存 pos 和 learn。与详情生成器共用该等级的基础值，不在登录时补写。
        const val = passiveBranchValue(v, attr, Object.values(_parseEffectPairs(effect))[0]);
        if (!isFinite(val)) continue;
        applied.add(attr);
        result.push({
          id: idCounter++,
          name: v.name || ((ATTR_LABEL[attr] || attr) + '强化'),
          type: SLOT_TYPE_MAP.passive, action: 'passive_' + attr,
          condition: '0,1,2,3,4', turn: 0,
          effect: attr + '=' + val, pic: 'tili',
          quality: 0, state: 2,
          passType: '', mutex: '', skillQualityLv: 0,
        });
      }
    }
  }
  return result;
}

// ============================================================
// 将六技能槽转为阵容页需要的 skills 数组（包含 UI 展示字段）
// ============================================================
// 槽位解锁所需的强化等级
const SLOT_UNLOCK_STAR = {
  active: 1, passive: 2, num: 4, group: 7, state: 9, ultimate: 11,
};

// ============================================================
// 技能栏「可见性」按品质（突破）逐级开放（2026-10-31 用户口径）
// ------------------------------------------------------------
//   白 Q1：只显示 主动技能
//   绿 Q2：+ 被动技能        （「绿色品质球员初始可见技能只有主动技能和被动技能」）
//   蓝 Q3：+ 号码技能        （突破到蓝色后可见）
//   紫 Q4：+ 组合(关系)技能  （再下一品质可见）
//   红 Q5 及之后（金 Q6）：显示全部（状态技能 + 最终奥义）
// 证据：客户端**不按 quality/star 过滤技能**，showSkills() 对 member.skills 数组
//   逐条无条件生成列表项（89fe608c:4148-4171），「不可见」只能由服务端不放进数组
//   （客户端没有 setVisible(false) 分支，进数组的最多画成灰卡+锁）。
//   所以这里在 buildDetailSkillsArray 里直接跳过未到品质的槽。
// 与 SLOT_UNLOCK_STAR 的关系（原版「品质卡强化上限、强化等级解锁技能栏」）：
//   QUALITY_MAX_STAR = {1:1, 2:2, 3:4, 4:7, 5:11, 6:16} 正好是各槽 unlockStar 的上限
//   —— 白最多 +1（只够开主动）、绿 +2（+被动）、蓝 +4（+号码）、紫 +7（+组合）、
//   红 +11（+状态/奥义）。可见性按品质、激活仍按强化星级，两套口径互不冲突，
//   客户端锁文案「强化+%s开启」显示的仍是强化等级。
// ============================================================
const SLOT_VISIBLE_QUALITY = {
  active: 1, passive: 2, num: 3, group: 4, state: 5, ultimate: 5,
};
// quality<=0 或缺省 = 不裁剪（内部组装变体数据等场景）
function slotVisibleForQuality(slot, quality) {
  const need = SLOT_VISIBLE_QUALITY[slot] || 1;
  const q = Number(quality);
  if (!q || q <= 0) return true;
  return q >= need;
}
// 与 buildDetailSkillsArray 完全同一条裁剪规则；member@upgradeSkill 等
// 「按下标+1 反查槽位」的端点必须用它，否则点 A 升 B（历史事故见 squad.js 注释）。
function visibleSkillSlots(quality) {
  return ['active', 'passive', 'num', 'group', 'state', 'ultimate']
    .filter(s => slotVisibleForQuality(s, quality));
}

// 技能「进修」开启所需的突破星级（客户端读 skill.needBreakStar）
// 依据：客户端 playerDetail.skill.study.tip3「突破至%s星后开启」，
// 判据 member.breakStar >= skill.needBreakStar（转生球员 girlFriend.zsFlag==ReBorn 直接放行）。
// 3ebda0be:356、a1a602dd 的 openFunc2Star1 明列号码技一星，gg_506 关系技二星。
// 主门槛是「强化等级 >= 12 + 技能满级」，见 ADVANCE_UNLOCK_LV / SLOT_MAX_LEVEL。
// 客户端只有在 needBreakStar > 0 时才会提示「突破至%s星后开启」。
const SLOT_NEED_BREAK_STAR = {
  active: 0, passive: 0, num: 1, group: 2, state: 0, ultimate: 0,
};

// 进修道具图标（客户端拼 common/itemIcon/<itemPic>.png）
// 实物图标已在 APK 中确认：jinxiu_jiqiao / jinxiu_liliang / jinxiu_yishi / jinxiu_zhanshu
// 三种材料见存档《3DM_球员进阶攻略》。贴吧图 516、517 的主动分支依次为角旗、训练锥、人墙。
// 按用户确认，主动、被动、号码、关系四类的进修材料都按力量、技巧、意识排列。
// 进修道具 itemId（与排位商店/背包一致）：jinxiu_* 图标 -> 道具 id
const STUDY_ITEM_ID = {
  jinxiu_jiqiao: 9102,
  jinxiu_liliang: 9101,
  jinxiu_yishi: 9103,
  jinxiu_zhanshu: 9104,
};

const STUDY_BRANCH_PICS = Object.freeze(['jinxiu_liliang', 'jinxiu_jiqiao', 'jinxiu_yishi']);
const STUDY_ITEM_PIC = {
  active: STUDY_BRANCH_PICS,
  num: STUDY_BRANCH_PICS,
  group: STUDY_BRANCH_PICS,
  ultimate: ['jinxiu_zhanshu', 'jinxiu_zhanshu', 'jinxiu_zhanshu'],
  passive: STUDY_BRANCH_PICS,
  state: ['jinxiu_yishi'],
};

// 状态技 16 为 fix103 本地决定。gg_435 只确认总体上限，未给逐槽表。
const SLOT_MAX_LEVEL = {
  active: 12, passive: 12, num: 16, group: 14, state: 16, ultimate: 16,
};

// ============================================================
// 按技能等级缩放 effect 字符串（方案B：线性增量）
// 公式：value = base + increment * (lv - 1)
// 只缩放 SKILL_DELTA_BY_SLOT 中配置的 key，不缩放 kicke（体力消耗）等
// lv 上限 12（满级），每家族增量不同
// ============================================================
const SKILL_DELTA_BY_SLOT = {
  active: {
    TQBK:  { resist_p: 0.01 },
    JZCS:  { kick_p: 0.01 },
    BLCS:  { kick_p: 0.01 },
    DGJG:  { kick_p: 0.01 },
    MSTP:  { att_p: 0.01 },
    NSTP:  { att_p: 0.01, pass_p: 0.01 },
    JS:    { effect: 0.005 },
    JZCQ:  { pass_p: 0.01 },
    CCCD:  { pass_p: 0.01 },
    JZQD:  { resist_p: 0.01 },
    YDM:   { keep_p: 0.03 },
    CXZR:  { hp_p: 0.02 },
    HWX:   { kicke: 0.01 },
  },
  passive: {
    // 官方「属性加成」满级约 +52（关键信息汇总 §一）：base 10 + 4×(12-1) = 54
    hp: 4, att: 4, def: 4, kick: 4, pass: 4, intercept: 4, resist: 4, keep: 4,
  },
  state: {
    QZGS: { effect: 4 },
    JIESHA: { effect: 9 },
    SUDJ: { effect: 8 },
    SUDZ: { effect: 8 },
  },
  ultimate: {
    formation_1: { att: 11, def: 11, kick: 11, pass: 11, intercept: 11, resist: 11, keep: 11 },
  },
  // 号码技能：1 号有截图锚点（Lv16 = 25% 守门，Lv1 = 10%），每级 +1%；其余号码走通用缩放
  num: {
    '1': { keep_p: 0.01 }, '1_1': { keep_p: 0.01 }, '1_2': { keep_p: 0.01 }, '1_3': { keep_p: 0.01 },
  },
};

// 号码/关系技能的通用等级成长：effect 里的 *_p 每级 +0.5 个百分点；
// effect= 这类触发概率不动，避免把 100% 顶爆。
function genericPctScale(effectStr, inc) {
  return effectStr.replace(/([a-zA-Z_]+)=([\d.]+(?:,[\d.]+)*)/g, (match, key, valsStr) => {
    if (!/_p$/.test(key)) return match;
    const vals = valsStr.split(',').map(v => {
      const num = parseFloat(v) + 0.005 * inc;
      return num.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
    });
    return key + '=' + vals.join(',');
  });
}

function computeEffectByLevel(effectStr, lv, slotName, action) {
  if (!effectStr || !lv || lv <= 1) return effectStr;
  // 号码、关系进阶为固定值。主动二次进阶仍按原家族等级增长，否则满级穿裆从 39% 退回 28%。
  if ((slotName === 'num' || slotName === 'group') &&
      /_(\d+|mix)$/.test(String(action || ''))) return effectStr;
  const maxLv = SLOT_MAX_LEVEL[slotName] || 12;
  if (lv > maxLv) lv = maxLv;
  if (slotName === 'active') action = baseActiveAction(action);
  const inc = (lv - 1);
  const slotDelta = SKILL_DELTA_BY_SLOT[slotName];
  // 号码/关系技能没有单独的增量表（它们的 effect 全是百分比），按「每级 +0.5 个百分点」通用缩放；
  // 不改 effect= 这类触发概率，避免把 100% 概率顶爆。
  if (!slotDelta && (slotName === 'num' || slotName === 'group')) return genericPctScale(effectStr, inc);
  if (!slotDelta) return effectStr;
  let delta = null;
  // passive 槽的增量表是「属性名→每级增量」扁平表，与 action 名（hp_up/jump_up…）不是一一对应
  // （例如 jump_up 的效果键是 resist），所以直接整表命中 effect 里的属性键。
  if (slotName === 'passive') {
    delta = slotDelta;
  } else if (action) {
    // 先精确匹配 action
    delta = slotDelta[action] || null;
    // 尝试取 action 家族前缀（下划线前部分）
    if (!delta) {
      const family = action.includes('_') ? action.split('_')[0] : action;
      delta = slotDelta[family] || null;
    }
  }
  if (!delta) {
    if (slotName === 'num' || slotName === 'group') return genericPctScale(effectStr, inc);
    return effectStr;
  }
  // passive 的增量表是「属性名→每级增量」的扁平表，按家族前缀查会拿到一个数字；
  // 这时直接用整张表，让 effect 里的属性键（hp/resist/…）自己去命中。
  if (typeof delta === 'number') delta = slotDelta;
  if (!delta) {
    if (slotName === 'num' || slotName === 'group') return genericPctScale(effectStr, inc);
    return effectStr;
  }
  return effectStr.replace(/([a-zA-Z_]+)=([\d.]+(?:,[\d.]+)*)/g, (match, key, valsStr) => {
    if (!(key in delta)) return match;
    const d = delta[key] * inc;
    const vals = valsStr.split(',').map(v => {
      const num = parseFloat(v) + d;
      return num.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
    });
    return key + '=' + vals.join(',');
  });
}

// ============================================================
// 技能描述渲染（2026-10-30）
// 客户端详情页读的是 skill.intro（89fe608c:1315 Member_decodeName(slot26)），
// 而旧实现直接下发配置表里 Lv1 的静态 intro：
//   · 技能升到 12 级，描述还写着 "+10 点"（实际 54 点）；
//   · 主动技能写着 "增加 28%"，实际 Lv12 是 39%；
//   · 关系技能前面带 "关系技能："、"被动技能：属性加成" 这类类型废话。
// 这里统一按当前等级重算描述，并去掉类型前缀。
// ============================================================
const ATTR_LABEL = {
  hp: '体力', att: '突破', def: '抢断', kick: '射门',
  pass: '传球', intercept: '拦截', resist: '弹跳', keep: '守门',
  kicke: '体力消耗', effect: '触发概率',
};
const ATTR_KEY_BY_LABEL = {
  '体力': 'hp', '突破': 'att', '抢断': 'def', '射门': 'kick',
  '传球': 'pass', '拦截': 'intercept', '对抗': 'resist', '弹跳': 'resist', '守门': 'keep',
};

function _escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function _parseEffectPairs(effectStr) {
  const out = {};
  if (!effectStr) return out;
  for (const seg of String(effectStr).split('&')) {
    const i = seg.indexOf('=');
    if (i < 0) continue;
    const k = seg.slice(0, i).trim();
    const v = seg.slice(i + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function _fmtDescNum(n) {
  if (!isFinite(n)) return String(n);
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : String(r);
}

// 去掉「被动技能：属性加成，」这类类型前缀；再去掉技能名本身的前缀。
function _stripSkillTypePrefix(intro, name) {
  let s = String(intro || '');
  s = s.replace(/^(主动技能|被动技能|状态技能|阵型技能|关系技能|号码技能|终极技能|俱乐部属性)[：:]\s*/, '');
  s = s.replace(/^属性加成[，,、]?\s*/, '');
  s = s.replace(/^能够\s*/, '');
  if (name) {
    s = s.replace(new RegExp('^' + _escapeRegExp(name) + '[：:]\\s*'), '');
  }
  // 旧配置里混进了攻略式吐槽（「对付任意球的」「后腰没其他号码时就用」「当前版本改成了废材」），
  // 不是技能机制，统一去掉，避免和新的网游文风打架。
  s = s.replace(/[。；]\s*(对付|非常实用|后腰没|前腰没|当前版本|神技能|7号强烈|现在版本|鸡肋|不太推荐|个人建议|强烈推荐|基本上)[^。；]*[。；]?/g, '。');
  return s.trim();
}

// 把描述里的百分比/点数替换成当前等级的实际值。
// 只替换后面跟 % 或「点」的数字，避免误伤 "Lv16"、"30% 概率" 之外的等级数字。
function _replaceEffectNumbers(intro, cfg, slot, lv, action) {
  if (!intro) return intro;
  const baseEffect = computeEffectByLevel(cfg && cfg.effect ? cfg.effect : '', 1, slot, action);
  const curEffect = computeEffectByLevel(cfg && cfg.effect ? cfg.effect : '', lv || 1, slot, action);
  const basePairs = _parseEffectPairs(baseEffect);
  const curPairs = _parseEffectPairs(curEffect);
  let out = String(intro);
  for (const key of Object.keys(basePairs)) {
    if (curPairs[key] === undefined) continue;
    const b = parseFloat(basePairs[key]);
    const c = parseFloat(curPairs[key]);
    if (!isFinite(b) || !isFinite(c) || b === c) continue;
    if (/_p$/.test(key)) {
      const bPct = Math.round(b * 1000) / 10;
      const cPct = Math.round(c * 1000) / 10;
      out = out.replace(new RegExp(_escapeRegExp(bPct) + '\\s*%', 'g'), cPct + '%');
    } else {
      out = out.replace(new RegExp('(^|[^\\d.])' + _escapeRegExp(b) + '(?=\\s*点)', 'g'), function (m, p1) {
        return p1 + c;
      });
    }
  }
  return out;
}

// 逐人表是有方向的。relations.json 为生成搭档时按无序对去重，不能用来反查双方各自的属性。
// 仅按原姓名、原位置、搭档的完整组合取值，不读用户改名，也不反向推断。
let relationAttrs;
function relationOwner(template, skills) {
  const group = skills?.group;
  if (!template || !group?.action || group.selfLinked || group.action !== template.skills?.group?.action) return '';
  const position = ['门将', '后卫', '后腰', '前腰', '前锋'][template.type];
  return position && template.name ? position + '|' + template.name : '';
}

function relationAttribute(owner, partner) {
  if (!relationAttrs) {
    const csv = require('fs').readFileSync(require('path').join(__dirname, 'data', '37_player_skills_2016-11-28.csv'), 'utf8');
    relationAttrs = new Map();
    for (const line of csv.trim().split(/\r?\n/).slice(1)) {
      const [position, name, , , , , , buddy, label] = line.split(',').map(x => x.trim());
      if (!name || !buddy || name === buddy || !ATTR_KEY_BY_LABEL[label]) continue;
      relationAttrs.set([position, name, buddy].join('|'), label);
    }
  }
  return relationAttrs.get(owner + '|' + partner);
}

function normalizeGroupSkillConfig(cfg, selfName) {
  if (!cfg) return cfg;
  // 俱乐部属性分支是多属性加成，不能按单项关系技能收敛
  if (cfg.clubAttr) return cfg;
  const pairs = _parseEffectPairs(cfg.effect || '');
  const pctKeys = Object.keys(pairs).filter(function (k) { return /_p$/.test(k); });
  if (pctKeys.length === 0) return cfg;
  let key = pctKeys[0];
  if (selfName && cfg.partner) {
    const label = relationAttribute(selfName, cfg.partner);
    const mapped = label ? ATTR_KEY_BY_LABEL[label] : '';
    if (mapped) key = mapped + '_p';
  }
  const val = pairs[key] !== undefined ? pairs[key] : pairs[pctKeys[0]];
  const label = key === 'resist_p' ? '弹跳' : ATTR_LABEL[key.replace(/_p$/, '')] || key;
  const pct = _fmtDescNum(parseFloat(val) * 1000 / 10);
  return Object.assign({}, cfg, {
    effect: key + '=' + val,
    intro: '如果球场上自己和' + (cfg.partner || '搭档') + '同时在场，' + label + '增加' + pct + '%',
  });
}

// 统一渲染某个技能在当前等级的 intro。
function renderSkillIntro(slot, cfg, lv, action, opts) {
  opts = opts || {};
  if (!cfg) return '';
  let text = _stripSkillTypePrefix(cfg.intro || cfg.name || '', cfg.name);
  if (slot === 'passive') {
    const pairs = _parseEffectPairs(computeEffectByLevel(cfg.effect || '', lv || 1, slot, action));
    const keys = Object.keys(pairs);
    if (keys.length > 0) {
      const key = keys[0];
      const label = ATTR_LABEL[key.replace(/_p$/, '')] || key;
      text = '增加自身' + _fmtDescNum(parseFloat(pairs[key])) + '点' + label + '值';
    }
    return text;
  }
  if (slot === 'state') {
    const pairs = _parseEffectPairs(computeEffectByLevel(cfg.effect || '', lv || 1, slot, action));
    const scope = cfg.half === 1 ? '仅上半场生效' : (cfg.half === 2 ? '仅下半场生效' : '全场生效');
    text = scope + '，各项能力 +' + pairs.effect + '，体力 +' + (10 * pairs.effect);
    return text;
  }
  if (slot === 'group') {
    const norm = normalizeGroupSkillConfig(cfg, opts.selfName);
    if (norm.clubAttr) return _stripSkillTypePrefix(norm.intro || '', norm.name);
    const pairs = _parseEffectPairs(computeEffectByLevel(norm.effect || '', lv || 1, 'group', action));
    const key = Object.keys(pairs)[0];
    if (key && /_p$/.test(key)) {
      return '如果球场上自己和' + (norm.partner || '搭档') + '同时在场，' +
        (key === 'resist_p' ? '弹跳' : ATTR_LABEL[key.replace(/_p$/, '')] || key) + '增加' +
        _fmtDescNum(parseFloat(pairs[key]) * 100) + '%';
    }
    return _stripSkillTypePrefix(norm.intro || '', norm.name);
  }
  if (slot === 'ultimate' && opts.formMeta) return opts.formMeta.intro;
  // 激光笔的 kicke 表示射正率变化，通用描述只会替换以 _p 结尾的百分数。
  if (slot === 'active' && baseActiveAction(action) === 'HWX') {
    const pairs = _parseEffectPairs(computeEffectByLevel(cfg.effect, lv, slot, action));
    return '对方本次射门的射正率降低' + _fmtDescNum(Math.abs(Number(pairs.kicke)) * 100) + '个百分点。';
  }
  // 传球动作决定默认球路。教练与装备可在场内改变最终来球。
  if (slot === 'active' && /^(CCCD|JZCQ)(_|$)/.test(action)) {
    const ball = cfg.passType === '6' ? '高空球' : '地面球';
    const pairs = _parseEffectPairs(computeEffectByLevel(cfg.effect, lv, slot, action));
    const pct = v => _fmtDescNum(Number(v) * 100) + '%';
    const base = '默认传' + ball + '，传球值+' + pct(pairs.pass_p) + '。';
    if (/_(JQ|SM)(_1)?$/.test(action)) return base + '前锋射正率+' + pct(pairs.kicke) + '。';
    if (/_(SF|SS)(_1)?$/.test(action)) return base + '传球值的' + pct(pairs.pass_e) + '转为射门威力。';
    return base + (action.includes('_') ? text : '');
  }
  if (slot === 'active' && /^(JS_(TD|YD|SQ)|CXZR_GW)(_1)?$/.test(action)) {
    const pairs = _parseEffectPairs(computeEffectByLevel(cfg.effect, lv, slot, action));
    const pct = v => _fmtDescNum(Number(v) * 100) + '%';
    if (action.startsWith('CXZR_GW') && pairs.hp_p?.includes(',')) {
      const [keeper, backs] = pairs.hp_p.split(',');
      return '门将恢复' + pct(keeper) + '体力，全体后卫恢复' + pct(backs) + '体力。';
    }
    if (action.startsWith('JS_') && Number.isFinite(Number(pairs.effect))) {
      const result = action.startsWith('JS_TD') ? '失败免黄牌。' :
        action.startsWith('JS_SQ') ? '禁区外成功也判点球。' : '失败会吃黄牌。';
      return '假摔骗判概率额外提高' + pct(pairs.effect) + '。' + result +
        (action.endsWith('_1') ? '触发时回满体力。' : '');
    }
  }
  const intro = _replaceEffectNumbers(text, cfg, slot, lv, action);
  // 89fe608c:1289–1299 首屏只显示数行。进阶重绘也要提示，不能把占位号当成已分配。
  if (slot === 'num' && opts.jerseyNum != null) {
    const required = parseInt(action, 10);
    if (required > 0 && Number(opts.jerseyNum) !== required) {
      return '未分配 ' + required + ' 号球衣，本技能不生效。' + intro;
    }
  }
  return intro;
}

// 被动技能（2号）进修：ima 攻略 132/126 明确「2号技能 3 修，三项被动属性均有加成」，
// 强化 +13/+14/+15 各学 1 个分支。原版没有客户端被动分支类，分支只改属性，所以这里
// 按「基础属性 + 推荐属性 + 位置副属性」生成三条；这是重建值，标 TODO_VERIFY。
const PASSIVE_ADVANCE_UNLOCK_LV = 13;
const ATTR_ORDER = ['hp', 'att', 'kick', 'pass', 'def', 'keep', 'intercept', 'resist'];
const PASSIVE_SECOND_ATTR = { 0: 'keep', 1: 'def', 2: 'intercept', 3: 'att', 4: 'kick' };
function passiveBranchValue(branch, attr, fallback) {
  return Number(branch?.effect ? _parseEffectPairs(branch.effect)[attr] : fallback);
}
function getPassiveBranchDefs(slotData, skLv, opts) {
  const baseCfg = PASSIVE_SKILLS[slotData.action];
  if (!baseCfg) return [];
  const basePairs = _parseEffectPairs(computeEffectByLevel(baseCfg.effect || '', skLv || 1, 'passive', slotData.action));
  const baseKey = (Object.keys(basePairs)[0] || 'hp').replace(/_p$/, '');
  const recIdx = parseInt(opts.recommandAdd, 10);
  const recKey = (recIdx >= 0 && recIdx < ATTR_ORDER.length) ? ATTR_ORDER[recIdx] : '';
  const posKey = PASSIVE_SECOND_ATTR[parseInt(opts.type, 10)] || 'kick';
  const attrs = [];
  for (const k of [baseKey, recKey, posKey].concat(ATTR_ORDER)) {
    if (k && attrs.indexOf(k) < 0) attrs.push(k);
  }
  const val = parseFloat(basePairs[baseKey]);
  // 推荐属性或站位会变化。已有分支按原格保留，避免刷新树时挤掉进度或换材料。
  const fixed = Array(3).fill(null);
  const rows = Array.isArray(slotData.upgradeSkill) ? slotData.upgradeSkill : [];
  for (const [i, row] of rows.entries()) {
    const attr = String(row?.pos || '').replace(/^passive_/, '');
    if (!ATTR_ORDER.includes(attr) || row.pos !== 'passive_' + attr || fixed.includes(attr)) continue;
    const id = Number(row.id) - 1;
    const index = Number.isInteger(id) && id >= 0 && id < 3 ? id :
      rows.length === 3 ? i : attrs.indexOf(attr);
    const target = index >= 0 && index < 3 && !fixed[index] ? index : fixed.indexOf(null);
    if (target >= 0) fixed[target] = attr;
  }
  const available = attrs.filter(k => !fixed.includes(k));
  return fixed.map(function (key, i) {
    const k = key || available.shift();
    const saved = Array.isArray(slotData.upgradeSkill) &&
      slotData.upgradeSkill.find(v => v?.pos === 'passive_' + k && v.learn > 0);
    const value = passiveBranchValue(saved, k, val);
    const num = Number.isFinite(value) ? value : 0;
    const label = ATTR_LABEL[k] || k;
    return {
      id: i + 1,
      pos: 'passive_' + k,
      attr: k,
      name: label + '强化',
      effect: k + '=' + num,
      intro: '增加自身' + _fmtDescNum(num) + '点' + label + '值',
      itemPic: STUDY_ITEM_PIC.passive[i],
    };
  });
}

// 关系技能的三个俱乐部属性分支，正常入口需要升二星。
function getRelationBranchDefs(slotData, star) {
  if (slotData.action === DUAL_CLUB_ACTION || (star || 0) < RELATION_ADVANCE_STAR) return [];
  return RELATION_CLUB_BRANCHES.map(function (b, i) {
    return {
      id: i + 1,
      pos: b.action,
      name: b.name,
      effect: b.effect,
      intro: b.intro,
      itemPic: STUDY_ITEM_PIC.group[i],
    };
  });
}

// 展示层独立处理。分支数组同时用于学习写回，不把极版、图标或 Lua 布尔值写进存档。
function studyAppearance(skill, raw, wake, reborn) {
  const { slot, lv } = skill;
  if (reborn && (slot === 'state' || slot === 'ultimate')) {
    const extra = resistEffect(raw.effect);
    const cfg = getSkillConfig(slot, raw.action);
    if (slot === 'state' && cfg?.action) skill.action = cfg.action + '_1';
    if (slot === 'ultimate') skill.action = 'formation_1';
    skill.effect += extra;
    // d7de3fbf:503 对位减值基于本人的培养属性，不能按对方总属性算百分比。
    const parts = extra.split('&').filter(Boolean).map(pair => {
      const [key, ratio] = pair.split('=');
      const label = key === 'resist1' ? '弹跳' : ATTR_LABEL[key.slice(0,-1)];
      return label + ' ' + _fmtDescNum(Number(ratio) * 100) + '%';
    });
    const intro = skill.intro;
    skill.intro = skill.skillIntro = '转生进阶 · ' + intro +
      (parts.length ? '。对位削弱按自身培养值计算，' + parts.join('、') : '');
  }
  const current = learnedVariant(raw);
  // 已选号码、俱乐部关系的主格要与当前分支一致。训练目标 choose 不参与。
  if (current && (slot === 'num' || slot === 'group')) {
    const cfg = getSkillConfig(slot, current);
    if (cfg && (slot === 'num' || cfg.clubAttr)) {
      skill.effect = cfg.effect;
      skill.condition = cfg.condition || '';
    }
  }
  for (const v of skill.upgradeSkill || []) {
    v.learn = v.learn > 0;
    v.choose = v.choose > 0 && !(slot === 'passive' && v.learn);
    // choose 还表示正在训练，不能覆盖另一个已学且正在使用的动作。
    v.canSwitch = slot !== 'passive' && v.learn && v.pos !== current;
    v.pic = skill.pic;
    if (slot !== 'active' || !v.learn) continue;
    const evolved = raw.legendEvolved === true || (evolutionState(wake.awake?.skillEvolved) && evolutionBranch(wake) === v.id);
    const action = evolved ? evolveAction('active', v.pos, EVOLVE_LEVEL, v.id) : v.pos;
    const cfg = getSkillConfig('active', action);
    if (!cfg) continue;
    v.pic = cfg.pic || skill.pic;
    if (action !== v.pos && /_1$/.test(action)) {
      v.skillQualityLv = 2;
      v.name = cfg.name;
      v.intro = v.skillIntro = renderSkillIntro('active', cfg, lv, action);
      v.effect = computeEffectByLevel(cfg.effect, lv, 'active', action);
    }
    if (current === v.pos) {
      skill.skillQualityLv = v.skillQualityLv;
      skill.pic = v.pic;
      skill.effect = v.effect;
      skill.condition = cfg.condition;
    }
  }
  return skill;
}

function buildDetailSkillsArray(dbSkills, enhanceLv, quality, opts) {
  opts = opts || {};
  if (typeof dbSkills === 'number') { enhanceLv = dbSkills; dbSkills = null; }
  if (!dbSkills || typeof dbSkills !== 'object') return [];
  if (enhanceLv === undefined || enhanceLv === null) enhanceLv = 0;
  if (quality === undefined || quality === null) quality = 0;
  const result = [];
  const slotNames = ['active', 'passive', 'num', 'group', 'state', 'ultimate'];
  let idCounter = 1;

  for (const slot of slotNames) {
    // 品质未到的槽位**直接不进数组**（客户端没有隐藏开关，进数组就会画出来）
    if (!slotVisibleForQuality(slot, quality)) continue;
    const raw = dbSkills[slot];
    if (!raw || !raw.action) continue;
    const slotData = slot === 'active' && Object.hasOwn(ACTIVE_BASE_ALIAS, raw.action)
      ? { ...raw, action: baseActiveAction(raw.action) } : raw;

    const cfg = getSkillConfig(slot, slotData.action);
    const unlockStar = SLOT_UNLOCK_STAR[slot] || 0;
    const skLv = slotData.level || 1;
    // 阵型技能：名称/描述/数值按 formation 字段区分（仅 3133 生效的就不能叫全阵容强化）
    const formMeta = (slot === 'ultimate') ? getFormationSkillMeta(slotData) : null;

    // 查找变体列表：主动技能查 ADVANCE_SKILL_MAP，号码技能查 NUM_ADVANCE_SKILL_MAP
    let variantActions = null;
    if (slot === 'active') {
      variantActions = ADVANCE_SKILL_MAP[slotData.action] || null;
      if (!variantActions) {
        const remapped = ACTION_REMAP[slotData.action];
        if (remapped) variantActions = ADVANCE_SKILL_MAP[remapped] || null;
      }
      // 从其他别名的配置动作查回进修家族。
      if (!variantActions && cfg && cfg.action) {
        const cfgAction = cfg.action;
        variantActions = ADVANCE_SKILL_MAP[cfgAction] || null;
        if (!variantActions) {
          // 从 config action 提取家族前缀（取下划线前的部分）
          const family = cfgAction.includes('_') ? cfgAction.split('_')[0] : cfgAction;
          variantActions = ADVANCE_SKILL_MAP[family] || null;
        }
      }
      // config 无 action 字段时，从 slotData.action 提取家族前缀
      if (!variantActions && slotData.action) {
        const srcAction = slotData.action;
        const family = srcAction.includes('_') ? srcAction.split('_')[0] : srcAction;
        variantActions = ADVANCE_SKILL_MAP[family] || null;
      }
    } else if (slot === 'num') {
      variantActions = NUM_ADVANCE_SKILL_MAP[slotData.action] || null;
    }
    // 被动技能 3 修：没有 action 变体，只有属性分支
    const passiveBranchDefs = (slot === 'passive') ? getPassiveBranchDefs(slotData, skLv, opts) : null;
    // 转生降级或旧档已学号码不撤销。恢复树的可见范围，实际新学习仍校验当前门槛。
    const retained = (opts.reborn || slot === 'num') && Array.isArray(slotData.upgradeSkill) && slotData.upgradeSkill.some(v => v?.learn > 0);
    const studyStar = retained ? Math.max(RELATION_ADVANCE_STAR, NUM_ADVANCE_UNLOCK_LV, PASSIVE_ADVANCE_UNLOCK_LV + 2, enhanceLv) : enhanceLv;
    const relationBranchDefs = (slot === 'group') ? getRelationBranchDefs(slotData, studyStar) : null;
    const hasVariants = (Array.isArray(variantActions) && variantActions.length > 0) ||
      (Array.isArray(passiveBranchDefs) && passiveBranchDefs.length > 0) ||
      (Array.isArray(relationBranchDefs) && relationBranchDefs.length > 0);

    // 已存储的变体数据（用户选择 + 训练进度）
    const storedArr = slotData.upgradeSkill || [];
    const storedMap = {};
    if (Array.isArray(storedArr)) {
      for (const v of storedArr) {
        if (v && v.pos) storedMap[v.pos] = v;
      }
    }

    // canUpgrade: 0=暂不可升级, 1=可升级, 2=显示满级, 3=满级且有变体技能可训练, 5=可换技能
    let canUpgradeVal = 0;
    const slotMaxLv = SLOT_MAX_LEVEL[slot] || 12;
    const effectiveMax = (typeof enhanceLv === 'number' && enhanceLv > 0 && enhanceLv < slotMaxLv) ? enhanceLv : slotMaxLv;
    // 变体解锁条件按槽位区分：
    // 此处按面板等级生成树。三、四槽的突破资格在球员展示和进修请求处按原始记录校验。
    let variantUnlocked = false;
    if (hasVariants) {
      if (slot === 'active') {
        variantUnlocked = enhanceLv >= ADVANCE_UNLOCK_LV && quality >= 5 && skLv >= slotMaxLv;
      } else if (slot === 'num') {
        // 号码技满 16 级后才有进修树。
        // 之前只校验星级，lv1 的号码技能也会直接显示「进修」并解锁分支
        variantUnlocked = studyStar >= NUM_ADVANCE_UNLOCK_LV && skLv >= slotMaxLv;
      } else if (slot === 'passive') {
        // ima 126：属性技能 +13 学 1 个、+14 学 2 个、+15 学 3 个
        variantUnlocked = studyStar >= PASSIVE_ADVANCE_UNLOCK_LV && skLv >= slotMaxLv;
      } else if (slot === 'group') {
        // 保留旧数据的分支模板。正常入口另查 +19 升二星。
        variantUnlocked = studyStar >= RELATION_ADVANCE_STAR && skLv >= slotMaxLv;
      }
    }
    if (variantUnlocked) {
      canUpgradeVal = 3; // 满级且满足变体条件，开放变体选择
    } else if (skLv < effectiveMax) {
      canUpgradeVal = 1; // 未达上限，可继续升级
    }

    // 主动技能：玩家还没选进修分支时，面板要显示基础技能名/描述/图标。
    // 关系技能按逐人表收敛成单项属性（用户反馈：关系技能是某一项属性提升）。
    let displayCfg = cfg;
    if (slot === 'group') {
      displayCfg = normalizeGroupSkillConfig(cfg, opts.selfName);
    } else if (slot === 'active' && cfg && !learnedVariant(slotData)) {
      const srcAction = String(slotData.action || '');
      if (srcAction && !/_/.test(srcAction)) {
        const baseCfg = getSkillConfig('active', srcAction);
        if (baseCfg) displayCfg = baseCfg;
      }
    }
    const slotOpts = { selfName: opts.selfName, jerseyNum: opts.jerseyNum, formMeta: formMeta };
    let intro = renderSkillIntro(slot, displayCfg, skLv, slotData.action, slotOpts);
    let displayName = formMeta ? formMeta.name : (displayCfg ? displayCfg.name : (slotData.name || slotData.action));
    // 两版 89fe608c 的 0 会保留强化条件和价格，2 才显示 Image_max_lv。
    // 五六槽没有手动进修入口，当前强化等级卡住时仍要显示下一档条件。
    if ((slot === 'state' || slot === 'ultimate') && skLv >= slotMaxLv) {
      canUpgradeVal = 2;
    } else if (skLv >= slotMaxLv && canUpgradeVal === 0) {
      displayName = displayName + '（满级）';
    }
    // 被动基础效果和已学分支分别列出。同属性分支额外生效一次。
    if (slot === 'passive' && passiveBranchDefs) {
      const learned = passiveBranchDefs.filter(function (b) {
        const st = storedMap[b.pos];
        return st && (st.learn || 0) > 0;
      });
      if (learned.length > 0) {
        intro = intro.replace(/[。]+$/, '') + '。进修另加' + learned.map(function (b) {
          return _fmtDescNum(parseFloat(_parseEffectPairs(b.effect)[b.attr])) + '点' + (ATTR_LABEL[b.attr] || b.attr);
        }).join('、') + '。';
      }
    }
    const entry = {
      id: idCounter++,
      slot: slot,
      name: displayName,
      action: slotData.action, lv: skLv,
      star: displayCfg ? (displayCfg.quality || 1) : 1,
      quality: displayCfg ? (displayCfg.quality || 1) : 1,
      // 客户端 Skill.updateData 只认 activateState（0=锁、1/2=激活，8c0084cc:42-48），
      // isActivate / state 它根本不读；调用方（buildFullMemberInfo）会再按强化星级覆盖一次。
      isActivate: ((Number(enhanceLv) || 0) >= unlockStar), state: 1,
      activateState: ((Number(enhanceLv) || 0) >= unlockStar) ? 1 : 0,
      canUpgrade: canUpgradeVal,
      intro: intro,
      skillName: displayName,
      skillIntro: intro, type: SLOT_UI_TYPE[slot] || 0, skillType: SLOT_TYPE_MAP[slot] || 0, cost: 0,
      needStar: unlockStar, openStar: unlockStar,
      // 进修（study）门槛：突破星级（默认 0 不拦），与强化等级 needStar 是两套东西
      needBreakStar: slotData.action === DUAL_CLUB_ACTION ? 0 : SLOT_NEED_BREAK_STAR[slot] || 0,
      // 进阶/进修所需强化等级：客户端 playerDetail.skill.advanceTip「强化+%s」
      upgradeSkillNeedLv: (slot === 'passive') ? PASSIVE_ADVANCE_UNLOCK_LV : (slot === 'group' ? RELATION_ADVANCE_STAR : ADVANCE_UNLOCK_LV),
      // 89fe608c 原字节码会用 advanceSkillItemPic 控制星星和道具角标。
      // 客户端补丁单独按已学数渲染，主格无需伪造进修道具。
      pic: displayCfg ? (displayCfg.pic || '') : '',
      // 主技能图标不要 itemPic 回退：客户端会把它当 img_mask 的角标贴到技能图标上
      // （setupSkillInfo 89fe608c:1019-1039），看起来像“技能图标带了进修道具图标”。
      // 进修分支的 itemPic 仍在 upgradeSkill[] 里单独下发，学习面板需要。
      condition: displayCfg ? (displayCfg.condition || '') : '',
      turn: displayCfg ? (displayCfg.turn || 0) : 0,
      effect: formMeta ? formMeta.effect : (displayCfg ? computeEffectByLevel((displayCfg.effect || cfg.effect || ''), skLv, slot, slotData.action) : ''),
      passType: displayCfg ? (cfg.passType || '') : '',
      mutex: displayCfg ? (cfg.mutex || '') : '',
      skillQualityLv: displayCfg ? (cfg.skillQualityLv || 0) : 0,
    };
    if (formMeta) entry.formation = formMeta.fid;

    // 变体技能数据：满足变体解锁条件后才返回变体列表
    if (variantUnlocked) {
      entry.advanceSkill = true;
      const selected = Object.values(storedMap).find(v => v.choose > 0);
      entry.upgradeSkillNeedLv = (slot === 'passive') ? PASSIVE_ADVANCE_UNLOCK_LV : (slot === 'group' ? RELATION_ADVANCE_STAR : ADVANCE_UNLOCK_LV);
      entry.currWorthLv = v_currWorthLv(slotData);
      // needWorthLv：已学习变体总数 + 1（每次学习后门槛递增）
      // 进修名额按已学数判断，三个位置及对应的材料始终不变。
      const branchList = (passiveBranchDefs && passiveBranchDefs.length > 0)
        ? passiveBranchDefs
        : ((relationBranchDefs && relationBranchDefs.length > 0) ? relationBranchDefs : variantActions);
      const totalLearnt = branchList.reduce(function (sum, b) {
        const p = (typeof b === 'string') ? b : b.pos;
        return sum + Number(storedMap[p]?.learn > 0);
      }, 0);
      entry.needWorthLv = 1 + totalLearnt;
      const upgradeSkillArr = branchList.map((action, idx) => {
        const isPassive = (typeof action !== 'string');
        const pos = isPassive ? action.pos : action;
        const stored = storedMap[pos] || {};
        const vCfg = isPassive ? null : getSkillConfig(slot, action);
        const isLearned = (stored.learn || 0) > 0;
        // 被动 3 修全部生效，没有“当前使用”概念；choose 只用于 UI 标记已学。
        const isActive = slot === 'passive' ? isLearned : (selected ? selected.pos : slotData.activeVariant) === pos;
        return {
          id: idx + 1,
          pos: pos,
          choose: (slot === 'passive' ? stored.choose > 0 || isLearned : isActive) ? 1 : 0,
          learn: isLearned ? 1 : 0,
          point: Math.min(ADVANCE_MAX_POINT, Number(stored.point) || 0),
          maxPoint: ADVANCE_MAX_POINT,
          currItem: 0, // 玩家回包再按背包填充，模板没有库存。
          canSwitch: slot === 'passive' ? 0 : (isLearned && !isActive ? 1 : 0),
          itemPic: STUDY_ITEM_PIC[slot][idx],
          skillQualityLv: isPassive ? 0 : ((vCfg && vCfg.skillQualityLv) || 0),
          intro: isPassive ? action.intro : renderSkillIntro(slot, vCfg, skLv, action, { selfName: opts.selfName, jerseyNum: opts.jerseyNum }),
          skillIntro: isPassive ? action.intro : renderSkillIntro(slot, vCfg, skLv, action, { selfName: opts.selfName, jerseyNum: opts.jerseyNum }),
          effect: isPassive ? action.effect : slot === 'active' ? computeEffectByLevel(vCfg?.effect || '', skLv, slot, action) : (vCfg?.effect || ''),
          name: isPassive ? action.name : ((vCfg && vCfg.name) || action),
          type: SLOT_UI_TYPE[slot] || 0,
          lv: skLv,
          star: isPassive ? 1 : ((vCfg && vCfg.quality) || 1),
          quality: isPassive ? 1 : ((vCfg && vCfg.quality) || 1),
        };
      });
      entry.upgradeSkill = upgradeSkillArr;
      // 客户端显示 numLearnUpgradeSkill / #upgradeSkill
      entry.numLearnUpgradeSkill = upgradeSkillArr.filter(v => v.learn > 0).length;
      if (slot === 'active') entry.upgradeSkillNeedLv = ADVANCE_UNLOCK_LV + Math.min(2, entry.numLearnUpgradeSkill);
      if (slot === 'passive') entry.upgradeSkillNeedLv = PASSIVE_ADVANCE_UNLOCK_LV + Math.min(2, entry.numLearnUpgradeSkill);
      if (slot === 'num') entry.upgradeSkillNeedLv = NUM_ADVANCE_UNLOCK_LV;
    }

    if (opts.wake) studyAppearance(entry, slotData, opts.wake, opts.reborn);
    // 分支图取基础图，主格在分支生成后再换，避免未学分支也跟着换图。
    if (slot === 'num') {
      entry.pic = numberSkillPic(slotData, entry.pic);
      const action = legendAction(slotData);
      if (action) {
        const cfg = NUM_SKILLS[action];
        const text = renderSkillIntro('num', cfg, skLv, action, {jerseyNum: opts.jerseyNum});
        Object.assign(entry, {action, name:cfg.name, intro:text, skillIntro:text, effect:cfg.effect,
          condition:cfg.condition, pic:cfg.pic, canUpgrade:2, skillQualityLv:2, numLearnUpgradeSkill:0});
        delete entry.upgradeSkill;
      }
    }
    result.push(entry);
  }
  return result;
}

function v_currWorthLv(slotData) {
  return (slotData && slotData.worthLv) || 0;
}

// 初始化球员技能：设等级 + 主动技能预填全部变体为未学习（待玩家选择）
function initSkillsWithVariants(rawSkills, level) {
  const skills = {};
  for (const [slot, sk] of Object.entries(rawSkills || {})) {
    const entry = { ...sk, level: level || 11 };
    if (slot === 'active' && sk.action) {
      let variants = ADVANCE_SKILL_MAP[sk.action] || [];
      if (variants.length === 0) {
        const family = sk.action.includes('_') ? sk.action.split('_')[0] : sk.action;
        variants = ADVANCE_SKILL_MAP[family] || [];
      }
      if (variants.length > 0) {
        entry.upgradeSkill = variants.map((action, idx) => ({
          id: idx + 1,
          pos: action,
          choose: 0,
          learn: 1,
          point: 0,
          maxPoint: ADVANCE_MAX_POINT,
          currItem: 0,
        }));
      }
    }
    skills[slot] = entry;
  }
  return skills;
}

// ============================================================
// 生成的关系技能（同队羁绊）合并
//   data/group_skills.data.json 由 scripts/design/gen-members.js 生成：
//   每个「球队块」内按位置相邻两人结成的同队默契，一条一个 action（needMember 指向搭档）。
//   原版关系表不可得（客户端没有关系配置表，见 docs/skill_progression.md §568），
//   这层是为了让「凑一套同队阵容」有意义的重建设计，标 TODO_VERIFY。
// ============================================================
(function mergeGeneratedGroupSkills() {
  try {
    const fs = require('fs');
    const path = require('path');
    const p = path.join(__dirname, 'data', 'group_skills.data.json');
    if (!fs.existsSync(p)) return;
    const extra = JSON.parse(fs.readFileSync(p, 'utf8'));
    let n = 0;
    for (const [action, cfg] of Object.entries(extra || {})) {
      if (!GROUP_SKILLS[action]) { GROUP_SKILLS[action] = cfg; n++; }
    }
    if (n) console.log('[SKILL] merged ' + n + ' generated group skills');
  } catch (e) {
    console.log('[SKILL] group_skills.data.json merge failed:', e.message);
  }
})();

// ============================================================
// 技能图标定稿（2026-10-29 晚，用户对照实机逐张标注）
// ------------------------------------------------------------
// APK 里技能图标只有 skills/<编号>.png 这一套（1.apk / 3.apk / 4.4.apk 都是 80 张，
// 其中 29 张技能图 + 51 张号码图）。客户端 Skill_getPic 只按 skill.pic 取单张图，
// 找不到退 skills/buff/<pic>.png，再找不到显示 skills/1002.png。
// 所以「进阶技能没有独立图标」——同一家族的所有变体共用一张家族图。
//
// 编号缺口（3008/3009/3011/3012/3013）不是我们漏了，是这三个包里本来就没有这些图。
// ============================================================
const ACTIVE_PIC_BY_FAMILY = {
  // 门墙 / 浴火重生 / 激光笔
  YDM: '1008', menqiang: '1008', yuhuo_chongsheng: '3007', CXZR: '3007', HWX: '3014', jiguangbi: '3014',
  // 传球类：精准长传/直塞与精准传球共用 1003
  CCCD: '1003', JZCQ: '1003',
  // 射门类
  JZCS: '3015', BLCS: '1004', DGJG: '3010', TQBK: '3016', SXTQ: '3016',
  // 抢断 / 突破 / 假摔
  JZQD: '1006', MSTP: '1002', NSTP: '1002', GJCL: '1002', JS: '4001',
  KDNA: '4001', BLNA: '4001',
};
const STATE_PIC = { JIESHA: '5001', QZGS: '5002', SUDZ: '5003', SUDJ: '5003' };
const GROUP_PIC = '3001';       // 关系技能（羁绊）
const ULTIMATE_PIC = '6001';    // 最佳阵容（第 6 槽）
// 被动技能：APK 里是按属性拼音命名的独立图标（skills/<拼音>.png，另有 skills/buff/<拼音>.png 一套）
// 官方 241 人表的被动只有 8 种（体力/守门/弹跳/射门/突破/传球/抢断/拦截），没有「对抗」。
const PASSIVE_PIC_BY_ACTION = {
  hp_up: 'tili', keep_up: 'shoumen', kick_up: 'shemen', jump_up: 'tantiao',
  att_up: 'tupo', pass_up: 'chuanqiu', def_up: 'qiangduan', intercept_up: 'lanjie',
  resist_up: 'qiangduan',   // TODO_VERIFY：官方没有「对抗」被动，暂借抢断图标
};

(function applySkillIcons() {
  // 主动：按家族前缀统一改写（含 _CD/_HX/_1/_mix 等所有进阶变体）
  const fams = Object.keys(ACTIVE_PIC_BY_FAMILY).sort((a, b) => b.length - a.length);
  for (const [action, cfg] of Object.entries(ACTIVE_SKILLS)) {
    const fam = fams.find(f => action === f || action.startsWith(f + '_'));
    if (fam && cfg) cfg.pic = ACTIVE_PIC_BY_FAMILY[fam];
  }
  for (const [action, cfg] of Object.entries(PASSIVE_SKILLS)) { if (cfg) cfg.pic = PASSIVE_PIC_BY_ACTION[action] || '2002'; }
  for (const [action, cfg] of Object.entries(STATE_SKILLS)) { if (cfg) cfg.pic = STATE_PIC[action] || cfg.pic; }
  for (const cfg of Object.values(GROUP_SKILLS)) { if (cfg) cfg.pic = GROUP_PIC; }
  for (const cfg of Object.values(ULTIMATE_SKILLS)) { if (cfg) cfg.pic = ULTIMATE_PIC; }
})();

// 关系技能改名等覆盖（gen-members 生成：经典组合名 MSN/BBC/典礼中场…）
(function applyGroupSkillOverrides() {
  try {
    const _fs = require('fs');
    const _p = require('path').join(__dirname, 'data', 'group_skill_overrides.json');
    if (!_fs.existsSync(_p)) return;
    const o = JSON.parse(_fs.readFileSync(_p, 'utf8'));
    let n = 0;
    for (const [action, cfg] of Object.entries(o || {})) {
      if (GROUP_SKILLS[action]) { Object.assign(GROUP_SKILLS[action], cfg); n++; }
    }
    if (n) console.log('[SKILL] applied ' + n + ' group skill overrides');
  } catch (e) { /* 忽略 */ }
})();

// 教练「打法技能」——客户端 SkillFactory.createCoachSkill (5ff985b0:355-402) 21 个真实 action。
// 2026-12-11 按反编译各 CoachSkill 子类实际读取的 effect 键校准（数值标 TODO_VERIFY）：
//   ai_1/2/3/4/6/7 读 getEffect("effect", 0)；formation_* 读 getEffectArray("effect", 2) [fid, val]；
//   ban_num 读 getEffectArray("num", 2)；tiexuejiaotou 读分钟数 effect*60；jiaolianshensu/zhongchangjiaosha 读 prob。
const COACH_TACTICS = {
  ai_1: { name: '激进前锋', pic: '3015', effect: 'effect=0.1', intro: '射手优先选择抽射/直接射门，并提升抽射威力' },
  ai_2: { name: '激进门将', pic: '1008', effect: 'effect=0.1', intro: '门将优先选择激进扑救，并提升扑救加成' },
  ai_3: { name: '保守前锋', pic: '3002', effect: 'effect=0.1', intro: '射手优先选择精准射门，并提升推射命中率' },
  ai_4: { name: '保守门将', pic: '1008', effect: 'effect=0.1', intro: '门将可施放技能时优先用技能，选择扑救时获得守门加成。' },
  ai_5: { name: '传球组织', pic: '1003', effect: 'effect=1.0', intro: '按传球球路，优先选择能发动突破或射门技能的接球人' },
  ai_6: { name: '高空英式', pic: '3016', effect: 'effect=0.1', intro: '采用高空传球，优先选择能发动高空射门技能的接球人' },
  ai_7: { name: '机智前锋', pic: '3015', effect: 'effect=0.1', intro: '前锋根据门将状态灵活选择射门方式' },
  ai_8: { name: '横传配合', pic: '1003', effect: 'effect=1.0', intro: '前腰在地面进攻中被盯防时，若体力低于预计对抗消耗，优先横传给同线队友。' },
  formation_kicke_change: { name: '阵型·4-2-2-2', pic: '4-2-2-2', effect: 'effect=4,0.05', intro: '使用 4-2-2-2 阵型时，门将影响对方射正率' },
  formation_hp_change: { name: '阵型·5-3-1-1', pic: '5-3-1-1', effect: 'effect=3,1.1', intro: '使用 5-3-1-1 阵型时，前腰首次持球临时改变体力' },
  // ae511c9b、53944166 返回增量，d7de3fbf 再加基础值。与 coach.js 已有的实战转换一致。
  formation_intercept_change: { name: '阵型·3-2-3-2', pic: '3-2-3-2', effect: 'effect=5,0.1', intro: '使用 3-2-3-2 阵型领先时提升后卫拦截' },
  formation_def_change: { name: '阵型·4-3-2-1', pic: '4-3-2-1', effect: 'effect=1,0.05', intro: '使用 4-3-2-1 阵型时提升门将、后卫和后腰的抢断' },
  formation_turn_change: { name: '阵型·3-1-3-3', pic: '3-1-3-3', effect: 'effect=2,1', intro: '使用 3-1-3-3 阵型时额外增加进攻回合' },
  // gg_527 与 5349131d 只确认压制对象及原串传递，10614 缺少可核实的 att_p。
  point_reduce: { name: '突破压制', pic: '6001', effect: '', intro: '降低对方突破，具体数值待核' },
  defence: { name: '防守占先', pic: '3001', effect: 'effect=1.0', intro: '攻防双方同时耗尽体力时，防守方优先断球' },
  jiaolianshensu: { name: '教练申诉', pic: '6001', effect: 'effect=0.5', intro: '50%概率向裁判申诉改判' },
  changbiantixing: { name: '场边提醒', pic: '6001', effect: 'effect=1.0', intro: '前腰直塞接球时提醒跑位解除盯防' },
  tiexuejiaotou: { name: '铁血教头', pic: '3001', effect: 'effect=60', intro: '60分钟后触发全队体力恢复' },
  chenshengzhuiji: { name: '乘胜追击', pic: '3002', effect: 'effect=0.15', intro: '领先后下一己方进攻回合全队属性强化' },
  ban_num: { name: '封锁号码', pic: '5001', effect: 'num=10,1', intro: '封锁对手指定号码的号码技能' },
  zhongchangjiaosha: { name: '中场绞杀', pic: '3001', effect: 'effect=0.5', intro: '50%概率指挥前腰夹击中场绞杀' },
};
Object.assign(COACH_SKILLS, COACH_TACTICS);

// 教练技能图标：同名的用号码技能图标，其余按关键词映射到已有的主动技能图标
const COACH_PIC_BY_NAME = (() => {
  const numByName = {};
  for (const [k, v] of Object.entries(NUM_SKILLS)) {
    if (!/^\d+$/.test(k) || !v || !v.name) continue;
    if (!numByName[v.name]) numByName[v.name] = k;
  }
  return numByName;
})();
const COACH_PIC_KEYWORDS = [
  ['射门', '3015'], ['射术', '3015'], ['传球', '1003'], ['突破', '1002'], ['控球', '1002'],
  ['抢断', '3001'], ['防守', '3001'], ['拦截', '3001'], ['回防', '3001'], ['绞杀', '3001'],
  ['反击', '3002'], ['头球', '3016'], ['倒钩', '3010'],
];
(function applyCoachPics() {
  let n = 0;
  for (const [action, cfg] of Object.entries(COACH_SKILLS)) {
    if (!cfg) continue;
    // 打法技能（ai_/formation_/…）用 COACH_TACTICS 里显式配置的图标，不参与关键词改写
    if (COACH_TACTICS[action]) continue;
    const byNum = COACH_PIC_BY_NAME[cfg.name];
    if (byNum) { cfg.pic = byNum; n++; continue; }
    const hit = COACH_PIC_KEYWORDS.find(([kw]) => String(cfg.name || '').includes(kw));
    cfg.pic = hit ? hit[1] : '6001';
    n++;
  }
  if (n) console.log('[SKILL] coach pics set: ' + n);
})();

module.exports = {
  SKILL_TYPE, SLOT_TYPE_MAP, SLOT_UI_TYPE, ACTION_REMAP,
  NUM_SKILLS, ACTIVE_SKILLS, PASSIVE_SKILLS, GROUP_SKILLS, STATE_SKILLS, ULTIMATE_SKILLS,
  EQUIP_SKILLS, COACH_SKILLS, ACTIVE_EVOLVE_MAP,
  ADVANCE_SKILL_MAP, NUM_ADVANCE_SKILL_MAP, ADVANCE_UNLOCK_LV, NUM_ADVANCE_UNLOCK_LV, ADVANCE_MAX_POINT,
  EVOLVE_LEVEL, LEGEND_LEVEL, SLOT_UNLOCK_STAR, SLOT_MAX_LEVEL,
  SLOT_VISIBLE_QUALITY, slotVisibleForQuality, visibleSkillSlots,
  SLOT_NEED_BREAK_STAR, STUDY_ITEM_PIC, STUDY_ITEM_ID,
  DUAL_CLUB_ACTION, learnedVariant, evolutionBranch, evolutionState, playerSkillAction, getSkillConfig, buildMatchSkillsArray, buildDetailSkillsArray, evolveAction, variantBranchIndex,
  initSkillsWithVariants, computeEffectByLevel, SKILL_DELTA_BY_SLOT,
  renderSkillIntro, normalizeGroupSkillConfig, relationOwner, ATTR_LABEL, ATTR_KEY_BY_LABEL,
  getPassiveBranchDefs, PASSIVE_ADVANCE_UNLOCK_LV,
  getRelationBranchDefs, RELATION_ADVANCE_STAR, RELATION_CLUB_BRANCHES,
  getFormationSkillMeta, FORM_SKILL_STEP, FORM_SKILL_MAX_LV,
};
