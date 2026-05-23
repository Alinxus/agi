import type { Message } from "../../../protocol/types.js"
import { config } from "../config.js"
import {
  createAgentTask,
  getAgentTask,
  listAgentTasks,
  markInterruptedAgentTasks,
  updateAgentTask,
  type AgentTaskRecord,
  type AgentTaskStatus,
  type Json,
} from "../spine/db.js"

export interface SpawnAgentInput {
  objective: string
  context?: string
  role?: string
  parentId?: string
  sessionId: string
  model?: string
  priority?: number
  history?: Message[]
}

export interface AgentTaskView extends AgentTaskRecord {
  id: string
  ts: number
  updatedTs: number
  startedAt?: number
  completedAt?: number
  lastHeartbeatAt?: number
}

const DEFAULT_MAX_ACTIVE = Math.max(1, Number(process.env.MARROW_MAX_SUBAGENTS ?? 4))
const AGENT_TIMEOUT_MS = Number(process.env.MARROW_SUBAGENT_TIMEOUT_MS ?? 20 * 60 * 1000)
const controllers = new Map<string, AbortController>()
const queuedHistory = new Map<string, Message[]>()
let pumping = false

export function recoverInterruptedAgentTasks(): number {
  return markInterruptedAgentTasks()
}

export async function spawnAgentTask(input: SpawnAgentInput): Promise<AgentTaskView> {
  const objective = input.objective.trim()
  if (!objective) throw new Error("agent objective is required")

  const id = createAgentTask({
    parentId: input.parentId?.trim() || "",
    sessionId: input.sessionId,
    role: normalizeRole(input.role),
    objective,
    context: input.context?.trim() ?? "",
    status: "queued",
    model: input.model || config.agentModel || config.defaultModel,
    priority: clampPriority(input.priority),
    steps: 0,
    result: "",
    error: "",
    toolsUsed: [],
    evidence: {},
    blockers: [],
    resumable: true,
  })
  queuedHistory.set(id, input.history ?? [])
  void pumpAgentQueue()
  const task = getAgentTask(id)
  if (!task) throw new Error("failed to create agent task")
  return task
}

export async function spawnAgentBatch(input: {
  tasks: Array<string | { objective?: string; task?: string; role?: string; context?: string; priority?: number }>
  context?: string
  parentId?: string
  sessionId: string
  model?: string
  history?: Message[]
}): Promise<AgentTaskView[]> {
  const out: AgentTaskView[] = []
  for (const item of input.tasks.slice(0, 50)) {
    const objective = typeof item === "string" ? item : String(item.objective ?? item.task ?? "")
    if (!objective.trim()) continue
    const role = typeof item === "string" ? "worker" : item.role
    const extraContext = typeof item === "string" ? "" : item.context
    const priority = typeof item === "string" ? undefined : item.priority
    const spawnInput: SpawnAgentInput = {
      objective,
      context: [input.context, extraContext].filter(Boolean).join("\n\n"),
      sessionId: input.sessionId,
    }
    if (role) spawnInput.role = role
    if (input.parentId) spawnInput.parentId = input.parentId
    if (input.model) spawnInput.model = input.model
    if (typeof priority === "number") spawnInput.priority = priority
    if (input.history) spawnInput.history = input.history
    out.push(await spawnAgentTask(spawnInput))
  }
  return out
}

export function getAgentTaskView(id: string): AgentTaskView | null {
  return getAgentTask(resolveAgentId(id))
}

export function listAgentTaskViews(opts: {
  parentId?: string
  sessionId?: string
  status?: AgentTaskStatus
  limit?: number
} = {}): AgentTaskView[] {
  return listAgentTasks(opts)
}

export function stopAgentTask(idOrPrefix: string): AgentTaskView | null {
  const id = resolveAgentId(idOrPrefix)
  const task = getAgentTask(id)
  if (!task) return null

  const controller = controllers.get(id)
  if (controller && !controller.signal.aborted) controller.abort()
  controllers.delete(id)
  queuedHistory.delete(id)
  updateAgentTask(id, {
    status: "stopped",
    completedAt: Date.now(),
    error: "Stopped by user or supervisor.",
    resumable: true,
  })
  void pumpAgentQueue()
  return getAgentTask(id)
}

export async function resumeAgentTask(idOrPrefix: string, history: Message[] = []): Promise<AgentTaskView | null> {
  const id = resolveAgentId(idOrPrefix)
  const task = getAgentTask(id)
  if (!task) return null
  if (!["failed", "interrupted", "stopped", "needs_input"].includes(task.status)) return task
  updateAgentTask(id, { status: "queued", error: "", result: "", resumable: true })
  queuedHistory.set(id, history)
  void pumpAgentQueue()
  return getAgentTask(id)
}

export function collectAgentResults(parentId: string, limit = 50): {
  parentId: string
  totals: Record<AgentTaskStatus, number>
  tasks: Array<{
    id: string
    role: string
    objective: string
    status: AgentTaskStatus
    result: string
    error: string
    blockers: string[]
    toolsUsed: string[]
    steps: number
  }>
} {
  const tasks = listAgentTasks({ parentId, limit })
  const totals = {
    queued: 0,
    running: 0,
    done: 0,
    failed: 0,
    stopped: 0,
    interrupted: 0,
    needs_input: 0,
  } satisfies Record<AgentTaskStatus, number>
  for (const task of tasks) totals[task.status]++
  return {
    parentId,
    totals,
    tasks: tasks.map((task) => ({
      id: task.id,
      role: task.role,
      objective: task.objective,
      status: task.status,
      result: summarize(task.result, 5000),
      error: task.error,
      blockers: task.blockers,
      toolsUsed: task.toolsUsed,
      steps: task.steps,
    })),
  }
}

async function pumpAgentQueue(): Promise<void> {
  if (pumping) return
  pumping = true
  try {
    while (controllers.size < DEFAULT_MAX_ACTIVE) {
      const next = listAgentTasks({ status: "queued", limit: 1 })[0]
      if (!next) break
      const history = queuedHistory.get(next.id) ?? []
      queuedHistory.delete(next.id)
      void runAgentTask(next.id, history)
      await Promise.resolve()
    }
  } finally {
    pumping = false
  }
}

async function runAgentTask(id: string, history: Message[]): Promise<void> {
  const task = getAgentTask(id)
  if (!task || task.status !== "queued") return

  const controller = new AbortController()
  controllers.set(id, controller)
  updateAgentTask(id, {
    status: "running",
    startedAt: task.startedAt ?? Date.now(),
    lastHeartbeatAt: Date.now(),
    error: "",
  })

  const heartbeat = setInterval(() => {
    updateAgentTask(id, { lastHeartbeatAt: Date.now() })
  }, 12_000)
  heartbeat.unref?.()

  const timeoutHandle = setTimeout(() => {
    if (!controller.signal.aborted) {
      controller.abort()
      updateAgentTask(id, {
        status: "interrupted",
        completedAt: Date.now(),
        error: `Timed out after ${Math.round(AGENT_TIMEOUT_MS / 60_000)}min`,
        resumable: true,
      })
    }
  }, AGENT_TIMEOUT_MS)
  ;(timeoutHandle as NodeJS.Timeout).unref?.()

  try {
    const { TaskExecutor } = await import("../agent/executor.js")
    const prompt = buildSubagentPrompt(getAgentTask(id) ?? task)
    const runner = new TaskExecutor({
      model: task.model,
      history,
      sessionId: `subagent-${id}`,
      abortSignal: controller.signal,
      onStep: (step) => updateAgentTask(id, { steps: step, lastHeartbeatAt: Date.now() }),
    })
    const result = await runner.run(prompt)
    if (controller.signal.aborted) return

    const resultText = result.finalText.trim()
    const status = inferTerminalStatus(resultText, result.aborted, result.hitLimit)
    updateAgentTask(id, {
      status,
      completedAt: Date.now(),
      steps: result.steps,
      result: resultText,
      toolsUsed: result.toolsUsed,
      evidence: extractEvidence(resultText, result.toolsUsed),
      blockers: extractBlockers(resultText),
      error: status === "failed" ? summarize(resultText, 1000) : "",
      resumable: status !== "done",
    })
  } catch (err) {
    if (!controller.signal.aborted) {
      updateAgentTask(id, {
        status: "failed",
        completedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err),
        resumable: true,
      })
    }
  } finally {
    clearInterval(heartbeat)
    clearTimeout(timeoutHandle)
    controllers.delete(id)
    void pumpAgentQueue()
  }
}

function buildSubagentPrompt(task: AgentTaskView): string {
  const roleGuidance = getSubagentRoleGuidance(task.role)
  return [
    "# Marrow Subagent",
    `Role: **${task.role}** | ID: ${task.id.slice(0, 8)}${task.parentId ? ` | Parent: ${task.parentId}` : ""}`,
    "",
    "## Objective",
    task.objective,
    "",
    task.context ? `## Context\n${task.context}\n` : "",
    task.parentId
      ? "_Sibling agents may be working in parallel on other slices. Do your assigned slice only — do not duplicate their work._\n"
      : "",
    "## Your Capabilities",
    "You have the full Marrow tool set. Key tools:",
    "- **Files/Shell**: read_file, write_file, edit_file, patch, list_dir, search_files, run_shell(cmd)",
    "- **Code**: code_search, get_diagnostics, run_tests, apply_diff, git(action, ...)",
    "- **Web**: browser_use(task, url) — full AI browser agent for login/forms/JS pages/dashboards; web_search(query); browser_navigate(url) — fast static fetch",
    "- **Documents**: read_document(path) — PDF/DOCX/XLSX; vision_analyze(path) — image/screenshot",
    "- **Memory**: memory_store(fact), memory_query(q), skill_save(name, desc, content)",
    "- **Sub-delegation**: agent_spawn(objective, role?, context?, parentId?) / agent_batch([...]) — spawn further subagents for independent parallel slices",
    "- **Staging**: stage_artifact(kind, title, body, risk?) — stage before any risky external action",
    "",
    roleGuidance,
    "",
    "## Execution Discipline",
    "1. **INVESTIGATE** — read files, run diagnostics, check state before changing anything",
    "2. **PLAN** — state your approach in 2-5 steps before executing (one line is enough)",
    "3. **EXECUTE** — one meaningful step at a time; verify output before the next step",
    "4. **ADAPT** — if a step fails, read the full error and try a different approach, not the same one",
    "5. **VERIFY** — confirm success with evidence before declaring done",
    "",
    "## Hard Boundaries",
    "- **NEEDS_APPROVAL**: stop before external sends, purchases, production deploys, publishes, phone calls, legal/financial submissions, or destructive deletes. Stage the action and write `NEEDS_APPROVAL: <what's staged>`.",
    "- **NEEDS_INPUT**: stop when a password, 2FA/MFA code, OAuth approval, API key, captcha, or device code is required. Write `NEEDS_INPUT: <exact what's needed>`.",
    "- Never retry the same failed action unchanged. Diagnose root cause first.",
    "",
    "## Report Format",
    "End your final response with exactly this structure:",
    "```",
    "## Result",
    "<one paragraph: what was accomplished, or what was not and why>",
    "",
    "## Evidence",
    "- <specific proof: file path + content, URL, test output, command result, screenshot taken, artifact id>",
    "",
    "## Blockers",
    "- <NEEDS_INPUT: exact question/credential/code needed> — or: none",
    "- <NEEDS_APPROVAL: staged artifact id + what it does> — or: none",
    "",
    "## Next actions",
    "- <what the supervisor or user must do next, if anything> — or: none",
    "```",
    "Close with one of: `DONE` | `NEEDS_INPUT: <detail>` | `NEEDS_APPROVAL: <detail>`",
  ].filter(Boolean).join("\n")
}

function getSubagentRoleGuidance(role: string): string {
  const r = role.toLowerCase()

  if (/research|investigat|analyz|gather/.test(r)) return [
    "## Research Guidance",
    "- Query memory and existing files before hitting the web",
    "- Use web_search + browser_navigate for public information; browser_use for login-gated or JS-rendered sources",
    "- Synthesize findings — do not dump raw search results",
    "- Attribute and state confidence for every key claim",
    "- If sources conflict, note the conflict and recommend which to trust",
  ].join("\n")

  if (/cod|dev|engineer|program|implement|build|fix/.test(r)) return [
    "## Coding Guidance",
    "- Start with code_search and list_dir to understand the codebase before editing",
    "- Run get_diagnostics before and after changes to catch regressions",
    "- Prefer edit_file / patch for targeted changes; use write_file only for new files",
    "- Run run_tests after every significant change; fix failures before moving on",
    "- Commit with git(commit) only when tests pass and work is verified",
  ].join("\n")

  if (/verif|critic|audit|review|test|qa/.test(r)) return [
    "## Verifier/Critic Guidance",
    "- Run the actual build/tests/diagnostics rather than reading code and guessing",
    "- Check: correctness, completeness, security, edge cases, missing steps, regressions",
    "- If the work is correct, say so explicitly — do not manufacture issues",
    "- If a claim is unverifiable, say so and explain what evidence would confirm it",
    "- Produce a clear verdict: PASS / PASS_WITH_NOTES / FAIL — with specific line-level evidence",
  ].join("\n")

  if (/plan|archit|design|decompos|strateg/.test(r)) return [
    "## Planner Guidance",
    "- Decompose the goal into parallelizable workstreams with clear, non-overlapping boundaries",
    "- Identify dependencies and the critical path",
    "- Specify each worker's role, objective, input, expected output format, and success criterion",
    "- Name approval/risk boundaries explicitly",
    "- Output a structured plan: roles → objectives → success checks → approval gates",
  ].join("\n")

  if (/browser|web|scrape|crawl|form|login/.test(r)) return [
    "## Browser/Web Guidance",
    "- Pass the exact URL to browser_use — never search Google when the target is known",
    "- browse.sh site knowledge is auto-injected for 270+ known domains — just pass the URL",
    "- Use browser_navigate for fast plain-text fetches; browser_use for JS/login/forms",
    "- Set max_steps: 25 for simple flows, 50+ for deep multi-page automation",
    "- Return: final URL, what was extracted or changed, and evidence",
  ].join("\n")

  if (/data|analyt|stat|number|metric|report/.test(r)) return [
    "## Data/Analytics Guidance",
    "- Read source files with read_document or read_file before processing",
    "- Use run_shell / execute_code for computation — do not guess numeric results",
    "- Show intermediate values and counts, not just final conclusions",
    "- Cite exact row counts, date ranges, and field names",
  ].join("\n")

  return [
    "## Worker Guidance",
    "- Read the objective carefully before acting",
    "- Use the most direct tool available: shell for CLI, edit_file for code, browser_use for web",
    "- Verify each step before moving to the next",
    "- Keep scope tight: your assigned slice only",
  ].join("\n")
}

export async function injectAgentInput(idOrPrefix: string, message: string): Promise<AgentTaskView | null> {
  const id = resolveAgentId(idOrPrefix)
  const task = getAgentTask(id)
  if (!task) return null
  const updatedContext = [task.context, `[Injected input at ${new Date().toISOString()}]: ${message}`]
    .filter(Boolean).join("\n\n")
  updateAgentTask(id, { context: updatedContext, status: "queued", error: "", resumable: true })
  queuedHistory.set(id, [])
  void pumpAgentQueue()
  return getAgentTask(id)
}

function inferTerminalStatus(text: string, aborted?: boolean, hitLimit?: boolean): AgentTaskStatus {
  if (aborted) return "stopped"
  if (/\bNEEDS_INPUT\b|need(s)? (your|user) input|requires user input/i.test(text)) return "needs_input"
  if (hitLimit) return "interrupted"
  if (/\b(blocked|cannot continue|can't continue|unable to proceed)\b/i.test(text)) return "needs_input"
  if (/\b(failed|error:|could not complete)\b/i.test(text) && !/\b(fixed|resolved|succeeded|completed)\b/i.test(text)) return "failed"
  return "done"
}

function extractEvidence(text: string, toolsUsed: string[]): Json {
  const evidenceLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(evidence|verified|proof|checked|created|changed|ran|result)[:\-]/i.test(line))
    .slice(0, 20)
  return { evidenceLines, toolsUsed }
}

function extractBlockers(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /\b(blocked|missing|permission|credential|cannot|can't|unable|needs input)\b/i.test(line))
    .slice(0, 12)
}

function resolveAgentId(idOrPrefix: string): string {
  const needle = idOrPrefix.trim()
  if (!needle) return needle
  const exact = getAgentTask(needle)
  if (exact) return exact.id
  const match = listAgentTasks({ limit: 500 }).find((task) => task.id.startsWith(needle))
  return match?.id ?? needle
}

function normalizeRole(role?: string): string {
  const value = role?.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_") ?? ""
  return value || "worker"
}

function clampPriority(priority?: number): number {
  if (!Number.isFinite(priority)) return 0
  return Math.max(-10, Math.min(10, Math.trunc(priority ?? 0)))
}

function summarize(text: string, max: number): string {
  const clean = text.trim()
  return clean.length > max ? clean.slice(0, max) + `\n...[truncated ${clean.length - max} chars]` : clean
}
