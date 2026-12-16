# task-019 测试报告：guest-chat-platform OAuth 登录 + 聊天 API，onenav 聊天应用

日期：2026-12-16　uuid：`1c9dacc3-a9e4-4651-b57f-190896ba0ba0`

## 1. 自动化结果

| 位置 | 命令 | 结果 |
| --- | --- | --- |
| `guest-chat-platform` | `npm run test:api`（`tsx --test src/api/oauth/oauth.test.ts`） | **6/6 通过** |
| `guest-chat-platform` | `npx tsc --noEmit -p tsconfig.app.json` | oauth 新文件 **0 错误**；全仓基线原本就红（77 条，全在 `src/services/**`、`src/api/{index,middleware}`，与本次改动无关，未修） |
| `guest-chat-platform` | `npx tsc --noEmit -p tsconfig.api.json` | 同上，红全是 `rootDir`/`import.meta` 的历史问题 |
| `onenav` | `npx tsc -b` | 通过（0 错误） |
| `onenav` | `npm test` | **31 文件 / 326 例全绿**（task-018 结束时是 30/315，本次 +1 文件 +11 例） |
| `onenav` | `npm run lint` | 通过 |
| `onenav` | `npm run build` | 通过；`dist/apps/chat/index.html` 767 B，`dist/assets/app-chat-*.js` **16.9 KB**（目标 <30KB） |

单测覆盖：JWT 签名/篡改/过期、PKCE RFC 7636 附录 B 向量、授权码只存 hash、游标往返与坏值、
消息投影（sender 映射 + kind）、配置校验（缺 secret / 过短直接抛）。适配器侧 11 例：
授权链接参数、state 不符拒绝、成功换 token + `/me`、401 自动 refresh 一次、refresh 失败 → `AUTH_REQUIRED`、
访客用 `visitor_id + invite_code` 换 token 且无 refresh_token、`sendText` 只发 `content`、游标分页拼接。

## 2. 真实进程冒烟（假 Supabase 地址，只验路由与包络）

```
GET  /.well-known/oauth-authorization-server  → 200 + 发现文档（端点/scope/grant 齐全）
GET  /oauth/authorize?...code_challenge_method=S256 → 200 + 登录表单 HTML
GET  /api/v1/me（无 token）                    → 401
POST /oauth/token（假库）                      → 400 UNKNOWN_CLIENT（读不到 oauth_clients，符合预期）
```

进程已停止，日志文件已删除，未留下监听端口。

## 3. 待人工/待真库验证（不在本次单测范围）

1. 迁移执行后 `oauth_clients.redirect_uris` 改成真实站点，再走一次完整授权码流程。
2. 两个浏览器分别以「账号」和「访客（同一邀请码、不同 visitorId）」进同一房间，验证互相收发。
3. 同一 visitorId 反复换 token，确认 `chat_participants` 不新增行（绑定在 `oauth_visitors`）。
4. 401 → refresh → 旧 refresh_token 重放，确认被撤销、回 401。
5. `/oauth/token` 每分钟第 11 次是否 429 + `Retry-After`。
6. OneNav 侧：手机端输入邀请码进房、发消息、切后台再回前台能自动补齐消息。
