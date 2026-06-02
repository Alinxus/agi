// Skill activation replay.
// Run with: npm run eval:skills

import { buildSkillActivationContext, findSkillActivations } from "../agent/skills.js"

function assert(ok: boolean, name: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`)
  if (!ok) process.exitCode = 1
}

const prReview = findSkillActivations("use the github code review skill on this pull request")
assert(prReview[0]?.skill.name === "github-code-review", "explicit skill request ranks github-code-review first")

const model = buildSkillActivationContext("build a 3 statement model in Excel")
assert(model?.skill.name === "3-statement-model", "workflow request activates 3-statement-model")
assert(model?.content.includes("Loaded") === false && model?.content.includes("Skill: 3-statement-model") === true, "activation context contains skill body")

const codebase = buildSkillActivationContext("inspect this codebase size and language breakdown")
assert(codebase?.skill.name === "codebase-inspection", "codebase metrics request activates codebase-inspection")

assert(findSkillActivations("hi there").length === 0, "small talk does not activate skills")
