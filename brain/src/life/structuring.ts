import {
  createActionItem,
  createGoal,
  createStructuredConversation,
  listGoals,
  updateGoalProgress,
  type StructuredConversationRecord,
} from "../spine/db.js"
import { appendFact } from "../memory/facts.js"

export interface ConversationStructure {
  title: string
  overview: string
  category: string
  actionItems: string[]
  events: string[]
  discarded: boolean
  confidence: number
}

const ACTION_RX = /\b(?:todo|to do|need to|needs to|should|follow up|email|call|send|schedule|book|buy|review|finish|fix|ship|deploy|remind me to)\b[^.\n;]{4,140}/gi
const EVENT_RX = /\b(?:meeting|call|appointment|interview|demo|deadline|due)\b[^.\n;]{0,100}/gi

export function structureConversationText(text: string): ConversationStructure {
  const cleaned = text.replace(/\s+/g, " ").trim()
  const wordCount = cleaned.split(/\s+/).filter(Boolean).length
  const actionItems = unique((cleaned.match(ACTION_RX) ?? []).map(cleanItem)).slice(0, 8)
  const events = unique((cleaned.match(EVENT_RX) ?? []).map((s) => s.trim())).slice(0, 6)
  const discarded = wordCount < 8 && actionItems.length === 0 && events.length === 0
  const category = inferCategory(cleaned)
  return {
    title: inferTitle(cleaned, category),
    overview: cleaned ? cleaned.slice(0, 420) : "No meaningful transcript.",
    category,
    actionItems,
    events,
    discarded,
    confidence: discarded ? 0.25 : Math.min(0.92, 0.45 + Math.min(wordCount, 80) / 200 + actionItems.length * 0.06 + events.length * 0.04),
  }
}

export function saveStructuredConversation(input: {
  source: StructuredConversationRecord["source"]
  transcript: string
  startedAt?: number
  finishedAt?: number
}): { conversationId: string; structure: ConversationStructure; actionItemIds: string[] } {
  const now = Date.now()
  const structure = structureConversationText(input.transcript)
  const conversationId = createStructuredConversation({
    source: input.source,
    startedAt: input.startedAt ?? now,
    finishedAt: input.finishedAt ?? now,
    transcript: input.transcript,
    title: structure.title,
    overview: structure.overview,
    category: structure.category,
    actionItems: structure.actionItems,
    events: structure.events,
    discarded: structure.discarded,
    confidence: structure.confidence,
  })
  const actionItemIds = structure.actionItems.map((description) => createActionItem({
    description,
    completed: false,
    dueAt: inferDueAt(description),
    source: `conversation:${input.source}`,
    conversationId,
    confidence: structure.confidence,
  }))
  updateGoalsFromText(input.transcript)
  return { conversationId, structure, actionItemIds }
}

export function autoCaptureLifeTurn(input: {
  userText: string
  assistantText: string
  source: StructuredConversationRecord["source"]
  persistMemory?: boolean
}): { conversationId: string; actionItemIds: string[]; goalIds: string[] } | null {
  const transcript = [
    `User: ${input.userText.trim()}`,
    `Marrow: ${input.assistantText.trim()}`,
  ].join("\n")
  const structure = structureConversationText(transcript)
  const goalCandidates = extractGoalCandidates(input.userText)
  const shouldCapture = !structure.discarded ||
    structure.actionItems.length > 0 ||
    structure.events.length > 0 ||
    goalCandidates.length > 0
  if (!shouldCapture) return null

  const saved = saveStructuredConversation({ source: input.source, transcript })
  const goalIds = goalCandidates.map((goal) => createGoal({
    title: goal,
    kind: "numeric",
    targetValue: 1,
    currentValue: 0,
    unit: "",
    active: true,
    reasoning: "auto-captured from conversation",
  }))
  if (input.persistMemory !== false) {
    for (const goal of goalCandidates) {
      appendFact(`User has an active goal: ${goal}.`, { source: "life_auto_capture", confidence: structure.confidence })
    }
  }
  return { conversationId: saved.conversationId, actionItemIds: saved.actionItemIds, goalIds }
}

export function updateGoalsFromText(text: string): Array<{ goalId: string; title: string; oldValue: number; newValue: number }> {
  const updates: Array<{ goalId: string; title: string; oldValue: number; newValue: number }> = []
  const lower = text.toLowerCase()
  for (const goal of listGoals(true)) {
    const title = goal.title.toLowerCase()
    const titleWords = title.split(/\s+/).filter((w) => w.length > 3)
    const mentioned = titleWords.some((w) => lower.includes(w))
    if (!mentioned) continue
    const numberMatch = lower.match(/\b(\d+(?:\.\d+)?)\b/)
    const deltaMatch = lower.match(/\b(?:did|completed|finished|shipped|sent|made|recorded|wrote|read)\s+(\d+(?:\.\d+)?)\b/)
    const next = deltaMatch
      ? goal.currentValue + Number(deltaMatch[1])
      : numberMatch
        ? Math.max(goal.currentValue, Number(numberMatch[1]))
        : goal.kind === "boolean"
          ? 1
          : goal.currentValue
    if (next !== goal.currentValue) {
      updateGoalProgress(goal.id, next)
      updates.push({ goalId: goal.id, title: goal.title, oldValue: goal.currentValue, newValue: next })
    }
  }
  return updates
}

function extractGoalCandidates(text: string): string[] {
  const matches = [
    ...text.matchAll(/\b(?:my goal is|goal is|i want to|i need to|i'm trying to|i am trying to)\s+([^.\n;]{6,100})/gi),
  ].map((m) => cleanGoal(m[1] ?? ""))
  return unique(matches).slice(0, 3)
}

function cleanGoal(text: string): string {
  return text
    .replace(/\b(?:today|tomorrow|this week|this month)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
}

function inferCategory(text: string): string {
  const lower = text.toLowerCase()
  if (/\b(code|bug|deploy|repo|github|test|build|api)\b/.test(lower)) return "work"
  if (/\b(friend|dad|mom|family|birthday|dinner|party|relationship)\b/.test(lower)) return "personal"
  if (/\b(invoice|bill|salary|subscription|budget|bank)\b/.test(lower)) return "money"
  if (/\b(lease|legal|contract|landlord|deposit)\b/.test(lower)) return "legal"
  if (/\b(meeting|call|calendar|schedule|interview)\b/.test(lower)) return "calendar"
  if (/\b(learn|idea|insight|note|remember)\b/.test(lower)) return "learning"
  return "general"
}

function inferTitle(text: string, category: string): string {
  const first = text.split(/[.!?]\s+/)[0]?.trim() ?? ""
  if (first.length >= 8) return first.slice(0, 80)
  return `${category} conversation`
}

function cleanItem(text: string): string {
  return text
    .replace(/^(todo|to do|need to|needs to|should|remind me to)\s*:?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
}

function inferDueAt(text: string): string {
  const lower = text.toLowerCase()
  const d = new Date()
  if (lower.includes("today")) return d.toISOString()
  if (lower.includes("tomorrow")) {
    d.setDate(d.getDate() + 1)
    return d.toISOString()
  }
  const days = lower.match(/\bin (\d+) days?\b/)
  if (days) {
    d.setDate(d.getDate() + Number(days[1]))
    return d.toISOString()
  }
  return ""
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))]
}
