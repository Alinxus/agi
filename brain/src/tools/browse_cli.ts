import { spawn } from "node:child_process"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

const MAX_OUTPUT = 24_000
const DEFAULT_TIMEOUT_MS = 180_000

export const browseCliToolDefinitions: ToolDefinition[] = [
  {
    name: "browse_cli",
    description:
      "Use the browse.sh Browse CLI for browser skills, low-level browser primitives, screenshots, network/console debugging, and local/cloud browser sessions. Prefer this for website-specific automation when a Browse skill may exist, or when browser_use needs selectors/traces/debug evidence. Requires the `browse` CLI to be installed.",
    parameters: {
      type: "object",
      properties: {
        args: {
          type: "array",
          items: { type: "string" },
          description:
            "Arguments after `browse`, e.g. ['skills','list'], ['skills','add','github.com/get-pr-review'], ['screenshot'], ['click','input#search'], ['type','Apartments in SF'], ['network','--tail'].",
        },
        timeoutMs: {
          type: "number",
          description: "Optional timeout in milliseconds. Defaults to 180000.",
        },
      },
      required: ["args"],
    },
  },
]

export async function executeBrowseCliTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const args = Array.isArray(input["args"]) ? input["args"].map(String).filter(Boolean) : []
  if (args.length === 0) return { success: false, error: "browse_cli requires args, e.g. ['skills','list']" }
  if (args.some((arg) => /[\r\n]/.test(arg))) return { success: false, error: "browse_cli args cannot contain newlines" }

  const timeoutMs = Math.max(5_000, Math.min(600_000, Number(input["timeoutMs"] ?? DEFAULT_TIMEOUT_MS)))

  const bin = process.platform === "win32" ? "browse.cmd" : "browse"
  const result = await runBrowse(bin, args, timeoutMs)
  if (result.missing && process.platform === "win32") {
    const fallback = await runBrowse("browse", args, timeoutMs)
    if (!fallback.missing) return formatResult("browse", args, fallback)
  }
  return formatResult(bin, args, result)
}

function runBrowse(bin: string, args: string[], timeoutMs: number): Promise<{
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  missing: boolean
}> {
  return new Promise((resolve) => {
    let stdout = ""
    let stderr = ""
    let settled = false
    const child = spawn(bin, args, {
      cwd: process.cwd(),
      env: process.env,
      windowsHide: true,
      shell: false,
    })

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill("SIGTERM")
      resolve({ code: null, stdout, stderr, timedOut: true, missing: false })
    }, timeoutMs)
    timer.unref?.()

    child.stdout.on("data", (chunk) => { stdout = appendBounded(stdout, String(chunk)) })
    child.stderr.on("data", (chunk) => { stderr = appendBounded(stderr, String(chunk)) })
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        code: null,
        stdout,
        stderr: err.code === "ENOENT"
          ? "Browse CLI not found. Install with: npm install -g browse"
          : err.message,
        timedOut: false,
        missing: err.code === "ENOENT",
      })
    })
    child.on("close", (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut: false, missing: false })
    })
  })
}

function formatResult(bin: string, args: string[], result: Awaited<ReturnType<typeof runBrowse>>): ToolResult {
  const command = [bin, ...args].join(" ")
  if (result.missing) {
    return {
      success: false,
      error: result.stderr,
      data: {
        command,
        install: "npm install -g browse",
        note: "After installing, use browse_cli for skills, primitives, screenshots, network, console, or cloud sessions.",
      },
    }
  }
  if (result.timedOut) {
    return {
      success: false,
      error: `browse_cli timed out after running: ${command}`,
      data: { command, stdout: result.stdout, stderr: result.stderr },
    }
  }
  return {
    success: result.code === 0,
    ...(result.code === 0 ? {} : { error: `browse exited with code ${result.code}` }),
    data: {
      command,
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
    },
  }
}

function appendBounded(existing: string, chunk: string): string {
  const next = existing + chunk
  if (next.length <= MAX_OUTPUT) return next
  return next.slice(next.length - MAX_OUTPUT)
}
