import { createActionItem, createGoal, listActionItems, listGoals, listStructuredConversations } from "../spine/db.js"
import type { ActionItemRecord, GoalRecord, StructuredConversationRecord } from "../spine/db.js"
import { appendFact } from "./facts.js"
import { queryEpisodes, type Episode } from "./episodic.js"
import { getMemoryRecords, type MemoryRecord } from "../spine/db.js"
import { predictFromMemory, reduceMemoryRecords } from "./beliefs.js"

export interface PersonalMemoryCandidate {
  kind: "preference" | "goal" | "commitment" | "relationship" | "project" | "sensitive"
  text: string
  confidence: number
  source: string
}

export interface PersonalMemoryPromotion {
  facts: string[]
  actionItems: string[]
  goals: string[]
}

export interface PersonalMemorySnapshot {
  memoryRecords: Array<MemoryRecord & { id?: string; ts?: number }>
  actionItems: Array<ActionItemRecord & { id: string; ts: number; updatedTs: number }>
  goals: Array<GoalRecord & { id: string; ts: number; updatedTs: number }>
  conversations: Array<StructuredConversationRecord & { id: string; ts: number }>
  episodes: Episode[]
}

export function extractPersonalMemoryCandidates(userText: string, assistantText = ""): PersonalMemoryCandidate[] {
  const text = userText.replace(/\s+/g, " ").trim()
  if (text.length < 8) return []
  const lower = text.toLowerCase()
  const candidates: PersonalMemoryCandidate[] = []

  for (const match of text.matchAll(/\b(?:i prefer|i like|i hate|i dislike|i want you to|next time|don't|do not|stop)\s+([^.\n;]{4,140})/gi)) {
    const phrase = cleanMemoryText(match[0] ?? "")
    if (phrase) candidates.push({ kind: "preference", text: `User preference: ${phrase}.`, confidence: 0.82, source: "memory_cognition" })
  }

  for (const match of text.matchAll(/\b(?:my goal is|goal is|i want to|i need to|i'm trying to|i am trying to)\s+([^.\n;]{6,120})/gi)) {
    const goal = cleanMemoryText(match[1] ?? "")
    if (goal) candidates.push({ kind: "goal", text: `User has an active goal: ${goal}.`, confidence: 0.78, source: "memory_cognition" })
  }

  for (const match of text.matchAll(/\b(?:remind me to|i need to|need to|should|follow up with|email|call|schedule|book|review|finish)\s+([^.\n;]{6,140})/gi)) {
    const item = cleanMemoryText(match[0] ?? "")
    if (item && !/\bfix|implement|scan|run|test|build\b/i.test(item)) {
      candidates.push({ kind: "commitment", text: item, confidence: 0.72, source: "memory_cognition" })
    }
  }

  if (/\b(dad|mom|family|friend|partner|birthday|anniversary|relationship)\b/i.test(text)) {
    candidates.push({ kind: "relationship", text: `Relationship context mentioned: ${text.slice(0, 180)}.`, confidence: 0.62, source: "memory_cognition" })
  }

  if (/\b(lease|legal|landlord|contract|deposit|medical|health|bank|salary|address)\b/i.test(text)) {
    candidates.push({ kind: "sensitive", text: `Sensitive context may be relevant; avoid unnecessary exposure. User said: ${text.slice(0, 160)}.`, confidence: 0.72, source: "memory_cognition" })
  }

  if (/\b(marrow|startup|company|project|repo|launch|bad theory labs)\b/i.test(text)) {
    candidates.push({ kind: "project", text: `Project context: ${text.slice(0, 180)}.`, confidence: 0.64, source: "memory_cognition" })
  }

  if (/\b(password|token|api key|bank|medical|health|legal|salary|address|ssn)\b/i.test(text)) {
    candidates.push({ kind: "sensitive", text: `Sensitive context may be relevant; avoid unnecessary exposure. User said: ${text.slice(0, 160)}.`, confidence: 0.7, source: "memory_cognition" })
  }

  if (assistantText && /\b(staged|created|captured|remembered|saved)\b/i.test(assistantText) && candidates.length > 0) {
    return candidates.map((c) => ({ ...c, confidence: Math.min(0.94, c.confidence + 0.05) }))
  }
  return dedupeCandidates(candidates).slice(0, 6)
}

export function promotePersonalMemoryFromTurn(userText: string, assistantText: string): PersonalMemoryPromotion {
  const candidates = extractPersonalMemoryCandidates(userText, assistantText)
  const promotion: PersonalMemoryPromotion = { facts: [], actionItems: [], goals: [] }
  if (candidates.length === 0) return promotion

  const existingFacts = getMemoryRecords(300).map((r) => r.fact.toLowerCase())
  const existingItems = listActionItems({ completed: false, limit: 100 }).map((i) => i.description.toLowerCase())
  const existingGoals = listGoals(true).map((g) => g.title.toLowerCase())

  for (const candidate of candidates) {
    if (candidate.kind === "commitment") {
      const description = candidate.text.replace(/^User commitment:\s*/i, "").trim()
      if (!isNearDuplicate(description, existingItems)) {
        createActionItem({
          description,
          completed: false,
          dueAt: inferDueAt(description),
          source: "memory_cognition",
          conversationId: "",
          confidence: candidate.confidence,
        })
        promotion.actionItems.push(description)
      }
      continue
    }

    if (candidate.kind === "goal") {
      const title = candidate.text.replace(/^User has an active goal:\s*/i, "").replace(/[.]$/g, "").trim()
      if (title && !isNearDuplicate(title, existingGoals)) {
        createGoal({
          title,
          kind: "numeric",
          targetValue: 1,
          currentValue: 0,
          unit: "",
          active: true,
          reasoning: "promoted by memory cognition",
        })
        promotion.goals.push(title)
      }
    }

    if (!isNearDuplicate(candidate.text, existingFacts)) {
      appendFact(candidate.text, { source: candidate.source, confidence: candidate.confidence })
      promotion.facts.push(candidate.text)
    }
  }

  return promotion
}

export function getPersonalMemoryContext(input: { query?: string; sessionId?: string } = {}): string {
  const snapshot: PersonalMemorySnapshot = {
    memoryRecords: getMemoryRecords(250),
    actionItems: listActionItems({ completed: false, limit: 12 }),
    goals: listGoals(true),
    conversations: listStructuredConversations(8).filter((c) => !c.discarded),
    episodes: queryEpisodes({ ...(input.query ? { query: input.query } : {}), limit: 8 }),
  }
  return buildPersonalMemoryContextFromSnapshot(snapshot, input.query ?? "")
}

export function buildPersonalMemoryContextFromSnapshot(snapshot: PersonalMemorySnapshot, query = ""): string {
  const beliefs = reduceMemoryRecords(snapshot.memoryRecords).filter((b) => b.status === "active")
  const predictions = predictFromMemory(beliefs, { query, max: 5 })
  const relevantBeliefs = rankByQuery(beliefs, query, (b) => `${b.fact} ${b.relatedPeople.join(" ")} ${b.relatedProjects.join(" ")}`)
    .slice(0, 8)
  const openItems = snapshot.actionItems
    .filter((item) => !item.completed)
    .slice(0, 6)
  const goals = snapshot.goals
    .filter((goal) => goal.active)
    .slice(0, 6)
  const conversations = rankByQuery(snapshot.conversations, query, (c) => `${c.title} ${c.overview} ${c.actionItems.join(" ")}`)
    .slice(0, 4)
  const episodes = rankByQuery(snapshot.episodes, query, (e) => `${e.summary} ${e.tags.join(" ")}`)
    .slice(0, 4)

  const lines = [
    "[Personal memory cognition]",
    relevantBeliefs.length ? "Durable beliefs:" : "",
    ...relevantBeliefs.map((b) => `- ${b.category} (${Math.round(b.confidence * 100)}%): ${b.fact}${b.behavioralImplication ? ` -> ${b.behavioralImplication}` : ""}`),
    predictions.length ? "Predictions/defaults:" : "",
    ...predictions.map((p) => `- ${p.kind} (${Math.round(p.confidence * 100)}%): ${p.text}`),
    goals.length ? "Active goals:" : "",
    ...goals.map((g) => `- ${g.title}${g.targetValue ? ` (${g.currentValue}/${g.targetValue}${g.unit ? ` ${g.unit}` : ""})` : ""}`),
    openItems.length ? "Open loops/action items:" : "",
    ...openItems.map((item) => `- ${item.description}${item.dueAt ? ` (due ${formatDate(item.dueAt)})` : ""}`),
    conversations.length ? "Recent structured conversations:" : "",
    ...conversations.map((c) => `- ${c.title}: ${c.overview.slice(0, 140)}`),
    episodes.length ? "Relevant episodes:" : "",
    ...episodes.map((e) => `- ${new Date(e.timestamp).toLocaleDateString()}: ${e.summary}`),
  ].filter(Boolean)

  return lines.length > 1 ? lines.join("\n") : ""
}

function dedupeCandidates(candidates: PersonalMemoryCandidate[]): PersonalMemoryCandidate[] {
  const seen = new Set<string>()
  const out: PersonalMemoryCandidate[] = []
  for (const candidate of candidates) {
    const key = normalize(candidate.text)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(candidate)
  }
  return out
}

function rankByQuery<T>(items: T[], query: string, textOf: (item: T) => string): T[] {
  const q = normalize(query)
  if (!q) return [...items]
  const qTokens = new Set(q.split(" ").filter((t) => t.length > 2))
  return [...items].sort((a, b) => score(textOf(b), qTokens) - score(textOf(a), qTokens))
}

function score(text: string, tokens: Set<string>): number {
  const hay = normalize(text)
  let n = 0
  for (const token of tokens) if (hay.includes(token)) n++
  return n
}

function isNearDuplicate(text: string, existing: string[]): boolean {
  const norm = normalize(text)
  if (!norm) return true
  return existing.some((item) => {
    const other = normalize(item)
    return other === norm || other.includes(norm) || norm.includes(other)
  })
}

function inferDueAt(text: string): string {
  const lower = text.toLowerCase()
  const d = new Date()
  if (lower.includes("today")) return d.toISOString()
  if (lower.includes("tomorrow")) {
    d.setDate(d.getDate() + 1)
    return d.toISOString()
  }
  return ""
}

function formatDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toISOString().slice(0, 10)
}

function cleanMemoryText(text: string): string {
  return text.replace(/\s+/g, " ").replace(/[.?!]+$/g, "").trim()
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
}
