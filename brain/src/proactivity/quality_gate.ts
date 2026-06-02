import type { Reaction } from "../context/reactor.js"

export interface ProactiveQualityVerdict {
  approved: boolean
  score: number
  reason: string
}

const recentByTopic = new Map<string, { text: string; at: number }>()

const VAGUE_RX = /\b(i see|looks like|you are|you'?re working|might want|consider|maybe|it seems|some output|something)\b/i
const CONCRETE_RX = /\b(error|failed|line \d+|deadline|meeting|today|tomorrow|minutes?|url|domain|password|token|draft|reply|invoice|lease|deposit|build|test|clip|timeline|export|permission|blocked|stuck|evidence)\b/i

export function evaluateProactiveQuality(reaction: Reaction, now = Date.now()): ProactiveQualityVerdict {
  const text = reaction.text.trim()
  if (!text) return reject("empty", 0)

  const confidence = reaction.confidence ?? 0.55
  let score = confidence
  if (reaction.urgency === "high") score += 0.16
  if (reaction.urgency === "medium") score += 0.06
  if (reaction.proactiveMode === "prepare_artifact") score += 0.08
  if (reaction.requiresConfirmation) score += 0.04
  if (reaction.agentPrompt) score += 0.06
  if (CONCRETE_RX.test(text)) score += 0.12
  if (VAGUE_RX.test(text) && !CONCRETE_RX.test(text)) score -= 0.24
  if (text.length < 28) score -= 0.08
  if (text.length > 180) score -= 0.08

  const recent = recentByTopic.get(reaction.topic)
  if (recent && now - recent.at < 10 * 60_000 && similarity(recent.text, text) > 0.62) {
    return reject("similar proactive already surfaced recently", Math.min(score, 0.4))
  }

  const threshold = reaction.urgency === "high" ? 0.68 : reaction.urgency === "medium" ? 0.74 : 0.82
  if (score < threshold) return reject(`below interruption bar (${score.toFixed(2)} < ${threshold.toFixed(2)})`, score)

  recentByTopic.set(reaction.topic, { text, at: now })
  return { approved: true, score: clamp(score), reason: "specific and useful enough to surface" }
}

export function resetProactiveQualityGate(): void {
  recentByTopic.clear()
}

function reject(reason: string, score: number): ProactiveQualityVerdict {
  return { approved: false, score: clamp(score), reason }
}

function similarity(a: string, b: string): number {
  const aa = tokens(a)
  const bb = tokens(b)
  if (aa.size === 0 || bb.size === 0) return 0
  let overlap = 0
  for (const token of aa) if (bb.has(token)) overlap++
  return overlap / Math.max(aa.size, bb.size)
}

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])
}

function clamp(n: number): number {
  return Math.max(0, Math.min(1, n))
}
