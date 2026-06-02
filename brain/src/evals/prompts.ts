// Prompt invariants replay.
// Run with: npm run eval:prompts

import { readFileSync } from "fs"
import { buildSystemPrompt } from "../agent/prompts.js"

const system = buildSystemPrompt("gpt-4o-mini")
const systemLower = system.toLowerCase()
const executorSource = readFileSync(new URL("../agent/executor.ts", import.meta.url), "utf-8")
const plannerSource = readFileSync(new URL("../agent/planner.ts", import.meta.url), "utf-8")

const checks = [
  {
    name: "system-mentions-spine",
    ok:
      system.includes("MARROW SPINE") &&
      system.includes("[Reasoning kernel]") &&
      system.includes("[Managed memory beliefs]") &&
      system.includes("[Personal memory cognition]") &&
      system.includes("[Shared action state]"),
  },
  {
    name: "system-stage-first",
    ok:
      system.includes("Default posture: Stage First") &&
      systemLower.includes("requires explicit approval") &&
      systemLower.includes("external sends"),
  },
  {
    name: "system-verification-envelope",
    ok:
      system.includes("action.verification.status") &&
      system.includes("needs_verification") &&
      system.includes("Verify before claiming completion"),
  },
  {
    name: "system-reliable-action-core",
    ok:
      system.includes("RELIABLE ACTION CORE") &&
      system.includes("NEXT_REQUIRED is mandatory") &&
      system.includes("success condition") &&
      system.includes("required checks") &&
      system.includes("remaining blockers"),
  },
  {
    name: "system-capability-doctrine",
    ok:
      system.includes("CAPABILITY DOCTRINE") &&
      system.includes("compose tools into workflows") &&
      system.includes("When a direct tool is missing") &&
      system.includes("stage everything up to the boundary"),
  },
  {
    name: "system-self-extension",
    ok:
      system.includes("SELF-EXTENSION") &&
      system.includes("skill_save()/skill_edit()") &&
      system.includes("register_tool()") &&
      system.includes("If it teaches \"how to do a workflow\", make or improve a skill") &&
      system.includes("If it performs \"a reusable operation\", make a tool"),
  },
  {
    name: "system-conversation-router",
    ok:
      system.includes("CONVERSATION") &&
      system.includes("simple_chat") &&
      system.includes("personal_recall") &&
      system.includes("active_listening") &&
      system.includes("thinking_partner") &&
      system.includes("execution") &&
      system.includes("life_followup_question") &&
      system.includes("Do not use tools or retrieve context just to say hi") &&
      system.includes("Ask at most one question"),
  },
  {
    name: "system-memory-curator",
    ok:
      system.includes("Memory curation must have a high bar") &&
      system.includes("Store external wisdom") &&
      system.includes("Do not save trivial preferences") &&
      system.includes("\"the user discussed\"") &&
      system.includes("Deduplicate and update existing beliefs"),
  },
  {
    name: "executor-spine-override",
    ok:
      executorSource.includes("EXECUTION_SPINE_PROMPT") &&
      executorSource.includes("Tool results include action envelopes") &&
      executorSource.includes("Stop at the approval boundary") &&
      executorSource.includes("Compose available tools") &&
      executorSource.includes("create a narrow dynamic tool"),
  },
  {
    name: "planner-conservative",
    ok:
      plannerSource.includes("Do not classify work as low risk") &&
      plannerSource.includes("Include verification steps") &&
      plannerSource.includes("stage a draft/plan/artifact"),
  },
]

let failures = 0
for (const c of checks) {
  console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!c.ok) failures++
}

if (failures > 0) process.exit(1)
