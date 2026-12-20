'use strict';
// 本地单人存档。请勿映射到公网或局域网。
const path = require('node:path');
const fs = require('node:fs');
const host = '127.0.0.1';
const [major, minor] = process.versions.node.split('.').map(Number);
function fail(message) {
  process.stderr.write(message + '\n');
  process.exit(1);
}
if (major < 24 || (major === 24 && minor < 15)) fail('请使用 Node.js 24.15.0 或以上，推荐已实测的 24.15.0。');
const root = path.join(__dirname, 'server', 'tcp-server');
if (!fs.existsSync(path.join(root, 'data', 'members_db.data.json'))) fail('请先完整解压源码包。');
for (const method of ['debug','log','info','warn','error','trace','dir']) console[method] = () => {};
const { routeAction } = require('./server/tcp-server/route');
const { createHttpGateway } = require('./server/tcp-server/http-gateway');
const { createKfcServer } = require('./server/tcp-server/kfc-server');
const backend = createHttpGateway(23780, routeAction, host);
const matches = createKfcServer(23791, host);
let pending = 2;
for (const server of [backend, matches]) {
  server.once('error', () => fail('无法打开本地端口 23780 或 23791。请检查是否已运行同一程序。'));
  server.once('listening', () => {
    if (--pending === 0) process.stdout.write('fix131 local ready | 127.0.0.1:23780 + 23791 | Ctrl+C 退出\n');
  });
}
function stop() {
  backend.close();
  matches.close();
  require('./server/tcp-server/db').close();
  process.exit(0);
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
