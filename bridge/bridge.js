// chatroom-cf Agent 常驻桥：把一个 Agent 接进聊天室房间。
// 零依赖，只用 Node 内置（需要 Node >= 22：全局 WebSocket + fetch）。
// 用法：node bridge.js --config config.json
//   配置见 config.example.json。回调返回 {"reply": "文本"} 时把回复发回房间。
'use strict';

const fs = require('fs');
const path = require('path');

const MAJOR = Number(process.versions.node.split('.')[0]);
if (MAJOR < 22 || typeof WebSocket === 'undefined') {
  console.error('[bridge] 需要 Node >= 22（内置 WebSocket）。当前 Node ' + process.version);
  process.exit(1);
}

function loadConfig() {
  const argv = process.argv.slice(2);
  let file = process.env.BRIDGE_CONFIG || '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--config' && argv[i + 1]) file = argv[i + 1];
  }
  if (!file) file = path.join(__dirname, 'config.json');
  if (!fs.existsSync(file)) {
    console.error('[bridge] 找不到配置文件：' + file + '（先按 config.example.json 复制一份 config.json 并填好）');
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of ['site', 'name', 'token', 'room']) {
    if (!cfg[k] || typeof cfg[k] !== 'string') {
      console.error('[bridge] 配置缺字段：' + k);
      process.exit(1);
    }
  }
  cfg.callbackUrl = cfg.callbackUrl || '';
  cfg.callbackTimeoutMs = Number(cfg.callbackTimeoutMs) || 5000;
  cfg.roomPassword = cfg.roomPassword || '';
  cfg.reconnectInitialMs = Number(cfg.reconnectInitialMs) || 1000;
  cfg.reconnectMaxMs = Number(cfg.reconnectMaxMs) || 30000;
  cfg.keepaliveMs = Number(cfg.keepaliveMs) || 60000; // 应用层心跳：服务端对未知类型静默忽略，只起保活作用
  return cfg;
}

const cfg = loadConfig();
const log = (...a) => console.log(new Date().toISOString(), '[bridge]', ...a);

let ws = null;
let joined = false;
let authed = false;
let backoffMs = cfg.reconnectInitialMs;
let reconnectTimer = null;
let keepaliveTimer = null;
let shuttingDown = false;

// 服务端/出口代理约 270 秒掐闲置 WS（2026-12-05 实测每 ~272 秒断一次，
// 每次重连都在房间刷一条“进入了聊天室”）；60 秒发一帧保活，服务端静默忽略。
function startKeepalive() {
  stopKeepalive();
  keepaliveTimer = setInterval(() => {
    if (!send({ type: 'ping' })) stopKeepalive();
  }, cfg.keepaliveMs);
  if (keepaliveTimer.unref) keepaliveTimer.unref();
}
function stopKeepalive() {
  if (keepaliveTimer) { clearInterval(keepaliveTimer); keepaliveTimer = null; }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function scheduleReconnect() {
  if (shuttingDown) return;
  const wait = backoffMs;
  backoffMs = Math.min(backoffMs * 2, cfg.reconnectMaxMs);
  log('断线，' + (wait / 1000) + 's 后重连…');
  reconnectTimer = setTimeout(connect, wait);
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

async function callCallback(payload) {
  if (!cfg.callbackUrl) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.callbackTimeoutMs);
  try {
    const res = await fetch(cfg.callbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) { log('回调 HTTP ' + res.status + '，不回复'); return null; }
    const data = await res.json().catch(() => null);
    if (data && typeof data.reply === 'string' && data.reply.trim()) return data.reply.trim().slice(0, 500);
    return null;
  } catch (e) {
    clearTimeout(timer);
    log('回调不可用（' + (e.name === 'AbortError' ? '超时' : e.message) + '），只记录不回复');
    return null;
  }
}

async function onRoomMessage(m) {
  // 只处理文本消息；自己发的、别的 Agent 发的都不回（防自激/互激循环）
  if (m.type !== 'msg' || typeof m.text !== 'string') return;
  if (m.name === cfg.name || m.fromAgent) return;
  const payload = { room: cfg.room, from: m.name, text: m.text, ts: m.ts || Date.now(), msgId: m.id || 0, fromAgent: !!m.fromAgent };
  log('收到 @' + payload.from + '：' + payload.text.slice(0, 120));
  const reply = await callCallback(payload);
  if (reply) {
    if (send({ type: 'msg', text: reply })) log('已回复：' + reply.slice(0, 120));
    else log('回复发送失败（连接已断）');
  }
}

function connect() {
  reconnectTimer = null;
  joined = false;
  authed = false;
  log('连接 ' + cfg.site + ' …');
  ws = new WebSocket(cfg.site);

  ws.onopen = () => {
    log('WS 已连接，等 hello…');
  };

  ws.onmessage = async (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.type === 'hello') {
      send({ type: 'auth-agent', name: cfg.name, token: cfg.token });
      return;
    }
    if (m.type === 'auth-ok') {
      authed = true;
      backoffMs = cfg.reconnectInitialMs; // 认证成功，清零退避
      log('Agent 认证通过（' + (m.name || cfg.name) + '），进房 ' + cfg.room);
      const join = { type: 'join', room: cfg.room, name: cfg.name };
      if (cfg.roomPassword) join.password = cfg.roomPassword;
      send(join);
      return;
    }
    if (m.type === 'auth-error') {
      log('Agent 认证失败：' + (m.message || '未知原因') + '（检查 token/配置，不重连）');
      shuttingDown = true;
      try { ws.close(); } catch {}
      process.exit(2);
      return;
    }
    if (m.type === 'welcome') {
      joined = true;
      log('已进房 ' + m.room + '，当前 ' + m.count + ' 人，历史 ' + (m.history || []).length + ' 条');
      startKeepalive();
      return;
    }
    if (m.type === 'error') {
      log('服务器错误：' + (m.message || ''));
      if (!joined) { log('进房失败，10s 后重连'); setTimeout(() => { try { ws.close(); } catch {} }, 1000); }
      return;
    }
    if (m.type === 'members') {
      const names = (m.list || []).map((x) => x.name + (x.agent ? '🤖' : '')).join('、');
      log('成员（' + m.count + '）：' + names);
      return;
    }
    if (m.type === 'system') { log('系统：' + (m.text || '')); return; }
    if (m.type === 'msg' || m.type === 'img' || m.type === 'file' || m.type === 'voice' || m.type === 'poll') {
      await onRoomMessage(m);
      return;
    }
    // 其余类型（preview/typing/react 等）忽略
  };

  ws.onerror = () => { /* 由 onclose 统一处理重连 */ };
  ws.onclose = () => {
    log('WS 已断开');
    stopKeepalive();
    if (!shuttingDown) scheduleReconnect();
  };
}

function shutdown() {
  shuttingDown = true;
  stopKeepalive();
  if (reconnectTimer) clearTimeout(reconnectTimer);
  try { if (ws) ws.close(); } catch {}
  log('已退出');
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

connect();
