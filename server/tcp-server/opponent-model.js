'use strict';
// ============================================================
// NPC 对手阵容模型（PVE 关卡 / 排位赛 / 公会挑战 / 活动共用）
// ------------------------------------------------------------
// 之前的乱象：
//   · game-data.generateOpponent 用 QUALITY_BASE(200..5600) × enemyScale，单个 NPC 只有几百点战力；
//   · pve.buildVirtualNPCMember 又写了一版「真实属性 10%」，品质被 npcLv 钳到 1..6；
//   · arena.buildAIOpponentTeam 用 baseHp 500~15000 按排名插值；
//   · 玩家模板基础属性是 85000 血那种量级。
// 四个口径互不相干，导致「推荐战力」和实际对手无关、PVE 永远碾压。
//
// 现在统一：NPC 用与球员模板同一套 progression-config 预算，
//   · 目标战力由关卡曲线（enemyPowerAt）或排名曲线给出；
//   · 品质/强化等级由目标战力反解（面板显示与实际属性一致）；
//   · 阵容优先取客户端静态表里现成的 11 人「球队块」（隐藏块＝原版 NPC 专用阵容），
//     名字/位置/立绘都是真实球员；块不够用时退回通用生成。
// ============================================================
const fs = require('fs');
const path = require('path');
const PC = require('./progression-config');

const DATA_FILE = path.join(__dirname, 'data', 'members_db.data.json');

// 章节对手队名（40 条，第 39 章之后复用最后一条）。原版队名不可得，这里按赛事强度给通用名。
const TEAM_NAMES = [
  '业余球队', '街道联队', '青训梯队', '城市巡游者', '大学联队', '工厂竞技', '港口水手', '矿业工人',
  '地区冠军', '省级劲旅', '青年近卫军', '东部雄鹰', '西部铁骑', '南部海燕', '北部雪狼', '首都卫队',
  '全国联赛冠军', '洲际杯亚军', '欧战新军', '老牌劲旅', '豪门预备队', '双冠王', '三冠王', '银河战舰',
  '红黑军团', '蓝黑军团', '斑马军团', '红魔', '蓝月亮', '红军', '枪手', '蓝军',
  '宇宙队', '梦之队', '黄金一代', '王朝之师', '无敌舰队', '传奇之师', '世界联队', '元老全明星',
];

let _blocks = null;

function loadBlocks() {
  if (_blocks) return _blocks;
  const rows = fs.readFileSync(DATA_FILE, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
  const byBlock = new Map();
  for (const m of rows) {
    const k = String(m.memberId).slice(0, 5);
    if (!byBlock.has(k)) byBlock.set(k, []);
    byBlock.get(k).push(m);
  }
  const hidden = [], visible = [];
  for (const [blockId, players] of byBlock) {
    if (players.length < 10) continue;
    const squad = { blockId, players: players.slice().sort((a, b) => (a.type - b.type) || (a.memberId - b.memberId)) };
    (players[0].hide ? hidden : visible).push(squad);
  }
  // 排序固定，保证 pickSquad 可复现
  hidden.sort((a, b) => a.blockId.localeCompare(b.blockId));
  visible.sort((a, b) => a.blockId.localeCompare(b.blockId));
  _blocks = { hidden, visible, all: rows };
  return _blocks;
}

function pickSquad(seed, opts) {
  const b = loadBlocks();
  const pool = (opts && opts.hiddenOnly === false) ? b.visible : (opts && opts.pool === 'any' ? b.hidden.concat(b.visible) : b.hidden);
  if (!pool.length) return null;
  return pool[PC.hashStr(String(seed)) % pool.length];
}

// 目标战力 → 面板展示用的 (quality, star)
function describe(ability) {
  const ics = PC.describePlayerPower(ability);
  const realAbility = PC.expectedPlayerAbility(ics.quality, ics.star, Math.min(22, Math.round(ics.star * 1.3) + 1));
  return { quality: ics.quality, star: ics.star, ability: realAbility };
}

// 把一支球队块的 11 人塞进阵型的 11 个位置（按 line 顺序一一对应）
function assignSquadToSlots(squad, slots) {
  const players = squad ? squad.players.slice() : [];
  const orderedSlots = slots.slice().sort((a, b) => (a.line - b.line) || (a.x - b.x));
  const out = [];
  for (let i = 0; i < orderedSlots.length; i++) {
    out.push({ slot: orderedSlots[i], player: players[i] || null });
  }
  return out;
}

const POS_BY_LINE = ['GK', 'DF', 'CM', 'AM', 'FW'];

// 副本和联赛的固定参照队。不同章可以落在两档品质之间，在原始属性上插值。
// 只累计该品质能穿的普通装备，不把最后一档重复穿满，也不预支培养。
// 装备定义已经按部位折算体力，不能再乘 10。
function growthReference({ chapter, difficulty, equipment }) {
  const q = PC.chapterPlayerQuality(chapter);
  const low = Math.floor(q), high = Math.ceil(q);
  const gear = new Map();
  function values(quality, type, id, pic) {
    const group = type === 0 ? 'gk' : type <= 2 ? 'df' : 'fw';
    const key = group + quality;
    if (!gear.has(key)) {
      const sum = Object.fromEntries(PC.ATTR_KEYS.map(k => [k, 0]));
      for (const e of equipment) {
        if (e.id < 140001 || e.id > 140396 || e.posGroup !== group ||
            e.pos > quality || e.starLevel > PC.QUALITY_MAX_STAR[quality]) continue;
        for (const k of PC.ATTR_KEYS) sum[k] += e[k];
      }
      gear.set(key, sum);
    }
    const a = PC.buildBaseAttrs(quality, type, id, pic).attrs;
    for (const k of PC.ATTR_KEYS) a[k] += gear.get(key)[k];
    return { attrs: a, bonus: gear.get(key) };
  }
  return (type, id, pic, noise) => {
    const a = values(low, type, id, pic);
    const b = low === high ? a : values(high, type, id, pic);
    // 分开记录装备贡献，保持原有插值、难度、个人差异与总量取整。
    const factor = difficulty * (1 + 0.2 * noise);
    const points = {};
    const interpolate = (x, y) => Math.round((x + (y - x) * (q - low)) * factor);
    for (const k of PC.ATTR_KEYS) {
      a.attrs[k] = Math.max(1, interpolate(a.attrs[k], b.attrs[k]));
      points[k] = Math.min(a.attrs[k] - 1, interpolate(a.bonus[k], b.bonus[k]));
    }
    return { attrs: a.attrs, points };
  };
}

// 仅重分配同一球员的装备点数。两组各自守恒，体力、耐力和守门沿用逐级实值。
// 用站位决定分工，防止球队块里错位的头像把其他位置的偏好带过来。
function applyRolePoints(attrs, points, type, style, wide) {
  const roles = [
    ['gk_wall', 'gk_sweeper'], ['cb_rock', 'fb_attack'], ['dm_anchor', 'cm_playmaker'],
    ['am_creator', 'am_dribbler'], ['fw_poacher', 'fw_target'],
  ];
  const role = type === 1 ? (wide ? 'fb_attack' : 'cb_rock')
    : roles[type].includes(style) ? style : PC.STYLE_DEFAULT_BY_TYPE[type];
  const profile = PC.POSITION_PROFILE[type], mod = PC.STYLE_MOD[role];
  for (const keys of [['att', 'kick', 'pass', 'resist'], ['def', 'intercept']]) {
    const total = keys.reduce((n, k) => n + points[k], 0);
    if (!total) continue;
    const weights = keys.map(k => profile[k] * (mod[k] || 1));
    const sum = weights.reduce((n, v) => n + v, 0);
    let left = total;
    const order = keys.map((k, i) => {
      const share = total * weights[i] / sum;
      const whole = Math.floor(share);
      attrs[k] += whole - points[k];
      left -= whole;
      return { k, remainder: share - whole };
    }).sort((a, b) => b.remainder - a.remainder);
    for (let i = 0; i < left; i++) attrs[order[i].k]++;
  }
}

/**
 * 生成一套 NPC 阵容（伪球员对象，交给 game-data.buildMatchMember 转成比赛成员）
 * @param {object} o
 *  - slots: [{line,x}] 阵型 11 个位置
 *  - ability: 每名 NPC 的目标战力（calcAbility）
 *  - squad: 指定球队块（可空）
 *  - seed: 名称/风格扰动的种子
 *  - quality/star: 覆盖面板品质/强化（不传则由 ability 反解）
 */
function buildLineup(o) {
  const opts = o || {};
  const slots = opts.slots || [];
  const target = Math.max(1, Math.round(opts.ability || 1));
  const squad = opts.squad || pickSquad(opts.seed || target, opts);
  const pairs = assignSquadToSlots(squad, slots);
  const backs = pairs.filter(p => p.slot.line === 1);
  const reference = opts.growth && growthReference(opts.growth);
  // 队伍锚点：stage 的 enemyQuality/enemyStar 只是「队平均」，不是 11 人克隆值。
  const anchor = describe(target);
  const baseQ = opts.quality || anchor.quality;
  const baseStar = (opts.star !== undefined && opts.star !== null) ? opts.star : anchor.star;
  const members = [];
  for (let i = 0; i < pairs.length; i++) {
    const { slot, player } = pairs[i];
    const type = Math.max(0, Math.min(4, slot.line));
    // 用球队块里真实球员的身份；块不够时退化成通用名
    const name = player ? player.name : ('对手' + (i + 1));
    const pic = player ? player.pic : 'unknown';
    const memberId = player ? player.memberId : (900000 + i);
    const style = PC.pickStyle(type, pic);
    // 共用种子与面板档位。未指定成长参照的玩法保留原战力反解。
    const nz = PC.noiseFor((opts.seed || 'seed') + ':' + i, 'pow');
    const info = {
      quality: Math.max(1, Math.min(6, baseQ + (nz > 0.5 ? 1 : (nz < -0.5 ? -1 : 0)))),
      star: Math.max(0, baseStar + (nz > 0.7 ? 1 : (nz < -0.7 ? -1 : 0))),
      ability: Math.max(1, Math.round(target * (1 + 0.2 * nz))),
    };
    if (reference) info.star = Math.min(info.star, PC.QUALITY_MAX_STAR[info.quality]);
    const growth = reference && reference(type, memberId, pic, nz);
    const attrs = growth ? growth.attrs : PC.buildBaseAttrs(info.quality, type, memberId, pic, { targetAbility: info.ability }).attrs;
    // 技能与球员模板同一套分配（官方 241 人表优先，其余按位置统计规则）
    const acts = require('./skill-assign').assignSkillActions({
      name, type, style, attrs, seed: memberId,
    });
    if (growth) {
      const wide = backs.length >= 4 && (pairs[i] === backs[0] || pairs[i] === backs[backs.length - 1]);
      applyRolePoints(attrs, growth.points, type, style, wide);
    }
    const skills = {
      active: { action: acts.active, level: 1 },
      passive: { action: acts.passive, level: 1 },
      state: { action: acts.state, level: 1 },
      ultimate: { action: acts.ultimate, level: 1, formation: 'all' },
    };
    if (acts.num) skills.num = { action: acts.num, level: 1 };
    members.push({
      memberId, name, pic,
      quality: info.quality, star: info.star, line: slot.line, x: slot.x,
      type, posName: POS_BY_LINE[type], style,
      hp: attrs.hp, att: attrs.att, def: attrs.def, keep: attrs.keep, kick: attrs.kick,
      intercept: attrs.intercept, endure: attrs.endure, pass: attrs.pass, resist: attrs.resist,
      ability: PC.calcAbility(attrs, type, info.quality),
      isNpc: true,
      skills, jerseyNum: Number(acts.num) || (i + 1), foot: 'R',
      // NPC 的奥义不做阵型门槛（NPC 阵型由服务器固定下发，统一按全阵型处理）
      ultimateFormation: PC.ALL_FORMATION_ID,
    });
  }
  return { members, quality: describe(target).quality, star: describe(target).star, ability: target, squadBlock: squad ? squad.blockId : null };
}

// 关卡对手：队名 + 目标战力（由 progression-config 曲线给出）
// 注意：属性用连续的目标战力，quality/star 只用于面板展示（describe 是量化过的，
// 直接拿它当战力会让关卡推荐战力出现台阶/倒挂）。
function stageOpponent(chapter, stageNum) {
  const power = PC.enemyPowerAt(chapter, stageNum);
  const ics = describe(power);
  return {
    power,
    quality: ics.quality,
    star: ics.star,
    teamName: TEAM_NAMES[Math.min(TEAM_NAMES.length - 1, Math.max(0, chapter - 1))],
    squad: pickSquad('stage:' + chapter + ':' + stageNum, { hiddenOnly: true }),
  };
}

// 排位赛对手：排名 1（最强）→ 1000（最弱）
// 2026-10-31 属性口径改成「品质区间 + 强化按装备加成」后，两端按同一套模型重算：
//   顶 = Q6 +16 强化 +22 星装的单球员战力 ×11，底 = Q1 +1 起步 ×11。
const ARENA_TOP = 11 * PC.expectedPlayerAbility(6, 16, 22);
const ARENA_BOTTOM = 11 * PC.expectedPlayerAbility(1, 1, 1);
function rankPower(rank) {
  const r = Math.max(1, Math.min(1000, Number(rank) || 500));
  const t = (1000 - r) / 999;
  // 指数 2.2（2026-10-31 修「排位赛对手严重超标」）：旧 1.6 让 rank 1~200 全挤在
  // 满级附近（rank50 = 满级的 92%）。2.2 让新手区（rank 800+）贴近起步档、
  // 顶部依然陡峭：rank800≈13/人、rank500≈47/人、rank100≈149/人、rank1≈187/人。
  return Math.round((ARENA_BOTTOM + (ARENA_TOP - ARENA_BOTTOM) * Math.pow(t, 2.2)) / 11);
}
function rankOpponent(rank, opponentId) {
  const per = rankPower(rank);
  const ics = describe(per);
  return {
    power: per, quality: ics.quality, star: ics.star,
    squad: pickSquad('arena:' + (opponentId || rank), { hiddenOnly: false }),
  };
}

// 球队总战力（推荐战力口径）
function teamPower(members) {
  return (members || []).reduce((s, m) => s + (m.ability || 0), 0);
}

module.exports = {
  TEAM_NAMES, loadBlocks, pickSquad, buildLineup, stageOpponent, rankOpponent,
  rankPower, describe, teamPower, ARENA_TOP, ARENA_BOTTOM,
};
