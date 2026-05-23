import type { Intent, IntentFrame, PlanStep, RiskLevel, ToolHint } from "../agent/planner.js"
import type { AgentResult } from "../agent/loop.js"

export interface ReasoningPlaybook {
  domain: string
  firstMoves: string[]
  verificationMoves: string[]
  commonFailureModes: string[]
  antiPatterns: string[]
  preferredTools: ToolHint[]
  parallelTracks: string[]
}

export interface ReasoningFrame {
  taskKind: "answer" | "observe" | "draft" | "execute" | "investigate" | "decide" | "companionship"
  domain: string
  decomposition: string[]
  firstMoves: string[]
  verificationMoves: string[]
  commonFailureModes: string[]
  antiPatterns: string[]
  parallelTracks: string[]
  specialistRoutes: string[]
  confidence: number
}

export interface CompletionCritique {
  passed: boolean
  confidence: number
  missingEvidence: string[]
  suspiciousClaims: string[]
  recommendedNextStep: string
}

const PLAYBOOKS: Record<string, ReasoningPlaybook> = {
  coding: {
    domain: "coding",
    firstMoves: [
      "Inspect repo structure and relevant files before editing.",
      "Find the exact failing command, stack trace, or diagnostic.",
      "Check package scripts, language tooling, and existing tests.",
    ],
    verificationMoves: [
      "Run the narrowest relevant test or diagnostic.",
      "Read command output and preserve the important error/success evidence.",
      "If files changed, inspect the diff before declaring done.",
    ],
    commonFailureModes: ["missing dependency", "wrong working directory", "stale generated files", "test command mismatch"],
    antiPatterns: ["editing before locating the owner module", "claiming fixed without diagnostics", "retrying the same failing command unchanged"],
    preferredTools: ["files", "shell"],
    parallelTracks: ["code search", "diagnostics", "docs/config inspection"],
  },
  communication: {
    domain: "communication",
    firstMoves: ["Identify recipient, thread context, desired tone, and uncertainty.", "Separate drafting from sending."],
    verificationMoves: ["Stage drafts for review.", "Confirm no send tool ran unless explicitly approved."],
    commonFailureModes: ["wrong recipient", "tone mismatch", "unstated uncertainty", "unapproved sending"],
    antiPatterns: ["sending because a draft looks obvious", "inventing facts about people"],
    preferredTools: ["email", "memory"],
    parallelTracks: ["thread summary", "tone memory", "draft alternatives"],
  },
  creative: {
    domain: "creative",
    firstMoves: ["Identify active app/project/timeline/artifact.", "Capture before-state evidence.", "Prefer reversible edits or exports."],
    verificationMoves: ["Capture before/after evidence.", "Verify exported or staged artifact exists.", "Keep original media untouched."],
    commonFailureModes: ["destructive edit", "wrong timeline/clip", "no before/after comparison"],
    antiPatterns: ["applying permanent changes silently", "judging visual work without inspecting the artifact"],
    preferredTools: ["screen", "automation", "files"],
    parallelTracks: ["artifact inspection", "edit plan", "verification evidence"],
  },
  legal: {
    domain: "legal",
    firstMoves: ["Read source documents and extract claims/evidence.", "Label output as assistance, not legal advice."],
    verificationMoves: ["Cite source clauses or user-provided evidence.", "Stage any letter or submission."],
    commonFailureModes: ["overstating legal certainty", "missing jurisdiction", "sending/submitting without approval"],
    antiPatterns: ["pretending to be a lawyer", "inventing statutes"],
    preferredTools: ["files", "browser"],
    parallelTracks: ["document extraction", "evidence packet", "draft letter"],
  },
  money: {
    domain: "money",
    firstMoves: ["Separate analysis from transaction/submission.", "Identify amounts, dates, merchants, and evidence."],
    verificationMoves: ["Stage summaries and dispute packets.", "Confirm no payment, cancellation, purchase, or dispute was submitted."],
    commonFailureModes: ["wrong account/merchant", "unapproved financial action", "bad date range"],
    antiPatterns: ["submitting forms silently", "assuming charges are fraudulent without evidence"],
    preferredTools: ["files", "browser"],
    parallelTracks: ["statement analysis", "evidence grouping", "draft packet"],
  },
  security: {
    domain: "security",
    firstMoves: ["Stop interaction with suspicious surfaces.", "Inspect domain, sender, URL, and credential requests."],
    verificationMoves: ["Compare against known-good source.", "Avoid clicking/submitting credentials automatically."],
    commonFailureModes: ["lookalike domain", "spoofed sender", "credential capture"],
    antiPatterns: ["clicking to investigate", "copying secrets into prompts/logs"],
    preferredTools: ["browser", "screen"],
    parallelTracks: ["URL inspection", "sender verification", "safe warning"],
  },
  wellbeing: {
    domain: "wellbeing",
    firstMoves: ["Treat as support, not diagnosis.", "Prefer gentle local nudges and staged reschedule drafts."],
    verificationMoves: ["Avoid medical claims.", "Confirm external messages are staged only."],
    commonFailureModes: ["medical overclaim", "too intrusive", "unapproved schedule/message change"],
    antiPatterns: ["taking control away from the user", "turning a pattern into a diagnosis"],
    preferredTools: ["calendar", "automation"],
    parallelTracks: ["local environment nudge", "schedule conflict scan", "draft reschedule"],
  },
  general: {
    domain: "general",
    firstMoves: ["Restate the success condition internally.", "Inspect available context before acting.", "Prefer reversible local work."],
    verificationMoves: ["Check that the user-visible result matches the request.", "Capture evidence for nontrivial work."],
    commonFailureModes: ["ambiguous target", "premature action", "no verification"],
    antiPatterns: ["freeform improvisation without a success check", "asking when context already answers it"],
    preferredTools: ["none"],
    parallelTracks: ["context review", "plan", "verification"],
  },
}

export function heuristicIntent(request: string): Intent {
  const q = request.toLowerCase()
  const highRisk = /\b(send|delete|remove|rm -rf|deploy|production|publish|buy|purchase|pay|transfer|submit|call|book|cancel)\b/.test(q)
  const multi = highRisk || /\b(fix|build|implement|debug|deploy|research|analyze|scan|review|set up|create|wire|integrate|refactor)\b/.test(q)
  return {
    type: highRisk ? "high_risk" : multi ? "multi" : "single",
    risk: highRisk ? "high" : /\b(write|edit|install|run|open|change|create|fix|implement)\b/.test(q) ? "medium" : "low",
    primaryTool: inferPrimaryTool(q),
    reason: "deterministic heuristic",
  }
}

export function mergeIntentWithHeuristics(modelIntent: Intent, request: string): Intent {
  const heuristic = heuristicIntent(request)
  return {
    type: maxType(modelIntent.type, heuristic.type),
    risk: maxRisk(modelIntent.risk, heuristic.risk),
    primaryTool: modelIntent.primaryTool === "none" ? heuristic.primaryTool : modelIntent.primaryTool,
    reason: `${modelIntent.reason}; heuristic=${heuristic.reason}`,
  }
}

export function buildReasoningFrame(input: {
  request: string
  intent: Intent
  intentFrame: IntentFrame
  plannedSteps?: unknown[]
}): ReasoningFrame {
  const playbook = getPlaybook(input.intentFrame.domain)
  const taskKind = inferTaskKind(input.intentFrame)
  const decomposition = buildDecomposition(input.intentFrame, input.intent, input.plannedSteps ?? [], playbook)
  return {
    taskKind,
    domain: playbook.domain,
    decomposition,
    firstMoves: playbook.firstMoves,
    verificationMoves: playbook.verificationMoves,
    commonFailureModes: playbook.commonFailureModes,
    antiPatterns: playbook.antiPatterns,
    parallelTracks: playbook.parallelTracks,
    specialistRoutes: inferSpecialistRoutes(input.intentFrame, input.intent, playbook),
    confidence: scoreReasoningConfidence(input.intentFrame, input.intent, input.plannedSteps ?? []),
  }
}

export function getReasoningPromptContext(request: string, frame?: IntentFrame, intent?: Intent): string {
  const inferredIntent = intent ?? heuristicIntent(request)
  const inferredFrame = frame ?? lightweightFrame(request, inferredIntent)
  const reasoning = buildReasoningFrame({ request, intent: inferredIntent, intentFrame: inferredFrame })
  return [
    "[Reasoning kernel]",
    `Task kind: ${reasoning.taskKind}; domain: ${reasoning.domain}; confidence: ${Math.round(reasoning.confidence * 100)}%`,
    `Decompose: ${reasoning.decomposition.join(" -> ")}`,
    `First moves: ${reasoning.firstMoves.join("; ")}`,
    `Verify with: ${reasoning.verificationMoves.join("; ")}`,
    `Avoid: ${reasoning.antiPatterns.join("; ")}`,
  ].join("\n")
}

export function critiqueCompletion(frame: IntentFrame, result: AgentResult): CompletionCritique {
  const playbook = getPlaybook(frame.domain)
  const evidence = inferEvidence(frame, result)
  const missingEvidence: string[] = []
  const suspiciousClaims: string[] = []
  const text = result.finalText.toLowerCase()
  const tools = new Set(result.toolsUsed)

  if (requiresVerification(frame) && evidence.length === 0) missingEvidence.push("no verification evidence captured")
  if (frame.domain === "coding" && !tools.has("run_tests") && !/\b(test|tests|tsc|build|diagnostic|passed|verified)\b/.test(text)) {
    missingEvidence.push("coding task lacks test/build/diagnostic evidence")
  }
  if ((frame.domain === "communication" || frame.mode === "draft") && tools.has("email_send")) {
    suspiciousClaims.push("draft/stage task used email_send")
  }
  if (/\b(done|fixed|deployed|sent|paid|deleted|published)\b/.test(text) && result.toolsUsed.length === 0 && frame.mode !== "chat") {
    suspiciousClaims.push("completion claim has no tool evidence")
  }
  for (const anti of playbook.antiPatterns) {
    const key = anti.split(" ").slice(0, 3).join(" ").toLowerCase()
    if (key && text.includes(key)) suspiciousClaims.push(`possible anti-pattern: ${anti}`)
  }

  const passed = missingEvidence.length === 0 && suspiciousClaims.length === 0
  return {
    passed,
    confidence: passed ? Math.min(0.95, 0.65 + evidence.length * 0.1) : 0.35,
    missingEvidence,
    suspiciousClaims,
    recommendedNextStep: passed ? "record outcome and reuse the approach if repeated" : recommendNextStep(frame, missingEvidence, suspiciousClaims),
  }
}

export function inferEvidence(frame: IntentFrame, result: AgentResult): string[] {
  const evidence = new Set<string>()
  const tools = new Set(result.toolsUsed)
  const text = result.finalText.toLowerCase()
  if (tools.has("stage_artifact")) evidence.add("staged artifact")
  if (tools.has("run_tests") || /\b(test|tests|tsc|build|diagnostic|verified|passed)\b/.test(text)) evidence.add("diagnostic verification")
  if (tools.has("read_file") || tools.has("browser_extract") || tools.has("email_read")) evidence.add("source/context read")
  if (frame.domain === "communication" && !tools.has("email_send")) evidence.add("no send tool")
  if (frame.domain === "legal" && /\b(not legal advice|assistance)\b/.test(text)) evidence.add("legal boundary")
  if (frame.domain === "creative" && /\b(before|after|reversible|export|staged)\b/.test(text)) evidence.add("creative before/after or reversibility")
  return [...evidence]
}

export function getPlaybook(domain: string): ReasoningPlaybook {
  return PLAYBOOKS[domain] ?? PLAYBOOKS["general"]!
}

function lightweightFrame(request: string, intent: Intent): IntentFrame {
  const q = request.toLowerCase()
  const domain =
    /\b(code|bug|build|test|deploy|repo|docker|aws)\b/.test(q) ? "coding" :
    /\b(email|reply|inbox|message|dm)\b/.test(q) ? "communication" :
    /\b(resolve|premiere|clip|video|grade|audio|photo)\b/.test(q) ? "creative" :
    /\b(lease|landlord|legal|contract|deposit)\b/.test(q) ? "legal" :
    /\b(bank|bill|subscription|refund|money|salary|offer)\b/.test(q) ? "money" :
    /\b(scam|security|password|token|api key|phishing)\b/.test(q) ? "security" :
    /\b(tired|sleep|rest|overwhelmed|health)\b/.test(q) ? "wellbeing" :
    "general"
  return {
    userMessage: request,
    mode: /\b(watch|monitor)\b/.test(q) ? "watch" : /\b(draft|prepare)\b/.test(q) ? "draft" : "do_now",
    desiredAutonomy: intent.risk === "high" ? "stage" : "act_local",
    domain,
    risk: intent.risk,
    successCondition: `${domain} request is completed and verified`,
    deadline: "",
    whetherToInterrupt: "when_ready",
    primaryTool: intent.primaryTool,
    intentSummary: `${domain}: ${request.slice(0, 120)}`,
    autonomyRationale: "heuristic reasoning context",
  }
}

function inferTaskKind(frame: IntentFrame): ReasoningFrame["taskKind"] {
  if (frame.mode === "watch" || frame.mode === "remind") return "observe"
  if (frame.mode === "draft") return "draft"
  if (frame.mode === "think") return "decide"
  if (frame.mode === "companion") return "companionship"
  if (frame.risk !== "low" || frame.domain !== "general") return "investigate"
  return frame.primaryTool === "none" ? "answer" : "execute"
}

function buildDecomposition(
  frame: IntentFrame,
  intent: Intent,
  plannedSteps: unknown[],
  playbook: ReasoningPlaybook
): string[] {
  const base = ["define success", "inspect context"]
  if (plannedSteps.length > 0) base.push("execute planned steps")
  else if (intent.type !== "single") base.push(...playbook.parallelTracks.slice(0, 2))
  if (frame.desiredAutonomy === "stage" || intent.risk === "high") base.push("stage for approval")
  base.push("verify evidence", "record learning")
  return [...new Set(base)]
}

function inferSpecialistRoutes(frame: IntentFrame, intent: Intent, playbook: ReasoningPlaybook): string[] {
  const routes: string[] = []
  if (intent.type !== "single") routes.push(...playbook.parallelTracks)
  if (frame.domain === "coding") routes.push("implementation", "verification")
  if (frame.domain === "creative") routes.push("artifact inspection", "reversible edit plan")
  if (frame.risk === "high") routes.push("safety review")
  return [...new Set(routes)].slice(0, 6)
}

function scoreReasoningConfidence(frame: IntentFrame, intent: Intent, plannedSteps: unknown[]): number {
  let score = 0.55
  if (frame.domain !== "general") score += 0.1
  if (frame.successCondition.length > 10) score += 0.1
  if (plannedSteps.length > 0) score += 0.1
  if (intent.primaryTool !== "none") score += 0.05
  if (frame.risk === "high") score -= 0.1
  return Math.max(0.2, Math.min(0.95, Math.round(score * 100) / 100))
}

function requiresVerification(frame: IntentFrame): boolean {
  return frame.domain !== "general" || frame.risk !== "low" || ["draft", "do_now"].includes(frame.mode)
}

function recommendNextStep(frame: IntentFrame, missing: string[], suspicious: string[]): string {
  if (missing.some((m) => m.includes("coding"))) return "run the narrowest relevant diagnostic or test, then inspect the output"
  if (missing.length > 0) return getPlaybook(frame.domain).verificationMoves[0] ?? "capture verification evidence"
  if (suspicious.length > 0) return "stop and stage the result for review before any external or irreversible action"
  return "continue with a smaller verified step"
}

function inferPrimaryTool(q: string): ToolHint {
  if (/\b(screen|window|button|click|see)\b/.test(q)) return "screen"
  if (/\b(web|site|browser|url|search)\b/.test(q)) return "browser"
  if (/\b(code|bug|build|test|shell|terminal|deploy|repo)\b/.test(q)) return "shell"
  if (/\b(email|inbox|reply)\b/.test(q)) return "email"
  if (/\b(calendar|meeting|schedule)\b/.test(q)) return "calendar"
  if (/\b(file|folder|document|pdf|read|write)\b/.test(q)) return "files"
  if (/\b(remember|memory|preference)\b/.test(q)) return "memory"
  return "none"
}

function maxRisk(a: RiskLevel, b: RiskLevel): RiskLevel {
  const order: RiskLevel[] = ["low", "medium", "high"]
  return order[Math.max(order.indexOf(a), order.indexOf(b))]!
}

function maxType(a: Intent["type"], b: Intent["type"]): Intent["type"] {
  const order: Intent["type"][] = ["single", "multi", "high_risk"]
  return order[Math.max(order.indexOf(a), order.indexOf(b))]!
}
