# ChatSEU 插件「抗漂移 + 不挂死」加固 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 2026-11-28 真机暴露的三类问题根治：模型把工具调用写成各种漂移形状时泄漏成正文（今天两次）、请求没有总超时会无限挂住、token 估算与上下文声明不一致导致 agent 预算算错；并把两份源码副本收敛为一份。

**Architecture:** 改动集中在 `prompt.mjs`（解析器）与 `openai.mjs`（流式层），`seu.mjs` 加一层请求总超时，`index.mjs` 改 token 估算与声明值。解析器按上游 `trae` 包的原则重构：**有调用意图但读不出的块，不当正文发出去，而是报 502 让网关重试**（plugins#38）。两份副本（根目录 / `community/seu-chat/`）改为「根目录是源，`community/seu-chat/` 由脚本同步生成」，不再手改两份。

**Tech Stack:** 纯 ESM `.mjs`，零 npm 依赖；运行时 magpie 自带 Bun 1.4.5；测试用 `node:test`，node 24 与 bun 双跑都要绿。上游校验脚本 `scripts/check.mjs` 对 `opencode2.mjs` 做逐字节比对。

**Spec:** 本计划即 spec。所有取值在「事实基线」里写死，执行时不必重新调查。

---

## 事实基线（已实证，2026-11-28）

| 事实 | 证据 |
| --- | --- |
| 模型漂移形状共 6 种会泄漏成正文：行内（句尾直接跟 JSON）、```json 围栏、JSON 数组、尾逗号、名称大小写（`Read`）、工具名带前缀（`functions.bash`） | 本机 `parse()` 逐一复现，`calls=0`，全文留在 `text` |
| 今天两次真机泄漏都是「有调用意图、读不出」：第一次扁平参数（已修），第二次行内跟在中文句号后（未修） | 用户截图 12:45 / 12:53；magpie 日志 |
| 上游 `trae` 的原则：读不出或被截断的调用块**绝不**作为回答发出，回复以 502 结束让网关重试 | `packages/trae/README.md:249-253`（plugins#38） |
| 上游 `empty-reply` 中间件：「只有 reasoning 没有 text」对 Claude Code / Codex 会被当成完整回复，客户端直接停 | `packages/empty-reply/README.md` |
| `seu.mjs` 的 `ask()` 两步 HTTP（POST streamchat、GET SSE）**没有任何超时**，只有 `del-conversation` 有 5s | `seu.mjs:159-225` |
| `readSSE()` 没有空闲计时：站点中途停止发事件，流永远不结束 | `sse.mjs` 全文无 `setTimeout` |
| `promptTokens = Math.ceil(prompt.length / 3)`：中文 4000 字报 1334 token，低估 3 倍 | `index.mjs:289`；本机复现 |
| 声明 `context: 200000` tokens，但 `MAX_PROMPT = 850_000` 字符才拒：对中文是 4 倍多的空档 | `index.mjs:65`、`seu.mjs:16` |
| `models()` 里 `reasoning: false`，`magpieModels()` 里 `reasoning: true`，同一插件两张表说法相反 | `index.mjs:46` vs `index.mjs:73` |
| magpie 日志里 seu-chat 失败形态：307×6、499（agent 取消）×5、401×2，无一条 429 | `app.log` 2026-11-27/28 |
| 根目录与 `community/seu-chat/` 今天之前已分叉（850k cap、无窗续期移除只在根目录），靠手工同步 | `git diff` 2026-11-28 上午 |
| 站点 SSE 事件类型：`metadata`（带 `id`=conversationId）、无 event 的默认消息、`heartbeat`；`data: [DONE]` 结束 | `testdata/*.sse` |
| 浏览器登录：`signIn()` 轮询 cookie 直到 5 分钟超时；落在 aTrust 页面时 0 颗 chatseu cookie，用户要等满 5 分钟才看到失败 | `browser.mjs:165-194` |
| `package.json` 的 `version` 仍是 `0.1.0`，已含两次生产修复未 bump | `package.json` |

---

## Global Constraints

- 零 npm 依赖；只用 `node:*` 内置模块与全局 `fetch` / `WebSocket` / `ReadableStream`。
- 每个任务结束后：`cd "D:/桌面/AI coding/magpie-SEUchat" && bun test` 与 `node --test` 都必须 0 fail（bun 用 `%USERPROFILE%\.cache\magpie\bun\1.4.5\magpie-bun.exe`）。
- 所有测试命令前设 `HOME=$(mktemp -d)`（测试拒绝真实 home，防读到真实登录态）。
- 不碰 `community/seu-chat/opencode2.mjs`：它是上游 `scripts/opencode2.mjs` 的逐字节副本，由 Task 8 的同步脚本从上游取。
- 不改登录协议（`LOGIN_URL`、`CHAT_URL`、`/api/cas/*`、`/api/chat/*` 端点与请求体字段）。
- 错误码约定：`SeuError(code, status)`；`code` 用 `snake_case`，`status` 用 OpenAI 网关能透传的 HTTP 码（400/401/404/413/429/502/504）。
- 用户可见文案用中文，与现有文案风格一致（「ChatSEU …，请…」）。
- 每个任务一个 commit，message 用英文祈使句，正文写清「为什么」并引用本计划的 Task 编号。

## Review Focus

1. **流式已开始后读不出调用块**（例如流到一半模型写了 `{"name":"bash","arg` 然后断流）：期望不是 200 空流也不是把半截 JSON 当正文吐出，而是流里带 `error` 事件 → Task 3 的测试 `流式中途读不出调用：以 error 事件结束`。
2. **工具结果回合没有对应调用**（agent 发了孤儿 `tool` 消息）：期望 flatten 成 `[tool result]` 文本且不崩 → Task 1 的测试 `flatten：孤儿 tool 结果照常落成文本`。
3. **站点发 reasoning 后空 text**（Qwen 常见）：期望不当作完整回复 → Task 4 的测试 `只有 reasoning 没有 text → 502`。
4. **客户端在流式中途取消**（499）：期望立刻中止上游请求、尽力删对话、不抛到网关日志 → Task 5 的测试 `客户端取消：上游请求被中止且对话被删`。
5. **aTrust 307 发生在 SSE 流上**（第二步 GET）：期望与 POST 上一样报 `seu_atrust` → Task 2 的测试 `aTrust 307 在 SSE 步也报 seu_atrust`。

---

## 文件结构

```
magpie-SEUchat/
├── prompt.mjs            [改] Task 1, 3：解析器重构（liftCalls）
├── prompt.test.mjs       [改] Task 1, 3
├── openai.mjs            [改] Task 3, 4：Streamer.finish 返回 unlifted；sse 对 unlifted 发 error
├── seu.mjs               [改] Task 2, 5：请求总超时、空闲超时、SeuError 带 retryAfter
├── seu.test.mjs          [改] Task 2, 5
├── sse.mjs               [改] Task 5：readSSE 空闲超时
├── sse.test.mjs          [改] Task 5
├── index.mjs             [改] Task 4, 6：空回复判定、token 估算、声明值统一、reasoning 统一
├── index.test.mjs        [改] Task 4, 6
├── browser.mjs           [改] Task 7：登录窗口落在非 chatseu 域时提前失败
├── browser.test.mjs      [改] Task 7
├── scripts/sync-community.mjs  [新] Task 8：根目录 → community/seu-chat 同步
├── package.json          [改] Task 8：version 0.1.1 + scripts.sync
├── community/seu-chat/   [生成] Task 8 之后不再手改
├── README.md             [改] Task 9
└── testdata/
    ├── lift-cases.json   [新] Task 1：漂移形状夹具表（输入 → 期望）
    └── atrust307.html    [已有] Task 2 复用
```

---

### Task 1: 解析器重构 —— 六种漂移形状 + 孤儿 tool 结果

**Files:**
- Modify: `prompt.mjs:98-185`（`JSON_KEY`/`JSON_AT`/`jsonStarts`/`jsonEnd`/`jsonCalls`）、`prompt.mjs:53-95`（`flatten`）
- Create: `testdata/lift-cases.json`
- Test: `prompt.test.mjs`

**Interfaces:**
- Produces: `liftCalls(text, toolNames) → { rest: string, calls: Array<{name, arguments: string}>, unreadable: Array<{at: number, raw: string}> }` — `rest` 是去掉所有已抬升调用后的文本；`unreadable` 是**看起来像调用但读不出**的片段（位置与原文），供 Task 3 决定报错。
- Produces: `normalizeName(name, toolNames) → string | null` — 大小写/标点不敏感匹配，并剥掉 `functions.` / `tools.` 前缀；匹配不到返回 `null`。
- Changes: `parse(text, newId, toolNames)` 的返回值增加 `unreadable` 字段；`text`/`calls`/`raw` 语义不变。
- Consumes: 无（本任务是解析链的根）。

- [ ] **Step 1: 写夹具表 `testdata/lift-cases.json`**

一个 JSON 数组，每项 `{ "label": "...", "text": "...", "tools": ["bash","read","codemode"], "calls": [["bash", {"command":"ls"}]], "text_after": "..." }`。`calls` 是期望抬升出的调用（name + 解析后的 arguments 对象），`text_after` 是抬升后应剩下的正文（`""` 表示什么都不剩）。至少包含这 11 条，**原样照抄**：

```json
[
  { "label": "inline-after-sentence", "text": "先确认系统里有没有可用的 Python：{\"name\":\"codemode\",\"arguments\":{\"code\":\"x\"}}", "tools": ["bash","codemode"], "calls": [["codemode", {"code":"x"}]], "text_after": "先确认系统里有没有可用的 Python：" },
  { "label": "fenced-json", "text": "好的，我来查：\n```json\n{\"name\":\"bash\",\"arguments\":{\"command\":\"ls\"}}\n```", "tools": ["bash"], "calls": [["bash", {command:"ls"}]], "text_after": "好的，我来查：" },
  { "label": "fenced-xml", "text": "```xml\n<tool_call>{\"name\":\"bash\",\"arguments\":{\"command\":\"ls\"}}</tool_call>\n```", "tools": ["bash"], "calls": [["bash", {command:"ls"}]], "text_after": "" },
  { "label": "json-array", "text": "[{\"name\":\"bash\",\"arguments\":{\"command\":\"a\"}},{\"name\":\"read\",\"arguments\":{\"path\":\"x\"}}]", "tools": ["bash","read"], "calls": [["bash",{command:"a"}],["read",{path:"x"}]], "text_after": "" },
  { "label": "trailing-comma", "text": "{\"name\":\"bash\",\"arguments\":{\"command\":\"ls\",},}", "tools": ["bash"], "calls": [["bash",{command:"ls"}]], "text_after": "" },
  { "label": "case-drift", "text": "{\"name\":\"Read\",\"arguments\":{\"path\":\"x\"}}", "tools": ["bash","read"], "calls": [["read",{path:"x"}]], "text_after": "" },
  { "label": "namespaced", "text": "{\"name\":\"functions.bash\",\"arguments\":{\"command\":\"ls\"}}", "tools": ["bash"], "calls": [["bash",{command:"ls"}]], "text_after": "" },
  { "label": "flat-args", "text": "{\"name\":\"bash\",\"command\":\"ls -la\"}", "tools": ["bash"], "calls": [["bash",{command:"ls -la"}]], "text_after": "" },
  { "label": "bold-prefix", "text": "**调用工具**：{\"name\":\"bash\",\"arguments\":{\"command\":\"ls\"}}", "tools": ["bash"], "calls": [["bash",{command:"ls"}]], "text_after": "**调用工具**：" },
  { "label": "plain-json-answer", "text": "{\"name\":\"Alice\",\"score\":5}", "tools": ["bash"], "calls": [], "text_after": "{\"name\":\"Alice\",\"score\":5}" },
  { "label": "no-tools-declared", "text": "{\"name\":\"bash\",\"command\":\"ls\"}", "tools": [], "calls": [], "text_after": "{\"name\":\"bash\",\"command\":\"ls\"}" },
  { "label": "truncated-call", "text": "我来查：\n{\"name\":\"bash\",\"arguments\":{\"command\":\"ls -la ~/Des", "tools": ["bash"], "calls": [], "text_after": "我来查：", "unreadable": 1 }
]
```

注意 `fenced-json` 那条：**围栏里的调用也要抬升**（今天验证 ```json 围栏里的 `{"name"...}` 没被抬升，是因为 `inCode` 把它排除了）。只有「围栏里但 name 不是声明工具」的才留在正文。

- [ ] **Step 2: 写失败测试 `prompt.test.mjs`**

在文件末尾追加，用 `readFileSync(new URL("./testdata/lift-cases.json", import.meta.url))` 读表，循环每条：

```js
test("lift-cases 表：每条形状都抬升干净", () => {
  for (const c of CASES) {
    const r = parse(c.text, call_1, c.tools.length ? c.tools : null)
    assert.deepEqual(r.calls.map((x) => [x.function.name, JSON.parse(x.function.arguments)]), c.calls, c.label)
    assert.equal(r.text.trim(), c.text_after.trim(), c.label + " 剩余正文")
    assert.equal(r.unreadable.length, c.unreadable ?? 0, c.label + " unreadable 数")
  }
})
```

再追加两条 `flatten` 的测试：

```js
test("flatten：孤儿 tool 结果（没有对应调用）照常落成文本，不崩", () => {
  const p = flatten({ messages: [{ role: "user", content: "x" }, { role: "tool", tool_call_id: "nope", content: "42" }] })
  assert.ok(p.includes("[tool result]\n42"))
})
test("flatten：tool_choice 指定的工具名也按 normalizeName 匹配", () => {
  const body = { messages: [{ role: "user", content: "x" }], tools: [{ function: { name: "bash", parameters: { type: "object" } } }], tool_choice: { type: "function", function: { name: "Bash" } } }
  assert.ok(flatten(body).includes("You must call the tool bash now."))
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `HOME=$(mktemp -d) bun test prompt.test.mjs`
Expected: 新增的 3 条 FAIL（`unreadable` 为 `undefined`、`fenced-json` 剩余正文不等、`inline-after-sentence` calls 为空）。

- [ ] **Step 4: 实现 `normalizeName`**

在 `prompt.mjs` 的 `toolLine` 之后加：

```js
// normalizeName 把模型写的工具名对到客户端声明的那个上：大小写与
// 标点不敏感（Read → read），`functions.` / `tools.` 前缀剥掉；对不上
// 返回 null（没声明工具时一律 null）。
export function normalizeName(name, toolNames) {
  const n = String(name ?? "").trim().replace(/^(functions|tools)\./, "")
  if (!Array.isArray(toolNames) || !toolNames.length) return null
  const key = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "")
  const want = key(n)
  return toolNames.find((t) => key(t) === want) ?? null
}
```

把 `flatten()` 里 `choice()` 的那行 `if (name && names.includes(name))` 改成 `const only = normalizeName(name, names); if (only) return { must: true, only }`。

- [ ] **Step 5: 实现 `liftCalls`**

替换 `JSON_KEY` / `NAME_KEY` / `JSON_AT` / `jsonStarts` / `jsonCalls` 这五个定义（`jsonEnd` 与 `inCode` 保留）为：

```js
// liftCalls 在 text 里找出所有「像工具调用」的片段并抬升。像调用的
// 片段有三种形态：`<tool_call>…</tool_call>` 块、以 { 或 [ 开头且
// 第一个键是 name / tool_calls 的 JSON 对象或数组、围栏里的这两种。
// 读得出的进 calls，读不出但确有调用意图的进 unreadable（位置 +
// 原文），两者都从 rest 里去掉。toolNames 为空时只认 <tool_call>
// 块和 tool_calls 键（JSON-mode 的回答本身可能是 {"name":…}）。
export function liftCalls(text, toolNames = null) { … }
```

实现要点（签名与测试已定，下面是算法决策）：
1. 先扫 `<tool_call>` 块：逻辑沿用现有 `parse()` 的 while 循环，但把 `parseCall` 返回 null 的情况记入 `unreadable`（而不是留在 `rest`）。`parseCall` 内部的 name 匹配改走 `normalizeName`。
2. 再扫 JSON：候选起点是每个 `{` 或 `[`，条件是（a）它前面的非空白字符是 `:` `>` `\n` 或行首，**或**它独占一行；（b）后面第一个键是 `"name"` 或 `"tool_calls"`，或是 `[{"name"`。用 `jsonEnd` 找结尾；`jsonEnd < 0` 时（流未完 / 截断）若 toolNames 非空就记 unreadable。
3. 对每个候选：先试 `JSON.parse`；失败再试去掉尾逗号 `,,\s*([}\]])` → `$1` 后 `JSON.parse`；再失败记 unreadable。成功后 `name` 走 `normalizeName`，对不上则**不抬升也不记 unreadable**（留在 `rest`，这是 JSON-mode 回答或用户数据）。
4. 围栏：候选起点前最近的 ``` 不成对时也允许（即 `inCode` 不再排除），但围栏里读出的 name 必须能 `normalizeName`，否则整块留在 `rest`。抬升后空围栏 ```` ```json\n``` ```` 从 `rest` 删掉。
5. `flat-args`（无 `arguments` 键）沿用 Task 前已有的逻辑，搬进 `liftCalls`。
6. `rest` 的拼法：按候选位置从后往前 `splice`，保持现有 `parse()` 的做法。

把 `parse()` 改成调用 `liftCalls`，返回 `{ text, calls, raw, unreadable }`。`heldFrom()` 改为用 `liftCalls` 的「候选起点」判断（不解析，只找位置），保证流式时 `{"name"` 和 `[{"name"` 的行首都被扣住；围栏起始行 ```` ```json ```` 后紧跟 `{"name"` 时也扣住。

- [ ] **Step 6: 跑测试确认通过**

Run: `HOME=$(mktemp -d) bun test && HOME=$(mktemp -d) node --test`
Expected: 全部 PASS（含属性测试「流式拼接 == 一次性解析」——它用的 `parse` 返回值多了字段不影响 deepEqual `calls` 与 `text`）。

- [ ] **Step 7: 把今天真机的两条泄漏原文加进属性测试的 `replies` 池**

`prompt.test.mjs` 的「流式拼接 == 一次性解析」测试里，`replies` 数组追加两条，`text` 用截图原文（去掉用户路径里的中文文件名也无妨，保留形状即可）：
- `tools: ["powershell"]`, `text: '{"name":"powershell","command":"[Environment]::GetFolderPath(\'Desktop\'); Test-Path \'C:\\Users\\x\\Desktop\\a.md\'"}'`
- `tools: ["codemode","powershell"]`, `text: '先确认系统里有没有可用的 Python：{"name":"codemode","arguments":{"code":"const r = await tools.powershell({command: \'x\'})"}}'`

Run: `HOME=$(mktemp -d) bun test prompt.test.mjs` → PASS。

- [ ] **Step 8: Commit**

```bash
git add prompt.mjs prompt.test.mjs testdata/lift-cases.json
git commit -m "fix: lift six more drifted tool-call shapes; record unreadable ones instead of leaking them as text

Inline-after-sentence, fenced json, json array, trailing comma, case
drift and namespaced names all leaked as prose on 2026-11-28 (two
seen live). liftCalls now reports what looked like a call but could
not be read, so the stream layer can end with an error (as trae does,
plugins#38) rather than hand the agent JSON as text. Refs plan Task 1."
```

---

### Task 2: 请求总超时 + 307 在 SSE 步的识别

**Files:**
- Modify: `seu.mjs:104-135`（`unwrap`）、`seu.mjs:159-225`（`ask`）
- Test: `seu.test.mjs`

**Interfaces:**
- Produces: `SeuClient` 构造选项新增 `timeouts = { connect: 30_000, stream: 600_000 }`（毫秒）：`connect` 是「发出请求到收到响应头」的上限，`stream` 是「从 SSE 第一个事件到最后一个事件」的总上限。
- Produces: `SeuError` 新增可选字段 `retryAfter`（秒，整数或 undefined）：429 时填 `60`；超时时填 `0`。
- Consumes: Task 5 的 `readSSE(res, onEvent, { signal, idleMs })`（本任务先不接 idle，Task 5 再接）。

- [ ] **Step 1: 写失败测试 `seu.test.mjs`**

```js
test("aTrust 307 在 SSE 步也报 seu_atrust", async () => {
  // fakeSeu 的 streamOf() 把流的状态码写死为 200，所以这一步绕开它：
  // 自己写一个 fetchImpl，POST 回 messageId，GET 回 307 + aTrust 页面
  const page = readFileSync(new URL("./testdata/atrust307.html", import.meta.url), "utf8")
  const fetchImpl = async (url) =>
    String(url).includes("messageId=")
      ? new Response(page, { status: 307 })
      : new Response(JSON.stringify({ code: 0, response: "m1" }), { status: 200, headers: { "content-type": "application/json" } })
  const client = new SeuClient({ cookies: COOKIES, fetchImpl })
  await assert.rejects(client.ask("你好", { modelCode: 4 }), (e) => { assert.equal(e.code, "seu_atrust"); return true })
})

test("响应头迟迟不来：connect 超时后抛 seu_timeout（504），不是无限等", async () => {
  const slow = (url, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason)))
  const client = new SeuClient({ cookies: COOKIES, fetchImpl: slow, timeouts: { connect: 80, stream: 1000 } })
  const t0 = Date.now()
  await assert.rejects(client.ask("你好", { modelCode: 4 }), (e) => {
    assert.equal(e.code, "seu_timeout"); assert.equal(e.status, 504); assert.equal(e.retryAfter, 0); return true
  })
  assert.ok(Date.now() - t0 < 1000)
})

test("SSE 流中途停止发事件：stream 总超时后抛 seu_timeout", async () => {
  // 一个只发 metadata 然后永远不结束、也不再发事件的流（自己写 fetchImpl，
  // fakeSeu 的流夹具是固定文本）
  const stalled = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("event: metadata\nid: c1\ndata: {}\n\n")) } })
  const fetchImpl = async (url) =>
    String(url).includes("messageId=")
      ? new Response(stalled, { status: 200, headers: { "content-type": "text/event-stream" } })
      : new Response(JSON.stringify({ code: 0, response: "m1" }), { status: 200, headers: { "content-type": "application/json" } })
  const client = new SeuClient({ cookies: COOKIES, fetchImpl, timeouts: { connect: 1000, stream: 150 } })
  await assert.rejects(client.ask("你好", { modelCode: 4 }), (e) => { assert.equal(e.code, "seu_timeout"); return true })
})

test("429 带 retryAfter: 60", async () => {
  const fake = fakeSeu({ post: new Response("", { status: 429 }) })
  const client = new SeuClient({ cookies: COOKIES, fetchImpl: fake.fetch })
  await assert.rejects(client.ask("你好", { modelCode: 4 }), (e) => { assert.equal(e.retryAfter, 60); return true })
})
```

（`seu.test.mjs` 顶部已有 `readFileSync` 的 import；`enc` 不需要了，两处流测试都自己 `new TextEncoder()`。）

- [ ] **Step 2: 跑测试确认失败**

Run: `HOME=$(mktemp -d) bun test seu.test.mjs`
Expected: 4 条新测试 FAIL（`timeouts` 选项不存在、`retryAfter` 为 `undefined`、`seu_timeout` 不存在）。

- [ ] **Step 3: 实现超时与 retryAfter**

`SeuClient`：
- 构造函数解构加 `timeouts = {}`，存 `this.timeouts = { connect: 30_000, stream: 600_000, ...timeouts }`。
- 新增私有方法 `withTimeout(signal, ms)`：返回一个新 `AbortSignal`，`ms` 后以 `new SeuError("ChatSEU 响应超时（${ms/1000} 秒内没有回音），请稍后重试。", { code: "seu_timeout", status: 504, retryAfter: 0 })` 为 reason 中止；外部 `signal` 中止时也跟着中止（用 `AbortSignal.any`）；调用方拿到 signal 后要在 `finally` 里 `clearTimeout`。
- `unwrap()`：`429` 分支改为 `throw new SeuError(…, { code: "rate_limited", status: 429, retryAfter: 60 })`。307 分支改为**不读 body 直接先查 status**：`if (res.status === 307) { const peek = await res.text() … }`（现有逻辑，但注意 SSE 步的 `unwrap(stream)` 调用要能走到这里——现在 `ask()` 里 `if (!stream.ok || !ct.includes("event-stream")) await this.unwrap(stream)`，307 时 `ok=false`，会进 `unwrap`，确认即可）。
- `ask()`：POST 用 `withTimeout(signal, this.timeouts.connect)`；拿到 messageId 后 `clearTimeout`。GET SSE 同样 `connect` 超时；进入 `readSSE` 后换成 `withTimeout(signal, this.timeouts.stream)` 作为总超时（Task 5 会再加 idle 超时）。`finally` 里两个计时器都要清。

- [ ] **Step 4: 跑测试确认通过**

Run: `HOME=$(mktemp -d) bun test seu.test.mjs && HOME=$(mktemp -d) node --test seu.test.mjs`
Expected: 全部 PASS。`stalled` 那条应在 ~150ms 内结束。

- [ ] **Step 5: Commit**

```bash
git add seu.mjs seu.test.mjs
git commit -m "fix: bound every request (connect 30s, stream 10min) and name the SSE-step aTrust 307

ask() had no timeout at all, so a stalled streamchat hung the agent
turn forever. Refs plan Task 2."
```

---

### Task 3: 流式层 —— 读不出的调用以 error 结束，不当正文吐出

**Files:**
- Modify: `openai.mjs:11-50`（`Streamer.finish`）、`openai.mjs:66-120`（`sse`）
- Test: 新建 `openai.test.mjs`

**Interfaces:**
- Consumes: Task 1 的 `parse()` 返回值 `unreadable`。
- Produces: `Streamer.finish()` 返回 `{ content, calls, unreadable }`。
- Produces: `sse()` 在 `unreadable.length > 0` 时，推送 `data: {"error":{"message":"ChatSEU 把工具调用写成了读不出的形状，已放弃本次回复。","type":"seu_unreadable_call"}}` 后 `[DONE]`，并**不**发 `finish_reason`；非流式 `completion()` 抛 `SeuError(code: "seu_unreadable_call", status: 502)`。

- [ ] **Step 1: 写 `openai.test.mjs`**

```js
import { test } from "node:test"
import assert from "node:assert/strict"
import { sse, completion } from "./openai.mjs"
import { SeuError } from "./seu.mjs"

const readAll = async (res) => { const t = await new Response(res.body).text(); return t.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6))) }

test("流式中途读不出调用：以 error 事件结束，不发 finish_reason", async () => {
  const text = '我来查：\n{"name":"bash","arguments":{"command":"ls -la ~/Des'
  const ask = async (onUpdate) => { onUpdate({ text }); return { text, reasoning: "" } }
  const res = await sse({ id: "x", model: "m", ask, newId: () => "c", promptTokens: () => 1, toolNames: ["bash"] })
  const events = await readAll(res)
  assert.ok(events.some((e) => e.error?.type === "seu_unreadable_call"), "有 error 事件")
  assert.ok(!events.some((e) => e.choices?.[0]?.finish_reason === "stop"), "没有 finish_reason: stop")
  assert.equal(events.at(-1), "[DONE]")
})

test("非流式读不出调用：抛 502 seu_unreadable_call", async () => {
  const text = '{"name":"bash","arguments":{"command":"ls'
  assert.throws(() => completion({ id: "x", model: "m", final: { text }, promptTokens: 1, newId: () => "c", toolNames: ["bash"] }), (e) => e.code === "seu_unreadable_call" && e.status === 502)
})

test("读得出时行为不变：有 tool_calls 且 finish_reason 为 tool_calls", async () => {
  const text = '{"name":"bash","arguments":{"command":"ls"}}'
  const ask = async () => ({ text, reasoning: "" })
  const events = await readAll(await sse({ id: "x", model: "m", ask, newId: () => "c", promptTokens: () => 1, toolNames: ["bash"] }))
  assert.ok(events.some((e) => e.choices?.[0]?.finish_reason === "tool_calls"))
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `HOME=$(mktemp -d) bun test openai.test.mjs`
Expected: 前两条 FAIL（没有 error 事件 / 不抛）。

- [ ] **Step 3: 实现**

- `Streamer.finish()`：`const p = parse(...)`；返回值加 `unreadable: p.unreadable ?? []`。`content` 计算不变。
- `sse()`：拿到 `{ content, calls, unreadable }` 后，先 `if (unreadable.length) { push(errorChunk); push([DONE]); return }`，再走原来的 content / calls / finish 逻辑。`errorChunk` 的 message 固定为 `"ChatSEU 把工具调用写成了读不出的形状（可能是被截断），已放弃本次回复，请重试。"`，`type: "seu_unreadable_call"`。
- `completion()`：`parse` 后 `if (unreadable.length) throw new SeuError(同上文案, { code: "seu_unreadable_call", status: 502 })`。需要 `import { SeuError } from "./seu.mjs"`（确认无循环依赖：`seu.mjs` 不 import `openai.mjs`）。

- [ ] **Step 4: 跑全部测试**

Run: `HOME=$(mktemp -d) bun test && HOME=$(mktemp -d) node --test`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add openai.mjs openai.test.mjs
git commit -m "fix: a tool call that cannot be read ends the reply with an error, never as prose

Follows trae (plugins#38): the gateway retries; the agent never sees
half a JSON object as the assistant's text. Refs plan Task 3."
```

---

### Task 4: 只有 reasoning 没有 text → 不算完整回复

**Files:**
- Modify: `index.mjs:128-146`（`askWithRenew` 的空回复判定）

**Interfaces:**
- Consumes: 无。
- Produces: `askWithRenew` 在 `final.text.trim() === "" && !toolCalls` 时抛 `SeuError(code: "seu_empty_reply", status: 502, retryAfter: 0)`；当 `final.reasoning` 非空而 `text` 为空时，message 写明「模型只输出了思考过程」。

- [ ] **Step 1: 写失败测试 `index.test.mjs`**

```js
test("站点回了 reasoning 但没有 text：流式与非流式都不是 200 完整回复", async () => {
  // fakeSeu 的流夹具是固定文本（THINK），这里自己写 fetchImpl 回想要的 SSE
  const sseBody = 'event: metadata\nid: c9\ndata: {"rounds":1}\n\ndata: <思考内容>让我想想</思考内容>\n\ndata: [DONE]\n\n'
  const fetchImpl = async (url) =>
    String(url).includes("messageId=")
      ? new Response(sseBody, { status: 200, headers: { "content-type": "text/event-stream" } })
      : new Response(JSON.stringify({ code: 0, response: "m1" }), { status: 200, headers: { "content-type": "application/json" } })
  const p = createPlugin({ client: null, fetchImpl, newId: () => "call_x" })
  const loader = await p.auth.loader(async () => ({ type: "oauth", access: JSON.stringify({ cookies: { S: "1" } }) }))
  const res = await loader.fetch("https://seu-chat.invalid/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5.3-flash", stream: true, messages: [{ role: "user", content: "hi" }] }) })
  assert.equal(res.status, 502)
  const j = await res.json()
  assert.equal(j.error.type, "seu_empty_reply")
  assert.match(j.error.message, /思考/)
})
```

注意：现有 `sse()` 里 `onUpdate({reasoning})` 会把 `begun` 置真，然后 `askWithRenew` 抛错——此时 `sse()` 走的是「begun 后失败 → 推 error 事件」分支，返回的是 200 流。**要让它变成 HTTP 502**，需在 `sse()` 里把 `begun` 的判定改为「仅当有 `content` 推出时才算开始」（reasoning 不算）。在 `openai.mjs` 的 `deltas` 里：`if (d.content) { begun = true; onFirst() }`，并把 `ask` 回调里无条件的 `begun = true; onFirst()` 移到只对 `content` 生效。这与上游 `empty-reply` 的原则一致（「Reasoning never counts as an answer」）。

- [ ] **Step 2: 跑测试确认失败**

Run: `HOME=$(mktemp -d) bun test index.test.mjs`
Expected: FAIL（现在拿到的是 200）。

- [ ] **Step 3: 实现**

- `index.mjs` 的 `askWithRenew`：`.then((r) => { … })` 里改为：
  ```js
  if (r && !String(r.text ?? "").trim()) {
    const thought = String(r.reasoning ?? "").trim()
    throw new SeuError(thought ? "ChatSEU 的模型只输出了思考过程，没有给出回答，请重试。" : "ChatSEU 返回了空回复：请求可能超过它能处理的长度（prompt is too long），请压缩对话后重试。", { code: thought ? "seu_empty_reply" : "context_length_exceeded", status: thought ? 502 : 413, retryAfter: thought ? 0 : undefined })
  }
  ```
- `openai.mjs` 的 `sse()`：如 Step 1 所述改 `begun` 判定。

- [ ] **Step 4: 跑全部测试**

Run: `HOME=$(mktemp -d) bun test && HOME=$(mktemp -d) node --test`
Expected: 全部 PASS；现有「413 空回复」测试仍过（那条 `reasoning` 为空走 413 分支）。

- [ ] **Step 5: Commit**

```bash
git add index.mjs index.test.mjs openai.mjs
git commit -m "fix: a reply with reasoning and no text is an error, not a finished turn

Claude Code and Codex take it as done and stop (upstream empty-reply
middleware, yetone/magpie#3358). Refs plan Task 4."
```

---

### Task 5: SSE 空闲超时 + 客户端取消时清理

**Files:**
- Modify: `sse.mjs:45-110`（`readSSE`）、`seu.mjs:190-225`（`ask` 的 SSE 段）
- Test: `sse.test.mjs`、`seu.test.mjs`

**Interfaces:**
- Produces: `readSSE(res, onEvent, { signal, idleMs = 120_000 })`：两个事件之间超过 `idleMs` 就中止并 reject `new SeuError("ChatSEU 的回复流停了 ${idleMs/1000} 秒没有新内容。", { code: "seu_stream_stalled", status: 504, retryAfter: 0 })`。站点 `heartbeat` 事件（`think.sse` 里有）算活动，重置计时。`[DONE]` 后计时器清掉。
- Produces: `SeuClient` 的 `timeouts` 新增 `idle: 120_000`。

- [ ] **Step 1: 写失败测试 `sse.test.mjs`**

```js
test("idleMs：两个事件间超时就 reject，heartbeat 算活动", async () => {
  const mk = (pieces) => new Response(new ReadableStream({ async start(c) { for (const p of pieces) { c.enqueue(enc.encode(p)); await sleep(60) } } }), { headers: { "content-type": "text/event-stream" } })
  // 只有 heartbeat，没有 data → 60ms 间隔，idleMs 100 → 不该超时，流结束 resolve
  await readSSE(mk(["event: heartbeat\ndata: ping\n\n", "event: heartbeat\ndata: ping\n\n"]), () => true, { idleMs: 100 })
  // 一个事件后停 → idleMs 100 → reject seu_stream_stalled
  const stalled = new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode("data: a\n\n")) } }))
  await assert.rejects(readSSE(stalled, () => true, { idleMs: 100 }), (e) => e.code === "seu_stream_stalled")
})
```

`seu.test.mjs` 追加：

```js
test("客户端取消：上游请求被中止、对话尽力删除、不抛到调用方以外的错误", async () => {
  const ctl = new AbortController()
  // 没给 stream 时 fakeSeu 回 THINK 夹具（会一直发到结束），足够在它发第一片时取消
  const fake = fakeSeu({ post: { code: 0, response: "m1" } })
  const client = new SeuClient({ cookies: COOKIES, fetchImpl: fake.fetch })
  const p = client.ask("你好", { modelCode: 4, signal: ctl.signal, onUpdate: () => ctl.abort() })
  await assert.rejects(p, (e) => e.name === "AbortError")
  assert.ok(fake.calls.some((c) => c.path === "/api/chat/del-conversation"), "删对话被调用过")
})
```

（`fakeSeu` 的 `calls` 记录是 `{ path, query, headers, method, body }`，用 `c.path` 断言；THINK 夹具的 metadata 带 `id: conv-7f3a`，`conversationId` 能拿到。）

- [ ] **Step 2: 跑测试确认失败**

Run: `HOME=$(mktemp -d) bun test sse.test.mjs seu.test.mjs`
Expected: `idleMs` 两条 FAIL（不 reject）；取消那条可能已过（现有 `finally` 已删对话）——若已过则保留作为回归测试。

- [ ] **Step 3: 实现 idle 超时**

`readSSE`：
- 解构加 `idleMs = 120_000`。
- `armIdle()`：清旧计时器，`timer = setTimeout(() => { if (ended) return; ended = true; reader.cancel().catch(()=>{}); reject(new SeuError(…, { code: "seu_stream_stalled", status: 504, retryAfter: 0 })) }, idleMs)`；`unref?.()` 一下。
- 在 `reader.read()` 的循环里每收到一个 chunk 后 `armIdle()`；`dispatch()` 真正派发了一个事件（含 heartbeat）后也 `armIdle()`。
- `stop()` 与 `abort()` 里 `clearTimeout(timer)`。
- 需要 `import { SeuError } from "./seu.mjs"` —— **会造成循环 import**（`seu.mjs` import `sse.mjs`）。避免：`sse.mjs` 自己定义一个 `class SseError extends Error`，字段 `code`/`status`/`retryAfter` 与 `SeuError` 同形；或把 `SeuError` 挪到新文件 `errors.mjs`，`seu.mjs` 与 `sse.mjs` 都从那里 import，`seu.mjs` 再 re-export。**选后者**（Task 2 的 `SeuError` 定义原样搬过去）。

`seu.mjs` 的 `ask()`：`readSSE(stream, …, { signal, idleMs: this.timeouts.idle })`；`this.timeouts` 默认加 `idle: 120_000`。

- [ ] **Step 4: 跑全部测试**

Run: `HOME=$(mktemp -d) bun test && HOME=$(mktemp -d) node --test`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add errors.mjs sse.mjs sse.test.mjs seu.mjs seu.test.mjs
git commit -m "fix: a reply stream that goes silent for two minutes is an error; client cancel still deletes the conversation

Refs plan Task 5."
```

---

### Task 6: token 估算与模型声明对齐

**Files:**
- Modify: `index.mjs:289`（`promptTokens`）、`index.mjs:38-76`（`models` / `magpieModels`）
- Test: `index.test.mjs`

**Interfaces:**
- Produces: `export function estimateTokens(s) → number`：CJK 字符每字 1 token，其余每 4 字符 1 token（`/[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/gu` 计 CJK）。
- Changes: `models()` 与 `magpieModels()` 统一：`context: 200000`、`output: 8192`、`reasoning: true`（两张表都改 true——站点确实回 `<思考内容>`）；`MAX_PROMPT` 保持 850_000 字符（它是字符数保护，与 token 声明不是同一量纲，在 README 里说明）。

- [ ] **Step 1: 写失败测试**

```js
test("estimateTokens：CJK 每字 1，其余每 4 字符 1", () => {
  assert.equal(estimateTokens("中文测试".repeat(1000)), 4000)
  assert.equal(estimateTokens("a".repeat(400)), 100)
  assert.equal(estimateTokens("中a中a"), 2 + 1)
})
test("usage.prompt_tokens 用 estimateTokens 而不是 length/3", async () => {
  const fake = fakeSeu({ post: { code: 0, response: "m1" }, stream: "real" })
  const p = createPlugin({ client: null, fetchImpl: fake.fetch, newId: () => "c" })
  const loader = await p.auth.loader(async () => ({ type: "oauth", access: JSON.stringify({ cookies: { S: "1" } }) }))
  const res = await loader.fetch("https://seu-chat.invalid/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5.3-flash", messages: [{ role: "user", content: "中".repeat(3000) }] }) })
  const j = await res.json()
  assert.ok(j.usage.prompt_tokens > 2000, "中文 3000 字不应被报成 1000 token")
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `HOME=$(mktemp -d) bun test index.test.mjs` → 2 条 FAIL。

- [ ] **Step 3: 实现**

- 加 `estimateTokens`（签名见 Interfaces），`_internal` 里导出。
- `promptTokens = () => estimateTokens(prompt)`。
- `models()` 的 `reasoning: false` → `true`。

- [ ] **Step 4: 跑全部测试 → PASS；Commit**

```bash
git add index.mjs index.test.mjs
git commit -m "fix: count CJK text as one token per character; both model tables say reasoning: true

length/3 under-reported Chinese prompts threefold, so agents budgeted
four times the context they had. Refs plan Task 6."
```

---

### Task 7: 登录窗口落在 aTrust / 非目标域时提前失败

**Files:**
- Modify: `browser.mjs:165-194`（`signIn`）
- Test: `browser.test.mjs`

**Interfaces:**
- Produces: `signIn()` 新增 `onProgress(url)` 回调（可选）；当 CDP `/json/list` 里所有 page 的 URL 的 host 都**不是** `chatseu.seu.edu.cn`、且 host 是 `auth.seu.edu.cn` / `vpn.seu.edu.cn` / `*.seu.edu.cn` 以外的域，持续 ≥ 20 秒 → 返回 `null` 并通过 `onProgress` 报告 `"浏览器停在 ${host}，没有到达 ChatSEU"`。`open()` 的返回句柄加 `async urls() → string[]`（读 `/json/list`）。
- 不改 5 分钟总超时（用户可能真的在慢慢登录）。

- [ ] **Step 1: 写失败测试 `browser.test.mjs`**

```js
test("signIn：窗口停在站外域名 20 秒 → 提前 null，报出停在哪", async () => {
  let t = 0
  const opener = async () => ({ exited: false, cookies: async () => ({}), urls: async () => ["https://example.org/login"], close: async () => {} })
  const r = await signIn("/nonexistent", { verify: async () => true, opener, poll: 100, stuckMs: 1000, sleep: async (ms) => { t += ms }, now: () => t })
  assert.equal(r, null)
})
```

（`signIn` 的解构要加 `stuckMs = 20_000`、`sleep`、`now` 三个可注入项以便测试；生产路径用默认值。）

- [ ] **Step 2: 跑测试确认失败** → FAIL（`signIn` 不认 `urls`，会等满 5 分钟；测试里把 `timeout` 也设小以免真等）。

- [ ] **Step 3: 实现**

- `open()` 句柄加 `urls()`：`fetch(http://127.0.0.1:${port}/json/list)` → 过滤 `type === "page"` → `map(t => t.url)`。
- `signIn()`：循环里每轮取 `await b.urls?.().catch(() => [])`；若全部 host 既不是 `chatseu.seu.edu.cn` 也不是 `*.seu.edu.cn`，且首次发现距今 ≥ `stuckMs`，`return null`。`*.seu.edu.cn`（含 aTrust 的 vpn.seu.edu.cn）**算正常**——用户可能正在过零信任认证，不打断。
- `index.mjs` 的 `callback`：`signIn` 返回 null 时，文案按是否收到 `onProgress` 区分（已有「五分钟内没有…」文案保留；新增「浏览器停在了站外（…），请检查网络或代理后重试」）。

- [ ] **Step 4: 跑全部测试 → PASS；Commit**

```bash
git add browser.mjs browser.test.mjs index.mjs
git commit -m "fix: the sign-in window reports where it is stuck instead of waiting five silent minutes

Refs plan Task 7."
```

---

### Task 8: 一份源码 —— 同步脚本 + 版本号

**Files:**
- Create: `scripts/sync-community.mjs`
- Modify: `package.json`、`community/seu-chat/package.json`
- Test: `scripts/sync-community.test.mjs`

**Interfaces:**
- Produces: `bun scripts/sync-community.mjs` 做四件事：(1) 把根目录的 `index.mjs seu.mjs sse.mjs prompt.mjs openai.mjs browser.mjs probe.mjs opencode.mjs errors.mjs` 及对应 `*.test.mjs`、`testdata/`（除 `local/`）复制到 `community/seu-chat/`，**写出时 LF**；(2) 从上游 `main` 取 `scripts/opencode2.mjs`（`fetch raw.githubusercontent.com`）写进 `community/seu-chat/opencode2.mjs`，失败则保留现有文件并退出码 1；(3) 校验 `community/seu-chat/package.json` 的 `files` 覆盖所有被复制的非测试 `.mjs`，缺了就报错退出 1；(4) 结束时打印每个文件的字节数。
- `package.json`：`version` → `0.1.1`，`scripts` 加 `"sync": "node scripts/sync-community.mjs"`；`community/seu-chat/package.json` 的 `version` 同步 `0.1.1`（由脚本写，不手改）。

- [ ] **Step 1: 写 `scripts/sync-community.test.mjs`**

```js
test("sync：复制源码为 LF，opencode2 与上游一致，files 覆盖全部源文件", async () => {
  // 在临时目录里跑脚本（把脚本路径与目标目录作为参数，或用 env SEU_CHAT_ROOT）
  // 断言：目标目录每个 .mjs 无 \r；opencode2.mjs 字节数 == scripts/opencode2.mjs（从上游 main 取）；files 包含 errors.mjs
})
```

（脚本接受 `--root <dir>` 参数，默认 `process.cwd()`；测试里用 `mkdtemp` 造一个最小仓库结构——只要 `community/seu-chat/package.json` 与几个 `.mjs`——就能跑。`opencode2` 那步在测试里用 `--offline` 跳过网络，改为与本地 `reference/upstream-opencode2.mjs` 比对，该文件由 Step 3 一次性下载进仓库。）

- [ ] **Step 2: 跑测试确认失败** → FAIL（脚本不存在）。

- [ ] **Step 3: 实现**

- 下载上游模板进仓库：`curl -sL https://raw.githubusercontent.com/magpie-community/plugins/main/scripts/opencode2.mjs -o reference/upstream-opencode2.mjs`（一次性，作为离线校验基准）。
- 写 `scripts/sync-community.mjs`：用 `node:fs` 的 `readFileSync` / `writeFileSync(..., { encoding: "utf8" })`，写出前 `content.replace(/\r\n/g, "\n")`；`files` 校验读 `community/seu-chat/package.json`；网络步骤用 `fetch` + `AbortSignal.timeout(15000)`。
- `package.json` 改 version 与 scripts。

- [ ] **Step 4: 跑脚本 + 全部测试 + 上游校验**

Run: `bun scripts/sync-community.mjs && HOME=$(mktemp -d) bun test && cd community/seu-chat && HOME=$(mktemp -d) bun test`
Expected: 脚本打印「synced N files」；两处测试全 PASS。

再在上游克隆里验一次（已有流程）：把 `community/seu-chat/` 拷进上游 `packages/seu-chat`，`bun scripts/check.mjs seu-chat` → `✓ seu-chat`。

- [ ] **Step 5: 在 `README.md` 顶部「开发」段加一句**

「`community/seu-chat/` 是由 `bun run sync` 从根目录生成的，不要手改；根目录是唯一的源。」

- [ ] **Step 6: Commit**

```bash
git add scripts/ package.json community/seu-chat/ reference/upstream-opencode2.mjs README.md
git commit -m "chore: one source of truth — community/seu-chat is generated by scripts/sync-community.mjs

The two copies had drifted (the 850k cap and the renewal removal were
only in the root; today's fixes were first only in the copy). Refs plan Task 8."
```

---

### Task 9: README —— 把今天学到的三件事写给用户

**Files:**
- Modify: `README.md`（中文段与英文段各加）、`community/seu-chat/README.md`（由 Task 8 同步生成，不手改）

- [ ] **Step 1: 在「故障排查」段（没有就新建）加三条，中英对照**

1. **报错含 `aTrust` / HTTP 307**：校园零信任网关拦下了请求。检查 aTrust 客户端已连接并通过认证；如用 Clash 等代理，给 `*.seu.edu.cn` 加 `DIRECT` 规则。
2. **报错 `seu_unreadable_call`**：模型把工具调用写坏了，插件放弃了本次回复让网关重试；连续出现请反馈复现对话。
3. **报错 `seu_timeout` / `seu_stream_stalled`**：站点 30 秒没响应头或 2 分钟没有新内容；多重试几次，仍不行说明站点在维护。

- [ ] **Step 2: 在「限制」段写明量纲**

「上下文窗口声明为 200K tokens；插件另以 850,000 **字符**为硬上限拒绝请求（约 28 万 token，站点的实测上限）。`usage.prompt_tokens` 对中文按每字 1 token 估算。」

- [ ] **Step 3: `bun scripts/sync-community.mjs` → Commit**

```bash
git add README.md community/seu-chat/README.md
git commit -m "docs: troubleshooting for aTrust 307, unreadable calls and timeouts; the char-vs-token limits

Refs plan Task 9."
```

---

### Task 10: 推送到源仓库与 PR #1628

**Files:** 无代码改动

- [ ] **Step 1: 跑完整门禁**

Run（全部在 `HOME=$(mktemp -d)` 下）：
```sh
bun test && node --test && bun scripts/sync-community.mjs && (cd community/seu-chat && bun test && node --test)
```
Expected: 根目录与副本都 0 fail；sync 输出 `opencode2.mjs` 字节数与上游一致。

- [ ] **Step 2: 在上游克隆里模拟合并**

按 2026-11-28 的流程：`git clone --depth 1 https://github.com/magpie-community/plugins.git`，`core.autocrlf=false`，拷 `community/seu-chat/` 到 `packages/seu-chat`，在 `registry.json` 末尾追加条目（上一条末尾补逗号），`bun scripts/check.mjs` → `EXIT=0`，`cd packages/seu-chat && bun test` → 全过。

- [ ] **Step 3: 推源仓库**

`git push origin main`（源仓库 `suisanpiaofeng/magpie-seu-chat`）。

- [ ] **Step 4: 推 PR 分支**

在上游克隆里基于**当前** `origin/main` 建单 commit（message 用本计划 Task 1-7 的 commit 摘要拼成一段），`git push --force-with-lease=<旧 head> fork HEAD:seu-chat`；用 GitHub API 把 PR 正文的 `78 tests` 改成新总数，并追加一句「0.1.1: six more drifted tool-call shapes lifted, unreadable calls end with an error, every request bounded, CJK token estimate」。

- [ ] **Step 5: 线上复核**

`GET /repos/magpie-community/plugins/pulls/1628` → `mergeable: true`、`head.sha` 为新 commit；`contents/packages/seu-chat/opencode2.mjs` 的 `sha` 等于上游 `scripts/opencode2.mjs` 的 `sha`。

---

## 自查（写完计划后的核对）

- **Spec 覆盖**：事实基线 13 行，每行都对应到 Task（漂移形状 → T1/T3；超时 → T2/T5；token/声明 → T6；reasoning 不一致 → T4/T6；两份副本 → T8；登录 5 分钟 → T7；版本 → T8；307 → T2；空回复 → T4）。✓
- **Review Focus 五条**各有归属任务的测试。✓
- **类型一致**：`unreadable` 在 T1 产出、T3 消费；`timeouts` 在 T2 定义、T5 加 `idle`；`SeuError` 在 T5 搬到 `errors.mjs` 并 re-export，T2/T3/T4 的引用不受影响。✓
- **比例**：计划 ≈ 代码量的 1.2 倍，代码块只出现在算法不由签名决定的 T1 Step 5 与夹具表。✓
