import { deriveMomentState } from "./moment_state.js"
import { getSceneModel } from "./scene_model.js"
import { derivePersonalState, type PersonalState } from "../personal/state.js"
import { upsertPersistentEvent, type Json, type MomentStateRecord } from "../spine/db.js"
import type { ContextSignal, ContextSnapshot } from "./buffer.js"

type ContextItemKind = "goal" | "blocker" | "open_loop" | "deadline" | "reminder" | "person" | "tone"
type EmotionalTone = "neutral" | "strained" | "urgent" | "heated"

export interface WorkingContextItem {
  id: string
  kind: ContextItemKind
  label: string
  status: "active" | "resolved" | "stale"
  firstSeen: number
  lastSeen: number
  evidence: string[]
  confidence: number
}

export interface WorkingContext {
  currentTask: string
  inferredGoal: string
  activeApp: string
  artifact: string
  urgency: MomentStateRecord["urgency"]
  emotionalTone: EmotionalTone
  activeGoals: WorkingContextItem[]
  blockers: WorkingContextItem[]
  openLoops: WorkingContextItem[]
  deadlines: WorkingContextItem[]
  reminders: WorkingContextItem[]
  people: WorkingContextItem[]
  sceneObjects: number
  personalTopNeed: string
  lastUpdated: number
}

const ITEM_TTL_MS = 90 * 60_000
const MAX_ITEMS_PER_KIND = 8
const items = new Map<string, WorkingContextItem>()
let latest: WorkingContext = emptyContext()

export function updateWorkingContext(snapshot: ContextSnapshot, signal: ContextSignal): WorkingContext {
  const moment = deriveMomentState(snapshot, signal)
  const personal = derivePersonalState(snapshot, moment)
  const now = signal.timestamp || Date.now()

  upsert("goal", moment.inferredGoal, now, evidence(snapshot, moment), moment.confidence)
  for (const goal of extractExplicitGoals(snapshot, signal)) {
    upsert("goal", goal, now, evidence(snapshot, moment), 0.76)
  }
  if (moment.blocker) upsert("blocker", moment.blocker, now, evidence(snapshot, moment), Math.max(0.7, moment.confidence))
  for (const loop of moment.openLoops) upsert("open_loop", loop, now, evidence(snapshot, moment), 0.68)
  for (const person of moment.people) upsert("person", person, now, evidence(snapshot, moment), 0.55)

  for (const deadline of extractDeadlines(snapshot, signal)) {
    upsert("deadline", deadline, now, evidence(snapshot, moment), 0.7)
  }
  for (const reminder of extractReminders(snapshot, signal)) {
    upsert("reminder", reminder, now, evidence(snapshot, moment), 0.72)
  }

  const tone = inferWorkingTone(snapshot, moment, personal)
  if (tone !== "neutral") upsert("tone", tone, now, evidence(snapshot, moment), tone === "heated" ? 0.82 : 0.68)

  prune(now)
  latest = buildContext(snapshot, moment, personal, tone, now)
  persistWorkingContext(latest)
  return latest
}

export function getWorkingContext(): WorkingContext {
  return {
    ...latest,
    activeGoals: cloneItems(latest.activeGoals),
    blockers: cloneItems(latest.blockers),
    openLoops: cloneItems(latest.openLoops),
    deadlines: cloneItems(latest.deadlines),
    reminders: cloneItems(latest.reminders),
    people: cloneItems(latest.people),
  }
}

export function getWorkingContextPrompt(): string {
  const ctx = getWorkingContext()
  if (!ctx.lastUpdated) return ""
  const lines = [
    "[WorkingContext]",
    `Task: ${ctx.currentTask}`,
    `Goal: ${ctx.inferredGoal}`,
    ctx.activeApp ? `App: ${ctx.activeApp}` : "",
    ctx.artifact ? `Artifact: ${ctx.artifact}` : "",
    `Urgency: ${ctx.urgency}`,
    `Emotional tone: ${ctx.emotionalTone}`,
    ctx.personalTopNeed ? `Personal need: ${ctx.personalTopNeed}` : "",
    formatItems("Active goals", ctx.activeGoals),
    formatItems("Blockers", ctx.blockers),
    formatItems("Open loops", ctx.openLoops),
    formatItems("Deadlines", ctx.deadlines),
    formatItems("Reminders", ctx.reminders),
    formatItems("People", ctx.people),
    ctx.sceneObjects > 0 ? `Scene objects tracked: ${ctx.sceneObjects}` : "",
  ].filter(Boolean)
  return lines.join("\n")
}

export function resetWorkingContext(): void {
  items.clear()
  latest = emptyContext()
}

function buildContext(
  snapshot: ContextSnapshot,
  moment: MomentStateRecord,
  personal: PersonalState,
  tone: EmotionalTone,
  now: number
): WorkingContext {
  const active = (kind: ContextItemKind) => [...items.values()]
    .filter((item) => item.kind === kind && item.status === "active")
    .sort((a, b) => b.lastSeen - a.lastSeen || b.confidence - a.confidence)
    .slice(0, MAX_ITEMS_PER_KIND)

  return {
    currentTask: moment.currentTask,
    inferredGoal: moment.inferredGoal,
    activeApp: moment.activeApp,
    artifact: moment.visibleArtifact,
    urgency: moment.urgency,
    emotionalTone: tone,
    activeGoals: active("goal"),
    blockers: active("blocker"),
    openLoops: active("open_loop"),
    deadlines: active("deadline"),
    reminders: active("reminder"),
    people: active("person"),
    sceneObjects: getSceneModel().objects.length,
    personalTopNeed: personal.topNeed?.label ?? "",
    lastUpdated: now,
  }
}

function upsert(kind: ContextItemKind, rawLabel: string, now: number, ev: string[], confidence: number): void {
  const label = rawLabel.trim().replace(/\s+/g, " ").slice(0, 220)
  if (!label) return
  const id = `${kind}:${label.toLowerCase().replace(/\d{2,}/g, "#")}`
  const existing = items.get(id)
  if (existing) {
    existing.lastSeen = now
    existing.status = "active"
    existing.confidence = Math.min(0.95, Math.max(existing.confidence, confidence) + 0.02)
    existing.evidence = [...new Set([...existing.evidence, ...ev])].slice(-6)
  } else {
    items.set(id, {
      id,
      kind,
      label,
      status: "active",
      firstSeen: now,
      lastSeen: now,
      evidence: ev.slice(-6),
      confidence,
    })
  }
}

function prune(now: number): void {
  for (const item of items.values()) {
    if (now - item.lastSeen > ITEM_TTL_MS) item.status = "stale"
  }
  for (const kind of ["goal", "blocker", "open_loop", "deadline", "reminder", "person", "tone"] as ContextItemKind[]) {
    const sameKind = [...items.values()]
      .filter((item) => item.kind === kind)
      .sort((a, b) => b.lastSeen - a.lastSeen)
    for (const item of sameKind.slice(MAX_ITEMS_PER_KIND * 2)) items.delete(item.id)
  }
}

function extractDeadlines(snapshot: ContextSnapshot, signal: ContextSignal): string[] {
  const text = fused(snapshot, signal)
  const matches = text.match(/\b(today|tomorrow|tonight|next week|due [^.\n,;]{0,60}|deadline [^.\n,;]{0,60}|meeting (?:in|at) [^.\n,;]{0,40}|by [^.\n,;]{1,60})\b/gi) ?? []
  return [...new Set(matches.map((m) => m.trim()))].slice(0, 5)
}

function extractExplicitGoals(snapshot: ContextSnapshot, signal: ContextSignal): string[] {
  const text = fused(snapshot, signal)
  const matches = text.match(/\b(?:goal|trying to|working on|need to|objective)\s*[:\-]?\s*[^.\n;]{8,140}/gi) ?? []
  return [...new Set(matches.map((m) => m.replace(/^(goal|trying to|working on|need to|objective)\s*[:\-]?\s*/i, "").trim()))].slice(0, 5)
}

function extractReminders(snapshot: ContextSnapshot, signal: ContextSignal): string[] {
  const text = fused(snapshot, signal)
  const matches = text.match(/\b(?:remember|don't forget|todo|follow up|circle back|remind me)\b[^.\n;]{0,100}/gi) ?? []
  return [...new Set(matches.map((m) => m.trim()))].slice(0, 5)
}

function inferWorkingTone(snapshot: ContextSnapshot, moment: MomentStateRecord, personal: PersonalState): EmotionalTone {
  if (personal.inferredTone === "heated") return "heated"
  if (personal.inferredTone === "urgent" || moment.urgency === "high") return "urgent"
  const text = fused(snapshot).toLowerCase()
  if (personal.inferredTone === "strained" || /\b(stuck|frustrated|tired|exhausted|overwhelmed|blocked)\b/.test(text) || moment.blocker) return "strained"
  return "neutral"
}

function evidence(snapshot: ContextSnapshot, moment: MomentStateRecord): string[] {
  return [
    snapshot.focusedApp,
    snapshot.windowTitle,
    snapshot.activeUrl,
    moment.visibleArtifact,
    moment.source,
  ].filter(Boolean).slice(-6)
}

function fused(snapshot: ContextSnapshot, signal?: ContextSignal): string {
  return [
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
}

function formatItems(title: string, values: WorkingContextItem[]): string {
  if (values.length === 0) return ""
  return `${title}:\n${values.slice(0, 5).map((item) => `- ${item.label} (${Math.round(item.confidence * 100)}%)`).join("\n")}`
}

function cloneItems(values: WorkingContextItem[]): WorkingContextItem[] {
  return values.map((item) => ({ ...item, evidence: [...item.evidence] }))
}

function persistWorkingContext(ctx: WorkingContext): void {
  if (process.env.MARROW_EVAL_NO_PERSIST === "1") return
  const record = (kind: "blocker" | "open_loop" | "system", label: string, evidenceJson: Json) => {
    upsertPersistentEvent({
      key: `working_context:${kind}:${label}`.slice(0, 260),
      type: kind,
      description: label,
      evidence: evidenceJson,
      status: "active",
    })
  }
  for (const blocker of ctx.blockers.slice(0, 3)) record("blocker", blocker.label, toJson(blocker))
  for (const loop of [...ctx.openLoops, ...ctx.deadlines, ...ctx.reminders].slice(0, 5)) record("open_loop", loop.label, toJson(loop))
  if (ctx.emotionalTone !== "neutral") record("system", `emotional tone: ${ctx.emotionalTone}`, toJson({ tone: ctx.emotionalTone, task: ctx.currentTask }))
}

function emptyContext(): WorkingContext {
  return {
    currentTask: "",
    inferredGoal: "",
    activeApp: "",
    artifact: "",
    urgency: "low",
    emotionalTone: "neutral",
    activeGoals: [],
    blockers: [],
    openLoops: [],
    deadlines: [],
    reminders: [],
    people: [],
    sceneObjects: 0,
    personalTopNeed: "",
    lastUpdated: 0,
  }
}

function toJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value ?? null)) as Json
}
