// Tool evidence contract replay.
// Run with: npm run eval:tool-evidence

import { formatToolObservation, summarizeToolEvidence } from "../tools/evidence.js"
import type { ToolResult } from "../../../protocol/types.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

const verifiedResult: ToolResult = {
  success: true,
  data: { path: "src/app.ts" },
  action: {
    toolName: "edit_file",
    inputHash: "fixture",
    risk: "medium",
    tier: "mutate_local",
    preconditions: ["Current file contents have been inspected."],
    sideEffects: ["Local files may change."],
    effects: ["updated src/app.ts"],
    undoStrategy: "Use git diff to revert file changes.",
    verificationStrategy: "Read the changed file and run relevant diagnostics/tests.",
    verification: {
      status: "verified",
      evidence: ["read back src/app.ts", "typecheck passed"],
      next: "Continue with final response.",
    },
    sharedState: {},
    startedAt: 1,
    completedAt: 13,
    durationMs: 12,
  },
}

{
  const evidence = summarizeToolEvidence("edit_file", { path: "src/app.ts" }, verifiedResult)
  assert(evidence.success === true, "verified tool should be successful")
  assert(evidence.risk === "medium", "risk should be preserved")
  assert(evidence.verificationStatus === "verified", "verification status should be preserved")
  assert(evidence.evidence.includes("typecheck passed"), "explicit evidence should be preserved")
  pass("summarizes action envelope evidence")
}

{
  const observation = formatToolObservation({ name: "edit_file", input: { path: "src/app.ts" }, result: verifiedResult, durationMs: 12 }, 10_000)
  assert(observation.includes("RESULT: success risk=medium"), "observation should expose result summary")
  assert(observation.includes("EVIDENCE:"), "observation should include evidence block")
  assert(observation.includes("NEXT: Continue with final response."), "verified observation should use NEXT")
  pass("formats verified observation")
}

const needsVerification: ToolResult = {
  success: true,
  data: { path: "dist/app.js" },
  action: {
    toolName: "build",
    inputHash: "fixture",
    risk: "low",
    tier: "read_local",
    preconditions: [],
    sideEffects: [],
    effects: [],
    undoStrategy: "Verify state and reverse with the corresponding tool when possible.",
    verificationStrategy: "Inspect returned ToolResult success/data/error.",
    verification: {
      status: "needs_verification",
      evidence: ["build command exited 0"],
      next: "Run the relevant smoke test before claiming launch readiness.",
    },
    sharedState: {},
    startedAt: 20,
    completedAt: 119,
    durationMs: 99,
  },
}

{
  const observation = formatToolObservation({ name: "build", result: needsVerification, durationMs: 99 }, 10_000)
  assert(observation.includes("NEXT_REQUIRED: Run the relevant smoke test"), "needs_verification should force next required work")
  pass("marks unfinished verification as mandatory")
}

{
  const fallback: ToolResult = { success: true, data: { url: "https://example.test" } }
  const evidence = summarizeToolEvidence("open_url", {}, fallback)
  assert(evidence.evidence.includes("url: https://example.test"), "fallback evidence should capture URLs")
  pass("infers fallback evidence")
}
