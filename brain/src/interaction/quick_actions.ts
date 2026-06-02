import { homedir } from "os"
import { join } from "path"

export interface QuickAction {
  toolName: string
  input: Record<string, unknown>
  doneText: string
}

const APP_ALIASES: Record<string, string> = {
  chrome: "Google Chrome",
  google: "Google Chrome",
  browser: "Google Chrome",
  edge: "Microsoft Edge",
  vscode: "Visual Studio Code",
  "vs code": "Visual Studio Code",
  code: "Visual Studio Code",
  terminal: "Terminal",
  powershell: "PowerShell",
  spotify: "Spotify",
  slack: "Slack",
  discord: "Discord",
  notion: "Notion",
  obsidian: "Obsidian",
  cursor: "Cursor",
  word: "Microsoft Word",
  excel: "Microsoft Excel",
  powerpoint: "Microsoft PowerPoint",
}

export function parseQuickAction(text: string): QuickAction | null {
  const cleaned = text.trim()
  const lower = cleaned.toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/g, "").trim()
  if (!lower) return null

  const url = parseUrl(cleaned)
  if (url) {
    return { toolName: "open_url", input: { url }, doneText: `Opened ${url}.` }
  }

  const folder = parseKnownFolder(lower)
  if (folder) {
    return { toolName: "show_desktop_file", input: { path: folder.path }, doneText: `Opened ${folder.label}.` }
  }

  const openApp = lower.match(/^(?:open|launch|start)\s+(.{2,50})$/)
  if (openApp?.[1] && !looksLikeDangerousAppTarget(openApp[1])) {
    const appName = normalizeAppName(openApp[1])
    return { toolName: "app_launch_verified", input: { appName }, doneText: `Opened ${appName}.` }
  }

  const focusApp = lower.match(/^(?:switch to|focus|bring up|go to)\s+(.{2,50})$/)
  if (focusApp?.[1] && !looksLikeDangerousAppTarget(focusApp[1])) {
    const appName = normalizeAppName(focusApp[1])
    return { toolName: "app_focus_by_name_verified", input: { appName }, doneText: `Focused ${appName}.` }
  }

  const volume = lower.match(/^(?:set )?(?:system )?volume(?: to)?\s+(\d{1,3})\s*%?$/)
  if (volume?.[1]) {
    const level = Math.max(0, Math.min(100, Number(volume[1])))
    return { toolName: "set_volume", input: { level }, doneText: `Volume set to ${level}%.` }
  }

  if (/^(?:what'?s|what is|get|show|check)\s+(?:the\s+)?(?:volume|system volume)$/.test(lower)) {
    return { toolName: "get_volume", input: {}, doneText: "Checked volume." }
  }

  if (/^(?:mute|mute volume|volume off)$/.test(lower)) {
    return { toolName: "set_volume", input: { level: 0 }, doneText: "Volume muted." }
  }

  const copy = cleaned.match(/^(?:copy|put)\s+([\s\S]{1,500})\s+(?:to|on|in)\s+(?:the\s+)?clipboard$/i)
  if (copy?.[1]) {
    return { toolName: "set_clipboard", input: { text: copy[1].trim() }, doneText: "Copied to clipboard." }
  }

  if (/^(?:read|show|get|what'?s on|what is on)\s+(?:the\s+)?clipboard$/.test(lower)) {
    return { toolName: "get_clipboard", input: {}, doneText: "Read clipboard." }
  }

  const silence = lower.match(/^(?:be quiet|go quiet|mute yourself|mute marrow|stop talking|silence)(?: for)?\s*(\d+)?\s*(seconds?|secs?|minutes?|mins?)?$/)
  if (silence) {
    const n = silence[1] ? Number(silence[1]) : 300
    const unit = silence[2] ?? "seconds"
    const duration = /min/.test(unit) ? n * 60 : n
    return { toolName: "set_silence", input: { duration_sec: duration }, doneText: duration > 0 ? "Voice muted." : "Voice unmuted." }
  }

  const snooze = lower.match(/^(?:snooze|leave me alone|don'?t bother me)(?: for)?\s*(\d+)?\s*(seconds?|secs?|minutes?|mins?)?$/)
  if (snooze) {
    const n = snooze[1] ? Number(snooze[1]) : 900
    const unit = snooze[2] ?? "seconds"
    const duration = /min/.test(unit) ? n * 60 : n
    return { toolName: "snooze", input: { duration_sec: duration }, doneText: "Proactivity snoozed." }
  }

  if (/^(?:listen to everything|attention all|always listen)$/.test(lower)) {
    return { toolName: "set_attention_filter", input: { mode: "all" }, doneText: "Listening broadly." }
  }

  if (/^(?:only respond to marrow|attention directed|wake word only)$/.test(lower)) {
    return { toolName: "set_attention_filter", input: { mode: "directed" }, doneText: "Wake-word mode on." }
  }

  if (/^(?:mute listening|stop listening|attention mute)$/.test(lower)) {
    return { toolName: "set_attention_filter", input: { mode: "mute" }, doneText: "Listening muted." }
  }

  if (/^(?:talk again|speak again|unmute yourself|voice on)$/.test(lower)) {
    return { toolName: "set_silence", input: { duration_sec: 0 }, doneText: "Voice unmuted." }
  }

  if (/^(?:unsnooze|resume proactivity|proactivity on)$/.test(lower)) {
    return { toolName: "snooze", input: { duration_sec: 0 }, doneText: "Proactivity restored." }
  }

  if (/^(?:system info|system status|computer status|laptop status|what'?s my battery|what is my battery|battery status)$/.test(lower)) {
    return { toolName: "system_info", input: {}, doneText: "Checked system status." }
  }

  if (/^(?:wifi|wi-fi|wifi status|wi-fi status|network status|nearby wifi|nearby wi-fi)$/.test(lower)) {
    return { toolName: "get_wifi", input: {}, doneText: "Checked WiFi." }
  }

  const processes = lower.match(/^(?:list|show|check)\s+(?:running\s+)?process(?:es)?(?:\s+for\s+(.{2,40}))?$/)
  if (processes) {
    return { toolName: "list_processes", input: processes[1] ? { filter: processes[1].trim(), top: 20 } : { top: 30 }, doneText: "Checked running processes." }
  }

  const installed = lower.match(/^(?:list|show|find|check)\s+(?:installed\s+)?apps?(?:\s+for\s+(.{2,40}))?$/)
  if (installed) {
    return { toolName: "get_installed_apps", input: installed[1] ? { filter: installed[1].trim() } : {}, doneText: "Checked installed apps." }
  }

  if (/^(?:lock|lock screen|lock laptop|lock computer|lock my laptop|lock my computer)$/.test(lower)) {
    return { toolName: "power", input: { action: "lock" }, doneText: "Locked." }
  }

  if (/^(?:play|pause|play pause|toggle music|toggle playback|pause music|resume music)$/.test(lower)) {
    return { toolName: "media_play_pause", input: {}, doneText: "Toggled playback." }
  }
  if (/^(?:next|next song|next track|skip|skip song|skip track)$/.test(lower)) {
    return { toolName: "media_next", input: {}, doneText: "Skipped to the next track." }
  }
  if (/^(?:previous|prev|previous song|previous track|back one|last song|last track)$/.test(lower)) {
    return { toolName: "media_prev", input: {}, doneText: "Went back one track." }
  }

  return null
}

export function isScreenCoachRequest(text: string): boolean {
  const lower = text.toLowerCase().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim()
  return /^(?:what do i click|where do i click|what should i click|show me where|point to it|explain this screen|what is this screen|what am i looking at|walk me through this|help me with this screen|what should i do here|what next on this screen)$/.test(lower)
    || /\b(?:what|where|which).{0,40}\b(?:click|button|field|menu)\b/.test(lower)
    || /\b(?:explain|walk me through|help me understand).{0,30}\b(?:screen|page|window|ui|this)\b/.test(lower)
}

function parseUrl(text: string): string | null {
  const trimmed = text.trim()
  const match = trimmed.match(/^(?:open|go to|visit)\s+([a-z0-9][a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?)$/i)
  const raw = match?.[1] ?? (/^https?:\/\//i.test(trimmed) ? trimmed : "")
  if (!raw) return null
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
}

function normalizeAppName(raw: string): string {
  const cleaned = raw.replace(/\bapp\b$/i, "").trim()
  return APP_ALIASES[cleaned] ?? titleCase(cleaned)
}

function titleCase(value: string): string {
  return value.split(/\s+/).map((word) => word ? word[0]!.toUpperCase() + word.slice(1) : "").join(" ")
}

function looksLikeDangerousAppTarget(value: string): boolean {
  return /\b(delete|remove|uninstall|shutdown|restart|format|wipe|kill|terminate|send|email|pay|buy|password|token|api key|secret)\b/i.test(value)
}

function parseKnownFolder(lower: string): { label: string; path: string } | null {
  const match = lower.match(/^(?:open|show)\s+(?:my\s+)?(desktop|downloads|documents|pictures|photos|music|videos|home)(?:\s+folder)?$/)
  const name = match?.[1]
  if (!name) return null
  const home = homedir()
  const folders: Record<string, { label: string; path: string }> = {
    desktop: { label: "Desktop", path: join(home, "Desktop") },
    downloads: { label: "Downloads", path: join(home, "Downloads") },
    documents: { label: "Documents", path: join(home, "Documents") },
    pictures: { label: "Pictures", path: join(home, "Pictures") },
    photos: { label: "Pictures", path: join(home, "Pictures") },
    music: { label: "Music", path: join(home, "Music") },
    videos: { label: "Videos", path: join(home, "Videos") },
    home: { label: "Home", path: home },
  }
  return folders[name] ?? null
}
