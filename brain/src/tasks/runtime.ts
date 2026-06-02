import type { Intent, IntentFrame, PlanStep } from "../agent/planner.js"
import type { AgentResult } from "../agent/loop.js"
import { buildReasoningFrame, critiqueCompletion, inferEvidence } from "../reasoning/kernel.js"
import { queryTaskRecoveryMemories, upsertTaskRecoveryMemory } from "../spine/db.js"
import type { Json, OutcomeEventRecord, TaskRecoveryMemoryRecord, TaskRunRecord } from "../spine/db.js"

export interface TaskRuntimeDraft {
  record: TaskRunRecord
  successChecks: string[]
  rollbackPlan: string
  reasoning: ReturnType<typeof buildReasoningFrame>
  directive: string
}

export interface TaskRuntimeCompletion {
  patch: Partial<TaskRunRecord>
  outcome: OutcomeEventRecord
  recoveryMemory?: TaskRecoveryMemoryRecord
}

export function buildTaskRuntimeDraft(input: {
  sessionId: string
  userMessage: string
  intent: Intent
  intentFrame: IntentFrame
  plannedSteps: unknown[]
  useExecutor: boolean
}): TaskRuntimeDraft {
  const successChecks = buildSuccessChecks(input.intentFrame, input.intent, input.plannedSteps)
  const successCriteria = buildSuccessCriteria(input.intentFrame, input.intent, successChecks)
  const rollbackPlan = buildRollbackPlan(input.intentFrame, input.intent)
  const recoveryGuidance = queryTaskRecoveryMemories(input.intentFrame.domain, 3)
  const reasoning = buildReasoningFrame({
    request: input.userMessage,
    intent: input.intent,
    intentFrame: input.intentFrame,
    plannedSteps: input.plannedSteps,
  })
  const assumptions = buildAssumptions(input.intentFrame, input.intent, recoveryGuidance)
  const plan = normalizePlan(input.intentFrame, input.plannedSteps)

  return {
    successChecks,
    rollbackPlan,
    reasoning,
    directive: buildTaskRuntimeDirective({
      successCondition: input.intentFrame.successCondition,
      successChecks,
      rollbackPlan,
      recoveryGuidance,
      useExecutor: input.useExecutor,
      domain: input.intentFrame.domain,
      risk: input.intent.risk,
    }),
    record: {
      sessionId: input.sessionId,
      goal: input.intentFrame.successCondition,
      plan,
      assumptions,
      successChecks,
      rollbackPlan,
      currentStep: input.useExecutor ? "investigating" : "running",
      evidence: json({
        userMessage: input.userMessage.slice(0, 500),
        intentFrame: input.intentFrame,
        plannedStepCount: input.plannedSteps.length,
        successCriteria,
        reasoning,
        recoveryGuidance: recoveryGuidance.map((r) => ({
          rootCause: r.rootCause,
          nextAttemptGuidance: r.nextAttemptGuidance,
          confidence: r.confidence,
          count: r.count,
        })),
      }),
      blockers: [],
      outcome: "running",
    },
  }
}

export function buildTaskRuntimeDirective(input: {
  successCondition: string
  successChecks: string[]
  rollbackPlan: string
  recoveryGuidance?: Array<Pick<TaskRecoveryMemoryRecord, "rootCause" | "nextAttemptGuidance" | "confidence">>
  useExecutor?: boolean
  domain?: string
  risk?: string
}): string {
  const recovery = (input.recoveryGuidance ?? [])
    .slice(0, 2)
    .map((r) => `- Previous blocker: ${r.rootCause}; next attempt: ${r.nextAttemptGuidance}`)
  return [
    "[Task runtime contract - follow this before final answer]",
    `Success condition: ${input.successCondition}`,
    `Mode: ${input.useExecutor ? "multi-step execution" : "focused turn"}${input.domain ? `; domain=${input.domain}` : ""}${input.risk ? `; risk=${input.risk}` : ""}`,
    "Required checks:",
    ...input.successChecks.map((check) => `- ${check}`),
    `Rollback/safety posture: ${input.rollbackPlan}`,
    recovery.length ? ["Recovery memory:", ...recovery].join("\n") : "",
    "Execution rules:",
    "- Start by inspecting enough context to avoid guessing.",
    "- Take the smallest reversible action that advances the success condition.",
    "- Treat tool observations marked NEXT_REQUIRED as mandatory before claiming completion.",
    "- Final answer must separate: outcome, evidence, remaining blockers, and next action if any.",
  ].filter(Boolean).join("\n")
}

export function completeTaskRuntime(input: {
  taskRunId: string
  intentFrame: IntentFrame
  result: AgentResult
  startedAt: number
}): TaskRuntimeCompletion {
  const blockers = inferResultBlockers(input.result)
  const critique = critiqueCompletion(input.intentFrame, input.result)
  if (!critique.passed) blockers.push(...critique.missingEvidence, ...critique.suspiciousClaims)
  const outcome = input.result.aborted
    ? "aborted"
    : input.result.hitLimit || blockers.length > 0
      ? "blocked"
      : "succeeded"
  const actualOutcome = summarizeActualOutcome(input.result, outcome)
  const usefulnessScore = scoreUsefulness(input.result, blockers)
  const mistakeClass = inferMistakeClass(input.result, blockers)
  const recoveryMemory = buildRecoveryMemory(input.intentFrame, mistakeClass, blockers, input.result)
  if (recoveryMemory && process.env["MARROW_EVAL_NO_PERSIST"] !== "1") {
    upsertTaskRecoveryMemory(recoveryMemory)
  }

  return {
    patch: {
      currentStep: outcome === "succeeded" ? "completed" : outcome,
      evidence: json({
        finalText: input.result.finalText.slice(0, 1000),
        steps: input.result.steps,
        toolsUsed: input.result.toolsUsed,
        toolEvidence: input.result.toolEvidence ?? [],
        elapsedSec: Math.max(0, Math.round((Date.now() - input.startedAt) / 1000)),
        verificationEvidence: inferVerificationEvidence(input.intentFrame, input.result),
        reasoningCritique: critique,
      }),
      blockers,
      outcome,
    },
    outcome: {
      taskRunId: input.taskRunId,
      predictedOutcome: input.intentFrame.successCondition,
      actualOutcome,
      userReaction: "unknown",
      usefulnessScore,
      timeSavedSec: estimateTimeSaved(input.result),
      mistakeClass,
      newRuleOrSkill: inferLearningHint(input.intentFrame, input.result, blockers),
    },
    ...(recoveryMemory ? { recoveryMemory } : {}),
  }
}

export function failTaskRuntime(input: {
  error: unknown
  intentFrame?: IntentFrame
}): Partial<TaskRunRecord> {
  const message = String(input.error).slice(0, 500)
  if (input.intentFrame && process.env["MARROW_EVAL_NO_PERSIST"] !== "1") {
    upsertTaskRecoveryMemory({
      domain: input.intentFrame.domain,
      mistakeClass: "runtime_exception",
      rootCause: message,
      nextAttemptGuidance: "Start by checking prerequisites, permissions, and the last failing operation before retrying.",
      evidence: json({ error: message }),
      confidence: 0.65,
    })
  }
  return {
    currentStep: "failed",
    blockers: [message],
    evidence: json({ error: message }),
    outcome: "failed",
  }
}

function buildSuccessCriteria(frame: IntentFrame, intent: Intent, checks: string[]): Json {
  return json({
    domain: frame.domain,
    mode: frame.mode,
    desiredAutonomy: frame.desiredAutonomy,
    risk: intent.risk,
    primary: frame.successCondition,
    checks,
    verificationRequired: frame.domain !== "general" || intent.risk !== "low",
    approvalRequired: intent.risk === "high" || frame.desiredAutonomy === "stage",
  })
}

function buildSuccessChecks(frame: IntentFrame, intent: Intent, plannedSteps: unknown[]): string[] {
  const checks = new Set<string>()
  checks.add(frame.successCondition)
  checks.add("Relevant tool results or artifacts are captured as evidence.")

  if (plannedSteps.length > 0) checks.add("Each planned step is either completed, skipped with a reason, or blocked with evidence.")
  if (intent.risk === "high" || frame.desiredAutonomy === "stage") checks.add("No external-world, destructive, spending, publishing, calling, or sending action occurs without explicit approval.")

  if (frame.domain === "coding") {
    checks.add("Diagnostics, tests, build output, or a minimal verification command supports the result.")
    checks.add("Any file changes have a clear rollback path.")
  } else if (frame.domain === "creative") {
    checks.add("Creative work is staged or reversible and includes before/after evidence.")
  } else if (frame.domain === "communication") {
    checks.add("Drafts are staged; recipients and uncertainty are flagged; nothing is sent silently.")
  } else if (frame.domain === "legal") {
    checks.add("Output is labeled as assistance, not legal advice, and requires approval before sending/submitting.")
  } else if (frame.domain === "money") {
    checks.add("Purchases, cancellations, refunds, disputes, and payments are staged only.")
  } else if (frame.domain === "security") {
    checks.add("Suspicious links, domains, senders, or credential requests are verified before interaction.")
  } else if (frame.domain === "calendar") {
    checks.add("Calendar changes are staged or confirmed before creation, cancellation, or rescheduling.")
  }

  if (frame.mode === "draft") checks.add("A reviewable staged artifact or draft exists.")
  if (frame.mode === "watch") checks.add("A watch condition and interruption threshold are explicit.")

  return [...checks]
}

function buildRollbackPlan(frame: IntentFrame, intent: Intent): string {
  if (intent.risk === "high" || frame.desiredAutonomy === "stage") {
    return "Stage first; require explicit approval before irreversible, external, financial, destructive, publishing, calling, sending, or production actions."
  }
  if (frame.domain === "coding") return "Use git/audit diffs to revert file changes; rerun diagnostics after rollback."
  if (frame.domain === "creative") return "Preserve originals; keep edits reversible or export to a new artifact."
  if (frame.domain === "communication") return "Discard staged drafts; do not send unless approved."
  if (frame.domain === "calendar") return "Read event back before changes; undo by deleting or restoring the previous event only with approval."
  return "Use audit records and staged artifacts to reverse local changes where possible."
}

function buildAssumptions(
  frame: IntentFrame,
  intent: Intent,
  recoveryGuidance: Array<TaskRecoveryMemoryRecord & { count: number }> = []
): string[] {
  const assumptions = [
    "Stage First autonomy is the default.",
    "External-world actions require approval in v1.",
  ]
  if (intent.risk !== "low") assumptions.push(`Request risk is ${intent.risk}; verification must be explicit.`)
  if (frame.deadline) assumptions.push(`Deadline signal: ${frame.deadline}.`)
  if (frame.desiredAutonomy === "observe") assumptions.push("The user asked for observation rather than action.")
  for (const r of recoveryGuidance.slice(0, 2)) {
    assumptions.push(`Recovery memory: last similar ${frame.domain} task hit "${r.rootCause}"; ${r.nextAttemptGuidance}`)
  }
  return assumptions
}

function normalizePlan(frame: IntentFrame, plannedSteps: unknown[]): Json {
  const steps = plannedSteps.map((step, i) => normalizeStep(step, i))
  return json({
    mode: frame.mode,
    domain: frame.domain,
    desiredAutonomy: frame.desiredAutonomy,
    graph: buildTaskGraph(frame, steps),
    steps,
  })
}

function buildTaskGraph(frame: IntentFrame, steps: Json[]): Json {
  const nodes = [
    { id: "understand", phase: "investigate", label: `Understand ${frame.domain} context`, dependsOn: [] },
    { id: "plan", phase: "plan", label: "Choose staged, reversible plan", dependsOn: ["understand"] },
    ...steps.map((step, i) => ({
      id: `step_${i + 1}`,
      phase: "execute",
      label: (step as { description?: string }).description ?? `Step ${i + 1}`,
      dependsOn: i === 0 ? ["plan"] : [`step_${i}`],
    })),
    {
      id: "verify",
      phase: "verify",
      label: frame.successCondition,
      dependsOn: steps.length > 0 ? [`step_${steps.length}`] : ["plan"],
    },
  ]
  return {
    nodes,
    edges: nodes.flatMap((node) =>
      (node.dependsOn as string[]).map((from) => ({ from, to: node.id }))
    ),
    currentNode: "understand",
  }
}

function normalizeStep(step: unknown, index: number): Json {
  const s = (step && typeof step === "object") ? step as Partial<PlanStep> : {}
  return {
    index: typeof s.index === "number" ? s.index : index + 1,
    description: typeof s.description === "string" ? s.description : String(step ?? ""),
    toolHint: typeof s.toolHint === "string" ? s.toolHint : "none",
    risk: typeof s.risk === "string" ? s.risk : "medium",
  }
}

function inferResultBlockers(result: AgentResult): string[] {
  const blockers: string[] = []
  if (result.hitLimit) blockers.push("step limit reached")
  if (result.aborted) blockers.push("task aborted")
  const text = result.finalText.toLowerCase()
  if (/\b(i can'?t|could not|unable to|blocked|failed|missing|permission denied|not configured)\b/.test(text)) {
    blockers.push(result.finalText.slice(0, 240))
  }
  return [...new Set(blockers)].slice(0, 5)
}

function summarizeActualOutcome(result: AgentResult, outcome: TaskRunRecord["outcome"]): string {
  const prefix = outcome === "succeeded" ? "Succeeded" : outcome === "blocked" ? "Blocked" : outcome
  const tools = result.toolsUsed.length ? ` Tools: ${[...new Set(result.toolsUsed)].join(", ")}.` : ""
  return `${prefix}: ${result.finalText.slice(0, 900)}${tools}`
}

function inferVerificationEvidence(frame: IntentFrame, result: AgentResult): string[] {
  const fromTools = (result.toolEvidence ?? []).flatMap((entry) => entry.evidence)
  return [...new Set([...fromTools, ...inferEvidence(frame, result)])].slice(0, 12)
}

function scoreUsefulness(result: AgentResult, blockers: string[]): number {
  if (result.aborted) return 0.1
  if (result.hitLimit) return 0.25
  if (blockers.length > 0) return 0.35
  let score = 0.65
  if (result.toolsUsed.length > 0) score += 0.1
  if (result.toolsUsed.includes("stage_artifact")) score += 0.1
  if (/\b(done|created|staged|verified|passed|fixed|ready)\b/i.test(result.finalText)) score += 0.1
  return Math.min(0.95, Math.round(score * 100) / 100)
}

function estimateTimeSaved(result: AgentResult): number {
  const uniqueTools = new Set(result.toolsUsed).size
  return Math.max(0, result.steps * 20 + uniqueTools * 45)
}

function inferMistakeClass(result: AgentResult, blockers: string[]): string {
  if (result.aborted) return "aborted"
  if (result.hitLimit) return "incomplete"
  if (blockers.some((b) => /not configured|missing|permission/i.test(b))) return "missing_prerequisite"
  if (blockers.length > 0) return "blocked"
  return ""
}

function inferLearningHint(frame: IntentFrame, result: AgentResult, blockers: string[]): string {
  if (blockers.length === 0 && result.toolsUsed.length >= 3) return `candidate workflow for ${frame.domain}`
  if (blockers.length > 0) return `recovery memory: ${blockers[0]}`
  return ""
}

function buildRecoveryMemory(
  frame: IntentFrame,
  mistakeClass: string,
  blockers: string[],
  result: AgentResult
): TaskRecoveryMemoryRecord | undefined {
  if (!mistakeClass || blockers.length === 0) return undefined
  const rootCause = inferRootCause(blockers, result)
  return {
    domain: frame.domain,
    mistakeClass,
    rootCause,
    nextAttemptGuidance: nextAttemptGuidance(frame.domain, mistakeClass, rootCause),
    evidence: json({
      blockers: blockers.slice(0, 3),
      toolsUsed: result.toolsUsed,
      finalText: result.finalText.slice(0, 500),
    }),
    confidence: mistakeClass === "missing_prerequisite" ? 0.8 : 0.65,
  }
}

function inferRootCause(blockers: string[], result: AgentResult): string {
  const text = `${blockers.join(" ")} ${result.finalText}`.toLowerCase()
  if (/\bmissing dependency|module not found|not installed|command not found\b/.test(text)) return "missing dependency or tool"
  if (/\bpermission denied|access denied|unauthorized|forbidden|credentials?\b/.test(text)) return "permission or credential issue"
  if (/\btimeout|timed out|step limit\b/.test(text)) return "insufficient time or step budget"
  if (/\bnot configured|missing config|env\b/.test(text)) return "missing configuration"
  return blockers[0]?.slice(0, 180) || "unknown blocker"
}

function nextAttemptGuidance(domain: string, mistakeClass: string, rootCause: string): string {
  if (rootCause === "missing dependency or tool") return "Check installed tools and package manager state before running the main workflow."
  if (rootCause === "permission or credential issue") return "Verify credentials and permissions first; stage external actions until access is confirmed."
  if (rootCause === "missing configuration") return "Inspect env/config examples and current runtime configuration before executing."
  if (rootCause === "insufficient time or step budget") return "Narrow the task, verify the smallest useful slice, then continue from saved evidence."
  if (domain === "coding" || mistakeClass === "incomplete") return "Run diagnostics early, preserve failing output, and verify with the smallest relevant test."
  return "Start from the previous blocker evidence and try a different approach before repeating the failed step."
}

function json(value: unknown): Json {
  return JSON.parse(JSON.stringify(value ?? null)) as Json
}
