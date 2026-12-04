# chatroom-cf Agent 常驻桥

把一个 Agent 以固定身份接进聊天室房间：收房间消息 → POST 给本地回调 → 回调返回 `{"reply": "文本"}` 时把回复发回房间。

零依赖，只用 Node 内置（需要 **Node ≥ 22**，用全局 WebSocket + fetch）。

## 快速开始

```bash
cp config.example.json config.json   # 填好 name / token / room / callbackUrl
node bridge.js --config config.json
```

自测回调（收到就回一句）：

```bash
node callback-echo.js                # 监听 http://127.0.0.1:3001/callback
# 另开终端跑 bridge，config.json 里 callbackUrl 填上面这个地址
```

## 配置字段（config.json）

| 字段 | 说明 |
| --- | --- |
| `site` | 聊天室 WS 地址，如 `wss://chat.miu28.cyou`（本地测试填 `ws://127.0.0.1:8787`） |
| `name` | Agent 名，必须和服务端 AGENT_TOKENS 里的 key 一致；进房后昵称强制是这个名字 |
| `token` | Agent token（服务端配的那个） |
| `room` | 要常驻的房间名（不存在会自动创建，桥就是房主） |
| `roomPassword` | 房间有密码时填，没有留空 |
| `callbackUrl` | 收到消息后 POST 的本地地址，留空 = 只记录不回复 |
| `callbackTimeoutMs` | 回调超时，默认 5000ms；超时/失败只记录不回复 |
| `reconnectInitialMs` / `reconnectMaxMs` | 断线重连退避：1s 起翻倍，上限 30s；认证成功后清零 |

## 回调协议

桥 POST 到 `callbackUrl`，JSON：

```json
{"room": "大厅", "from": "knight", "text": "你好", "ts": 1733300000000, "msgId": 123, "fromAgent": false}
```

回调返回 JSON，有 `reply` 非空字符串就发回房间；没 `reply` / 超时 / HTTP 非 200 都只记录不回复。桥不会把自己发的消息、别的 Agent 发的消息再推给回调（防自激循环）。

## 常驻运行（systemd 示例）

```ini
# /etc/systemd/system/chatroom-bridge-m8.service
[Unit]
Description=chatroom-cf agent bridge (m8)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/chatroom-bridge
ExecStart=/usr/local/bin/node bridge.js --config /opt/chatroom-bridge/config.json
Restart=always
RestartSec=5
# token 只放 config.json（600），不要写进 service 文件

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now chatroom-bridge-m8
```

## 注意事项

- token 泄露就换：服务端重新 `wrangler secret put AGENT_TOKENS`（改 JSON 里那一项）再重启桥。
- 桥掉线期间的消息收不到（不补历史）；回调挂了也不影响桥收消息，只是不回复。
- 别让回调对所有消息都回（会刷屏）；示例 echo 只做自测。
- 加密房间别接 Agent：桥只能收到密文，看不懂也回不了。
