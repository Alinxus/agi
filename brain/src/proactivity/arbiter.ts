import type { ProactiveOpportunityRecord } from "../spine/db.js"

export interface ProactiveArbiterInput {
  topic: string
  text: string
  urgency: "high" | "medium" | "low"
  confidence?: number
  requiresConfirmation: boolean
  autoExecute?: boolean
  agentPrompt?: string
  mode?: ProactiveOpportunityRecord["mode"]
  source: "reactor" | "perception"
  isBusy: boolean
  lastActivity: number
  isShell: boolean
  now?: number
}

export interface ProactiveArbiterDecision {
  approved: boolean
  score: number
  reason: string
  text: string
  delivery: "surface" | "confirm" | "auto_execute" | "drop"
}

const SPECIFIC_RX = /\b(error|failed|line \d+|deadline|today|tomorrow|invoice|lease|deposit|reply|draft|test|build|permission|blocked|stuck|sender|domain|password|token|url|meeting|approval|evidence|rollback|verify)\b/i
const ACTIONABLE_RX = /\b(i can|stage|prepare|draft|inspect|verify|summarize|flag|capture|fix plan|next step|without|approval)\b/i
const VAGUE_RX = /\b(i see|looks like|you are|you're working|might want|maybe|something|some stuff|interesting)\b/i

export function decideProactiveDelivery(input: ProactiveArbiterInput): ProactiveArbiterDecision {
  const now = input.now ?? Date.now()
  const text = shapeSurfaceText(input)
  if (!text) return reject("empty proactive surface", 0, "")

  const confidence = input.confidence ?? 0.55
  let score = confidence
  if (input.urgency === "high") score += 0.18
  if (input.urgency === "medium") score += 0.08
  if (input.requiresConfirmation) score += 0.04
  if (input.agentPrompt) score += 0.08
  if (input.mode === "prepare_artifact") score += 0.08
  if (SPECIFIC_RX.test(text)) score += 0.12
  if (ACTIONABLE_RX.test(text)) score += 0.1
  if (VAGUE_RX.test(text) && !SPECIFIC_RX.test(text)) score -= 0.24
  if (text.length < 24) score -= 0.08
  if (text.length > 190) score -= 0.06

  const activeWithinMs = now - input.lastActivity
  if (activeWithinMs < 4_000 && input.urgency === "low" && !input.requiresConfirmation) score -= 0.14
  if (input.isBusy && input.urgency !== "high" && !input.requiresConfirmation) {
    return reject("user/session is busy and surface is not urgent enough", score, text)
  }
  if (!input.isShell && input.source === "perception") score -= 0.12

  const threshold = input.urgency === "high" ? 0.68 : input.urgency === "medium" ? 0.74 : 0.8
  if (score < threshold) return reject(`below proactive delivery bar (${score.toFixed(2)} < ${threshold.toFixed(2)})`, score, text)

  const delivery = input.autoExecute && input.agentPrompt && !input.requiresConfirmation && !input.isBusy && score >= 0.82
    ? "auto_execute"
    : input.requiresConfirmation
      ? "confirm"
      : "surface"

  return {
    approved: true,
    score: clamp(score),
    reason: delivery === "auto_execute" ? "safe high-signal proactive action" : "useful enough to surface",
    text,
    delivery,
  }
}

function shapeSurfaceText(input: ProactiveArbiterInput): string {
  let text = input.text.replace(/\s+/g, " ").trim()
  if (!text) return ""

  if (/security|phish|credential|password|token|scam/i.test(input.topic) && !/^careful:/i.test(text)) {
    text = `Careful: ${lowerFirst(text)}`
  }

  if (input.mode === "prepare_artifact" && !ACTIONABLE_RX.test(text)) {
    text = `I can stage this quietly: ${lowerFirst(text)}`
  }

  if (text.length > 190) {
    const sentence = text.match(/^.{40,180}?[.!?](?:\s|$)/)?.[0]?.trim()
    text = sentence && sentence.length <= 190 ? sentence : `${text.slice(0, 176).trim()}...`
  }

  return text
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

function reject(reason: string, score: number, text: string): ProactiveArbiterDecision {
  return { approved: false, score: clamp(score), reason, text, delivery: "drop" }
}

function clamp(n: number): number {
  return Math.max(0, Math.min(1, n))
}
