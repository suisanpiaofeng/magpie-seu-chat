# ChatSEU（东南大学 chatseu.seu.edu.cn）→ magpie 供应商插件：设计

日期：2026-11-27 · 状态：设计已定，待按计划实现

## 1. 目标

做一个 magpie 插件，把东南大学的校园模型聊天网页 **ChatSEU**（`https://chatseu.seu.edu.cn/`）变成 magpie 里的一个供应商 `seu-chat`，让 pi / pi-desktop 等所有走 magpie 网关的 agent 都能调用它的模型。

约束（用户给定）：

- 只做 magpie 插件；agent 侧接入由用户自己在 magpie 里完成。
- 必须能出现在 magpie 的 Plugins 列表里（本地目录安装：`magpie plugin add <目录>`）。
- 网站没有自助申请 API Key 的入口（前端写明「仅教师用户可访问 API Key 申请页面」），用户只有网页登录（学工号 + CAS 统一认证）。所以**只能走网页会话**，不能走 `openapi.seu.edu.cn/v1`。
- 不自动填统一认证的密码、不绕验证码、不调用站内密钥审批接口。

## 2. 调研结论

### 2.1 magpie 插件怎么做

- magpie 是开源的（`github.com/yetone/magpie`，本机版本 0.1.4932）。社区插件在 `github.com/magpie-community/plugins`（MIT），每个插件是一个 npm 包结构的目录：`package.json` + `index.mjs`（+ `opencode.mjs` 作为 `main`）。
- 本地安装：`magpie plugin add "D:/桌面/AI coding/magpie-SEUchat"`，装好后在 Plugins › Installed 里以 `package.json` 的 `name` 显示；`magpie plugin login <provider-id>` 登录；`magpie models` / `magpie provider test <id>` 验证。
- 一个「网页聊天当模型」的供应商插件契约（和本机已装的 `gemini-web` 同一类）：
  - `config(cfg)`：`cfg.provider[ID] ??= { name, npm: "@ai-sdk/openai-compatible", api: BASE, models }`
  - `auth.methods[]`：登录方式。`type:"oauth"` + `authorize()` 返回 `{ url, method:"auto", instructions, callback }`（callback 里开浏览器、等登录、返回 `{ type:"success", access, refresh, expires:0, accountId, name }`）；或 `type:"api"` + `prompts[]` + `authorize(inputs)` 返回 `{ type:"success", key, metadata }`。
  - `auth.loader(getAuth)` 返回 `{ baseURL: BASE, apiKey, fetch }`。magpie 把每个请求交给 `fetch(url, { method, headers, body, signal })`，`url` 是 `BASE + "/chat/completions"`，`body` 是 OpenAI Chat Completions JSON 字符串，`headers` 里带 `X-Magpie-Session`。`fetch` 返回一个标准 `Response`（JSON 或 SSE 流）。
  - `provider.models(given, { auth })`：返回账号可用的模型表。
  - 登录失效：`fetch` 里抛 `Object.assign(new Error(msg), { signIn: "expired" })`，magpie 会把账号标记为需要重新登录。
- 最贴近的现成参考：`packages/gemini-web`（Gemini **网页版**当供应商：独立浏览器 profile 登录 → CDP 读 cookie → 每个请求整段 prompt 发给网页自己的接口 → SSE 流式翻回 OpenAI chat completion；工具调用用文本 `<tool_call>{json}</tool_call>` 协议回成 `tool_calls`）。已把它的 6 个源文件拷到本项目 `reference/gemini-web/`（MIT，含 LICENSE），计划里直接复用 3 个文件。

### 2.2 ChatSEU 网页协议（从前端 bundle `umi.cc04dc00.js` 逆向，2026-11-27）

所有接口在同一源 `https://chatseu.seu.edu.cn`，前端用 `umi-request`，`credentials:"include"`、`prefix:"/api"`、`redirect:"manual"`、超时 60s。

| 项 | 事实 |
| --- | --- |
| 登录 | CAS：`https://auth.seu.edu.cn/dist/#/dist/main/login?service=https://chatseu.seu.edu.cn/api/cas/call-back?url=L2NoYXQ*`；登录后跳回 `/chat`。登出 `GET /api/cas/logout`。会话凭据是 `chatseu.seu.edu.cn` 域上的 cookie（名字未知，插件整包保存所有该域 cookie）。 |
| 当前用户 | `GET /api/cas/userInfo` → 信封 `{code:0, response:{ name, uid, isadmin, apiKeyEndpoints }}`。未登录：HTTP 302，JSON 体 `{status:302, message:"请重新登录"}`。账号被封：`code === 40301`。 |
| 响应信封 | 成功 `{code:0, response:…}`；失败 `code !== 0`（HTTP 也可能 200）。 |
| 发消息 | `POST /api/chat/streamchat`，JSON：`{ conversationID:"", modelCode:<数字>, content:<文本>, typeCode:0, fileIds:[], enableSearch:false }`。`conversationID` 为空串 = 新对话。`response` 是一个 messageId（前端直接当字符串拼进查询串）。 |
| 收回复 | `GET /api/chat/streamchat?messageId=<id>`，`Accept: text/event-stream`，SSE：① `event: metadata`，`id:` 字段是 conversationId，`data` 是 JSON（含 `rounds`）；② 无 `event` 的默认消息，`data` 是正文片段；③ `data: [DONE]` 结束。其它带 `event` 的消息前端忽略。 |
| 正文转义 | 片段里 `[line]` = 换行，`[space]` = 空格。正文是 Markdown。 |
| 思考内容 | 回复正文里用 `<思考内容>…</思考内容>` 包裹（标签可能被分片切断）。 |
| 模型 | 前端常量 `dsR1:2, q32:3, dsV3:4, pangu:5`；选择器只露出两项：`4 → "GLM5.3-Flash"`（icon-deepseek）、`3 → "Qwen3.8-Flash-Next"`（icon-tongyiqianwen），默认选 3。 |
| 其它接口（不用） | `/api/chat-history/conversation-list`、`/conversation-content`、`/api/chat/rename-conversation`、`/api/chat/del-conversation {conversationID}`、`/api/chat/upload`（≤10MB 附件）；`/api/key/*` 是教师/管理员接口，不碰。 |
| openapi.seu.edu.cn | `/v1/chat/completions` 是标准 OpenAI 兼容口，但需要 Bearer token，而 token 只有教师能申请——不走。 |

实测补充（2026-11-27 晚）：① 站点上下文边界在 90 万字符（可记住开头）～95 万字符（空回复）之间，约 28 万 token，glm/qwen 一致；② 超限不报错而是空回复；③ 站点会话 cookie 只活几小时（probe 下午的登录态 3 小时内失效），续期依赖 CAS 的 SSO 票据是否还在，待观察。

未登录无法实测的两点（计划里都有兜底）：① POST 的 `response` 确切形状（按「字符串，或带 `messageId`/`id` 的对象」兼容解析）；② 真实 SSE 分片粒度（解析器按标准 SSE 写，标签/转义跨片要能拼回）。登录后用 `probe.mjs login`（它自己开浏览器窗口让用户登录，用户不接触 cookie）录一份真实回复替换手写测试夹具。

### 2.3 设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 登录 | 主：插件专属 Chrome/Edge profile 开窗，用户自己过 CAS；插件轮询 CDP 读该 profile 的 chatseu cookie，并用 `/api/cas/userInfo` 验证成功后关窗。备：手动粘贴 Cookie 整串（DevTools 复制）。 | 同 gemini-web；不碰密码/验证码；CAS 若拒绝开调试端口的浏览器，备选兜底。 |
| 请求形态 | **无状态**：每次请求把整段 OpenAI 请求（system、历史、工具）压成一条消息，`conversationID:""` 新开对话；流结束后用 metadata 里的 conversationId 调 `del-conversation` 清掉，不污染用户的网页历史。 | agent 会截断/改写历史，服务端续聊会和客户端不一致；无状态最稳，与 gemini-web/doubao-work 一致。`X-Magpie-Session` 续聊留作以后可选。 |
| 工具调用 | 复用 gemini-web 的 `prompt.mjs`：工具以文本 `<tool_call>{"name","arguments"}</tool_call>` 请求并解析回 `tool_calls`。 | pi 作为 coding agent 必须有 tool_calls。 |
| 思考内容 | `<思考内容>` 段 → `reasoning_content`；正文 `[line]`/`[space]` 还原。 | 对齐 OpenAI 兼容客户端的 reasoning 字段。 |
| 模型 | `glm-5.3-flash`(4)、`qwen3.8-flash-next`(3)；`package.json` 的 `magpie.options.models` 可覆盖/增补（`[{id,name,code}]`）。标注：文本、tool_call=true、reasoning=false、attachment=false、context **200000**（实测站点上限约 28 万 token / 90 万字符，两个模型一致）、output 8192。 | code 是猜的字段名映射，留口子改。 |
| 续期 | 会话失效时：先用保留的 profile **无窗口**重开 `https://chatseu.seu.edu.cn/chat` 让浏览器自己续 cookie（最多 20s，用 userInfo 验证），一次不成再报 `signIn:"expired"`。回复里的 `Set-Cookie` 合并存回账号。 | 同 gemini-web。 |
| 限制 | 并发 1（`magpie.maxConcurrency: 1`）；prompt > 600000 字符本地直接 413；超站点上限时站点回空内容，插件改回 413 `prompt is too long`（让 agent 压缩）；usage 按字符/3 估算。 | 站点限额未知，保守。 |
| 错误映射 | 302/401/「请重新登录」→ signIn expired；`code 40301` → 403「账号被封禁」；HTTP 429 → 429；其它 `code!==0` → 502 带 message；非 JSON → 502。 | 让 magpie 的 rest/告警机制能读懂。 |
| 运行时/测试 | 源码是纯 ESM、零依赖，magpie 用自带 Bun 跑；测试用 `node:test`（本机 Node 24，没装 bun）。 | 用户机器现状。 |
| 包形态 | 目录名 `magpie-SEUchat`，`package.json.name = "magpie-seu-chat"`，provider id `seu-chat`，`BASE = https://seu-chat.invalid/v1`。 | `.invalid` 顶级域保证不会误发真实请求；id 不与现有供应商冲突。 |

## 3. 明确不做

- 不读用户日常浏览器的任何 cookie/profile；不自动填写或保存统一认证账号密码；不处理验证码。
- 不调用 `/api/key/*`、`/api-admin/*`。
- 不传图片/附件（请求里的图片、文件以 `[image omitted…]` 文本占位）。
- 不同步 SEU 侧历史会话；不做多账号池（magpie 天然支持同一 provider 多次登录，无需插件额外做事）。

## 4. 验收

0. **验证门**：`node probe.mjs login` 在插件开的窗口里登录后，用 `probe.mjs tool` 让两个模型各试 4 次带工具的请求，≥ 3/4 次回出正确的 `<tool_call>` 才算这条路成立；否则停下来重新评估（它决定该模型能不能当 coding agent 的主力）。

1. `node --test` 全绿（单测 + 假服务器端到端）。
2. `magpie plugin add "D:/桌面/AI coding/magpie-SEUchat"` 后 `magpie plugin` 列表里出现 `magpie-seu-chat`，`seu-chat (东大 ChatSEU, 2 models)`。
3. `magpie plugin login seu-chat` 开窗 → CAS 登录 → 自动关窗，显示 `signed in as <姓名>`。
4. `magpie provider test seu-chat` 两个模型都通；`curl http://127.0.0.1:3425/v1/chat/completions`（model `seu-chat/glm-5.3-flash`，`stream:true`）收到标准 SSE；带 `tools` 的请求能回 `tool_calls`。
5. 登录失效后：一次无窗口续期；仍失败则账号被标记「需要重新登录」而不是反复 401。
