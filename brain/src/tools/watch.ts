// File system watcher + process monitor — the "always watching" capability.
// Uses chokidar for file events, polling for process state.
// Feeds signals into the context buffer so the Gate can react.
import chokidar, { type FSWatcher } from "chokidar"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { pushSignal } from "../context/buffer.js"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

const exec = promisify(execFile)
const activeWatchers = new Map<string, FSWatcher>()
const watchedProcesses = new Map<string, { pid?: number; command: string; intervalId: ReturnType<typeof setInterval> }>()

export const watchToolDefinitions: ToolDefinition[] = [
  {
    name: "watch_path",
    description:
      "Watch a file or directory for changes. Marrow will be notified when files are created, modified, or deleted. Use for monitoring build output, log files, project directories.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path to watch" },
        recursive: {
          type: "boolean",
          description: "Watch subdirectories recursively (default: true)",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "unwatch_path",
    description: "Stop watching a previously watched path.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to stop watching" },
      },
      required: ["path"],
    },
  },
  {
    name: "watch_process",
    description:
      "Monitor a running process by name or PID. Marrow will notify you when it crashes, exits, or produces output.",
    parameters: {
      type: "object",
      properties: {
        processName: {
          type: "string",
          description: "Process name to watch (e.g. 'node', 'python3')",
        },
        notifyOnCrash: {
          type: "boolean",
          description: "Alert when process exits unexpectedly (default: true)",
        },
      },
      required: ["processName"],
    },
  },
  {
    name: "run_shell_streaming",
    description:
      "Run a long-running shell command and pipe its output into Marrow's context in real time. Use for builds, deploys, test runs — anything that produces live output.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Command to run" },
        args: {
          type: "array",
          description: "Arguments",
          items: { type: "string" },
        },
        cwd: { type: "string", description: "Working directory (optional)" },
      },
      required: ["command", "args"],
    },
  },
]

export async function executeWatchTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  switch (name) {
    case "watch_path": {
      const path = input["path"] as string
      const recursive = (input["recursive"] as boolean | undefined) ?? true

      if (activeWatchers.has(path)) {
        return { success: true, data: `Already watching ${path}` }
      }

      const watcher = chokidar.watch(path, {
        ignoreInitial: true,
        ignored: /(node_modules|\.git|\.DS_Store)/,
      })

      watcher.on("change", (filePath) => {
        pushSignal({ type: "file_opened", value: `changed: ${filePath}`, timestamp: Date.now() })
      })
      watcher.on("add", (filePath) => {
        pushSignal({ type: "file_opened", value: `created: ${filePath}`, timestamp: Date.now() })
      })
      watcher.on("unlink", (filePath) => {
        pushSignal({ type: "file_opened", value: `deleted: ${filePath}`, timestamp: Date.now() })
      })

      activeWatchers.set(path, watcher)
      return { success: true, data: `Watching ${path}` }
    }

    case "unwatch_path": {
      const path = input["path"] as string
      const watcher = activeWatchers.get(path)
      if (!watcher) return { success: false, error: `Not watching ${path}` }
      await watcher.close()
      activeWatchers.delete(path)
      return { success: true, data: `Stopped watching ${path}` }
    }

    case "watch_process": {
      const processName = input["processName"] as string
      const notifyOnCrash = (input["notifyOnCrash"] as boolean | undefined) ?? true

      if (watchedProcesses.has(processName)) {
        return { success: true, data: `Already watching ${processName}` }
      }

      let wasRunning = false

      const intervalId = setInterval(async () => {
        try {
          const isWin = process.platform === "win32"
          const { stdout } = isWin
            ? await exec("tasklist", ["/FI", `IMAGENAME eq ${processName}.exe`, "/NH"])
            : await exec("pgrep", ["-x", processName])

          const isRunning = isWin
            ? stdout.toLowerCase().includes(processName.toLowerCase())
            : stdout.trim().length > 0

          if (wasRunning && !isRunning && notifyOnCrash) {
            pushSignal({
              type: "terminal_output",
              value: `CRASH: ${processName} stopped unexpectedly`,
              timestamp: Date.now(),
            })
          }

          wasRunning = isRunning
        } catch {
          // pgrep exits non-zero when process not found — that's fine
          if (wasRunning && notifyOnCrash) {
            pushSignal({
              type: "terminal_output",
              value: `CRASH: ${processName} stopped`,
              timestamp: Date.now(),
            })
          }
          wasRunning = false
        }
      }, 3000)

      watchedProcesses.set(processName, { command: processName, intervalId })
      return { success: true, data: `Watching process: ${processName}` }
    }

    case "run_shell_streaming": {
      const command = input["command"] as string
      const args = (input["args"] as string[] | undefined) ?? []
      const cwd = input["cwd"] as string | undefined

      return new Promise((resolve) => {
        const { spawn } = require("node:child_process") as typeof import("node:child_process")
        const proc = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
        const outputLines: string[] = []

        proc.stdout?.on("data", (chunk: Buffer) => {
          const line = chunk.toString()
          outputLines.push(line)
          pushSignal({ type: "terminal_output", value: line.slice(0, 500), timestamp: Date.now() })
        })

        proc.stderr?.on("data", (chunk: Buffer) => {
          const line = chunk.toString()
          outputLines.push(`STDERR: ${line}`)
          pushSignal({ type: "terminal_output", value: `ERR: ${line.slice(0, 300)}`, timestamp: Date.now() })
        })

        proc.on("close", (code) => {
          resolve({
            success: code === 0,
            data: { exitCode: code, output: outputLines.slice(-50).join("") },
            ...(code !== 0 ? { error: `Exited with code ${code}` } : {}),
          })
        })

        proc.on("error", (err) => {
          resolve({ success: false, error: err.message })
        })
      })
    }

    default:
      return { success: false, error: `Unknown watch tool: ${name}` }
  }
}

export function stopAllWatchers(): void {
  for (const watcher of activeWatchers.values()) watcher.close()
  activeWatchers.clear()
  for (const { intervalId } of watchedProcesses.values()) clearInterval(intervalId)
  watchedProcesses.clear()
}
