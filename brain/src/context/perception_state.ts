// PerceptionState: Marrow's self-model of what it can currently see,
// how well those signals agree, what changed, and what remains fuzzy.

import { deriveMomentState } from "./moment_state.js"
import { getSceneModel, type SceneObject } from "./scene_model.js"
import { getWorkingContext } from "./working_context.js"
import type { ContextSignal, ContextSnapshot } from "./buffer.js"

export type PerceptionMode = "blind" | "low_context" | "watching" | "understanding" | "blocked"
export type PresenceMode =
  | "idle"
  | "watching"
  | "understanding"
  | "thinking"
  | "working"
  | "waiting_for_approval"
  | "snoozed"
  | "learning"
  | "blocked"

export interface SourceCoverage {
  app: boolean
  window: boolean
  url: boolean
  windowText: boolean
  ocr: boolean
  accessibility: boolean
  audio: boolean
  selection: boolean
  clipboard: boolean
  openWindows: boolean
  shell: boolean
}

export interface PerceptionState {
  mode: PerceptionMode
  confidence: number
  coverage: SourceCoverage
  coverageScore: number
  understanding: string
  changed: string[]
  attentionTargets: string[]
  blindSpots: string[]
  persistentObjects: Array<Pick<SceneObject, "kind" | "label" | "seenCount" | "confidence">>
  suggestedUiMode: PresenceMode
  lastSignalType: ContextSignal["type"] | ""
  lastUpdated: number
}

let latest: PerceptionState = emptyState()
let lastFingerprint = ""

export function updatePerceptionState(snapshot: ContextSnapshot, signal: ContextSignal): PerceptionState {
  const now = signal.timestamp || Date.now()
  const scene = getSceneModel()
  const moment = deriveMomentState(snapshot, signal)
  const working = getWorkingContext()
  const coverage = sourceCoverage(snapshot)
  const coverageScore = scoreCoverage(coverage)
  const topObjects = scene.objects
    .sort((a, b) => b.confidence - a.confidence || b.seenCount - a.seenCount)
    .slice(0, 8)
  const changed = diffFingerprint(makeFingerprint(snapshot, topObjects))
  const blindSpots = inferBlindSpots(coverage, snapshot)
  const attentionTargets = inferAttentionTargets(moment, working, topObjects)
  const mode = inferMode({ coverageScore, blocker: moment.blocker, objects: topObjects.length, blindSpots })

  latest = {
    mode,
    confidence: confidenceFor(coverageScore, moment.confidence, topObjects, blindSpots),
    coverage,
    coverageScore,
    understanding: summarizeUnderstanding(moment, topObjects),
    changed,
    attentionTargets,
    blindSpots,
    persistentObjects: topObjects.map((o) => ({
      kind: o.kind,
      label: o.label,
      seenCount: o.seenCount,
      confidence: o.confidence,
    })),
    suggestedUiMode: mode === "blocked" ? "blocked" : mode === "understanding" ? "understanding" : mode === "watching" ? "watching" : "idle",
    lastSignalType: signal.type,
    lastUpdated: now,
  }
  return getPerceptionState()
}

export function getPerceptionState(): PerceptionState {
  return {
    ...latest,
    coverage: { ...latest.coverage },
    changed: [...latest.changed],
    attentionTargets: [...latest.attentionTargets],
    blindSpots: [...latest.blindSpots],
    persistentObjects: latest.persistentObjects.map((o) => ({ ...o })),
  }
}

export function getPerceptionContextPrompt(): string {
  const state = getPerceptionState()
  if (!state.lastUpdated) return ""
  const lines = [
    "[PerceptionState]",
    `Mode: ${state.mode}`,
    `Confidence: ${Math.round(state.confidence * 100)}%`,
    `Understanding: ${state.understanding}`,
    state.changed.length ? `Changed: ${state.changed.join("; ")}` : "",
    state.attentionTargets.length ? `Attention: ${state.attentionTargets.join("; ")}` : "",
    state.blindSpots.length ? `Blind spots: ${state.blindSpots.join("; ")}` : "",
    `Sources: ${formatCoverage(state.coverage)} (${Math.round(state.coverageScore * 100)}%)`,
    state.persistentObjects.length ? "Persistent objects:" : "",
    ...state.persistentObjects.slice(0, 6).map((o) => `- ${o.kind}: ${o.label} (${o.seenCount} hits, ${Math.round(o.confidence * 100)}%)`),
  ].filter(Boolean)
  return lines.join("\n")
}

export function resetPerceptionState(): void {
  latest = emptyState()
  lastFingerprint = ""
}

function sourceCoverage(snapshot: ContextSnapshot): SourceCoverage {
  return {
    app: !!snapshot.focusedApp && isFresh(snapshot, "app_focus", 20 * 60_000),
    window: !!snapshot.windowTitle && isFresh(snapshot, "window_title", 20 * 60_000),
    url: !!snapshot.activeUrl && isFresh(snapshot, "active_url", 20 * 60_000),
    windowText: !!snapshot.windowText && isFresh(snapshot, "window_text", 3 * 60_000),
    ocr: !!snapshot.screenOcrText && isFresh(snapshot, "screen_ocr", 3 * 60_000),
    accessibility: !!snapshot.accessibilityText && isFresh(snapshot, "accessibility_tree", 3 * 60_000),
    audio: !!snapshot.audioTranscript && isFresh(snapshot, "audio_transcript", 5 * 60_000),
    selection: !!snapshot.selectedText && isFresh(snapshot, "selected_text", 10 * 60_000),
    clipboard: !!snapshot.clipboard && isFresh(snapshot, "clipboard", 15 * 60_000),
    openWindows: snapshot.openWindows.length > 0 && isFresh(snapshot, "open_windows", 20 * 60_000),
    shell: (!!snapshot.shellPlatform && isFresh(snapshot, "shell_platform", 24 * 60 * 60_000)) ||
      (snapshot.shellCapabilities.length > 0 && isFresh(snapshot, "shell_capabilities", 24 * 60 * 60_000)),
  }
}

function scoreCoverage(coverage: SourceCoverage): number {
  const weights: Record<keyof SourceCoverage, number> = {
    app: 0.12,
    window: 0.12,
    url: 0.08,
    windowText: 0.18,
    ocr: 0.14,
    accessibility: 0.14,
    audio: 0.08,
    selection: 0.05,
    clipboard: 0.04,
    openWindows: 0.05,
    shell: 0.04,
  }
  return Object.entries(weights).reduce((sum, [key, weight]) => sum + (coverage[key as keyof SourceCoverage] ? weight : 0), 0)
}

function diffFingerprint(fingerprint: string): string[] {
  if (!lastFingerprint) {
    lastFingerprint = fingerprint
    return ["initial scene"]
  }
  if (fingerprint === lastFingerprint) return []
  const before = new Set(lastFingerprint.split("|").filter(Boolean))
  const after = new Set(fingerprint.split("|").filter(Boolean))
  lastFingerprint = fingerprint
  return [...after].filter((part) => !before.has(part)).slice(0, 5)
}

function makeFingerprint(snapshot: ContextSnapshot, objects: SceneObject[]): string {
  return [
    `app:${snapshot.focusedApp}`,
    `window:${snapshot.windowTitle}`,
    `url:${snapshot.activeUrl}`,
    ...objects.slice(0, 5).map((o) => `${o.kind}:${o.label}`),
  ].filter(Boolean).join("|").toLowerCase()
}

function inferBlindSpots(coverage: SourceCoverage, snapshot: ContextSnapshot): string[] {
  const out: string[] = []
  if (!coverage.windowText && !coverage.ocr && !coverage.accessibility) out.push("no visible text source")
  if (!coverage.accessibility) out.push("no accessibility tree")
  if (!coverage.ocr) out.push("no OCR frame")
  if (hasStaleVisualText(snapshot)) out.push("visible text is stale")
  if (visualSourcesDisagree(snapshot)) out.push("visible text sources disagree")
  if (/zoom|teams|meet|call/i.test(`${snapshot.focusedApp} ${snapshot.windowTitle}`) && !coverage.audio) out.push("meeting visible but no transcript")
  if (!coverage.openWindows) out.push("no open-window inventory")
  if (!coverage.shell) out.push("no shell capability report")
  return out.slice(0, 5)
}

function inferAttentionTargets(
  moment: ReturnType<typeof deriveMomentState>,
  working: ReturnType<typeof getWorkingContext>,
  objects: SceneObject[]
): string[] {
  const out = [
    moment.blocker ? `blocker: ${moment.blocker}` : "",
    working.deadlines[0] ? `deadline: ${working.deadlines[0].label}` : "",
    working.openLoops[0] ? `open loop: ${working.openLoops[0].label}` : "",
    ...objects.filter((o) => ["error", "credential_prompt", "draft", "meeting"].includes(o.kind)).slice(0, 3).map((o) => `${o.kind}: ${o.label}`),
  ].filter(Boolean)
  return [...new Set(out)].slice(0, 6)
}

function inferMode(input: { coverageScore: number; blocker: string; objects: number; blindSpots: string[] }): PerceptionMode {
  if (input.coverageScore < 0.2) return "blind"
  if (input.blocker) return "blocked"
  if (input.coverageScore < 0.45 || input.blindSpots.includes("no visible text source")) return "low_context"
  if (input.objects >= 3 && input.coverageScore >= 0.55) return "understanding"
  return "watching"
}

function confidenceFor(coverageScore: number, momentConfidence: number, objects: SceneObject[], blindSpots: string[]): number {
  const persistence = Math.min(0.18, objects.filter((o) => o.seenCount > 1).length * 0.04)
  const penalty = Math.min(0.2, blindSpots.length * 0.04)
  return clamp(coverageScore * 0.45 + momentConfidence * 0.45 + persistence - penalty)
}

function summarizeUnderstanding(moment: ReturnType<typeof deriveMomentState>, objects: SceneObject[]): string {
  const parts = [
    moment.currentTask || "using the computer",
    moment.inferredGoal ? `goal: ${moment.inferredGoal}` : "",
    moment.visibleArtifact ? `artifact: ${moment.visibleArtifact}` : "",
    objects[0] ? `top object: ${objects[0].kind} ${objects[0].label}` : "",
  ].filter(Boolean)
  return parts.join("; ").slice(0, 320)
}

function formatCoverage(coverage: SourceCoverage): string {
  return Object.entries(coverage)
    .filter(([, on]) => on)
    .map(([key]) => key)
    .join(", ") || "none"
}

function clamp(n: number): number {
  return Math.max(0, Math.min(0.98, n))
}

function isFresh(snapshot: ContextSnapshot, type: ContextSignal["type"], maxAgeMs: number): boolean {
  const matching = snapshot.recentSignals.filter((signal) => signal.type === type)
  if (matching.length === 0) return true
  const last = matching.reduce((latest, signal) => Math.max(latest, signal.timestamp || 0), 0)
  return Date.now() - last <= maxAgeMs
}

function hasStaleVisualText(snapshot: ContextSnapshot): boolean {
  const visualTypes: ContextSignal["type"][] = ["window_text", "screen_ocr", "accessibility_tree"]
  return visualTypes.some((type) => {
    const hasValue =
      type === "window_text" ? !!snapshot.windowText :
      type === "screen_ocr" ? !!snapshot.screenOcrText :
      !!snapshot.accessibilityText
    return hasValue && !isFresh(snapshot, type, 3 * 60_000)
  })
}

function visualSourcesDisagree(snapshot: ContextSnapshot): boolean {
  const sources = [snapshot.windowText, snapshot.screenOcrText, snapshot.accessibilityText]
    .map(tokenSet)
    .filter((set) => set.size >= 8)
  if (sources.length < 2) return false
  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      if (jaccard(sources[i]!, sources[j]!) < 0.12) return true
    }
  }
  return false
}

function tokenSet(text: string): Set<string> {
  return new Set(text.toLowerCase()
    .replace(/[^a-z0-9\s._-]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 3)
    .slice(0, 300))
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let overlap = 0
  for (const token of a) if (b.has(token)) overlap++
  return overlap / Math.max(1, a.size + b.size - overlap)
}

function emptyState(): PerceptionState {
  return {
    mode: "blind",
    confidence: 0,
    coverage: {
      app: false,
      window: false,
      url: false,
      windowText: false,
      ocr: false,
      accessibility: false,
      audio: false,
      selection: false,
      clipboard: false,
      openWindows: false,
      shell: false,
    },
    coverageScore: 0,
    understanding: "",
    changed: [],
    attentionTargets: [],
    blindSpots: [],
    persistentObjects: [],
    suggestedUiMode: "idle",
    lastSignalType: "",
    lastUpdated: 0,
  }
}
