import type { MarrowEvent } from "../../../protocol/types.js"
import { behavior } from "../brain/behavior.js"
import type { Reaction } from "../context/reactor.js"
import { recordSurface, shouldSurface } from "../context/interrupt_calibrator.js"
import type { PerceptionObservation } from "../agent/perception.js"
import { recordProactiveOpportunity } from "../spine/db.js"
import { proactiveAutoExecuteVerdict } from "../trust/autonomy.js"
import { decideProactiveDelivery } from "./arbiter.js"

export interface ProactiveSessionState {
  sessionId: string
  isBusy: boolean
  isShell: boolean
  lastActivity: number
  pendingCardFlows: Map<string, { topic: string; agentPrompt?: string }>
  ws: { readyState: number; OPEN: number }
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

export interface ProactiveControllerDeps<S extends ProactiveSessionState> {
  autoExecuteEnabled: boolean
  newId: () => string
  shouldDeliverSurface: (topic: string, text: string, sessionId: string) => boolean
  handleUserMessage: (state: S, text: string, options: { source: "proactive" }) => Promise<void>
  speakProactiveIfEnabled: (state: S, text: string) => void
}

export function handleProactiveReaction<S extends ProactiveSessionState>(
  reaction: Reaction,
  sessions: S[],
  deps: ProactiveControllerDeps<S>
): void {
  if (behavior.isSnoozed) {
    console.log(`[reactor] Snoozed - suppressed: ${reaction.topic}`)
    return
  }

  const target = mostRecentOpenSession(sessions)
  if (!target) return

  const activeApp = target.isShell ? "shell" : "unknown"
  shouldSurface(reaction.topic, activeApp).then((ok) => {
    if (!ok) {
      console.log(`[reactor] Calibrated out: ${reaction.topic}`)
      return
    }
    deliverReaction(reaction, target, deps)
  }).catch(() => deliverReaction(reaction, target, deps))
}

export function deliverPerceptionObservation<S extends ProactiveSessionState>(
  obs: PerceptionObservation,
  sessions: S[],
  deps: ProactiveControllerDeps<S>
): void {
  const target = mostRecentOpenSession(sessions.filter((session) => session.isShell))
  if (!target) return
  if (behavior.isSnoozed) return
  if (!deps.shouldDeliverSurface(obs.topic, obs.text, target.sessionId)) {
    console.log(`[perception] Suppressed duplicate [${obs.topic}]`)
    return
  }

  const decision = decideProactiveDelivery({
    topic: obs.topic,
    text: obs.text,
    urgency: obs.requiresConfirmation ? "medium" : "low",
    confidence: 0.65,
    requiresConfirmation: obs.requiresConfirmation,
    ...(obs.autoExecute ? { autoExecute: true } : {}),
    ...(obs.agentPrompt ? { agentPrompt: obs.agentPrompt } : {}),
    mode: obs.autoExecute ? "act_or_stage" : obs.agentPrompt ? "surface_suggestion" : "notice_silently",
    source: "perception",
    isBusy: target.isBusy,
    lastActivity: target.lastActivity,
    isShell: target.isShell,
  })
  if (!decision.approved) {
    console.log(`[perception] Suppressed [${obs.topic}]: ${decision.reason}`)
    return
  }
  obs = { ...obs, text: decision.text, autoExecute: decision.delivery === "auto_execute" && Boolean(obs.autoExecute) }

  if (obs.autoExecute && !target.isBusy && !behavior.isSnoozed && deps.autoExecuteEnabled) {
    const prompt = obs.agentPrompt ?? obs.text
    const verdict = proactiveAutoExecuteVerdict(prompt)
    if (verdict.allowed) {
      console.log(`[perception->autoexec] ${obs.text}`)
      deps.handleUserMessage(target, prompt, { source: "proactive" }).catch(console.error)
      return
    }
    console.log(`[perception] Auto-exec downgraded: ${verdict.reason}`)
    obs = { ...obs, autoExecute: false, requiresConfirmation: true }
  } else if (obs.autoExecute) {
    obs = { ...obs, autoExecute: false, requiresConfirmation: true }
  }

  console.log(`[perception->shell] ${obs.text}`)
  recordProactiveOpportunity({
    topic: obs.topic,
    mode: obs.autoExecute ? "act_or_stage" : obs.agentPrompt ? "surface_suggestion" : "notice_silently",
    text: obs.text,
    source: "perception",
    confidence: 0.65,
    urgency: obs.requiresConfirmation ? "medium" : "low",
    userResponse: "unknown",
  })
  target.send("proactive_surface", {
    text: obs.text,
    requiresConfirmation: obs.requiresConfirmation,
    topic: obs.topic,
    ...(obs.agentPrompt ? { agentPrompt: obs.agentPrompt } : {}),
    ...(obs.targetX !== undefined ? { targetX: obs.targetX } : {}),
    ...(obs.targetY !== undefined ? { targetY: obs.targetY } : {}),
  })
  deps.speakProactiveIfEnabled(target, obs.text)
}

function deliverReaction<S extends ProactiveSessionState>(
  reaction: Reaction,
  target: S,
  deps: ProactiveControllerDeps<S>
): void {
  if (!deps.shouldDeliverSurface(reaction.topic, reaction.text, target.sessionId)) {
    console.log(`[reactor] Suppressed duplicate [${reaction.topic}]`)
    return
  }

  const decision = decideProactiveDelivery({
    topic: reaction.topic,
    text: reaction.text,
    urgency: reaction.urgency,
    ...(reaction.confidence !== undefined ? { confidence: reaction.confidence } : {}),
    requiresConfirmation: reaction.requiresConfirmation,
    ...(reaction.autoExecute ? { autoExecute: true } : {}),
    ...(reaction.agentPrompt ? { agentPrompt: reaction.agentPrompt } : {}),
    ...(reaction.proactiveMode ? { mode: reaction.proactiveMode } : {}),
    source: "reactor",
    isBusy: target.isBusy,
    lastActivity: target.lastActivity,
    isShell: target.isShell,
  })
  if (!decision.approved) {
    console.log(`[reactor] Suppressed [${reaction.topic}]: ${decision.reason}`)
    return
  }
  reaction = { ...reaction, text: decision.text, autoExecute: decision.delivery === "auto_execute" && Boolean(reaction.autoExecute), confidence: decision.score }

  console.log(`[reactor] [${reaction.topic}] ${reaction.text}`)
  recordProactiveOpportunity({
    topic: reaction.topic,
    mode: reaction.proactiveMode ?? (reaction.autoExecute ? "act_or_stage" : reaction.agentPrompt ? "surface_suggestion" : "notice_silently"),
    text: reaction.text,
    source: "reactor",
    confidence: reaction.confidence ?? (reaction.urgency === "high" ? 0.85 : reaction.urgency === "medium" ? 0.7 : 0.55),
    urgency: reaction.urgency,
    userResponse: "unknown",
  })

  if (reaction.autoExecute && reaction.agentPrompt && !target.isBusy && deps.autoExecuteEnabled) {
    const verdict = proactiveAutoExecuteVerdict(reaction.agentPrompt)
    if (verdict.allowed) {
      deps.handleUserMessage(target, reaction.agentPrompt, { source: "proactive" }).catch(console.error)
      return
    }
    console.log(`[reactor] Auto-exec downgraded: ${verdict.reason}`)
    reaction = { ...reaction, autoExecute: false, requiresConfirmation: true }
  } else if (reaction.autoExecute) {
    reaction = { ...reaction, autoExecute: false, requiresConfirmation: true }
  }

  if (reaction.requiresConfirmation && reaction.agentPrompt && target.isShell) {
    const flowId = deps.newId()
    target.pendingCardFlows.set(flowId, {
      topic: reaction.topic,
      agentPrompt: reaction.agentPrompt,
    })
    target.send("card_flow_start", {
      flowId,
      topic: reaction.topic,
      anchor: "bottom-right",
      style: "tooltip",
      steps: [{
        type: "confirm",
        title: reaction.topic.replace(/_/g, " "),
        content: reaction.text,
        yesLabel: "Yes, do it",
        noLabel: "Not now",
      }],
    })
    deps.speakProactiveIfEnabled(target, reaction.text)
  } else {
    target.send("proactive_surface", {
      text: reaction.text,
      requiresConfirmation: reaction.requiresConfirmation,
      topic: reaction.topic,
      ...(reaction.agentPrompt ? { agentPrompt: reaction.agentPrompt } : {}),
    })
    deps.speakProactiveIfEnabled(target, reaction.text)
  }
  recordSurface(reaction.topic, target.isShell ? "shell" : "unknown").catch(() => {})
}

function mostRecentOpenSession<S extends ProactiveSessionState>(sessions: S[]): S | undefined {
  return sessions
    .filter((session) => session.ws.readyState === session.ws.OPEN)
    .sort((a, b) => b.lastActivity - a.lastActivity)[0]
}
