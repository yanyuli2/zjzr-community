'use strict';
const { isEquipPieceEntry, allEquipDefs, BREAKTHROUGH_EQUIPS, equipmentStats, isCertGrade } = require('./game-data');

// 旧档既有 JSON 字符串也有对象。操作副本，拒绝时不能污染 db_get 的缓存。
function inventoryCopy(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? structuredClone(raw) : null;
}

function integer(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : -1;
}

// 已知装备以定义表复核部位和位置组，兼容旧档没有位置组的自有装备。
const ordinaryEquipDefs = new Map(allEquipDefs.map(e => [e.id, e]));
const breakIds = new Set(BREAKTHROUGH_EQUIPS.map(e => e.id));

function fitsEquipSlot(item, pos, group) {
  const id = integer(item?.id);
  if (require('./legend-equipment').isLegendSlot(item)) return false;
  if (id <= 0 || breakIds.has(id) || isEquipPieceEntry(item) || (item.type != null && integer(item.type) !== 5)) return false;
  if (!equipmentStats(item) || (item.pos != null && integer(item.pos) !== pos)) return false;
  if (item.posGroup && item.posGroup !== group) return false;
  const def = ordinaryEquipDefs.get(id);
  return !def || (def.pos === pos && def.posGroup === group);
}

// 签约列表、详情和自动强化只取背包中可实际穿戴的余件。状态与手穿、合成共用。
// 升品保留原编号，按编号所属的强化档判断。自编号只有确实缺档时才兼容。
function equipmentTier(item) {
  const def = ordinaryEquipDefs.get(integer(item.id));
  if (def) return def.starLevel;
  return integer(item.starLevel ?? item.star ?? 0);
}

function availableEquip(bag, pos, group, target) {
  let legacy = null;
  for (const [key, item] of Object.entries(bag)) {
    if (integer(item?.pos) !== pos || !fitsEquipSlot(item, pos, group)) continue;
    const id = Number(item.id);
    const num = wholeCount(item, key);
    if (key !== String(id) || num < 1) continue;
    const tier = equipmentTier(item);
    if (tier === target) return { ...item, id, num };
    if (tier === 0 && !legacy) legacy = { ...item, id, num };
  }
  return legacy;
}

function wholeCount(item, key) {
  const id = integer(item?.id);
  // 自动选料不能取用背包展示与穿戴均无法定位的别名键，也不能误扣旧突破道具。
  if (id <= 0 || String(id) !== String(key) || item.equipped) return -1;
  // 背包会略过异常档位。取件前检查原始字段，不能把 true、[1] 等强转为可消耗的品质。
  const state = item.state == null ? 0 : integer(item.state);
  if (state < 0 || state === 1) return -1;
  if (item.quality != null) {
    const quality = integer(item.quality);
    if (quality < 1 || quality > 6) return -1;
  }
  const level = item.starLevel ?? item.star;
  if ((level != null && integer(level) < 0) || (item.userlv != null && integer(item.userlv) < 0)) return -1;
  const def = ordinaryEquipDefs.get(id);
  if (!fitsEquipSlot(item, def?.pos ?? integer(item.pos), def?.posGroup ?? item.posGroup)) return -1;
  // 早期成品未写 num，显式 0 不代表 1。
  if (item.num === undefined) return 1;
  return integer(item.num);
}

// 一个编号只容纳一套属性。没有独立实例编号时，不能把已升品旧件覆盖成新掉落。
function addWhole(bag, item, amount = 1) {
  const old = bag[item.id];
  const count = old === undefined ? 0 : wholeCount(old, item.id);
  if (count < 0 || !Number.isSafeInteger(amount) || amount < 1 || !Number.isSafeInteger(count + amount)) return false;
  if (count > 0) {
    // 主线掉落不带档位；升品保留旧编号但会更新 userlv。只补查新件信息，不改旧档。
    const def = ordinaryEquipDefs.get(Number(item.id));
    const incoming = { ...item, starLevel: item.starLevel ?? def?.starLevel, userlv: item.userlv ?? def?.userlv,
      shoot: item.shoot ?? item.kick, kick: item.kick ?? item.shoot };
    const keys = ['quality', 'pos', 'posGroup', 'starLevel', 'userlv', 'hp', 'att', 'def', 'kick', 'shoot',
      'pass', 'keep', 'intercept', 'endure', 'resist'];
    if (keys.some(k => old[k] != null && incoming[k] != null && String(old[k]) !== String(incoming[k]))) return false;
  }
  bag[item.id] = count > 0 ? { ...old, num: count + amount } : { ...item, num: amount };
  return true;
}

// 主线用 pic，旧副本用 breakId。扣料和入账共用判据。缺行是零，冲突不能当零覆盖。
function breakMaterialCount(bag, def) {
  if (!bag || !Object.hasOwn(bag, def.id)) return 0;
  const item = bag[def.id];
  if (!item || typeof item !== 'object' || Array.isArray(item) ||
      (item.state != null && integer(item.state) !== 0) ||
      item.isPiece || item.combineByPiece || item.equipped || (item.posGroup && item.posGroup !== def.posGroup)) return -1;
  for (const field of ['id', 'type', 'fromQ', 'toQ', 'quality']) {
    if (item[field] != null && integer(item[field]) !== def[field]) return -1;
  }
  // 突破框也有展示图。只将材料表里的图号当成物品号，breakStar 不作卡片星级。
  const pic = integer(item.pic);
  if ((item.breakId != null && integer(item.breakId) !== def.id) || (breakIds.has(pic) && pic !== def.id)) return -1;
  return integer(item.num);
}

function addBreakMaterial(bag, id, amount) {
  const def = BREAKTHROUGH_EQUIPS.find(e => e.id === id);
  if (!def || !Number.isSafeInteger(amount) || amount < 1) return false;
  const count = breakMaterialCount(bag, def);
  if (count < 0 || !Number.isSafeInteger(count + amount)) return false;
  bag[id] = { ...bag[id], id, type: def.type, breakStar: def.breakStar, name: def.name,
    pic: def.pic, quality: def.quality, state: 0, num: count + amount };
  return true;
}

function takeWhole(bag, key) {
  const count = wholeCount(bag[key], key);
  if (count < 1) return false;
  if (count === 1) delete bag[key];
  else bag[key] = { ...bag[key], num: count - 1 };
  return true;
}

// 证书背包按等级计数。只改目标档，不把损坏的旧库存当空库存。
function addCertificate(raw, grade, amount) {
  const certs = inventoryCopy(raw);
  if (!certs || !isCertGrade(grade) || !Number.isSafeInteger(amount) || amount < 1) return null;
  const n = Object.hasOwn(certs, grade) ? integer(certs[grade]) : 0;
  if (n < 0 || !Number.isSafeInteger(n + amount)) return null;
  certs[grade] = n + amount;
  return JSON.stringify(certs);
}

// 主线掉落展示类型为 24。入包与商店、进修入口共用 19，不覆盖损坏或冲突的记录。
function addStudyItem(bag, id, pic, amount) {
  if (!id || !Number.isSafeInteger(amount) || amount < 1) return false;
  const old = Object.hasOwn(bag, id) ? bag[id] : { num: 0 };
  if (!old || typeof old !== 'object' || Array.isArray(old) ||
      (old.id != null && integer(old.id) !== id) ||
      (old.type != null && integer(old.type) !== 19) ||
      (old.pic && old.pic !== pic) || old.isPiece || old.combineByPiece || old.equipped) return false;
  const n = integer(old.num);
  if (n < 0 || !Number.isSafeInteger(n + amount)) return false;
  bag[id] = { ...old, id, type: 19, pic, num: n + amount };
  return true;
}

function inventoryConflict() {
  return { state: 0, data: { msg: '同编号装备品质、属性或库存不一致，无法合并，未扣除物品' } };
}

module.exports = { inventoryCopy, integer, addCertificate, addStudyItem, fitsEquipSlot, equipmentTier, availableEquip, wholeCount, addWhole, takeWhole, breakMaterialCount, addBreakMaterial, inventoryConflict };
