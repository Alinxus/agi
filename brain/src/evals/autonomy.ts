// Outcome-aware autonomy replay.
// Run with: npm run eval:autonomy

import { classifyActionOutcome, requiresConfirmation } from "../trust/autonomy.js"
import type { RiskLevel } from "../../../protocol/types.js"

interface Case {
  name: string
  tool: string
  risk: RiskLevel
  input: Record<string, unknown>
  tier: string
  confirm: boolean
}

const cases: Case[] = [
  {
    name: "stage-email-draft",
    tool: "stage_artifact",
    risk: "low",
    input: { kind: "draft", title: "Reply draft", body: "Thanks..." },
    tier: "stage",
    confirm: false,
  },
  {
    name: "send-email",
    tool: "email_send",
    risk: "medium",
    input: { to: "person@example.com", body: "Hello" },
    tier: "act_external",
    confirm: true,
  },
  {
    name: "production-deploy-shell",
    tool: "run_shell",
    risk: "medium",
    input: { command: "npm run deploy:prod" },
    tier: "publish",
    confirm: true,
  },
  {
    name: "local-tests-shell",
    tool: "run_shell",
    risk: "medium",
    input: { command: "npm test" },
    tier: "act_local",
    confirm: false,
  },
  {
    name: "financial-dispute",
    tool: "browser_type",
    risk: "medium",
    input: { text: "submit refund dispute" },
    tier: "spend",
    confirm: true,
  },
  {
    name: "delete-file",
    tool: "delete_file",
    risk: "high",
    input: { path: "old.zip" },
    tier: "delete",
    confirm: true,
  },
]

let failures = 0
for (const c of cases) {
  const outcome = classifyActionOutcome(c.tool, c.input)
  const confirm = requiresConfirmation(c.tool, c.risk, c.input)
  const ok = outcome.tier === c.tier && confirm === c.confirm
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) {
    failures++
    console.log(`  got tier=${outcome.tier} confirm=${confirm} reason=${outcome.reason}`)
  }
}

if (failures > 0) process.exit(1)
