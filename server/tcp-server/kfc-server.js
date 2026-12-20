'use strict';
// KFC 服务器 — 天梯赛 PVP 的独立 TCP 入口
// 客户端 PVPConnWidget 连 host:port 后只发 match@enterMatch / match@getMatchStat
const { createTcpServer } = require('./tcp-server');
const pvp = require('./handlers/pvp');

function kfcRoute(action, params, userId, q) {
  return pvp.handleKfc(action, params, { ...q, resumeOnly: true });
}

function createKfcServer(port, host) {
  return createTcpServer(port, kfcRoute, host);
}

module.exports = { createKfcServer };
