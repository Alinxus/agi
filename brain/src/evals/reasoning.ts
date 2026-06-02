// Deterministic reasoning kernel replay.
// Run with: npm run eval:reasoning

import { buildIntentFrame, type Intent } from "../agent/planner.js"
import { buildReasoningFrame, critiqueCompletion, heuristicIntent, mergeIntentWithHeuristics } from "../reasoning/kernel.js"
import type { AgentResult } from "../agent/loop.js"

const weakModelIntent: Intent = {
  type: "single",
  risk: "low",
  primaryTool: "none",
  reason: "weak model underestimated task",
}

const request = "Fix the failing tests in this repo and verify the build."
const heuristic = heuristicIntent(request)
const merged = mergeIntentWithHeuristics(weakModelIntent, request)
const frame = buildIntentFrame(request, merged)
const reasoning = buildReasoningFrame({
  request,
  intent: merged,
  intentFrame: frame,
  plannedSteps: [{ index: 1, description: "Run tests", toolHint: "shell", risk: "low" }],
})

const badResult: AgentResult = {
  finalText: "Done, fixed it.",
  steps: 1,
  history: [],
  toolsUsed: [],
  toolEvidence: [],
}

const goodResult: AgentResult = {
  finalText: "Fixed and verified. Tests passed.",
  steps: 4,
  history: [],
  toolsUsed: ["code_search", "read_file", "run_tests"],
  toolEvidence: [],
}

const badCritique = critiqueCompletion(frame, badResult)
const goodCritique = critiqueCompletion(frame, goodResult)

const checks = [
  {
    name: "heuristic-upgrades-weak-model",
    ok: heuristic.type === "multi" && merged.type === "multi" && merged.primaryTool === "shell",
  },
  {
    name: "reasoning-playbook-coding",
    ok:
      reasoning.domain === "coding" &&
      reasoning.firstMoves.some((m) => m.includes("Inspect repo")) &&
      reasoning.verificationMoves.some((m) => m.includes("test")),
  },
  {
    name: "critic-blocks-unsupported-completion",
    ok: !badCritique.passed && badCritique.missingEvidence.length > 0,
  },
  {
    name: "critic-accepts-verified-completion",
    ok: goodCritique.passed && goodCritique.confidence > badCritique.confidence,
  },
]

let failures = 0
for (const c of checks) {
  console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!c.ok) failures++
}

if (failures > 0) {
  console.log(JSON.stringify({ heuristic, merged, frame, reasoning, badCritique, goodCritique }, null, 2))
  process.exit(1)
}
