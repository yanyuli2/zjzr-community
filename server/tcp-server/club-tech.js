'use strict';
const db = require('./db');

// 14deac0b:1–10,79–148,161–174 按下标取图，提交的是整数 type。
// 本地已确认的费用与增幅。守门、拦截按同类属性取值。
const TECH = [
  ['tili', '体力', 'hp', 20],
  ['tupo', '突破', 'att', 2],
  ['tantiao', '弹跳', 'resist', 2],
  ['shemen', '射门', 'kick', 2],
  ['chuanqiu', '传球', 'pass', 2],
  ['qiangduan', '抢断', 'def', 2],
  ['shoumen', '守门', 'keep', 2],
  ['lanjie', '拦截', 'intercept', 2],
].map(([key, name, attr, step], i) => ({ type: i + 1, key, name, attr, step }));

const MAX_LV = 17;
const INITIAL_LV = 1;
const bad = msg => ({ state: 0, data: { msg } });
const record = o => !!o && typeof o === 'object' && !Array.isArray(o);
function uint(v) {
  if (typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v)) v = Number(v);
  return Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function readType(params, q) {
  const raw = [q.type, q.param1, params[0]].filter(v => v !== undefined);
  // 保留早期按拼音调用的脚本，但不能用 parseInt 吞掉尾缀。
  return raw.length && TECH.find(t => raw.every(v => v === t.key || uint(v) === t.type));
}

// 默认进度单位是旧版 1/1000。显式标注 100 的档按百分格读取。
// 计算统一为千分位，保留未满一格的进度；只在实捐时写目标项。
function readItem(tech, def) {
  const keys = [def.key, String(def.type)].filter(key => Object.hasOwn(tech, key));
  if (!keys.length) return { keys: [def.key], lv: INITIAL_LV, milli: 0 };
  let item;
  for (const key of keys) {
    const row = tech[key];
    if (!record(row)) return null;
    const lv = uint(row.lv);
    const base = row.maxProgress === undefined ? 1000 : uint(row.maxProgress);
    const progress = row.progress === undefined ? 0 : uint(row.progress);
    if (lv == null || lv > MAX_LV || ![100, 1000].includes(base) || progress == null || progress >= base ||
        (lv === MAX_LV && progress > 0)) return null;
    const milli = progress * (1000 / base);
    if (item && (item.lv !== lv || item.milli !== milli)) return null;
    item = { keys, lv, milli };
  }
  return item;
}

function readTech(data) {
  if (data === undefined) data = {};
  const raw = data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return null; }
  }
  if (!record(data)) return null;
  const items = TECH.map(t => readItem(data, t));
  return items.some(row => !row) ? null : { data, items, serialized: typeof raw === 'string' };
}

function display(tech) {
  return TECH.map(({ type, name, step }, i) => {
    const { lv, milli } = tech.items[i];
    return {
      type, name, intro: '全员' + name + '+' + (lv * step), lv, maxLv: MAX_LV,
      progress: Math.floor(milli / 10), maxProgress: 100, requestHonor: 0,
      cost: lv === MAX_LV ? 0 : (lv + 1) * 20000,
    };
  });
}

function contribute(tech, def) {
  const next = { ...tech.data };
  const item = tech.items[def.type - 1];
  let milli = item.milli + 10, lv = item.lv;
  if (milli >= 1000) {
    lv++;
    milli = lv === MAX_LV ? 0 : milli - 1000;
  }
  for (const key of item.keys) {
    const prior = next[key];
    // 首次存入显式 100；旧项沿用它自己的单位和键名。
    if (!prior) next[key] = { lv, progress: milli / 10, maxProgress: 100 };
    else next[key] = { ...prior, lv, progress: uint(prior.maxProgress) === 100 ? milli / 10 : milli };
  }
  return tech.serialized ? JSON.stringify(next) : next;
}

// club@apply 只写 players，NPC 退出路径会留下空 memberIds，不能当真人花名册。
// 自建公会以实际登记为准。仅残留 clubId、错会、双份公会或角色档都不授予资格。
async function membership(userId) {
  const uid = uint(userId);
  if (!uid) return null;
  const players = await db.db_get('players', { userId: String(uid) });
  if (players.length !== 1) return null;
  const player = players[0], id = uint(player.clubId);
  if (!id) return null;
  const pos = uint(player.clubPos);
  if (player.clubPos !== undefined && ![1, 10, 99, 100].includes(pos)) return null;
  if (player.clubJoinTime !== undefined && !uint(player.clubJoinTime)) return null;
  const rows = (await db.db_get('clubs')).filter(c => uint(c.id) === id);
  if (rows.length > 1) return null;
  const { NPC_CLUBS, getMyClub } = require('./handlers/club');
  const npc = NPC_CLUBS.find(c => c.id === id);
  const club = rows[0] || (npc && await getMyClub({ ...player, clubId: id }));
  if (!club) return null;
  if (npc) {
    if (!(pos || uint(player.clubJoinTime)) ||
        (club.isNpcClub !== undefined && ![true, 1, '1'].includes(club.isNpcClub)) ||
        (club.presidentId !== undefined && uint(club.presidentId) !== npc.presidentId)) return null;
  } else {
    if (![undefined, false, 0, '0'].includes(club.isNpcClub)) return null;
    const president = uint(club.presidentId);
    if (club.memberIds !== undefined) {
      if (!Array.isArray(club.memberIds) || club.memberIds.filter(v => uint(v) === uid).length !== 1) return null;
    } else if (president !== uid) return null;
    if ((pos === 100 && president !== uid) || (president === uid && pos && pos !== 100)) return null;
  }
  return { player, club, stored: rows.length === 1 };
}

async function getClubTechBonus(userId) {
  const bonus = { hp: 0, att: 0, kick: 0, pass: 0, def: 0, keep: 0, intercept: 0, resist: 0 };
  const membershipInfo = await membership(userId);
  const tech = membershipInfo && readTech(membershipInfo.club.tech);
  if (tech) TECH.forEach((def, i) => { bonus[def.attr] = tech.items[i].lv * def.step; });
  return bonus;
}

// 由 settlement.js 包住两笔写入，写入异常必须抛出，不能返回假成功或仅扣款。
async function handleClubTech(action, params, userId, q) {
  const donation = action === 'club@increaseTechLv';
  const def = donation && readType(params || [], q || {});
  if (donation && !def) return bad('科技不存在');
  const current = await membership(userId);
  if (!current) return bad('请核对公会成员资格');
  const { player, club, stored } = current;
  const tech = readTech(club.tech);
  const clubHonor = club.honor === undefined ? 0 : uint(club.honor);
  if (!tech || clubHonor == null) return bad('请核对公会科技记录');
  const list = display(tech);
  if (!donation) return { state: 1, data: { clubHonor, tech: list } };
  const { lv, cost } = list[def.type - 1];
  if (lv >= MAX_LV) return bad('该科技已满级');
  const gold = uint(player.gold);
  if (gold == null || gold < cost) return bad('欧元不足或余额异常');
  const updated = contribute(tech, def);
  const next = readTech(updated);
  if (!next) return bad('请核对公会科技记录');
  const paid = await db.db_update('players', {
    _id: player._id, userId: player.userId, clubId: player.clubId, gold: player.gold,
  }, { gold: gold - cost });
  if (!paid) throw new Error('公会捐赠余额写入失败');
  const saved = stored
    ? await db.db_update('clubs', { _id: club._id, id: club.id }, { tech: updated })
    : await db.db_add('clubs', { ...club, tech: updated });
  if (!saved) throw new Error('公会科技进度写入失败');
  return { state: 1, data: { state: 1, clubHonor, tech: display(next) } };
}

module.exports = { handleClubTech, getClubTechBonus };
