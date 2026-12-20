'use strict';
// TCP 服务器核心 — 连接管理、帧解析、请求分发
const net = require('net');
const { parseRequestFrame, buildResponseFrame, extractFrame, MAX_FRAME_SIZE } = require('./frame');

const HEARTBEAT_TIMEOUT = 600000; // 10 分钟：KFC 连接被 HTTP 桥接管后不会发业务帧，不能 60s 就断
const userSockets = new Map(); // userId -> socket（用于服务端主动 push，如天梯匹配成功）

function pushToUser(userId, action, data, packetId = 0) {
  const socket = userSockets.get(String(userId));
  if (!socket || socket.destroyed) return false;
  try {
    socket.write(buildResponseFrame(action, packetId, data));
    return true;
  } catch (e) {
    return false;
  }
}

function createTcpServer(port, routeAction, host = '127.0.0.1') {
  const server = net.createServer(socket => {
    const addr = socket.remoteAddress + ':' + socket.remotePort;

    let buffer = Buffer.alloc(0);
    let userId = null;
    let sessionId = null;
    let lastActive = Date.now();

    const heartbeatTimer = setInterval(() => {
      if (Date.now() - lastActive > HEARTBEAT_TIMEOUT) {
        socket.destroy();
      }
    }, 10000);

    socket.on('data', chunk => {
      lastActive = Date.now();
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > MAX_FRAME_SIZE + 4) {
        socket.destroy();
        buffer = Buffer.alloc(0);
        return;
      }

      while (true) {
        const result = extractFrame(buffer);
        if (!result) break;
        if (result.error) {
          // 伪造/损坏的长度字段：直接断开，别让 buffer 原地打转（2026-10-29 OOM 事故）
          socket.destroy();
          buffer = Buffer.alloc(0);
          return;
        }
        const { frame, consumed } = result;
        buffer = buffer.slice(consumed);

        handleFrame(socket, frame, addr, routeAction, state => {
          if (state.userId) userId = state.userId;
          if (state.sessionId) sessionId = state.sessionId;
        }).catch(() => socket.destroy());
      }
    });

    socket.on('close', () => {
      clearInterval(heartbeatTimer);
      if (userId && userSockets.get(userId) === socket) userSockets.delete(userId);
    });

    socket.on('error', () => socket.destroy());
  });

  server.listen(port, host);

  return server;
}

async function handleFrame(socket, frame, addr, routeAction, updateState) {
  if (frame.length < 40) { // 不足一个最小帧头，直接丢弃（防 readInt32BE 越界抛错刷屏）
    return;
  }
  const { action, packetId, params, rawBody } = parseRequestFrame(frame);

  const userIdRaw = params.userId || '1';
  const userId = String(userIdRaw);

  const q = { ...params, _rawBody: rawBody };
  for (let i = 1; i <= 10; i++) {
    if (params['param' + i] !== undefined) q['param' + i] = params['param' + i];
  }

  const result = await routeAction(action, [], userId, q);

  if (userId && userId !== '1') updateState({ userId });
  if (userId && userId !== '1') userSockets.set(userId, socket);
  if (result.data && result.data.sessionId) updateState({ sessionId: result.data.sessionId });

  // 关键字段日志
  const respFrame = buildResponseFrame(action, packetId, result, false);
  socket.write(respFrame);
}

module.exports = { createTcpServer, pushToUser };
