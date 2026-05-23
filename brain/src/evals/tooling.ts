// Universal action schema replay.
// Run with: npm run eval:tooling

import { getActionContract, getActionState, wrapToolResult } from "../tools/action_schema.js"

const startedAt = Date.now() - 25

const stage = wrapToolResult({
  toolName: "stage_artifact",
  toolInput: { kind: "draft", title: "Reply", body: "Hello" },
  risk: "low",
  startedAt,
  result: { success: true, data: { id: "stage-1", path: "C:/Users/pc/.marrow/staged/reply.md" } },
})

const shellMutation = wrapToolResult({
  toolName: "run_shell",
  toolInput: { command: "npm install left-pad" },
  risk: "medium",
  startedAt,
  result: { success: true, data: { stdout: "added 1 package" } },
})

const failedDelete = wrapToolResult({
  toolName: "delete_file",
  toolInput: { path: "missing.txt" },
  risk: "high",
  startedAt,
  result: { success: false, error: "ENOENT: file not found" },
})

const contract = getActionContract("email_send", "medium")
const state = getActionState()

const checks = [
  {
    name: "stage-artifact-envelope",
    ok:
      stage.action?.tier === "stage" &&
      stage.action.verification.status === "verified" &&
      stage.action.effects.some((e) => e.includes("Staged") || e.includes("artifact") || e.includes("Touched path")),
  },
  {
    name: "shell-mutation-needs-verification",
    ok:
      shellMutation.action?.tier === "act_local" &&
      shellMutation.action.verification.status === "needs_verification" &&
      shellMutation.action.verification.next.includes("Inspect"),
  },
  {
    name: "failed-action-has-failure-verification",
    ok:
      failedDelete.action?.tier === "delete" &&
      failedDelete.action.verification.status === "failed" &&
      failedDelete.action.verification.evidence.some((e) => e.includes("ENOENT")),
  },
  {
    name: "contract-has-universal-fields",
    ok:
      contract.preconditions.length > 0 &&
      contract.sideEffects.length > 0 &&
      contract.externalParty &&
      contract.undoStrategy.length > 0 &&
      contract.verificationStrategy.length > 0,
  },
  {
    name: "shared-action-state-updated",
    ok:
      state.lastTool === "delete_file" &&
      state.lastVerificationStatus === "failed" &&
      state.lastError.includes("ENOENT"),
  },
]

let failures = 0
for (const c of checks) {
  console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!c.ok) failures++
}

if (failures > 0) {
  console.log(JSON.stringify({ stage, shellMutation, failedDelete, contract, state }, null, 2))
  process.exit(1)
}
