import { getMemoryRecords, type MemoryRecord } from "../spine/db.js"
import { queryEpisodes } from "./episodic.js"

export type BeliefCategory =
  | "preference"
  | "preferred_phrasing"
  | "routine"
  | "relationship"
  | "commitment"
  | "anxiety"
  | "project"
  | "sensitive"
  | "fact"

export interface ManagedMemoryBelief {
  key: string
  fact: string
  category: BeliefCategory
  source: string
  confidence: number
  sensitivity: MemoryRecord["sensitivity"]
  status: "active" | "superseded" | "expired"
  lastConfirmed: string
  expiresAt: string
  relatedPeople: string[]
  relatedProjects: string[]
  behavioralImplication: string
  evidenceCount: number
}

export interface MemoryPrediction {
  kind: "routine" | "preference" | "relationship" | "commitment" | "recovery" | "safety"
  text: string
  confidence: number
  evidence: string[]
}

export function reduceMemoryRecords(
  records: Array<MemoryRecord & { ts?: number }>,
  now = Date.now()
): ManagedMemoryBelief[] {
  const active = new Map<string, ManagedMemoryBelief>()
  const inactive: ManagedMemoryBelief[] = []
  const ordered = [...records].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))

  for (const rec of ordered) {
    const category = inferBeliefCategory(rec)
    const key = inferBeliefKey(rec, category)
    const status = isExpired(rec, now) ? "expired" : "active"
    const belief: ManagedMemoryBelief = {
      key,
      fact: rec.fact,
      category,
      source: rec.source,
      confidence: decayedConfidence(rec, now),
      sensitivity: rec.sensitivity,
      status,
      lastConfirmed: rec.lastConfirmed,
      expiresAt: rec.expiresAt,
      relatedPeople: rec.relatedPeople,
      relatedProjects: rec.relatedProjects,
      behavioralImplication: rec.behavioralImplication,
      evidenceCount: 1,
    }

    const previous = active.get(key)
    if (previous && (isContradictory(rec.fact) || isInsteadUpdate(rec.fact))) {
      inactive.push({ ...previous, status: "superseded" })
      active.set(key, belief)
      continue
    }
    if (previous && status === "active") {
      active.set(key, mergeBeliefs(previous, belief))
      continue
    }
    if (status === "expired") inactive.push(belief)
    else active.set(key, belief)
  }

  return [...active.values(), ...inactive]
    .sort((a, b) => statusRank(a.status) - statusRank(b.status) || b.confidence - a.confidence)
}

export function predictFromMemory(
  beliefs: ManagedMemoryBelief[],
  opts: { query?: string; max?: number } = {}
): MemoryPrediction[] {
  const query = normalize(opts.query ?? "")
  const active = beliefs.filter((b) => b.status === "active")
  const predictions: MemoryPrediction[] = []

  for (const b of active) {
    if (query && !normalize(`${b.fact} ${b.relatedPeople.join(" ")} ${b.relatedProjects.join(" ")}`).includes(query)) continue
    if (b.category === "preference" || b.category === "preferred_phrasing") {
      predictions.push({
        kind: "preference",
        text: `Adapt defaults: ${stripUserPrefix(b.fact)}`,
        confidence: b.confidence,
        evidence: [b.source, b.lastConfirmed].filter(Boolean),
      })
    } else if (b.category === "relationship") {
      predictions.push({
        kind: "relationship",
        text: `Watch relationship context: ${stripUserPrefix(b.fact)}`,
        confidence: b.confidence,
        evidence: b.relatedPeople.length ? b.relatedPeople : [b.source],
      })
    } else if (b.category === "commitment" || b.category === "routine") {
      predictions.push({
        kind: "commitment",
        text: `Preserve open loop: ${stripUserPrefix(b.fact)}`,
        confidence: b.confidence,
        evidence: [b.lastConfirmed, b.expiresAt ? `expires ${b.expiresAt}` : ""].filter(Boolean),
      })
    } else if (b.sensitivity === "high") {
      predictions.push({
        kind: "safety",
        text: `Treat as private/sensitive: ${summarizeSensitive(b.fact)}`,
        confidence: b.confidence,
        evidence: [b.source],
      })
    }
  }

  predictions.push(...predictFromEpisodes())
  return predictions
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, opts.max ?? 8)
}

export function getManagedMemoryContext(limit = 12): string {
  const beliefs = reduceMemoryRecords(getMemoryRecords(200)).filter((b) => b.status === "active")
  const predictions = predictFromMemory(beliefs, { max: 6 })
  if (beliefs.length === 0 && predictions.length === 0) return ""

  const beliefLines = beliefs
    .slice(0, limit)
    .map((b) => `- ${b.category} (${Math.round(b.confidence * 100)}%, ${b.sensitivity} privacy): ${b.fact}${b.behavioralImplication ? ` -> ${b.behavioralImplication}` : ""}`)
  const predictionLines = predictions.map((p) => `- ${p.kind} (${Math.round(p.confidence * 100)}%): ${p.text}`)

  return [
    "[Managed memory beliefs]",
    ...beliefLines,
    predictionLines.length ? "\n[Memory-derived predictions]" : "",
    ...predictionLines,
  ].filter(Boolean).join("\n")
}

function inferBeliefCategory(rec: MemoryRecord): BeliefCategory {
  const f = rec.fact.toLowerCase()
  const hasRealPeople = rec.relatedPeople.some((p) => normalize(p) !== "user")
  if (rec.sensitivity === "high") return "sensitive"
  if (/\b(say|phrase|word|tone|sounds like me|write like)\b/.test(f)) return "preferred_phrasing"
  if (/\b(birthday|anniversary|dad|mom|friend|partner|family|spouse|child)\b/.test(f) || hasRealPeople) return "relationship"
  if (/\b(deadline|due|meeting|appointment|follow up|remember|remind|todo|promise|commitment)\b/.test(f)) return "commitment"
  if (/\b(prefer|prefers|no longer wants|likes|dislikes|favorite|hate|avoid|default)\b/.test(f)) return "preference"
  if (/\b(every|usually|weekday|weekend|morning|night|routine|habit)\b/.test(f)) return "routine"
  if (/\b(anxious|worried|stressed|overwhelmed|afraid|burned out)\b/.test(f)) return "anxiety"
  if (rec.relatedProjects.length > 0 || /\b(project|repo|startup|company|client|marrow)\b/.test(f)) return "project"
  return "fact"
}

function inferBeliefKey(rec: MemoryRecord, category: BeliefCategory): string {
  const anchors = [...rec.relatedPeople, ...rec.relatedProjects].map(normalize).filter((a) => a && a !== "user")
  const words = normalize(rec.fact)
    .split(" ")
    .filter((w) => w.length > 3 && !STOP_WORDS.has(w))
    .slice(0, 6)
  return `${category}:${anchors[0] ?? words.slice(0, 4).join("_")}`
}

function mergeBeliefs(a: ManagedMemoryBelief, b: ManagedMemoryBelief): ManagedMemoryBelief {
  return {
    ...b,
    confidence: Math.min(0.99, Math.max(a.confidence, b.confidence) + 0.03),
    evidenceCount: a.evidenceCount + b.evidenceCount,
    behavioralImplication: b.behavioralImplication || a.behavioralImplication,
    relatedPeople: [...new Set([...a.relatedPeople, ...b.relatedPeople])].slice(0, 8),
    relatedProjects: [...new Set([...a.relatedProjects, ...b.relatedProjects])].slice(0, 8),
  }
}

function predictFromEpisodes(): MemoryPrediction[] {
  const recent = queryEpisodes({ type: "task_completed", since: Date.now() - 14 * 86_400_000, limit: 50 })
  const counts = new Map<string, { count: number; examples: string[] }>()
  for (const ep of recent) {
    const key = ep.tags[0] || inferEpisodeKey(ep.summary)
    const current = counts.get(key) ?? { count: 0, examples: [] }
    current.count++
    if (current.examples.length < 2) current.examples.push(ep.summary.slice(0, 120))
    counts.set(key, current)
  }
  return [...counts.entries()]
    .filter(([, v]) => v.count >= 2)
    .map(([key, v]) => ({
      kind: "routine" as const,
      text: `This looks like a recurring ${key} workflow; reuse prior approach before improvising.`,
      confidence: Math.min(0.85, 0.45 + v.count * 0.1),
      evidence: v.examples,
    }))
}

function decayedConfidence(rec: MemoryRecord, now: number): number {
  const last = Date.parse(rec.lastConfirmed || "") || now
  const ageDays = Math.max(0, (now - last) / 86_400_000)
  const durable = !rec.expiresAt
  const halfLife = durable ? 365 : 90
  return Math.max(0.1, Math.min(0.99, rec.confidence * Math.pow(0.5, ageDays / halfLife)))
}

function isExpired(rec: MemoryRecord, now: number): boolean {
  return Boolean(rec.expiresAt && Date.parse(rec.expiresAt) < now)
}

function isContradictory(fact: string): boolean {
  return /\b(no longer|not|don't|do not|stopped|never|changed)\b/i.test(fact)
}

function isInsteadUpdate(fact: string): boolean {
  return /\b(instead|now prefers|changed to|switch(?:ed)? to)\b/i.test(fact)
}

function statusRank(status: ManagedMemoryBelief["status"]): number {
  return status === "active" ? 0 : status === "superseded" ? 1 : 2
}

function inferEpisodeKey(summary: string): string {
  const lower = summary.toLowerCase()
  if (/\b(test|bug|code|repo|build)\b/.test(lower)) return "coding"
  if (/\b(email|reply|inbox|message)\b/.test(lower)) return "communication"
  if (/\bdeploy|aws|docker|prod\b/.test(lower)) return "deploy"
  return "general"
}

function stripUserPrefix(fact: string): string {
  return fact.replace(/^user\s+/i, "").trim()
}

function summarizeSensitive(fact: string): string {
  return fact.length > 120 ? `${fact.slice(0, 117)}...` : fact
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
}

const STOP_WORDS = new Set([
  "user", "prefers", "prefer", "likes", "like", "wants", "want", "needs", "need",
  "with", "that", "this", "from", "about", "their", "there", "when", "then",
  "longer", "stopped", "changed", "instead", "never",
])
