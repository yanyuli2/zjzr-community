'use strict';
// player-ext.js — player@ 补充端点（从 game-mock 移植）
const { db_get, db_add, db_update, db_upsert } = require('../db');
const gameData = require('../game-data');
const { teamBadgeToken } = require('../badges');

// 新手引导步骤 → 解锁球员 ID
// 2026-10-30 核对：原版在 t1/t2/t3 逐步发人，到 Photo（t3）时正好 11 人，
// 「收集11人」显示可领取；t3 的 Button_goTo 点击后进入 t4。若把 t3 的 4 人挪走，
// 只有 7/11，Photo 按钮会变「前往」并跳市场，但市场的购买键被引导遮罩挡住，
// 反而无法完成收集。这里保持原表的人数（t1 2 / t2 4 / t3 4 / t3_1 2 / t4 2 / t5 1 / t6 2 / t7 3）。
//
// 2026-10-31 修正：**这些送的人必须是白色(Q1)品质**（用户口径：初始给的球员大部分白色，
// 只有教程演示球员绿色）。原因不是审美，是教程会卡死：
//   · 客户端「球员强化」列表（70da4d29 PlayerList）按**品质降序**排列
//     （User.getMemberListByQuality(false) a96fe8fa:631-644），
//     而且是 TableView **按需创建 cell**（tableCellAtIndex 70da4d29:113-135），
//     每个 cell 的节点名是 "Player_list_" .. member.id（:132）。
//   · 教程 t12~t15 的 targetPlayer=6420003、以及 CustomFunc_A 的失败引导
//     「找到对象 Player_list_6420003 / Player_list_6020001」都要在列表里按节点名找人
//     （Guide_getPositionByName）。送一堆 Q4~Q6 的人会把青训C罗(Q2)挤出可视区 →
//     cell 根本不创建 → 引导找不到对象 → 遮罩永远不消失 = 卡死在强化界面。
//   · 同理 t15 的完成条件是 afterUpgradePlayer 的 member.id==6420003 且 star>=1
//     （b58c65fb:396），指不到人就会去强化别人，教程停在 t15 不动。
// 所以这里只送白色(Q1)球员，让绿色的教程演示球员永远排在列表最前面。
// （演示球员 6420003 青训C罗 / 6420004 青训梅西 / 6220001 特里格罗 / 6020001 多梅内克
//   在 auth.js initTutorialCore 里开局发放，均 Q2。）
const TUTORIAL_PLAYERS = {
  t1:    [2404002, 2404007],
  t2:    [2404003, 2407002, 2404009, 2404010],
  t3:    [2411002, 2411006, 2411010, 2411001],
  t3_1:  [2414002, 2414005],
  t4:    [2414006, 2414009],
  t5:    [2417011],
  t6:    [2417002, 2417003],
  t7:    [2421002, 2421006, 2421009],
};

const RANDOM_NAMES = [
  '足球之王', '绿茵传奇', '银河战舰', '冠军教父',
  '战术大师', '顶级经理', '不败之师', '王者归来',
];

// ---- 购买体力（TODO_VERIFY：单价/次数无原始依据，沿用旧实现 50 钻 + 补满一管）----
const ENERGY_BUY_COST = 50; // TODO_VERIFY
// 按北京时间算「今天」，跨天自动把 buyTimes 归零（原来的实现没有每日重置）
const { regenFields, canDrinkCoffee, ENERGY_REGEN_MS, DEFAULT_MAX_ENERGY } = require('../energy');
function amount(value) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function _energyBuyDay(p, now) {
  const today = new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const times = p.energyBuyDate === today ? amount(p.buyEnergyTimes) : 0;
  return { times, today };
}

// 先试算自然恢复。满体或异常时不写时间戳、不消费次数或钻石。
function energyBalance(p, now) {
  if (!p) return null;
  const max = amount(p.maxEnergy === undefined ? DEFAULT_MAX_ENERGY : p.maxEnergy);
  const current = amount(p.energy);
  const last = amount(p.energyUpdatedAt ?? p.lastEnergyAt ?? 0);
  if (!max || current === null || last === null) return null;
  const normalized = { ...p, energy: current, maxEnergy: Math.max(DEFAULT_MAX_ENERGY, max), energyUpdatedAt: last };
  return { ...normalized, ...regenFields(normalized, now) };
}

// 家乡/地区（球队设置页 abd2e04c 的 ItemSelector 读 areaId/areaName）
const HOMELANDS = [
  '中国', '北京', '上海', '广东', '江苏', '浙江', '山东', '四川',
  '湖北', '湖南', '河南', '河北', '福建', '辽宁', '陕西', '重庆',
  '天津', '安徽', '江西', '广西', '云南', '山西', '吉林', '黑龙江',
];
const HOMELAND_AREAS = HOMELANDS.map((name, i) => ({ areaId: i + 1, areaName: name, id: i + 1, name }));

async function handle(action, params, userId, q) {
  q = q || {};

  // 体力信息 —— 客户端 TeamInfoLayer.reqPlayerEnergyInfo 一次读这些字段：
  //   recoveryCD(体力回满剩余毫秒) / changePlayerNameCost / changeNameFreeTimes /
  //   area(字符串) + areaId / totalTimes(-1=无限) / buyTimes / sysTime(毫秒) / energy / maxEnergy
  // 原来只回 energy/maxEnergy，导致「球队信息」页拼 area 时 nil 报错
  // （attempt to concatenate field 'area'），且体力回满/改名次数/系统时间都不显示。
  if (action === 'player@energyInfo') {
    const now = Date.now();
    const [row] = await db_get('players', { userId });
    const p = energyBalance(row, now);
    if (!p) return { state: 0, data: { msg: '球队体力资料异常' } };
    const { maxEnergy, energy } = p;
    const elapsed = Math.max(0, now - p.energyUpdatedAt);
    const energyFullCd = Math.max(0, (maxEnergy - energy) * ENERGY_REGEN_MS - elapsed);
    return {
      state: 1,
      data: {
        energy,
        maxEnergy,
        recoveryCD: energyFullCd,
        area: p.area || '中国',
        areaId: p.areaId || 1,
        changePlayerNameCost: 500,
        // 默认 0（不是 1）：客户端 TeamInfoLayer（abd2e04c…:154-165）把「免费改名」开关当按钮角色开关——
        //   freeTimes>0 → 同一个 Button_changeName 绑成「改名」，且**不设 _btnChangeHomeland**；
        //   而 reqPlayerEnergyInfo 回调（同文件 459-460）无条件访问 `_btnChangeHomeland:setTitleText(area)`。
        // 值为 1 时：第一次进页面还能显示（绑定发生在请求返回前，uv1 还是 nil），
        // 第二次进页面 uv1 已是 true → 绑定走改名分支 → _btnChangeHomeland 为 nil → 回调抛
        // `attempt to index field '_btnChangeHomeland' (a nil value)`，整页停在「载入中…」。
        // 实测 2026-10-28：改成 0 后区域按钮（中国 ▼）、系统时间、体力回满都正常，反复进出不再报错。
        changeNameFreeTimes: p.changeNameFreeTimes === undefined ? 0 : p.changeNameFreeTimes,
        totalTimes: -1,
        buyTimes: _energyBuyDay(p, now).times,
        sysTime: now,
      },
    };
  }

  // 购买体力的「值不值」弹窗数据（PrivilegeInterface.showInterfaceDlg）
  // 客户端（f71ed0f3:54-108）按 data.tipType 选分支，体力入口走 tipType=4：
  //   lang instance.notEnoughHp = "您可以使用 %d 钻石购买 %d 体力…(今日已购买 %d/%s 次)"
  //   → 依次取 cost / addEnergy / buyTimes / totalTimes（-1 时客户端显示「无限」）
  //   totalTimes <= buyTimes 且 totalTimes ~= -1 时改走「次数用尽，升级 VIP」分支（notEnoughHpBuy）
  // 数值 TODO_VERIFY：单价/每日次数在 1/3/4.4 APK 和攻略里都查不到；沿用旧实现 50 钻，
  //   私服把次数设成无限（-1），避免测试时被 VIP 门槛卡住。
  if (action === 'player@buyEnergyCost' || action === 'player@buyEnergy' || action === 'player@drinkCoffee') {
    const now = Date.now();
    const [row] = await db_get('players', { userId });
    const p = energyBalance(row, now);
    const reject = msg => ({ state: 0, data: { msg } });
    if (!p) return reject('球队体力资料异常');
    const { times, today } = _energyBuyDay(p, now);
    const energy = p.maxEnergy, addEnergy = energy - p.energy;
    if (addEnergy <= 0) return { state: 0, data: { msg: '体力已满', buyTimes: times, addEnergy: 0 } };
    const patch = { energy, energyUpdatedAt: now };
    if (action === 'player@drinkCoffee') {
      if (!canDrinkCoffee(p, now)) return reject('暂无可领取的咖啡');
      if (!await db_update('players', { userId }, { ...patch, lastCoffeeAt: now })) throw new Error('咖啡领取未写入');
      // 67e962b1:144–158 以小写 addnum 显示当次实际回复量。
      return { state: 1, data: { state: 1, energy, addnum: addEnergy } };
    }
    if (times === null || !Number.isSafeInteger(times + 1)) return reject('购买次数异常');
    const cost = ENERGY_BUY_COST;
    if (action === 'player@buyEnergyCost') {
      return { state: 1, data: {
        tipType: 4, cost, addEnergy, buyTimes: times, totalTimes: -1, nextVip: p.vip || 0, addTime: -1,
      }};
    }
    const balance = amount(p.diam);
    if (balance === null || balance < cost) return reject('钻石不足：购买体力需要 ' + cost + ' 钻石');
    const diam = balance - cost;
    if (!await db_update('players', { userId }, { ...patch, diam, buyEnergyTimes: times + 1, energyBuyDate: today })) {
      throw new Error('体力购买未写入');
    }
    return { state: 1, data: { state: 1, energy, addEnergy, gold: p.gold || 0, diam } };
  }

  // 家乡/地区选择（球队设置页 abd2e04c：selectHomeland → {areas:[{areaId,areaName}]}；
  // changeHomeland → player@setArea&areaId=N）
  if (action === 'player@getAreaInfo') {
    return { state: 1, data: { areas: HOMELAND_AREAS } };
  }
  if (action === 'player@setArea') {
    const areaId = parseInt(q.areaId) || parseInt(q.param1) || parseInt(params[0]) || 1;
    const area = HOMELAND_AREAS.find(a => a.areaId === areaId) || HOMELAND_AREAS[0];
    await db_update('players', { userId }, { areaId: area.areaId, area: area.areaName });
    console.log('[PLAYER] setArea user=' + userId + ' areaId=' + area.areaId + ' area=' + area.areaName);
    return { state: 1, data: { state: 1, areaId: area.areaId, area: area.areaName } };
  }

  // 改名
  if (action === 'player@changePlayerName') {
    const name = q.playerName || q.param1 || params[0] || '';
    if (name) await db_upsert('players', { userId }, { name });
    return { state: 1, data: { state: 1 } };
  }

  // 随机球队名
  if (action === 'player@getRandomRoleName') {
    const name = RANDOM_NAMES[Math.floor(Math.random() * RANDOM_NAMES.length)];
    return { state: 1, data: { playerName: name } };
  }

  // 选择球队（队徽）：客户端用 players.badge 显示，teamId 保留兼容
  if (action === 'player@setTeam') {
    const teamId = parseInt(q.teamId) || parseInt(q.param1) || parseInt(params[0]) || 1;
    // teamId 只是列表下标，落库/回包必须是真实队徽 token（dbfcf6d9:195-205 回调
    // 直接把 data.badge 写进 gmgr.user.teamIcon → 各页面 getBadge(teamIcon)）。
    // 旧实现存 String(teamId)："2".."30" 没有图，选完还是通用 FC（用户问题6）。
    const token = teamBadgeToken(teamId);
    await db_upsert('players', { userId }, { teamId, badge: token });
    console.log('[PLAYER] setTeam user=' + userId + ' teamId=' + teamId + ' → badge=' + token);
    return { state: 1, data: { state: 1, badge: token } };
  }

  // 新手引导进度 + 按步骤解锁球员
  if (action === 'player@addGuide') {
    const values = [q.guide, q.param1, params[0]].filter(v => v !== undefined);
    const raw = values[0];
    if (!raw || values.some(v => typeof v !== 'string' || v !== raw)) {
      return { state: 0, data: { msg: '引导进度无效' } };
    }
    const [p] = await db_get('players', { userId });
    const step = raw.split('|')[0];
    // 老档进入球员详情会重报无引导标记。只确认同状态，忽略附带的历史串。
    if (step === 'No_Guide' && p?.guideStep === step) {
      return { state: 1, data: { state: 1, currentStep: step } };
    }
    const next = gameData.guideIndex(step);
    const current = gameData.guideIndex(p?.guideStep);
    // b58c65fb:258–311 会合并中间步骤。允许向前跳和重传，迟到的旧包不能回退或发人。
    if (!p || current < 0 || next < current) {
      return { state: 0, data: { msg: '请同步最新引导进度' } };
    }
    // 引导进度不改签约任务。旧客户端 t7_2 需要的按钮只在相框查询中临时显示。
    const newIds = TUTORIAL_PLAYERS[step] || [];

    if (newIds.length > 0) {
      const existingMembers = await db_get('members', { userId });
      const jerseyRows = existingMembers.slice();
      const existingIds = new Set(existingMembers.map(m => Number(m.memberId)));
      const MEMBER_DB = gameData.getMemberDB();

      for (const memberId of newIds) {
        if (existingIds.has(memberId)) continue;
        const dbRows = await db_get('members_db', { memberId });
        const dbEntry = dbRows[0] || ((MEMBER_DB && MEMBER_DB.memberById) ? (MEMBER_DB.memberById[memberId] || {}) : {});
        const name = dbEntry.name || gameData.getPlayerName(memberId);
        const line = gameData.getPlayerLine(memberId);
        const pos = dbEntry.position || gameData.getPlayerPosName(memberId);
        const quality = dbEntry.quality || Math.floor((memberId % 100000) / 10000) || 3;
        const star = dbEntry.star || 0;
        const maxStar = dbEntry.maxStar || quality + 2;
        const memberType = dbEntry.type !== undefined ? dbEntry.type : (line === 0 ? 0 : line === 1 ? 1 : line === 3 ? 3 : 4);
        const st = await gameData.getRealStatsAsync(memberId, quality, line);
        const skills = dbEntry.skills || {};
        const jerseyNum = gameData.incomingJersey(jerseyRows,existingMembers.length + existingIds.size + 1,dbEntry);
        jerseyRows.push({jerseyNum});
        await db_add('members', {
          userId, memberId, name, quality, star, maxStar, type: memberType,
          posName: pos, line, posX: 17,
          jerseyNum,
          foot: dbEntry.foot || 'R',
          skills,
          hp: st.hp, att: st.att, def: st.def, keep: st.keep,
          kick: st.kick, intercept: st.intercept, endure: st.endure,
          pass: st.pass, resist: st.resist, ability: st.ability,
          isSigned: 1, equip: '{}',
          wake: dbEntry.wake || null, girlFriend: dbEntry.girlFriend || { zsFlag: 0 }, zsFlag: dbEntry.zsFlag || 0,
        });
        existingIds.add(memberId);
      }
    }

    await db_upsert('players', { userId }, { guideStep: raw });
    return { state: 1, data: { state: 1, currentStep: step } };
  }

  return null;
}

module.exports = { handle, energyBalance };
