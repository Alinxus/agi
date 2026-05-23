import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"
import { spawnSync } from "node:child_process"
import type { Message } from "../../../protocol/types.js"
import { config } from "../config.js"
import {
  createOperatorRun,
  getOperatorRun,
  listOperatorRuns,
  markInterruptedOperatorRuns,
  updateOperatorRun,
  type OperatorRunRecord,
  type OperatorRunStatus,
  type Json,
} from "../spine/db.js"

export interface OperatorRunView extends OperatorRunRecord {
  id: string
  ts: number
  updatedTs: number
  startedAt?: number
  completedAt?: number
  lastHeartbeatAt?: number
}

export interface StartOperatorInput {
  goal: string
  context?: string
  sessionId: string
  model?: string
  mode?: OperatorRunRecord["mode"]
  sandbox?: OperatorRunRecord["sandbox"]
  workspace?: string
  history?: Message[]
}

const controllers = new Map<string, AbortController>()
const queuedHistory = new Map<string, Message[]>()
let pumping = false
const MAX_ACTIVE_OPERATORS = Math.max(1, Number(process.env.MARROW_MAX_OPERATORS ?? 2))

export function recoverInterruptedOperatorRuns(): number {
  return markInterruptedOperatorRuns()
}

export async function startOperatorRun(input: StartOperatorInput): Promise<OperatorRunView> {
  const goal = input.goal.trim()
  if (!goal) throw new Error("operator goal is required")

  const requestedSandbox = input.sandbox ?? "auto"
  const id = createOperatorRun({
    sessionId: input.sessionId,
    goal,
    context: input.context?.trim() ?? "",
    status: "queued",
    model: input.model || config.agentModel || config.defaultModel,
    mode: input.mode ?? "stage_first",
    sandbox: requestedSandbox,
    workspace: "",
    strategy: buildInitialStrategy(goal, input.context ?? "", requestedSandbox),
    approvalBoundaries: defaultApprovalBoundaries(goal),
    spawnedAgentIds: [],
    missionIds: [],
    steps: 0,
    result: "",
    error: "",
    evidence: {},
    blockers: [],
    toolsUsed: [],
    resumable: true,
  })
  const prepareInput: {
    goal: string
    context: string
    requestedWorkspace?: string
    sandbox: OperatorRunRecord["sandbox"]
  } = {
    goal,
    context: input.context ?? "",
    sandbox: requestedSandbox,
  }
  if (input.workspace) prepareInput.requestedWorkspace = input.workspace
  const prepared = prepareOperatorWorkspace(id, prepareInput)
  updateOperatorRun(id, {
    workspace: prepared.workspace,
    sandbox: prepared.sandbox,
    strategy: {
      ...(buildInitialStrategy(goal, input.context ?? "", prepared.sandbox) as Record<string, Json>),
      workspacePreparation: prepared,
    },
    evidence: { workspacePreparation: prepared },
    blockers: prepared.warning ? [prepared.warning] : [],
  })
  queuedHistory.set(id, input.history ?? [])
  void pumpOperatorQueue()
  const run = getOperatorRun(id)
  if (!run) throw new Error("failed to create operator run")
  return run
}

export function getOperatorRunView(idOrPrefix: string): OperatorRunView | null {
  return getOperatorRun(resolveOperatorId(idOrPrefix))
}

export function listOperatorRunViews(opts: {
  sessionId?: string
  status?: OperatorRunStatus
  limit?: number
} = {}): OperatorRunView[] {
  return listOperatorRuns(opts)
}

export function stopOperatorRun(idOrPrefix: string): OperatorRunView | null {
  const id = resolveOperatorId(idOrPrefix)
  const run = getOperatorRun(id)
  if (!run) return null
  const controller = controllers.get(id)
  if (controller && !controller.signal.aborted) controller.abort()
  controllers.delete(id)
  queuedHistory.delete(id)
  updateOperatorRun(id, {
    status: "stopped",
    completedAt: Date.now(),
    error: "Stopped by user or supervisor.",
    resumable: true,
  })
  void pumpOperatorQueue()
  return getOperatorRun(id)
}

export async function resumeOperatorRun(idOrPrefix: string, history: Message[] = []): Promise<OperatorRunView | null> {
  const id = resolveOperatorId(idOrPrefix)
  const run = getOperatorRun(id)
  if (!run) return null
  if (!["failed", "interrupted", "stopped", "needs_input", "needs_approval"].includes(run.status)) return run
  updateOperatorRun(id, { status: "queued", error: "", result: "", resumable: true })
  queuedHistory.set(id, history)
  void pumpOperatorQueue()
  return getOperatorRun(id)
}

async function pumpOperatorQueue(): Promise<void> {
  if (pumping) return
  pumping = true
  try {
    while (controllers.size < MAX_ACTIVE_OPERATORS) {
      const next = listOperatorRuns({ status: "queued", limit: 1 })[0]
      if (!next) break
      const history = queuedHistory.get(next.id) ?? []
      queuedHistory.delete(next.id)
      void runOperator(next.id, history)
      await Promise.resolve()
    }
  } finally {
    pumping = false
  }
}

async function runOperator(id: string, history: Message[]): Promise<void> {
  const run = getOperatorRun(id)
  if (!run || run.status !== "queued") return
  const controller = new AbortController()
  controllers.set(id, controller)
  updateOperatorRun(id, {
    status: "running",
    startedAt: run.startedAt ?? Date.now(),
    lastHeartbeatAt: Date.now(),
    error: "",
  })

  const heartbeat = setInterval(() => {
    updateOperatorRun(id, { lastHeartbeatAt: Date.now() })
  }, 10_000)
  heartbeat.unref?.()

  try {
    const { TaskExecutor } = await import("../agent/executor.js")
    const prompt = buildOperatorPrompt(getOperatorRun(id) ?? run)
    const runner = new TaskExecutor({
      model: run.model,
      history,
      sessionId: `operator-${id}`,
      abortSignal: controller.signal,
      onStep: (step) => updateOperatorRun(id, { steps: step, lastHeartbeatAt: Date.now() }),
    })
    const result = await runner.run(prompt)
    if (controller.signal.aborted) return

    const text = result.finalText.trim()
    const terminal = inferOperatorStatus(text, result.aborted, result.hitLimit)
    updateOperatorRun(id, {
      status: terminal,
      completedAt: Date.now(),
      steps: result.steps,
      result: text,
      error: terminal === "failed" ? summarize(text, 1200) : "",
      toolsUsed: result.toolsUsed,
      evidence: extractEvidence(text, result.toolsUsed),
      blockers: extractBlockers(text),
      resumable: terminal !== "done",
    })
  } catch (err) {
    if (!controller.signal.aborted) {
      updateOperatorRun(id, {
        status: "failed",
        completedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err),
        resumable: true,
      })
    }
  } finally {
    clearInterval(heartbeat)
    controllers.delete(id)
    void pumpOperatorQueue()
  }
}

function buildOperatorPrompt(run: OperatorRunView): string {
  const prep = (run.strategy as Record<string, unknown>)["workspacePreparation"] as Record<string, unknown> ?? {}
  const domains = ((run.strategy as Record<string, unknown>)["likelyDomains"] as string[]) ?? []
  const sourceCwd = String(prep["sourceCwd"] ?? process.cwd())

  return [
    "# Marrow Operator Mode",
    `Operator ID: **${run.id}** | Mode: ${run.mode} | Sandbox: ${run.sandbox}`,
    `Workspace: ${run.workspace || "(auto)"}`,
    `Source directory: ${sourceCwd}`,
    prep["warning"] ? `⚠ Workspace warning: ${prep["warning"]}` : "",
    "",
    "You are executing an end-to-end real-world computer task autonomously. Make progress with tools — do not just explain.",
    "",
    "## Goal",
    run.goal,
    run.context ? `\n## Context\n${run.context}` : "",
    "",
    "## Approval Boundaries — stop BEFORE crossing any of these",
    run.approvalBoundaries.map((b) => `- ${b}`).join("\n"),
    "",
    "## Phase Doctrine",
    "Work through phases in order. Skip inapplicable phases. Checkpoint after each major phase.",
    "",
    "### 1 · INSPECT",
    "- Read configs, package.json, Dockerfile, README, .env.example before touching anything",
    "- Run diagnostics: git status, ls, npm run build, pip install --dry-run, curl endpoint, check env vars",
    "- Take a screenshot if GUI/browser state matters",
    "- Output: what exists, what's configured, what's missing, what the entry point is",
    "",
    "### 2 · PLAN",
    "- State your approach in 3-7 numbered steps before acting",
    "- Identify parallel vs serial work — spawn subagents for independent parallel tracks",
    "- Name the approval boundary explicitly before you reach it",
    "",
    "### 3 · EXECUTE",
    "- Work one meaningful step at a time; verify output before continuing",
    "- Control ladder (use in order): shell/files/APIs → browse_cli/browser skills → browser_use → desktop UI",
    "- For websites: browser_use(task, url) with the exact URL — never search Google when URL is known",
    "- For cloud/infra: run CLI (wrangler, aws, gcp, terraform) in workspace shell",
    "- For code: edit_file/patch → run_tests → get_diagnostics → git commit",
    "- Recovery: on failure, read the full error, change approach, do not retry the identical command",
    "",
    "### 4 · VERIFY",
    "- Confirm success with hard evidence: test pass, live URL works, screenshot confirms, file diff exists",
    "- Do not write 'done' until verified",
    "",
    "## Capabilities",
    "You have the full Marrow tool set. Key tools per domain:",
    "**Shell/Code** — run_shell(cmd), read_file, write_file, edit_file, patch, list_dir, search_files, code_search, get_diagnostics, run_tests, apply_diff, git(action, ...)",
    "**Web** — browser_use(task, url) full AI browser agent; browse_cli(args) browse.sh skills/network/console; browser_navigate(url) fast fetch; web_search(query)",
    "**Desktop** — screenshot(), find_element, click_element, type_into_element, computer_use(goal)",
    "**Multi-agent** — agent_spawn(objective, role?, context?, parentId?) spawn worker; agent_batch([{objective,role?,context?}]) parallel fan-out; agent_collect(parentId) gather results; agent_send(agentId, message) inject input",
    "**Staging** — stage_artifact(kind, title, body, risk?) always stage before external/risky actions",
    "**Memory** — memory_store(fact), skill_save(name, desc, content) persist knowledge from this run",
    "",
    domains.length > 0 ? `## Domain Guidance (${domains.join(", ")})\n${buildDomainGuidance(domains)}` : "",
    "",
    "## Subagent Coordination Patterns",
    "Spawn agents when work splits into genuinely independent parallel tracks:",
    `- Fan-out: agent_batch([{objective: 'research X', role: 'researcher'}, {objective: 'verify Y', role: 'verifier'}], parentId: 'op-${run.id.slice(0, 8)}')`,
    "- Collect: agent_collect(parentId) — wait for all to finish, synthesize results",
    "- Inject: agent_send(agentId, message) — when a worker hits NEEDS_INPUT, send it the answer",
    "- Each worker needs: narrow objective, shared context, expected output format",
    "",
    "## Checkpoint Discipline",
    `Your operator ID is: ${run.id}`,
    "Call operator_checkpoint(operatorId, phase, summary, status?, evidence?, blockers?, nextActions?) at:",
    "- After INSPECT: status=running, summary=what you found",
    "- After PLAN: status=running, summary=numbered plan",
    "- After each major EXECUTE step: evidence=what changed",
    "- At auth/login/credential boundary: status=needs_input, exact handoff instructions",
    "- At production-deploy/send/spend boundary: status=needs_approval, staged artifact id",
    "- At completion: status=done, full evidence",
    "",
    "## Final Report Format",
    "End your response with this structure:",
    "```",
    "## Result",
    "<what was accomplished, or what was not and why>",
    "",
    "## Evidence",
    "- <specific proof per phase: test output, URL, file path, screenshot, artifact id>",
    "",
    "## Changes",
    "- <files created/modified, URLs deployed, configs changed, commands run>",
    "",
    "## Approval boundary",
    "<staged artifact id + what it does, or 'none'>",
    "",
    "## Blockers",
    "<NEEDS_INPUT: exact credential/code/decision needed> — or: none",
    "",
    "## Next actions",
    "<what the user must do, or 'none'>",
    "```",
    "Close with one of: `DONE` | `NEEDS_INPUT: <detail>` | `NEEDS_APPROVAL: <detail>`",
  ].filter(Boolean).join("\n")
}

function buildDomainGuidance(domains: string[]): string {
  const lines: string[] = []
  if (domains.includes("infrastructure")) lines.push(
    "**Infrastructure**: Use CLI (wrangler, aws, gcp, terraform, docker) over browser. Always run plan/preview/dry-run before apply. Stage the apply command as an artifact before executing. Capture deploy URL/ARN/version as evidence."
  )
  if (domains.includes("auth/web")) lines.push(
    "**Auth/Web**: Use browser_use with exact login URL. Stop at NEEDS_INPUT when credentials/2FA/device-code entry is required. For OAuth: open auth URL, capture device code or redirect, report exact URL/code to user."
  )
  if (domains.includes("coding")) lines.push(
    "**Coding**: Run get_diagnostics(type='typescript'|'python'|'eslint') and run_tests after every change. Never commit failing tests. Work in the git worktree if sandbox='worktree'."
  )
  if (domains.includes("communication")) lines.push(
    "**Communication**: Stage ALL outbound messages with stage_artifact before sending. email_send and send_message require NEEDS_APPROVAL checkpoint first."
  )
  if (domains.includes("sensitive_external")) lines.push(
    "**Sensitive/Financial**: Every external submission requires NEEDS_APPROVAL. Stage the exact payload. Never auto-submit legal, financial, or medical forms."
  )
  return lines.join("\n")
}

function buildInitialStrategy(goal: string, context: string, sandbox: OperatorRunRecord["sandbox"]): Json {
  return {
    phases: ["inspect", "plan", "sandbox/native attempt", "browser or UI fallback", "verify", "learn/report"],
    sandbox,
    likelyDomains: inferDomains(`${goal}\n${context}`),
    fallbackOrder: ["native tools", "browse_cli/browser skills", "browser_use", "desktop UI control", "stage/ask"],
  }
}

function inferDomains(text: string): string[] {
  const domains: string[] = []
  const pairs: Array<[RegExp, string]> = [
    [/\b(deploy|cloudflare|wrangler|aws|gcp|azure|vercel|netlify|docker|terraform)\b/i, "infrastructure"],
    [/\b(gmail|google|oauth|api key|console|login|auth)\b/i, "auth/web"],
    [/\b(code|repo|build|test|typescript|python|bug)\b/i, "coding"],
    [/\b(email|send|reply|inbox|calendar)\b/i, "communication"],
    [/\b(legal|lease|financial|bank|money|subscription)\b/i, "sensitive_external"],
  ]
  for (const [re, name] of pairs) if (re.test(text)) domains.push(name)
  return domains.length > 0 ? domains : ["general"]
}

function defaultApprovalBoundaries(goal: string): string[] {
  const base = [
    "external sends/messages",
    "spending/purchases/financial submissions",
    "publishing/production deploys",
    "phone calls",
    "legal/financial submissions",
    "destructive deletes",
    "credential entry or secret disclosure",
  ]
  if (/\bdeploy|production|publish|wrangler|aws|cloudflare|vercel|netlify\b/i.test(goal)) {
    return [...base, "cloud provider mutations require explicit approval after local verification"]
  }
  return base
}

function inferOperatorStatus(text: string, aborted?: boolean, hitLimit?: boolean): OperatorRunStatus {
  if (aborted) return "stopped"
  if (hitLimit) return "interrupted"
  if (/\bNEEDS_APPROVAL\b|approval boundary|need(s)? your approval|requires approval|awaiting approval|production deploy|publish to production/i.test(text)) return "needs_approval"
  if (/\bNEEDS_INPUT\b|need(s)? (your|user) input|enter your|log in manually|requires user input|device code|verification code|2fa|mfa|captcha|oauth|sign in|login url|api key|secret/i.test(text)) return "needs_input"
  if (/\b(blocked|cannot continue|can't continue|unable to proceed)\b/i.test(text)) return "needs_input"
  if (/\b(failed|could not complete|fatal)\b/i.test(text) && !/\b(succeeded|completed|verified|deployed|fixed)\b/i.test(text)) return "failed"
  return "done"
}

function extractEvidence(text: string, toolsUsed: string[]): Json {
  const evidenceLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /\b(evidence|verified|proof|url|passed|screenshot|artifact|diff|created|changed|deployed|build|test)\b/i.test(line))
    .slice(0, 40)
  return { evidenceLines, toolsUsed }
}

function extractBlockers(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /\b(blocked|missing|permission|credential|approval|cannot|can't|unable|needs input|login)\b/i.test(line))
    .slice(0, 20)
}

export function operatorCheckpoint(input: {
  operatorId: string
  phase?: string
  status?: OperatorRunStatus
  summary?: string
  evidence?: Json
  blockers?: string[]
  nextActions?: string[]
  toolsUsed?: string[]
}): OperatorRunView | null {
  const id = resolveOperatorId(input.operatorId)
  const run = getOperatorRun(id)
  if (!run) return null
  const existingEvidence = (run.evidence && typeof run.evidence === "object" && !Array.isArray(run.evidence))
    ? run.evidence as Record<string, Json>
    : {}
  const existingCheckpoints = Array.isArray(existingEvidence["checkpoints"])
    ? existingEvidence["checkpoints"] as Json[]
    : []
  const evidence = {
    ...existingEvidence,
    checkpoints: [
      ...existingCheckpoints,
      {
        phase: input.phase ?? "",
        summary: input.summary ?? "",
        evidence: input.evidence ?? {},
        blockers: input.blockers ?? [],
        nextActions: input.nextActions ?? [],
        at: new Date().toISOString(),
      },
    ],
  }
  updateOperatorRun(id, {
    status: input.status ?? run.status,
    result: input.summary ? summarize(input.summary, 6000) : run.result,
    evidence,
    blockers: input.blockers ?? run.blockers,
    toolsUsed: input.toolsUsed && input.toolsUsed.length > 0 ? [...new Set([...run.toolsUsed, ...input.toolsUsed])] : run.toolsUsed,
    lastHeartbeatAt: Date.now(),
    resumable: (input.status ?? run.status) !== "done",
  })
  return getOperatorRun(id)
}

export async function injectOperatorInput(idOrPrefix: string, message: string): Promise<OperatorRunView | null> {
  const id = resolveOperatorId(idOrPrefix)
  const run = getOperatorRun(id)
  if (!run) return null
  const updatedContext = [run.context, `[User input/approval at ${new Date().toISOString()}]: ${message}`]
    .filter(Boolean).join("\n\n")
  updateOperatorRun(id, { context: updatedContext, status: "queued", error: "", resumable: true })
  queuedHistory.set(id, [])
  void pumpOperatorQueue()
  return getOperatorRun(id)
}

function resolveWorkspace(workspace?: string): string {
  if (workspace?.trim()) return workspace.trim()
  const dir = join(homedir(), ".marrow", "operator")
  try { mkdirSync(dir, { recursive: true }) } catch {}
  return dir
}

function prepareOperatorWorkspace(id: string, input: {
  goal: string
  context: string
  requestedWorkspace?: string
  sandbox: OperatorRunRecord["sandbox"]
}): {
  workspace: string
  sandbox: OperatorRunRecord["sandbox"]
  sourceCwd: string
  manifestPath: string
  warning?: string
} {
  const root = join(homedir(), ".marrow", "operator", "runs", id.slice(0, 8))
  mkdirSync(root, { recursive: true })

  const sourceCwd = process.cwd()
  let workspace = input.requestedWorkspace?.trim() || root
  let sandbox = input.sandbox
  let warning = ""

  if (!input.requestedWorkspace && (input.sandbox === "worktree" || input.sandbox === "auto")) {
    const insideRepo = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: sourceCwd, encoding: "utf8", windowsHide: true })
    const repoRoot = insideRepo.status === 0 ? insideRepo.stdout.trim() : ""
    if (repoRoot && existsSync(repoRoot)) {
      const worktreePath = join(root, "worktree")
      const branch = `marrow-operator-${id.slice(0, 8)}`
      const add = spawnSync("git", ["worktree", "add", "-B", branch, worktreePath, "HEAD"], {
        cwd: repoRoot,
        encoding: "utf8",
        windowsHide: true,
      })
      if (add.status === 0) {
        workspace = worktreePath
        sandbox = "worktree"
      } else {
        warning = `Could not create git worktree sandbox: ${(add.stderr || add.stdout).trim()}`
        workspace = root
        sandbox = input.sandbox === "worktree" ? "tempdir" : "auto"
      }
    } else {
      workspace = root
      sandbox = input.sandbox === "worktree" ? "tempdir" : input.sandbox
      warning = input.sandbox === "worktree" ? "No git repo found for worktree sandbox; using temp workspace." : ""
    }
  }

  if (input.sandbox === "tempdir" && !input.requestedWorkspace) {
    workspace = root
    sandbox = "tempdir"
  }

  mkdirSync(workspace, { recursive: true })
  const manifestPath = join(root, "operator_manifest.json")
  writeFileSync(manifestPath, JSON.stringify({
    operatorId: id,
    goal: input.goal,
    context: input.context,
    sourceCwd,
    workspace,
    sandbox,
    warning,
    createdAt: new Date().toISOString(),
  }, null, 2), "utf8")

  return { workspace, sandbox, sourceCwd, manifestPath, ...(warning ? { warning } : {}) }
}

function resolveOperatorId(idOrPrefix: string): string {
  const needle = idOrPrefix.trim()
  if (!needle) return needle
  const exact = getOperatorRun(needle)
  if (exact) return exact.id
  const match = listOperatorRuns({ limit: 200 }).find((run) => run.id.startsWith(needle))
  return match?.id ?? needle
}

function summarize(text: string, max: number): string {
  const clean = text.trim()
  return clean.length > max ? clean.slice(0, max) + `\n...[truncated ${clean.length - max} chars]` : clean
}
