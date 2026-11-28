import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, cpSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"

const BUN = process.execPath

test("sync：复制源码为 LF、opencode2 与基准一致、files 覆盖、version 同步", () => {
  const root = mkdtempSync(join(tmpdir(), "seu-sync-"))
  const here = process.cwd()
  // 造一个最小仓库：源码 + 基准 + community/package.json
  for (const f of ["index.mjs", "seu.mjs", "sse.mjs", "prompt.mjs", "openai.mjs", "browser.mjs", "probe.mjs", "opencode.mjs", "errors.mjs", "README.md", "LICENSE", "package.json", "index.test.mjs", "seu.test.mjs", "sse.test.mjs", "prompt.test.mjs", "openai.test.mjs", "browser.test.mjs", "probe.test.mjs"]) {
    writeFileSync(join(root, f), `// ${f}\r\n`)
  }
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "9.9.9" }))
  cpSync(join(here, "testdata"), join(root, "testdata"), { recursive: true })
  mkdirSync(join(root, "community", "seu-chat"), { recursive: true })
  writeFileSync(join(root, "community", "seu-chat", "package.json"), JSON.stringify({ version: "0.0.0", files: ["index.mjs", "opencode.mjs", "opencode2.mjs", "sse.mjs", "seu.mjs", "prompt.mjs", "openai.mjs", "browser.mjs", "probe.mjs", "errors.mjs", "README.md", "LICENSE"] }))
  mkdirSync(join(root, "reference"), { recursive: true })
  cpSync(join(here, "reference", "upstream-opencode2.mjs"), join(root, "reference", "upstream-opencode2.mjs"))

  execFileSync(BUN, [join(here, "scripts", "sync-community.mjs"), "--offline", "--root", root], { encoding: "utf8" })

  const dest = join(root, "community", "seu-chat")
  for (const f of ["index.mjs", "seu.mjs", "opencode2.mjs", "errors.mjs"]) {
    assert.ok(existsSync(join(dest, f)), `${f} copied`)
    assert.ok(!readFileSync(join(dest, f)).includes("\r"), `${f} is LF`)
  }
  assert.deepEqual(readFileSync(join(dest, "opencode2.mjs")), readFileSync(join(root, "reference", "upstream-opencode2.mjs")))
  assert.equal(JSON.parse(readFileSync(join(dest, "package.json"), "utf8")).version, "9.9.9")
})
