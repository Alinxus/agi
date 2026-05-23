// Execute code tool - sandboxed Python subprocess with tool RPC.
// Runs Python scripts in isolated subprocess with limited tool access.

import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { spawn } from "child_process"
import { homedir } from "os"
import { join } from "path"

const ALLOWED_TOOLS = ["web_search", "web_extract", "read_file", "write_file", "search_files", "patch", "run_shell"]
const TIMEOUT_MS = 300_000 // 5 min
const MAX_OUTPUT = 50_000

export const executeCodeToolDefinitions: ToolDefinition[] = [
  {
    name: "execute_code",
    description: "Run Python code in a sandboxed subprocess. The code can call a limited set of tools via RPC: " + ALLOWED_TOOLS.join(", ") + ". Use for data analysis, automation, or tasks that benefit programmatic execution. 5 min timeout, 50KB stdout limit.",
    parameters: { type: "object", properties: { code: { type: "string", description: "Python code to execute" }, description: { type: "string", description: "Brief description of what the code does" } }, required: ["code"] },
  },
]

export async function executeCodeTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const code = input["code"] as string
  if (!code) return { success: false, error: "execute_code requires 'code'" }

  const pythonBin = process.env.MARROW_PYTHON ?? "python"
  const sandboxScript = `
import sys, json, os
os.environ = {k: v for k, v in os.environ.items() if not any(s in k.upper() for s in ["KEY","TOKEN","SECRET","PASSWORD"])}
allowed_tools = ${JSON.stringify(ALLOWED_TOOLS)}
def call_tool(name, **kwargs):
    if name not in allowed_tools: raise ValueError(f"Tool {name} not allowed in sandbox")
    print(json.dumps({"tool_call": name, "args": kwargs}), flush=True)
    resp = json.loads(sys.stdin.readline())
    if resp.get("error"): raise RuntimeError(resp["error"])
    return resp.get("result")
exec(compile(${JSON.stringify(code)}, "<sandbox>", "exec"))
`

  return new Promise((resolve) => {
    const proc = spawn(pythonBin, ["-c", sandboxScript], { timeout: TIMEOUT_MS, env: { ...process.env, PYTHONUNBUFFERED: "1" } })
    let stdout = ""
    let stderr = ""
    const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = []

    proc.stdout?.on("data", (d: Buffer) => {
      const text = d.toString()
      for (const line of text.split("\n").filter(Boolean)) {
        try {
          const msg = JSON.parse(line)
          if (msg.tool_call) { toolCalls.push({ name: msg.tool_call, args: msg.args }); proc.stdin?.write(JSON.stringify({ error: null, result: "sandbox tool calls not yet wired" }) + "\n") }
          else { stdout += text }
        } catch { stdout += text }
      }
      if (stdout.length > MAX_OUTPUT) { proc.kill(); resolve({ success: false, error: "Output exceeded " + MAX_OUTPUT + " chars" }) }
    })
    proc.stderr?.on("data", (d: Buffer) => { stderr += d.toString() })
    proc.on("close", (code) => {
      if (code !== 0 && code !== null) resolve({ success: false, error: stderr || "Exit code: " + code, data: { stdout: stdout.slice(0, MAX_OUTPUT), tool_calls: toolCalls } })
      else resolve({ success: true, data: { stdout: stdout.slice(0, MAX_OUTPUT), tool_calls: toolCalls } })
    })
    proc.on("error", (e) => resolve({ success: false, error: String(e) }))
  })
}
