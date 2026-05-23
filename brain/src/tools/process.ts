// Background process management — spawn long-running commands and interact with them.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { spawn, type ChildProcess } from "child_process"
import { platform } from "process"

interface ManagedProcess {
  pid: string
  cmd: string
  proc: ChildProcess
  stdout: string
  stderr: string
  exitCode: number | null
  startedAt: number
  newStdout: string  // unread stdout since last poll
  newStderr: string  // unread stderr since last poll
}

const _processes = new Map<string, ManagedProcess>()

function makePid(): string { return Math.random().toString(16).slice(2, 10) }

export const processToolDefinitions: ToolDefinition[] = [
  {
    name: "process",
    description: "Manage background shell processes. spawn: start a long-running command (returns pid); list: show all running processes; read: get new output since last read; write: send text to stdin; kill: terminate a process; wait: block until process exits (max 5min).",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["spawn", "list", "read", "write", "kill", "wait"], description: "Action to perform" },
        pid: { type: "string", description: "Process ID (for read/write/kill/wait)" },
        cmd: { type: "string", description: "Shell command to run (for spawn)" },
        cwd: { type: "string", description: "Working directory (for spawn)" },
        text: { type: "string", description: "Text to send to stdin (for write)" },
        timeout: { type: "number", description: "Timeout in seconds for wait (default 300)" },
      },
      required: ["action"],
    },
  },
]

export async function executeProcessTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const action = input["action"] as string

  if (action === "spawn") {
    const cmd = input["cmd"] as string
    if (!cmd) return { success: false, error: "spawn requires 'cmd'" }
    const cwd = input["cwd"] as string | undefined
    const isWin = platform === "win32"
    const shell = isWin ? (process.env["ComSpec"] ?? "cmd.exe") : "bash"
    const flag = isWin ? "/c" : "-c"
    const pid = makePid()
    const mp: ManagedProcess = { pid, cmd, proc: null as unknown as ChildProcess, stdout: "", stderr: "", exitCode: null, startedAt: Date.now(), newStdout: "", newStderr: "" }
    const proc = spawn(shell, [flag, cmd], { cwd, windowsHide: true, env: { ...process.env } })
    mp.proc = proc
    proc.stdout?.on("data", (d: Buffer) => { const s = d.toString(); mp.stdout += s; mp.newStdout += s })
    proc.stderr?.on("data", (d: Buffer) => { const s = d.toString(); mp.stderr += s; mp.newStderr += s })
    proc.on("close", (code) => { mp.exitCode = code ?? 0; _processes.delete(pid) })
    _processes.set(pid, mp)
    console.log("[process] spawned " + pid + ": " + cmd.slice(0, 60))
    return { success: true, data: { pid, cmd: cmd.slice(0, 80), status: "running" } }
  }

  if (action === "list") {
    const list = [..._processes.values()].map((p) => ({ pid: p.pid, cmd: p.cmd.slice(0, 60), uptime: Math.round((Date.now() - p.startedAt) / 1000) + "s", stdout_bytes: p.stdout.length, running: p.exitCode === null }))
    return { success: true, data: { processes: list, count: list.length } }
  }

  if (action === "read") {
    const pid = input["pid"] as string
    if (!pid) return { success: false, error: "read requires 'pid'" }
    const mp = _processes.get(pid)
    if (!mp) return { success: false, error: "No process with pid: " + pid }
    const out = mp.newStdout; const err = mp.newStderr
    mp.newStdout = ""; mp.newStderr = ""
    return { success: true, data: { pid, stdout: out.slice(-8000), stderr: err.slice(-2000), running: mp.exitCode === null, exit_code: mp.exitCode } }
  }

  if (action === "write") {
    const pid = input["pid"] as string; const text = input["text"] as string
    if (!pid) return { success: false, error: "write requires 'pid'" }
    if (!text) return { success: false, error: "write requires 'text'" }
    const mp = _processes.get(pid)
    if (!mp) return { success: false, error: "No process with pid: " + pid }
    if (mp.exitCode !== null) return { success: false, error: "Process has already exited" }
    mp.proc.stdin?.write(text)
    return { success: true, data: { pid, wrote: text.length + " bytes" } }
  }

  if (action === "kill") {
    const pid = input["pid"] as string
    if (!pid) return { success: false, error: "kill requires 'pid'" }
    const mp = _processes.get(pid)
    if (!mp) return { success: false, error: "No process with pid: " + pid }
    mp.proc.kill()
    _processes.delete(pid)
    return { success: true, data: { pid, killed: true } }
  }

  if (action === "wait") {
    const pid = input["pid"] as string
    if (!pid) return { success: false, error: "wait requires 'pid'" }
    const mp = _processes.get(pid)
    if (!mp) return { success: false, error: "No process with pid: " + pid }
    const timeout = ((input["timeout"] as number) ?? 300) * 1000
    const exitCode = await new Promise<number>((resolve) => {
      const timer = setTimeout(() => { mp.proc.kill(); resolve(-1) }, timeout)
      mp.proc.on("close", (code) => { clearTimeout(timer); resolve(code ?? 0) })
    })
    const out = mp.newStdout; const err = mp.newStderr
    mp.newStdout = ""; mp.newStderr = ""
    return { success: true, data: { pid, exit_code: exitCode, stdout: out.slice(-8000), stderr: err.slice(-2000) } }
  }

  return { success: false, error: "Unknown process action: " + action }
}
