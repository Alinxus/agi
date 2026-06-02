// Rolling context window — shells write signals here, brain reads them.
// This is what gives Marrow awareness of what the user is doing right now.

import { persistAppSignal } from "../brain/temporal_patterns.js"
import { notifySnapshot } from "./reactor.js"
import { recordSignal as recordSignalForAwareness } from "./session_awareness.js"
import { updateMomentState } from "./moment_state.js"
import { updateSceneModel, getSceneModelContext } from "./scene_model.js"
import { updateWorkingContext } from "./working_context.js"
import { updatePerceptionState, getPerceptionContextPrompt } from "./perception_state.js"
import { recordScreenActivity } from "../spine/db.js"

export interface ContextSignal {
  type:
    | "app_focus"
    | "window_title"
    | "selected_text"
    | "clipboard"
    | "active_url"
    | "terminal_output"
    | "active_file"
    | "file_opened"
    | "screen_frame"
    | "screen_ocr"
    | "accessibility_tree"
    | "audio_transcript"
    | "user_idle"
    | "user_active"
    | "shell_platform"      // "macos", "windows", "linux"
    | "shell_capabilities"  // JSON object or newline list of shell-native capabilities
    | "ui_surface"          // current native UI surface: dot, menu_bar_island, overlay, etc.
    | "open_windows"      // list of visible windows (JSON array of strings)
    | "screen_resolution" // "WxH" e.g. "2560x1440"
    | "window_text"       // full visible text of the focused window (UIAutomation)
  value: string
  timestamp: number
  source?: string | undefined
}

export interface ContextSnapshot {
  focusedApp: string
  windowTitle: string
  selectedText: string
  clipboard: string
  activeUrl: string
  activeFile?: string
  openWindows: string[]
  screenResolution: string
  windowText: string
  screenOcrText: string
  accessibilityText: string
  audioTranscript: string
  shellPlatform: string
  shellCapabilities: string[]
  uiSurface: string
  recentSignals: ContextSignal[]
  idleSince: number | null
  lastActive: number
}

export interface ContextFormatOptions {
  detail?: "light" | "full"
}

const BUFFER_SIZE = 200
const signals: ContextSignal[] = []
let lastScreenActivityWrite = 0
let lastScreenActivityKey = ""
let snapshot: ContextSnapshot = {
  focusedApp: "",
  windowTitle: "",
  selectedText: "",
  clipboard: "",
  activeUrl: "",
  activeFile: "",
  openWindows: [],
  screenResolution: "",
  windowText: "",
  screenOcrText: "",
  accessibilityText: "",
  audioTranscript: "",
  shellPlatform: "",
  shellCapabilities: [],
  uiSurface: "",
  recentSignals: [],
  idleSince: null,
  lastActive: Date.now(),
}
const signalTimes = new Map<ContextSignal["type"], number>()

export function pushSignal(signal: ContextSignal): void {
  signals.push(signal)
  if (signals.length > BUFFER_SIZE) signals.shift()
  signalTimes.set(signal.type, signal.timestamp)

  switch (signal.type) {
    case "app_focus":
      snapshot.focusedApp = signal.value
      snapshot.lastActive = signal.timestamp
      snapshot.idleSince = null
      persistAppSignal(signal.value, signal.timestamp)
      break
    case "window_title":
      snapshot.windowTitle = signal.value
      break
    case "selected_text":
      snapshot.selectedText = signal.value
      break
    case "clipboard":
      snapshot.clipboard = signal.value
      break
    case "active_url":
      snapshot.activeUrl = signal.value
      break
    case "active_file":
      snapshot.activeFile = signal.value
      break
    case "open_windows":
      try {
        snapshot.openWindows = JSON.parse(signal.value) as string[]
      } catch {
        snapshot.openWindows = [signal.value]
      }
      break
    case "screen_resolution":
      snapshot.screenResolution = signal.value
      break
    case "window_text":
      snapshot.windowText = signal.value
      break
    case "screen_ocr":
      snapshot.screenOcrText = signal.value
      break
    case "accessibility_tree":
      snapshot.accessibilityText = signal.value
      break
    case "audio_transcript":
      snapshot.audioTranscript = [snapshot.audioTranscript, signal.value].filter(Boolean).join("\n").slice(-4000)
      break
    case "shell_platform":
      snapshot.shellPlatform = signal.value
      break
    case "shell_capabilities":
      snapshot.shellCapabilities = parseCapabilities(signal.value)
      break
    case "ui_surface":
      snapshot.uiSurface = signal.value
      break
    case "user_idle":
      snapshot.idleSince = signal.timestamp
      break
    case "user_active":
      snapshot.idleSince = null
      snapshot.lastActive = signal.timestamp
      break
  }

  snapshot.recentSignals = signals.slice(-20)
  recordSignalForAwareness(signal)
  updateSceneModel(snapshot, signal)
  updateMomentState(snapshot, signal)
  updateWorkingContext(snapshot, signal)
  updatePerceptionState(snapshot, signal)
  maybeRecordScreenActivity(snapshot, signal)
  notifySnapshot(snapshot)
}

export function getSnapshot(): ContextSnapshot {
  return { ...snapshot }
}

export function getActiveApp(): string {
  return snapshot.focusedApp
}

export function getRecentSignals(n = 20): ContextSignal[] {
  return signals.slice(-n)
}

export function formatContextForPrompt(options: ContextFormatOptions = {}): string {
  const s = snapshot
  const lines: string[] = []
  const full = (options.detail ?? "full") === "full"

  // Primary context — always show if available
  if (s.focusedApp) lines.push(`Active app: ${s.focusedApp}${ageSuffix("app_focus")}`)
  if (s.windowTitle && s.windowTitle !== s.focusedApp) lines.push(`Window: ${s.windowTitle}${ageSuffix("window_title")}`)
  if (s.activeUrl) lines.push(`URL: ${s.activeUrl}${ageSuffix("active_url")}`)
  if (s.activeFile) lines.push(`Active file: ${s.activeFile}${ageSuffix("active_file")}`)
  if (s.screenResolution) lines.push(`Screen: ${s.screenResolution}`)
  if (s.shellPlatform) lines.push(`Shell platform: ${s.shellPlatform}`)
  if (s.uiSurface) lines.push(`Shell UI: ${s.uiSurface}`)
  if (s.shellCapabilities.length > 0) {
    lines.push(`Shell capabilities: ${s.shellCapabilities.slice(0, 14).join(", ")}`)
  }

  // User content — only show if non-empty and distinct
  if (s.selectedText && isSignalFresh("selected_text", 10 * 60_000)) {
    lines.push(`Selected text${ageSuffix("selected_text")}: "${s.selectedText.slice(0, 400)}"`)
  }
  if (s.clipboard && s.clipboard !== s.selectedText && s.clipboard.trim() && isSignalFresh("clipboard", 15 * 60_000)) {
    lines.push(`Clipboard${ageSuffix("clipboard")}: "${s.clipboard.slice(0, 200)}"`)
  }

  if (!full) {
    return lines.length > 0
      ? `[Ambient context - subordinate to the user's message]\n${lines.join("\n")}`
      : ""
  }

  // Window text — what's visible on screen right now
  if (s.windowText && isSignalFresh("window_text", 3 * 60_000)) {
    lines.push(`Window text (visible content)${ageSuffix("window_text")}:\n${s.windowText.slice(0, 2000)}`)
  } else if (s.windowText) {
    lines.push(`Window text: stale; refresh screen/accessibility before relying on it`)
  }
  if (s.screenOcrText && s.screenOcrText !== s.windowText && isSignalFresh("screen_ocr", 3 * 60_000)) {
    lines.push(`OCR text${ageSuffix("screen_ocr")}:\n${s.screenOcrText.slice(0, 1200)}`)
  } else if (s.screenOcrText && s.screenOcrText !== s.windowText) {
    lines.push(`OCR text: stale; take a fresh screenshot before relying on it`)
  }
  if (s.accessibilityText && s.accessibilityText !== s.windowText && isSignalFresh("accessibility_tree", 3 * 60_000)) {
    lines.push(`Accessibility text${ageSuffix("accessibility_tree")}:\n${s.accessibilityText.slice(0, 1200)}`)
  } else if (s.accessibilityText && s.accessibilityText !== s.windowText) {
    lines.push(`Accessibility text: stale; refresh before relying on it`)
  }
  if (s.audioTranscript && isSignalFresh("audio_transcript", 5 * 60_000)) {
    lines.push(`Recent audio transcript${ageSuffix("audio_transcript")}:\n${s.audioTranscript.slice(-1200)}`)
  }

  const scene = getSceneModelContext()
  if (scene) lines.push(scene)
  const perception = getPerceptionContextPrompt()
  if (perception) lines.push(perception)

  // Open windows — show last 5 distinct app names
  if (s.openWindows.length > 0) {
    const wins = s.openWindows.slice(0, 8).join(", ")
    lines.push(`Open windows: ${wins}`)
  }

  // Idle state
  if (s.idleSince) {
    const idleMin = Math.round((Date.now() - s.idleSince) / 60000)
    if (idleMin >= 1) lines.push(`User idle: ${idleMin} minute(s)`)
  }

  return lines.length > 0
    ? `[Ambient context - subordinate to the user's latest message; use only when directly relevant]\n${lines.join("\n")}`
    : ""
}

function ageSuffix(type: ContextSignal["type"]): string {
  const ts = signalTimes.get(type)
  if (!ts) return ""
  const ageMs = Date.now() - ts
  if (ageMs < 0 || ageMs < 15_000) return ""
  const ageSec = Math.round(ageMs / 1000)
  if (ageSec < 90) return ` (${ageSec}s old)`
  const ageMin = Math.round(ageSec / 60)
  if (ageMin < 90) return ` (${ageMin}m old)`
  const ageHr = Math.round(ageMin / 60)
  return ` (${ageHr}h old)`
}

function isSignalFresh(type: ContextSignal["type"], maxAgeMs: number): boolean {
  const ts = signalTimes.get(type)
  if (!ts) return true
  return Date.now() - ts <= maxAgeMs
}

function parseCapabilities(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean)
    if (parsed && typeof parsed === "object") {
      return Object.entries(parsed as Record<string, unknown>)
        .filter(([, enabled]) => Boolean(enabled))
        .map(([key]) => key)
    }
  } catch {}
  return value.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)
}

function maybeRecordScreenActivity(s: ContextSnapshot, signal: ContextSignal): void {
  if (process.env.MARROW_EVAL_NO_PERSIST === "1") return
  if (!["app_focus", "window_title", "active_url", "window_text", "screen_ocr", "accessibility_tree"].includes(signal.type)) return
  const now = Date.now()
  const key = `${s.focusedApp}|${s.windowTitle}|${s.activeUrl}|${(s.screenOcrText || s.windowText || s.accessibilityText).slice(0, 160)}`
  if (key === lastScreenActivityKey && now - lastScreenActivityWrite < 60_000) return
  if (now - lastScreenActivityWrite < 5_000) return
  lastScreenActivityKey = key
  lastScreenActivityWrite = now
  recordScreenActivity({
    appName: s.focusedApp,
    windowTitle: s.windowTitle,
    activeUrl: s.activeUrl,
    ocrText: s.screenOcrText || s.windowText || s.accessibilityText,
    source: signal.source ?? signal.type,
  })
}
