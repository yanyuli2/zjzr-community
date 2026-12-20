'use strict';

const { db_get, db_update } = require('../db');
const { inventoryCopy, integer } = require('../equipment-inventory');
const { buildEquipSkillsFromLegendEquips } = require('../game-data');
const { productLooks, upgradeCost } = require('../magic-grades');
const { legendLook, readLegend, legacyWornItems, wornBy, validLegendItem, validSlots, capacity } = require('../legend-equipment');

const price = 5000; // 购买用神奇点，升级用钻石。
const reject = msg => ({state:0, data:{msg}});

// 旧 18 个商品保留原分组和部位。它们只描述货架，不是上场槽位和额外普通属性。
function product(id, quality = 2) {
  const [action,name,pic] = productLooks[id];
  const offset = id-940379;
  const posGroup = offset < 18 ? ['fw','df','gk'][Math.floor(offset/6)] :
    ({940410:'gk',940411:'gk',940412:'df',940413:'fw',940414:'fw'})[id];
  const pos = offset < 18 ? offset%6 + 1 : 1;
  return legendLook({id, name, action, pic, posGroup, pos, starLevel:22, type:37, quality, num:1, state:0,
    att:0, def:0, hp:0, keep:0, pass:0, shoot:0, kick:0, intercept:0, endure:0, resist:0});
}

// b7ae9f26:89–94、170–183、319–323、411–416。大图由客户端对当前品质加一。
// 整条链使用同一商品号，回传当前档作为升级凭据。Lua 把 0 当真，闲置不发 memberId。
function display(id, quality, held, offer = false, owner = 0) {
  const row = {...product(id,quality), state:1, numLimit:1, hasNum:held, cost:price, price};
  if (offer && upgradeCost(quality)) {
    row.upgradeId = id;
    row.fromQuality = quality;
    row.upgradeCost = row.cost = upgradeCost(quality);
    row.nextSkillIntro = product(id,quality+1).skillIntro;
  }
  if (owner) row.memberId = owner;
  return row;
}

// 购买产生的两份记录必须同档、同号、同动作。穿卸只写独立神装栏，普通背包 pos 仍指部位。
function quote(id, items, bag, members) {
  const owned = items.find(e=>integer(e.id)===id);
  const stock = bag[id];
  const q = integer(owned?.quality);
  if (!upgradeCost(q) || ![stock,owned].every(e=>integer(e?.id)===id && integer(e.type)===37 &&
      integer(e.quality)===q && integer(e.num)===1 && validLegendItem(e))) return null;
  const owner = integer(owned.memberId ?? 0);
  if (stock.memberId != null && ![0,owner].includes(integer(stock.memberId))) return null;
  if (!owner) return integer(owned.state ?? 0)===0 ? {owned,stock,q,owner} : null;
  const matching = members.filter(m=>Number(m.memberId)===owner);
  const member = matching[0];
  const worn = wornBy(items,owner);
  if (matching.length!==1 || integer(member.memberId)!==owner || ![undefined,true,1,'1'].includes(member.isSigned) ||
      !validSlots(worn) || integer(owned.pos)>capacity(member,worn)) return null;
  return {owned,stock,q,owner,member,worn};
}

function getId(values) {
  const ids = values.filter(v=>v!==undefined).map(integer);
  return ids.length && ids.every(id=>id===ids[0]) ? ids[0] : -1;
}

async function handle(action, params, userId, q = {}) {
  if (!['kfshop@getShopInfo','kfshop@buyEquipEpic','kfshop@upgradeEquipEpic','kfshop@setEquip'].includes(action)) return null;
  const id = getId([q.itemId,q.equipId,q.param1,params[0]]);
  if (action!=='kfshop@getShopInfo' && !Object.hasOwn(productLooks,id)) return reject('请选择神奇装备');
  const [p] = await db_get('players',{userId});
  const purchased = inventoryCopy(p?.kfShopPurchased);
  const bag = inventoryCopy(p?.equipBag);
  const items = readLegend(p?.legendEquips);
  if (!purchased || !bag || !items || Object.keys(productLooks).some(key=>integer(purchased[key] ?? 0)<0))
    return reject('购买记录或库存异常');
  // 异键同号的旧库存只能证明已持有，不能当作唯一可扣的升级材料。
  const aliases = new Set();
  for (const [key,stock] of Object.entries(bag)) {
    const sku = integer(stock?.id);
    if (sku > 0 && key !== String(sku)) aliases.add(sku);
    if (integer(key)>0 && key !== String(integer(key))) aliases.add(integer(key));
  }
  const heldIds = new Set(aliases);
  for (const [key,count] of Object.entries(purchased)) {
    if (integer(count)!==0) heldIds.add(integer(key));
  }
  // 显式空栏表示已卸下，绝不回读旧槽。仅成功首购时随同点数和新货一次写入。
  const legacy = p && (p.legendEquips == null || p.legendEquips === '') &&
    (action==='kfshop@getShopInfo' || action==='kfshop@buyEquipEpic');
  if (legacy) {
    const worn = legacyWornItems(await db_get('members',{userId}),bag,aliases);
    if (!worn) return reject('旧神奇装备的归属、槽位或库存异常，未扣点');
    items.push(...worn);
  }
  if (action==='kfshop@getShopInfo') {
    const members = !legacy && items.some(e=>Number(e.memberId)) ? await db_get('members',{userId}) : [];
    const rows = [], upitems = [];
    for (const key of Object.keys(productLooks)) {
      const sku = Number(key);
      const owned = items.find(e=>integer(e.id)===sku);
      const held = Math.max(integer(purchased[key] ?? 0), owned || bag[key] || heldIds.has(sku) ? 1 : 0);
      const bound = !legacy && !aliases.has(sku) && quote(sku,items,bag,members);
      if (bound) {
        upitems.push(display(sku,bound.q,1,true,bound.owner));
      } else {
        const quality = integer(owned?.quality ?? bag[key]?.quality);
        rows.push(display(sku,quality>=1 && quality<=6 ? quality : 2,held));
      }
    }
    const hasCanUp = upitems.length>0;
    // b7ae9f26:539 先读 items[1].cost，再将 upitems 前插。全店都能升级时保留一条在原数组。
    if (!rows.length) rows.push(upitems.pop());
    return {state:1,data:{items:rows,upitems,hasCanUp,amaze:p?.kfShopCurrency || 0}};
  }

  if (!p) return reject('球队不存在');
  const owned = items.find(e=>integer(e.id)===id);
  if (action==='kfshop@buyEquipEpic') {
    if (owned || Object.hasOwn(bag,id)) return reject('已持有该装备');
    if (heldIds.has(id)) return reject('已达到购买上限');
    const currency = integer(p.kfShopCurrency ?? 0);
    if (currency<price) return reject('神奇点数不足');
    const item = product(id);
    purchased[id]=1;
    bag[id] = {...item, maxNum:1};
    items.push({...item, memberId:0});
    if (!await db_update('players',{userId},{kfShopPurchased:purchased,kfShopCurrency:currency-price,
      equipBag:JSON.stringify(bag),legendEquips:JSON.stringify(items)})) throw new Error('legend purchase write');
    // 商店买入回调只重绘该格，下一次按键已经是升级。天梯入口读取同一件的 drop。
    const receipt = [display(id,2,1,true)];
    return {state:1,data:{amaze:currency-price,items:receipt,drop:receipt}};
  }

  if (!owned) return reject('未找到对应的神奇装备');
  const owner = integer(owned.memberId ?? 0);
  const args = [q.memberId,q.param2,params[1]].filter(v=>v!==undefined);
  if (!args.length || args.some(v=>owner ? integer(v)!==owner : v!==-1 && v!=='-1'))
    return reject('装备归属与请求不符');
  const from = getId([q.quality,q.fromQuality,q.param3,params[2]]);
  if (action!=='kfshop@upgradeEquipEpic' || !upgradeCost(from) || from!==integer(owned.quality) ||
      q.upgradeId!==undefined || q.upgradeCost!==undefined || params.length>3 || q.param4!==undefined)
    return reject('当前升级报价已失效，请刷新商店，未扣费');
  const members = owner ? await db_get('members',{userId}) : [];
  const bound = !aliases.has(id) && quote(id,items,bag,members);
  if (!bound) return reject('装备库存或穿戴记录不一致，未扣费');
  const diamonds = integer(p.diam);
  const cost = upgradeCost(from);
  if (diamonds<cost) return reject('钻石不足，未扣费');

  for (const row of [bound.stock,owned]) {
    row.quality = from+1;
    legendLook(row);
  }
  // settlement.js 内同一事务保存钻石、背包、穿戴以及球员技能快照。
  if (!await db_update('players',{userId},{diam:diamonds-cost,equipBag:JSON.stringify(bag),
    legendEquips:JSON.stringify(items)})) throw new Error('legend grade write');
  if (owner) {
    const equipSkills = buildEquipSkillsFromLegendEquips(owner,bound.worn);
    if (!await db_update('members',{userId,memberId:bound.member.memberId},{equipSkills}))
      throw new Error('legend grade skills write');
  }
  return {state:1,data:display(id,from+1,1,true,owner)};
}

module.exports = { handle };
