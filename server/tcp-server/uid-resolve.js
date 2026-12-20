'use strict';
// uid-resolve.js — 兼容补丁：把「登录后、getPlayerInfo 之前」这批 userId=0 的请求
// 归到最近一次登录的账号上。
//
// 背景（2026-10-30 实测）：
//   私服 HTTP 桥 client-patch/Application.lua:makeSender 取 gmgr.user.userId 当 userId，
//   但新账号在 player@getPlayerInfo 返回前 gmgr.user.userId 还是 0：
//     登录 → getPlayerList(9891407) → 打开建档面板 getTeamInfoList(0)
//          → createPlayer(0) → getPlayerInfo(0)
//   旧服务端直接按 "0" 落库，于是每个新账号都写进同一个 userId='0' 的角色，
//   真实账号下次登录 getPlayerList 仍为空 → 又走一遍开档/教程（账号永远留不住角色）。
//   客户端补丁修 makeSender 需要重打 APK，这里先在服务端做兼容：
//   记住最近一次 user@login 的 uid，把 0/空 uid 且仍在有效期内的请求映射过去。
//
// 限制：多客户端同时「刚登录还没建档」时会串到最近登录的那个账号。
//       单机/联调够用；上云多玩家前应改为客户端补丁（makeSender 用 gmgr._offlineUid）。
const TTL_MS = 10 * 60 * 1000;

let lastLogin = { uid: null, at: 0 };

function noteLogin(uid) {
  const s = String(uid || '').trim();
  if (s && s !== '0') lastLogin = { uid: s, at: Date.now() };
}

function resolveUid(uid) {
  const s = String(uid == null ? '' : uid).trim();
  if (s && s !== '0') return s;
  if (lastLogin.uid && Date.now() - lastLogin.at <= TTL_MS) return lastLogin.uid;
  return s || '0';
}

function _resetForTest() {
  lastLogin = { uid: null, at: 0 };
}

module.exports = { noteLogin, resolveUid, _resetForTest };
