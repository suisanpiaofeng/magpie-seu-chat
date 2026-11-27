# ChatSEU magpie 供应商插件 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 做一个零依赖的 magpie 插件 `magpie-seu-chat`，把东南大学 ChatSEU 网页（`chatseu.seu.edu.cn`）变成供应商 `seu-chat`，对 magpie 网关提供 OpenAI Chat Completions（SSE + tool_calls + reasoning_content）。

**Architecture:** 与社区插件 `gemini-web` 同构：登录时在插件专属浏览器 profile 里由用户过 CAS，插件经 CDP 读回 cookie 并用 `/api/cas/userInfo` 验证；每个请求把整段 OpenAI 请求压成一条消息 `POST /api/chat/streamchat`（新对话），读 `GET /api/chat/streamchat?messageId=` 的 SSE，边读边翻成 OpenAI chunk；结束后删掉该对话。`prompt.mjs` / `openai.mjs` / `opencode.mjs` 直接从 `reference/gemini-web/`（MIT）复用。

**验证门（Gate）:** Task 4 用真实模型验证它是否服从 `<tool_call>` 文本协议。Task 4 不通过就停下来向用户报告，不要继续 Task 5–6。全程不需要用户接触 cookie：登录都由插件开窗口完成。

**Tech Stack:** 纯 ESM `.mjs`，无依赖；运行时是 magpie 自带的 Bun；测试用 Node 内置 `node:test`（本机 Node 24）。

**Spec:** `docs/superpowers/specs/2026-11-27-seu-chat-plugin-design.md`（协议事实表在 §2.2，设计决策在 §2.3，验收在 §4）。执行前先读它。

## Global Constraints

- 项目根：`D:/桌面/AI coding/magpie-SEUchat/`。所有新文件都在根目录下，测试夹具放 `testdata/`。`reference/` 和 `docs/` 只读，不改。
- 包名 `magpie-seu-chat`；provider id `seu-chat`；`BASE = "https://seu-chat.invalid/v1"`；`ORIGIN = "https://chatseu.seu.edu.cn"`。
- 零 npm 依赖；只用 `node:*` 内置模块和全局 `fetch` / `WebSocket` / `Response` / `ReadableStream`。
- 每个源文件顶部一段注释说明它做什么（照 `reference/gemini-web/*.mjs` 的风格）；错误信息面向用户、用中文。
- 不读日常浏览器的 profile/cookie；不保存、不代填统一认证账号密码；不处理验证码；不请求 `/api/key/*`、`/api-admin/*`、`openapi.seu.edu.cn`。
- 模型固定标注：`tool_call: true, reasoning: false, attachment: false, modalities: {input:["text"], output:["text"]}, limit: {context:128000, output:8192}`；`package.json` 的 `magpie.maxConcurrency` 为 `1`。
- 测试命令一律 `node --test`（在项目根执行），全部用 `node:test` 的 `test`/`describe`，不用 bun:test。
- 每个任务结束 `git commit`（根目录先 `git init`，见 Task 1）。
- 复用 `reference/gemini-web/` 的文件时保留其版权头注释，并只改本计划点名的地方。

## Review Focus

以下是最可能坑到真实用户、但没有任务单独覆盖的情形；每条都已挂到负责它的任务里作为测试：

1. SSE 分片正好把 `<思考内容>` / `</思考内容>` / `[line]` 切在中间 → 必须拼回且不把半个标签当正文输出（Task 1）。
2. 服务端用 HTTP 200 + `{code: 40301}` 表示封号、HTTP 302 + JSON 表示未登录 → 不能当成 502 一把梭，要让 magpie 正确标记账号（Task 2）。
3. `POST streamchat` 的 `response` 可能不是裸字符串 → messageId 解析失败要有明确中文报错，而不是 `messageId=undefined`（Task 2）。
4. 用户在登录窗口中途关掉浏览器 → `signIn` 必须在超时内返回 `null` 并给出「没有完成登录」的提示，不能挂死（Task 3）。
5. 回复中途客户端断开（abort）→ 要停掉上游请求，并且仍然尽力删除服务端那条对话（Task 1、Task 2）。

---

## 文件结构

| 文件 | 职责 |
| --- | --- |
| `package.json` | 包元数据；`main: "./opencode.mjs"`；`magpie: { maxConcurrency: 1, options: { models: [...] } }` |
| `sse.mjs` | 标准 SSE 读取器 + ChatSEU 正文拼装（`[line]`/`[space]` 还原、`<思考内容>` 分流） |
| `seu.mjs` | ChatSEU 网页接口客户端：常量、`SeuError`、模型表、cookie 工具、`SeuClient`（userInfo / ask / deleteConversation） |
| `browser.mjs` | 专属 profile 的 Chrome/Edge 启动、CDP 读 cookie、`signIn` / `renew` |
| `prompt.mjs` | 从 `reference/gemini-web/prompt.mjs` 原样复制：OpenAI 请求 → 一条消息；`<tool_call>` 文本 ↔ `tool_calls` |
| `openai.mjs` | 从 `reference/gemini-web/openai.mjs` 复制并改默认错误码：`Streamer` / `sse()` / `completion()` |
| `index.mjs` | 插件主体：`createPlugin()` → `config` / `provider.models` / `auth.methods` / `auth.loader` |
| `opencode.mjs` | 从 `reference/gemini-web/opencode.mjs` 原样复制（`main`，只导出 default） |
| `probe.mjs` | 手动脚本：`login` 自己开浏览器窗口登录并把登录态存在本机；`chat` 录一份真实回复，`tool` 验证模型是否按 `<tool_call>` 回工具调用（Task 4 的验证门）。用户不接触 cookie |
| `*.test.mjs` | 各模块测试；`testdata/` 夹具 |
| `README.md` | 安装、登录、限制、风险 |

---

### Task 1: SSE 读取与正文拼装（`sse.mjs`）

**Files:**
- Create: `package.json`, `sse.mjs`, `sse.test.mjs`, `.gitignore`, `testdata/think.sse`
- Reference: `reference/gemini-web/gemini.mjs`（只看它的 `read`/`Frames` 思路，不复制）

- [ ] **Step 1: 脚手架**

`package.json`：

```json
{
  "name": "magpie-seu-chat",
  "version": "0.1.0",
  "description": "东南大学 ChatSEU (chatseu.seu.edu.cn) 网页版作为 magpie / OpenCode 的模型供应商：独立浏览器窗口登录统一认证，每个请求一次流式调用",
  "type": "module",
  "main": "./opencode.mjs",
  "license": "MIT",
  "private": true,
  "engines": { "node": ">=22" },
  "scripts": { "check": "node --check sse.mjs && node --check seu.mjs && node --check browser.mjs && node --check index.mjs && node --check opencode.mjs", "test": "node --test", "probe": "node probe.mjs" },
  "files": ["index.mjs", "opencode.mjs", "sse.mjs", "seu.mjs", "browser.mjs", "prompt.mjs", "openai.mjs", "README.md"],
  "keywords": ["magpie", "magpie-plugin", "opencode-plugin", "opencode", "seu", "chatseu"],
  "magpie": {
    "maxConcurrency": 1,
    "options": { "models": [ { "id": "glm-5.3-flash", "name": "GLM5.3-Flash", "code": 4 }, { "id": "qwen3.8-flash-next", "name": "Qwen3.8-Flash-Next", "code": 3 } ] }
  }
}
```

`.gitignore`：`node_modules/`、`testdata/local/`。`git init` 并确认 `git config user.name` 有值。

- [ ] **Step 2: 写夹具 `testdata/think.sse`**（手写，模拟 §2.2 的协议；故意把标签和占位符切断）

```
event: metadata
id: conv-7f3a
data: {"rounds":1}

data: <思考内
data: 容>Let me think[line]hard</思考

data: 内容>Hello[line]world[space]again

event: heartbeat
data: ping

data: [DONE]
```

- [ ] **Step 3: 写失败的测试 `sse.test.mjs`**

接口（本任务 Produces）：

```js
export function decodeText(s)                 // "[line]"→"\n"，"[space]"→" "
export function splitThink(raw)               // 先 decodeText，再拆：以 "<思考内容>" 开头时，到 "</思考内容>"（或串尾）之间是 reasoning，其后是 text；否则 text = 全串, reasoning = ""
export function tagTail(s)                    // s 的最长后缀，满足它是 TAGS 里某个标签的「真前缀」；没有则 ""
export async function readSSE(res, onEvent, { signal } = {})   // res: Response；对每个事件调 onEvent({event, id, data})，返回 false 即停止并取消流；读完 resolve；signal 中止时 reader.cancel() 并以 signal.reason（AbortError）reject
export class Assembler {                      // push 返回新增的 {reasoning?, content?}
  push(text)                                  // text: 一个 SSE 默认消息的 data
  flush()                                     // 结束时调用，放出被扣住的尾巴
  get text(); get reasoning()
}
```

`readSSE` 规则：按行切（`\n`，去掉 `\r`）；`data:` 多行用 `\n` 拼；`event:`/`id:` 记字段；空行派发；`:` 开头注释忽略；流结束时派发剩余；默认 `event` 为 `""`。

测试（每个一个 `test(...)`，断言写具体值）：

- `decodeText 把 [line] 和 [space] 还原` → `decodeText("a[line]b[space]c") === "a\nb c"`。
- `splitThink 分开思考与正文` → `splitThink("<思考内容>想[line]一想</思考内容>答案")` 等于 `{ reasoning: "想\n一想", text: "答案" }`；`splitThink("没有标签")` → `{ reasoning: "", text: "没有标签" }`；`splitThink("<思考内容>还没结束")` → reasoning 是全部、text 空。
- `tagTail 找出可能是半个标签的尾巴` → `tagTail("abc<思考") === "<思考"`、`tagTail("abc[li") === "[li"`、`tagTail("abc") === ""`、`tagTail("abc</思考内容>") === ""`（完整标签不是前缀）。`TAGS = ["<思考内容>", "</思考内容>", "[line]", "[space]"]`，从 `sse.mjs` 导出。
- `readSSE 读出 metadata、默认消息、注释，并在返回 false 时停下` → 用 `new Response(readFileSync("testdata/think.sse"))`，收集事件，断言依次为 `{event:"metadata", id:"conv-7f3a", data:'{"rounds":1}'}`、`{event:"", id:"", data:"<思考内"}`、`…"容>Let me think[line]hard</思考"`、`…"</内容>Hello[line]world[space]again"`、`{event:"heartbeat", data:"ping"}`、`{event:"", data:"[DONE]"}`。
- `Assembler 把跨片的思考标签拼回，分别放出 reasoning 和 content` → 依次 `push` think.sse 的 3 个默认消息 data（`[DONE]` 不进 Assembler）：第 1 次 push 返回 `{}`（`<思考内` 是 `<思考内容>` 的前缀，被扣住不放）；第 2 次返回 `{ reasoning: "Let me think\nhard" }`；第 3 次返回 `{ content: "Hello\nworld again" }`；全部 push + `flush()` 后 `reasoning === "Let me think\nhard"`、`text === "Hello\nworld again"`。
- `readSSE 在 signal 中止时取消流并以 AbortError 拒绝` → 用一个 `pull` 永不结束、`cancel()` 置标志的 `ReadableStream`；`const ctl = new AbortController()`，读开始后 `ctl.abort()` → `await rejects.name === "AbortError"`，且标志为 true。
- `Assembler 在串尾的半个标签由 flush 放出` → `push("abc[sp")` 返回 `{}`，`flush()` 返回 `{ content: "abc[sp" }`。
- `Assembler 没有思考标签时就是正文` → `push("你")`→`{content:"你"}`，`push("好")`→`{content:"好"}`。

- [ ] **Step 4: 运行确认失败**

Run: `node --test sse.test.mjs` — Expected: FAIL（`Cannot find module ./sse.mjs` 或函数未定义）。

- [ ] **Step 5: 实现 `sse.mjs`**

`Assembler` 的做法：保存未解码的累计串 `raw`。每次 `push(piece)`：`raw += piece`；`cur = decodeText(raw)`；`held = tagTail(cur)`；`shown = cur.slice(0, cur.length - held.length)`；`{reasoning, text} = splitThink(shown)`；分别与上次已放出的 `reasoning`/`text` 比较，只放出增长的后缀（如果新串不以旧串为前缀，本次不放）。`flush()` 对 `held` 做同样一次（此时 `held = ""`）。`readSSE` 直接读 `res.body.getReader()`，`onEvent` 返回 `false` 时 `reader.cancel()` 并返回；给了 `signal` 则在每次 `onEvent` 返回后检查 `signal.aborted`，为真（或 `signal` 的 `abort` 事件先到）就 `reader.cancel()` 并以 `signal.reason` reject（未给 reason 时是 `DOMException("Aborted", "AbortError")`）。

- [ ] **Step 6: 运行确认通过**

Run: `node --test sse.test.mjs` — Expected: 9 passed。

- [ ] **Step 7: Commit** `git add -A && git commit -m "feat: SSE reader and ChatSEU answer assembler"`

---

### Task 2: ChatSEU 接口客户端（`seu.mjs`）

**Files:**
- Create: `seu.mjs`, `seu.test.mjs`, `testdata/fakeseu.mjs`（假 ChatSEU 服务器，Task 2、Task 4、Task 5 复用）
- Modify: `package.json`（无需改，Task 1 已含）

**Interfaces:**
- Consumes: `readSSE`、`Assembler`、`decodeText`（Task 1）。
- Produces:

```js
export const ORIGIN = "https://chatseu.seu.edu.cn"
export const CHAT_URL = ORIGIN + "/chat"
export const LOGIN_URL = "https://auth.seu.edu.cn/dist/#/dist/main/login?service=" + encodeURIComponent(ORIGIN + "/api/cas/call-back?url=L2NoYXQ*")
export const MAX_PROMPT = 100_000
export const MODELS = { "glm-5.3-flash": { name: "GLM5.3-Flash", code: 4 }, "qwen3.8-flash-next": { name: "Qwen3.8-Flash-Next", code: 3 } }
export function modelsOf(options = {})      // options.models: [{id,name,code}]，合法行覆盖/追加到 MODELS 的副本；返回新对象
export class SeuError extends Error         // (message, { code = "seu_error", status = 502, signIn = false })，字段 this.code/status/signIn，name = "SeuError"
export const userAgent = (platform = process.platform) => string   // 同 reference/gemini-web/gemini.mjs 的 userAgent
export const cookieHeader = (cookies) => "a=1; b=2"
export function parseCookieHeader(str)      // "Cookie: a=1; b=2" 或 "a=1; b=2" → {a:"1", b:"2"}；无 "=" 的段丢弃
export function mergeSetCookie(cookies, res) // 把 res 的 set-cookie（可多行）里 name=value（第一个 ; 前）合并进 cookies 的副本；值为空或 "delete" 的键删除；无变化返回原对象
export class SeuClient {
  constructor({ cookies, fetchImpl = globalThis.fetch, onCookies, platform = process.platform })
  headers(extra = {})                        // { cookie, "user-agent", referer: CHAT_URL, origin: ORIGIN, accept: "application/json", ...extra }
  async userInfo({ signal } = {})            // → { name, uid, isadmin, apiKeyEndpoints }
  async ask(prompt, { modelCode, signal, onUpdate, onEvent } = {})   // → { text, reasoning, conversationId }
  async deleteConversation(conversationId, { signal } = {})
}
```

`ask` 的流程（§2.3 的无状态形态）：
1. `prompt.length > MAX_PROMPT` → `SeuError("请求太长（N 字符），ChatSEU 插件最多 100000。", { code: "context_length_exceeded", status: 413 })`；`modelCode` 不是整数 → `SeuError("没有这个模型。", { code: "model_not_found", status: 404 })`。
2. `POST ORIGIN + "/api/chat/streamchat"`，JSON 体 `{ conversationID: "", modelCode, content: prompt, typeCode: 0, fileIds: [], enableSearch: false }`，头 `headers({ "content-type": "application/json; charset=utf-8" })`，`redirect: "manual"`，`signal`。
3. `messageId = unwrap(res)`；若不是字符串，取 `messageId?.messageId ?? messageId?.id`；仍为空 → `SeuError("ChatSEU 没有返回 messageId。", { status: 502 })`。
4. `GET ORIGIN + "/api/chat/streamchat?messageId=" + encodeURIComponent(messageId)`，头 `headers({ accept: "text/event-stream" })`。`!res.ok` 或 `content-type` 不含 `event-stream` → 走 `unwrap` 让它抛出对应错误。
5. `readSSE(res, onEvent, { signal })`，中止由 Task 1 的 `readSSE` 负责。`onEvent(ev)`：先 `this` 侧透传给调用方的 `onEvent?.(ev)`；`ev.event === "metadata"` → `conversationId ||= ev.id`，返回；其它有 `event` 的消息 → 忽略；`ev.data === "[DONE]"` → 返回 `false`；否则 `d = a.push(ev.data)`，`d.reasoning || d.content` 时 `onUpdate?.(d)`。流结束后 `onUpdate?.(a.flush())`。
6. `finally`：若已拿到 `conversationId`，用 `AbortSignal.timeout(5000)`（不带请求的 signal）调 `deleteConversation(conversationId)`，失败吞掉。

`unwrap(res)`（模块内函数，也从 `_internal` 导出）：状态 429 → `SeuError("ChatSEU 说请求太多（HTTP 429），过一会儿再试。", { code: "rate_limited", status: 429 })`；302/401 → `SeuError("ChatSEU 的登录已失效，请在 magpie 里重新登录。", { code: "seu_signed_out", status: 401, signIn: true })`；读文本，非 JSON → `SeuError("ChatSEU 回复 HTTP ${status}：${text.slice(0,200)}", { status: 502 })`；`code === 40301` → `SeuError("ChatSEU 账号已被封禁，无法继续使用。", { code: "seu_blocked", status: 403 })`；`code === 401` → 同未登录；`code !== 0` → `SeuError("ChatSEU：" + (json.message ?? json.msg ?? json.error ?? "code " + json.code), { status: 502 })`；否则返回 `json.response`。每个响应出来后 `this.cookies = onCookies?.(mergeSetCookie(this.cookies, res)) ?? this.cookies`。

- [ ] **Step 1: 写 `testdata/fakeseu.mjs` 和失败的测试 `seu.test.mjs`**

`testdata/fakeseu.mjs` 导出 `fakeSeu(opts)`：返回 `{ fetch, calls }`，`calls` 记录 `{ path, query, headers, body }`。opts 里每个应答（`user`/`post`/`stream`/`del`）可以是：信封对象（→ 200 JSON）、`{ status, body }`、`Response`、或返回这些的函数（`post` 的函数收到第几次调用 n）。缺省按路径应答：`/api/cas/userInfo` → `opts.user ?? { code: 0, response: { name: "张三", uid: "21321xxxx", isadmin: false, apiKeyEndpoints: false } }`（可被 `opts.user` 换成 `{ status: 302, body: {...} }` 之类）；`POST /api/chat/streamchat` → `opts.post?.(n)`（n 是第几次）或 `{ code: 0, response: "m-1" }`；`GET /api/chat/streamchat` → `Response(readFileSync("testdata/think.sse"), { headers: { "content-type": "text/event-stream" } })`，可被 `opts.stream` 覆盖；`POST /api/chat/del-conversation` → `{ code: 0, response: true }`。

测试：

- `modelsOf：内置表，options.models 覆盖并追加` → `modelsOf()` 等于 `MODELS`；`modelsOf({ models: [{ id: "x", name: "X", code: 9 }] }).x.code === 9` 且 `.["glm-5.3-flash"]` 仍在；`modelsOf({ models: [{ id: "bad" }] })` 无 `bad`。
- `cookieHeader / parseCookieHeader / mergeSetCookie` → 三组具体断言：`cookieHeader({a:"1",b:"2"}) === "a=1; b=2"`；`parseCookieHeader("Cookie: a=1; b=2; junk")` 等于 `{a:"1",b:"2"}`；`mergeSetCookie({a:"1"}, new Response("", { headers: [["set-cookie","b=2; Path=/"], ["set-cookie","a=; Max-Age=0"]] }))` 等于 `{b:"2"}`。
- `userInfo 读回姓名和学号` → 返回值等于 fake 的 response；`calls[0].headers.cookie` 含 `a=1`，`calls[0].headers.referer === CHAT_URL`。
- `ask：新对话、整段 prompt、modelCode，读完后删除对话` → `client.ask("你好", { modelCode: 4 })` 返回 `{ text: "Hello\nworld again", reasoning: "Let me think\nhard", conversationId: "conv-7f3a" }`；`JSON.parse(calls[1].body)` 等于 `{ conversationID: "", modelCode: 4, content: "你好", typeCode: 0, fileIds: [], enableSearch: false }`；`calls[2].query.get("messageId") === "m-1"`、`calls[2].headers.accept === "text/event-stream"`；`calls[3].path === "/api/chat/del-conversation"` 且 body 为 `{"conversationID":"conv-7f3a"}`。
- `ask：onUpdate 的增量拼起来等于最终结果` → 收集所有 `onUpdate` 的 `content`/`reasoning`，`join("")` 分别等于 `text`/`reasoning`。
- `ask：messageId 是对象也能用；没有 messageId 报中文错` → `post` 返回 `{ code: 0, response: { messageId: "m-2" } }` → 查询串 `m-2`；返回 `{ code: 0, response: null }` → `rejects.toMatchObject({ message: "ChatSEU 没有返回 messageId。" })`。
- `ask：超过 MAX_PROMPT 直接 413，不发请求` → `client.ask("x".repeat(MAX_PROMPT + 1), { modelCode: 4 })` rejects `{ code: "context_length_exceeded", status: 413 }`，`calls.length === 0`。
- `未登录：302 是 signIn expired` → `post` 返回 `new Response(JSON.stringify({ status: 302, message: "请重新登录" }), { status: 302 })` → rejects `{ signIn: true, status: 401 }`。
- `封号：200 + code 40301 是 403` → rejects `{ code: "seu_blocked", status: 403 }`。
- `业务失败：code≠0 带 message 的 502` → `{ code: 500, message: "模型繁忙" }` → rejects `{ status: 502, message: "ChatSEU：模型繁忙" }`。
- `429` → rejects `{ code: "rate_limited", status: 429 }`。
- `回复里的 Set-Cookie 存回账号` → stream 响应带 `set-cookie: JSESSIONID=abc; Path=/` → `onCookies` 最后一次收到 `{ ...原cookies, JSESSIONID: "abc" }`，且下一次请求的 `cookie` 头含 `JSESSIONID=abc`。
- `中途 abort：上游被取消，对话仍被删除` → `stream` 换成发 metadata + 两个默认消息后挂起（`pull` 不返回，`cancel()` 置 `cancelled = true`）的流；`onUpdate` 第二次调用时 `ctl.abort()`；断言 `ask` rejects `name === "AbortError"`、`cancelled === true`，且 `calls` 里有 `/api/chat/del-conversation`。

- [ ] **Step 2: 运行确认失败**

Run: `node --test seu.test.mjs` — Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `seu.mjs`**（按上面 Interfaces 与流程；`headers()` 在 `cookies` 为空对象时不带 `cookie` 键）

- [ ] **Step 4: 运行确认通过**

Run: `node --test` — Expected: Task 1 + Task 2 全部 passed。

- [ ] **Step 5: Commit** `git commit -am "feat: ChatSEU web client (userInfo, ask, delete conversation)"`

---

### Task 3: 浏览器登录（`browser.mjs`）

**Files:**
- Create: `browser.mjs`, `browser.test.mjs`
- Reference: `reference/gemini-web/browser.mjs`（复制后改，保留头注释并补一句「改自 magpie-community/plugins 的 gemini-web」）

**Interfaces:**
- Consumes: `LOGIN_URL`、`CHAT_URL`（Task 2）。
- Produces:

```js
export function profileRoot(env = process.env, platform = process.platform)
  // env.SEU_CHAT_PROFILE；win32: join(env.LOCALAPPDATA || env.APPDATA || tmpdir(), "magpie", "seu-chat-browser")；否则 join(env.XDG_CONFIG_HOME || join(env.HOME || tmpdir(), ".config"), "magpie", "seu-chat-browser")
export function findBrowser(platform = process.platform, env = process.env)   // env.SEU_CHAT_BROWSER 优先；候选同 gemini-web（Chrome 优先于 Edge）
export function browserArgs(profile, port, url, { headless = false } = {})    // 与 gemini-web 完全相同的参数表
export function seuCookies(list)   // CDP Storage.getCookies 的 cookies → {name: value}，只留 domain（去前导点）=== "chatseu.seu.edu.cn"，任意 path
export async function open(profile, url, { headless = false, browser = findBrowser() } = {})
  // → { get exited(), cookies(), close() }；cookies() = seuCookies((await cdp(port, "Storage.getCookies")).cookies)
export async function signIn(profile, { verify, timeout = 5 * 60_000, poll = 1000, settle = 2500, opener = open } = {})
  // verify(cookies) → Promise(userInfo)>；返回 cookies（已验证并 settle 后再读一次）或 null（窗口被关 / 超时 / verify 一直失败）
export async function renew(profile, { verify, timeout = 20_000, poll = 700, opener = open } = {})
  // profile 不存在 → null；无窗口打开 CHAT_URL，verify 通过即返回 cookies；超时 null
```

`cdp()`、`freePort()`、`waitExit()`、`sleep()` 从 gemini-web 原样保留（模块内私有不导出）。

- [ ] **Step 1: 写失败的测试 `browser.test.mjs`**（全部通过注入 `opener`/`env`/`platform`，不启动真浏览器）

`fakeOpener(script)` 返回 `{ opener: async () => handle, opened: [...] }`，`handle = { exited: false, cookies: async () => script.cookies.shift() ?? {}, close: async () => { closed = true } }`。

- `browserArgs：专属 profile、回环 DevTools、续期时无头` → 与 gemini-web 同名测试同款断言（`--user-data-dir=<profile>`、`--remote-debugging-port=<port>`、`--remote-debugging-address=127.0.0.1`、非 headless 有 `--new-window`、headless 有 `--headless=new`、最后一个是 url）。
- `profileRoot：Windows 在 LOCALAPPDATA，其它在 ~/.config，可用 SEU_CHAT_PROFILE 覆盖` → 三组断言。
- `findBrowser：SEU_CHAT_BROWSER 优先，否则第一个存在的候选` → 用临时目录造假 `chrome.exe` 文件。
- `seuCookies 只留 chatseu.seu.edu.cn 的 cookie，任意 path，去掉前导点` → 输入 mix（`.chatseu.seu.edu.cn`、`auth.seu.edu.cn`、`chatseu.seu.edu.cn` path `/api`），只留前两个属于 chatseu 的。
- `signIn：验证通过后等 settle 再读一次，关窗，返回 cookies` → `verify` 对含 `SESSION` 的 cookies 返回 `{uid:"1"}`；断言返回最后一次读到的 cookies、`opened.length === 1`、`handle.closed === true`。
- `signIn：窗口被用户关掉就返回 null 并关窗` → 第二次 `cookies()` 前把 `handle.exited = true` → 返回 `null`。
- `signIn：超时返回 null` → `timeout: 50, poll: 10`，verify 永远失败 → `null`。
- `renew：profile 不存在返回 null，存在时无头打开并验证` → `profile` 指向不存在路径 → `null` 且 `opened.length === 0`；临时目录 + 成功脚本 → 返回 cookies 且 `opener` 收到 `{ headless: true }`。

- [ ] **Step 2: 运行确认失败**

Run: `node --test browser.test.mjs` — Expected: FAIL。

- [ ] **Step 3: 实现 `browser.mjs`**（复制 `reference/gemini-web/browser.mjs`，替换常量/环境变量名/cookie 过滤，把 `hasSession` 换成「`Object.keys(c).length > 0 && await verify(c)` 捕获异常为 false」）

- [ ] **Step 4: 运行确认通过**

Run: `node --test` — Expected: 全部 passed。

- [ ] **Step 5: Commit** `git commit -am "feat: browser sign-in and renewal through a private profile"`

---

### Task 4: 验证门——用真实模型试工具调用（`probe.mjs`，需用户在弹出的窗口里登录一次）

**Files:**
- Create: `probe.mjs`, `probe.test.mjs`
- Copy: `prompt.mjs`（从 `reference/gemini-web/prompt.mjs` 原样复制到根目录，复制工作从原计划的后面提前到这里）
- Generate: `testdata/real.sse`、`testdata/tool-<modelId>.sse`（录制物，脱敏后提交）；`testdata/local/session.json`（本机登录态，不提交）

**Interfaces:**
- Consumes: `SeuClient`、`parseCookieHeader`、`MODELS`、`modelsOf`（Task 2）；`signIn`、`profileRoot`（Task 3）；`flatten` / `parse`（`prompt.mjs`）。
- Produces:

```js
export function toolProbeBody(modelId)   // 一份最小 OpenAI Chat 请求体：model 为 modelId；messages = [system "You are a helpful assistant that uses tools.", user "北京现在天气怎么样？请用工具查。"]；tools = [一个 function get_weather，parameters { city: string }，required ["city"]]
export function eventsToSSE(events)      // 把 onEvent 收到的事件按原样写回 SSE 文本（event:/id:/data: 行 + 空行）
export const SESSION_FILE = "testdata/local/session.json"   // { cookies, profile, who }；testdata/local/ 已在 .gitignore
```

CLI：`node probe.mjs login`、`node probe.mjs models`、`node probe.mjs chat "<问题>" [modelId]`（默认 `glm-5.3-flash`）、`node probe.mjs tool [modelId]`。`login`：`profile = join(profileRoot(), "probe")`，`cookies = await signIn(profile, { verify })`，为 `null` 时打印「没有在窗口里完成登录」并 `exit(1)`，否则 `who = await verify(cookies)`，把 `{ cookies, profile, who }` 写到 `SESSION_FILE`。其它命令读 `SESSION_FILE`，不存在就打印「先运行 node probe.mjs login」并 `exit(1)`；登录失效（`seu_signed_out`）就提示重新 `login`。用户全程不需要看或复制 cookie。每次运行：先打 `userInfo`（`name`/`uid` 中间用 `***` 遮住，写到 `testdata/userinfo.json`）；`chat` 把 SSE 事件写到 `testdata/real.sse`，`tool` 写到 `testdata/tool-<modelId>.sse`；结束时打印 `conversationId`、`text` 前 200 字、`reasoning` 长度；`tool` 模式再打印 `parse(text).calls`。任何 `SeuError` 把 `code/status/message` 打到 stderr，`process.exit(1)`。

- [ ] **Step 1: 复制 `prompt.mjs`**（`cp reference/gemini-web/prompt.mjs .`，`node --check prompt.mjs`）

- [ ] **Step 2: 写失败的测试 `probe.test.mjs`**（用 `testdata/fakeseu.mjs`）

- `toolProbeBody 带一个 get_weather 工具` → `body.tools[0].function.name === "get_weather"`，`flatten(body)` 含 `"## get_weather"` 与 `"北京现在天气怎么样"`。
- `eventsToSSE 还原出能被 readSSE 读回的事件` → 喂 `["<思考内容>想</思考内容>用工具<tool_call>{\"name\":\"get_weather\",\"arguments\":{\"city\":\"北京\"}}</tool_call>"]` 这一条默认消息，写出的文本经 `readSSE(new Response(text))` 读回同样一条事件；`parse(...)` 得到 `calls[0].function.name === "get_weather"`、`arguments` 为 `{"city":"北京"}`。

- [ ] **Step 3: 运行确认失败** — Run: `node --test probe.test.mjs` — Expected: FAIL。

- [ ] **Step 4: 实现 `probe.mjs`**（约 100 行；`tool` 模式流程：`body = toolProbeBody(modelId)` → `prompt = flatten(body)` → `client.ask(prompt, { modelCode, onEvent: ev => events.push(ev) })` → 写 `tool-<modelId>.sse` → `parse(result.text, () => "call_1")`）

- [ ] **Step 5: 运行确认通过** — Run: `node --test` — Expected: 全部 passed。

- [ ] **Step 6: Commit** `git commit -am "feat: probe script for real ChatSEU replies and tool-call check"`

- [ ] **Step 7: 用户配合，跑真实验证**

Run（用户只需在弹出的窗口里像平时一样用学工号登录统一认证；窗口会自动关闭）：

```powershell
node probe.mjs login; node probe.mjs models; node probe.mjs chat "用一句话介绍东南大学" glm-5.3-flash; node probe.mjs tool glm-5.3-flash; node probe.mjs tool qwen3.8-flash-next
```

Expected：
- `login` 打开一个 Chrome/Edge 窗口，登录后自动关闭并提示「已登录为 张***」；`models` 打印 userInfo（姓名/学号被遮住）；
- `chat` 打印一段通顺回答，`testdata/real.sse` 生成，正文没有残留的 `[line]`、`[space]`、`<思考内容>`；
- `tool` 每个模型连跑 4 次，每次 `calls` 是一个 `get_weather` 且 `arguments.city` 为 `北京`。

判定（Gate）：
- 两个模型各自 **≥ 3/4** 次给出正确调用 → 通过，进 Task 5。
- 某个模型 < 3/4 → 在报告里贴出失败那次的原始 `tool-<modelId>.sse`，标明该模型不适合做 agent 主力，继续 Task 5，但在 README（Task 6）里写明。
- 两个模型都 < 3/4 → **停止**，把录制的 SSE 交给用户再定方向（spec §2.3 的无状态 + 文本工具协议不成立）。

校准：若 `login` 的窗口里 CAS 拒绝登录（页面提示浏览器不安全之类）→ 记下来，Task 5 的「粘贴 Cookie」登录方式对不会复制 cookie 的用户也不可用，届时在报告里说明；若报 `seu_signed_out` → 重新 `node probe.mjs login`；若报「没有返回 messageId」→ 打印 `unwrap` 的返回值，按实际形状修 Task 2 第 3 步并补测试；若 `real.sse` 的事件名/结构与 spec §2.2 不同 → 修 Task 1/2 并把差异记进 spec。

- [ ] **Step 8: 加测试 `真实录制的回复能完整解析`（`seu.test.mjs`）** → `testdata/real.sse` 不存在时 `t.skip()`；存在时喂给 fake 的 `GET streamchat`，断言 `ask` 的 `text` 非空、不含 `[line]`/`[space]`/`<思考内容>`。Run: `node --test` — Expected: passed（非 skipped）。Commit。

---

### Task 5: 插件主体（`index.mjs` + 复用的两个文件）

**Files:**
- Create: `index.mjs`, `index.test.mjs`, `opencode.mjs`（复制 `reference/gemini-web/opencode.mjs` 原样）、`openai.mjs`（复制 `reference/gemini-web/openai.mjs`，仅把两处 `"gemini_error"` 改成 `"seu_error"`）；`prompt.mjs` 已在 Task 4 复制

**Interfaces:**
- Consumes: Task 1–4 全部导出；`prompt.mjs` 的 `flatten(body)`、`parse(text, newId)`、`heldFrom`；`openai.mjs` 的 `sse({ id, model, ask, signal, promptTokens, newId })`、`completion({ id, model, final, promptTokens, newId })`。
- Produces:

```js
export const ID = "seu-chat"
export const BASE = "https://seu-chat.invalid/v1"
export function cookiesOf(auth)   // auth.type oauth → JSON.parse(auth.access).cookies；type api → JSON.parse(auth.key).cookies；失败 null
export function createPlugin({ client, fetchImpl = globalThis.fetch, newId, browser = { signIn, renew, profileRoot }, options = {} } = {})
export default async function SeuChatProvider(input, options)   // → createPlugin({ client: input?.client, options })
export const _internal = { createPlugin, models, BASE, ID, SeuError }
```

`createPlugin()` 返回的 hooks（与 gemini-web 同形，差异如下）：
- `config(cfg)`：`cfg.provider[ID] ??= { name: "东大 ChatSEU", npm: "@ai-sdk/openai-compatible", api: BASE }`；`cfg.provider[ID].models = { ...models(modelsOf(options)), ...(cfg.provider[ID].models ?? {}) }`。`models(table)` 把 `{name, code}` 行变成 Global Constraints 里那套标注。
- `provider: { id: ID, async models() { return models(modelsOf(options)) } }`。
- `auth.provider = ID`，`methods`：
  1. `{ type: "oauth", label: "在单独的浏览器窗口登录东南大学统一认证", authorize: async () => ({ url: "", method: "auto", instructions: "将打开一个单独的 Chrome/Edge 窗口（插件专用配置，不影响你平时的浏览器）。请在其中用学工号完成统一认证，登录成功后窗口会自动关闭。", callback }) }`。`callback`：`profile = join(browser.profileRoot(), randomBytes(6).toString("hex"))`；`cookies = await browser.signIn(profile, { verify })`；`signIn` 抛错 → `{ type: "failed", error: "打开浏览器失败：" + msg }`；`null` → `{ type: "failed", error: "五分钟内没有在窗口里完成东南大学登录，请再试一次。" }`；然后 `who = await verify(cookies)` 失败 → `{ type: "failed", error: "ChatSEU 没有把这个窗口当成已登录，请再试一次。" }`；成功 → `{ type: "success", access: JSON.stringify({ cookies }), refresh: profile, expires: 0, accountId: who.uid, name: who.name }`。
  2. `{ type: "api", label: "粘贴浏览器里的 Cookie（登录窗口不可用时）", prompts: [{ type: "password", key: "cookie", message: "Cookie", placeholder: "在 chatseu.seu.edu.cn 页面的任意请求头里复制整行 Cookie", validate: v => v && v.trim() ? undefined : "Cookie required" }], authorize: async (inputs) => {…} }`：`cookies = parseCookieHeader(String(inputs?.cookie ?? ""))`，空 → failed「Cookie 里没有 chatseu.seu.edu.cn 的会话」；`who = await verify(cookies)` 失败 → failed「这个 Cookie 未登录或已过期」；成功 → `{ type: "success", key: JSON.stringify({ cookies }), metadata: { accountId: who.uid, name: who.name } }`。
- `verify = (cookies) => new SeuClient({ cookies, fetchImpl }).userInfo({ signal: AbortSignal.timeout(15000) })`。
- `loader: async (getAuth) => ({ baseURL: BASE, apiKey: ID, fetch })`，`fetch` 与 gemini-web 相同：只接 `POST …/chat/completions`，否则 `json(404, "ChatSEU 只提供 chat/completions。", "not_found")`；`model = String(body.model ?? "").replace(/^seu-chat\//, "")`，表里没有 → `json(404, "没有模型 ${model}。ChatSEU 有：…", "model_not_found")`；`prompt = flatten(body)`；`stream` → `sse(...)`，否则 `Response.json(completion(...))`；`ask: (onUpdate, sig) => s.ask(prompt, { code, signal: sig, onUpdate })`。
- 账号 → 客户端的映射 `sessionFor(auth)`：key 为 `auth.accountId`；`new SeuClient({ cookies, fetchImpl, renew, onCookies })`，其中 `renew = cookies && auth.refresh ? () => browser.renew(auth.refresh, { verify }) : null`；`onCookies(c)` → `client.auth.set({ path: { id: ID }, body: { ...原 auth 字段, access: JSON.stringify({ cookies: c }) } })`（api 类型的账号写回 `key` 而不是 `access`），并记 `s.writtenAccess` 避免重建。
- `SeuClient.ask` 的重试：给 `SeuClient` 加一个可选的 `renew` 依赖——在 `index.mjs` 里包一层 `askWithRenew(s, prompt, opts)`：捕获 `e.signIn && cookies && s.renew` → `const c = await s.renew(); if (c) { s.cookies = c; 重试一次 }`，否则 `throw Object.assign(new Error(e.message), { signIn: "expired" })`。这一层写在 `index.mjs`，不改 `seu.mjs`。
- `failed(e)`：`AbortError`/`TimeoutError` 原样抛；`e.signIn` → 抛带 `signIn: "expired"` 的 Error；否则 `json(e.status ?? 502, e.message, e.code ?? "seu_error")`。

- [ ] **Step 1: 复制两个文件**

`cp reference/gemini-web/{opencode.mjs,openai.mjs} .`，然后只改 `openai.mjs` 的 `"gemini_error"` → `"seu_error"`（两处）和头注释里的 Gemini 字样。`node --check` 三个文件。

- [ ] **Step 2: 写失败的测试 `index.test.mjs`**

`fakeSeu` 直接用 Task 2 的 `testdata/fakeseu.mjs`。`createPlugin` 时注入 `fetchImpl: fake.fetch`、`browser: { profileRoot: () => tmp, signIn: async () => COOKIES, renew: async () => null }`、`newId: () => "call_1"`。

测试：

- `config 注册供应商和两个文本模型，带 tool_call` → `cfg.provider["seu-chat"].name === "东大 ChatSEU"`，`.npm === "@ai-sdk/openai-compatible"`，`.api === BASE`，`models["glm-5.3-flash"]` 等于 `{ name:"GLM5.3-Flash", limit:{context:128000,output:8192}, tool_call:true, reasoning:false, attachment:false, modalities:{input:["text"],output:["text"]} }`。
- `provider.models 列出同样的表`。
- `fetch 只接 POST …/chat/completions` → GET 返回 404 JSON；别的 origin 也 404。
- `插件流式返回一个 chat completion` → 传 `loader.fetch(BASE + "/chat/completions", { method:"POST", headers:{}, body: JSON.stringify({ model:"seu-chat/glm-5.3-flash", messages:[{role:"user",content:"你好"}], stream:true }) })`；收集 SSE 文本，断言：第一块 `delta.role === "assistant"`；`content` 拼接为 `"Hello\nworld again"`；有一块 `delta.reasoning_content`；倒数第二块 `finish_reason === "stop"`；最后是 `data: [DONE]`；usage 块 `prompt_tokens > 0`。并断言 fake 收到的 `modelCode === 4`、`content` 含 `"[user]\n你好"`。
- `非流式返回整段 completion` → `choices[0].message.content === "Hello\nworld again"`，`message.reasoning_content` 存在，`finish_reason === "stop"`。
- `工具调用：<tool_call> 文本回成 tool_calls` → fake stream 的正文改为 `"<tool_call>{\"name\":\"read\",\"arguments\":{\"path\":\"a.txt\"}}</tool_call>"`（另建 `testdata/tool.sse`）；流式最后 `finish_reason === "tool_calls"` 且 `delta.tool_calls[0].function.name === "read"`；非流式 `message.tool_calls[0].id` 以 `call_` 开头。
- `qwen 模型发 code 3；options.models 可增补` → `createPlugin({ options: { models: [{ id:"x", name:"X", code:9 }] } })` 请求 `x` → fake 收到 `modelCode 9`。
- `没有的模型是 404`。
- `超过 MAX_PROMPT 的请求是 413，fake 没收到请求`。
- `登录失效：先用 profile 续期一次，再不行才标记账号` → fake 第一次 `POST streamchat` 回 302；`browser.renew` 返回新 cookies；断言响应成功且 `renew` 被调 1 次。第二个测试：`renew` 返回 `null` → `loader.fetch` rejects `signIn === "expired"`。
- `封号 40301 → 403 JSON`；`code≠0 → 502 JSON，message 以 "ChatSEU：" 开头`。
- `回复里的 Set-Cookie 写回账号` → `client.auth.set` 被调，`body.access` 解析后含新 cookie，`body.accountId` 保留。
- `两种登录方式` → `methods[0].type === "oauth"`，其 `authorize()` 返回 `method:"auto"`，`callback()` 返回 `{ type:"success", accountId:"21321xxxx", name:"张三" }` 且 `access` 可解析出 cookies；`methods[1].type === "api"`，`methods[1].authorize({ cookie:"Cookie: SESSION=zzz" })` → `{ type:"success", key: 包含 "zzz", metadata:{ accountId:"21321xxxx" } }`；空 cookie → `{ type:"failed" }`。
- `登录窗口没完成 → failed 带中文提示` → `browser.signIn` 返回 `null` → `{ type:"failed", error:/五分钟内没有/ }`。
- `包的默认导出是插件函数` → `(await import("./opencode.mjs")).default` 是 function，调用后 `hooks.auth.provider === "seu-chat"`。

- [ ] **Step 3: 运行确认失败**

Run: `node --test index.test.mjs` — Expected: FAIL。

- [ ] **Step 4: 实现 `index.mjs`**（以 `reference/gemini-web/index.mjs` 为底本逐段替换；`tokenFor`/模型列表读取那套不要，模型表是静态的）

- [ ] **Step 5: 运行确认通过**

Run: `npm run check && node --test` — Expected: 全部 passed。

- [ ] **Step 6: Commit** `git commit -am "feat: the seu-chat provider plugin"`

---

### Task 6: README 与在真实 magpie 里验收

**Files:**
- Create: `README.md`

- [ ] **Step 1: 写 `README.md`**（中文为主，照 `reference/gemini-web/README.md` 的结构）：这不是官方 API，是网页版；工作原理（登录 / 请求 / 续期 / 删除对话）；模型表与 `magpie.options.models` 覆盖方法（`magpie plugin options magpie-seu-chat '{"models":[...]}'`）；限制（文本、无图片、并发 1、10 万字符、usage 为估算）；登录的两种方式与 CAS 可能拒绝调试端口的说明；环境变量 `SEU_CHAT_BROWSER`、`SEU_CHAT_PROFILE`；安装与验收命令；「未做/风险」一节（协议逆向自 2026-11-27 的前端，站点改版会失效；不做的事列表同 spec §3）。

- [ ] **Step 2: 安装到本机 magpie（手动）**

Run（PowerShell）：
```powershell
cd "D:\桌面\AI coding\magpie-SEUchat"
D:\magpie\magpie.com plugin add "D:\桌面\AI coding\magpie-SEUchat"
D:\magpie\magpie.com plugin
```
Expected: 列表出现 `magpie-seu-chat@…  on` 与 `seu-chat (东大 ChatSEU, 2 models)  not signed in · magpie plugin login seu-chat`。

- [ ] **Step 3: 登录（手动）**

Run: `D:\magpie\magpie.com plugin login seu-chat` → 选「在单独的浏览器窗口登录…」→ 在弹出的窗口完成统一认证。Expected: 窗口自动关闭，`magpie plugin` 显示 `signed as <姓名>`。若 CAS 拒绝开调试端口的浏览器，改用第二种方式粘贴 Cookie，并在 README 的「未做/风险」里记一笔。

- [ ] **Step 4: 网关验证（手动）**

Run:
```powershell
D:\magpie\magpie.com provider test seu-chat
curl.exe -s -N http://127.0.0.1:3425/v1/chat/completions -H "Content-Type: application/json" -H "Authorization: Bearer magpie-seu-chat-test" -d '{\"model\":\"seu-chat/glm-5.3-flash\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"你好\"}]}'
```
Expected: test 两个模型都有延迟数字；curl 输出以 `data: [DONE]` 结尾的标准 chunk。再用带 `tools` 的请求（一个 `get_weather` 工具 + 「北京天气如何」）确认返回 `tool_calls`。最后登录 `https://chatseu.seu.edu.cn/chat` 确认历史里**没有**多出对话。

- [ ] **Step 5: 失效路径（手动）**

在网页上点「退出」，再发一次请求。Expected: 日志里先出现一次无窗口续期；若续期失败，`magpie plugin` 显示需要重新登录，而不是反复 401。

- [ ] **Step 6: Commit** `git commit -am "docs: README and acceptance notes"`

---

## 可选后续（不在本计划内）

- 想让插件出现在 Plugins › Discover 里：把目录推到 GitHub，按 `magpie-community/plugins` 的 `README.md › Write your own` 加进 `packages/<name>/` 与 `registry.json`，并补 `opencode2.mjs`（`reference/gemini-web/opencode2.mjs` 是同一份模板）与 `bun:test` 版测试，跑通其 `scripts/check.mjs` 后提 PR。
- 多轮续聊（`X-Magpie-Session` → `conversationID` 映射）以节省上下文；目前刻意不做，见 spec §2.3。
