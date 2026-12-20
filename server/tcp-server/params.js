'use strict';
// ============================================================
// params.js — 请求参数的统一取值口径
// ------------------------------------------------------------
// 背景（2026-10-31 三路审计一致撞到的系统性 bug）：
//   客户端补丁 client-patch/Application.lua 的 makeSender 把 cmgr.send 发成
//   `?action=<模块@动作>&userId=<uid>&param1=..&param2=..`，
//   **Actions.lua 模板里的命名参数（memberId=%s&equipId=%s）在真机上全部丢失**。
//   只读 `q.memberId` 的 handler 在模拟器上永远拿到 undefined，
//   表现成「公会不存在」「预设总是写到 1 号槽」「转会价对不上」这类假象。
// 口径：每个参数按 「命名参数 q.<name> → q.param<i+1> → params[i]」 三级取值。
//   命名参数优先：直连调试（curl?action=x&memberId=5）依然好用；
//   paramN 兜底：真机走的就是这条；params[i] 兜底：TCP 帧/测试进程内调用。
// 审计工具：tools/audit_param_names.js（列出只读命名参数的高风险端点）。
// ============================================================

// 取单个参数。idx 为模板里的 0 基序号。
function pickOne(q, params, name, idx) {
  q = q || {};
  if (q[name] !== undefined && q[name] !== '') return q[name];
  const pn = q['param' + (idx + 1)];
  if (pn !== undefined && pn !== '') return pn;
  if (params && params[idx] !== undefined && params[idx] !== '') return params[idx];
  return undefined;
}

// 一次取一组：pickAll(q, params, ['memberId','pos']) → { memberId, pos }
function pickAll(q, params, names) {
  const out = {};
  names.forEach((n, i) => { out[n] = pickOne(q, params, n, i); });
  return out;
}

// 数字便捷取法
function pickInt(q, params, name, idx, dflt) {
  const v = parseInt(pickOne(q, params, name, idx), 10);
  return Number.isFinite(v) ? v : dflt;
}

module.exports = { pickOne, pickAll, pickInt };
