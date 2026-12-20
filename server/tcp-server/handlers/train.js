'use strict';
// ============================================================
// train@ — 训练科技
// 客户端消费逻辑见 decompiled_2/539e23d5fc3114abdc19d6fecabc262d.lua
// ============================================================

const { db_get, db_update, db_upsert, getPlayerResources } = require('../db');

// 球队科技按本地确认的统一门槛开放。旧档已解锁的实际等级仍计入战斗。
const TEAM_TRAIN_LEVEL = 20;
const TECH_DEFS = [
  { trainId: 1, name: '体能训练', pic: 'stamina', intro: '提升球员体力上限', upIntro: '体力+10', cost: 1000 },
  { trainId: 2, name: '射门训练', pic: 'shoot', intro: '提升球员射门属性', upIntro: '射门+5', cost: 2000 },
  { trainId: 3, name: '传球训练', pic: 'pass', intro: '提升球员传球属性', upIntro: '传球+5', cost: 3000 },
  { trainId: 4, name: '防守训练', pic: 'defend', intro: '提升球员抢断属性', upIntro: '抢断+5', cost: 5000 },
  { trainId: 5, name: '守门训练', pic: 'keeper', intro: '提升球员守门属性', upIntro: '守门+5', cost: 5000 },
  { trainId: 6, name: '突破训练', pic: 'dribble', intro: '提升球员突破属性', upIntro: '突破+5', cost: 8000 },
  { trainId: 7, name: '拦截训练', pic: 'intercept', intro: '提升球员拦截属性', upIntro: '拦截+5', cost: 10000 },
  { trainId: 8, name: '综合训练', pic: 'all', intro: '提升球员全属性', upIntro: '全属性+3', cost: 20000 },
];

// 本地球队科技。与公会投资分账，战斗按已有等级一次性结算。
const ATTRS = ['hp','kick','pass','def','keep','att','intercept','resist'];
const MAX_LEVEL = 10;
const fail = msg => ({state:0, data:{msg}});
const object = v => v && typeof v === 'object' && !Array.isArray(v);
function uint(v) {
  return (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) &&
    Number.isSafeInteger(Number(v)) && Number(v)>=0 ? Number(v) : -1;
}
function level(techs,id) {
  if (!object(techs)) return -1;
  if (!Object.hasOwn(techs,id)) return 0;
  const lv = object(techs[id]) ? uint(techs[id].lv) : -1;
  return lv <= MAX_LEVEL ? lv : -1;
}
async function progressOf(userId) {
  const rows = await db_get('train_progress',{userId});
  return rows.length === 0 ? {} : rows.length === 1 ? rows[0].techs : null;
}
async function getTeamTrainingBonus(userId) {
  const techs = await progressOf(userId);
  const all = Math.max(0,level(techs,8)) * 3;
  return Object.fromEntries(ATTRS.map((k,i) => [k, all +
    (i === 7 ? 0 : Math.max(0,level(techs,i+1)) * (i === 0 ? 10 : 5))]));
}

function quote(def,player,techs) {
  const lv = level(techs,def.trainId);
  const cost = lv > 0 && lv < MAX_LEVEL ? def.cost*(lv+1) : 0;
  const state = lv < 0 || uint(player.level) < TEAM_TRAIN_LEVEL ? 0 :
    lv === MAX_LEVEL ? 4 : lv === 0 ? 5 : uint(player.gold) < cost ? 2 : 3;
  return {...def,openLv:TEAM_TRAIN_LEVEL,intro:def.intro+'，每级'+def.upIntro,lv:Math.max(0,lv),maxLv:MAX_LEVEL,cost,state};
}
async function handle(action, params=[], userId, q={}) {
  if (!['train@getTrainInfo','train@upgrade','train@unlock'].includes(action)) return null;
  const [player] = await db_get('players',{userId});
  const current = await progressOf(userId);
  if (action === 'train@getTrainInfo') return {state:1,data:{
    techs:TECH_DEFS.map(d=>quote(d,player || {level:1},current))
  }};
  if (!player) return fail('玩家不存在');
  const ids = [q?.trainId,q?.param1,params[0]].filter(v=>v!==undefined).map(uint);
  const def = TECH_DEFS.find(d=>d.trainId===ids[0]);
  if (!def || ids.some(v=>v!==def.trainId)) return fail('科技编号无效');
  const id = def.trainId;
  if (level(current,id)<0) return fail('请核对科技进度');
  const {lv,state,cost} = quote(def,player,current);
  const upgrade = action === 'train@upgrade';
  if (state === 0) return fail('等级不足');
  if (state === 4) return fail('已满级');
  const expected = [q?.expectedLv,q?.param2,params[1]].filter(v=>v!==undefined);
  if (upgrade && expected.some(v=>uint(v)!==lv)) return fail('科技等级已变化，请刷新后重试');
  if (upgrade && !lv) return fail('请先解锁');
  if (!upgrade && lv) return fail('已解锁');
  if (upgrade && state === 2) return fail('欧元不足，升级需要 ' + cost + ' 欧元');

  // settlement 统一包裹扣款、保存和达成，任何一项失败均回滚。
  const gold = uint(player.gold)-cost;
  const next = {...current,[id]:{...current[id],lv:lv+1}};
  if (upgrade && !await db_update('players',{userId,gold:player.gold},{gold}))
    throw Error('球队科技扣款失败');
  if (!await db_upsert('train_progress',{userId},{userId,techs:next}))
    throw Error('球队科技保存失败');
  if (upgrade) await require('../task-status').recordGoal(userId,12);
  const data = {techs:TECH_DEFS.map(d=>quote(d,{...player,gold},next))};
  if (upgrade) {
    const res = await getPlayerResources(userId);
    Object.assign(data,{gold:res.gold,diam:res.diam,energy:res.energy});
  }
  return {state:1,data};
}

module.exports = {handle,getTeamTrainingBonus,TEAM_TRAIN_LEVEL};
