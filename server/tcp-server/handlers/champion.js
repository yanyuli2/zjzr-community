'use strict';
const { isHallKing } = require('../hall-roster');
// ============================================================
// 冠军商城 — champion@* 端点
// ============================================================
const { db_get, db_add, db_update, db_upsert, getPlayerResources, getMemberDB } = require('../db');

// 「最佳阵容」货架 = 神话（Q6）球员。2026-10-31 修「最佳阵容商店没有正确的球员」：
// 旧实现裸 slice(0,6) 按文件顺序取头 6 个 Q6（混入 hide/obtainable:false、pic:unknown
// 的隐藏球员 → 立绘空白/上架不可获取球员）。现按「传奇名人堂同款巨星」名单取，
// 并强制 obtainable && !hide && pic 非空；确切原版货架不可得（TODO_VERIFY）。
const MEMBER_SHOP_PREF = [6460015, 2074010, 2281009, 6460017, 1460013, 3070710]; // 梅西/C罗/内马尔/苏亚雷斯/坎通纳/莱万
function buildMemberShopItems() {
  const memberDB = getMemberDB();
  const all = Object.values(memberDB.byId || {});
  const ok = (m) => m && !isHallKing(m.memberId) && (m.quality || 0) >= 6 && m.obtainable !== false && !m.hide && m.pic && m.pic !== 'unknown';
  const byId = new Map(all.map(m => [m.memberId, m]));
  const picked = [];
  for (const mid of MEMBER_SHOP_PREF) {
    const m = byId.get(mid);
    if (ok(m) && !picked.includes(m)) picked.push(m);
    if (picked.length >= 6) break;
  }
  if (picked.length < 6) {
    const usable = all.filter(ok).sort((a, b) => (a.memberId || 0) - (b.memberId || 0));
    for (const m of usable) {
      if (!picked.includes(m)) picked.push(m);
      if (picked.length >= 6) break;
    }
  }
  return picked.map((m, idx) => ({
    id: m.memberId || idx + 1,
    cost: (m.quality || 3) * 200,
    buyTimes: 0,
    state: 1,
    // 客户端 initItem 走 Member_getCommonBust(item.id, item.name, item.pic, item.quality)，
    // 这 4 个字段一个都不能少
    item: {
      id: m.memberId || idx + 1,
      name: m.name || '球员包',
      pic: m.pic || 'unknown',
      quality: m.quality || 3,
      type: m.type,
    },
    diamCost: (m.quality || 3) * 50,
  }));
}

// 从 coaches 种子数据取教练商品
// 91 条里有 62 条是 hide=true 的活动/占位教练（pic 也是 unknown），商店只上「未隐藏且有真实立绘」的 18 名，
// 这样「最佳教练 → 解锁」成为常规教练的真实获取路径（原版页面文案就是「探索获得」）。
async function buildCoachShopItems() {
  const coaches = await db_get('coaches', {});
  const usable = coaches.filter(c => !c.hide && c.pic && c.pic !== 'unknown');
  const list = usable.length > 0 ? usable : coaches;
  return list.map((c, idx) => ({
    id: c.coachId || idx + 1,
    cost: (c.quality || 3) * 300,
    buyTimes: 0,
    state: 1,
    // 客户端走 Coach_getBustWithBackgournd(item.id, item.name, item.pic, item.quality)
    item: {
      id: c.coachId || idx + 1,
      name: c.name || '教练',
      pic: c.pic || ('coach_' + (c.coachId || idx + 1)),
      quality: c.quality || 3,
      type: c.type,
    },
    diamCost: (c.quality || 3) * 80,
  }));
}

// 兑换商品：客户端 Equip_setupItem 需要真实装备结构（type=5 + 数字 pic），
// 买完 onEquipExchanged 读 data.drop[1] / championPoint / buyTimes / diamCost。
const { allEquipDefs, getPlayerPic } = require('../game-data');
const { integer, inventoryCopy, addWhole } = require('../equipment-inventory');

// VIP>=10 才允许「冠军点不足时用钻石补差价」。
// 依据：decompiled_1apk/hash/b7ae9f26aff939fd5b340e8bcb7fd116.lua:99
//   if slot0.championPoint < slot1.info.cost and slot1.info.buyTimes == 0 and gmgr.user.vip >= 10 then
//      → 弹 rankingMatch.tip.buyStudy（"您确认使用 [res_icon_2=钻石] %s 购买一个 %s 吗？"）
// 同文件 448 行的商品展示分支也是同一个 vip>=10 判断。
const VIP_DIAM_FALLBACK = 10;

// 兑换货架配置：原版货架内容在服务端配置里，客户端没有静态表（getExchangeShopInfo 回什么就渲染什么），
// 这 6 件的「档位 + 价格」是服务端自定的。
// TODO_VERIFY: cost / diamCost 数值无客户端依据（客户端只消费这两个字段的显示与扣费，不定义它们的值）。
//   cost=冠军点价（b7ae9f26:445 lb_cost:setString(slot2.cost)，图标 com_icon_aoshitang.png=冠军点），
//   diamCost=钻石补差价（b7ae9f26:100 rankingMatch.tip.buyStudy 的第 1 个参数）。
function buildExchangeItems(bought) {
  bought = bought || {};
  const want = [
    { posGroup: 'fw', starLevel: 22, pos: 4, cost: 2000 },
    { posGroup: 'df', starLevel: 22, pos: 1, cost: 2000 },
    { posGroup: 'gk', starLevel: 22, pos: 4, cost: 2000 },
    { posGroup: 'fw', starLevel: 17, pos: 1, cost: 1200 },
    { posGroup: 'df', starLevel: 13, pos: 4, cost: 800 },
    { posGroup: 'gk', starLevel: 9,  pos: 1, cost: 500 },
  ];
  const picked = [];
  for (const w of want) {
    const eq = allEquipDefs.find(e => e.posGroup === w.posGroup && e.starLevel === w.starLevel && e.pos === w.pos)
      || allEquipDefs.find(e => e.posGroup === w.posGroup && e.starLevel === w.starLevel);
    if (eq) picked.push({ eq, cost: w.cost });
  }
  return picked.map(({ eq, cost }) => ({
    id: eq.id,
    cost,
    diamCost: Math.round(cost * 0.15),
    // buyTimes = 该商品已购买次数（服务端按用户持久化）。
    // 客户端 b7ae9f26:99 用 info.buyTimes == 0 决定要不要弹钻石补差价确认框，
    // 244 行用响应里的 data.buyTimes > 0 决定是否重绘该格。
    // TODO_VERIFY: 「已购次数」这个语义是从这两处比较推出来的（另一可能是"钻石补差价剩余次数"）。
    buyTimes: bought[eq.id] || 0,
    state: 1,
    // currNum 必须给：客户端 Equip_setupItem 会做 maxNum <= currNum 比较，缺字段会
    // 抛 "attempt to compare number with nil"（Helper.lua）
    item: { ...eq, type: 5, num: 1, currNum: 0, maxNum: 1, state: 0,
      // 描述框（2026-10-31 修「商品没有描述」）：type=5 的长按 Tips 里
      // Label_desc 读的是 **intro2**（894db383:254），服务端此前从不产这个字段。
      intro2: eq.equipIntro || eq.intro || eq.name },
  }));
}

// 玩家已购次数存档（players.exchangeBought: {"<itemId>": n}）
function loadBoughtMap(player) {
  const result = inventoryCopy(player.exchangeBought);
  if (!result) return null;
  for (const key of Object.keys(result)) {
    if (!/^\d+$/.test(key)) continue;
    const n = integer(result[key]);
    if (n < 0 || String(integer(key)) !== key) return null;
    result[key] = n;
  }
  return result;
}

function shopId(q, params) {
  const ids = [q.itemId, q.param1, q.id, params[0]].filter(v=>v!==undefined).map(integer);
  return ids.length && ids[0] > 0 && ids.every(v=>v===ids[0]) ? ids[0] : 0;
}

async function writePlayer(userId, change) {
  if (!await db_update('players', { userId }, change)) throw new Error('冠军商店余额写入失败');
}

// 发放奖励到玩家
async function grantRewards(userId, items) {
  if (!items || items.length === 0) return;
  const delta = { gold: 0, diam: 0, energy: 0 };
  for (const item of items) {
    if (item.type === 1) delta.gold += item.num;
    else if (item.type === 2) delta.diam += item.num;
    else if (item.type === 3) delta.energy += item.num;
  }
  const rows = await db_get('players', { userId });
  const p = rows[0] || {};
  await db_upsert('players', { userId }, {
    gold: (p.gold || 0) + delta.gold,
    diam: (p.diam || 0) + delta.diam,
    energy: Math.min(p.maxEnergy || 120, (p.energy || 0) + delta.energy),
  });
}

// 世界杯商品：2018 世界杯最佳阵容 11 人（2026-10-31 修「2018世界商店没有正确的球员」——
// 旧实现发的是臆造的「世界杯球星包/装备箱」条目，item 只有 {name,bust}、无 id/pic/quality，
// 客户端 Member_getCommonBust 直接画不出立绘）。
// 名单依据：members_db 里「18」前缀的 Q6 球员正好凑成 11 人阵（GK/DF/DM/AM/FW）；
// TODO_VERIFY：原版确切名单不可得，按命名/阵型/品质推定。
const WORLD_CUP_2021_IDS = [6060011, 6160019, 6160020, 6160021, 6260011, 6260012, 6360014, 6360015, 6360016, 6460025, 6460026];
function buildWorldCupItems() {
  const memberDB = getMemberDB();
  return WORLD_CUP_2021_IDS.map((mid, idx) => {
    const m = (memberDB && memberDB.byId && memberDB.byId[mid]) || {};
    return {
      id: mid,
      // 货币是 worldCupScore（b7ae9f26:52-54），价格无原版依据（TODO_VERIFY）
      cost: 800 + idx * 100,
      buyTimes: 0,
      // state:0 = 待解锁（客户端 onClickBtn 走 unlockWorldCupMember 解锁流）
      state: 0,
      item: {
        id: mid,
        name: m.name || ('18球员' + mid),
        // pic:'unknown' 的模板兜成 id 串（客户端半身像按 pic 取图，'unknown' 是
        // 空白图；坎通纳等即用 id 串命名立绘，2026-10-31 部署自测发现）
        pic: (m.pic && m.pic !== 'unknown') ? m.pic : String(mid),
        quality: m.quality || 6,
        type: m.type !== undefined ? m.type : 4,
      },
      diamCost: 120 + idx * 15,
    };
  });
}

async function handle(action, params, userId, q) {
  q = q || {};

  // ---- champion@getMemberShopInfo ----
  if (action === 'champion@getMemberShopInfo') {
    const items = buildMemberShopItems();
    const player = (await db_get('players', { userId }))[0] || {};
    return {
      state: 1,
      data: { championPoint: player.championPoint || 0, items, worldCupScore: player.worldCupScore || 0 },
    };
  }

  // ---- champion@getCoachShopInfo ----
  if (action === 'champion@getCoachShopInfo') {
    const items = await buildCoachShopItems();
    const player = (await db_get('players', { userId }))[0] || {};
    return {
      state: 1,
      data: { championPoint: player.championPoint || 0, items, worldCupScore: player.worldCupScore || 0 },
    };
  }

  // ---- champion@getExchangeShopInfo ----
  if (action === 'champion@getExchangeShopInfo') {
    const player = (await db_get('players', { userId }))[0] || {};
    const bought = loadBoughtMap(player);
    if (!bought) return { state: 0, data: { msg: '冠军商店兑换记录异常' } };
    const items = buildExchangeItems(bought);
    return {
      state: 1,
      data: { championPoint: player.championPoint || 0, items, worldCupScore: player.worldCupScore || 0 },
    };
  }

  // ---- champion@getWorldCupShopInfo ----
  if (action === 'champion@getWorldCupShopInfo') {
    const items = buildWorldCupItems();
    const player = (await db_get('players', { userId }))[0] || {};
    return {
      state: 1,
      data: { championPoint: player.championPoint || 0, items, worldCupScore: player.worldCupScore || 0 },
    };
  }

  // ---- champion@getShopList ----
  if (action === 'champion@getShopList') {
    // 客户端 BestLegendLayer.setViews 读的是 slot1.data.list
    // （decompiled_2/de540c315fd961ff34f583d199542309.lua:49）
    return {
      state: 1,
      data: {
        list: [
          { type: 1, open: true },
          { type: 2, open: true },
          { type: 3, open: true },
          { type: 4, open: true },
          { type: 99, open: true },
        ],
      },
    };
  }

  // ---- champion@unlockMemberItem ----
  // 客户端 Actions.lua:1726  unlockChampionShopItem = { "champion@unlockMemberItem", "itemId=%s" }。
  // 私服 HTTP 桥只发 param1..N（client-patch/Application.lua:541-545），所以商品号在 q.param1。
  if (action === 'champion@unlockMemberItem') {
    const id = shopId(q,params);
    const player = (await db_get('players', { userId }))[0] || {};
    const items = buildMemberShopItems();
    const item = items.find(i => i.id === id);
    if (!item) return { state: 0, data: { msg: '商品不存在' } };
    const cost = item.cost;
    // 扣冠军点（championPoint）。依据：客户端解锁确认框文案
    //   bestLegend.shop.unlockTip = "需要花费 [icon/com_icon_aoshitang.png] %s 冠军点解锁 %s，请问确认…"
    //   （decompiled_1apk/hash/a1a602dd2cff4247c6f27a630c04b1e0.lua:2786），
    //   金额取 slot1.info.cost（b7ae9f26:123）。失败必须回 state:0 + data.msg，
    //   客户端 cmgr 统一处理（client-patch/Application.lua:462-474）：只弹 msg、不跑回调。
    const point = integer(player.championPoint ?? 0);
    if (point < cost) return { state: 0, data: { msg: '冠军点数不足或余额异常' } };
    const def = getMemberDB().byId[id];
    const line = def?.line ?? def?.type;
    if (!def?.baseAttr || ![0,1,2,3,4].includes(line)) {
      return { state: 0, data: { msg: '球员模板不完整，未扣冠军点' } };
    }
    // 旧卡可能以字符串保存编号。不能重复签入或覆盖回购记录。
    const members = await db_get('members',{userId});
    if (!require('./squad').canAddSquadMember(player, members)) {
      return { state: 0, data: { msg: '球员仓位不足，未扣冠军点' } };
    }
    if (members.some(m=>integer(m.memberId)===id)) {
      return { state: 0, data: { msg: '已有该球员记录，未重复扣除冠军点' } };
    }
    await writePlayer(userId,{championPoint:point-cost});
    await db_add('members',{
      ...def.baseAttr, userId, memberId: id, name: def.name, quality: def.quality, pic: getPlayerPic(id),
      type: def.type, posName: def.position, line, posX: 17, jerseyNum: require('../game-data').incomingJersey(members,99,def), foot: def.foot || 'R',
      star: def.star ?? 0, maxStar: def.maxStar, speed: def.speed, height: def.height, level: 1,
      skills: structuredClone(def.skills || {}), price: def.price, ability: def.ability, worthLv: def.worthLv,
      isSigned: 1, equip: '{}', wake: def.wake || null, girlFriend: def.girlFriend || { zsFlag: 0 }, zsFlag: def.zsFlag || 0,
    });
    // 回调是 b7ae9f26:59-79 的 slot3：它不读响应内容（自己拿 info.cost 做 -cost 漂字并 setUnlock），
    // 所以这里只回最小字段。championPoint 是给 resLb 对账用的最新余额。
    return { state: 1, data: { state: 1, championPoint: point - cost } };
  }

  // ---- champion@unlockWorldCupMember ----
  // Actions.lua:1730  unlockWorldCupShopItem = { "champion@unlockWorldCupMember", "itemId=%s" }
  if (action === 'champion@unlockWorldCupMember') {
    const id = shopId(q,params);
    const items = buildWorldCupItems();
    const item = items.find(i => i.id === id);
    if (!item) return { state: 0, data: { msg: '商品不存在' } };
    // ima 007 所述的解锁是进入探索候选的资格。现有池未区分资格，也没有可验证的原服价格。
    // 保留预览，不把扣分当成已解锁或直接签入这张卡。
    return { state: 0, data: { msg: '世界杯探索解锁尚未开放，未扣积分' } };
  }

  // ---- champion@unlockCoachItem ----
  // Actions.lua:1930  unlockCoachItem = { "champion@unlockCoachItem", "itemId=%s" }
  if (action === 'champion@unlockCoachItem') {
    const id = shopId(q,params);
    const player = (await db_get('players', { userId }))[0] || {};
    const items = await buildCoachShopItems();
    const item = items.find(i => i.id === id);
    if (!item) return { state: 0, data: { msg: '商品不存在' } };
    const cost = item.cost;
    // 教练页与球员页共用 bestLegend.shop.unlockTip（b7ae9f26:113-117 只有世界杯分支换文案）→ 冠军点。
    const point = integer(player.championPoint ?? 0);
    if (point < cost) return { state: 0, data: { msg: '冠军点数不足或余额异常' } };
    const coaches = player.coaches ?? [];
    if (!Array.isArray(coaches) || coaches.some(c=>integer(c?.coachId)<=0)) {
      return { state: 0, data: { msg: '教练名单异常，未扣冠军点' } };
    }
    if (coaches.some(c=>integer(c.coachId)===id)) {
      return { state: 0, data: { msg: '已拥有该教练，未重复扣除冠军点' } };
    }
    await writePlayer(userId, {
      coaches: [...coaches, { coachId: id, appointType: 0 }], championPoint: point - cost,
    });
    return { state: 1, data: { state: 1, championPoint: point - cost } };
  }

  // ---- champion@buyExchangeItem ----
  if (action === 'champion@buyExchangeItem') {
    // 客户端 Actions.lua:1938  buyExchangeItem = { "champion@buyExchangeItem", "itemId=%s" }；
    // 私服 HTTP 桥只发 param1..N（client-patch/Application.lua:541-545），所以商品号在 q.param1。
    // 之前只读 q.id / q.param1，itemId 被忽略 → 永远「商品不存在」
    const id = shopId(q,params);
    const player = (await db_get('players', { userId }))[0] || {};
    const bought = loadBoughtMap(player);
    if (!bought || !id) return { state: 0, data: { msg: '请核对冠军商店商品和兑换记录' } };
    const items = buildExchangeItems(bought);
    const item = items.find(i => i.id === id);
    if (!item) return { state: 0, data: { msg: '商品不存在' } };

    // ==== 扣费口径（客户端唯一真相源：decompiled_1apk/hash/b7ae9f26aff939fd5b340e8bcb7fd116.lua）====
    //  * 标价是「冠军点」：initItem 里 lb_cost:setString(slot2.cost)（:445），图标 com_icon_aoshitang.png
    //    本身就是冠军点（lang a1a602dd:2786 "bestLegend.shop.unlockTip" 用同一张图配文案「冠军点」）。
    //  * 冠军点不足且 vip>=10 时，客户端把标价换成 diamCost + 钻石图标 res_icon_2（:448-453），
    //    点击时弹「您确认使用 [res_icon_2] diamCost 购买一个 name 吗？」（rankingMatch.tip.buyStudy，
    //    a1a602dd:2625），确认后发的还是同一个 buyExchangeItem（:99-105）——货币由服务端裁决。
    //  → 服务端按同一顺序结算：够冠军点扣冠军点；不够但 vip>=10 扣钻石 diamCost；否则拒绝。
    //    拒绝必须回 state:0 + data.msg（客户端 cmgr 只弹 msg 不跑回调，Application.lua:462-474）。
    const vip = integer(player.vip ?? 0);
    const curPoint = integer(player.championPoint ?? 0);
    const curDiam = integer(player.diam ?? 0);
    if (Math.min(vip,curPoint,curDiam)<0) return { state: 0, data: { msg: '账户记录异常，未扣款' } };
    const diamCost = item.diamCost || 0;
    let payPoint = 0;
    let payDiam = 0;
    if (curPoint >= item.cost) {
      payPoint = item.cost;
    } else if (vip >= VIP_DIAM_FALLBACK && diamCost > 0) {
      if (curDiam < diamCost) return { state: 0, data: { msg: '钻石不足' } };
      payDiam = diamCost;
    } else {
      return { state: 0, data: { msg: '冠军点数不足' } };
    }

    // 装备入包（与 bag@getGoods 同结构）
    const bag = inventoryCopy(player.equipBag);
    const equip = item.item;
    const prior = bought[id] ?? 0;
    if (!Number.isSafeInteger(prior+1) || !bag || !addWhole(bag,{...equip, state:0, equipped:false})) {
      return { state: 0, data: { msg: '请核对库存和兑换次数，未扣冠军点或钻石' } };
    }
    bought[id] = prior + 1;
    const newPoint = curPoint - payPoint;
    await writePlayer(userId, {
      equipBag: JSON.stringify(bag),
      exchangeBought: bought,
      championPoint: newPoint,
      diam: curDiam - payDiam,
    });
    console.log('[CHAMPION] 兑换 id=' + id + ' 冠军点-' + payPoint + ' 钻石-' + payDiam + ' 余额(冠军点)=' + newPoint);

    // 响应字段严格按 onEquipExchanged（b7ae9f26:221-248）实际读取的来：
    //   data.championPoint → resLb:setString（:229,:233）
    //   data.drop[1]       → Equip_playOpenBoxAnim(slot1.data.drop[1], ...)（:231）
    //     该函数把入参当「掉落容器」，内部取 x.drop[1] 当物品（20b5d989:3139-3145），
    //     所以 drop 必须是 [ { drop: [物品] } ]；给成 [物品] 会让动画 nil 索引，
    //     连 resLb 余额都不刷新（回调在动画之后才跑）。
    //   data.buyTimes      → >0 时重绘该格（:244）
    //   data.diamCost      → 重绘走 initItem(data) 的钻石分支要 setString(slot2.diamCost)（:453）
    //   data.item/id/cost  由客户端本地覆盖（:226-228），服务端不需要给
    return { state: 1, data: {
      drop: [{ drop: [{ ...equip, type: 5, num: 1 }] }],
      championPoint: newPoint,
      buyTimes: bought[String(id)],
      diamCost,
    }};
  }

  return null;
}

module.exports = { handle };
