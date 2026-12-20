'use strict';
// ============================================================
// field@ — 球场/体育馆
// 客户端消费逻辑见 decompiled_2/790a067e7dfbb40cad1e41dc259ec6f1.lua
// ============================================================

const { db_get, db_update, db_upsert, getPlayerResources } = require('../db');

// 楼层状态定义
const FLOOR_STATE = {
  LOCKED: 0,      // 未解锁
  CAN_EXTEND: 1,  // 可扩建
  BUILDING: 2,    // 建设中
  CAN_UPGRADE: 3, // 可升级
  MAX_LEVEL: 4,   // 已满级
};

// 方向定义: 1=东(e), 2=南(s), 3=西(w), 4=北(n)
const DIRECTIONS = [1, 2, 3, 4];

// 费用配置
const COST_CONFIG = {
  BASE_EXTEND_COST: 1000,      // 扩建基础费用
  BASE_UPGRADE_COST: 500,      // 升级基础费用
  UPGRADE_FIELD_COST_BASE: 5000, // 球场升级基础费用
  UPGRADE_FIELD_COST_INC: 2000,  // 球场升级费用递增
  EXTEND_CD_SECONDS: 300,      // 扩建CD(秒)
  UPGRADE_CD_SECONDS: 180,     // 升级CD(秒)
  MAX_FIELD_LV: 4,             // 两版原包只提供初、中、高、超级四档
  MAX_GRADE: 7,                // 看台最大等级
};

// 默认球场数据
const DEFAULT_STADIUM = {
  fieldLv: 1,
  wholeFieldBuildCD: 0,
  leftUpgradeFieldCD: 0,
  canUpgrade: true,
  upgradeFieldCost: COST_CONFIG.UPGRADE_FIELD_COST_BASE,
  canCreateClub: false,
  directions: DIRECTIONS.map(d => ({
    direction: d,
    grade: 1,
    state: FLOOR_STATE.CAN_EXTEND,
    floors: [
      { floor: 1, state: FLOOR_STATE.CAN_EXTEND },
      { floor: 2, state: FLOOR_STATE.LOCKED },
      { floor: 3, state: FLOOR_STATE.LOCKED },
    ],
    normalSeatNum: 500,
    boxSeatNum: 10,
    normalPrice: 10,
    boxPrice: 50,
  })),
};

// 旧档接受十进制整数串。拒绝布尔、数组、小数和截断后会指向另一座看台的输入。
function stadiumInt(value) {
  const num = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(num) && num >= 0 ? num : NaN;
}

// 10cec43f:683–688 扩建与提价都传 direction、floor。不能凭空把漏传的楼层当一层。
function buildParam(...values) {
  const ids = values.filter(value => value !== undefined).map(stadiumInt);
  return ids.every(id => id === ids[0]) ? ids[0] : NaN;
}

// 原包 790a067e.isFloorCanBuild 先核方向状态，再选择楼层。
function canBuild(dir) {
  return dir.state === FLOOR_STATE.CAN_EXTEND || dir.state === FLOOR_STATE.CAN_UPGRADE;
}

// 790a067e:210–229 只用第一项可操作楼层。预览与两种扣款都用同一项。
// 本地规则每层两轮。旧档会同时开放多层，甚至到第五档仍只扩过下层。
// 不改存档的解锁标记，已买的扩建先在原层付提价款，方向状态 5 隐藏建设入口。
function standStep(dir) {
  const stopped = {state:5};
  if (!canBuild(dir)) return {state:dir.state};
  if (dir.grade >= COST_CONFIG.MAX_GRADE) return stopped;
  if (dir.floors.some(f => f.state === FLOOR_STATE.BUILDING)) return {state:2};
  const pending = dir.floors.filter(f => f.state === FLOOR_STATE.CAN_UPGRADE)
    .sort((a,b) => a.floor - b.floor)[0];
  if (pending) return {state:FLOOR_STATE.CAN_UPGRADE, floor:pending.floor};
  const floor = 1 + Math.floor((dir.grade - 1) / 2);
  const target = dir.floors.find(f => f.floor === floor);
  if (!target) return stopped;
  const legacy = target.state === FLOOR_STATE.LOCKED &&
    dir.floors.some(f => f.floor < floor && f.state === FLOOR_STATE.CAN_EXTEND);
  return target.state === FLOOR_STATE.CAN_EXTEND || legacy
    ? {state:FLOOR_STATE.CAN_EXTEND, floor} : stopped;
}

// 旧包不附等级。新包必须逐个核对已传的预览等级，不能用过期请求支付下一次建设。
function matchesLevel(current, ...args) {
  return args.every(value => value === undefined || stadiumInt(value) === current);
}

const stalePrice = () => ({ state: 0, data: { msg: '建设等级已变化，请刷新球场后再试' } });

// 同一份看台数据供球场详情、扩建和联赛门票使用。仅规范化当前读出的副本。
function ticketTotals(directions) {
  if (!Array.isArray(directions) || directions.length !== DIRECTIONS.length) return null;
  let totalSeatNum = 0, totalTicketIncome = 0;
  const seen = new Set();
  for (const d of directions) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    for (const field of ['direction', 'normalSeatNum', 'boxSeatNum', 'normalPrice', 'boxPrice']) {
      const number = stadiumInt(d[field]);
      if (!Number.isSafeInteger(number)) return null;
      d[field] = number;
    }
    if (!DIRECTIONS.includes(d.direction) || seen.has(d.direction)) return null;
    seen.add(d.direction);
    totalSeatNum += d.normalSeatNum + d.boxSeatNum;
    totalTicketIncome += directionIncome(d);
  }
  if (!Number.isSafeInteger(totalSeatNum) || !Number.isSafeInteger(totalTicketIncome)) return null;
  return { totalSeatNum, totalTicketIncome };
}

function directionIncome(d) {
  return d.normalSeatNum * d.normalPrice + d.boxSeatNum * d.boxPrice;
}

const invalidSeats = () => ({ state: 0, data: { msg: '看台资料异常，请核对座位和票价' } });

// 获取或创建球场数据
async function getOrCreateStadium(userId, totalsOnly = false) {
  const [row] = await db_get('stadiums', { userId });
  // 同进程多队不能共用初始座席。早期先升级球场的记录还没有 directions。
  const stadium = structuredClone({ ...DEFAULT_STADIUM, ...row, userId });
  stadium.totals = ticketTotals(stadium.directions);
  if (!stadium.totals) return null;
  // 联赛只结算座位和票价。楼层资料有冲突时保护建设入口，仍可核对原票款。
  if (totalsOnly) return stadium;
  stadium.fieldLv = stadiumInt(stadium.fieldLv);
  // 790a067e 的第五档预览表和背景均不存在。旧五级仅适配当前副本，
  // 看台施工只写 directions 和冷却，保留存档中的原等级、座位、票价和权限。
  if (stadium.fieldLv === 5) stadium.fieldLv = COST_CONFIG.MAX_FIELD_LV;
  stadium.upgradeFieldCost = stadiumInt(stadium.upgradeFieldCost);
  stadium.wholeFieldBuildCD = stadiumInt(stadium.wholeFieldBuildCD);
  if (!stadium.fieldLv || stadium.fieldLv > COST_CONFIG.MAX_FIELD_LV ||
      !stadium.upgradeFieldCost || !Number.isSafeInteger(stadium.wholeFieldBuildCD)) return null;
  const now = Date.now();
  for (const dir of stadium.directions) {
    dir.grade = stadiumInt(dir.grade);
    dir.state = stadiumInt(dir.state);
    if (!dir.grade || dir.grade > COST_CONFIG.MAX_GRADE || !Number.isSafeInteger(dir.state) ||
        !Array.isArray(dir.floors) || !dir.floors.length) return null;
    const seen = new Set();
    for (const floor of dir.floors) {
      if (!floor || typeof floor !== 'object' || Array.isArray(floor)) return null;
      floor.floor = stadiumInt(floor.floor);
      floor.state = stadiumInt(floor.state);
      if (!floor.floor || floor.floor > 3 || seen.has(floor.floor) || !Number.isSafeInteger(floor.state)) return null;
      seen.add(floor.floor);
      if (floor.state !== FLOOR_STATE.BUILDING) continue;
      floor.buildEndTime = stadiumInt(floor.buildEndTime);
      if (!floor.buildEndTime) return null;
      if (now >= floor.buildEndTime) {
        floor.state = FLOOR_STATE.CAN_UPGRADE;
        floor.buildEndTime = 0;
      }
    }
    // 旧档可能只存已开的连续楼层。仅为副本补齐后面的锁定层，预览不改库。
    if (seen.size < 3 && Math.max(...seen) === seen.size) {
      for (let floor = seen.size + 1; floor <= 3; floor++) {
        dir.floors.push({ floor, state: FLOOR_STATE.LOCKED });
      }
    }
  }
  return stadium;
}

// 计算扩建费用
function calcExtendCost(direction, floor) {
  return COST_CONFIG.BASE_EXTEND_COST * floor;
}

// 计算升级费用
function calcUpgradeCost(grade) {
  return COST_CONFIG.BASE_UPGRADE_COST * grade;
}

// 检查CD是否结束
function isCDEnd(cdTimestamp) {
  if (!cdTimestamp || cdTimestamp === 0) return true;
  return Date.now() >= cdTimestamp;
}

// 790a067e 和 ed242b7a 均以毫秒倒计时，库中 wholeFieldBuildCD 是绝对截止时刻。
function remainingBuildMs(cdTimestamp) {
  const end = Number(cdTimestamp);
  return Number.isSafeInteger(end) ? Math.max(0, end - Date.now()) : 0;
}

async function getFieldBuildCD(userId) {
  const [row] = await db_get('stadiums', { userId });
  return remainingBuildMs(row?.wholeFieldBuildCD);
}

// 设置CD
function setCD(seconds) {
  return Date.now() + seconds * 1000;
}

// 扣除金币
async function deductGold(userId, amount) {
  const players = await db_get('players', { userId });
  if (players.length === 0) throw new Error('玩家不存在');
  const value = players[0].gold;
  const gold = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('球场报价无效');
  if (!Number.isSafeInteger(gold) || gold < amount) throw new Error('金币不足');
  if (!await db_update('players', { userId }, { gold: gold - amount })) throw new Error('球场扣费失败');
}

// 获取玩家金币
async function getPlayerGold(userId) {
  const players = await db_get('players', { userId });
  if (players.length === 0) return 0;
  return players[0].gold || 0;
}

async function handle(action, params, userId, q) {
  q = q || {};
  if (action === 'field@getFieldInfo') {
    const stadium = await getOrCreateStadium(userId);
    if (!stadium) return invalidSeats();
    // 计算剩余CD
    const leftUpgradeFieldCD = remainingBuildMs(stadium.wholeFieldBuildCD);
    console.log(`[FIELD] getFieldInfo userId=${userId} db.wholeFieldBuildCD=${stadium.wholeFieldBuildCD} now=${Date.now()} leftCD=${leftUpgradeFieldCD}`);

    // 检查是否可以升级
    const canUpgrade = stadium.fieldLv < COST_CONFIG.MAX_FIELD_LV &&
                       isCDEnd(stadium.wholeFieldBuildCD) &&
                       (await getPlayerGold(userId)) >= stadium.upgradeFieldCost;

    // e155c7ed:19 此标记会直接弹联赛申请表。已报名的旧球场保留资格，只跳过重复弹窗。
    const canCreateClub = !!stadium.canCreateClub &&
      !require('./pve').hasLeagueApplication((await db_get('league_progress', { userId }))[0]);
    const totalSeats = stadium.totals.totalSeatNum;
    const directions = stadium.directions.map(dir => {
      const floors = dir.floors || [];
      const grade = dir.grade || 1;
      const step = standStep(dir);
      const income = directionIncome(dir);

      // 更新楼层状态：检查CD和金币，补全客户端需要的扩展字段
      const updatedFloors = floors.map(floor => {
        // 原包第二层为包厢，预览对应座位及票价。每轮仍按原规则同时扩普通座和包厢。
        const box = floor.floor === 2;
        const ticketPrice = box ? dir.boxPrice : dir.normalPrice;
        const selectable = floor.state === FLOOR_STATE.CAN_EXTEND || floor.state === FLOOR_STATE.CAN_UPGRADE;
        return {
          ...floor,
          state: step.floor === floor.floor ? step.state : (selectable ? FLOOR_STATE.LOCKED : floor.state),
          seatLv: grade,
          grade: grade,
          seatNum: box ? dir.boxSeatNum : dir.normalSeatNum,
          enlargeSeatNum: box ? 5 : 200,
          enlargeCost: calcExtendCost(dir.direction, floor.floor),
          ticketPrice,
          nextTicketPrice: ticketPrice + (box ? 20 : 5),
          upgradeSeatCost: calcUpgradeCost(grade),
        };
      });

      return {
        ...dir,
        state: step.state,
        floors: updatedFloors,
        income: income,
      };
    });

    return {
      state: 1,
      data: {
        canCreateClub,
        wholeFieldBuildCD: leftUpgradeFieldCD,
        update: { wholeFieldBuildCD: leftUpgradeFieldCD },
        fieldLv: stadium.fieldLv || 1,
        upgradeFieldCost: stadium.upgradeFieldCost || COST_CONFIG.UPGRADE_FIELD_COST_BASE,
        canUpgrade: canUpgrade,
        leftUpgradeFieldCD: leftUpgradeFieldCD,
        directions: directions,
        clubName: stadium.clubName || '我的俱乐部',
        leagueLv: stadium.leagueLv || 1,
        totalSeats: totalSeats,
        teamCapacity: totalSeats,
        // 客户端球场页标题用 langMgr:get("building.info.seat", data.totalSeatNum) 渲染「容量:x名」，
        // 缺这个字段会显示「容量: nil」
        totalSeatNum: totalSeats,
      },
    };
  }

  if (action === 'field@enlargeSize') {
    const dir = buildParam(q.direction, q.param1, params[0]);
    const floor = buildParam(q.floor, q.param2, params[1]);

    // 验证参数
    if (!dir || !DIRECTIONS.includes(dir)) {
      return { state: 0, data: { msg: '无效的方向参数' } };
    }

    const stadium = await getOrCreateStadium(userId);
    if (!stadium) return invalidSeats();
    const directionData = stadium.directions.find(d => d.direction === dir);

    if (!directionData || !canBuild(directionData)) {
      return { state: 0, data: { msg: '该看台暂时不能建设' } };
    }
    if (!matchesLevel(directionData.grade, q.expectedGrade, q.param3, params[2])) return stalePrice();

    // 查找目标楼层
    const targetFloor = directionData.floors.find(f => f.floor === floor);
    if (!targetFloor) {
      return { state: 0, data: { msg: '楼层不存在' } };
    }

    // 检查楼层状态
    const step = standStep(directionData);
    if (step.state !== FLOOR_STATE.CAN_EXTEND || step.floor !== floor) {
      return { state: 0, data: { msg: '该楼层不能扩建' } };
    }

    // 检查整体CD
    if (!isCDEnd(stadium.wholeFieldBuildCD)) {
      return { state: 0, data: { msg: '建设冷却中' } };
    }

    // 计算费用
    const cost = calcExtendCost(dir, floor);

    // 扣除金币
    try {
      await deductGold(userId, cost);
    } catch (e) {
      return { state: 0, data: { msg: e.message } };
    }

    // 更新楼层状态：设置建设中
    targetFloor.state = FLOOR_STATE.BUILDING;
    targetFloor.buildEndTime = setCD(COST_CONFIG.EXTEND_CD_SECONDS);

    // 增加座位数
    directionData.normalSeatNum = (directionData.normalSeatNum || 0) + 200;
    directionData.boxSeatNum = (directionData.boxSeatNum || 0) + 5;

    // 设置整体CD
    stadium.wholeFieldBuildCD = setCD(COST_CONFIG.EXTEND_CD_SECONDS);

    // 超出整数范围要撤销本次建设及扣款。
    if (!ticketTotals(stadium.directions)) throw new Error('看台容量或收入超出范围');
    if (!await db_upsert('stadiums', { userId }, {
      directions: stadium.directions,
      wholeFieldBuildCD: stadium.wholeFieldBuildCD,
    })) throw new Error('球场更新失败');

    // 返回更新后的球场信息
    const result = await handle('field@getFieldInfo', {}, userId);
    const res = await getPlayerResources(userId);
    result.data.gold = res.gold;
    result.data.diam = res.diam;
    result.data.energy = res.energy;
    return result;
  }

  if (action === 'field@upgradeSeat') {
    const dir = buildParam(q.direction, q.param1, params[0]);
    const floor = buildParam(q.floor, q.param2, params[1]);

    // 验证参数
    if (!dir || !DIRECTIONS.includes(dir)) {
      return { state: 0, data: { msg: '无效的方向参数' } };
    }

    const stadium = await getOrCreateStadium(userId);
    if (!stadium) return invalidSeats();
    const directionData = stadium.directions.find(d => d.direction === dir);

    if (!directionData || !canBuild(directionData)) {
      return { state: 0, data: { msg: '该看台暂时不能建设' } };
    }
    if (!matchesLevel(directionData.grade, q.expectedGrade, q.param3, params[2])) return stalePrice();

    // 查找目标楼层
    const targetFloor = directionData.floors.find(f => f.floor === floor);
    if (!targetFloor) {
      return { state: 0, data: { msg: '楼层不存在' } };
    }

    // 检查楼层状态
    const step = standStep(directionData);
    if (step.state !== FLOOR_STATE.CAN_UPGRADE || step.floor !== floor) {
      return { state: 0, data: { msg: '该楼层不能升级' } };
    }

    // 检查整体CD
    if (!isCDEnd(stadium.wholeFieldBuildCD)) {
      return { state: 0, data: { msg: '建设冷却中' } };
    }

    // 计算费用
    const cost = calcUpgradeCost(directionData.grade);

    // 扣除金币
    try {
      await deductGold(userId, cost);
    } catch (e) {
      return { state: 0, data: { msg: e.message } };
    }

    // 升级看台
    directionData.grade = (directionData.grade || 0) + 1;
    directionData.normalPrice = (directionData.normalPrice || 0) + 5;
    directionData.boxPrice = (directionData.boxPrice || 0) + 20;

    // 更新楼层状态
    targetFloor.state = FLOOR_STATE.CAN_EXTEND; // 升级后可以继续扩建下一层

    // 解锁下一层
    const nextFloor = directionData.floors.find(f => f.floor === floor + 1);
    if (nextFloor && nextFloor.state === FLOOR_STATE.LOCKED) {
      nextFloor.state = FLOOR_STATE.CAN_EXTEND;
    }

    // 设置CD
    stadium.wholeFieldBuildCD = setCD(COST_CONFIG.UPGRADE_CD_SECONDS);

    // 超出整数范围要撤销本次建设及扣款。
    if (!ticketTotals(stadium.directions)) throw new Error('看台容量或收入超出范围');
    if (!await db_upsert('stadiums', { userId }, {
      directions: stadium.directions,
      wholeFieldBuildCD: stadium.wholeFieldBuildCD,
    })) throw new Error('球场更新失败');

    // 返回更新后的球场信息
    const result = await handle('field@getFieldInfo', {}, userId);
    const res = await getPlayerResources(userId);
    result.data.gold = res.gold;
    result.data.diam = res.diam;
    result.data.energy = res.energy;
    return result;
  }

  if (action === 'field@upgradeField') {
    const stadium = await getOrCreateStadium(userId);
    if (!stadium) return invalidSeats();

    if (!matchesLevel(stadium.fieldLv, q.expectedLevel, q.param1, params[0])) return stalePrice();

    // 检查是否可以升级
    if (stadium.fieldLv >= COST_CONFIG.MAX_FIELD_LV) {
      return { state: 0, data: { msg: '球场已达到最大等级' } };
    }

    // 检查CD
    if (!isCDEnd(stadium.wholeFieldBuildCD)) {
      return { state: 0, data: { msg: '建设冷却中' } };
    }

    // 计算费用
    const cost = stadium.upgradeFieldCost;
    if (!Number.isSafeInteger(cost + COST_CONFIG.UPGRADE_FIELD_COST_INC)) return invalidSeats();

    // 扣除金币
    try {
      await deductGold(userId, cost);
    } catch (e) {
      return { state: 0, data: { msg: e.message } };
    }

    // 升级球场
    stadium.fieldLv = (stadium.fieldLv || 1) + 1;
    stadium.upgradeFieldCost = cost + COST_CONFIG.UPGRADE_FIELD_COST_INC;

    // 检查是否可以创建俱乐部
    if (stadium.fieldLv >= 3) {
      stadium.canCreateClub = true;
    }

    // 设置CD
    stadium.wholeFieldBuildCD = setCD(COST_CONFIG.EXTEND_CD_SECONDS);

    // 保存到数据库
    if (!await db_upsert('stadiums', { userId }, {
      fieldLv: stadium.fieldLv,
      upgradeFieldCost: stadium.upgradeFieldCost,
      canCreateClub: stadium.canCreateClub,
      wholeFieldBuildCD: stadium.wholeFieldBuildCD,
    })) throw new Error('球场更新失败');

    // 返回更新后的球场信息
    const result = await handle('field@getFieldInfo', {}, userId);
    const res = await getPlayerResources(userId);
    result.data.gold = res.gold;
    result.data.diam = res.diam;
    result.data.energy = res.energy;
    return result;
  }

  if (action === 'field@getFieldDetail') {
    const stadium = await getOrCreateStadium(userId);
    if (!stadium) return invalidSeats();

    const directionDetails = stadium.directions.map(d => ({
      direction: d.direction,
      grade: d.grade,
      normalSeatNum: d.normalSeatNum,
      boxSeatNum: d.boxSeatNum,
      normalPrice: d.normalPrice,
      boxPrice: d.boxPrice,
      income: directionIncome(d),
    }));
    return {
      state: 1,
      data: {
        fieldLv: stadium.fieldLv || 1,
        ...stadium.totals,
        directions: directionDetails,
      },
    };
  }

  // 其他端点暂时返回 null
  return null;
}

// 球场容量（totalSeatNum）：四个看台的普通座 + 包厢座之和。
// 大师联赛面板的「球场容量」读的是这个值（dce4ad22:171 `leagueMatch.info.ability`），
// 不是球迷人数（2026-11-01 用户问题3：球场容量随球迷人数无限增长）。
async function getStadiumTotals(userId) {
  const stadium = await getOrCreateStadium(userId, true);
  return stadium?.totals ?? null;
}

async function getStadiumCapacity(userId) {
  return (await getStadiumTotals(userId))?.totalSeatNum ?? 0;
}

module.exports = { handle, getStadiumCapacity, getStadiumTotals, getFieldBuildCD };
