// community/seu-chat/ 是从根目录生成的，不要手改。运行：bun scripts/sync-community.mjs
// 1) 复制源码（根目录 → community/seu-chat/），写出一律 LF
// 2) opencode2.mjs 用 --offline 时取 reference/upstream-opencode2.mjs，
//    否则从上游 main 取；两种都要和基准逐字节一致
// 3) 校验 package.json 的 files 覆盖所有非测试源文件
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from "node:fs"
import { join, dirname, basename } from "node:path"

const root = process.argv.includes("--root") ? process.argv[process.argv.indexOf("--root") + 1] : process.cwd()
const offline = process.argv.includes("--offline")
const SRC = ["index.mjs", "seu.mjs", "sse.mjs", "prompt.mjs", "openai.mjs", "browser.mjs", "probe.mjs", "opencode.mjs", "errors.mjs", "README.md"]
const TESTS = ["index.test.mjs", "seu.test.mjs", "sse.test.mjs", "prompt.test.mjs", "openai.test.mjs", "browser.test.mjs", "probe.test.mjs"]
const DEST = join(root, "community", "seu-chat")
const lf = (b) => Buffer.from(String(b).replace(/\r\n/g, "\n"))

function copyTree(from, to) {
  let n = 0
  for (const name of readdirSync(from)) {
    const s = join(from, name)
    if (statSync(s).isDirectory()) {
      if (name === "local") continue
      mkdirSync(join(to, name), { recursive: true })
      n += copyTree(s, join(to, name))
    } else {
      mkdirSync(dirname(join(to, name)), { recursive: true })
      writeFileSync(join(to, name), lf(readFileSync(s)))
      n++
    }
  }
  return n
}

let count = 0
for (const f of [...SRC, ...TESTS]) {
  const from = join(root, f)
  if (!existsSync(from)) throw new Error(`missing source: ${from}`)
  mkdirSync(dirname(join(DEST, f)), { recursive: true })
  writeFileSync(join(DEST, f), lf(readFileSync(from)))
  count++
}
count += copyTree(join(root, "testdata"), join(DEST, "testdata"))

// opencode2.mjs：上游模板的逐字节副本
const canon = offline
  ? readFileSync(join(root, "reference", "upstream-opencode2.mjs"))
  : await fetch("https://raw.githubusercontent.com/magpie-community/plugins/main/scripts/opencode2.mjs", { signal: AbortSignal.timeout(15000) }).then(async (r) => {
      if (!r.ok) throw new Error(`fetch opencode2.mjs: HTTP ${r.status}`)
      return Buffer.from(await r.arrayBuffer())
    })
writeFileSync(join(DEST, "opencode2.mjs"), lf(canon))
count++

// files 字段必须覆盖所有非测试源文件
const pkgPath = join(DEST, "package.json")
if (!existsSync(pkgPath)) throw new Error(`missing ${pkgPath}: 首次请手工建立 community/seu-chat/package.json`)
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
const files = Array.isArray(pkg.files) ? pkg.files : []
const shipped = ["index.mjs", "opencode.mjs", "opencode2.mjs", "sse.mjs", "seu.mjs", "prompt.mjs", "openai.mjs", "browser.mjs", "probe.mjs", "errors.mjs", "README.md", "LICENSE"]
for (const f of shipped) {
  if (!files.some((g) => g === f || f.startsWith(g.replace(/\/?$/, "/")))) throw new Error(`package.json files 缺少 ${f}`)
}

// version 由根目录决定（根目录是唯一源）
const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
pkg.version = rootPkg.version
writeFileSync(pkgPath, lf(JSON.stringify(pkg, null, 2) + "\n"))

console.log(`synced ${count} files to community/seu-chat (opencode2 ${canon.length}B, ${offline ? "offline" : "online"})`)
