# ChatSEU web app (chatseu.seu.edu.cn)

English | [简体中文](#中文)

**This is not a model API.** It is ChatSEU, Southeast University's on-campus
model chat web app, used the way the app's own page uses it. Text, tool calls
and streaming; no images or attachments. Unofficial: the site can change or
restrict it at any time, and use is at your own risk.

In [magpie](https://usemagpie.ai) and [OpenCode](https://opencode.ai) this is
the provider `seu-chat`, served to every agent on magpie's gateway.

## How it works

1. **Sign in.** "在单独的浏览器窗口登录东南大学统一认证" opens Chrome (or Edge)
   with a profile of the plugin's own, under
   `%LOCALAPPDATA%\magpie\seu-chat-browser` on Windows
   (`~/.config/magpie/seu-chat-browser` elsewhere). You sign in to the
   university SSO there yourself; the plugin never sees your password. Once
   the page lands back on ChatSEU, the plugin reads the chatseu.seu.edu.cn
   cookies through that browser's DevTools endpoint on 127.0.0.1 and closes
   the window. Your everyday browser is not touched.

   "粘贴 Cookie" is the fallback: paste the whole Cookie line from any signed-in
   browser. Needs Chrome or Edge installed (`SEU_CHAT_BROWSER` overrides the
   path; Safari won't do).

2. **Each request** is one `POST /api/chat/streamchat` with the whole request
   (system, tools, every turn) inline as one message in a fresh conversation,
   read as it streams and given back as an OpenAI chat completion (SSE or
   whole). The conversation is deleted when it ends, so nothing is kept in
   your ChatSEU history.

3. **Tools** are described to the model as text; both models reliably answer
   with a JSON call (measured 8/8 on 2026-11-27), which the plugin reads back
   as `tool_calls`. Tools run on your machine; the site only sees text.

4. **Keeping the sign-in.** The site's session times out on idle (measured: a
   sign-in left for a few hours is gone while the cookie itself lasts 24
   hours). So the sign-in is stored with an expiry 25 minutes out and the
   plugin offers `auth.refresh`: magpie's gateway touches the site's
   `userInfo` with the stored cookies before it comes due and extends the
   expiry again. **While magpie runs, the sign-in stays valid**; after magpie
   has been off for longer than the site's idle timeout you sign in again
   (one click, in the window). The CAS ticket is cleared when the browser
   closes, so a windowless renewal cannot work here.

## Models

| id | name in the app | code |
| --- | --- | --- |
| `glm-5.3-flash` | GLM5.3-Flash | 4 |
| `qwen3.8-flash-next` | Qwen3.8-Flash-Next | 3 |

The app's own picker shows these two. The list can be overridden or extended
through the plugin's options (`code` is the number the app sends upstream):

```sh
magpie plugin options magpie-seu-chat '{"models":[{"id":"glm-5.3-flash","name":"GLM5.3-Flash","code":4}]}'
```

## Limits

- Text only: images and files in a request are left out.
- One request at a time per account (the site's limits are unknown; this is
  the conservative setting).
- Context limit (measured 2026-11-27, both models): about 900,000 characters / 280K tokens. The plugin declares 200K tokens and refuses past 850,000 characters; past the site's limit it answers an empty reply, which the plugin turns into `413 prompt is too long` so the agent compacts.
- Usage is estimated from character counts; the site reports no token counts.

## Install

```sh
magpie plugin add <folder or npm package>
magpie plugin login seu-chat
magpie provider test seu-chat
```

Environment variables: `SEU_CHAT_BROWSER` (browser path), `SEU_CHAT_PROFILE`
(where the profiles live).

## Risks and what it does not do

- The protocol was read off the site's frontend on 2026-11-27; a redesign
  breaks it.
- Follow your university's IT rules; misuse is on you.
- The plugin never reads your everyday browser's data, never stores or fills
  your SSO password, never solves captchas, and never touches the site's API
  key approval endpoints.
- If the SSO refuses a browser with a DevTools port open, the window method
  fails — use the pasted-Cookie method and please file an issue.

---

## 中文

**这不是模型 API**，而是东南大学的校园模型聊天网页 ChatSEU，按网页自己的方式调用。文本、工具调用、流式输出都有；图片和附件不支持：发图会被换成占位符（`[image omitted: only text reaches this model]`），不报错但图不会到模型——请让 agent 拒绝图片请求。非官方：站点可以随时改动或限制，使用风险自担。

在 [magpie](https://usemagpie.ai) 和 [OpenCode](https://opencode.ai) 里把
ChatSEU 变成一个供应商 `seu-chat`，所有接在 magpie 网关上的 agent 都能用。

### 它怎么工作

1. **登录**。「在单独的浏览器窗口登录东南大学统一认证」会打开一个
   Chrome/Edge 窗口——插件专属的配置（Windows 在
   `%LOCALAPPDATA%\magpie\seu-chat-browser`），不碰你平时的浏览器。你在里面
   用学工号过统一认证（密码、验证码都在那个窗口里输入，插件看不见），登录
   完成、跳回 ChatSEU 后窗口自动关闭，插件经本机 127.0.0.1 的 DevTools
   接口读回 chatseu.seu.edu.cn 的 cookie 并关窗。

   「粘贴 Cookie」是备选：从任何已登录浏览器里复制整行 Cookie 也可以。
   需要本机装有 Chrome 或 Edge（`SEU_CHAT_BROWSER` 可指定路径；Safari 不行）。

2. **每个请求**把整段 OpenAI 请求（system、历史、工具）压成一条消息，
   `POST /api/chat/streamchat` 新开一个对话，读它 SSE 的回复，边读边翻成
   OpenAI chat completion（SSE 或整段）。读完就把那条对话删掉，不在你的
   ChatSEU 历史里留痕。

3. **工具调用**。客户端声明的工具以文本方式描述给模型；两个模型都会用
   JSON 回出调用（2026-11-27 实测 8/8 回出正确调用），插件解析回标准
   `tool_calls`。工具在本地执行，学校那边看到的只是文本。

4. **保持登录**。ChatSEU 的会话按空闲超时作废。登录时写一个 25 分钟后的到期时间并提供 `auth.refresh`，magpie 网关在到期前用存的 cookie 碰一次 `userInfo` 续期。**只要 magpie 开着，登录就一直有效**。

### 模型

`glm-5.3-flash`（网页里的 GLM5.3-Flash，code 4）和
`qwen3.8-flash-next`（Qwen3.8-Flash-Next，code 3）。网页前端只露出这两个；
模型表可以用 magpie 的插件选项覆盖或追加，见上面的英文节。

### 限制

- 文本进、文本出：请求里的图片和文件不会发出。
- 每个账号同时一个请求（站点限额未知，保守起见）。
- 上下文上限（实测 2026-11-27，两个模型一致）：约 90 万字符 / 28 万 token。插件按 20 万 token 声明、85 万字符（站点实测约 90 万）硬上限；超过站点上限时它回空内容，插件把这改回 `413 prompt is too long`。
- usage 按字符数估算，站点不报 token 数。

### 安装

```sh
magpie plugin add <目录或 npm 包>
magpie plugin login seu-chat               # 选第一种方式，在弹出的窗口里登录
magpie provider test seu-chat              # 验证
```

环境变量：`SEU_CHAT_BROWSER`（浏览器路径）、`SEU_CHAT_PROFILE`（profile 存放目录）。

### 已知风险与不做的事

- 协议是从 2026-11-27 的网页前端逆向的，站点改版就会失效。
- 请遵守学校的信息化规定，违规使用风险自担。
- 插件不读你日常浏览器的任何数据、不保存也不代填统一认证账号密码、不处理
  验证码、不碰站点的密钥审批接口。
- 如果学校的统一认证拒绝在开着调试端口的浏览器里登录，第一种登录方式会
  失败——改用「粘贴 Cookie」，并欢迎提 issue。
