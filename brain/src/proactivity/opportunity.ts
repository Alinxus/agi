import type { MomentStateRecord, ProactiveOpportunityRecord } from "../spine/db.js"
import type { PersonalNeed, PersonalState } from "../personal/state.js"

export interface MomentOpportunity {
  topic: string
  text: string
  urgency: MomentStateRecord["urgency"]
  requiresConfirmation: boolean
  mode: ProactiveOpportunityRecord["mode"]
  confidence: number
  agentPrompt?: string
  autoExecute?: boolean
}

export function evaluateMomentOpportunity(state: MomentStateRecord, personal?: PersonalState): MomentOpportunity | null {
  const domainText = [
    state.currentTask,
    state.inferredGoal,
    state.suggestedNextAction,
    state.windowTitle,
    state.activeUrl,
    state.blocker,
    state.visibleArtifact,
  ].join(" ").toLowerCase()

  if (isSecurityRisk(state, domainText)) {
    return {
      topic: "moment_security_risk",
      text: "That context looks security-sensitive; verify the domain and sender before clicking or entering anything.",
      urgency: "high",
      requiresConfirmation: false,
      mode: "surface_suggestion",
      confidence: 0.88,
      agentPrompt: [
        "Inspect the current visible context for phishing, spoofed domains, credential requests, and identity mismatch.",
        "Do not click links or enter credentials.",
        "Create a staged warning artifact with the evidence, risk, and safest next step.",
      ].join(" "),
    }
  }

  const earlyPersonalNeed = personal?.topNeed
  if (earlyPersonalNeed?.kind === "restore" || earlyPersonalNeed?.kind === "emotion_regulation") {
    return opportunityFromPersonalNeed(earlyPersonalNeed, state)
  }

  if (isCreativeWork(state, domainText)) {
    return {
      topic: "moment_creative_prep",
      text: "I can stage a reversible edit plan for this creative timeline with before/after checks.",
      urgency: state.urgency,
      requiresConfirmation: false,
      mode: "prepare_artifact",
      confidence: 0.72,
      autoExecute: true,
      agentPrompt: [
        "Create a staged creative edit plan for the current media context.",
        "Include observed issue, reversible local steps, before/after evidence to capture, and verification checks.",
        "Use stage_artifact with kind creative_edit. Do not modify project files unless the user approves later.",
      ].join(" "),
    }
  }

  if (isRelationshipFollowup(domainText)) {
    return {
      topic: "moment_relationship_followup",
      text: "There is a personal follow-up here; I can stage a message draft in your voice.",
      urgency: state.urgency,
      requiresConfirmation: false,
      mode: "prepare_artifact",
      confidence: 0.68,
      autoExecute: true,
      agentPrompt: [
        "Create a staged personal follow-up draft for the current relationship context.",
        "Keep it editable and in the user's voice.",
        "Use stage_artifact with kind draft. Do not send or open any messaging app.",
      ].join(" "),
    }
  }

  if (isNegotiationOrMoneyContext(domainText)) {
    return {
      topic: "moment_negotiation_or_money",
      text: "I can stage the evidence, script, and next steps without contacting anyone or submitting anything.",
      urgency: state.urgency,
      requiresConfirmation: false,
      mode: "prepare_artifact",
      confidence: 0.7,
      autoExecute: true,
      agentPrompt: [
        "Create a staged negotiation or money review packet from the current context.",
        "Include evidence to gather, draft script or dispute/counteroffer language, success checks, and approval gates.",
        "Use stage_artifact with kind draft or script. Do not call, send, purchase, dispute, submit, cancel, or contact external parties.",
      ].join(" "),
    }
  }

  if (isLegalOrHousingContext(domainText)) {
    return {
      topic: "moment_legal_or_housing",
      text: "I can stage an evidence-backed draft, clearly labeled as assistance and not legal advice.",
      urgency: state.urgency,
      requiresConfirmation: true,
      mode: "surface_suggestion",
      confidence: 0.72,
      agentPrompt: [
        "Create a staged legal or housing assistance draft from the current context.",
        "Label it as assistance, not legal advice. Include evidence, citations to verify, and approval gates.",
        "Do not send, submit, sign, or contact anyone.",
      ].join(" "),
    }
  }

  if (isCommunicationTriage(domainText, state)) {
    return {
      topic: "moment_communication_triage",
      text: "I can stage reply drafts and flag the ones that need your judgment.",
      urgency: state.urgency,
      requiresConfirmation: false,
      mode: "prepare_artifact",
      confidence: 0.64,
      autoExecute: true,
      agentPrompt: [
        "Create a staged communication triage plan from the current inbox or message context.",
        "Include draft reply outlines, uncertainty flags, and what needs user approval.",
        "Use stage_artifact with kind draft. Do not send, archive, delete, schedule, or contact anyone.",
      ].join(" "),
    }
  }

  if (state.blocker && isCodingOrDeployWork(domainText)) {
    return {
      topic: "moment_coding_blocker",
      text: "That blocker has enough signal to stage a fix plan with verification and rollback.",
      urgency: state.urgency === "low" ? "medium" : state.urgency,
      requiresConfirmation: false,
      mode: "prepare_artifact",
      confidence: 0.78,
      autoExecute: true,
      agentPrompt: [
        "Diagnose the current coding or deployment blocker from visible context.",
        "Create a staged plan with likely root cause, smallest diagnostic command, success checks, and rollback plan.",
        "Use stage_artifact with kind deploy_plan for deployment/cloud work or plan otherwise.",
        "Do not run cloud, production, delete, publish, or external side-effect commands without explicit approval.",
      ].join(" "),
    }
  }

  const personalOpportunity = personal?.topNeed ? opportunityFromPersonalNeed(personal.topNeed, state) : null
  if (personalOpportunity) return personalOpportunity

  if (isSensitiveCommunication(state, domainText)) {
    return {
      topic: "moment_sensitive_draft",
      text: "This looks like a sensitive draft; I can stage a calmer version and keep you in control.",
      urgency: "medium",
      requiresConfirmation: true,
      mode: "surface_suggestion",
      confidence: 0.7,
      agentPrompt: [
        "Review the current draft for tone, risk, and possible regret.",
        "Create a staged alternative draft and a short reread note.",
        "Do not send, schedule, or modify the original message.",
      ].join(" "),
    }
  }

  if (state.openLoops.length > 0 && state.urgency !== "low") {
    return {
      topic: "moment_open_loop",
      text: `Open loop: ${state.openLoops[0]}. I can prepare the next step quietly.`,
      urgency: state.urgency,
      requiresConfirmation: false,
      mode: "prepare_artifact",
      confidence: 0.62,
      autoExecute: true,
      agentPrompt: [
        "Create a staged note for the current open loop.",
        "Include what is known, what is missing, suggested next action, and when to surface it.",
        "Use stage_artifact with kind note. Do not contact anyone or change external systems.",
      ].join(" "),
    }
  }

  return null
}

function opportunityFromPersonalNeed(need: PersonalNeed, state: MomentStateRecord): MomentOpportunity {
  const evidence = need.evidence.map((e) => `- ${e}`).join("\n")
  const urgency = state.urgency === "high" || need.kind === "emotion_regulation" ? "medium" : state.urgency

  return {
    topic: `moment_personal_${need.kind}`,
    text: personalSurface(need),
    urgency: need.kind === "restore" && state.urgency === "low" ? "medium" : urgency,
    requiresConfirmation: need.kind === "emotion_regulation" || need.kind === "deadline_support",
    mode: need.kind === "emotion_regulation" ? "surface_suggestion" : "prepare_artifact",
    confidence: need.confidence,
    autoExecute: need.kind !== "emotion_regulation" && need.kind !== "deadline_support",
    agentPrompt: [
      `Create a staged personal-support artifact for: ${need.label}.`,
      `Suggested action: ${need.suggestedAction}.`,
      `Safety boundary: ${need.safetyBoundary}.`,
      `Evidence:\n${evidence}`,
      "Use stage_artifact with kind draft or note.",
      "Do not send, schedule, call, close apps, change system settings, play media, spend money, or contact external parties without explicit approval.",
    ].join("\n"),
  }
}

function personalSurface(need: PersonalNeed): string {
  if (need.kind === "restore") return "You may be running hot; I can stage a gentle recovery plan without changing anything."
  if (need.kind === "emotion_regulation") return "This seems sensitive; I can stage a calmer draft while keeping you in control."
  if (need.kind === "relationship_followup") return "There is a personal follow-up here; I can stage a message draft in your voice."
  if (need.kind === "deadline_support") return "There is schedule pressure here; I can stage the next step or a reschedule draft."
  return "That blocker has enough signal to stage a short unblock plan."
}

function isSecurityRisk(state: MomentStateRecord, text: string): boolean {
  if (/\bsecurity deposit\b/.test(text)) return false
  return state.urgency === "high" && /security-sensitive|scam|phish|spoof|password|token|credential|api key|calend1y|login/.test(text)
}

function isCreativeWork(_state: MomentStateRecord, text: string): boolean {
  return /creative|premiere|resolve|timeline|clip|grade|color|audio|export|media/.test(text)
}

function isCodingOrDeployWork(text: string): boolean {
  return /coding|deploy|docker|aws|ecs|terraform|build|test|typescript|terminal|vscode|cursor|github/.test(text)
}

function isSensitiveCommunication(_state: MomentStateRecord, text: string): boolean {
  return /sensitive message|angry|furious|upset|frustrated|regret|heated|calmer draft|reread/.test(text)
}

function isRelationshipFollowup(text: string): boolean {
  return /relationship|birthday|anniversary|dad|mom|family|personal follow-up/.test(text)
}

function isNegotiationOrMoneyContext(text: string): boolean {
  return /negotiation|salary|compensation|counteroffer|phone bill|carrier|retention|financial|billing|subscription|invoice|dispute/.test(text)
}

function isLegalOrHousingContext(text: string): boolean {
  return /legal|housing|lease|landlord|deposit|contract|documented response/.test(text)
}

function isCommunicationTriage(text: string, state: MomentStateRecord): boolean {
  if (isSensitiveCommunication(state, text)) return false
  return /communication|inbox|reply|draft|triage|gmail|outlook|mail/.test(text) && state.openLoops.length > 0
}
