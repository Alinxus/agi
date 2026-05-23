// Coding tools — git, tests, code search, diff apply, diagnostics.
// These give the agent real developer superpowers: understand a codebase,
// make precise changes, run tests, diagnose errors, and commit the result.

import { spawn } from "node:child_process"
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs"
import { join, resolve, dirname, basename } from "node:path"
import { tmpdir } from "node:os"
import { randomUUID } from "node:crypto"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

// ── Shell helper ──────────────────────────────────────────────────────────────

function runCmd(
  cmd: string,
  cwd?: string,
  timeoutMs = 60_000
): Promise<{ out: string; err: string; code: number }> {
  return new Promise((res) => {
    const isWin = process.platform === "win32"
    const shell = isWin ? (process.env["ComSpec"] ?? "cmd.exe") : "bash"
    const flag = isWin ? "/c" : "-c"
    let out = "", err = ""
    const proc = spawn(shell, [flag, cmd], {
      cwd: cwd ?? process.cwd(),
      windowsHide: true,
      env: { ...process.env },
    })
    proc.stdout.on("data", (d: Buffer) => { out += d.toString() })
    proc.stderr.on("data", (d: Buffer) => { err += d.toString() })
    const t = setTimeout(() => { proc.kill(); res({ out, err: err + "\n[timed out]", code: -1 }) }, timeoutMs)
    proc.on("close", (code) => { clearTimeout(t); res({ out, err, code: code ?? 0 }) })
  })
}

function trimOutput(s: string, maxChars = 12_000): string {
  if (s.length <= maxChars) return s
  const half = Math.floor(maxChars / 2)
  return s.slice(0, half) + `\n...[truncated ${s.length - maxChars} chars]...\n` + s.slice(-half)
}

// ── Tool definitions ──────────────────────────────────────────────────────────

export const codingToolDefinitions: ToolDefinition[] = [
  {
    name: "git",
    description: "Comprehensive git operations. Covers the entire git workflow: status, diff, log, commit, push, pull, checkout, branch, stash, reset, blame, show, add, merge, rebase, clone, init, remote.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description: "Git sub-command: status|diff|log|commit|push|pull|fetch|checkout|branch|stash|reset|blame|show|add|merge|rebase|clone|init|remote|tag|cherry-pick|shortlog|count-objects",
          enum: ["status", "diff", "log", "commit", "push", "pull", "fetch", "checkout", "branch", "stash", "reset", "blame", "show", "add", "merge", "rebase", "clone", "init", "remote", "tag", "cherry-pick", "shortlog", "count-objects"],
        },
        path: { type: "string", description: "Working directory containing the git repo (default: cwd)" },
        args: { type: "string", description: "Extra git arguments (e.g. '--all', 'HEAD~3', 'origin main', '--stat')" },
        message: { type: "string", description: "Commit message — required for 'commit' action" },
        files: { type: "array", items: { type: "string" }, description: "Files to stage for 'add' or 'commit'. Omit to stage all changes." },
      },
      required: ["action"],
    },
  },
  {
    name: "run_tests",
    description: "Run the project's test suite. Auto-detects the test command from package.json, pyproject.toml, or Makefile. Pass cmd to override.",
    parameters: {
      type: "object",
      properties: {
        cmd:     { type: "string", description: "Override test command (e.g. 'pytest tests/ -v', 'npm run test:unit')" },
        path:    { type: "string", description: "Project directory (default: cwd)" },
        timeout: { type: "number", description: "Timeout in seconds (default: 120)" },
        filter:  { type: "string", description: "Test filter / pattern (appended to cmd)" },
      },
      required: [],
    },
  },
  {
    name: "code_search",
    description: "Fast code search using ripgrep (rg) or grep fallback. Returns file:line:match results. Essential for navigating large codebases.",
    parameters: {
      type: "object",
      properties: {
        pattern:          { type: "string",  description: "Regex or literal pattern to search for" },
        path:             { type: "string",  description: "Directory to search in (default: cwd)" },
        glob:             { type: "string",  description: "File glob filter e.g. '*.ts', '*.py', '**/*.{ts,tsx}'" },
        case_insensitive: { type: "boolean", description: "Case-insensitive search (default: false)" },
        context:          { type: "number",  description: "Lines of context around each match (default: 0)" },
        max_results:      { type: "number",  description: "Max results (default: 60)" },
        fixed_strings:    { type: "boolean", description: "Treat pattern as a literal string, not regex (default: false)" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "apply_diff",
    description: "Apply a unified diff (patch) to one or more files. The diff must be standard unified diff format (--- a/... +++ b/... @@ ... @@).",
    parameters: {
      type: "object",
      properties: {
        diff:    { type: "string",  description: "Unified diff content" },
        path:    { type: "string",  description: "Base directory for resolving relative paths in the diff (default: cwd)" },
        reverse: { type: "boolean", description: "Reverse-apply the patch (default: false)" },
        dry_run: { type: "boolean", description: "Only check if patch would apply cleanly, don't write (default: false)" },
      },
      required: ["diff"],
    },
  },
  {
    name: "get_diagnostics",
    description: "Get compilation errors, syntax errors, or linting issues. Auto-detects the project type. Returns structured file/line/message list.",
    parameters: {
      type: "object",
      properties: {
        type: {
          type: "string",
          description: "Checker to run: typescript|python|eslint|pyright|auto (default: auto)",
          enum: ["typescript", "python", "eslint", "pyright", "auto"],
        },
        path: { type: "string", description: "Project root or specific file to check (default: cwd)" },
        strict: { type: "boolean", description: "Enable strict mode (default: false)" },
      },
      required: [],
    },
  },
  {
    name: "create_project",
    description: "Scaffold a new project. Supports: node, python, react, nextjs, fastapi, express, rust, go.",
    parameters: {
      type: "object",
      properties: {
        name:     { type: "string", description: "Project name / directory" },
        type:     { type: "string", description: "Project type: node|python|react|nextjs|fastapi|express|rust|go|vite", enum: ["node", "python", "react", "nextjs", "fastapi", "express", "rust", "go", "vite"] },
        path:     { type: "string", description: "Parent directory where the project folder will be created (default: cwd)" },
        install:  { type: "boolean", description: "Run package install after scaffolding (default: true)" },
      },
      required: ["name", "type"],
    },
  },
]

// ── git ───────────────────────────────────────────────────────────────────────

async function execGit(input: Record<string, unknown>): Promise<ToolResult> {
  const action = input["action"] as string
  const cwd    = input["path"] as string | undefined
  const args   = input["args"] as string | undefined ?? ""
  const msg    = input["message"] as string | undefined
  const files  = Array.isArray(input["files"]) ? (input["files"] as string[]) : []

  let cmd: string
  switch (action) {
    case "status":
      cmd = `git status --short ${args}`
      break
    case "diff":
      cmd = `git diff ${args}`
      break
    case "log":
      cmd = `git log --oneline ${args || "-20"}`
      break
    case "commit": {
      if (!msg) return { success: false, error: "commit requires a message" }
      const fileStr = files.length > 0 ? files.map((f) => `"${f}"`).join(" ") : "-a"
      cmd = `git add ${fileStr} && git commit -m ${JSON.stringify(msg)}`
      break
    }
    case "add": {
      const fileStr = files.length > 0 ? files.map((f) => `"${f}"`).join(" ") : "."
      cmd = `git add ${fileStr} ${args}`
      break
    }
    case "push":
      cmd = `git push ${args || "origin HEAD"}`
      break
    case "pull":
      cmd = `git pull ${args}`
      break
    case "fetch":
      cmd = `git fetch ${args}`
      break
    case "checkout":
      cmd = `git checkout ${args}`
      break
    case "branch":
      cmd = `git branch ${args}`
      break
    case "stash":
      cmd = `git stash ${args}`
      break
    case "reset":
      cmd = `git reset ${args}`
      break
    case "blame":
      cmd = `git blame ${args}`
      break
    case "show":
      cmd = `git show ${args || "HEAD"}`
      break
    case "merge":
      cmd = `git merge ${args}`
      break
    case "rebase":
      cmd = `git rebase ${args}`
      break
    case "clone":
      cmd = `git clone ${args}`
      break
    case "init":
      cmd = `git init ${args}`
      break
    case "remote":
      cmd = `git remote ${args || "-v"}`
      break
    case "tag":
      cmd = `git tag ${args}`
      break
    case "cherry-pick":
      cmd = `git cherry-pick ${args}`
      break
    case "shortlog":
      cmd = `git shortlog ${args || "-sn --no-merges -20"}`
      break
    case "count-objects":
      cmd = `git count-objects -vH`
      break
    default:
      return { success: false, error: `Unknown git action: ${action}` }
  }

  const { out, err, code } = await runCmd(cmd.trim(), cwd, 30_000)
  const combined = [out, err].filter(Boolean).join("\n").trim()

  if (code !== 0 && !combined) {
    return { success: false, error: `git ${action} failed (exit ${code})` }
  }

  return {
    success: code === 0,
    data: {
      output: trimOutput(combined),
      exit_code: code,
      ...(code !== 0 ? { hint: "Non-zero exit — check the output above for errors" } : {}),
    },
  }
}

// ── run_tests ────────────────────────────────────────────────────────────────

async function detectTestCommand(dir: string): Promise<string> {
  // package.json
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf-8")) as Record<string, unknown>
    const scripts = pkg["scripts"] as Record<string, string> | undefined
    if (scripts?.["test"]) return scripts["test"]
    if (scripts?.["test:unit"]) return scripts["test:unit"]
    if (scripts?.["vitest"]) return "npm run vitest"
  } catch { /* not a node project */ }

  // pytest
  if (existsSync(join(dir, "pyproject.toml")) || existsSync(join(dir, "pytest.ini")) || existsSync(join(dir, "setup.py"))) {
    return "python -m pytest --tb=short -q"
  }

  // go
  if (existsSync(join(dir, "go.mod"))) return "go test ./..."

  // Rust
  if (existsSync(join(dir, "Cargo.toml"))) return "cargo test"

  // Makefile test target
  if (existsSync(join(dir, "Makefile"))) {
    const mk = readFileSync(join(dir, "Makefile"), "utf-8")
    if (/^test:/m.test(mk)) return "make test"
  }

  // Fallback
  return "echo 'No test command detected — provide cmd parameter'"
}

async function execRunTests(input: Record<string, unknown>): Promise<ToolResult> {
  const dir     = (input["path"] as string | undefined) ?? process.cwd()
  const timeout = ((input["timeout"] as number | undefined) ?? 120) * 1000
  const filter  = (input["filter"] as string | undefined) ?? ""
  let cmd       = (input["cmd"] as string | undefined) ?? ""

  if (!cmd) cmd = await detectTestCommand(dir)
  if (filter) cmd += ` ${filter}`

  const { out, err, code } = await runCmd(cmd, dir, timeout)
  const output = trimOutput([out, err].filter(Boolean).join("\n").trim(), 20_000)
  const passed = code === 0

  return {
    success: passed,
    data: {
      cmd,
      output,
      exit_code: code,
      status: passed ? "PASSED" : "FAILED",
    },
  }
}

// ── code_search ──────────────────────────────────────────────────────────────

async function execCodeSearch(input: Record<string, unknown>): Promise<ToolResult> {
  const pattern  = input["pattern"] as string
  const dir      = (input["path"] as string | undefined) ?? process.cwd()
  const glob     = input["glob"] as string | undefined
  const ci       = Boolean(input["case_insensitive"])
  const context  = (input["context"] as number | undefined) ?? 0
  const maxRes   = (input["max_results"] as number | undefined) ?? 60
  const fixed    = Boolean(input["fixed_strings"])

  // Try ripgrep first
  const rgFlags = [
    fixed ? "-F" : "",
    ci ? "-i" : "",
    context > 0 ? `-C ${context}` : "",
    glob ? `--glob "${glob}"` : "",
    `--max-count 1`,   // per-file limit
    `-n`,              // line numbers
    `--no-heading`,
    `--color never`,
  ].filter(Boolean).join(" ")

  const escaped = pattern.replace(/"/g, '\\"')
  const rgCmd   = `rg ${rgFlags} "${escaped}" "${dir}" 2>/dev/null | head -n ${maxRes}`
  const { out: rgOut, code: rgCode } = await runCmd(rgCmd, undefined, 15_000)

  if (rgCode === 0 || rgOut.trim()) {
    const lines = rgOut.trim().split("\n").slice(0, maxRes)
    return { success: true, data: { results: lines, count: lines.length, tool: "ripgrep" } }
  }

  // Fallback: grep
  const grepFlags = [
    fixed ? "-F" : "-E",
    ci ? "-i" : "",
    context > 0 ? `-C ${context}` : "",
    "-rn",
    "--include",
    glob ? `"${glob}"` : '"*"',
  ].filter(Boolean).join(" ")

  const grepCmd = `grep ${grepFlags} "${escaped}" "${dir}" 2>/dev/null | head -n ${maxRes}`
  const { out: grepOut } = await runCmd(grepCmd, undefined, 15_000)

  const lines = grepOut.trim().split("\n").filter(Boolean).slice(0, maxRes)
  if (lines.length === 0) return { success: true, data: { results: [], count: 0, message: "No matches found" } }
  return { success: true, data: { results: lines, count: lines.length, tool: "grep" } }
}

// ── apply_diff ───────────────────────────────────────────────────────────────

async function execApplyDiff(input: Record<string, unknown>): Promise<ToolResult> {
  const diff    = input["diff"] as string
  const base    = (input["path"] as string | undefined) ?? process.cwd()
  const reverse = Boolean(input["reverse"])
  const dryRun  = Boolean(input["dry_run"])

  if (!diff.trim()) return { success: false, error: "diff is empty" }

  // Write diff to a temp file
  const tmpFile = join(tmpdir(), `marrow-patch-${randomUUID()}.patch`)
  try {
    writeFileSync(tmpFile, diff, "utf-8")

    const flags = [
      "-p1",           // strip one path component
      "--no-backup-if-mismatch",
      reverse ? "-R" : "",
      dryRun ? "--dry-run" : "",
    ].filter(Boolean).join(" ")

    const isWin = process.platform === "win32"
    const patchCmd = isWin
      ? `git apply ${flags} "${tmpFile}"`  // use git apply on Windows (patch not always available)
      : `patch ${flags} < "${tmpFile}"`

    const { out, err, code } = await runCmd(patchCmd, base, 15_000)
    const output = [out, err].filter(Boolean).join("\n").trim()

    if (code !== 0) {
      return {
        success: false,
        error: output || `patch failed (exit ${code})`,
        data: { cmd: patchCmd },
      }
    }

    return {
      success: true,
      data: {
        applied: true,
        dry_run: dryRun,
        output: output || "(patch applied cleanly)",
      },
    }
  } finally {
    try { (await import("node:fs")).unlinkSync(tmpFile) } catch { /* ignore */ }
  }
}

// ── get_diagnostics ──────────────────────────────────────────────────────────

async function autoDetectDiagnosticsType(dir: string): Promise<string> {
  if (existsSync(join(dir, "tsconfig.json"))) return "typescript"
  if (existsSync(join(dir, "pyproject.toml")) || existsSync(join(dir, "setup.py"))) return "python"
  if (existsSync(join(dir, ".eslintrc.json")) || existsSync(join(dir, ".eslintrc.js"))) return "eslint"
  return "typescript"  // reasonable default
}

interface DiagnosticLine { file: string; line: number; col: number; severity: string; message: string }

function parseTscOutput(output: string): DiagnosticLine[] {
  const results: DiagnosticLine[] = []
  for (const line of output.split("\n")) {
    const m = line.match(/^(.+)\((\d+),(\d+)\):\s+(error|warning|info)\s+TS\d+:\s+(.+)$/)
    if (m) {
      results.push({ file: m[1]!, line: parseInt(m[2]!), col: parseInt(m[3]!), severity: m[4]!, message: m[5]! })
    }
  }
  return results
}

function parsePylintOutput(output: string): DiagnosticLine[] {
  const results: DiagnosticLine[] = []
  for (const line of output.split("\n")) {
    const m = line.match(/^(.+):(\d+):(\d+):\s+(E|W|C|R)\d+:\s+(.+)$/)
    if (m) {
      const severityMap: Record<string, string> = { E: "error", W: "warning", C: "info", R: "info" }
      results.push({ file: m[1]!, line: parseInt(m[2]!), col: parseInt(m[3]!), severity: severityMap[m[4]!] ?? "info", message: m[5]! })
    }
  }
  return results
}

async function execGetDiagnostics(input: Record<string, unknown>): Promise<ToolResult> {
  const dir    = (input["path"] as string | undefined) ?? process.cwd()
  const strict = Boolean(input["strict"])
  let type     = (input["type"] as string | undefined) ?? "auto"

  if (type === "auto") type = await autoDetectDiagnosticsType(dir)

  switch (type) {
    case "typescript": {
      const strictFlag = strict ? "--strict" : ""
      const { out, err, code } = await runCmd(`npx tsc --noEmit ${strictFlag} 2>&1`, dir, 60_000)
      const raw = out + err
      const diags = parseTscOutput(raw)
      return {
        success: code === 0,
        data: {
          type: "typescript",
          error_count: diags.filter((d) => d.severity === "error").length,
          warning_count: diags.filter((d) => d.severity === "warning").length,
          diagnostics: diags.slice(0, 100),
          raw: diags.length === 0 ? raw.trim().slice(0, 2000) : undefined,
          clean: code === 0,
        },
      }
    }

    case "python": {
      // Try mypy first, then pylint, then py_compile
      const { out: myOut, code: myCode } = await runCmd(`python -m mypy . --ignore-missing-imports 2>&1`, dir, 30_000)
      if (myCode !== 127) {  // mypy is installed
        const errors = myOut.split("\n").filter((l) => /:\d+: /.test(l))
        return {
          success: myCode === 0,
          data: { type: "mypy", errors: errors.slice(0, 100), raw: trimOutput(myOut, 4000), clean: myCode === 0 },
        }
      }
      const { out: pylOut } = await runCmd(`python -m pylint . --output-format=text 2>&1`, dir, 30_000)
      const diags = parsePylintOutput(pylOut)
      return {
        success: diags.filter((d) => d.severity === "error").length === 0,
        data: { type: "pylint", diagnostics: diags.slice(0, 100), raw: trimOutput(pylOut, 4000) },
      }
    }

    case "eslint": {
      const { out, err, code } = await runCmd(`npx eslint . --format json 2>&1 || true`, dir, 30_000)
      try {
        const results = JSON.parse(out) as Array<{ filePath: string; messages: Array<{ line: number; column: number; severity: number; message: string }> }>
        const flat = results.flatMap((r) =>
          r.messages.map((m) => ({
            file: r.filePath,
            line: m.line,
            col: m.column,
            severity: m.severity === 2 ? "error" : "warning",
            message: m.message,
          }))
        )
        return {
          success: code === 0,
          data: { type: "eslint", error_count: flat.filter((d) => d.severity === "error").length, diagnostics: flat.slice(0, 100) },
        }
      } catch {
        return {
          success: code === 0,
          data: { type: "eslint", raw: trimOutput([out, err].join("\n"), 4000) },
        }
      }
    }

    case "pyright": {
      const { out, code } = await runCmd(`npx pyright --outputjson 2>&1 || true`, dir, 30_000)
      return {
        success: code === 0,
        data: { type: "pyright", raw: trimOutput(out, 4000) },
      }
    }

    default:
      return { success: false, error: `Unknown diagnostics type: ${type}` }
  }
}

// ── create_project ────────────────────────────────────────────────────────────

async function execCreateProject(input: Record<string, unknown>): Promise<ToolResult> {
  const name    = input["name"] as string
  const type    = input["type"] as string
  const parent  = (input["path"] as string | undefined) ?? process.cwd()
  const install = (input["install"] as boolean | undefined) ?? true

  const dir = join(parent, name)

  const commands: Record<string, string[]> = {
    node:     [`mkdir -p "${dir}"`, `cd "${dir}" && npm init -y`],
    python:   [`mkdir -p "${dir}"`, `cd "${dir}" && python -m venv .venv && echo 'requirements.txt' > requirements.txt`],
    react:    [`npx create-react-app "${dir}" --template typescript ${install ? "" : "--skip-install"}`],
    nextjs:   [`npx create-next-app "${dir}" --typescript --tailwind --no-git ${install ? "" : "--skip-install"}`],
    fastapi:  [`mkdir -p "${dir}"`, `cd "${dir}" && python -m venv .venv && .venv/bin/pip install fastapi uvicorn ${install ? "" : "|| true"}`],
    express:  [`mkdir -p "${dir}"`, `cd "${dir}" && npm init -y && npm install express ${install ? "" : "|| true"}`],
    vite:     [`npm create vite@latest "${dir}" -- --template react-ts ${install ? "&& cd \"" + dir + "\" && npm install" : ""}`],
    rust:     [`cargo new "${dir}"`],
    go:       [`mkdir -p "${dir}" && cd "${dir}" && go mod init ${name}`],
  }

  const steps = commands[type]
  if (!steps) return { success: false, error: `Unknown project type: ${type}` }

  const outputs: string[] = []
  for (const step of steps) {
    const { out, err, code } = await runCmd(step, parent, 120_000)
    outputs.push([out, err].filter(Boolean).join("\n").trim())
    if (code !== 0) {
      return { success: false, error: `Step failed: ${step}\n${outputs.join("\n")}` }
    }
  }

  return {
    success: true,
    data: {
      created: dir,
      type,
      output: trimOutput(outputs.filter(Boolean).join("\n"), 4000),
    },
  }
}

// ── Router ────────────────────────────────────────────────────────────────────

export async function executeCodingTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  switch (name) {
    case "git":            return execGit(input)
    case "run_tests":      return execRunTests(input)
    case "code_search":    return execCodeSearch(input)
    case "apply_diff":     return execApplyDiff(input)
    case "get_diagnostics": return execGetDiagnostics(input)
    case "create_project": return execCreateProject(input)
    default:               return { success: false, error: `Unknown coding tool: ${name}` }
  }
}
