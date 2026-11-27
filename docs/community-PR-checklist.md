# 提交到 magpie-community/plugins 的操作清单

> 2026-11-27 已提交 PR：https://github.com/magpie-community/plugins/pull/1628（分支 suisanpiaofeng/plugins:seu-chat）。合并后插件出现在 magpie 的 Plugins › Discover。独立仓库：https://github.com/suisanpiaofeng/magpie-seu-chat

包已按社区规范准备好，位于本项目的 `community/seu-chat/`，并通过了社区仓库的官方校验（`bun scripts/check.mjs`：registry ✓ 包加载 ✓ opencode2 字节一致 ✓）与双运行时测试（node --test 与 bun test 均 58/58）。

## 一次性准备

1. 确认 GitHub 已登录（`gh auth status`，没有装 gh 就用网页操作，见下面备选）。
2. Fork https://github.com/magpie-community/plugins 到你的账号。

## 提交步骤（命令行）

```sh
# 1. 克隆你的 fork
gh repo clone <你的用户名>/plugins magpie-community-plugins
cd magpie-community-plugins
git checkout -b seu-chat

# 2. 拷入包
cp -r "D:/桌面/AI coding/magpie-SEUchat/community/seu-chat" packages/seu-chat

# 3. 在 registry.json 的 plugins 数组里加入下面这条（保持字母序无所谓，数组末尾即可）
```

registry.json 新增条目（已按 `scripts/registry.mjs` 的字段校验写好）：

```json
{
  "package": "@magpie-community/opencode-seu-chat-auth",
  "name": "ChatSEU",
  "providers": ["seu-chat"],
  "community": true,
  "summary": {
    "en": "ChatSEU (chatseu.seu.edu.cn), Southeast University's on-campus model chat web app, with your university SSO signed in through a browser window of its own; GLM5.3-Flash and Qwen3.8-Flash-Next, streamed, with text tool calls.",
    "zh": "东南大学校园模型聊天网页 ChatSEU（chatseu.seu.edu.cn）：在插件自己的浏览器窗口里登录统一认证即可使用 GLM5.3-Flash 与 Qwen3.8-Flash-Next，流式输出、文本工具调用，读完即删不留历史。"
  }
}
```

```sh
# 4. 跑社区仓库的校验（需要 bun；magpie 自带：%USERPROFILE%\.cache\magpie\bun\1.4.5\magpie-bun.exe）
bun scripts/check.mjs seu-chat          # 应输出 ✓ registry.json ✓ seu-chat
cd packages/seu-chat && bun test        # 应 58 pass 0 fail
cd ../..

# 5. 提交并推送
git add packages/seu-chat registry.json
git commit -m "add ChatSEU (seu-chat): Southeast University's campus chat web app as a provider"
git push -u origin seu-chat
gh pr create --title "Add ChatSEU (seu-chat): Southeast University's campus chat web app as a provider" --body-file <PR正文>
```

没有 `gh` 时：第 1/5 步在网页上完成（Fork 按钮 → Code → 复制地址手动 clone；push 后网页上打开 PR）。

## PR 正文模板

> **What**: adds `packages/seu-chat`, provider id `seu-chat` — ChatSEU (chatseu.seu.edu.cn), Southeast University's on-campus model chat web app (GLM5.3-Flash, Qwen3.8-Flash-Next).
>
> **How it works**: browser sign-in through the plugin's own profile (like gemini-web), cookies read back over the browser's local DevTools endpoint and verified against the site's own `userInfo` endpoint; each request is one streamed call to the app's own streamchat endpoint with the whole OpenAI request flattened into one message (like gemini-web/doubao-work); the conversation is deleted server-side when the reply ends. Tool calls: models answer in bare JSON (`{"name","arguments"}`), lifted only when the client declared tools. The sign-in is kept alive through magpie's own renewal (auth.refresh + a 25-minute expiry, as the site's session times out on idle).
>
> **Safety**: zero dependencies; no data leaves the machine except calls to chatseu.seu.edu.cn itself; never reads the user's everyday browser profile; never stores or fills SSO passwords; no captcha handling; does not touch the site's API-key endpoints. Protocol reverse-engineered from the site frontend on 2026-11-27 — unofficial, may break.
>
> **Tests**: `bun test` in the package (58 tests, node --test also passes); `scripts/check.mjs seu-chat` green. Acceptance against the live site: sign-in, `provider test`, gateway streaming and tool_calls all verified 2026-11-27.
>
> **New to npm**: yes — `@magpie-community/opencode-seu-chat-auth` has never been published; magpie will serve it from the dist branch until an owner publishes the first version (README, Publishing).

## 合并之后

- 合并不等于上架 npm：社区用 GitHub Actions 信任发布，**新包的第一版要由 @magpie-community 的所有者手动发**（`scripts/publish.sh`）；在那之前 magpie 会从 dist 分支拉包，Discover 里照样能装能用，只是 `npm view` 查不到。
- 出现在 Discover 的数据源是 registry.json（jsDelivr 直读 GitHub），所以 **PR 合并后即可搜索到**（搜 ChatSEU / seu-chat / 东南大学）。
- 之后包有更新：改 `community/seu-chat/` → 复制进 fork → bump version → PR。

## 维护者审核要点（我们已自查过）

- `docs/contributors.md` 的「Look for harm first」：无新增依赖、无遥测、凭据不出本机、不碰 `.github/`/发布脚本、不是中转/分销地址 —— 全部通过。
- 与已收录的 `gemini-web`、`trae`、`astudio` 同类（自有 profile 浏览器登录），有直接先例。
- 需要留意的差异：目标是一个校园内部服务（非公开商业服务），README 已写明非官方与风险自担。
