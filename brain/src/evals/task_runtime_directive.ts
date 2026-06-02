// Task runtime directive replay.
// Run with: npm run eval:task-runtime-directive

import { buildTaskRuntimeDirective } from "../tasks/runtime.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

const directive = buildTaskRuntimeDirective({
  successCondition: "tests pass and the user can launch the app",
  successChecks: [
    "Diagnostics, tests, build output, or a minimal verification command supports the result.",
    "Relevant tool results or artifacts are captured as evidence.",
  ],
  rollbackPlan: "Use git/audit diffs to revert file changes; rerun diagnostics after rollback.",
  recoveryGuidance: [
    {
      rootCause: "missing dependency or tool",
      nextAttemptGuidance: "Check installed tools and package manager state before running the main workflow.",
      confidence: 0.8,
    },
  ],
  useExecutor: true,
  domain: "coding",
  risk: "medium",
})

assert(directive.includes("Success condition: tests pass"), "directive should include success condition")
assert(directive.includes("Mode: multi-step execution; domain=coding; risk=medium"), "directive should include runtime mode")
assert(directive.includes("Required checks:"), "directive should include required checks")
assert(directive.includes("Rollback/safety posture:"), "directive should include rollback posture")
assert(directive.includes("Recovery memory:"), "directive should include recovery guidance")
assert(directive.includes("NEXT_REQUIRED"), "directive should force mandatory follow-up on unverified tool observations")
assert(directive.includes("Final answer must separate"), "directive should shape final answer")
pass("task runtime directive carries operator contract")
