'use strict';
// ima-sync 094、044。神奇装备按所属球员和槽位管理，普通装备的 pos 是部位，两套含义不同。
const { integer, inventoryCopy } = require('./equipment-inventory');
const { buildEquipSkillsFromLegendEquips, allEquipDefs, BREAKTHROUGH_EQUIPS, isEquipPieceEntry } = require('./game-data');
const { EQUIP_SKILLS } = require('./skill-config');
const { db_get, db_update } = require('./db');

const { productLooks, skillFor } = require('./magic-grades');
// cb48940d 的商店把这 18 个编号写成普通 +22 装备。只按确切商品号防误耗。
function isLegendSku(id) {
  return Object.hasOwn(productLooks, integer(id));
}
function validLegendAction(item) {
  const product = productLooks[integer(item.id)];
  return typeof item.action === 'string' && Object.hasOwn(EQUIP_SKILLS,item.action) &&
    (!product || product[0] === item.action);
}
// 持有人与槽位是穿戴凭据。旧档转移后 state 可能仍为 0，允许 0 和缺省。
function validLegendItem(item) {
  const id = integer(item?.id);
  if (id <= 0 || !validLegendAction(item) || item.isPiece || item.combineByPiece ||
      (item.type != null && integer(item.type) !== 37) || integer(item.num ?? 1) !== 1 ||
      ![0, 1].includes(integer(item.state ?? 0))) return false;
  const quality = integer(item.quality ?? 1);
  if (quality < 1 || quality > 6) return false;
  return isLegendSku(id) || (!allEquipDefs.some(e => e.id === id) &&
    !BREAKTHROUGH_EQUIPS.some(e => e.id === id) && !isEquipPieceEntry({ id }));
}

// 无类型的早期神装也不能被当作普通穿戴。已知普通装备即使残留同名动作，仍按普通定义核验。
function isLegendSlot(item) {
  return isLegendSku(item?.id) || integer(item?.type) === 37 || (item?.type == null && validLegendItem(item));
}

// 只有未建立独立神装表的早期存档才读旧槽。普通有类型的行、别人的装备均无效。
function legacyLegendSkills(member) {
  const slots = inventoryCopy(member.equip);
  if (!slots) return [];
  const mid = integer(member.memberId);
  if (mid < 1) return [];
  const rows = [];
  const max = integer(member.quality);
  for (let pos = 1; pos <= (max > 0 && max <= 6 ? max : 1); pos++) {
    const item = slots[pos];
    if (!validLegendItem(item) || (item.memberId != null && integer(item.memberId) !== mid) ||
        (item.pos != null && integer(item.pos) !== pos)) continue;
    rows.push({ ...item, memberId: mid, pos });
  }
  return buildEquipSkillsFromLegendEquips(mid, rows, true);
}
function personalCard(member) {
  return [undefined,true,1,'1'].includes(member.isSigned) &&
    [member.rented, member.isRent, member.helpMember].every(v => v == null || [false,0,'0'].includes(v));
}

// 首购会把整队的技能来源切到独立栏。只接受原有穿戴能逐件对应的记录，
// 不用动作反推商品号，也不把普通槽 2 当成已获传奇继承的凭据。
function legacyWornItems(members, bag, aliases) {
  const items = [];
  const seen = new Set();
  for (const member of members) {
    const slots = inventoryCopy(member.equip);
    if (!slots) return null;
    const mid = integer(member.memberId);
    const quality = integer(member.quality ?? 1);
    for (const [key,item] of Object.entries(slots)) {
      if (!isLegendSlot(item)) continue;
      const id = integer(item.id), pos = integer(key);
      if (!validLegendItem(item) || aliases.has(id) || seen.has(id) || !personalCard(member) || mid < 1 ||
          members.filter(m => Number(m.memberId) === mid).length !== 1 ||
          (item.memberId != null && integer(item.memberId) !== mid) ||
          (item.pos != null && integer(item.pos) !== pos) || key !== String(pos) ||
          pos < 1 || pos > (integer(member.legendEquipNum) === 2 ? 2 : 1) ||
          quality < pos || quality > 6) return null;
      const grade = integer(item.quality ?? 6); // 沿用 buildEquipSkillsFromLegendEquips 的缺省档。
      if (Object.hasOwn(bag,id)) {
        const stock = bag[id];
        if (!validLegendItem(stock) || integer(stock.id) !== id || stock.action !== item.action ||
            integer(stock.quality ?? 6) !== grade || ![0,mid].includes(integer(stock.memberId ?? 0))) return null;
      }
      seen.add(id);
      items.push(legendLook({ ...item, id, pos, memberId:mid, quality:grade, state:1, type:37, num:1 }));
    }
  }
  return items;
}

function legendLook(item) {
  // 20b5d989 Equip_setupItem 会用 maxNum 比较 currNum。单件神装没有碎片进度。
  delete item.maxNum;
  // 9d933ccc 只将数字 0 视为不可升级。只有商店核过持有和穿戴后才提供报价。
  item.upgradeId = 0;
  delete item.upgradeCost;
  delete item.fromQuality;
  const look = productLooks[integer(item.id)];
  if (look ? look[0] === item.action : validLegendItem(item)) {
    // 旧编号可与多个同动作商品并存。缺图时只借用相应装备图，不能用 600x 技能图。
    const fallback = look || Object.values(productLooks).find(row => row[0] === item.action);
    const skill = skillFor(item, EQUIP_SKILLS[item.action]);
    item.name = look ? look[1] : item.name || skill.name;
    if (fallback && (look || !item.pic || String(item.pic) === '0' || String(item.pic) === skill.pic)) item.pic = fallback[2];
    // 894db383 的长按框分两栏。
    item.intro = item.equipIntro = skill.trigger;
    item.skillIntro = skill.intro;
    if (item.action === 'honglangyinji') item.skillIntro += '同一球员佩戴两枚时，效果只生效一次。';
  }
  return item;
}

function readLegend(raw) {
  if (raw == null || raw === '') return [];
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!Array.isArray(raw)) return null;
  const ids = new Set();
  for (const item of raw) {
    const id = integer(item?.id), owner = integer(item?.memberId ?? 0);
    if (id <= 0 || ids.has(id) || owner < 0 || (owner && integer(item.pos) < 1)) return null;
    ids.add(id);
  }
  return structuredClone(raw);
}
function wornBy(items, mid) {
  return items.filter(e => Number(e.memberId) === Number(mid)).sort((a, b) => a.pos - b.pos);
}
function capacity(member, worn) {
  // 只认这张卡的槽位凭据。hasLegendMerge 属于账号，私教 inheritFlag 也不代表传奇继承。
  if (integer(member.legendEquipNum) === 2 || worn.some(e => Number(e.pos) === 2)) return 2;
  const progress = require('./handlers/squad').starProgress(member);
  return integer(member.quality) === 6 && progress.wake?.breakStar === 2 ? 1 : 0;
}
function validSlots(worn) {
  const slots = worn.map(e => Number(e.pos));
  return slots.every(pos => pos === 1 || pos === 2) && new Set(slots).size === slots.length;
}

function legendPanel(member, raw) {
  const mid = member.memberId;
  const items = readLegend(raw);
  if (!mid || !items) return { legendEquipNum: 0, legendEquipList: [], equipSkills: [] };
  const worn = wornBy(items, mid);
  const count = capacity(member, worn);
  // 旧版可能有三件或重槽。全部保留供手动卸下，不按坏槽号扩出新位置。
  const rows = validSlots(worn)
    ? Array.from({ length: Math.max(count, worn.length) }, (_, i) => worn.find(e => Number(e.pos) === i + 1))
    : worn;
  const list = rows.map((e, i) => e
    ? legendLook({ ...e, id: Number(e.id), memberId: mid, pos: Number(e.pos), state: 1, type: 37, num: 1,
      quality: Number(e.quality) || 1, name: e.name || '', pic: e.pic || '', intro: e.intro || '', equipIntro: e.equipIntro || '' })
    : { id: 0, name: '神奇装备', type: 37, state: 2, pos: i + 1 });
  return { legendEquipNum: list.length, legendEquipList: list,
    equipSkills: raw == null || raw === '' ? legacyLegendSkills(member) : buildEquipSkillsFromLegendEquips(mid, worn) };
}

const reject = msg => ({ state: 0, data: { state: 0, msg } });
const success = () => ({ state: 1, data: { state: 1 } });
function release(item) {
  item.memberId = 0;
  item.state = 0;
}

async function updateLegend(action, params, userId, q) {
  const [player] = await db_get('players', { userId });
  if (!player) return reject('球队不存在');
  const items = readLegend(player.legendEquips);
  if (!items) return reject('神奇装备记录异常，未更改');
  if (action === 'bag@getLegendEquipInfo') {
    // 89fe608c:834、882。Lua 中 0 为真，只有已穿件可带 memberId。
    for (const e of items) {
      e.id = Number(e.id);
      if (Number(e.memberId)) {
        e.memberId = Number(e.memberId);
        e.pos = Number(e.pos);
      } else delete e.memberId;
    }
    return { state: 1, data: { legendEquips: items.map(legendLook) } };
  }
  const takingOff = action === 'bag@unEquipMemberLegend';
  const arg = (name, index) => {
    const values = [q?.[name], q?.['param' + (index + 1)], params?.[index]].filter(v => v !== undefined).map(integer);
    return values.length && values.every(v => v === values[0]) ? values[0] : -1;
  };
  const mid = arg('memberId', 0);
  const from = takingOff ? mid : arg('frommemberId', 1);
  const id = arg('equipId', takingOff ? 1 : 2);
  const pos = arg('pos', takingOff ? 2 : 3);
  if (mid < 1 || from < 0 || id < 1 || pos < 1) return reject('球员、神奇装备或槽位无效');
  const item = items.find(e => Number(e.id) === id);
  if (!item) return reject('神奇装备不存在');
  const owner = Number(item.memberId || 0);
  const cards = await db_get('members', { userId });
  function uniqueCard(id) {
    const matches = cards.filter(r => Number(r.memberId) === id);
    return matches.length === 1 && integer(matches[0].memberId) === id ? matches[0] : null;
  }
  const member = uniqueCard(mid);
  if (!member) return reject('球员不存在或编号重复');
  const worn = wornBy(items, mid);
  const count = capacity(member, worn);
  const updates = new Map();
  if (takingOff) {
    if (owner !== mid || Number(item.pos) !== pos) return reject('穿戴已变更，请刷新');
    release(item);
  } else {
    if (!personalCard(member)) return reject('请选择已签约的本队球员');
    if (!validSlots(worn)) return reject('请先卸下旧档中多余的神奇装备');
    if (!count || pos > count) return reject('二星开放神奇装备，第二槽需要传奇继承');
    if (!validLegendItem(item)) return reject('神奇装备资料不完整');
    if (owner === mid && Number(item.pos) === pos && (from === 0 || from === mid)) return success();
    if (from !== owner) return reject('原穿戴球员已变更，请刷新');
    if (from && from !== mid) {
      const previous = uniqueCard(from);
      if (!previous) return reject('原穿戴球员不存在');
      updates.set(from, capacity(previous, wornBy(items, from)));
    }
    const replaced = worn.find(e => Number(e.pos) === pos);
    if (replaced) release(replaced);
    Object.assign(item, { memberId: mid, pos, state: 1 });
  }
  updates.set(mid, count);
  // settlement.js 持有同一写事务。双槽老档卸空时保留已证实的容量。
  if (!await db_update('players', { userId }, { legendEquips: JSON.stringify(items) })) throw new Error('legend inventory write');
  for (const [memberId, slots] of updates) {
    const equipSkills = buildEquipSkillsFromLegendEquips(memberId, wornBy(items, memberId));
    const patch = slots === 2 ? { equipSkills, legendEquipNum: 2 } : { equipSkills };
    if (!await db_update('members', { userId, memberId: uniqueCard(memberId).memberId }, patch)) throw new Error('legend skills write');
  }
  return success();
}

module.exports = { isLegendSku, isLegendSlot, validLegendItem, legacyLegendSkills, legacyWornItems, validLegendAction, legendLook, updateLegend, readLegend, legendPanel, release, wornBy, validSlots, capacity };
