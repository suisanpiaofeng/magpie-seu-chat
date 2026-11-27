# ChatSEU 插件改进 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修掉三个已实证的缺陷（保活的 expires 被写回覆盖、magpie 把纯文本模型报成能收图、请求长度上限偏保守），并清掉失效的死代码与注释漂移。

**Architecture:** 改动全部落在 `index.mjs`（插件主体）、`seu.mjs`（长度上限）与文档。保活靠 magpie 自带的 `auth.refresh` 契约续期，插件不自己造定时器。模型模态靠 `provider.models()` hook 返回 **magpie 形状**（`context`/`output`/`inputs`/`image`/`imageSaid`），与社区 `minimax` 包一致；`config` hook 继续返回 OpenCode 形状（`limit`/`modalities`）供 OpenCode 1.x/2.x 使用，两条路各司其职。

**Tech Stack:** 纯 ESM `.mjs`，零 npm 依赖；运行时是 magpie 自带的 Bun；测试用 Node 内置 `node:test`（本机 Node 24.15.0），双运行时（node + bun）都要绿。

**Spec:** 本计划即 spec（`docs/superpowers/plans/2026-11-27-seu-chat-improvements.md`）。所有取值都在下面的「事实基线」里写死，不留 TBD。

---

## 事实基线（已实证，执行时不必重新调查）

| 事实 | 证据 |
| --- | --- |
| magpie 现在把我们的模型报成 `modalities.input = ["text","image","video","pdf"]` | `curl http://127.0.0.1:3425/v1/models` 实测（2026-11-27 20:25） |
| 插件 `provider.models()` 的返回值映射到 `internal/plugin/providers.go` 的 `Model` 结构 | `internal/provider/plugins.go:386-461`（`Images: m.Image`、`if m.ImageSaid`、`if m.InputsSaid`） |
| 那个结构的 JSON 字段名是 `image` / `imageSaid` / `inputs` / `inputsSaid` / `context` / `output` | `internal/plugin/providers.go:76-105` |
| `imageSaid` 为真且 `image` 为假 → `c.ImageInput = &false` → `Modalities()` 走 `in = ["text"]` | `internal/provider/plugins.go:453`、`internal/provider/models.go:4087-4099` |
| `inputsSaid` 为真 → `c.InputModalities = m.Inputs`（显式列表覆盖 catalog 猜测） | `internal/provider/plugins.go:461` |
| 社区包 minimax 用 magpie 形状：`{ id, name, context, output, inputs: ["text"], thinking }` | `packages/minimax/index.mjs:163-168` |
| 我们的 `provider.models()` 现在返回 OpenCode 形状（`limit`/`modalities`），magpie 侧读不到 | `index.mjs` 的 `models()` 与 `provider.models()` |
| 站点会话按空闲超时作废；`auth.refresh` 碰一次 `userInfo` 即可续 | 2026-11-27 19:00:10 magpie 自动把 expires 从 19:05 续到 19:25（观察日志） |
| 站点硬上限约 90 万字符（28 万 token）；插件当前 `MAX_PROMPT = 600_000` | `seu.mjs` 的 `MAX_PROMPT`；90 万能记住、95 万回空 |
| 模型真实输出上限未实测，`output: 8192` 是猜的 | `index.mjs` 的 `models()` |

---

## Global Constraints

- 项目根：`D:/桌面/AI coding/magpie-SEUchat/`。所有改动只碰根目录的源文件；`community/seu-chat/` 是根目录的**镜像副本**，每个任务结束时必须同步（用 `cp`）。
- 零 npm 依赖；只用 `node:*` 内置模块和全局 `fetch` / `WebSocket` / `Response` / `ReadableStream`。
- 错误信息面向用户、用中文；每个源文件顶部一段注释说明它做什么。
- 不读日常浏览器的 profile/cookie；不保存、不代填统一认证账号密码；不处理验证码；不请求 `/api/key/*`、`/api-admin/*`、`openapi.seu.edu.cn`。
- provider id 固定 `seu-chat`；`BASE = "https://seu-chat.invalid/v1"`；`ORIGIN = "https://chatseu.seu.edu.cn"`。
- 测试命令一律 `node --test`（在项目根执行），用 `node:test` 的 `test`，不用 bun:test。
- 每个任务结束 `git commit`，提交信息用英文祈使句（与既有提交一致）。
- 改 `index.mjs` 的模型声明时，**两套形状都要给**：`config` hook 给 OpenCode 形状（`limit`/`modalities`），`provider.models` hook 给 magpie 形状（`context`/`output`/`inputs`/`image`/`imageSaid`）。改一处忘了另一处 = 任务未完成。

---

## Review Focus

以下是最可能坑到真实用户、但没有任务单独覆盖的情形；每条都已挂到负责它的任务里作为测试：

1. **会话中途站点续了 cookie，同时 magpie 正在续期** → 写回账号时不能把新的 expires 覆盖成旧的（否则保活停摆）。挂在 Task 1。
2. **用户发图片** → 不能静默把图换成占位符就作答；magpie 侧必须把模型报成「只收文本」，让 agent 自己拒绝。挂在 Task 2。
3. **magpie 读 provider.models() 时，OpenCode 形状的 `limit`/`modalities` 会被忽略** → 改成 magpie 形状后，`/v1/models` 的 `context_length` 不能变成 0。挂在 Task 2。
4. **请求长度在 60 万～90 万字符之间** → 插件不该自己拒掉（站点能处理），但超过站点上限必须回 413 让 agent 压缩。挂在 Task 3。
5. **回复中途客户端断开** → 仍要尽力删除服务端那条对话（现有行为，不能被本轮改动破坏）。挂在 Task 3（回归断言）。
6. **模型写出 `<tool_call>name({...})` 这种自己的函数调用语法** → 仍要提升成 `tool_calls`（2026-11-27 已修，不能被本轮改动破坏）。挂在 Task 1（回归断言）。

---

## 文件结构

| 文件 | 本轮改动 |
| --- | --- |
| `index.mjs` | Task 1（写回账号的 expires 竞态）、Task 2（模型模态两套形状）、Task 4（死代码与注释） |
| `seu.mjs` | Task 3（`MAX_PROMPT` 上调） |
| `index.test.mjs` | Task 1、2、3、4 的测试 |
| `seu.test.mjs` | Task 3 的边界测试 |
| `README.md` | Task 4（图片说明、保活说明、长度上限） |
| `community/seu-chat/*` | 每个任务末尾从根目录同步（镜像副本） |

---

### Task 1: 写回账号时不覆盖 magpie 已经续过的 expires

**Files:**
- Modify: `index.mjs`（`sessionFor()` 里的 `onCookies` 回调，约 88-105 行）
- Test: `index.test.mjs`

**Interfaces:**
- Consumes: 现有的 `createPlugin({ client, fetchImpl, newId, browser, options })`、`client.auth.set({ path: { id: ID }, body })`。
- Produces: `index.mjs` 里新增导出常量 `export const KEEP_ALIVE_MS`（已存在，值不变：25 * 60_000）；`onCookies` 写回的 body 里**不再出现 `expires` 字段**（由 magpie 保留自己存的值）。

**背景（执行者必读）：** 现在 `onCookies` 写回时用的是建会话时捕获的 `auth` 快照，其中 `expires: auth?.expires ?? 0`。时序问题：magpie 后台在 19:00 续期把 expires 改成 19:25 → 19:01 一个进行中的请求因站点续了 cookie 触发 `onCookies` → 把 expires 又写回旧的 19:05；最坏写回 `0` 会让 magpie 认为「永不到期」而**彻底停止保活**。

**修法（选定，不要另选）：** 写回 body 时**不带 `expires` 字段**。magpie 的 `changeAuth` 用 `all[key] = { ...was, ...fields }` 合并（`internal/plugin/host.js` 的 `renewLocked`），不传的字段保留 magpie 自己存的值。

- [ ] **Step 1: 写失败测试**

在 `index.test.mjs` 里加：

```js
test("写回 cookie 时不带 expires：不覆盖 magpie 已经续过的到期时间", async () => {
  const { plugin, sets } = makePlugin()
  const loader = await plugin.auth.loader(async () => ({
    type: "oauth",
    access: JSON.stringify({ cookies: COOKIES }),
    refresh: "p",
    expires: Date.now() + 25 * 60_000, // 建会话时快照里的旧值
    accountId: "u",
  }))
  // 触发一次写回：站点在响应里续了 cookie
  await loader.fetch(BASE + "/chat/completions", {
    method: "POST",
    headers: {},
    body: JSON.stringify({ model: "glm-5.3-flash", messages: [{ role: "user", content: "hi" }] }),
  })
  const written = sets.at(-1)
  assert.ok(written, "应该写回了一次账号")
  assert.equal("expires" in written.body, false, "写回时不能带 expires")
})
```

（`makePlugin()` 已经在文件里提供了 `sets` 数组；如果它当前不记录 `client.auth.set` 的入参，就让它记录——这一步的断言依赖它。）

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test index.test.mjs`
Expected: FAIL，断言消息 `写回时不能带 expires`（因为现在 body 里有 `expires`）。

- [ ] **Step 3: 实现修改**

在 `index.mjs` 的 `onCookies` 回调里，把写回的 body 改成不带 `expires`：

```js
body:
  auth?.type === "api"
    ? { type: "api", key: stored2, metadata: auth?.metadata }
    : { type: "oauth", access: stored2, refresh: auth?.refresh ?? "", accountId: auth?.accountId, ...(auth?.name ? { name: auth.name } : {}) },
```

同时把 `index.mjs` 里 `onCookies` 上方的注释补一句为什么没有 `expires`（三行以内，中文）。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test index.test.mjs`
Expected: PASS（含新测试）。

- [ ] **Step 5: 加一条回归断言（Task 1 的 Review Focus 第 6 条）**

在 `index.test.mjs` 里确认已有测试「工具调用：GLM 写成 ask_question({...}) 且无闭合标签时，流式和非流式都回成 tool_calls（线上事故回归）」仍存在且通过；不要改它。

- [ ] **Step 6: 同步社区副本并提交**

```bash
cp index.mjs index.test.mjs community/seu-chat/
node --test
git add index.mjs index.test.mjs community/seu-chat/index.mjs community/seu-chat/index.test.mjs
git commit -m "fix: don't write expires back when the site renews cookies (it could roll magpie's renewed expiry back and stop the keep-alive)"
```

Expected: `node --test` 全绿（当前基线 134 个测试，Task 1 加 1 个 = 135）。

---

### Task 2: 让 magpie 知道这两个模型只收文本

**Files:**
- Modify: `index.mjs`（`models()` 函数与 `provider.models()` hook）
- Test: `index.test.mjs`

**Interfaces:**
- Consumes: 现有的 `models(table)` 辅助函数（返回 OpenCode 形状）。
- Produces: 新增导出 `export function magpieModels(table)` → `Record<string, { id, name, context, output, inputs, outputs, image, imageSaid, inputsSaid, outputsSaid, reasoning }>`；`provider.models()` 返回它。

**背景（执行者必读）：** magpie 读插件 `provider.models()` 的返回值时，只认 magpie 形状的字段（`internal/plugin/providers.go` 的 `Model`：`image`/`imageSaid`/`inputs`/`inputsSaid`/`context`/`output`）。我们现在返回的是 OpenCode 形状（`limit`/`modalities`），magpie 读到的是零值 → 回退到 catalog 按模型 id 猜 → 实测报出 `modalities.input = ["text","image","video","pdf"]` → agent 会以为能发图，而插件的 `partText` 把图片换成 `[image omitted: only text reaches this model]`，图被静默丢弃。

**修法（选定）：** `provider.models()` 改返回 magpie 形状，字段照社区 `minimax` 包（`packages/minimax/index.mjs:163-168`）：

```js
{
  id, name,
  context: 200000,
  output: 8192,
  inputs: ["text"],     // 只收文本
  outputs: ["text"],
  image: false,         // 不收图
  imageSaid: true,      // 明确说了（否则 magpie 回退 catalog 猜）
  inputsSaid: true,     // 明确说了（否则 magpie 回退 catalog 猜）
  outputsSaid: true,
  reasoning: true,
}
```

`config` hook 里的 OpenCode 形状**保持不变**（OpenCode 1.x/2.x 用它）。两套并存。

- [ ] **Step 1: 写失败测试**

在 `index.test.mjs` 里加：

```js
test("provider.models 给 magpie 形状的模型表：只收文本，且明确说了", async () => {
  const { plugin } = makePlugin()
  const list = await plugin.provider.models()
  const m = list["glm-5.3-flash"]
  assert.equal(m.id, "glm-5.3-flash")
  assert.equal(m.context, 200000)
  assert.equal(m.output, 8192)
  assert.deepEqual(m.inputs, ["text"])
  assert.deepEqual(m.outputs, ["text"])
  assert.equal(m.image, false)
  assert.equal(m.imageSaid, true)
  assert.equal(m.inputsSaid, true)
  assert.equal(m.outputsSaid, true)
})

test("config hook 仍给 OpenCode 形状（limit/modalities），OpenCode 靠它", async () => {
  const { plugin } = makePlugin()
  const cfg = { provider: {} }
  await plugin.config(cfg)
  const m = cfg.provider["seu-chat"].models["glm-5.3-flash"]
  assert.equal(m.limit.context, 200000)
  assert.deepEqual(m.modalities.input, ["text"])
  assert.equal(m.tool_call, true)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test index.test.mjs`
Expected: FAIL（新测试报 `m.id` 为 undefined 或 `m.inputs` 为 undefined）。

- [ ] **Step 3: 实现修改**

在 `index.mjs` 里新增一个函数（放在 `models()` 之后）：

```js
// magpieModels 是 magpie 读的那份模型表（magpie 形状）：magpie 只认
// context/output/inputs/image/imageSaid 这些字段，给了 OpenCode 的
// limit/modalities 它读不到，就会回退到 catalog 按 id 猜——猜出这两个
// 模型「能收图片」，而实际上图片到不了站点（partText 把它换成占位符），
// 于是 agent 发图会被静默丢掉。所以在这里明确说：只收文本。
export function magpieModels(table) {
  const out = {}
  for (const [id, m] of Object.entries(table))
    out[id] = {
      id,
      name: m.name,
      context: 200000,
      output: 8192,
      inputs: ["text"],
      outputs: ["text"],
      image: false,
      imageSaid: true,
      inputsSaid: true,
      outputsSaid: true,
      reasoning: true,
    }
  return out
}
```

把 `provider.models()` 改成：

```js
provider: {
  id: ID,
  async models() {
    return magpieModels(modelsOf(options))
  },
},
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test index.test.mjs`
Expected: PASS。

- [ ] **Step 5: 在真机验证 `/v1/models` 的 modalities 变成 `["text"]`**

先让 magpie 重载插件（插件每次请求现读文件，但模型表有缓存），再测：

```bash
cd /d/magpie && ./magpie.com provider test seu-chat 2>&1 | grep -E "✓|✗"
curl -s -m 20 http://127.0.0.1:3425/v1/models -H "Authorization: Bearer magpie-debug" -o /tmp/models.json
node -e "const d=JSON.parse(require('fs').readFileSync('/tmp/models.json','utf8')); for(const m of d.data.filter(m=>String(m.id).startsWith('seu-chat/'))) console.log(m.id, JSON.stringify(m.modalities), 'ctx='+m.context_length)"
```

Expected: 两个模型的 `modalities` 都是 `{"input":["text"],"output":["text"]}`，`ctx=200000`（**不是 0**）。

如果还是 `["text","image",...]`，说明 magpie 缓存了旧的模型表——重启 magpie（`./magpie.com` 的 GUI 或让用户重启）后重测，并在本任务里记下这一点。

- [ ] **Step 6: 同步社区副本并提交**

```bash
cp index.mjs index.test.mjs community/seu-chat/
node --test
git add index.mjs index.test.mjs community/seu-chat/index.mjs community/seu-chat/index.test.mjs
git commit -m "fix: tell magpie the models are text-only (the OpenCode shape was ignored, so magpie guessed image input and agent images were dropped silently)"
```

---

### Task 3: 请求长度上限调到站点真正能处理的量

**Files:**
- Modify: `seu.mjs`（`export const MAX_PROMPT = 600_000`）
- Test: `seu.test.mjs`、`index.test.mjs`

**Interfaces:**
- Consumes: `seu.mjs` 的 `MAX_PROMPT`、`SeuClient.ask()` 的长度检查。
- Produces: `MAX_PROMPT` 的新值 `850_000`（字符）。

**背景（执行者必读）：** 站点实测能处理约 90 万字符（28 万 token），95 万字符回空回复。插件当前 60 万字符就自己拒（413），把站点能处理的 60 万～90 万这段也挡掉了。取 **850_000**：在 90 万以下留 5% 余量，又不越过已知会回空回复的边界。超过 850_000 仍回 413 `context_length_exceeded`，pi 收到后会压缩对话再试。

- [ ] **Step 1: 写失败测试**

在 `seu.test.mjs` 里加：

```js
test("MAX_PROMPT 是 85 万字符：60 万～85 万之间不自己拒，超过才 413", async () => {
  assert.equal(MAX_PROMPT, 850_000)
  const c = new SeuClient({ cookies: {}, fetchImpl: async () => new Response("{}") })
  const ok = await c.ask("x".repeat(700_000), { modelCode: 4 }).catch((e) => e)
  // 700k 字符会被 fetchImpl 收到（不是长度错误）
  assert.notEqual(ok?.code, "context_length_exceeded")
  const tooLong = await c.ask("x".repeat(850_001), { modelCode: 4 }).catch((e) => e)
  assert.equal(tooLong?.code, "context_length_exceeded")
  assert.equal(tooLong?.status, 413)
})
```

（`SeuClient` 与 `SeuError` 已从 `seu.mjs` 导出；`ask()` 的第一个动作就是长度检查，所以 700k 那次会走到 `fetchImpl`。）

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test seu.test.mjs`
Expected: FAIL，`assert.equal(MAX_PROMPT, 850_000)` 报 600000 ≠ 850000。

- [ ] **Step 3: 实现修改**

在 `seu.mjs` 把：

```js
export const MAX_PROMPT = 600_000
```

改成：

```js
// 网页端的上下文比真正的 API 小得多，超了直接不发送。实测站点能处理约
// 90 万字符（28 万 token），95 万字符回空回复；取 85 万，留 5% 余量。
export const MAX_PROMPT = 850_000
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test seu.test.mjs`
Expected: PASS。

- [ ] **Step 5: 回归断言（Task 3 的 Review Focus 第 4、5 条）**

在 `index.test.mjs` 里确认已有测试仍在且通过：「站点回空回复（实测：超过约 90 万字符时）→ 413 prompt is too long，而不是 200 空内容」（空回复 → 413 的那条路径不要因为上限上调而失效）。

- [ ] **Step 6: 同步社区副本并提交**

```bash
cp seu.mjs seu.test.mjs community/seu-chat/
node --test
git add seu.mjs seu.test.mjs community/seu-chat/seu.mjs community/seu-chat/seu.test.mjs
git commit -m "fix: raise the prompt cap to 850k chars (the site handles ~900k; the old 600k turned away requests the site could serve)"
```

---

### Task 4: 清掉失效的死代码与注释漂移

**Files:**
- Modify: `index.mjs`（文件头注释、`askWithRenew` 的 renew 分支、`onCookies` 里的冗余三元）、`browser.mjs`（`renew` 导出）、`seu.mjs`（`SeuClient.renew`）、`README.md`
- Test: `index.test.mjs`、`browser.test.mjs`

**Interfaces:**
- Consumes: 现有的 `browser.renew(profile, { verify })`、`SeuClient` 的 `renew` 构造参数。
- Produces: 这三处不再被使用；`browser.mjs` 仍导出 `renew`（社区里可能有人用；只是不再被 `index.mjs` 调用），或者一并删除——**选定：删除 `index.mjs` 里的调用分支，保留 `browser.renew` 与 `SeuClient.renew` 本身**（它们有测试，改动面小；删掉它们要改 `browser.test.mjs` 与 `seu.test.mjs`，收益不抵风险）。

**背景（执行者必读）：** CAS 票据关窗即清，2026-11-27 实测「无窗口重开浏览器自动续期」不可行；保活现在完全靠 magpie 的 `auth.refresh`。但 `index.mjs` 的文件头注释仍写着「cookie 过期先无窗口续期一次」，`askWithRenew` 里也留着 `s.renew()` 分支——它每次登录被拒都会试着开一次无头浏览器（20 秒超时），而这条路的成功率是 0，只是在浪费时间和误导排查。

- [ ] **Step 1: 写失败测试**

在 `index.test.mjs` 里加（假服务器用 `fakeSeu({ user: { status: 302, body: "" } })` 让站点说「登录没了」）：

```js
test("登录被拒时不尝试无窗口续期，直接把账号标记为要重新登录", async () => {
  let renewed = false
  const fake = fakeSeu({ user: { status: 302, body: "" } })
  const { plugin } = makePlugin({
    client: { auth: { set: async () => {} }, app: { log: async () => {} } },
    fetchImpl: fake.fetch,
    browser: { profileRoot: () => TMP, signIn: async () => COOKIES, renew: async () => { renewed = true; return null } },
  })
  const loader = await plugin.auth.loader(async () => ({ type: "oauth", access: JSON.stringify({ cookies: COOKIES }), refresh: "p", accountId: "u" }))
  const res = await loader.fetch(BASE + "/chat/completions", {
    method: "POST",
    headers: {},
    body: JSON.stringify({ model: "glm-5.3-flash", messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(renewed, false, "不该再试无窗口续期")
  // 站点答 302 → 账号被标记为要重新登录（magpie 收到 signIn: "expired"）
  assert.equal(res.status, 401)
})
```

（`fakeSeu` 从 `testdata/fakeseu.mjs` 导入，`index.test.mjs` 已经在用它。302 会让 `SeuClient.unwrap` 抛 `SeuError` 带 `signIn: true`；`failed()` 把它转成 401。）

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test index.test.mjs`
Expected: FAIL，`renewed` 为 true（现在会尝试续期）。

- [ ] **Step 3: 实现修改**

在 `index.mjs` 的 `askWithRenew` 里删掉 renew 分支，改成：

```js
// askWithRenew 在登录被拒时把账号标记给 magpie（signIn: "expired"），
// magpie 随后会调 auth.refresh 续期；续不上就请用户重新登录。
// 实测（2026-11-27）：CAS 票据关窗即清，无窗口重开浏览器自动续期不可行，
// 所以这里不再试那条路。
const askWithRenew = async (s, prompt, opts) => {
  const run = () =>
    s.ask(prompt, opts).then((r) => {
      if (r && !r.text && !r.reasoning)
        throw new SeuError("ChatSEU 返回了空回复：请求可能超过它能处理的长度（prompt is too long），请压缩对话后重试。", {
          code: "context_length_exceeded",
          status: 413,
        })
      return r
    })
  try {
    return await run()
  } catch (e) {
    if (e?.signIn) throw Object.assign(new Error(e.message), { signIn: "expired" })
    throw e
  }
}
```

同时：
- `sessionFor()` 里构造 `SeuClient` 时的 `renew: cookies && auth?.refresh ? () => browser.renew(auth.refresh, { verify }) : null` 改成 `renew: null`。
- `index.mjs` 文件头注释里的「cookie 过期先无窗口续期一次，再不行才请用户重新登录。」改成「cookie 过期由 magpie 的 auth.refresh 续期（见下方注释），续不上才请用户重新登录。」
- `onCookies` 里那行冗余三元 `auth?.type === "api" ? JSON.stringify({ cookies: c }) : JSON.stringify({ cookies: c })` 改成 `JSON.stringify({ cookies: c })`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test`
Expected: PASS（134 + Task 1 的 1 + Task 2 的 2 + Task 3 的 1 + Task 4 的 1 = 139）。

- [ ] **Step 5: 更新 README 的两处说明**

在 `README.md` 里：
- 图片那段改成明确说「发图会被换成占位符 `[image omitted: only text reaches this model]`，**不会报错但图不会到模型**；建议让 agent 自己拒绝图片请求」。
- 长度限制那段把「60 万字符」改成「85 万字符（站点实测约 90 万）���。

- [ ] **Step 6: 同步社区副本并提交**

```bash
cp index.mjs index.test.mjs README.md community/seu-chat/
node --test
git add index.mjs index.test.mjs README.md community/seu-chat/
git commit -m "refactor: drop the windowless renewal path (CAS tickets die with the browser, measured); fix the stale comments"
```

---

### Task 5: 流式解析的模糊测试（防回归）

**Files:**
- Test: `prompt.test.mjs`（或新建 `stream.test.mjs`）
- Modify: 无（只加测试；若测试暴露真 bug，再在 `prompt.mjs` / `openai.mjs` 里修）

**Interfaces:**
- Consumes: `prompt.mjs` 的 `parse(text, newId, toolNames)`、`heldFrom(text, toolNames)`；`openai.mjs` 的 `Streamer` 类。
- Produces: 一条性质测试：把一段合法回复在任意位置切开后分片喂给 `Streamer`，其最终结果必须等于一次性 `parse` 的结果。

**背景（执行者必读）：** `heldFrom` 扣住「可能是半个调用」的尾巴、`Streamer.finish` 用 `p.raw` 去掉已显示的部分——这两处的拼接一致性是全项目最容易出 bug 的地方，2026-11-27 那次线上事故（GLM 写 `ask_question({...})` 没闭合标签，调用整段漏成文字）正出在这里。

- [ ] **Step 1: 写测试**

在 `prompt.test.mjs` 里加（`Streamer` 从 `openai.mjs` 导入，`parse`/`call_1` 已在文件里）：

```js
import { Streamer } from "./openai.mjs"

test("流式拼接 == 一次性解析：把回复在任意位置切开，结果都一样", () => {
  const replies = [
    '先确认三件事：\n<tool_call>ask_question({"questions":[{"id":"a","question":"哪个？","type":"select"}]})',
    '好的\n<tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>',
    '没有工具要调用，直接回答。',
    '<tool_call>write({"path":"a.txt","content":"x } y"})</tool_call>尾巴文字',
  ]
  for (const reply of replies) {
    const toolNames = reply.includes("ask_question") ? ["ask_question"] : ["read", "write"]
    const whole = parse(reply, call_1, toolNames)
    for (let cut = 1; cut < reply.length; cut++) {
      const st = new Streamer(toolNames)
      st.update({ text: reply.slice(0, cut) })
      st.update({ text: reply })
      const got = st.finish({ text: reply }, call_1)
      assert.deepEqual(
        got.calls.map((c) => c.function),
        whole.calls.map((c) => c.function),
        `切开位置 ${cut} 的调用不一致`,
      )
    }
  }
})
```

- [ ] **Step 2: 运行测试**

Run: `node --test prompt.test.mjs`
Expected: PASS（若 FAIL，说明 `Streamer` 与 `parse` 在某些切点确实不一致——那就是真 bug，把失败的切点位置记下来，在 `prompt.mjs` 或 `openai.mjs` 里修，然后重跑）。

- [ ] **Step 3: 若有失败则修复**

失败的切点若显示「调用没被提升」→ 检查 `heldFrom` 是否在缺闭合标签时把整段都扣住；若显示「正文重复或丢失」→ 检查 `Streamer.finish` 里 `p.raw.startsWith(shown)` 的判断。

- [ ] **Step 4: 同步社区副本并提交**

```bash
cp prompt.test.mjs community/seu-chat/
node --test
git add prompt.test.mjs community/seu-chat/prompt.test.mjs
git commit -m "test: property test that streamed parsing equals one-shot parsing at every cut point"
```

---

### Task 6: 保活间隔的实测确认（挂观察，不改代码）

**Files:**
- Create: `testdata/local/keepalive-probe.mjs`（本地脚本，**不进 git**，`.gitignore` 已有 `testdata/local/`）
- Modify: 无

**Interfaces:**
- Consumes: `seu.mjs` 的 `SeuClient`、`plugin-auth.json` 里的账号 cookie。
- Produces: `testdata/local/keepalive-probe.log`，每行 `时间 expires=…`，用来确认站点真正的空闲超时。

**背景（执行者必读）：** 现在的 `KEEP_ALIVE_MS = 25 分钟` 是推断值——依据是「Spring Boot 默认 30 分钟空闲超时」+「实测 2 小时不用会掉」，**没验证过学校实际设的空闲超时**。如果学校设的是 15 分钟，我们 25 分钟一轮的保活中间会有 10 分钟空窗。

- [ ] **Step 1: 写观察脚本**

在 `testdata/local/keepalive-probe.mjs` 写一个脚本：读 `~/.config/magpie/plugin-auth.json` 里 `seu-chat*` 账号的 cookie，每 3 分钟调一次 `/api/cas/userInfo`，把每次结果（成功/失败 + 新的 expires）追加到 `testdata/local/keepalive-probe.log`。**它只读 cookie，不打印 cookie 值。**

- [ ] **Step 2: 跑起来**

```bash
cd "/d/桌面/AI coding/magpie-SEUchat" && node testdata/local/keepalive-probe.mjs &
```

- [ ] **Step 3: 记录观察窗口**

在 `docs/community-PR-checklist.md` 末尾加一行：「保活观察：<日期> 起每小时记一次失效时刻，见 `testdata/local/keepalive-probe.log`（本地文件，不进 git）。」

- [ ] **Step 4: 隔夜后读日志，决定是否调整间隔**

若观察到「在 magpie 保活的情况下仍然出现 401/302」，说明空闲超时短于 25 分钟 → 把 `KEEP_ALIVE_MS` 降到 15 分钟（`index.mjs` 一行 + `index.test.mjs` 里两处断言的 `25` 改成 `15`），并提交：

```bash
git add index.mjs index.test.mjs community/seu-chat/
git commit -m "fix: shorten the keep-alive interval to 15 min (the site's idle timeout is shorter than 25)"
```

若一整夜都没有失效 → 保持 25 分钟不变，在 `docs/community-PR-checklist.md` 里记一句「保活观察：一夜无失效，25 分钟够用」。

- [ ] **Step 5: 停掉脚本**

```bash
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$_.CommandLine -like '*keepalive-probe*' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force }"
```

---

## 收尾（全部任务完成后）

- [ ] `node --test` 全绿（预期 139 个测试：134 基线 + 5 个新增）
- [ ] `"$HOME/.cache/magpie/bun/1.4.5/magpie-bun.exe" test` 全绿（双运行时）
- [ ] `cd /tmp/mcp_plugins && cp -r "D:/桌面/AI coding/magpie-SEUchat/community/seu-chat" packages/seu-chat && "$HOME/.cache/magpie/bun/1.4.5/magpie-bun.exe" scripts/check.mjs seu-chat` → 输出 `✓ seu-chat`；然后 `rm -rf packages/seu-chat`
- [ ] `git status` 干净，`git log --oneline` 有 6 条新提交
- [ ] 推送到 `https://github.com/suisanpiaofeng/magpie-seu-chat` 的 `main`（本机 git 代理不通时用 GitHub API 推）
- [ ] 推到 `suisanpiaofeng/plugins` 的 `seu-chat` 分支（对应社区 PR #1628），路径 `packages/seu-chat/*`
- [ ] 在 PR #1628 下补一条评论，说明本轮改动：保活由 magpie 续期（不再是 windowless renewal）、模型声明改成 magpie 形状（纯文本）、长度上限提到 85 万字符
