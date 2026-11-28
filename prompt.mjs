// The Gemini web app takes one message, not a chat request. To serve a
// client's chat request through it, the whole request
// (system prompt, tools, every turn) is written into one message, and the
// client's tools are asked for as text: <tool_call>{json}</tool_call>
// blocks, which are read back into OpenAI tool_calls.

const OPEN = "<tool_call>"
const CLOSE = "</tool_call>"

function partText(content) {
  if (content == null) return ""
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return typeof content === "object" ? JSON.stringify(content) : String(content)
  return content
    .map((p) => {
      if (typeof p === "string") return p
      if (p?.type === "text" || p?.type === "input_text") return p.text ?? ""
      if (p?.type === "image_url" || p?.type === "input_image" || p?.type === "image") return "[image omitted: only text reaches this model]"
      if (p?.type === "file" || p?.type === "input_file") return "[file omitted: only text reaches this model]"
      return p?.text ?? ""
    })
    .join("")
}

function toolLine(t) {
  const f = t?.function ?? t
  if (!f?.name) return null
  const desc = String(f.description ?? "").trim()
  const params = f.parameters ? JSON.stringify(f.parameters) : "{}"
  return `## ${f.name}\n${desc ? desc + "\n" : ""}Arguments (JSON Schema): ${params}`
}

function callText(c) {
  const f = c?.function ?? c
  let args = f?.arguments ?? {}
  if (typeof args === "string") {
    try { args = JSON.parse(args || "{}") } catch {}
  }
  return OPEN + JSON.stringify({ name: f?.name, arguments: args }) + CLOSE
}

// choice reads tool_choice into what the prompt asks of the model.
function choice(body, names) {
  const c = body.tool_choice
  if (c === "none") return { off: true }
  if (c === "required") return { must: true }
  const name = c?.function?.name ?? c?.name
  if (name && names.includes(name)) return { must: true, only: name }
  return {}
}

// flatten writes an OpenAI chat request as one message.
export function flatten(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const tools = (Array.isArray(body?.tools) ? body.tools : []).map((t) => ({ line: toolLine(t), name: (t?.function ?? t)?.name })).filter((t) => t.line)
  const ch = choice(body ?? {}, tools.map((t) => t.name))
  const useTools = tools.length > 0 && !ch.off
  const out = []
  out.push("You are the language model behind a client application. You cannot run anything yourself and must not use your own tools, web search, files or computer: you only write text.")
  if (useTools) {
    out.push(
      `When an action is needed, reply with one or more blocks of exactly\n${OPEN}{"name": "<tool>", "arguments": {...}}${CLOSE}\nand nothing after them. The caller runs them and sends you the results in the next message. When no action is needed, answer in plain text with no ${OPEN} block.`,
    )
    if (ch.only) out.push(`You must call the tool ${ch.only} now.`)
    else if (ch.must) out.push("You must call at least one tool now.")
  }
  const system = messages.filter((m) => m?.role === "system" || m?.role === "developer").map((m) => partText(m.content).trim()).filter(Boolean)
  if (system.length) out.push("# Instructions from the client\n\n" + system.join("\n\n"))
  if (useTools) out.push("# Tools\n\n" + tools.map((t) => t.line).join("\n\n"))
  if (body?.response_format?.type === "json_object" || body?.response_format?.type === "json_schema") {
    const schema = body.response_format.json_schema?.schema
    out.push("Answer with one JSON value and nothing else." + (schema ? " It must match this JSON Schema: " + JSON.stringify(schema) : ""))
  }
  const names = new Map()
  const turns = []
  for (const m of messages) {
    if (!m || m.role === "system" || m.role === "developer") continue
    if (m.role === "user") turns.push("[user]\n" + partText(m.content))
    else if (m.role === "assistant") {
      const parts = []
      const text = partText(m.content)
      if (text.trim()) parts.push(text)
      for (const c of m.tool_calls ?? []) {
        names.set(c.id, c.function?.name)
        parts.push(callText(c))
      }
      if (parts.length) turns.push("[assistant]\n" + parts.join("\n"))
    } else if (m.role === "tool" || m.role === "function") {
      const n = m.name ?? names.get(m.tool_call_id)
      turns.push(`[tool result${n ? " of " + n : ""}]\n` + partText(m.content))
    }
  }
  out.push("# Conversation so far\n\n" + turns.join("\n\n"))
  out.push("Write the next [assistant] turn now, without the [assistant] label.")
  return out.join("\n\n")
}

// plugins#1114 (qoder's #1113): a reply may write its calls as one JSON
// object in OpenAI's own wire shape, {"tool_calls":[{"name","arguments"}]},
// and ChatSEU's own models (GLM5.3-Flash, Qwen3.8-Flash-Next, measured
// 2026-11-27, 8/8) write one bare call, {"name","arguments"}, instead.
// Both are told apart from text by where they start: a line of its own whose
// object opens with the "tool_calls" key — or, only when the client declared
// tools whose names are given, the "name" key — outside code.
const JSON_KEY = '{"tool_calls"'
const NAME_KEY = '{"name"'
const JSON_AT = /(^|\n)[ \t]*\{\s*"(tool_calls|name)"\s*:/g

// inCode says whether at is inside a ``` fence
const inCode = (text, at) => (text.slice(0, at).match(/```/g)?.length ?? 0) % 2 === 1

// jsonStarts are where each such object's "{" is, outside code. A bare
// {"name"… object only counts when toolNames came along (the client
// declared tools); a JSON-mode answer's own {"name": … stays text.
function jsonStarts(text, toolNames = null) {
  const out = []
  for (const m of text.matchAll(JSON_AT)) {
    const nameShaped = m[2] === "name"
    if (nameShaped && !(Array.isArray(toolNames) && toolNames.length)) continue
    const at = text.indexOf("{", m.index)
    if (!inCode(text, at)) out.push(at)
  }
  return out
}

// jsonEnd is where the JSON value at the start of v ends, -1 while it is
// not whole yet
function jsonEnd(v) {
  let depth = 0
  let str = false
  for (let k = 0; k < v.length; k++) {
    const c = v[k]
    if (str) {
      if (c === "\\") k++
      else if (c === '"') str = false
    } else if (c === '"') str = true
    else if (c === "{" || c === "[") depth++
    else if (c === "}" || c === "]") {
      if (--depth === 0) return k + 1
    }
  }
  return -1
}

// jsonCalls reads a whole {"tool_calls": […]} object as its calls, or one
// bare {"name", "arguments"} object as that call — or null when it isn't
// one the plugin can read whole (it stays text). A bare {"name" object is
// only a call when the client declared tools and name is one of them.
function jsonCalls(v, toolNames = null) {
  let f
  try { f = JSON.parse(v) } catch { return null }
  const list = f?.tool_calls
  if (Array.isArray(list) && list.length) {
    const calls = []
    for (const e of list) {
      const fn = e?.function ?? e
      let args = fn?.arguments ?? {}
      if (typeof args === "string") {
        try { args = JSON.parse(args) } catch { return null }
      }
      const name = String(fn?.name ?? "").trim()
      if (!name || !args || typeof args !== "object" || Array.isArray(args)) return null
      calls.push({ name, arguments: JSON.stringify(args) })
    }
    return calls
  }
  const name = String(f?.name ?? "").trim()
  if (!name) return null
  if (Array.isArray(toolNames) && toolNames.length && !toolNames.includes(name)) return null
  let raw = f?.arguments ?? f?.parameters
  // glm/qwen drift: some replies write the arguments flat on the object
  // ("{"name":"bash","command":"ls"}") with no arguments key at all —
  // seen 2026-11-28 on a long, tool-heavy context. When tools were declared
  // (so name is already checked against them) the rest of the object is the
  // arguments. Without declared tools a flat read would swallow a JSON-mode
  // answer's own fields, so it stays text there.
  if (raw === undefined || raw === null) {
    if (!(Array.isArray(toolNames) && toolNames.length)) return null
    const rest = { ...f }
    for (const k of ["name", "id", "type", "index", "tool_calls", "function"]) delete rest[k]
    if (!Object.keys(rest).length) return null
    raw = rest
  }
  let args = raw
  if (typeof args === "string") {
    try { args = JSON.parse(args) } catch { return null }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return null
  return [{ name, arguments: JSON.stringify(args) }]
}

// heldFrom is where text stops being safe to show while it streams: the
// first <tool_call>, {"tool_calls" line or — when tools were declared —
// {"name" line, or a tail that could be the start of one.
export function heldFrom(text, toolNames = null) {
  let at = text.indexOf(OPEN)
  const keys = [JSON_KEY, ...(Array.isArray(toolNames) && toolNames.length ? [NAME_KEY] : [])]
  let j
  for (const start of jsonStarts(text, toolNames)) {
    if (j === undefined || start < j) j = start
  }
  if (j !== undefined && (at < 0 || j < at)) at = text.lastIndexOf("\n", j) + 1
  if (at >= 0) return at
  const nl = text.lastIndexOf("\n")
  const line = text.slice(nl + 1)
  const bare = line.replace(/\s+/g, "")
  if (bare && keys.some((k) => k.startsWith(bare)) && !inCode(text, nl + 1)) return nl + 1
  let held = keys
  for (let n = Math.min(OPEN.length - 1, text.length); n > 0; n--) if (OPEN.startsWith(text.slice(-n))) return text.length - n
  for (let n = Math.min(Math.max(...held.map((k) => k.length)) - 1, text.length); n > 0; n--) {
    if (held.some((k) => k.startsWith(text.slice(-n)))) return text.length - n
  }
  return text.length
}

// parseCall reads what a <tool_call> block holds: {"name","arguments"}
// JSON — or, as GLM writes it on its own (glm-5.3-flash on ChatSEU, a long
// context, 2026-11-27), function-call syntax: ask_question({"questions":
// [...]}) , with the closing tag left off. There name is what precedes the
// "(" and the arguments are the object it opens, read to the object's end.
function parseCall(raw) {
  let s = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim()
  const fn = s.match(/^([A-Za-z_][\w.-]*)\s*\(/)
  if (fn) {
    const at = fn[0].length
    const end = jsonEnd(s.slice(at))
    if (end < 0) return null
    let args
    try { args = JSON.parse(s.slice(at, at + end)) } catch { return null }
    if (!args || typeof args !== "object" || Array.isArray(args)) return null
    return { name: fn[1], arguments: JSON.stringify(args) }
  }
  let v
  try { v = JSON.parse(s) } catch { return null }
  if (Array.isArray(v)) v = v[0]
  const name = v?.name ?? v?.function?.name ?? v?.tool
  if (typeof name !== "string" || !name) return null
  let args = v.arguments ?? v.parameters ?? v.input ?? v.args ?? v.function?.arguments ?? {}
  if (typeof args === "string") {
    try { args = JSON.parse(args) } catch {}
  }
  return { name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) }
}

// parse splits a finished reply into its text and tool calls. A block that
// isn't a call it can read stays in the text, so nothing the model wrote is
// lost. An unclosed last block is read to the end. toolNames (the names of
// the tools the client declared) lets a bare {"name", "arguments"} object
// be read as that call.
export function parse(text, newId = () => "call_" + Math.random().toString(36).slice(2, 14), toolNames = null) {
  const calls = []
  const lifted = []
  let rest = ""
  let i = 0
  while (i < text.length) {
    const at = text.indexOf(OPEN, i)
    if (at < 0) { rest += text.slice(i); break }
    rest += text.slice(i, at)
    const end = text.indexOf(CLOSE, at + OPEN.length)
    const raw = text.slice(at + OPEN.length, end < 0 ? text.length : end)
    const call = parseCall(raw)
    if (call) calls.push({ id: newId(), type: "function", function: call })
    else rest += text.slice(at, end < 0 ? text.length : end + CLOSE.length)
    i = end < 0 ? text.length : end + CLOSE.length
  }
  // a whole {"tool_calls":[…]} object — or a bare {"name","arguments"} one
  // when tools were declared — on a line of its own is its calls
  for (const at of jsonStarts(rest, toolNames).reverse()) {
    const end = jsonEnd(rest.slice(at))
    const got = end < 0 ? null : jsonCalls(rest.slice(at, at + end), toolNames)
    if (!got) continue
    lifted.unshift(...got)
    rest = rest.slice(0, at) + rest.slice(at + end)
  }
  for (const c of lifted) calls.push({ id: newId(), type: "function", function: c })
  // fences left empty around a call (```xml … ```) are not text
  const cleaned = calls.length ? rest.replace(/```[a-z]*\s*```/gi, "") : rest
  return { text: calls.length ? cleaned.trim() : rest, calls, raw: rest }
}
