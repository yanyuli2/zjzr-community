/**
 * 装备-关卡对照表（贴吧实证版）
 *
 * 数据来源：https://tieba.baidu.com/p/4472411267
 *   《【数据】各关卡装备掉落、对应队员强化资料统计》2016-04-11，iOS 113区
 *   原图存档：备份/贴吧存档/装备-关卡对照_10-52级_+5到+10.jpg
 *            备份/贴吧存档/装备-关卡对照_53-70级_+11到+13.jpg
 *
 * 覆盖：+5 ~ +13、章节 4 ~ 21（原帖只统计到 70 级）
 * 外推：+1~+4、+14~+22 标 TODO_VERIFY，见 json 的 todoVerify
 *
 * 个人副本按旧表主材和本地双材料方案生成。公会继续使用独立的历史掉落视图。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const MAP_PATH = path.join(__dirname, 'data', 'equip_stage_map.json');
let MAP = null;

function load() {
  if (MAP) return MAP;
  MAP = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
  return MAP;
}

/** 章节 → 装备星级；未收录返回 0
 *  前 3 章在 earlyChapters 里（还原方案：Ch1 掉 +1、Ch2 掉 +2、Ch3 掉 +4，与实际生成的
 *  instance_stages 掉落一致：ch1:[1]、ch2:[2,1]、ch3:[4,3]）；2026-10-31 补上这段，
 *  否则前 3 章会被当成 0 星（图标/校验口径都会错）。
 */
function starForChapter(chapter) {
  const m = load().chapterStar || {};
  const v = m[String(chapter)];
  if (v) return v;
  const early = load().earlyChapters || {};
  const idx = (early.chapters || []).indexOf(Number(chapter));
  if (idx >= 0) {
    // 每章的「主星级」= earlyChapters.stars 里该章段的起点（ch1→1、ch2→2、ch3→4）
    return [1, 2, 4][idx] || (early.stars || [])[idx] || 0;
  }
  return 0;
}

/** 星级 + 位置组 → 原帖「强化所需数量」；未收录返回 0 */
function quantityFor(star, posGroup) {
  const q = (load().quantity || {})[String(star)];
  return (q && q[posGroup]) || 0;
}

/**
 * 星级 → 该星级装备的关卡范围（armyId 列表）
 * 原帖规则：每个星级横跨 2 章，前场拿第 1 章前 6 关，门将拿第 1 章后 3 关 + 第 2 章前 3 关，后场拿第 2 章后 6 关。
 * 只对已实证的 +5~+13 返回结果；其它星级返回 null。
 */
function stageRange(star) {
  const data = load();
  if (star < data.verified.starMin || star > data.verified.starMax) return null;
  const c1 = (star - 5) * 2 + 4;   // +5 → 4, +6 → 6, … +13 → 20
  const c2 = c1 + 1;
  return {
    fw: range(c1, 1, 6),
    gk: range(c1, 7, 9).concat(range(c2, 1, 3)),
    df: range(c2, 4, 9),
  };
}

function range(chapter, from, to) {
  const out = [];
  for (let s = from; s <= to; s++) out.push(chapter * 1000 + s);
  return out;
}

/**
 * 校验 instance_stages 里的装备掉落星级是否与对照表一致。
 * 不抛错、不改数据，只返回差异摘要。
 */
function verifyStages(stages) {
  const data = load();
  const skip = new Set(((data.earlyChapters || {}).skipVerify) || []);
  const byChapter = new Map();
  let checked = 0;
  for (const st of stages) {
    if (skip.has(st.powerId)) continue;
    const expected = starForChapter(st.powerId);
    if (!expected) continue;
    for (const drop of (st.drop || [])) {
      if (drop.type !== 5 || !drop.starLevel) continue;
      checked++;
      if (drop.starLevel !== expected) {
        if (!byChapter.has(st.powerId)) {
          byChapter.set(st.powerId, { chapter: st.powerId, expected, actual: new Set(), samples: [] });
        }
        const rec = byChapter.get(st.powerId);
        rec.actual.add(drop.starLevel);
        if (rec.samples.length < 3) rec.samples.push(`${st.armyId}:star${drop.starLevel}`);
      }
    }
  }
  return {
    checked,
    mismatchChapters: [...byChapter.values()].map(r => ({
      chapter: r.chapter,
      expected: r.expected,
      actual: [...r.actual].sort((a, b) => a - b),
      samples: r.samples,
    })),
  };
}

// 编号按普通目录的档位、位置组和槽位排列。120101/2 教学初装虽然共图，不在此目录。
const PC = require('./progression-config');
const groups = ['fw', 'df', 'gk'];
function slotDrop(i, starLevel, posGroup, pos, rate = i % 3 ? 0.22 : 0.35) {
  return { name: PC.GEAR_POS_NAMES[pos - 1], num: 1, type: 5, pic: 'res_icon_equip.png',
    quality: Math.ceil(starLevel / 4), pos, posGroup, starLevel, dropRate: rate };
}

// 调整个人副本以前的同档部位和概率。公会仍按这套次序取首件。
function rotatedSlots(ch, i) {
  const star = PC.GEAR_STAR_BY_CHAPTER[ch];
  const group = groups[(i - 1) % 3];
  const count = ch === 1 || (ch > 3 && i % 3 === 0) ? 3 : 2;
  return Array.from({length: count}, (_, k) => {
    const pos = (Math.floor((i - 1) / 3) * 2 + k) % 6 + 1;
    return slotDrop(i, star, group, pos, ch === 1 && k === 2 ? 0.22 : undefined);
  });
}

// 个人副本双材料是本地配对方案。两件独立判定，均沿用该关首项率。
function personalGear(ch, i, choice = 0) {
  if (!Number.isInteger(ch) || ch < 1 || ch > 39 || !Number.isInteger(i) || i < 1 || i > 9) {
    throw new RangeError('invalid campaign stage');
  }
  const selectable = ch === 2 || ch === 3;
  if (choice !== 0 && !(selectable && choice === 1)) throw new RangeError('invalid campaign gear choice');

  let star = PC.GEAR_STAR_BY_CHAPTER[ch];
  let g = (i - 1) % 3;
  const j = Math.floor((i - 1) / 3);
  let mainPos, otherPos, offset;
  if (ch === 1) {
    mainPos = 2 * j + [1, 2, 2][g];
    otherPos = 2 * j + [1, 1, 2][g];
    offset = 1;
  } else if (selectable) {
    const half = (ch - 2) * 3 + j;
    star = 2 + Math.floor(half / 2);
    mainPos = 1 + 3 * (half % 2);
    offset = 1 + choice;
    otherPos = mainPos + offset;
  } else if (ch <= 21) {
    // 旧表每档前、门、后各六行。第三、六行共用一款球鞋，副材补齐第四槽。
    const range = stageRange(star);
    const armyId = ch * 1000 + i;
    g = groups.findIndex(group => range[group].includes(armyId));
    const row = range[groups[g]].indexOf(armyId);
    mainPos = [3, 2, 1, 6, 5, 1][row];
    otherPos = [3, 2, 4, 6, 5, 4][row];
    offset = 1 + row % 2;
  } else {
    mainPos = 2 * j + 1;
    otherPos = mainPos + 1;
    offset = 1 + ch % 2;
  }
  function material(group, pos) {
    const id = 140000 + (star - 1) * 18 + group * 6 + pos;
    return { ...slotDrop(i, star, groups[group], pos), id, isPiece: star >= 4 };
  }
  return [material(g, mainPos), { ...material((g + offset) % 3, otherPos), supplement: true }];
}

// 来源以成品号查询。主材不因可选副材重复列关，只有必须切换时才带 choice=1。
let personalIndex;
function personalGearSources(id) {
  if (!personalIndex) {
    const index = new Map();
    for (let ch = 1; ch <= 39; ch++) {
      for (let i = 1; i <= 9; i++) {
        const armyId = ch * 1000 + i;
        const materials = personalGear(ch, i);
        if (ch === 2 || ch === 3) materials.push(personalGear(ch, i, 1)[1]);
        materials.forEach((item, k) => {
          if (!index.has(item.id)) index.set(item.id, []);
          index.get(item.id).push({ armyId, choice: k === 2 ? 1 : 0 });
        });
      }
    }
    personalIndex = index;
  }
  return (personalIndex.get(id) || []).map(source => ({ ...source }));
}

// 旧版个人和公会共用一张种子表。公会滚动、预检、展示和实发仍按旧视图，
// 只替换本次改版的普通装备段，保留独立配置、非装备、顺序和旧库记录。
function guildDrops(stage) {
  const rows = typeof stage.drop === 'string' ? JSON.parse(stage.drop) : stage.drop || [];
  if (!rows.some(d => d.type === 5 && typeof d.isPiece === 'boolean' && d.id >= 140001)) return rows;
  const i = stage.armyId % 1000;
  const ch = stage.powerId;
  const equipment = rotatedSlots(ch, i);
  const {starLevel, posGroup} = equipment[0];
  if (starLevel > 1) {
    const count = ch <= 3 || starLevel === 5 ? 2 : 1;
    for (let k = 0; k < count; k++) {
      equipment.push({ ...slotDrop(i, starLevel - 1, posGroup, equipment[k].pos, 0.15), secondary: true });
    }
  }
  return replaceGear(rows, equipment);
}

function replaceGear(rows, equipment) {
  const first = rows.findIndex(d => d.type === 5);
  if (first < 0) return rows;
  return [...rows.slice(0, first), ...equipment, ...rows.slice(first).filter(d => d.type !== 5)];
}

module.exports = { load, starForChapter, quantityFor, stageRange, verifyStages, personalGear, personalGearSources, guildDrops, replaceGear };
