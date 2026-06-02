import type { RiskLevel, ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { ToolRegistry } from "../tools/registry.js"
import { ToolRunner } from "../tools/runner.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

const definitions: ToolDefinition[] = [
  {
    name: "read_file",
    description: "Read a local file.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "delete_file",
    description: "Delete a local file.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
]

const risk: Record<string, RiskLevel> = {
  read_file: "low",
  delete_file: "high",
}

const registry = new ToolRegistry(definitions, risk)
const runner = new ToolRunner({
  registry,
  routers: {
    read_file: async (_name, input): Promise<ToolResult> => ({
      success: true,
      data: { path: input["path"], content: "hello" },
    }),
  },
  isDynamicTool: () => false,
  executeDynamic: async () => ({ success: false, error: "not used" }),
})

{
  const result = await runner.execute("read_file", { path: "notes.txt" })
  assert(result.success === true, "read_file should succeed")
  assert(result.action?.toolName === "read_file", "runner should attach action envelope")
  assert(result.action?.risk === "low", "runner should attach risk")
  pass("runner wraps successful tool result")
}

{
  const result = await runner.execute("missing_tool", {})
  assert(result.success === false, "unknown tool should fail")
  assert(result.action?.toolName === "missing_tool", "unknown tool should still get action envelope")
  pass("runner wraps unknown tool failure")
}

{
  const approval = await runner.requireApprovals([{ name: "delete_file", input: { path: "notes.txt" } }])
  assert(approval.allowed === false, "high-risk delete should require approval and deny without callback")
  pass("runner gates approval-required tool")
}
