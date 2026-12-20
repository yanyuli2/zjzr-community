'use strict';
const { db_get, db_update } = require('./db');

function validAmount(value) {
  return (typeof value === 'number' || typeof value === 'string') &&
    /^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value));
}

// ima 068、052：教练和啦啦队共用经验书，不足才可改用钻石。
// c2ffbdb2、5d109601：每次训练显示 +1，经验满后另发 increaseLv。
async function trainStaff(userId, action, roster, row, info, player) {
  const coach = action.startsWith('coach@');
  if (!player) [player] = await db_get('players', { userId });
  const patch = {};
  const reject = msg => ({ state: 0, data: { msg } });
  if (!validAmount(info.exp) || !validAmount(coach ? info.upgradeExp : info.toExp)) return reject('经验记录异常');
  let level = Number(info.lv), exp = Number(info.exp);
  let need = Number(coach ? info.upgradeExp : info.toExp);
  if (need === 0 || !Number.isSafeInteger(need * (coach ? 120 : 115))) return reject('经验记录异常');
  if (level >= info.maxLv) return reject('已达等级上限');
  if (action.endsWith('@increaseLv')) {
    if (exp < need) return reject('经验不足');
    exp -= need;
    level++;
    // 升级曲线沿用原项目，原服各级经验表尚未核实。
    need = Math.floor(need * (coach ? 120 : 115) / 100);
  } else {
    if (exp >= need) return reject('经验已满，请先升级');
    if (player.coachBook !== undefined && !validAmount(player.coachBook)) return reject('经验书记录异常');
    const books = Number(player.coachBook) || 0;
    const required = coach ? info.maxBookPiece : info.costBook;
    if (action.endsWith('@addExpByDiam')) {
      if (books >= required) return reject('请先使用经验书');
      const cost = coach ? info.addExpCost : info.costBook;
      if (!validAmount(player.diam)) return reject('钻石记录异常');
      if (!(player.diam >= cost)) return reject('钻石不足');
      patch.diam = player.diam - cost;
    } else {
      if (books < required) return reject('经验书不足');
      patch.coachBook = books - required;
    }
    exp++;
  }
  // db_get 返回缓存对象。替换副本中的一行，消耗和进度只写一次。
  const key = coach ? 'coaches' : 'cheers';
  const updated = { ...row, exp, level, expToNext: need };
  if (coach && row.lv !== undefined) updated.lv = level;
  patch[key] = roster.map(item => item === row ? updated : item);
  await db_update('players', { userId }, patch);
  return { state: 1, data: { state: 1, level, exp, expToNext: need, toExp: need, maxLv: info.maxLv, isDouble: false } };
}

module.exports = { trainStaff, validAmount };
