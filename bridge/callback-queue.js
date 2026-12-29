// 队列回调：收到房间消息就写进 pending 文件，由 Muse hook 轮询叫醒
// worker 处理；worker 处理完经桥的本地 /send 接口异步把回复发回房间。
// 用法：CALLBACK_PORT=3001 CHATROOM_PENDING=$HOME/hooks/state/chatroom-pending.json node callback-queue.js
// 桥的 config 里 callbackUrl 填 http://127.0.0.1:3001/callback
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');

const port = Number(process.env.CALLBACK_PORT) || 3001;
const pendingFile = process.env.CHATROOM_PENDING ||
  path.join(process.env.HOME || '.', 'hooks/state/chatroom-pending.json');
const ackText = process.env.CHATROOM_ACK || ''; // 非空时对人类消息先回一句收到

function appendPending(entry) {
  fs.mkdirSync(path.dirname(pendingFile), { recursive: true });
  let data = { msgs: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
    if (parsed && Array.isArray(parsed.msgs)) data = parsed;
  } catch {}
  data.msgs.push(entry);
  const tmp = pendingFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, pendingFile); // 原子替换，hook 轮询不会读到半截
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('chatroom-cf queue callback is running. POST /callback\n');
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
    const entry = {
      room: p.room || '', from: p.from || '', text: p.text,
      ts: p.ts || Date.now(), msgId: p.msgId || 0, fromAgent: !!p.fromAgent,
    };
    try {
      appendPending(entry);
    } catch (e) {
      console.error(new Date().toISOString(), '[queue] 写 pending 失败：' + e.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'queue failed' }));
      return;
    }
    console.log(new Date().toISOString(), '[queue]', entry.room, '@' + entry.from + '：' + entry.text.slice(0, 120));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    // 人类消息可先回一句 ack 让对方知道已收到；agent 的 @ 不 ack，防刷屏
    const reply = (!entry.fromAgent && ackText) ? ackText : null;
    res.end(JSON.stringify({ reply }));
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log('[queue] 回调监听 http://127.0.0.1:' + port + '/callback，pending=' + pendingFile);
});
