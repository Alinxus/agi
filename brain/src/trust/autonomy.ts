// Per-action-type autonomy settings.
// Default: Trusted mode — acts on low/medium risk, confirms on high.
// Users can tune per tool. Stored in memory and loaded on session start.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"
import { homedir } from "os"
import type { RiskLevel } from "../../../protocol/types.js"

export type AutonomyLevel = "supervised" | "trusted" | "autonomous"
export type DesiredAutonomy = "observe" | "suggest" | "draft" | "stage" | "act_local" | "act_external"
export type AutonomyTier =
  | "observe"
  | "suggest"
  | "draft"
  | "stage"
  | "act_local"
  | "act_external"
  | "spend"
  | "delete"
  | "publish"
  | "call"

interface ActionPolicy {
  autonomy: AutonomyLevel
  alwaysConfirm?: boolean
  neverConfirm?: boolean
}

export interface DomainAutonomyPreference {
  domain: string
  desiredAutonomy: DesiredAutonomy
  interruptPreference?: "never" | "if_blocked" | "when_ready" | "urgent"
  source: string
  updatedAt: number
}

// Default policies per tool. Users override these.
const defaultPolicies: Record<string, ActionPolicy> = {
  read_file:         { autonomy: "autonomous" },
  list_dir:          { autonomy: "autonomous" },
  browser_navigate:  { autonomy: "autonomous" },
  browser_extract:   { autonomy: "autonomous" },
  browser_screenshot:{ autonomy: "autonomous" },
  memory_query:      { autonomy: "autonomous" },
  stage_artifact:    { autonomy: "autonomous" },
  list_staged_artifacts: { autonomy: "autonomous" },
  update_staged_artifact: { autonomy: "trusted" },
  screenshot:        { autonomy: "autonomous" },
  find_element:      { autonomy: "autonomous" },
  mouse_move:        { autonomy: "autonomous" },
  scroll:            { autonomy: "autonomous" },
  clipboard_read:    { autonomy: "autonomous" },
  app_launch:        { autonomy: "trusted" },
  app_focus:         { autonomy: "autonomous" },
  write_file:        { autonomy: "trusted" },
  run_shell:         { autonomy: "trusted" },
  browser_click:     { autonomy: "trusted" },
  browser_type:      { autonomy: "trusted" },
  keyboard_type:     { autonomy: "trusted" },
  keyboard_key:      { autonomy: "trusted" },
  mouse_click:       { autonomy: "trusted" },
  memory_store:      { autonomy: "trusted" },
  clipboard_write:   { autonomy: "trusted" },
  delete_file:       { autonomy: "supervised", alwaysConfirm: true },
  memory_delete:     { autonomy: "supervised", alwaysConfirm: true },
  computer_use:      { autonomy: "trusted" },
  // Calendar
  calendar_read:        { autonomy: "autonomous" },
  calendar_create_event:{ autonomy: "trusted" },
  // Email
  email_read:           { autonomy: "autonomous" },
  email_send:           { autonomy: "trusted" },
  // Media
  media_play_pause:     { autonomy: "autonomous" },
  media_next:           { autonomy: "autonomous" },
  media_prev:           { autonomy: "autonomous" },
  media_search_play:    { autonomy: "trusted" },
  media_current_track:  { autonomy: "autonomous" },
  media_volume:         { autonomy: "trusted" },
  media_queue:          { autonomy: "trusted" },
  // World model
  world_query:          { autonomy: "autonomous" },
  world_remember:       { autonomy: "trusted" },
}

// User overrides — persisted, loaded at startup
const userPolicies: Record<string, ActionPolicy> = {}
const DOMAIN_PREFS_PATH = join(homedir(), ".marrow", "domain_autonomy.json")
const domainPreferences: Record<string, DomainAutonomyPreference> = loadDomainPreferences()

export function requiresConfirmation(
  toolName: string,
  risk: RiskLevel,
  input: Record<string, unknown> = {},
  sessionAutonomy: AutonomyLevel = "trusted"
): boolean {
  const outcome = classifyActionOutcome(toolName, input)
  if (["act_external", "spend", "delete", "publish", "call"].includes(outcome.tier)) return true
  if (outcome.tier === "stage" || outcome.tier === "observe" || outcome.tier === "draft") return false

  const policy = userPolicies[toolName] ?? defaultPolicies[toolName]

  if (policy?.neverConfirm) return false
  if (policy?.alwaysConfirm) return true
  if (risk === "high") return true

  const effectiveAutonomy = policy?.autonomy ?? sessionAutonomy

  if (effectiveAutonomy === "supervised") return true
  if (effectiveAutonomy === "autonomous") return false
  // trusted mode: only confirm high risk — but high risk was already caught above
  return false
}

export function setDomainAutonomyPreference(
  domain: string,
  desiredAutonomy: DesiredAutonomy,
  opts: { interruptPreference?: DomainAutonomyPreference["interruptPreference"]; source?: string } = {}
): void {
  const key = normalizeDomain(domain)
  domainPreferences[key] = {
    domain: key,
    desiredAutonomy,
    ...(opts.interruptPreference ? { interruptPreference: opts.interruptPreference } : {}),
    source: opts.source ?? "user",
    updatedAt: Date.now(),
  }
  saveDomainPreferences()
}

export function getDomainAutonomyPreference(domain: string): DomainAutonomyPreference | null {
  return domainPreferences[normalizeDomain(domain)] ?? null
}

export function clearDomainAutonomyPreferencesForTests(): void {
  for (const key of Object.keys(domainPreferences)) delete domainPreferences[key]
  saveDomainPreferences()
}

export function applyDomainAutonomyPreference<T extends {
  desiredAutonomy: DesiredAutonomy
  whetherToInterrupt: "never" | "if_blocked" | "when_ready" | "urgent"
  domain: string
}>(frame: T): T {
  const pref = getDomainAutonomyPreference(frame.domain)
  if (!pref) return frame
  return {
    ...frame,
    desiredAutonomy: lowerAutonomy(frame.desiredAutonomy, pref.desiredAutonomy),
    whetherToInterrupt: pref.interruptPreference ?? frame.whetherToInterrupt,
  }
}

export function classifyActionOutcome(
  toolName: string,
  input: Record<string, unknown> = {}
): { tier: AutonomyTier; reason: string } {
  const text = `${toolName} ${JSON.stringify(input)}`.toLowerCase()

  if (toolName === "stage_artifact") return { tier: "stage", reason: "creates a local review artifact only" }
  if (toolName === "list_staged_artifacts" || toolName.startsWith("read_") || toolName.endsWith("_read") || toolName.includes("query") || toolName === "system_info") {
    return { tier: "observe", reason: "read-only or observation action" }
  }
  if (toolName === "update_staged_artifact") return { tier: "stage", reason: "updates staged review status" }

  if (/\b(pay|buy|purchase|subscribe|charge|refund|dispute|transfer|invoice submit)\b/.test(text)) return { tier: "spend", reason: "financial action or submission" }
  if (toolName === "email_send" || /\b(send|reply|dm|message)\b/.test(text)) return { tier: "act_external", reason: "contacts another person or external system" }
  if (toolName === "clarify") return { tier: "suggest", reason: "asks the local user for clarification only" }
  if (toolName === "calendar_create_event" || /\b(book|schedule|reschedule|cancel event|create event)\b/.test(text)) return { tier: "act_external", reason: "changes schedule or commitment state" }
  if (toolName === "delete_file" || toolName === "memory_delete" || /\b(delete|remove|rm -rf|wipe|destroy|drop|truncate)\b/.test(text)) return { tier: "delete", reason: "destructive action" }
  if (toolName === "kill_process" || /\b(stop-process|kill process|terminate)\b/.test(text)) return { tier: "delete", reason: "may terminate user work" }
  if (/\b(deploy|production|prod|publish|release|post to|tweet|linkedin|push main|push master)\b/.test(text)) return { tier: "publish", reason: "publishes or changes production/public state" }
  if (/\b(call|dial|phone|telephony)\b/.test(text)) return { tier: "call", reason: "phone or live external contact" }
  if (/\b(draft|preview|prepare)\b/.test(text)) return { tier: "draft", reason: "prepares content without committing it" }
  if (["write_file", "apply_diff", "patch", "run_shell", "computer_use", "browser_click", "browser_type", "keyboard_type", "mouse_click", "media_volume", "set_volume", "power"].includes(toolName)) {
    return { tier: "act_local", reason: "local state may change" }
  }
  return { tier: "suggest", reason: "no high-impact outcome detected" }
}

function lowerAutonomy(current: DesiredAutonomy, cap: DesiredAutonomy): DesiredAutonomy {
  const order: DesiredAutonomy[] = ["observe", "suggest", "draft", "stage", "act_local", "act_external"]
  const currentIndex = order.indexOf(current)
  const capIndex = order.indexOf(cap)
  return order[Math.min(currentIndex < 0 ? 0 : currentIndex, capIndex < 0 ? 0 : capIndex)] ?? current
}

function normalizeDomain(domain: string): string {
  return domain.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_|_$/g, "") || "general"
}

function loadDomainPreferences(): Record<string, DomainAutonomyPreference> {
  try {
    if (!existsSync(DOMAIN_PREFS_PATH)) return {}
    const parsed = JSON.parse(readFileSync(DOMAIN_PREFS_PATH, "utf-8")) as Record<string, DomainAutonomyPreference>
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

function saveDomainPreferences(): void {
  if (process.env["MARROW_EVAL_NO_PERSIST"] === "1") return
  try {
    const dir = join(homedir(), ".marrow")
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(DOMAIN_PREFS_PATH, JSON.stringify(domainPreferences, null, 2))
  } catch {
    // non-fatal
  }
}

export function setUserPolicy(toolName: string, policy: Partial<ActionPolicy>): void {
  userPolicies[toolName] = { ...defaultPolicies[toolName], ...policy, autonomy: policy.autonomy ?? "trusted" }
}

export function getUserPolicies(): Record<string, ActionPolicy> {
  return { ...userPolicies }
}

export function getEffectivePolicy(toolName: string): ActionPolicy {
  return userPolicies[toolName] ?? defaultPolicies[toolName] ?? { autonomy: "trusted" }
}

const PROACTIVE_BLOCKS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(send|reply|email|dm|message|text)\b/i, reason: "external communication requires confirmation" },
  { pattern: /\b(delete|remove|wipe|destroy|drop|truncate)\b/i, reason: "destructive actions require confirmation" },
  { pattern: /\b(deploy|publish|release|push to prod|production)\b/i, reason: "deployment requires confirmation" },
  { pattern: /\b(buy|purchase|order|subscribe|pay|charge|refund|dispute)\b/i, reason: "financial actions require confirmation" },
  { pattern: /\b(call|phone|dial)\b/i, reason: "phone calls require confirmation" },
  { pattern: /\b(password|secret|api key|token|credential)\b/i, reason: "credential handling requires confirmation" },
  { pattern: /\b(sign|submit|apply|book|schedule|cancel)\b/i, reason: "commitments require confirmation" },
]

export function proactiveAutoExecuteVerdict(prompt: string): { allowed: true } | { allowed: false; reason: string } {
  if (/\bstage_artifact\b/i.test(prompt) && /\bdo not\b/i.test(prompt)) return { allowed: true }
  for (const block of PROACTIVE_BLOCKS) {
    if (block.pattern.test(prompt)) return { allowed: false, reason: block.reason }
  }
  return { allowed: true }
}
