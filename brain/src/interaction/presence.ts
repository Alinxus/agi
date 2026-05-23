import type { PerceptionState, PresenceMode } from "../context/perception_state.js"

export interface PresenceUpdate {
  mode: PresenceMode
  detail: string
  confidence: number
}

export function presenceFromPerception(state: PerceptionState): PresenceUpdate {
  return {
    mode: state.suggestedUiMode,
    detail: state.attentionTargets[0] ?? state.understanding ?? "watching context",
    confidence: state.confidence,
  }
}

export function presenceForWork(mode: PresenceMode, detail = "", confidence = 0.8): PresenceUpdate {
  return { mode, detail, confidence }
}

export function formatPresence(update: PresenceUpdate): Record<string, unknown> {
  return {
    mode: update.mode,
    detail: update.detail,
    confidence: Math.round(update.confidence * 100) / 100,
  }
}
