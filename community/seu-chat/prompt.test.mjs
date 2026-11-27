import { test } from "node:test"
import assert from "node:assert/strict"
import { parse, heldFrom } from "./prompt.mjs"

const call_1 = () => "call_1"
const TOOLS = ["get_weather"]

test("裸 JSON 单调用：声明了工具时被读成 tool_calls（ChatSEU 真实形状，8/8 实测）", () => {
  const r = parse('{"name": "get_weather", "arguments": {"city": "北京"}}', call_1, TOOLS)
  assert.equal(r.calls.length, 1)
  assert.equal(r.calls[0].function.name, "get_weather")
  assert.deepEqual(JSON.parse(r.calls[0].function.arguments), { city: "北京" })
  assert.equal(r.text, "")
})

test("裸 JSON 单调用：没声明工具时留在正文里", () => {
  const raw = '{"name": "get_weather", "arguments": {"city": "北京"}}'
  const r = parse(raw, call_1, null)
  assert.equal(r.calls.length, 0)
  assert.equal(r.text, raw)
})

test("裸 JSON：name 不是声明的工具时不.lift", () => {
  const raw = '{"name": "send_email", "arguments": {"to": "x"}}'
  const r = parse(raw, call_1, TOOLS)
  assert.equal(r.calls.length, 0)
})

test("裸 JSON：没有 arguments 不.lift（避免误伤普通 JSON 回答）", () => {
  const raw = '{"name": "Alice", "score": 5}'
  const r = parse(raw, call_1, TOOLS)
  assert.equal(r.calls.length, 0)
})

test("heldFrom：声明工具时扣住行首的 {\"name\"；没声明时不扣", () => {
  // 调用 JSON 独占一行时，行首就被扣住（流式时不把 JSON 当正文吐出）
  const raw = '好的。\n{"name": "get_weather", "arg'
  const lineStart = raw.indexOf("\n") + 1
  assert.equal(heldFrom(raw, TOOLS), lineStart)
  // 没声明工具：这个 {\"name\" 只是普通文本，一行都不扣
  assert.equal(heldFrom(raw, null), raw.length)
})

test("heldFrom：不在行首的 JSON 不扣（原设计：调用独占一行）；普通文本不扣", () => {
  const raw = '答案 {"name": "get_weather"}'
  assert.equal(heldFrom(raw, TOOLS), raw.length)
  assert.equal(heldFrom("普通回答没有调用", TOOLS), "普通回答没有调用".length)
})
