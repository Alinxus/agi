import type { MomentStateRecord } from "../spine/db.js"
import type { ContextSnapshot } from "../context/buffer.js"

export type PersonalNeedKind =
  | "restore"
  | "emotion_regulation"
  | "relationship_followup"
  | "deadline_support"
  | "focus_protection"

export interface PersonalNeed {
  kind: PersonalNeedKind
  label: string
  evidence: string[]
  confidence: number
  suggestedAction: string
  safetyBoundary: string
}

export interface PersonalState {
  needs: PersonalNeed[]
  topNeed: PersonalNeed | null
  activeSpanMinutes: number
  inferredTone: "neutral" | "strained" | "urgent" | "heated"
}

export function derivePersonalState(snapshot: ContextSnapshot, moment: MomentStateRecord): PersonalState {
  const text = [
    snapshot.focusedApp,
    snapshot.windowTitle,
    snapshot.activeUrl,
    snapshot.selectedText,
    snapshot.clipboard,
    snapshot.windowText,
    moment.currentTask,
    moment.inferredGoal,
    moment.suggestedNextAction,
    moment.openLoops.join(" "),
  ].join(" ").toLowerCase()

  const activeSpanMinutes = estimateActiveSpanMinutes(snapshot)
  const tone = inferTone(text, moment)
  const needs: PersonalNeed[] = []

  const restoreEvidence = restoreSignals(text, activeSpanMinutes)
  if (restoreEvidence.length >= 2) {
    needs.push({
      kind: "restore",
      label: "recovery or rest support",
      evidence: restoreEvidence,
      confidence: confidenceFromEvidence(restoreEvidence.length, activeSpanMinutes >= 180),
      suggestedAction: "stage a gentle recovery plan and optional reschedule draft",
      safetyBoundary: "do not make medical claims, close apps, send messages, or change the environment without approval",
    })
  }

  const emotionalEvidence = emotionalSignals(text, tone)
  if (emotionalEvidence.length >= 2) {
    needs.push({
      kind: "emotion_regulation",
      label: "sensitive communication support",
      evidence: emotionalEvidence,
      confidence: confidenceFromEvidence(emotionalEvidence.length, tone === "heated"),
      suggestedAction: "stage a reread delay and calmer alternative draft",
      safetyBoundary: "preserve user agency; do not block, send, or edit the original message",
    })
  }

  const relationshipEvidence = relationshipSignals(text, moment)
  if (relationshipEvidence.length >= 2) {
    needs.push({
      kind: "relationship_followup",
      label: "relationship follow-up",
      evidence: relationshipEvidence,
      confidence: confidenceFromEvidence(relationshipEvidence.length, moment.urgency !== "low"),
      suggestedAction: "stage a personal message draft in the user's voice",
      safetyBoundary: "do not send or open external messaging without approval",
    })
  }

  const deadlineEvidence = deadlineSignals(text, moment)
  if (deadlineEvidence.length >= 2) {
    needs.push({
      kind: "deadline_support",
      label: "deadline or schedule support",
      evidence: deadlineEvidence,
      confidence: confidenceFromEvidence(deadlineEvidence.length, moment.urgency === "high"),
      suggestedAction: "stage a next-step plan, prep note, or reschedule draft",
      safetyBoundary: "do not schedule, cancel, send, or contact anyone without approval",
    })
  }

  if (moment.blocker && activeSpanMinutes >= 20) {
    needs.push({
      kind: "focus_protection",
      label: "stuck-work support",
      evidence: [`blocker: ${moment.blocker}`, `active span about ${activeSpanMinutes} minutes`],
      confidence: activeSpanMinutes >= 60 ? 0.8 : 0.65,
      suggestedAction: "stage a short unblock plan with the smallest diagnostic step",
      safetyBoundary: "do not run destructive or external-side-effect actions without approval",
    })
  }

  const sorted = needs.sort((a, b) => b.confidence - a.confidence)
  return {
    needs: sorted,
    topNeed: sorted[0] ?? null,
    activeSpanMinutes,
    inferredTone: tone,
  }
}

function estimateActiveSpanMinutes(snapshot: ContextSnapshot): number {
  const timestamps = snapshot.recentSignals
    .map((s) => s.timestamp)
    .filter((ts) => Number.isFinite(ts))
    .sort((a, b) => a - b)
  if (timestamps.length < 2) return 0
  return Math.max(0, Math.round((timestamps[timestamps.length - 1]! - timestamps[0]!) / 60_000))
}

function inferTone(text: string, moment: MomentStateRecord): PersonalState["inferredTone"] {
  if (/\b(furious|angry|unacceptable|idiot|hate|rage|screw this)\b/i.test(text)) return "heated"
  if (/\b(urgent|asap|now|production|security|deadline|starts in)\b/i.test(text) || moment.urgency === "high") return "urgent"
  if (/\b(tired|overwhelmed|stuck|frustrated|can't focus|burned out|exhausted)\b/i.test(text) || moment.blocker) return "strained"
  return "neutral"
}

function restoreSignals(text: string, activeSpanMinutes: number): string[] {
  const evidence: string[] = []
  const hour = new Date().getHours()
  if (activeSpanMinutes >= 180) evidence.push(`long continuous activity span: about ${activeSpanMinutes} minutes`)
  if (hour >= 23 || hour <= 5) evidence.push("late-night or early-morning context")
  if (/\b(tired|exhausted|fatigue|sleepy|burned out|need a break|rest)\b/i.test(text)) evidence.push("self-reported fatigue or need for rest")
  if (/\b(reschedule|tomorrow|morning meeting|early meeting|calendar)\b/i.test(text)) evidence.push("schedule pressure around rest")
  return evidence
}

function emotionalSignals(text: string, tone: PersonalState["inferredTone"]): string[] {
  const evidence: string[] = []
  if (tone === "heated") evidence.push("heated language detected")
  if (/\b(draft|reply|send|email|message|colleague|landlord|manager|client)\b/i.test(text)) evidence.push("message or reply context")
  if (/\b(regret|reread|calmer|delay|cool off)\b/i.test(text)) evidence.push("delay or reread would reduce regret risk")
  return evidence
}

function relationshipSignals(text: string, moment: MomentStateRecord): string[] {
  const evidence: string[] = []
  const hasRelationshipContext = /\b(birthday|anniversary|dad|mom|partner|friend|family|personal follow-up)\b/i.test(text)
  if (hasRelationshipContext) evidence.push("relationship date or person appears in context")
  if (!hasRelationshipContext) return evidence
  if (/\b(remember|don't forget|follow up|message|call)\b/i.test(text) || moment.openLoops.length > 0) evidence.push("follow-up loop is implied")
  if (moment.people.length > 0) evidence.push(`people in context: ${moment.people.slice(0, 3).join(", ")}`)
  return evidence
}

function deadlineSignals(text: string, moment: MomentStateRecord): string[] {
  const evidence: string[] = []
  if (/\b(today|tomorrow|tonight|due|deadline|meeting|call|interview|starts in)\b/i.test(text)) evidence.push("time-sensitive language")
  if (moment.urgency !== "low") evidence.push(`moment urgency is ${moment.urgency}`)
  if (moment.openLoops.length > 0) evidence.push(`open loops: ${moment.openLoops.slice(0, 2).join("; ")}`)
  return evidence
}

function confidenceFromEvidence(count: number, strongSignal: boolean): number {
  const base = 0.42 + count * 0.12 + (strongSignal ? 0.12 : 0)
  return Math.min(0.9, Math.round(base * 100) / 100)
}
