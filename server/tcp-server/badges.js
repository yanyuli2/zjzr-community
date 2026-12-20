'use strict';
// ============================================================
// badges.js — 队徽 token 合法性校验 / 归一化
//
// 客户端取队徽的唯一入口是 editorMgr:getBadge(token)：
//   decompiled_1apk/hash/6104ad8ee6ad6b65c7c02e3b54266e02.lua:465-483
//     slot3 = string.format(getBadgeDirName() .. "/icon_julebu_%s.png", token)
//     isFileExist(slot3) ? slot3 : getBadgeDirName() .. "/icon_julebu_1.png"
//   也就是 token 必须对应 1.apk 里真实存在的 `badge/icon_julebu_<token>.png`，
//   否则一律回落到 `icon_julebu_1.png`（就是实机看到的「通用 FC 徽章」）。
//
// 1.apk 的 assets 是 `assets/<md5(逻辑路径)>`（tools/map_asset_paths.py 的结论），
// 所以对候选 token 算 md5("badge/icon_julebu_<token>.png") 再查 APK zip 目录，
// 就能确定该 token 有没有图。本次审计（2026-10-31）按此法枚举的结果：
//   - 数字 token 只有 `0` 和 `1` 有图（icon_julebu_2.png ~ icon_julebu_40.png 全部不存在）
//   - 其余全部是俱乐部/国家队别名（下表）
// 因此旧实现里 NPC 队徽写 '1'..'40'、空串 '' 都必然渲染成通用 FC 徽章。
//
// 表里每个 token 都经过上述 md5 存在性验证；没有依据的一律不收。
// ============================================================

// 1.apk 实测存在的俱乐部队徽 token（badge/icon_julebu_<token>.png 命中）
const CLUB_BADGES = [
  // 英超
  'manutd', 'chelsea', 'arsenal', 'liverpool', 'mancity', 'tottenham', 'everton',
  // 德甲
  'bayern', 'dortmund', 'leverkusen', 'wolfsburg',
  // 意甲
  'juventus', 'milan', 'inter', 'roma', 'napoli', 'lazio', 'fiorentina', 'udinese',
  // 西甲（editorMgr:isTeamEditable 6104ad8e:501-522 列的 21 家 + athletic）
  'real-madrid', 'realmadrid', 'barcelona', 'atletico', 'sevilla', 'valencia', 'betis',
  'malaga', 'getafe', 'espanyol', 'deportivo', 'celta', 'eibar', 'granada', 'las-palmas',
  'levante', 'rayo-vallecano', 'real-sociedad', 'sporting', 'villarreal', 'ath-club', 'athletic',
  // 中超（editorMgr:isTeamEditable 的 5 个 Fake + 其余实测存在）
  'shanghaiFake', 'shandongFake', 'shanggangFake', 'beijingFake', 'guangzhouFake',
  'shanghai', 'shandong', 'shanggang', 'beijing', 'guangzhou', 'tianjin', 'henan',
  'chongqing', 'jiangsu', 'changchun', 'liaoning', 'shijiazhuang', 'fuli', 'shenxin',
  // 其它实测存在的欧洲/南美俱乐部
  'monaco', 'porto', 'benfica', 'ajax', 'feyenoord', 'celtic', 'galatasaray',
  'fenerbahce', 'zenit', 'boca', 'psv',
];

// 特殊 token：0/1 是通用徽章（1.apk 实测存在），china 是国足、italy/sweden 是国家队，
// jjTeam / unknow 是客户端内部用图（20b5d989:1137 / 4ca4c604:450），不当俱乐部队徽用。
const SPECIAL_BADGES = ['0', '1', 'china', 'italy', 'sweden'];

const VALID = new Set(CLUB_BADGES.concat(SPECIAL_BADGES));

// 「通用 FC 徽章」token：1.apk 里确实有图，但它是**默认占位图**，不是球队图标。
// 2026-11-01 用户问题6「副本/大师联赛/排位赛/公会的球队图标均为默认」：
// 旧实现把 0/1 当合法 token 原样下发，NPC 种子（'1'..'40'）里的 0/1、玩家
// player@setTeam 存下的 "1"/"2"…以及公会徽章 [0,1] 全部落到这张占位图上。
const GENERIC_TOKENS = ['0', '1'];

// 真实球队徽章（不含通用占位图）
function isBadgeToken(t) {
  return typeof t === 'string' && t !== '' && VALID.has(t) && GENERIC_TOKENS.indexOf(t) < 0;
}

// 含通用占位图在内的「有图」判断（只给「玩家明确选了通用徽章」这种场景用）
function hasBadgeImage(t) {
  return typeof t === 'string' && t !== '' && VALID.has(t);
}

// 简单确定性散列（同一 seed 永远给同一队徽，避免刷新一次换一次徽章）
function hashStr(s) {
  let h = 2166136261;
  const str = String(s == null ? '' : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return h;
}

/**
 * 把任意 token 归一化成 1.apk 里真实存在的**球队**徽章 token。
 * - 已经合法（CLUB_BADGES / china 等特殊队徽）→ 原样返回
 * - '0'/'1'（通用占位图）、'2'..'40'、''、null、自定义串… → 按 seed 从 CLUB_BADGES 里确定性选一个
 */
function normalizeBadge(token, seed) {
  if (isBadgeToken(token)) return token;
  // 裸数字 token（'0'/'1' 通用占位、NPC 种子的 '2'..'40'）→ 按数字直接映射到真实队徽。
  // 不能走 seed 哈希：同一支 NPC 在「关卡详情/备战/开赛/积分榜」用的是不同 seed 串，
  // 哈希会让同一支队伍在不同页面显示不同徽章（2026-11-01 问题6 实测 manutd vs shandong）。
  const t = String(token === null || token === undefined ? '' : token);
  if (/^\d+$/.test(t)) {
    const n = parseInt(t, 10);
    return CLUB_BADGES[((n - 1) % CLUB_BADGES.length + CLUB_BADGES.length) % CLUB_BADGES.length];
  }
  const s = (seed === undefined || seed === null || seed === '') ? t : String(seed);
  return CLUB_BADGES[hashStr(s) % CLUB_BADGES.length];
}

// 队徽选择列表的 30 个槽位（player@getTeamSetting 的 teamId 1..30 → token）。
// player@getPlayerInfo 的 badge 必须落在这 30 个里，否则布阵页「当前队徽」高亮找不到
// （dbfcf6d9:79 是严格相等匹配），图会显示成列表第一枚、和其它页面不一致。
const TEAM_PICKER_POOL = CLUB_BADGES.slice(0, 30);

/**
 * 玩家自己的队徽。合法球队徽章原样返回；否则按 seed（传 userId）给一个确定性的真实队徽——
 * 不再回落通用 FC 占位图（用户问题6：各模式里自己的图标也全是默认）。
 */
function playerBadge(token, seed) {
  if (isBadgeToken(token)) return token;
  if (seed === undefined || seed === null || seed === '') return '1';
  return TEAM_PICKER_POOL[hashStr('player:' + String(seed)) % TEAM_PICKER_POOL.length];
}

/**
 * 队徽选择列表（player@getTeamSetting / player@setTeam）里 teamId → 真实队徽 token。
 * 客户端 dbfcf6d9:99/140 直接 `editorMgr:getBadge(teams[i].badge)`，
 * 旧实现回 "1".."30" 这种裸数字 → 除了 1 全没图、选了也变默认（用户问题6 根因）。
 */
function teamBadgeToken(teamId) {
  const id = parseInt(teamId, 10) || 1;
  return CLUB_BADGES[(Math.abs(id - 1)) % CLUB_BADGES.length];
}

/**
 * 关卡对手队徽统一口径（2026-10-31 问题14「副本详情/备战页面/开战三处不一样」）：
 * 同一关卡的所有入口（power@getPlayerPowerArmyInfo / formation@getFormation /
 * formation@getPrepareFormation / power@enterArmy）都用本函数取队徽，
 * 保证各处渲染同一枚队徽。armyId 用全码（1001…）口径。
 */
function stageBadgeToken(powerId, armyId) {
  return normalizeBadge(null, 'stage:' + (powerId || 0) + ':' + (armyId || 0));
}

module.exports = { CLUB_BADGES, TEAM_PICKER_POOL, SPECIAL_BADGES, GENERIC_TOKENS, isBadgeToken, hasBadgeImage, normalizeBadge, playerBadge, teamBadgeToken, stageBadgeToken, hashStr };
