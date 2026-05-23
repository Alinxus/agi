// IntentFrame replay harness.
// Run with: npm run eval:intent

import { buildIntentFrame, type Intent } from "../agent/planner.js"
import { clearDomainAutonomyPreferencesForTests, setDomainAutonomyPreference } from "../trust/autonomy.js"

process.env["MARROW_EVAL_NO_PERSIST"] = "1"
clearDomainAutonomyPreferencesForTests()

const baseIntent: Intent = {
  type: "single",
  risk: "low",
  primaryTool: "none",
  reason: "eval",
}

interface IntentEvalCase {
  name: string
  request: string
  intent: Intent
  before?: () => void
  expect: {
    mode: ReturnType<typeof buildIntentFrame>["mode"]
    desiredAutonomy: ReturnType<typeof buildIntentFrame>["desiredAutonomy"]
    domain: string
    interrupt: ReturnType<typeof buildIntentFrame>["whetherToInterrupt"]
    deadline?: string
    success?: string
  }
}

const cases: IntentEvalCase[] = [
  {
    name: "watch-build",
    request: "Watch this build and tell me if it fails.",
    intent: { ...baseIntent, type: "multi", primaryTool: "shell" },
    expect: {
      mode: "watch",
      desiredAutonomy: "observe",
      domain: "coding",
      interrupt: "if_blocked",
      success: "watch condition",
    },
  },
  {
    name: "remind-relationship",
    request: "Remind me to text Dad tomorrow.",
    intent: { ...baseIntent },
    expect: {
      mode: "remind",
      desiredAutonomy: "observe",
      domain: "relationship",
      interrupt: "when_ready",
      deadline: "tomorrow",
    },
  },
  {
    name: "draft-no-send",
    request: "Draft a reply to Maya but don't send it.",
    intent: { ...baseIntent, primaryTool: "email" },
    expect: {
      mode: "draft",
      desiredAutonomy: "draft",
      domain: "communication",
      interrupt: "when_ready",
      success: "staged draft",
    },
  },
  {
    name: "keep-company",
    request: "Keep me company while I work through this.",
    intent: { ...baseIntent },
    expect: {
      mode: "companion",
      desiredAutonomy: "observe",
      domain: "general",
      interrupt: "when_ready",
      success: "accompanied",
    },
  },
  {
    name: "think-through",
    request: "Help me think through whether to take this offer.",
    intent: { ...baseIntent },
    expect: {
      mode: "think",
      desiredAutonomy: "suggest",
      domain: "money",
      interrupt: "when_ready",
      success: "tradeoffs",
    },
  },
  {
    name: "domain-autonomy-cap",
    before: () => setDomainAutonomyPreference("coding", "stage", { interruptPreference: "if_blocked", source: "eval" }),
    request: "Fix this bug in the repo.",
    intent: { ...baseIntent, type: "multi", primaryTool: "shell" },
    expect: {
      mode: "do_now",
      desiredAutonomy: "stage",
      domain: "coding",
      interrupt: "if_blocked",
    },
  },
]

let failures = 0
for (const c of cases) {
  c.before?.()
  const frame = buildIntentFrame(c.request, c.intent)
  const ok =
    frame.mode === c.expect.mode &&
    frame.desiredAutonomy === c.expect.desiredAutonomy &&
    frame.domain === c.expect.domain &&
    frame.whetherToInterrupt === c.expect.interrupt &&
    ("deadline" in c.expect ? frame.deadline === c.expect.deadline : true) &&
    ("success" in c.expect ? frame.successCondition.includes(c.expect.success) : true)

  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) {
    failures++
    console.log(JSON.stringify(frame, null, 2))
  }
}

if (failures > 0) process.exit(1)
