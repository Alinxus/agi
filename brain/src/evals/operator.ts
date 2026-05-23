import {
  createOperatorRun,
  getOperatorRun,
  getSpineScorecard,
  listOperatorRuns,
  markInterruptedOperatorRuns,
  updateOperatorRun,
} from "../spine/db.js"
import { operatorToolDefinitions } from "../tools/operator.js"
import { getToolCatalogMarkdown, selectToolDefinitions } from "../tools/index.js"

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error("FAIL:", msg)
    process.exitCode = 1
  } else {
    console.log("PASS:", msg)
  }
}

const names = new Set(operatorToolDefinitions.map((tool) => tool.name))
for (const name of ["operator_start", "operator_status", "operator_list", "operator_stop", "operator_resume", "operator_checkpoint"]) {
  assert(names.has(name), `operator tool exists: ${name}`)
}

const deployTools = new Set(selectToolDefinitions("deploy this app end to end to cloudflare and handle wrangler login if needed").map((tool) => tool.name))
assert(deployTools.has("operator_start"), "tool selector includes operator_start for end-to-end deploy")
assert(deployTools.has("browse_cli") || deployTools.has("browser_use"), "tool selector includes browser layer for auth/deploy flow")
assert(deployTools.has("operator_checkpoint"), "tool selector includes operator_checkpoint for operator progress")

const setupTools = new Set(selectToolDefinitions("set up google services oauth api key for this project do it for me").map((tool) => tool.name))
assert(setupTools.has("operator_start"), "tool selector includes operator_start for setup/auth")
assert(setupTools.has("browser_use"), "tool selector includes browser_use for setup/auth")
assert(setupTools.has("browser_use_setup") || setupTools.has("browser_use_health"), "tool selector includes browser-use diagnostics for setup/auth")

const catalog = getToolCatalogMarkdown()
assert(catalog.includes("operator_start"), "tool catalog advertises operator_start")

const id = createOperatorRun({
  sessionId: "eval-session",
  goal: "Deploy eval app end to end.",
  context: "eval",
  status: "running",
  model: "eval-model",
  mode: "stage_first",
  sandbox: "auto",
  workspace: "~/.marrow/operator",
  strategy: { phases: ["inspect", "verify"] },
  approvalBoundaries: ["production deploy"],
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

updateOperatorRun(id, {
  status: "needs_approval",
  steps: 4,
  result: "Approval boundary: production deploy is staged.",
  toolsUsed: ["run_shell", "stage_artifact"],
  evidence: { build: "passed" },
  blockers: ["needs approval for production deploy"],
})

const run = getOperatorRun(id)
assert(Boolean(run), "operator run can be read back")
assert(run?.status === "needs_approval", "operator run status updates")
assert(run?.toolsUsed.includes("stage_artifact") === true, "operator run stores tools used")
assert(listOperatorRuns({ status: "needs_approval", limit: 10 }).some((row) => row.id === id), "operator runs can be listed by status")

const interruptedId = createOperatorRun({
  sessionId: "eval-session",
  goal: "Queued operator should recover as interrupted.",
  context: "eval",
  status: "queued",
  model: "eval-model",
  mode: "stage_first",
  sandbox: "auto",
  workspace: "~/.marrow/operator",
  strategy: {},
  approvalBoundaries: [],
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
const changed = markInterruptedOperatorRuns()
assert(changed >= 1, "recovery marks queued/running operator runs")
assert(getOperatorRun(interruptedId)?.status === "interrupted", "operator recovery sets interrupted status")

const scorecard = getSpineScorecard()
assert(Number(scorecard["operator_runs"] ?? 0) >= 2, "scorecard counts operator runs")

if (!process.exitCode) console.log("Operator eval passed.")
