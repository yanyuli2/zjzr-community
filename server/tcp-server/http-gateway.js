'use strict';
// HTTP 网关 — 处理客户端登录、版本检查等 HTTP 请求
const http = require('http');
const net = require('net');
const url = require('url');
// 1x1 透明 PNG：找不到资源时也必须回一张合法图片，客户端才会走成功分支
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64');

// 本地资源随 APK 分发。图片缺失时不请求外部地址，也不读取电脑文件。
function serveRemoteImage(res) {
  res.writeHead(200, { 'Content-Type': 'image/png' });
  return res.end(TINY_PNG);
}

function createHttpGateway(port, routeAction, host = '127.0.0.1') {
  // 客户端 Datas/Actions.lua 里有 4 个端点名带尾随空格（如 "formation@getPrepareFormation "），
  // 拼出的 URL 就带空格；Node 默认 HTTP 解析器直接 400 丢弃这类请求，
  // 客户端拿不到响应（表现为 [CMGR_HTTP] DECODE FAIL body= 空）。开 lenient 解析放行。
  const server = http.createServer({ insecureHTTPParser: true }, async (req, res) => {
    const reqPath = req.url || '/';
    if (req.headers.origin || req.headers['sec-fetch-site'] ||
        !/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(req.headers.host || '')) {
      res.writeHead(403);
      return res.end();
    }
    const parsedUrl = url.parse(reqPath, true);
    const q = parsedUrl.query || {};
    const action = q.action || '';

    // 客户端资源下载代理：?url=http://static.aoshitang.com/xxx.png → 回图片字节
    if (q.url && /^https?:\/\//i.test(String(q.url)) && /\.(png|jpg|jpeg)$/i.test(String(q.url))) {
      return serveRemoteImage(res, String(q.url));
    }

    // 特殊路由：服务器列表
    if (reqPath.includes('_server.txt')) {
      return sendJson(res, {
        yx: 'ast',
        root: [{
          id: 1, serverId: '1', serverName: '本地版',
          ip: '127.0.0.1', port: 8080, host: '127.0.0.1',
          status: 'smooth', statusValue: 2, onlineDate: '2020.01.01'
        }]
      });
    }

    // 特殊路由：版本检查
    if (reqPath.includes('checkUpdate') || reqPath.includes('clientVersionInfo')) {
      return sendJson(res, { state: 1, data: { clientVersion: 3, hasUpdate: false, forceUpdate: false } });
    }

    // gateway.action 无 action 参数
    if ((reqPath.includes('.action') || reqPath.includes('gateway')) && !action) {
      req.resume();
      return sendJson(res, { state: 1, data: { sessionId: 'local', accessToken: 'local' } });
    }

    // .txt 文件
    if (reqPath.includes('.txt') && !action) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('');
    }

    if (!action && reqPath.includes('/items/')) return serveRemoteImage(res);

    // 游戏 action 路由
    if (action) {
      const userIdRaw = q.userId || '1';
      const userId = String(userIdRaw);

      // 提取 param1..param10
      const params = [];
      for (let i = 1; i <= 10; i++) {
        if (q['param' + i] !== undefined) params[i - 1] = q['param' + i];
      }

      try {
        const result = await routeAction(action, params, userId, q);
        return sendJson(res, result);
      } catch (err) {
        return sendJson(res, { state: 0, data: {} });
      }
    }

    sendJson(res, { state: 1, data: {} });
  });

  // ---- 前置 TCP 代理解析修复 ----
  // 客户端 4 个端点带尾随空格（formation@getPrepareFormation / match@createPowerMatch 等），
  // 拼出来的请求行含空格，Node 的 HTTP 解析器会直接 400（insecureHTTPParser 也救不了）。
  // 这里在真正的 http.Server 前面挂一层 net 代理：读到头之后把请求目标里的空格转成 %20，
  // 再转发给内部端口。url.parse 会把 %20 解回空格，action 就和客户端一致了。
  // 内部端口用 0 让系统分配：以前写死 port+1，测试传 port=0 时内部端口变成 1（特权端口），
  // 前置代理连不上，HTTP 集成测试会整体挂住。
  let innerPort = 0;
  server.on('error', (e) => console.error('[HTTP] 内部网关错误:', e.message));

  const front = net.createServer((client) => {
    let buf = Buffer.alloc(0);
    let forwarded = false;
    const onData = (chunk) => {
      if (forwarded) return;
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > 262144) { client.destroy(); return; }
      const headEnd = buf.indexOf('\r\n\r\n');
      if (headEnd < 0) return;
      const head = buf.slice(0, headEnd).toString('latin1');
      const rest = buf.slice(headEnd);
      const lines = head.split('\r\n');
      const m = lines[0] && lines[0].match(/^(\S+) (.*) (HTTP\/\d\.\d)$/);
      if (m) {
        // 两处都要转义：
        //   1) 尾随空格端点（formation@getPrepareFormation / match@createPowerMatch…）→ %20；
        //   2) 中文参数（建档时 player@createPlayer&param1=战术大师）→ 逐字节 %XX。
        //      客户端 makeSender 不 encodeURIComponent，原始 UTF-8 字节直接进请求行，
        //      Node/llhttp 视为非法 URL 直接 400，handler 根本收不到（2026-10-30 实测）。
        //      head 用 latin1 读，这里每个字符就是一个字节，按字节转义即可。
        const target = m[2].replace(/[^\x21-\x7e]/g, (ch) => {
          const b = ch.charCodeAt(0) & 0xff;
          return '%' + (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
        });
        lines[0] = m[1] + ' ' + target + ' ' + m[3];
      }
      const newHead = Buffer.from(lines.join('\r\n'), 'latin1');
      forwarded = true;
      client.removeListener('data', onData);
      const up = net.connect(innerPort, '127.0.0.1', () => {
        up.write(Buffer.concat([newHead, rest]));
        client.pipe(up);
        up.pipe(client);
      });
      up.on('error', () => client.destroy());
      client.on('error', () => up.destroy());
    };
    client.on('data', onData);
    client.on('error', () => {});
  });
  front.on('error', (e) => console.error('[HTTP] 网关错误:', e.message));

  server.listen(0, '127.0.0.1', () => {
    innerPort = server.address().port;
    console.log('[HTTP] 内部网关监听端口 ' + innerPort);
    front.listen(port, host, () => {
      console.log('[HTTP] 网关监听端口 ' + front.address().port);
    });
  });

  // 关闭前置 net 代理时一并关掉内层 http server，否则测试进程会一直挂着不退出
  const _frontClose = front.close.bind(front);
  front.close = function (cb) {
    try { if (server.closeAllConnections) server.closeAllConnections(); server.close(); } catch (e) { /* ignore */ }
    return _frontClose(cb);
  };

  return front;
}

function sendJson(res, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(200, {
    'Content-Type': 'application/json',
  });
  res.end(body);
}

module.exports = { createHttpGateway };
