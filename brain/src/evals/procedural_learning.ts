// Procedural learning replay.
// Run with: npm run eval:procedural-learning

import { assessProcedure, buildProcedureSeed } from "../agent/procedural.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

{
  const weak = assessProcedure("Do the thing.")
  assert(weak.qualityScore < 0.5, "weak procedure should score low")
  assert(weak.missing.includes("success checks"), "weak procedure should report missing success checks")
  pass("weak procedures are demoted")
}

{
  const strong = assessProcedure(`
Use When:
- Debugging a TypeScript build failure.

Procedure:
1. code_search for the error symbol.
2. read_file before editing.
3. apply_diff with the smallest patch.
4. run_tests or tsc and inspect output.

Success Checks:
- tsc passes.
- changed files are read back.

Failure Modes:
- Do not skip verification.
- Stop before production deploys without approval.
`, ["coding", "debug"])
  assert(strong.qualityScore >= 0.75, "strong procedure should score high")
  assert(strong.requiredTools.includes("apply_diff"), "tools should be inferred")
  assert(strong.riskLevel === "medium" || strong.riskLevel === "high", "mutation workflow should not be low risk")
  pass("strong procedures are recognized")
}

{
  const seed = buildProcedureSeed({
    name: "Launch Fix",
    trigger: "When launch checks fail",
    toolsUsed: ["code_search", "run_tests"],
    outcome: "launch check passes",
    risk: "medium",
  })
  assert(seed.includes("## Success Checks"), "seed should include checks")
  assert(seed.includes("code_search"), "seed should include tools used")
  assert(seed.includes("Stop at external"), "seed should include approval boundary")
  pass("procedure seeds are usable")
}
