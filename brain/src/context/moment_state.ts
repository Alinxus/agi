// MomentState: structured understanding of what is happening right now.
// This is the primary context object; prompt summaries are derived from it.

import { recordMomentState, getLatestMomentState, upsertPersistentEvent, type MomentStateRecord } from "../spine/db.js"
import type { ContextSignal, ContextSnapshot } from "./buffer.js"

const ERROR_RX = /(Error:|error TS\d+|ENOENT|ECONNREFUSED|TypeError|ReferenceError|SyntaxError|Traceback|Exception:|FAILED|build failed|test.*failed)/i
const PEOPLE_RX = /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g
const DEADLINE_RX = /\b(today|tomorrow|tonight|next week|due|deadline|meeting|call|interview)\b/i

let _lastWrite = 0
let _lastError = ""
let _lastErrorSeen = 0

export function resetMomentStateTracking(): void {
  _lastWrite = 0
  _lastError = ""
  _lastErrorSeen = 0
}

export function updateMomentState(snapshot: ContextSnapshot, signal: ContextSignal): void {
  const now = Date.now()
  const significant =
    signal.type === "app_focus" ||
    signal.type === "window_title" ||
    signal.type === "active_url" ||
    signal.type === "active_file" ||
    signal.type === "window_text" ||
    signal.type === "screen_ocr" ||
    signal.type === "accessibility_tree" ||
    signal.type === "audio_transcript" ||
    signal.type === "selected_text" ||
    signal.type === "clipboard"

  if (!significant || now - _lastWrite < 2_000) return
  _lastWrite = now

  const state = deriveMomentState(snapshot, signal)
  recordMomentState(state)
  recordMomentEvents(state)
}

export function deriveMomentState(snapshot: ContextSnapshot, signal?: ContextSignal): MomentStateRecord {
  const text = [
    snapshot.windowTitle,
    snapshot.activeUrl,
    snapshot.selectedText,
    snapshot.clipboard,
    snapshot.windowText,
    snapshot.screenOcrText,
    snapshot.accessibilityText,
    snapshot.audioTranscript,
    signal?.value ?? "",
  ].filter(Boolean).join("\n")

  const domain = inferDomain(snapshot, text)
  const errorMatch = text.match(ERROR_RX)
  if (errorMatch) {
    _lastError = summarizeLineAround(text, errorMatch.index ?? 0)
    _lastErrorSeen = Date.now()
  } else if (domain === "security") {
    _lastError = ""
    _lastErrorSeen = 0
  } else if (Date.now() - _lastErrorSeen > 15 * 60_000) {
    _lastError = ""
  }

  const activeApp = snapshot.focusedApp
  const visibleArtifact = inferArtifact(snapshot)
  const blocker = _lastError
  const currentTask = inferTask(domain, snapshot, blocker)
  const inferredGoal = inferGoal(domain, snapshot, blocker)
  const openLoops = inferOpenLoops(text, blocker)
  const urgency = inferUrgency(text, blocker, snapshot.idleSince)
  const suggestedNextAction = inferNextAction(domain, blocker, openLoops)

  return {
    activeApp,
    windowTitle: snapshot.windowTitle,
    activeUrl: snapshot.activeUrl,
    visibleArtifact,
    currentTask,
    inferredGoal,
    blocker,
    urgency,
    people: inferPeople(text),
    openLoops,
    confidence: confidenceFor(snapshot, currentTask, inferredGoal),
    suggestedNextAction,
    source: signal?.type ?? "snapshot",
  }
}

export function getMomentStateContext(): string {
  const state = getLatestMomentState()
  if (!state) return ""
  const lines = [
    `Current task: ${state.currentTask}`,
    `Goal: ${state.inferredGoal}`,
    state.activeApp ? `App: ${state.activeApp}` : "",
    state.windowTitle ? `Window: ${state.windowTitle}` : "",
    state.activeUrl ? `URL: ${state.activeUrl}` : "",
    state.visibleArtifact ? `Artifact: ${state.visibleArtifact}` : "",
    state.blocker ? `Blocker: ${state.blocker}` : "",
    state.openLoops.length ? `Open loops: ${state.openLoops.join("; ")}` : "",
    `Urgency: ${state.urgency}`,
    `Confidence: ${Math.round(state.confidence * 100)}%`,
    state.suggestedNextAction ? `Suggested next action: ${state.suggestedNextAction}` : "",
    state.source ? `Source: ${state.source}` : "",
  ].filter(Boolean)
  return `[MomentState]\n${lines.join("\n")}`
}

function inferArtifact(snapshot: ContextSnapshot): string {
  if (snapshot.activeUrl) return snapshot.activeUrl
  if (snapshot.windowTitle) return snapshot.windowTitle
  if (snapshot.selectedText) return `selection: ${snapshot.selectedText.slice(0, 80)}`
  return snapshot.focusedApp
}

function inferDomain(snapshot: ContextSnapshot, text: string): string {
  const hay = `${snapshot.focusedApp} ${snapshot.windowTitle} ${snapshot.activeUrl} ${text}`.toLowerCase()
  if (/calend1y|phish|spoof|password|credential|suspicious|scam/.test(hay)) return "security"
  if (/resolve|premiere|after effects|photoshop|timeline|clip|grade|color/.test(hay)) return "creative"
  if (/terminal|powershell|cmd|vscode|cursor|docker|aws|terraform|typescript|package\.json|github/.test(hay)) return "coding"
  if (/lease|landlord|deposit|legal|contract/.test(hay)) return "legal"
  if (/angry|furious|upset|regret|reread|heated/.test(hay)) return "emotional"
  if (/birthday|anniversary|dad|mom|friend|partner|family/.test(hay)) return "relationship"
  if (/tired|fatigue|sleep|rest|reschedule|burned out|exhausted/.test(hay)) return "health"
  if (/job offer|salary|compensation|lowball|counteroffer|phone bill|carrier|retention/.test(hay)) return "negotiation"
  if (/mail|gmail|outlook|inbox|subject:|from:/.test(hay)) return "communication"
  if (/calendar|meeting|zoom|teams|call/.test(hay)) return "calendar"
  if (/bank|billing|subscription|invoice|receipt/.test(hay)) return "money"
  if (/calendly|login|password|api key|token|security|spoof/.test(hay)) return "security"
  return "general"
}

function inferTask(domain: string, snapshot: ContextSnapshot, blocker: string): string {
  if (blocker && domain === "coding") return "debugging a coding or deployment failure"
  if (blocker) return `resolving a ${domain} blocker`
  if (domain === "creative") return "editing creative media"
  if (domain === "coding") return "working in a codebase"
  if (domain === "communication") return "handling communication"
  if (domain === "calendar") return "managing schedule or meeting context"
  if (domain === "security") return "verifying security-sensitive context"
  if (domain === "relationship") return "maintaining an important relationship follow-up"
  if (domain === "health") return "protecting rest and schedule boundaries"
  if (domain === "negotiation") return "preparing negotiation support"
  if (domain === "emotional") return "reviewing a sensitive message"
  if (domain === "legal") return "preparing legal or housing documentation"
  if (domain === "money") return "reviewing financial activity"
  if (snapshot.windowTitle) return `working on ${snapshot.windowTitle}`
  return "using the computer"
}

function inferGoal(domain: string, snapshot: ContextSnapshot, blocker: string): string {
  if (blocker && domain === "coding") return "get the build, test, or deployment unstuck"
  if (domain === "creative") return "improve and finish the current media artifact"
  if (domain === "communication") return "respond clearly without missing important messages"
  if (domain === "security") return "avoid unsafe or suspicious action"
  if (domain === "money") return "understand or reduce financial leakage"
  if (domain === "legal") return "prepare a careful documented response"
  if (domain === "relationship") return "remember and prepare a thoughtful personal follow-up"
  if (domain === "health") return "reduce fatigue risk and prepare reversible schedule help"
  if (domain === "negotiation") return "stage leverage, evidence, and a script without committing externally"
  if (domain === "emotional") return "slow down risky communication while preserving user agency"
  if (snapshot.activeUrl) return "understand and act on the current web context"
  return "make progress with minimal friction"
}

function inferOpenLoops(text: string, blocker: string): string[] {
  const loops: string[] = []
  if (blocker) loops.push("blocker needs diagnosis")
  if (DEADLINE_RX.test(text)) loops.push("time-sensitive context may need follow-up")
  if (/\b(reply|respond|draft|send)\b/i.test(text)) loops.push("communication may need drafting or review")
  if (/\b(todo|remember|don't forget|follow up)\b/i.test(text)) loops.push("reminder or follow-up implied")
  return [...new Set(loops)].slice(0, 5)
}

function inferUrgency(text: string, blocker: string, idleSince: number | null): MomentStateRecord["urgency"] {
  const securityDeposit = /\bsecurity deposit\b/i.test(text)
  if (securityDeposit) return blocker ? "medium" : "low"
  if (/\b(tired|fatigue|sleep|rest|burned out|exhausted|birthday today|anniversary today|today|tomorrow|deadline|due)\b/i.test(text)) return "medium"
  if (/\b(now|urgent|asap|meeting in|starts in|production|prod|security|scam|phishing|password|token|credential|calend1y)\b/i.test(text)) return "high"
  if (blocker) return "medium"
  if (idleSince && Date.now() - idleSince > 20 * 60_000) return "medium"
  return "low"
}

function inferNextAction(domain: string, blocker: string, openLoops: string[]): string {
  if (blocker) return "diagnose the blocker and stage a verified fix"
  if (domain === "creative") return "inspect the timeline/artifact and prepare a reversible improvement"
  if (domain === "coding") return "inspect project state and run the smallest useful diagnostic"
  if (domain === "communication") return "draft or triage without sending"
  if (domain === "security") return "verify identity/domain before proceeding"
  if (domain === "relationship") return "stage a personal message draft"
  if (domain === "health") return "stage a rest nudge or reschedule draft"
  if (domain === "negotiation") return "stage evidence and a negotiation script"
  if (domain === "emotional") return "stage a reread delay and calmer draft"
  if (domain === "legal") return "stage an evidence-backed document draft"
  if (domain === "money") return "stage a billing summary and next steps"
  if (openLoops.length > 0) return "prepare a staged follow-up"
  return "stay aware without interrupting"
}

function inferPeople(text: string): string[] {
  const matches = text.match(PEOPLE_RX) ?? []
  return [...new Set(matches.filter((m) =>
    !["Error", "TypeError", "ReferenceError", "SyntaxError", "Marrow", "Windows"].includes(m)
  ))].slice(0, 5)
}

function confidenceFor(snapshot: ContextSnapshot, currentTask: string, inferredGoal: string): number {
  let score = 0.35
  if (snapshot.focusedApp) score += 0.15
  if (snapshot.windowTitle) score += 0.15
  if (snapshot.windowText) score += 0.15
  if (snapshot.activeUrl || snapshot.selectedText) score += 0.1
  if (snapshot.screenOcrText || snapshot.accessibilityText) score += 0.1
  if (snapshot.openWindows.length > 0) score += 0.05
  if (snapshot.shellPlatform || snapshot.shellCapabilities.length > 0) score += 0.05
  if (currentTask && inferredGoal) score += 0.1
  return Math.min(0.95, score)
}

function summarizeLineAround(text: string, index: number): string {
  const start = Math.max(0, text.lastIndexOf("\n", index - 1) + 1)
  const endRaw = text.indexOf("\n", index)
  const end = endRaw === -1 ? Math.min(text.length, index + 180) : endRaw
  return text.slice(start, end).trim().slice(0, 240)
}

function recordMomentEvents(state: MomentStateRecord): void {
  if (state.blocker) {
    upsertPersistentEvent({
      key: `blocker:${state.activeApp}:${state.blocker}`.slice(0, 260),
      type: "blocker",
      description: state.blocker,
      evidence: {
        app: state.activeApp,
        window: state.windowTitle,
        artifact: state.visibleArtifact,
        next: state.suggestedNextAction,
      },
      status: "active",
    })
  }

  if (state.visibleArtifact) {
    upsertPersistentEvent({
      key: `artifact:${state.activeApp}:${state.visibleArtifact}`.slice(0, 260),
      type: "artifact",
      description: state.visibleArtifact,
      evidence: {
        task: state.currentTask,
        goal: state.inferredGoal,
        confidence: state.confidence,
      },
      status: "active",
    })
  }

  for (const loop of state.openLoops) {
    upsertPersistentEvent({
      key: `open_loop:${loop}:${state.visibleArtifact}`.slice(0, 260),
      type: "open_loop",
      description: loop,
      evidence: {
        task: state.currentTask,
        urgency: state.urgency,
      },
      status: "active",
    })
  }
}
