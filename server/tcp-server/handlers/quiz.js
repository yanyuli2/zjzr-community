'use strict';
// ============================================================
// Quiz / Sign-in (签到竞猜) handlers — quiz@* endpoints
// ============================================================
const { db_get, db_upsert, db_update, getPlayerResources } = require('../db');
const { playerBadge, normalizeBadge } = require('../badges');

// ============================================================
// 常量
// ============================================================

// 默认任务定义
const DEFAULT_TASKS = [
  { type: 101, state: 0, curr: 0, need: 1 },   // 签到
  { type: 1,   state: 0, curr: 0, need: 5 },   // 胜场
  { type: 2,   state: 0, curr: 0, need: 10 },  // 进球
];

// 「钻石兑换」面板（CheckIn.title.tip3）商品：**彩票 → 钻石**，不是球员包/训练卡。
// 客户端 8ee2aca7:53-59 读 items[i][1] = 花费彩票（Label_caipiao_count）、
// items[i][2] = 获得钻石（Label_diamond_count）；:175 用 `items[i][1] <= points2` 判定够不够；
// 确认框 lang CheckIn.ExchangeMsg =「%d 彩票 兑换 %d 钻石，请确认是否兑换？」（a1a602dd:199），
// 成功提示 CheckIn.ExchangeSuccess =「彩票兑换钻石成功」（a1a602dd:109）。
// **items 必须是「数组的数组」**：给对象会被 `slot10[1]` 取到 nil → `nil <= number` 直接 Lua 报错，
// 兑换页整体打不开。兑换比例原值 1/3/4.4 APK 语料里查不到 → TODO_VERIFY
// （但面板必须有条目，否则「钻石兑换」整块是死的）。
const EXCHANGE_ITEMS = [
  [10, 100],
  [50, 550],
  [100, 1200],
]; // TODO_VERIFY

// 竞猜选项：必须是客户端 lang key 用的英文串。
// 客户端常量表 71e8ca87:4-9 是 { lost="draw", other="other", draw="lose", win="win" }，
// updateBetGuess（71e8ca87:151-205）拿 keys[i] 跟 win/draw/lost 三个**值**（= "win"/"lose"/"draw"）
// 比较来定位 Panel_1_<i>，传中文（「胜」）会比较失败 → log「panel 空」→ 按钮赔率永远是控件默认值。
// 显示走 lang CheckIn.GuessResultText.win/draw/lose（a1a602dd:2293/2282/1190 = 主胜/平手/主负）。
// 顺序必须和 bwins 一一对应（Panel_1_1=主胜 … Panel_1_3=主负）。
const QUIZ_KEYS = ['win', 'draw', 'lose'];
const QUIZ_BWINS = [2.5, 3.2, 1.8]; // TODO_VERIFY：原赔率无素材可查

// 分享竞猜奖励走**邮件**：lang CheckIn.GuessShareSuccTip =「分享成功，请邮件领取奖励」
// （a1a602dd:671），客户端 a96fe8fa:504-509 分享成功后才发 actions.checkInShare。
// 奖励数值无素材可查 → TODO_VERIFY
const SHARE_REWARD = 20; // TODO_VERIFY

// ============================================================
// 辅助函数
// ============================================================

// 本地日历日。客户端倒计时按本地零点（msToMidnight + CheckIn.GuessStopTime=「晚上24:00」），
// 以前 quizIdOfToday 用 UTC 天（Math.floor(Date.now()/86400000)）会在北京时间早上 8 点换日，
// 跟倒计时差 8 小时 → 跨点后旧注单从面板上消失且永不结算。统一按本地日。
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

// 签到奖励：**彩票**（记进 points1），不是钻石。
// 客户端 71e8ca87:287-299 把 reward 显示在 `Panel_get_login_reward.Image_caipiao.Label_count`
// （Image_caipiao = 彩票图标）上，文案「+N」；`CheckIn.get.tip1`=「今日可领取」、
// `CheckIn.get.button`=「领取」。数量曲线原值 1/3/4.4 APK 语料里查不到 → TODO_VERIFY
function calcSignReward(signTimes) {
  return Math.min(50 + signTimes * 10, 200); // TODO_VERIFY
}

function count(...args) {
  const given = args.filter(x => x !== undefined);
  const n = Number(given[0]);
  return Number.isSafeInteger(n) && n >= 0 && given.every(x => x === n || x === String(n)) ? n : -1;
}

// 获取或创建签到状态
async function getQuizState(userId) {
  const uid = String(userId);
  const rows = await db_get('quiz_state', { userId: uid });
  if (rows.length > 0) {
    const row = {...rows[0]};
    for (const key of ['points1','points2','signTimes']) row[key] = count(row[key] ?? 0);
    if ([row.points1,row.points2,row.signTimes].some(n => n < 0) ||
        !Number.isSafeInteger(row.points1 + row.points2)) return null;
    return row;
  }

  const state = {
    userId: uid,
    points1: 0,
    points2: 0,
    signTimes: 0,
    lastSignDate: '',
    rewardState: 1,
    sharedQuizIds: {},
    tasks: JSON.parse(JSON.stringify(DEFAULT_TASKS)),
  };
  await db_upsert('quiz_state', { userId: uid }, state);
  return state;
}

// 保存签到状态
async function saveQuizState(userId, state) {
  const uid = String(userId);
  const data = { ...state };
  delete data._id;
  await db_upsert('quiz_state', { userId: uid }, data);
}

// 构建 getInfo 返回的公共数据
function buildInfoData(state, quiz) {
  const data = {
    points1: state.points1 || 0,
    points2: state.points2 || 0,
    rewardState: state.lastSignDate === todayStr() && state.rewardState !== 0 ? 1 : 0,
    signTimes: state.signTimes || 0,
    reward: calcSignReward(Number(state.signTimes || 0) + Number(state.lastSignDate !== todayStr())),
    task: (state.tasks || DEFAULT_TASKS).map(t => ({
      type: t.type,
      state: t.state,
      curr: t.curr,
      need: t.need,
    })),
    // 我的竞猜列表：客户端 updateRecentGuessList 读的是 **data 顶层** quizRecords，
    // 每条 {host,key,bwin,points,status,recordTime}；status 0=等待 1=正确 2=错误
    quizRecords: (state.quizHistory || []).slice(-30).reverse().map(r => ({
      host: r.host || '',
      key: r.key || 'win',
      bwin: r.bwin || 0,
      points: r.points || 0,
      status: r.status || 0,
      recordTime: r.recordTime || Date.now(),
    })),
  };
  if (quiz) data.quiz = quiz;
  return data;
}

// ============================================================
// 竞猜（下注）：每天一场「今日焦点战」
// 客户端 CheckIn.updateShowGuessInfo / CheckInGameInfoWidget 消费的字段：
//   quiz.id / cd / quizType / keys / bwins / host / guest / title / matchTime
//   quiz.hostPic / guestPic（原包本地徽章键）
//   quiz.quizRecords = [{index(0 基), points}]
// ============================================================
function currentDayIndex() {
  // 本地日序号（按本地日历的年月日折算），与 msToMidnight 的本地零点同源。
  // 不能用 Date.now()/86400000 —— 那是 UTC 天，会在北京时间早上 8 点换日，
  // 跟「晚上24:00」的截止倒计时差 8 小时。
  const d = new Date();
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
}

function msToMidnight() {
  const now = new Date();
  const end = new Date(now.getTime());
  end.setHours(24, 0, 0, 0);
  return end.getTime() - now.getTime();
}

function quizIdOfToday() {
  return 'q' + currentDayIndex();
}

async function buildDailyQuiz(userId, state) {
  const uid = String(userId);
  let lp = {};
  let pname = '', badge;
  try {
    const rows = await db_get('league_progress', { userId: uid });
    lp = (Array.isArray(rows) && rows[0]) || {};
  } catch (e) { lp = {}; }
  try {
    const prow = await db_get('players', { userId: uid });
    badge = prow[0]?.badge;
    pname = (prow[0] && prow[0].name) || '';
  } catch (e) { pname = ''; }
  const npcs = Array.isArray(lp.npcTeams) ? lp.npcTeams : [];
  const di = currentDayIndex();
  const opp = npcs.length > 0 ? npcs[di % npcs.length] : { name: '联赛劲敌', badge: '1' };
  const quizId = quizIdOfToday();
  const records = (state.quizRecords || []).filter(r => r.quizId === quizId);
  return {
    id: quizId,
    cd: msToMidnight(),
    quizType: 0,
    keys: QUIZ_KEYS,
    bwins: QUIZ_BWINS,
    host: pname || '我的球队',
    guest: opp.name || '联赛劲敌',
    title: '今日焦点战',
    matchTime: new Date().setHours(23, 59, 59, 0),
    hostPic: playerBadge(badge,uid),
    guestPic: npcs.length ? normalizeBadge(opp.badge,opp.name) : '1',
    // quiz.quizRecords 只放**今天这一场**的已投注标记（checkIsBet 用它给 Panel_1_i 上色）。
    // 跨天遗留的注单不挪到新一场上，但仍留在 state.quizRecords 里 —— settleQuiz 现在
    // 会结掉所有未结算注单，不会再像以前那样因为 `quizId !== quizIdOfToday()` 而
    // 永远挂在「等待」、钱也退不回来（CheckIn.GuessRule2：猜不中要返还彩票）。
    quizRecords: records.filter(r => QUIZ_KEYS[count(r.index)] && count(r.points)>0)
      .map(r => ({index:Number(r.index), points:Number(r.points)})),
    // 分享奖励（71e8ca87:442 pushPanel("GuessInfo", ..., quiz.shareReward, quiz.hasShare)
    //  → a041727a:366-368 存到 _shareReward/_hasShare；:153-169 未分享时显示「分享得 N」）
    shareReward: SHARE_REWARD,
    hasShare: !!(state.sharedQuizIds && state.sharedQuizIds[quizId]),
  };
}

// 联赛结算时调用：按真实比分派奖（胜=win 平=draw 负=lose），派奖进 points2，
// 同时把注单在「我的竞猜」历史里标成 1=正确 / 2=错误。
// 结算**所有**未结算注单，不只今天的：以前按 `quizId === quizIdOfToday()` 过滤，
// 昨天下注、今天才打完联赛的注单会永远停在「等待」，钱也退不回来（CheckIn.GuessRule2
// =「如果最终结果与所有竞猜项都不匹配将返还所有投注彩票」，a1a602dd:940）。
async function settleQuiz(userId, hostScore, guestScore) {
  const state = await getQuizState(userId);
  if (!state || (state.quizRecords != null && !Array.isArray(state.quizRecords))) return {settled:0,payout:0};
  const pending = (state.quizRecords || []).slice();
  if (pending.some(r => count(r?.points) < 1 || !QUIZ_KEYS[count(r?.index)])) return {settled:0,payout:0};
  if (pending.length === 0) return { settled: 0, payout: 0 };
  const actual = hostScore > guestScore ? 0 : (hostScore === guestScore ? 1 : 2);
  let payout = 0;
  let settled = 0;
  const history = state.quizHistory || [];
  for (const r of pending) {
    settled++;
    const won = Number(r.index) === actual;
    if (won) {
      payout += Math.floor((r.points || 0) * (QUIZ_BWINS[actual] || 2));
    }
    // 回填历史里的对应注单：优先按注单唯一 id rid 精确匹配，
    // 旧数据（没有 rid）退回 (quizId, index) 匹配最近一条未结算的
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if ((h.status || 0) !== 0) continue;
      const hit = r.rid ? (h.rid === r.rid) : (h.quizId === r.quizId && h.index === r.index);
      if (hit) {
        h.status = won ? 1 : 2;
        break;
      }
    }
  }
  if (!Number.isSafeInteger(state.points1 + state.points2 + payout)) return {settled:0,payout:0};
  state.points2 += payout;
  state.quizRecords = [];
  state.quizHistory = history.slice(-30);
  await saveQuizState(userId, state);
  console.log('[QUIZ] 竞猜结算 userId=' + userId + ' 比分=' + hostScore + ':' + guestScore +
    ' 中奖注数/总注数=' + pending.filter(r => r.index === actual).length + '/' + settled + ' 派奖=' + payout);
  return { settled, payout };
}

// ============================================================
// Handler router
// ============================================================

async function handle(action, params, userId, q) {
  q = q || {};

  // 快速判断：只处理 quiz@ 开头的 action
  if (!action || !action.startsWith('quiz@')) return null;

  const state = await getQuizState(userId);

  if (!state) return {state:0,data:{msg:'请核对彩票余额'}};

  // --- quiz@getInfo ---
  if (action === 'quiz@getInfo') {
    const quiz = await buildDailyQuiz(userId, state);
    return { state: 1, data: buildInfoData(state, quiz) };
  }

  // --- quiz@getReward (领取签到奖励) ---
  if (action === 'quiz@getReward') {
    // 检查今天是否已签到
    const today = todayStr();
    if (state.lastSignDate !== today) {
      // 新的一天，执行签到
      state.signTimes = Number(state.signTimes || 0) + 1;
      state.lastSignDate = today;
      state.rewardState = 0; // 可领取

      // 更新签到任务进度
      const signTask = (state.tasks || []).find(t => t.type === 101);
      if (signTask) {
        signTask.curr = state.signTimes;
        if (signTask.curr >= signTask.need) signTask.state = 1;
      }
    }

    if (state.rewardState === 0) {
      // 发放签到奖励：**彩票**（points1），不是钻石。
      // 客户端 71e8ca87:287-299 把 reward 显示在 `Panel_get_login_reward.Image_caipiao.Label_count`
      // （彩票图标）上，「拥有」= points1 + points2（:289）；以前顺手加了一份钻石，
      // 面板上看不到，属于凭空发钱。
      const reward = calcSignReward(state.signTimes);
      if (!Number.isSafeInteger(state.points1 + state.points2 + reward)) return {state:0,data:{msg:'请核对彩票余额'}};
      state.points1 += reward;
      state.rewardState = 1; // 已领取
      await saveQuizState(userId, state);
    }

    const res = await getPlayerResources(userId);
    return { state: 1, data: { ...buildInfoData(state, await buildDailyQuiz(userId, state)), gold: res.gold, diam: res.diam, energy: res.energy } };
  }

  // --- quiz@getTaskReward ---
  if (action === 'quiz@getTaskReward') {
    const taskId = parseInt(q.taskId) || parseInt(params[0]) || 0;
    const task = (state.tasks || []).find(t => t.type === taskId);
    if (task && task.state === 1) {
      // 标记为已领取
      task.state = 2;
      // 发放任务奖励积分
      const bonus = taskId === 101 ? 20 : (taskId === 1 ? 30 : 40);
      if (!Number.isSafeInteger(state.points1 + state.points2 + bonus)) return {state:0,data:{msg:'请核对彩票余额'}};
      state.points1 += bonus;
      await saveQuizState(userId, state);
    }
    return { state: 1, data: buildInfoData(state) };
  }

  // --- quiz@getQuizInfo ---
  if (action === 'quiz@getQuizInfo') {
    const quiz = await buildDailyQuiz(userId, state);
    return { state: 1, data: buildInfoData(state, quiz) };
  }

  // --- quiz@play (竞猜下注) ---
  // 客户端：actions.checkInQuizPlay = quiz@play?points=%d&index=%s，index 已是 0 基
  if (action === 'quiz@play') {
    const points = count(q.points,q.param1,params[0]);
    const index = count(q.index,q.param2,params[1]);
    if (points <= 0 || isNaN(index) || index < 0 || index >= QUIZ_KEYS.length) {
      return { state: 0, data: { msg: '下注参数不合法' } };
    }
    // 可下注总额 = points1 + points2：客户端 a041727a:49,242 用
    // `points1 + points2 + checkIsBet(...)` 当可投注上限，只看 points2 会把签到彩票算丢。
    if (((state.points1 || 0) + (state.points2 || 0)) < points) {
      return { state: 0, data: { msg: '彩票不足' } };
    }
    const quizId = quizIdOfToday();
    const records = state.quizRecords || [];
    if (!Array.isArray(records) || records.length >= 50) return {state:0,data:{msg:'请先结算已有竞猜'}};
    const myRecords = (state.quizRecords || []).filter(r => r.quizId === quizId);
    if (myRecords.some(r => Number(r.index) === index)) {
      return { state: 0, data: { msg: '该选项已投注' } };
    }
    // 扣注顺序：先扣 points2（竞猜彩票）再扣 points1（签到/任务彩票）。
    // TODO_VERIFY：客户端只给「总数 = points1+points2」和「可兑换 = points2」两个显示口径，
    // 没有下注扣哪个池的证据；这里沿用旧实现的「先扣 points2」，保持 points2 = 竞猜资金池。
    let left = points;
    const takeP2 = Math.min(state.points2 || 0, left);
    state.points2 = (state.points2 || 0) - takeP2;
    left -= takeP2;
    if (left > 0) state.points1 = (state.points1 || 0) - left;
    // 注单唯一 id：结算时靠它回填「我的竞猜」历史状态。
    // 以前用 (quizId, index) 匹配，注单一改天就对不上历史条目 → 状态永远停在「等待」。
    const rid = 'r' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1e6).toString(36);
    records.push({ rid, quizId, index, points });
    // 只保留最近 50 注，避免状态无限增长
    state.quizRecords = records.slice(-50);
    // 「我的竞猜」历史：status 0=等待 1=正确 2=错误，结算时回填
    const quizInfo = await buildDailyQuiz(userId, state);
    const history = state.quizHistory || [];
    history.push({
      rid,
      quizId,
      index,
      key: QUIZ_KEYS[index],
      bwin: QUIZ_BWINS[index] || 0,
      points,
      status: 0,
      host: quizInfo.host + ' VS ' + quizInfo.guest,
      recordTime: Date.now(),
    });
    state.quizHistory = history.slice(-30);
    await saveQuizState(userId, state);
    console.log('[QUIZ] 下注 userId=' + userId + ' index=' + index + ' points=' + points +
      ' 余额=' + state.points2);
    const quiz = await buildDailyQuiz(userId, state);
    return { state: 1, data: buildInfoData(state, quiz) };
  }

  // --- quiz@getExchangeInfo ---
  // 客户端 8ee2aca7:10-13 把整个 data 存成 _exchangeInfo，然后直接读**顶层**的
  //   data.points2      (:31「拥有」Label_have_count)
  //   data.items        (:53-59，每项是 [花费彩票, 获得钻石] 的**数组**)
  //   data.quizRecords  (:76「我的竞猜」历史，字段同 buildInfoData 的 quizRecords)
  // 以前返回 { exchangeInfo: { items: [对象...], records: [] } } —— 三层全错：
  // items 是对象不是数组 → `slot10[1]` 取到 nil → `nil <= points2` 直接 Lua 报错，兑换页打不开。
  if (action === 'quiz@getExchangeInfo') {
    return {
      state: 1,
      data: {
        points2: state.points2 || 0,
        items: EXCHANGE_ITEMS.map(it => [it[0], it[1]]),
        quizRecords: (state.quizHistory || []).slice(-30).reverse().map(r => ({
          host: r.host || '',
          key: r.key || 'win',
          bwin: r.bwin || 0,
          points: r.points || 0,
          status: r.status || 0,
          recordTime: r.recordTime || Date.now(),
        })),
      },
    };
  }

  // --- quiz@exchange（彩票兑换钻石，Actions.lua:882-885 `index=%s`）---
  if (action === 'quiz@exchange') {
    // 两版 8ee2aca7 实际传 0、1、2。旧工具仅用命名 index，兼容其 1 基调用。
    const ids = [q.index, q.param1, params[0]].filter(v => v !== undefined);
    const raw = Number(ids[0]);
    const legacy = q._rawBody === undefined && q.index !== undefined && q.param1 === undefined && params[0] === undefined;
    const item = Number.isSafeInteger(raw) && ids.every(v => v === raw || v === String(raw))
      ? EXCHANGE_ITEMS[legacy && raw > 0 ? raw - 1 : raw] : null;
    if (!item) return { state: 0, data: { msg: '兑换项不存在' } };
    const cost = item[0], gain = item[1];
    const pr = (await db_get('players', { userId: String(userId) }))[0];
    const diamonds = Number(pr?.diam ?? 0);
    if (!pr || !Number.isSafeInteger(diamonds + gain) || diamonds < 0 ||
        !Number.isSafeInteger(Number(state.points2))) return { state: 0, data: { msg: '请核对兑换余额' } };
    if (Number(state.points2) < cost) return { state: 0, data: { msg: '彩票不足，无法兑换' } };
    state.points2 = (state.points2 || 0) - cost;
    await saveQuizState(userId, state);
    await db_update('players', { userId: String(userId) }, { diam: diamonds + gain });
    console.log('[QUIZ] 兑换 userId=' + userId + ' 彩票-' + cost + ' 钻石+' + gain);
    const res = await getPlayerResources(userId);
    return { state: 1, data: { state: 1, points2: state.points2, diam: res.diam, gold: res.gold, energy: res.energy } };
  }

  // --- quiz@share（分享竞猜，Actions.lua:890-893 `index=%s`）---
  //   lang CheckIn.GuessShareSuccTip =「分享成功，请邮件领取奖励」→ 奖励走邮件
  if (action === 'quiz@share') {
    const choices = [q.index, q.param1, params[0]].filter(v => v !== undefined);
    if (!choices.length || ![1, 2, 3].some(n => choices.every(v => v === n || v === String(n)))) {
      return { state: 0, data: { msg: '请核对分享选项' } };
    }
    const key = quizIdOfToday();
    state.sharedQuizIds ??= {};
    if (typeof state.sharedQuizIds !== 'object' || Array.isArray(state.sharedQuizIds)) {
      return {state:0,data:{msg:'请核对分享记录'}};
    }
    const firstTime = !Object.hasOwn(state.sharedQuizIds,key);
    if (firstTime) {
      const mails = (await db_get('mails', { userId: String(userId) }))[0];
      if (mails && !Array.isArray(mails.mails)) return {state:0,data:{msg:'请核对邮箱记录'}};
      const list = mails ? mails.mails.slice() : [];
      state.sharedQuizIds[key] = Date.now();
      await saveQuizState(userId,state);
      list.unshift({
        id: 'mail_quiz_share_' + key + '_' + Date.now(),
        sender: '系统',
        title: '竞猜分享奖励',
        content: '感谢分享今日焦点战的竞猜结果！',
        isRead: false,
        isLock: false,
        rewardState: 0,
        items: [{ type: 2, num: SHARE_REWARD }],   // 2=钻石（mail.js recieveAll 的映射）
        expireTime: Date.now() + 30 * 86400000,
        sendTime: Date.now(),
        additionInfo: { type: 0 },
        source: [{ type: 1 }],
      });
      await db_upsert('mails', { userId: String(userId) }, { mails: list });
      console.log('[QUIZ] 分享奖励邮件 userId=' + userId + ' diam+' + SHARE_REWARD);
    }
    return { state: 1, data: { state: 1, hasShare: true, shareReward: SHARE_REWARD } };
  }

  return null;
}

module.exports = { handle, settleQuiz };
