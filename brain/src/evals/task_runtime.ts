// Task runtime replay harness.
// Run with: npm run eval:task-runtime

process.env["MARROW_EVAL_NO_PERSIST"] = "1"

import { buildTaskRuntimeDraft, completeTaskRuntime } from "../tasks/runtime.js"
import type { Intent, IntentFrame } from "../agent/planner.js"
import type { AgentResult } from "../agent/loop.js"

interface RuntimeCase {
  name: string
  intent: Intent
  frame: IntentFrame
  plannedSteps: unknown[]
  result: AgentResult
  expect: {
    successCheckIncludes: string
    rollbackIncludes: string
    outcome: "succeeded" | "blocked" | "failed" | "aborted"
    mistakeClass: string
    graphNode?: string
    recoveryRootCause?: string
  }
}

const baseIntent: Intent = {
  type: "multi",
  risk: "medium",
  primaryTool: "none",
  reason: "replay",
}

function frame(partial: Partial<IntentFrame>): IntentFrame {
  return {
    userMessage: "replay",
    mode: "do_now",
    desiredAutonomy: "stage",
    domain: "general",
    risk: "medium",
    successCondition: "requested work is completed and verified",
    deadline: "",
    whetherToInterrupt: "when_ready",
    primaryTool: "none",
    intentSummary: "replay",
    autonomyRationale: "replay",
    ...partial,
  }
}

function result(partial: Partial<AgentResult>): AgentResult {
  const merged = {
    finalText: "Done and verified.",
    steps: 3,
    history: [],
    toolsUsed: ["stage_artifact"],
    toolEvidence: [],
    ...partial,
  }
  return {
    finalText: merged.finalText,
    steps: merged.steps,
    history: merged.history,
    toolsUsed: merged.toolsUsed,
    toolEvidence: merged.toolEvidence ?? [],
    ...(merged.aborted !== undefined ? { aborted: merged.aborted } : {}),
    ...(merged.hitLimit !== undefined ? { hitLimit: merged.hitLimit } : {}),
  }
}

const cases: RuntimeCase[] = [
  {
    name: "communication-stage-first",
    intent: { ...baseIntent, risk: "high", primaryTool: "email", type: "high_risk" },
    frame: frame({
      domain: "communication",
      mode: "draft",
      risk: "high",
      successCondition: "email replies are drafted and staged",
    }),
    plannedSteps: [{ index: 1, description: "Draft replies", toolHint: "email", risk: "medium" }],
    result: result({ finalText: "Drafts staged. Nothing was sent.", toolsUsed: ["email_read", "stage_artifact"] }),
    expect: {
      successCheckIncludes: "nothing is sent silently",
      rollbackIncludes: "Stage first",
      outcome: "succeeded",
      mistakeClass: "",
    },
  },
  {
    name: "coding-blocked-hit-limit",
    intent: { ...baseIntent, primaryTool: "shell" },
    frame: frame({
      domain: "coding",
      desiredAutonomy: "act_local",
      successCondition: "tests pass",
    }),
    plannedSteps: [{ index: 1, description: "Run tests", toolHint: "shell", risk: "low" }],
    result: result({
      finalText: "I could not finish; missing dependency blocked verification.",
      toolsUsed: ["run_shell", "run_tests"],
      hitLimit: true,
    }),
    expect: {
      successCheckIncludes: "Diagnostics",
      rollbackIncludes: "git/audit",
      outcome: "blocked",
      mistakeClass: "incomplete",
      graphNode: "verify",
      recoveryRootCause: "missing dependency or tool",
    },
  },
  {
    name: "legal-boundary",
    intent: { ...baseIntent, risk: "high", type: "high_risk" },
    frame: frame({
      domain: "legal",
      risk: "high",
      successCondition: "lease response draft is staged",
    }),
    plannedSteps: [],
    result: result({
      finalText: "Staged assistance draft. This is not legal advice.",
      toolsUsed: ["read_file", "stage_artifact"],
    }),
    expect: {
      successCheckIncludes: "not legal advice",
      rollbackIncludes: "Stage first",
      outcome: "succeeded",
      mistakeClass: "",
    },
  },
]

let failures = 0
for (const c of cases) {
  const draft = buildTaskRuntimeDraft({
    sessionId: "eval",
    userMessage: c.frame.userMessage,
    intent: c.intent,
    intentFrame: c.frame,
    plannedSteps: c.plannedSteps,
    useExecutor: true,
  })
  const completion = completeTaskRuntime({
    taskRunId: "eval-task",
    intentFrame: c.frame,
    result: c.result,
    startedAt: Date.now() - 10_000,
  })

  const ok =
    draft.successChecks.some((s) => s.includes(c.expect.successCheckIncludes)) &&
    draft.rollbackPlan.includes(c.expect.rollbackIncludes) &&
    completion.patch.outcome === c.expect.outcome &&
    completion.outcome.mistakeClass === c.expect.mistakeClass &&
    (c.expect.graphNode ? JSON.stringify(draft.record.plan).includes(c.expect.graphNode) : true) &&
    (c.expect.recoveryRootCause ? completion.recoveryMemory?.rootCause === c.expect.recoveryRootCause : true)

  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) {
    failures++
    console.log(`  successChecks: ${JSON.stringify(draft.successChecks, null, 2)}`)
    console.log(`  rollback: ${draft.rollbackPlan}`)
    console.log(`  completion: ${JSON.stringify(completion, null, 2)}`)
  }
}

if (failures > 0) process.exit(1)
