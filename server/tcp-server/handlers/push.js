'use strict';
// push.js — push@* 推送端点

async function handle(action, params, userId, q) {
  q = q || {};

  // 所有 push@ 端点返回空数据（无待推送消息）
  if (action.startsWith('push@')) {
    return { state: 1, data: {} };
  }

  return null;
}

module.exports = { handle };
