

import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { platform } from "node:process"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

// ── Shell execution helper ────────────────────────────────────────────────────

function runInShell(
  cmd: string,
  cwd?: string,
  timeoutMs = 120_000
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const isWin = platform === "win32"
    const shell = isWin ? (process.env["ComSpec"] ?? "cmd.exe") : "bash"
    const flag  = isWin ? "/c" : "-c"

    let stdout = ""
    let stderr = ""

    const proc = spawn(shell, [flag, cmd], {
      cwd,
      windowsHide: true,
      env: { ...process.env },
    })

    proc.stdout.on("data", (d: Buffer) => { stdout += d.toString(); if (stdout.length > 200_000) stdout = stdout.slice(-200_000) })
    proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); if (stderr.length > 50_000)  stderr = stderr.slice(-50_000) })

    const timer = setTimeout(() => {
      proc.kill()
      resolve({ stdout, stderr: stderr + "\n[timed out]", code: -1 })
    }, timeoutMs)

    proc.on("close", (code) => {
      clearTimeout(timer)
      resolve({ stdout, stderr, code: code ?? 0 })
    })
  })
}

// ── Tool definitions ──────────────────────────────────────────────────────────

export const osToolDefinitions: ToolDefinition[] = [
  {
    name: "read_file",
    description: "Read the contents of a file.",
    parameters: {
      type: "object",
      properties: {
        path:     { type: "string", description: "Absolute or relative file path" },
        encoding: { type: "string", description: "utf8 (default) or base64", enum: ["utf8", "base64"] },
        offset:   { type: "number", description: "Line to start reading from (1-based, optional)" },
        limit:    { type: "number", description: "Max lines to read (optional)" },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description: "Write or append content to a file. Creates parent dirs automatically.",
    parameters: {
      type: "object",
      properties: {
        path:    { type: "string",  description: "Absolute or relative file path" },
        content: { type: "string",  description: "Content to write" },
        append:  { type: "boolean", description: "Append instead of overwrite (default: false)" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "edit_file",
    description: "Replace an exact string in a file. Fails if old_string not found. Preferred over write_file for small edits.",
    parameters: {
      type: "object",
      properties: {
        path:       { type: "string", description: "File path" },
        old_string: { type: "string", description: "Exact text to find and replace" },
        new_string: { type: "string", description: "Replacement text" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
  {
    name: "delete_file",
    description: "Delete a file or directory (recursive).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to delete" },
      },
      required: ["path"],
    },
  },
  {
    name: "move_file",
    description: "Move or rename a file or directory.",
    parameters: {
      type: "object",
      properties: {
        source: { type: "string", description: "Source path" },
        dest:   { type: "string", description: "Destination path" },
      },
      required: ["source", "dest"],
    },
  },
  {
    name: "copy_file",
    description: "Copy a file to a new location.",
    parameters: {
      type: "object",
      properties: {
        source: { type: "string", description: "Source file path" },
        dest:   { type: "string", description: "Destination file path" },
      },
      required: ["source", "dest"],
    },
  },
  {
    name: "list_dir",
    description: "List files and directories at a path.",
    parameters: {
      type: "object",
      properties: {
        path:      { type: "string",  description: "Directory path" },
        recursive: { type: "boolean", description: "List recursively (default: false)" },
      },
      required: ["path"],
    },
  },
  {
    name: "search_files",
    description:
      "Search for files by name pattern OR search file contents by keyword. " +
      "Use glob pattern for file names (e.g. '**/*.ts'), use keyword to grep contents.",
    parameters: {
      type: "object",
      properties: {
        dir:     { type: "string", description: "Directory to search in" },
        pattern: { type: "string", description: "Glob pattern for file names, e.g. '**/*.py'" },
        keyword: { type: "string", description: "Text to search inside files (grep-style)" },
        case_sensitive: { type: "boolean", description: "Case sensitive grep (default: false)" },
      },
      required: ["dir"],
    },
  },
  {
    name: "run_shell",
    description:
      "Run any shell command — git, npm, pip, python, powershell, builds, scripts. " +
      "Full shell: supports pipes, &&, redirects, env vars. " +
      "Examples: 'git clone https://... && cd repo && npm install', " +
      "'python script.py', 'npm run build', 'pip install requests'. " +
      "Use cwd to set working directory.",
    parameters: {
      type: "object",
      properties: {
        command:   { type: "string", description: "Full shell command string" },
        cwd:       { type: "string", description: "Working directory (optional)" },
        timeoutMs: { type: "number", description: "Timeout ms (default: 120000 = 2 min)" },
      },
      required: ["command"],
    },
  },
  {
    name: "open_in_editor",
    description: "Open a file or folder in VS Code (or the default editor).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File or folder to open" },
        line: { type: "number", description: "Line number to jump to (VS Code only)" },
      },
      required: ["path"],
    },
  },
]

// ── Executors ─────────────────────────────────────────────────────────────────

export async function executeOsTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  try {
    switch (name) {

      case "read_file": {
        const filePath = input["path"] as string
        const encoding = (input["encoding"] as BufferEncoding | undefined) ?? "utf8"
        const raw = await fs.readFile(filePath, { encoding })
        const content = typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8")

        const offset = (input["offset"] as number | undefined)
        const limit  = (input["limit"]  as number | undefined)

        if (offset !== undefined || limit !== undefined) {
          const lines = content.split("\n")
          const start = Math.max(0, (offset ?? 1) - 1)
          const end   = limit !== undefined ? start + limit : lines.length
          return { success: true, data: lines.slice(start, end).join("\n") }
        }

        return { success: true, data: content }
      }

      case "write_file": {
        const filePath = input["path"] as string
        const content  = input["content"] as string
        const append   = (input["append"] as boolean | undefined) ?? false
        await fs.mkdir(path.dirname(filePath), { recursive: true })
        if (append) await fs.appendFile(filePath, content, "utf8")
        else        await fs.writeFile(filePath, content, "utf8")
        return { success: true, data: `Written: ${filePath}` }
      }

      case "edit_file": {
        const filePath  = input["path"]       as string
        const oldString = input["old_string"] as string
        const newString = input["new_string"] as string
        const original  = await fs.readFile(filePath, "utf8")
        if (!original.includes(oldString)) {
          return { success: false, error: `old_string not found in ${filePath}` }
        }
        const updated = original.replace(oldString, newString)
        await fs.writeFile(filePath, updated, "utf8")
        return { success: true, data: `Edited: ${filePath}` }
      }

      case "delete_file": {
        const filePath = input["path"] as string
        await fs.rm(filePath, { recursive: true, force: true })
        return { success: true, data: `Deleted: ${filePath}` }
      }

      case "move_file": {
        const src  = input["source"] as string
        const dest = input["dest"]   as string
        await fs.mkdir(path.dirname(dest), { recursive: true })
        await fs.rename(src, dest)
        return { success: true, data: `Moved: ${src} → ${dest}` }
      }

      case "copy_file": {
        const src  = input["source"] as string
        const dest = input["dest"]   as string
        await fs.mkdir(path.dirname(dest), { recursive: true })
        await fs.copyFile(src, dest)
        return { success: true, data: `Copied: ${src} → ${dest}` }
      }

      case "list_dir": {
        const dirPath   = input["path"]      as string
        const recursive = (input["recursive"] as boolean | undefined) ?? false

        async function listRecursive(dir: string, base: string): Promise<string[]> {
          const entries = await fs.readdir(dir, { withFileTypes: true })
          const results: string[] = []
          for (const entry of entries) {
            const rel = path.join(base, entry.name)
            results.push(entry.isDirectory() ? rel + "/" : rel)
            if (recursive && entry.isDirectory()) {
              results.push(...await listRecursive(path.join(dir, entry.name), rel))
            }
          }
          return results
        }

        return { success: true, data: await listRecursive(dirPath, "") }
      }

      case "search_files": {
        const dir       = input["dir"]            as string
        const pattern   = input["pattern"]        as string | undefined
        const keyword   = input["keyword"]        as string | undefined
        const caseSensitive = (input["case_sensitive"] as boolean | undefined) ?? false

        if (keyword) {
          const flag = caseSensitive ? "" : "-i"
          const { stdout } = await runInShell(
            `grep -r ${flag} --include="*" -l "${keyword.replace(/"/g, '\\"')}" .`,
            dir, 15_000
          )
          const files = stdout.trim().split("\n").filter(Boolean)
          // Also get matching lines (up to 50 results)
          const { stdout: lines } = await runInShell(
            `grep -r ${flag} -n --include="*" "${keyword.replace(/"/g, '\\"')}" . | head -50`,
            dir, 15_000
          )
          return { success: true, data: { files, matches: lines.trim() } }
        }

        if (pattern) {
          // Use shell glob via find or powershell
          const isWin = platform === "win32"
          const cmd = isWin
            ? `powershell -Command "Get-ChildItem -Recurse -Filter '${pattern}' | Select-Object -ExpandProperty FullName"`
            : `find . -name "${pattern}" -type f`
          const { stdout } = await runInShell(cmd, dir, 15_000)
          return { success: true, data: stdout.trim().split("\n").filter(Boolean) }
        }

        return { success: false, error: "Provide pattern or keyword" }
      }

      case "run_shell": {
        const command   = input["command"]   as string
        const cwd       = input["cwd"]       as string | undefined
        const timeoutMs = (input["timeoutMs"] as number | undefined) ?? 120_000

        // Check for dangerous commands and request approval if needed
        const { checkCommandDanger, requestApproval } = await import("./approval.js")
        const danger = checkCommandDanger(command)
        if (danger.dangerous) {
          if (danger.autoBlock) {
            return { success: false, error: `Blocked: ${danger.reason}` }
          }
          const approved = await requestApproval(command, danger.reason ?? "dangerous command")
          if (!approved) {
            return { success: false, error: `Command requires approval: ${danger.reason}. User did not approve.` }
          }
        }

        const { stdout, stderr, code } = await runInShell(command, cwd, timeoutMs)
        const out = [stdout, stderr].filter(Boolean).join("\n").trim()
        return {
          success: code === 0,
          data: { output: out.slice(0, 20_000), exitCode: code },
          ...(code !== 0 ? { error: `Exit ${code}: ${stderr.slice(0, 500)}` } : {}),
        }
      }

      case "open_in_editor": {
        const filePath = input["path"] as string
        const line     = input["line"] as number | undefined
        const target   = line ? `${filePath}:${line}` : filePath
        const isWin = platform === "win32"
        const cmd = isWin
          ? `code "${target}"`
          : `code "${target}" || open "${target}"`
        await runInShell(cmd, undefined, 5_000)
        return { success: true, data: `Opened: ${target}` }
      }

      default:
        return { success: false, error: `Unknown OS tool: ${name}` }
    }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}
