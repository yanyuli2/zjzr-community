'use strict';
// 二进制帧编解码 — 纯函数，无副作用
// 帧格式（big-endian）：
//   Request:  totalSize(4B) + action(32B) + packetId(4B) + payload(URL-encoded)
//   Response: totalSize(4B) + action(32B) + packetId(4B) + payload(JSON, 可选 zlib)

const zlib = require('zlib');

const HEADER_SIZE = 4 + 32 + 4; // totalSize + action + packetId = 40 bytes
const ACTION_SIZE = 32;
// 单帧上限：2MB。真实请求都在几 KB 内（最大的 createPowerMatch 响应 322KB 是下行）。
// 没有这个上限时，一个伪造的 totalSize 就能让 extractFrame 返回负 consumed，
// 外层 while(true) 的 buffer 永远不缩短 → 死循环 + 每秒堆几个 Error → OOM。
// 2026-10-29 实测：60 字节垃圾包（totalSize = -1204251964）把线上进程 9 分钟顶到 1.86GB。
const MAX_FRAME_SIZE = 2 * 1024 * 1024;

/**
 * 将 action 字符串编码为 32 字节 Buffer（ASCII，\0 填充）
 */
function encodeAction(action) {
  const buf = Buffer.alloc(ACTION_SIZE, 0);
  const len = Math.min(action.length, ACTION_SIZE);
  buf.write(action, 0, len, 'ascii');
  return buf;
}

/**
 * 从 32 字节 Buffer 解码 action 字符串（去掉 \0）
 */
function decodeAction(buf, offset) {
  let end = offset + ACTION_SIZE;
  while (end > offset && buf[end - 1] === 0) end--;
  return buf.toString('ascii', offset, end);
}

/**
 * 将 URL-encoded 字符串解析为对象
 * 例: "param1=1&param2=2"
 */
function parseUrlEncoded(str) {
  const params = {};
  if (!str) return params;
  for (const pair of str.split('&')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    let key, val;
    try { key = decodeURIComponent(pair.substring(0, idx)); } catch (e) { key = pair.substring(0, idx); }
    try { val = decodeURIComponent(pair.substring(idx + 1)); } catch (e) { val = pair.substring(idx + 1); }
    params[key] = val;
  }
  return params;
}

/**
 * 解析一个完整的请求帧 Buffer
 * @param {Buffer} frameBuf - 完整帧（含 totalSize 前缀）
 * @returns {{ action: string, packetId: number, params: object, rawBody: string }}
 */
function parseRequestFrame(frameBuf) {
  // totalSize = action(32) + packetId(4) + payload.length
  const totalSize = frameBuf.readInt32BE(0);
  const action = decodeAction(frameBuf, 4);
  const packetId = frameBuf.readInt32BE(36);
  const payloadLen = totalSize - ACTION_SIZE - 4;
  let rawBody = '';
  if (payloadLen > 0) {
    rawBody = frameBuf.toString('ascii', 40, 40 + payloadLen);
  }
  const params = parseUrlEncoded(rawBody);
  return { action, packetId, params, rawBody };
}

/**
 * 构建响应帧
 * @param {string} action - action 名
 * @param {number} packetId - 包 ID（回传客户端发来的值）
 * @param {object} jsonObj - 响应数据对象
 * @param {boolean} compress - 是否 zlib 压缩 payload（默认 false）
 * @returns {Buffer}
 */
function buildResponseFrame(action, packetId, jsonObj, compress = false) {
  const jsonStr = JSON.stringify(jsonObj);
  let payload;
  if (compress) {
    payload = zlib.deflateSync(Buffer.from(jsonStr, 'utf8'));
  } else {
    payload = Buffer.from(jsonStr, 'utf8');
  }
  const totalSize = ACTION_SIZE + 4 + payload.length;
  const frame = Buffer.alloc(4 + totalSize); // 4(totalSize) + totalSize
  frame.writeInt32BE(totalSize, 0);
  encodeAction(action).copy(frame, 4);
  frame.writeInt32BE(packetId, 36);
  payload.copy(frame, 40);
  return frame;
}

/**
 * 从 TCP 流 buffer 中尝试提取一个完整帧
 * @param {Buffer} buffer - 累积的 buffer
 * @returns {{ frame: Buffer, consumed: number } | null} - 提取到的帧和消耗的字节数，null 表示数据不足
 */
function extractFrame(buffer) {
  if (buffer.length < 4) return null;
  const totalSize = buffer.readInt32BE(0);
  // 长度非法（负数/过小/超上限）：返回错误标记，由调用方断开连接。
  // 早期版本这里直接算 frameLen，负数会让 consumed 变负、buffer 永不前进 → 死循环。
  // 注意：totalSize 不含它自己的 4 字节，最小合法值 = action(32)+packetId(4) = 36，
  // 不能用含 length 字段的 HEADER_SIZE(40)，否则空 payload 的合法帧会被当成垃圾断开
  // （2026-10-29 22:39 的 OOM 修复写成 40，导致「最小帧」和 3 字节 payload 的帧全被判非法）。
  if (totalSize < HEADER_SIZE - 4 || totalSize > MAX_FRAME_SIZE) {
    return { error: 'BAD_FRAME_LENGTH', totalSize };
  }
  const frameLen = 4 + totalSize; // totalSize 不含自身 4 字节
  if (buffer.length < frameLen) return null;
  return { frame: buffer.slice(0, frameLen), consumed: frameLen };
}

module.exports = {
  HEADER_SIZE,
  ACTION_SIZE,
  MAX_FRAME_SIZE,
  encodeAction,
  decodeAction,
  parseUrlEncoded,
  parseRequestFrame,
  buildResponseFrame,
  extractFrame,
};
