import { describeToolActivity } from "./tool_activity.js"
import type { ToolEvidence } from "../tools/evidence.js"

export type TaskTimelinePhase = "inspected" | "acted" | "verified" | "blocked"

export interface TaskTimelineEvent {
  phase: TaskTimelinePhase
  text: string
  detail?: string
  toolName?: string
  evidence?: string[]
  effects?: string[]
  next?: string
  timestamp: number
}

const INSPECTION_TOOLS = /(?:screenshot|inspect|find|read|list|search|query|navigate|extract|health|status|diagnostic|tests?)/

export function toolStartTimelineEvent(name: string, input: Record<string, unknown>): TaskTimelineEvent {
  const activity = describeToolActivity(name, input)
  return {
    phase: INSPECTION_TOOLS.test(name) ? "inspected" : "acted",
    text: activity,
    toolName: name,
    timestamp: Date.now(),
  }
}

export function toolDoneTimelineEvent(evidence: ToolEvidence, durationMs: number): TaskTimelineEvent {
  const phase: TaskTimelinePhase = evidence.success
    ? evidence.verificationStatus === "verified"
      ? "verified"
      : "acted"
    : "blocked"
  const event: TaskTimelineEvent = {
    phase,
    text: plainOutcome(evidence),
    toolName: evidence.toolName,
    evidence: evidence.evidence.slice(0, 5),
    effects: evidence.effects.slice(0, 5),
    next: evidence.next,
    timestamp: Date.now(),
  }
  if (durationMs > 0) event.detail = `${durationMs}ms`
  return event
}

export function evidencePayload(evidence: ToolEvidence[]): Record<string, unknown> {
  return {
    items: evidence.map((item) => ({
      toolName: item.toolName,
      success: item.success,
      verificationStatus: item.verificationStatus ?? "",
      summary: item.summary,
      evidence: item.evidence.slice(0, 5),
      effects: item.effects.slice(0, 5),
      next: item.next,
      ...(item.error ? { error: item.error } : {}),
    })),
  }
}

export function gracefulFailureLine(evidence: ToolEvidence[]): string {
  const failed = [...evidence].reverse().find((item) => !item.success || item.verificationStatus === "failed")
  if (!failed) return ""
  const saw = failed.error || failed.evidence[0] || failed.summary || "the action did not verify"
  const next = failed.next || "I would inspect the state and try a different route."
  return `I tried ${failed.toolName}, saw ${saw}, next I'd do ${next}`
}

function plainOutcome(evidence: ToolEvidence): string {
  if (!evidence.success) return `Blocked on ${humanizeToolName(evidence.toolName)}`
  if (evidence.verificationStatus === "verified") return `Verified ${humanizeToolName(evidence.toolName)}`
  if (evidence.verificationStatus === "needs_verification") return `Acted with follow-up needed: ${humanizeToolName(evidence.toolName)}`
  return `Completed ${humanizeToolName(evidence.toolName)}`
}

function humanizeToolName(name: string): string {
  return name.replace(/_/g, " ")
}
