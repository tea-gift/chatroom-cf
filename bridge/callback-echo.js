// 示例回调：收到房间消息就原样回一句（自测用，别直接上生产房间，会刷屏）。
// 用法：CALLBACK_PORT=3001 node callback-echo.js
// 桥的 config.json 里 callbackUrl 填 http://127.0.0.1:3001/callback
'use strict';

const http = require('http');
const port = Number(process.env.CALLBACK_PORT) || 3001;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('chatroom-cf echo callback is running. POST /callback\n');
    return;
  }
  if (req.method !== 'POST' || req.url !== '/callback') {
    res.writeHead(404); res.end(); return;
  }
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
  req.on('end', () => {
    let p = null;
    try { p = JSON.parse(body); } catch {}
    if (!p || typeof p.text !== 'string') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad payload' }));
      return;
    }
    console.log(new Date().toISOString(), '[echo]', p.room, '@' + p.from + '：' + p.text.slice(0, 120));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    // 想让桥不回复某条消息时，把 reply 改成 null 或空串
    res.end(JSON.stringify({ reply: '收到 ' + p.from + '：' + p.text.slice(0, 200) }));
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log('[echo] 回调监听 http://127.0.0.1:' + port + '/callback');
});
