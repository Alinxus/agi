import type { RiskLevel } from "../../../protocol/types.js"

export interface ProcedureAssessment {
  qualityScore: number
  requiredTools: string[]
  successChecks: string[]
  failureModes: string[]
  missing: string[]
  riskLevel: RiskLevel
}

const KNOWN_TOOLS = [
  "run_shell", "browser_use", "computer_use", "email_send", "calendar_create_event",
  "resolve_run", "resolve_grade", "premiere_run", "read_file", "write_file",
  "git", "run_tests", "code_search", "apply_diff", "stage_artifact", "memory_store",
  "skill_view", "skill_search", "screenshot", "find_element",
]

export function assessProcedure(content: string, tags: string[] = []): ProcedureAssessment {
  const hay = `${tags.join(" ")}\n${content}`.toLowerCase()
  const requiredTools = KNOWN_TOOLS.filter((tool) => hay.includes(tool.toLowerCase())).slice(0, 12)
  const successChecks = inferSuccessChecks(content)
  const failureModes = inferFailureModes(content)
  const missing = inferMissing(content, requiredTools, successChecks, failureModes)
  const riskLevel = inferRiskLevel(hay)

  let score = 0.28
  if (content.length > 300) score += 0.1
  if (content.length > 900) score += 0.08
  if (/\b(trigger|use when|when to use|examples?)\b/i.test(content)) score += 0.1
  if (/\b(step|1\.|2\.|first|then|finally)\b/i.test(content)) score += 0.12
  if (requiredTools.length > 0) score += 0.1
  if (successChecks.length > 0) score += 0.12
  if (failureModes.length > 0) score += 0.08
  if (/\b(approval|stage|rollback|undo|reversible|boundary)\b/i.test(content)) score += 0.1
  score -= missing.length * 0.05

  return {
    qualityScore: Math.max(0.1, Math.min(0.98, Math.round(score * 100) / 100)),
    requiredTools,
    successChecks,
    failureModes,
    missing,
    riskLevel,
  }
}

export function buildProcedureSeed(input: {
  name: string
  trigger: string
  toolsUsed: string[]
  outcome: string
  risk?: RiskLevel
}): string {
  const tools = [...new Set(input.toolsUsed)].filter(Boolean)
  const checks = tools.some((tool) => /test|diagnostic|build|shell/i.test(tool))
    ? ["Run the narrowest relevant verification command and inspect output."]
    : ["Verify the staged artifact or visible result exists."]
  return [
    `# ${input.name}`,
    "",
    "## Use When",
    `- ${input.trigger}`,
    "",
    "## Tools",
    ...(tools.length ? tools.map((tool) => `- ${tool}`) : ["- Choose the narrowest available tool for the job."]),
    "",
    "## Procedure",
    "1. Inspect enough context to avoid guessing.",
    "2. Take the smallest reversible step that advances the goal.",
    "3. Capture evidence from tool results or visible state.",
    "4. Stop at external, destructive, publishing, spending, sending, or production boundaries unless approved.",
    "",
    "## Success Checks",
    ...checks.map((check) => `- ${check}`),
    `- Outcome matches: ${input.outcome.slice(0, 180)}`,
    "",
    "## Failure Modes",
    "- Missing context can cause the wrong workflow to run.",
    "- Skipping verification can create a false completion.",
    input.risk === "high" ? "- High-risk side effects must be staged and approved." : "- If risk rises, stage first and ask for approval.",
  ].join("\n")
}

function inferMissing(content: string, tools: string[], checks: string[], failures: string[]): string[] {
  const missing: string[] = []
  if (!/\b(trigger|use when|when to use|examples?)\b/i.test(content)) missing.push("trigger examples")
  if (!/\b(step|1\.|2\.|first|then|finally)\b/i.test(content)) missing.push("ordered steps")
  if (tools.length === 0) missing.push("tool hints")
  if (checks.length === 0) missing.push("success checks")
  if (failures.length === 0) missing.push("failure modes")
  if (!/\b(verify|check|confirm|evidence|test)\b/i.test(content)) missing.push("verification")
  return missing
}

function inferRiskLevel(hay: string): RiskLevel {
  if (/\b(send|email_send|delete|deploy|production|purchase|payment|call|legal|financial|publish|shutdown)\b/.test(hay)) return "high"
  if (/\b(write_file|apply_diff|run_shell|calendar_create_event|computer_use|resolve_grade|clipboard|process|power)\b/.test(hay)) return "medium"
  return "low"
}

function inferSuccessChecks(content: string): string[] {
  const checks = new Set<string>()
  if (/\btest|run_tests|pytest|npm test|tsc|build|diagnostic\b/i.test(content)) checks.add("Run relevant tests, build, or diagnostics and inspect output.")
  if (/\bdeploy|aws|docker|terraform|production\b/i.test(content)) checks.add("Verify staged deployment artifacts and require approval before production side effects.")
  if (/\bemail|message|send|publish|post\b/i.test(content)) checks.add("Stage drafts and require approval before sending or publishing.")
  if (/\bfile|write|patch|diff|edit\b/i.test(content)) checks.add("Inspect changed files or diffs after editing.")
  if (/\bresolve|premiere|clip|grade|export\b/i.test(content)) checks.add("Capture before/after evidence and keep edits reversible.")
  if (/\bverify|check|confirm|evidence\b/i.test(content)) checks.add("Use explicit evidence before claiming completion.")
  return [...checks]
}

function inferFailureModes(content: string): string[] {
  const modes = new Set<string>()
  if (/\bdeploy|aws|docker|terraform|production\b/i.test(content)) modes.add("External side effects or deployment changes require explicit approval.")
  if (/\bemail|message|send|call|publish|post\b/i.test(content)) modes.add("External communication may be sent without approval if not staged first.")
  if (/\bdelete|remove|overwrite|apply_diff|write_file|move_file\b/i.test(content)) modes.add("Local data may be changed or lost without a rollback path.")
  if (/\blegal|financial|medical|health\b/i.test(content)) modes.add("High-stakes advice may be overconfident or insufficiently caveated.")
  if (/\bcredential|password|token|api key\b/i.test(content)) modes.add("Sensitive data may be exposed if copied into prompts, logs, or drafts.")
  return [...modes]
}
