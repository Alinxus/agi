// Task planner — classify intent first, then plan if needed.
// Architecture: classifyIntent → resolveTask → planTask
// Single low-risk requests skip planning entirely.
// High-risk patterns are hardcoded — never delegated to the model.

import { getProvider } from "../providers/index.js"
import { applyDomainAutonomyPreference, type DesiredAutonomy } from "../trust/autonomy.js"
import { heuristicIntent, mergeIntentWithHeuristics } from "../reasoning/kernel.js"
import type { Message } from "../../../protocol/types.js"

// ─── Types ────────────────────────────────────────────────────────────────────

export type ToolHint =
  | "screen"
  | "browser"
  | "shell"
  | "memory"
  | "email"
  | "calendar"
  | "files"
  | "automation"
  | "none"

export type RiskLevel = "low" | "medium" | "high"
export type RequestType = "single" | "multi" | "high_risk"

export interface Intent {
  type: RequestType
  risk: RiskLevel
  primaryTool: ToolHint
  reason: string
}

export interface IntentFrame {
  userMessage: string
  mode: "do_now" | "watch" | "remind" | "draft" | "think" | "chat" | "companion"
  desiredAutonomy: DesiredAutonomy
  domain: string
  risk: RiskLevel
  successCondition: string
  deadline: string
  whetherToInterrupt: "never" | "if_blocked" | "when_ready" | "urgent"
  primaryTool: ToolHint
  intentSummary: string
  autonomyRationale: string
}

export interface Plan {
  steps: PlanStep[]
  needsConfirmation: boolean
  summary: string
}

export interface PlanStep {
  index: number
  description: string
  toolHint: ToolHint
  risk: RiskLevel
}

export interface ResolvedTask {
  intent: Intent
  plan: Plan | null // null = single-shot, execute directly
}

// ─── Hardcoded risk overrides ─────────────────────────────────────────────────
// These never get delegated to the model. If a request matches, confirmation
// is required regardless of what the model says.

const ALWAYS_CONFIRM: RegExp[] = [
  /send.*email|email.*to|reply.*email/i,
  /delete.*file|rm\s+-rf|remove.*folder/i,
  /deploy.*prod|push.*main|push.*master/i,
  /financial|transaction|payment|transfer/i,
  /post.*twitter|tweet|post.*linkedin/i,
  /permanent|irreversible/i,
]

const ELEVATED_RISK: RegExp[] = [
  ...ALWAYS_CONFIRM,
  /overwrite|truncate/i,
  /format.*drive|wipe/i,
  /terminate|kill.*process/i,
]

function auditRequest(request: string): { mustConfirm: boolean; floorRisk: RiskLevel } {
  const mustConfirm = ALWAYS_CONFIRM.some((p) => p.test(request))
  const isElevated = ELEVATED_RISK.some((p) => p.test(request))
  return {
    mustConfirm,
    floorRisk: isElevated ? "high" : mustConfirm ? "medium" : "low",
  }
}

export function buildIntentFrame(request: string, intent: Intent): IntentFrame {
  const q = request.toLowerCase()
  const mode: IntentFrame["mode"] =
    /\b(keep me company|stay with me|hang out|talk with me|be with me)\b/.test(q) ? "companion" :
    /\b(watch|monitor|keep an eye|tell me if|let me know if|alert me if)\b/.test(q) ? "watch" :
    /\b(remind|remember|don't forget)\b/.test(q) ? "remind" :
    /\b(draft|write.*draft|prepare|but don'?t send|do not send|without sending)\b/.test(q) ? "draft" :
    /\b(help me think|think through|brainstorm|decide)\b/.test(q) ? "think" :
    intent.primaryTool === "none" && intent.type === "single" ? "chat" :
    "do_now"

  const domain = inferDomain(q)

  const desiredAutonomy = inferDesiredAutonomy(q, intent, mode)
  const deadline = inferDeadline(request)
  const whetherToInterrupt = inferInterruptPreference(q, mode, deadline)
  const baseFrame: IntentFrame = {
    userMessage: request,
    mode,
    desiredAutonomy,
    domain,
    risk: intent.risk,
    successCondition: inferSuccessCondition(request, domain, mode),
    deadline,
    whetherToInterrupt,
    primaryTool: intent.primaryTool,
    intentSummary: summarizeIntent(request, mode, domain),
    autonomyRationale: explainAutonomy(mode, desiredAutonomy, intent.risk, domain),
  }

  return applyDomainAutonomyPreference(baseFrame)
}

function inferDomain(q: string): string {
  return (
    /\b(email|inbox|reply|message|dm)\b/.test(q) ? "communication" :
    /\b(calendar|meeting|schedule|book)\b/.test(q) ? "calendar" :
    /\b(code|bug|build|test|deploy|aws|docker|repo)\b/.test(q) ? "coding" :
    /\b(resolve|premiere|clip|video|grade|audio|photo)\b/.test(q) ? "creative" :
    /\b(birthday|anniversary|dad|mom|friend|partner|family)\b/.test(q) ? "relationship" :
    /\b(lease|landlord|legal|contract|deposit)\b/.test(q) ? "legal" :
    /\b(bank|bill|subscription|refund|money|invoice|salary|compensation|offer|negotiate)\b/.test(q) ? "money" :
    /\b(tired|sleep|rest|overwhelmed|burned out|health)\b/.test(q) ? "wellbeing" :
    /\b(scam|security|password|token|api key|phishing)\b/.test(q) ? "security" :
    "general"
  )
}

function inferDesiredAutonomy(q: string, intent: Intent, mode: IntentFrame["mode"]): DesiredAutonomy {
  if (mode === "watch" || mode === "remind" || mode === "companion") return "observe"
  if (mode === "think" || mode === "chat") return "suggest"
  if (mode === "draft" || /\b(draft|prepare|preview)\b/.test(q)) return "draft"
  if (/\b(stage|but don'?t|do not|don'?t send|without sending|ask me before)\b/.test(q)) return "stage"
  if (/\b(send|publish|deploy|buy|purchase|delete|call|submit|book|schedule|cancel)\b/.test(q)) return "stage"
  if (intent.risk === "low") return "act_local"
  return "stage"
}

function inferDeadline(request: string): string {
  const deadlineMatch = request.match(/\b(today|tomorrow|tonight|in \d+ (?:minutes|hours|days)|at \d{1,2}(?::\d{2})?\s?(?:am|pm)?|by [^,.!?]+)/i)
  return deadlineMatch?.[0] ?? ""
}

function inferInterruptPreference(q: string, mode: IntentFrame["mode"], deadline: string): IntentFrame["whetherToInterrupt"] {
  if (/\b(urgent|asap|now|immediately|interrupt me)\b/.test(q)) return "urgent"
  if (/\b(don'?t interrupt|do not interrupt|silently|quietly|no notifications)\b/.test(q)) return "never"
  if (mode === "watch") return "if_blocked"
  if (mode === "remind" || deadline) return "when_ready"
  if (mode === "companion") return "when_ready"
  return "when_ready"
}

function summarizeIntent(request: string, mode: IntentFrame["mode"], domain: string): string {
  return `${mode} intent in ${domain}: ${request.trim().slice(0, 160)}`
}

function explainAutonomy(mode: IntentFrame["mode"], autonomy: DesiredAutonomy, risk: RiskLevel, domain: string): string {
  if (mode === "watch") return "User asked Marrow to observe and interrupt only on the watch condition."
  if (mode === "remind") return "User asked for future resurfacing, not immediate action."
  if (mode === "draft") return "User asked for prepared content; Stage First prevents unapproved external action."
  if (mode === "companion") return "User wants presence/conversation, not task execution."
  if (risk === "high") return `High-risk ${domain} work is capped at staged autonomy.`
  return `Default autonomy inferred as ${autonomy} for ${domain}.`
}

function inferSuccessCondition(request: string, domain: string, mode: IntentFrame["mode"]): string {
  if (mode === "watch") return "watch condition is active and Marrow interrupts only if the condition is met"
  if (mode === "remind") return "reminder is captured with timing/context and can be surfaced later"
  if (mode === "draft") return "a staged draft or artifact exists and is ready for review"
  if (mode === "think") return "the options, tradeoffs, and recommendation are clear"
  if (mode === "companion") return "the user feels accompanied without unwanted task execution"
  if (domain === "coding") return "the code/task is verified by diagnostics or tests"
  if (domain === "creative") return "a reversible creative edit is staged with before/after evidence"
  if (domain === "communication") return "messages are triaged or drafted without unapproved sending"
  if (domain === "security") return "the risky action is verified or safely blocked"
  return `the user request is completed and verified: ${request.slice(0, 120)}`
}

// ─── Prompts ──────────────────────────────────────────────────────────────────

const CLASSIFIER_SYSTEM = `You are an intent classifier for an AI desktop agent.
Analyze the request and any conversation history provided.

Output ONLY valid JSON. No prose, no markdown.

{
  "type": "single" | "multi" | "high_risk",
  "risk": "low" | "medium" | "high",
  "primaryTool": "screen" | "browser" | "shell" | "memory" | "email" | "calendar" | "files" | "automation" | "none",
  "reason": "one line"
}

type rules:
- "single": one action, one tool, answerable in one shot
- "multi": requires multiple distinct steps or more than one tool
- "high_risk": sends messages to real people, deletes data, deploys code, financial actions

risk rules:
- "low": read-only, no side effects
- "medium": writes files, opens apps, installs software, downloads things
- "high": irreversible, or has external effects on other people or systems

Be conservative:
- "fix", "debug", "implement", "deploy", "research", "scan", "review", "set up", "integrate", and "refactor" are usually multi.
- "send", "delete", "publish", "buy", "pay", "submit", "call", production deploys, legal/financial submissions are high_risk.
- Do not classify work as low risk just because the user sounds casual.
When unsure between single/multi, choose multi.`

const PLANNER_SYSTEM = `You are a task planning module for an AI desktop agent.
Given a user request and conversation context, produce a concrete execution plan.

Output ONLY valid JSON. No prose, no markdown.

{
  "summary": "one sentence — the overall goal",
  "needsConfirmation": true | false,
  "steps": [
    {
      "index": 1,
      "description": "concrete, specific action",
      "toolHint": "screen" | "browser" | "shell" | "memory" | "email" | "calendar" | "files" | "automation" | "none",
      "risk": "low" | "medium" | "high"
    }
  ]
}

needsConfirmation = true ONLY for: sending emails to real people, financial transactions,
permanently deleting files, deploying to production, posting publicly.

Step count: 1 for simple tasks, 3-8 for complex ones.
Each step should map to exactly one tool. Be concrete; no vague steps like "handle the task".

Planning rules:
- First inspect the relevant context/source before changing anything.
- Include verification steps for nontrivial work.
- For external, destructive, spending, publishing, production, legal/financial, phone, or send actions: stage a draft/plan/artifact before approval.
- Prefer reversible local actions and explicit rollback paths.`

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildContextBlock(history: Message[], limit = 6): string {
  const window = history.slice(-limit)
  if (window.length === 0) return ""
  return `Recent conversation:\n${window.map((m) => `${m.role}: ${m.content}`).join("\n")}\n\n`
}

async function streamToString(
  provider: ReturnType<typeof getProvider>,
  messages: Message[],
  opts: Parameters<ReturnType<typeof getProvider>["chat"]>[1]
): Promise<string> {
  let raw = ""
  for await (const chunk of provider.chat(messages, opts)) {
    if (chunk.type === "text") raw += chunk.delta
  }
  return raw
}

function parseJSON<T>(raw: string): T {
  const clean = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
  return JSON.parse(clean) as T
}

// ─── classifyIntent ───────────────────────────────────────────────────────────

export async function classifyIntent(
  request: string,
  history: Message[],
  model: string
): Promise<Intent> {
  const provider = getProvider(model)
  const context = buildContextBlock(history)

  const messages: Message[] = [
    { role: "user", content: `${context}Classify this request: ${request}` },
  ]

  const raw = await streamToString(provider, messages, {
    model,
    systemPrompt: CLASSIFIER_SYSTEM,
    maxTokens: 256,
    temperature: 0,
  })

  const { mustConfirm, floorRisk } = auditRequest(request)

  try {
    const intent = parseJSON<Intent>(raw)

    // Hardcoded overrides — model cannot downgrade these
    if (floorRisk === "high" || mustConfirm) {
      intent.risk = "high"
      intent.type = "high_risk"
    } else if (floorRisk === "medium" && intent.risk === "low") {
      intent.risk = "medium"
    }

    return mergeIntentWithHeuristics(intent, request)
  } catch {
    const heuristic = heuristicIntent(request)
    // Conservative fallback — never assume safe
    return {
      ...heuristic,
      type: floorRisk === "high" ? "high_risk" : heuristic.type,
      risk: floorRisk === "low" ? heuristic.risk : floorRisk,
      reason: "classification failed — defaulting to conservative",
    }
  }
}

// ─── planTask ─────────────────────────────────────────────────────────────────

export async function planTask(
  request: string,
  history: Message[],
  model: string,
  intent?: Intent
): Promise<Plan> {
  const provider = getProvider(model)
  const context = buildContextBlock(history)

  const messages: Message[] = [
    { role: "user", content: `${context}Plan this task: ${request}` },
  ]

  const raw = await streamToString(provider, messages, {
    model,
    systemPrompt: PLANNER_SYSTEM,
    maxTokens: 1024,
    temperature: 0,
  })

  const { mustConfirm, floorRisk } = auditRequest(request)

  try {
    const plan = parseJSON<Plan>(raw)

    // Hardcoded overrides
    if (mustConfirm) plan.needsConfirmation = true

    // Escalate step risk to match the floor — model cannot silently downgrade
    if (floorRisk !== "low") {
      plan.steps = plan.steps.map((step) => ({
        ...step,
        risk:
          floorRisk === "high" && step.risk === "low"
            ? "medium"
            : step.risk === "low" && floorRisk === "medium"
            ? "medium"
            : step.risk,
      }))
    }

    return plan
  } catch {
    // Fallback — never silently set risk: "low"
    return {
      summary: request.slice(0, 120),
      needsConfirmation: mustConfirm || floorRisk === "high",
      steps: [
        {
          index: 1,
          description: request,
          toolHint: intent?.primaryTool ?? "none",
          risk: floorRisk === "low" ? "medium" : floorRisk, // never silently "low"
        },
      ],
    }
  }
}

// ─── resolveTask — main entry point ───────────────────────────────────────────

export async function resolveTask(
  request: string,
  history: Message[],
  model: string
): Promise<ResolvedTask> {
  const intent = await classifyIntent(request, history, model)

  // Single low-risk: skip planning, execute directly
  if (intent.type === "single" && intent.risk === "low") {
    return { intent, plan: null }
  }

  const plan = await planTask(request, history, model, intent)
  return { intent, plan }
}
