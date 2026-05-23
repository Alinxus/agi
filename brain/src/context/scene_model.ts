import { createHash } from "crypto"
import { upsertPersistentEvent, type Json } from "../spine/db.js"
import type { ContextSignal, ContextSnapshot } from "./buffer.js"

export type SceneObjectKind =
  | "error"
  | "url"
  | "document"
  | "draft"
  | "terminal_task"
  | "media_timeline"
  | "control"
  | "audio_topic"
  | "meeting"
  | "notification"
  | "credential_prompt"
  | "code_symbol"
  | "window"

export interface SceneObject {
  id: string
  kind: SceneObjectKind
  label: string
  source: string
  firstSeen: number
  lastSeen: number
  seenCount: number
  confidence: number
  evidence: string[]
}

export interface SceneModel {
  activeApp: string
  windowTitle: string
  activeUrl: string
  screenResolution: string
  fusedText: string
  lastUpdated: number
  objects: SceneObject[]
}

const OBJECT_TTL_MS = 30 * 60_000
const MAX_OBJECTS = 80
const objects = new Map<string, SceneObject>()
let latestScene: SceneModel = {
  activeApp: "",
  windowTitle: "",
  activeUrl: "",
  screenResolution: "",
  fusedText: "",
  lastUpdated: 0,
  objects: [],
}

export function updateSceneModel(snapshot: ContextSnapshot, signal: ContextSignal): SceneModel {
  const now = signal.timestamp || Date.now()
  const fusedText = fuseText(snapshot)
  const candidates = extractSceneObjects(snapshot, signal, fusedText)

  for (const obj of candidates) {
    const existing = objects.get(obj.id)
    if (existing) {
      existing.lastSeen = now
      existing.seenCount += 1
      existing.confidence = Math.min(0.95, existing.confidence + 0.04)
      existing.evidence = [...new Set([...existing.evidence, ...obj.evidence])].slice(-6)
      existing.source = [...new Set(`${existing.source},${obj.source}`.split(","))].filter(Boolean).join(",")
    } else {
      objects.set(obj.id, obj)
    }
    persistSceneObject(objects.get(obj.id)!)
  }

  pruneObjects(now)
  latestScene = {
    activeApp: snapshot.focusedApp,
    windowTitle: snapshot.windowTitle,
    activeUrl: snapshot.activeUrl,
    screenResolution: snapshot.screenResolution,
    fusedText,
    lastUpdated: now,
    objects: [...objects.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, 20),
  }
  return latestScene
}

export function getSceneModel(): SceneModel {
  return {
    ...latestScene,
    objects: latestScene.objects.map((o) => ({ ...o, evidence: [...o.evidence] })),
  }
}

export function getSceneModelContext(): string {
  const scene = getSceneModel()
  if (!scene.lastUpdated) return ""
  const lines = [
    "[SceneModel]",
    scene.activeApp ? `App: ${scene.activeApp}` : "",
    scene.windowTitle ? `Window: ${scene.windowTitle}` : "",
    scene.activeUrl ? `URL: ${scene.activeUrl}` : "",
    scene.objects.length ? "Persistent objects:" : "",
    ...scene.objects.slice(0, 8).map((o) => {
      const ageMin = Math.max(0, Math.round((Date.now() - o.firstSeen) / 60_000))
      return `- ${o.kind}: ${o.label} (${o.seenCount} hits, ${ageMin} min, ${Math.round(o.confidence * 100)}%)`
    }),
  ].filter(Boolean)
  return lines.join("\n")
}

export function resetSceneModel(): void {
  objects.clear()
  latestScene = {
    activeApp: "",
    windowTitle: "",
    activeUrl: "",
    screenResolution: "",
    fusedText: "",
    lastUpdated: 0,
    objects: [],
  }
}

function fuseText(snapshot: ContextSnapshot): string {
  return [
    snapshot.focusedApp,
    snapshot.windowTitle,
    snapshot.activeUrl,
    snapshot.selectedText,
    snapshot.clipboard,
    snapshot.windowText,
    snapshot.screenOcrText,
    snapshot.accessibilityText,
    snapshot.audioTranscript,
    snapshot.openWindows.join("\n"),
  ].filter(Boolean).join("\n").slice(0, 12_000)
}

function extractSceneObjects(snapshot: ContextSnapshot, signal: ContextSignal, fusedText: string): SceneObject[] {
  const now = signal.timestamp || Date.now()
  const source = signal.source ?? signal.type
  const out: SceneObject[] = []

  if (snapshot.windowTitle) {
    out.push(object("window", snapshot.windowTitle, source, now, [snapshot.focusedApp, snapshot.activeUrl].filter(Boolean)))
  }

  if (snapshot.activeUrl) {
    out.push(object("url", normalizeUrl(snapshot.activeUrl), source, now, [snapshot.windowTitle].filter(Boolean)))
  }

  for (const line of interestingLines(fusedText)) {
    const kind = classifyLine(line)
    if (!kind) continue
    out.push(object(kind, normalizeLabel(line), source, now, evidenceForLine(snapshot, line)))
  }

  if (signal.type === "audio_transcript" && signal.value.trim()) {
    out.push(object("audio_topic", summarizeAudio(signal.value), source, now, [signal.value.slice(0, 240)]))
  }

  return out
}

function object(kind: SceneObjectKind, label: string, source: string, now: number, evidence: string[]): SceneObject {
  return {
    id: stableId(kind, label),
    kind,
    label,
    source,
    firstSeen: now,
    lastSeen: now,
    seenCount: 1,
    confidence: initialConfidence(kind, source),
    evidence: evidence.filter(Boolean).slice(-6),
  }
}

function classifyLine(line: string): SceneObjectKind | null {
  if (/\b(error|failed|exception|traceback|enoent|econnrefused|typeerror|referenceerror|syntaxerror|permission denied|missing)\b/i.test(line)) return "error"
  if (/^https?:\/\//i.test(line) || /\b[a-z0-9.-]+\.[a-z]{2,}\//i.test(line)) return "url"
  if (/\b(password|passcode|api key|secret|token|credential|2fa|mfa|sign in|login|authorize|permission requested)\b/i.test(line)) return "credential_prompt"
  if (/\b(meeting|zoom|teams|google meet|call|agenda|joined|waiting room|mute|camera|screen share)\b/i.test(line)) return "meeting"
  if (/\b(notification|reminder|alert|toast|invitation|missed call|new message)\b/i.test(line)) return "notification"
  if (/\b(function|class|interface|type|const|let|var|def|import|export|async|await|return)\b/i.test(line) && /[{}();:=]/.test(line)) return "code_symbol"
  if (/\b(draft|reply|subject:|from:|to:|send)\b/i.test(line)) return "draft"
  if (/\b(npm |pnpm |yarn |pytest|cargo |docker |terraform |aws |git )/i.test(line)) return "terminal_task"
  if (/\b(timeline|clip|clips|color page|grade|render|export|audio track|video track)\b/i.test(line)) return "media_timeline"
  if (/\b(button|checkbox|menu item|dialog|modal|input|textbox|selected)\b/i.test(line)) return "control"
  if (/\b(\.pdf|\.docx|\.md|\.ts|\.tsx|\.py|package\.json|dockerfile|lease|contract|statement|invoice)\b/i.test(line)) return "document"
  return null
}

function interestingLines(text: string): string[] {
  return [...new Set(text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 6 && l.length <= 260)
  )].slice(-80)
}

function evidenceForLine(snapshot: ContextSnapshot, line: string): string[] {
  return [
    snapshot.focusedApp,
    snapshot.windowTitle,
    snapshot.activeUrl,
    line,
  ].filter(Boolean).slice(-6)
}

function normalizeLabel(line: string): string {
  return line.replace(/\s+/g, " ").trim().slice(0, 180)
}

function normalizeUrl(url: string): string {
  try {
    const u = new URL(url)
    return `${u.hostname}${u.pathname}`.replace(/\/$/, "")
  } catch {
    return url.slice(0, 180)
  }
}

function summarizeAudio(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 160)
}

function stableId(kind: SceneObjectKind, label: string): string {
  const normalized = `${kind}:${label.toLowerCase().replace(/\d{2,}/g, "#").replace(/[^a-z0-9#:/._-]+/g, " ").trim()}`
  return `${kind}:${createHash("sha1").update(normalized).digest("hex").slice(0, 16)}`
}

function initialConfidence(kind: SceneObjectKind, source: string): number {
  let score = 0.45
  if (source.includes("window_text") || source.includes("accessibility")) score += 0.2
  if (source.includes("screen_ocr")) score += 0.12
  if (source.includes("audio")) score += 0.08
  if (kind === "error" || kind === "url") score += 0.1
  return Math.min(0.9, score)
}

function persistSceneObject(obj: SceneObject): void {
  if (process.env.MARROW_EVAL_NO_PERSIST === "1") return
    upsertPersistentEvent({
      key: obj.id,
      type: obj.kind === "error" ? "blocker" :
        obj.kind === "draft" ? "communication" :
        obj.kind === "media_timeline" ? "creative" :
        obj.kind === "meeting" ? "open_loop" :
        obj.kind === "credential_prompt" ? "security" :
        obj.kind === "url" && /login|password|token|credential|calend1y/i.test(obj.label) ? "security" :
        "artifact",
    description: obj.label,
    evidence: toJson({
      kind: obj.kind,
      source: obj.source,
      firstSeen: obj.firstSeen,
      lastSeen: obj.lastSeen,
      seenCount: obj.seenCount,
      confidence: obj.confidence,
      evidence: obj.evidence,
    }),
    status: "active",
  })
}

function pruneObjects(now: number): void {
  for (const [id, obj] of objects.entries()) {
    if (now - obj.lastSeen > OBJECT_TTL_MS) objects.delete(id)
  }
  if (objects.size <= MAX_OBJECTS) return
  const keep = [...objects.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_OBJECTS)
  objects.clear()
  for (const obj of keep) objects.set(obj.id, obj)
}

function toJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value ?? null)) as Json
}
