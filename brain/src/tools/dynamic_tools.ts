// Dynamic tool injection — agent writes new tools at runtime, no restart needed.
// Tools are persisted in ~/.marrow/dynamic_tools/ as paired .js + .def.json files.
// allToolDefinitions in index.ts is a mutable array — push to it to expose to agent.

import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"

const dynDir = path.join(os.homedir(), ".marrow", "dynamic_tools")

// Runtime executor registry — populated on load + after register
const _executors = new Map<string, (name: string, input: Record<string, unknown>) => Promise<ToolResult>>()
const _definitions: ToolDefinition[] = []

export function getDynamicToolDefinitions(): ToolDefinition[] { return _definitions }
export function isDynamicTool(name: string): boolean { return _executors.has(name) }
export async function executeDynamic(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const exec = _executors.get(name)
  if (!exec) return { success: false, error: `Dynamic tool not loaded: ${name}` }
  try { return await exec(name, input) } catch (e) { return { success: false, error: `Dynamic tool error: ${String(e)}` } }
}

// Load all persisted dynamic tools on startup
export async function loadDynamicTools(): Promise<void> {
  await fs.mkdir(dynDir, { recursive: true })
  const files = await fs.readdir(dynDir).catch(() => [])
  for (const f of files.filter((f) => f.endsWith(".def.json"))) {
    const name = f.replace(".def.json", "")
    await _loadOne(name).catch((err) => console.error(`[dynamic_tools] Failed to load ${name}:`, err))
  }
  if (_definitions.length > 0)
    console.log(`[dynamic_tools] Loaded ${_definitions.length} dynamic tool(s): ${_definitions.map((d) => d.name).join(", ")}`)
}

async function _loadOne(name: string): Promise<void> {
  const defPath  = path.join(dynDir, `${name}.def.json`)
  const codePath = path.join(dynDir, `${name}.js`)
  const def:  ToolDefinition = JSON.parse(await fs.readFile(defPath,  "utf8"))
  const code: string         =           await fs.readFile(codePath, "utf8")

  // Build executor from JS code via Function constructor (sandboxed to module scope)
  // Code must be: async function execute(name, input) { ... return { success, data } }
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor
  const fn = new AsyncFunction("name", "input", code) as (n: string, i: Record<string, unknown>) => Promise<ToolResult>
  _executors.set(name, fn)
  if (!_definitions.find((d) => d.name === name)) _definitions.push(def)
}

// ── Tool definitions ──────────────────────────────────────────────────────────

export const dynamicToolsToolDefinitions: ToolDefinition[] = [
  {
    name: "register_tool",
    description: "Define and inject a new tool into the running agent at runtime. Provide tool metadata and a JavaScript async function body. The tool is immediately available — no restart needed. Write the code as the BODY of: async function execute(name, input) { ... return { success: true, data: ... } }",
    parameters: {
      type: "object",
      properties: {
        name:        { type: "string", description: "Tool name (snake_case, unique)" },
        description: { type: "string", description: "What this tool does (shown to LLM)" },
        parameters:  { type: "object", description: "JSON Schema parameters object (type:object, properties:{}, required:[])" },
        code:        { type: "string", description: "JavaScript async function BODY (not the full function — just what goes inside)" },
      },
      required: ["name", "description", "parameters", "code"],
    },
  },
  {
    name: "list_dynamic_tools",
    description: "List all dynamically registered tools (agent-created at runtime).",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "remove_dynamic_tool",
    description: "Remove a dynamically registered tool by name.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Tool name to remove" },
      },
      required: ["name"],
    },
  },
]

export async function executeDynamicToolsTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  switch (name) {
    case "register_tool": {
      const tName = (input["name"] as string).trim().replace(/\s+/g, "_").toLowerCase()
      const desc  = input["description"] as string
      const params = input["parameters"] as ToolDefinition["parameters"]
      const body  = input["code"] as string

      // Validate the code compiles
      let exec: (n: string, i: Record<string, unknown>) => Promise<ToolResult>
      try {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor
        exec = new AsyncFunction("name", "input", body) as typeof exec
      } catch (e) {
        return { success: false, error: `Code parse error: ${String(e)}` }
      }

      const def: ToolDefinition = { name: tName, description: desc, parameters: params }

      // Persist
      await fs.mkdir(dynDir, { recursive: true })
      await fs.writeFile(path.join(dynDir, `${tName}.def.json`), JSON.stringify(def, null, 2), "utf8")
      await fs.writeFile(path.join(dynDir, `${tName}.js`), body, "utf8")

      // Register in runtime
      _executors.set(tName, exec)
      const existing = _definitions.findIndex((d) => d.name === tName)
      if (existing >= 0) _definitions[existing] = def
      else               _definitions.push(def)

      // Expose to agent loop's tool list (allToolDefinitions is the mutable array from index.ts)
      const { allToolDefinitions } = await import("./index.js")
      const aidx = allToolDefinitions.findIndex((d) => d.name === tName)
      if (aidx >= 0) allToolDefinitions[aidx] = def
      else           allToolDefinitions.push(def)

      return { success: true, data: { registered: tName, immediately_available: true } }
    }

    case "list_dynamic_tools": {
      return { success: true, data: { tools: _definitions.map((d) => ({ name: d.name, description: d.description })), count: _definitions.length } }
    }

    case "remove_dynamic_tool": {
      const tName = (input["name"] as string).trim()
      _executors.delete(tName)
      const idx = _definitions.findIndex((d) => d.name === tName)
      if (idx >= 0) _definitions.splice(idx, 1)
      await fs.rm(path.join(dynDir, `${tName}.def.json`), { force: true })
      await fs.rm(path.join(dynDir, `${tName}.js`),       { force: true })
      const { allToolDefinitions } = await import("./index.js")
      const aidx = allToolDefinitions.findIndex((d) => d.name === tName)
      if (aidx >= 0) allToolDefinitions.splice(aidx, 1)
      return { success: true, data: `Removed dynamic tool: ${tName}` }
    }

    default:
      return { success: false, error: `Unknown dynamic_tools action: ${name}` }
  }
}
