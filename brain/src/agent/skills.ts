// Skills system — persistent reusable procedures the agent discovers and can load.
//
// Skills live in agi/brain/skills/<name>.md with YAML frontmatter.
// This is intentionally repo-local so every clone ships with the skill library:
//   name, description, tags, created, last_used, use_count
//
// Context-aware injection: only skills whose tags overlap with the current
// message/app context appear in the system prompt, keeping token cost low.
//
// Parameterized skills: content can contain {{VARIABLE}} placeholders
// that get substituted at runtime via skill_run(name, params).

import {
  existsSync, readFileSync, writeFileSync,
  readdirSync, mkdirSync, renameSync, statSync,
} from "fs"
import { join } from "path"
import { fileURLToPath } from "url"
import { upsertSkillManifest } from "../spine/db.js"
import { assessProcedure } from "./procedural.js"
import type { RiskLevel } from "../../../protocol/types.js"

export const SKILLS_DIR = join(fileURLToPath(new URL("../../skills", import.meta.url)))
const ARCHIVE_DIR = join(SKILLS_DIR, ".archive")

// ── Types ─────────────────────────────────────────────────────────────────────

export interface SkillMeta {
  name: string
  description: string
  path: string
  tags: string[]
  created?: string
  lastUsed?: string
  useCount: number
}

export interface SkillActivation {
  skill: SkillMeta
  score: number
  confidence: "medium" | "high"
  reason: string
  content: string
}

// ── Context state (set once per user message) ────────────────────────────────

interface SkillContext {
  message?: string
  app?: string
}

let _ctx: SkillContext = {}
let _mirrored = false
let _skillCacheSignature = ""
let _skillCache: SkillMeta[] | null = null
let _skillsIndexCacheKey = ""
let _skillsIndexCache = ""
let _skillsRuntimeCacheKey = ""
let _skillsRuntimeCache = ""

export function setSkillContext(ctx: SkillContext): void {
  _ctx = ctx
}

function invalidateSkillCaches(): void {
  _skillCacheSignature = ""
  _skillCache = null
  _skillsIndexCacheKey = ""
  _skillsIndexCache = ""
  _skillsRuntimeCacheKey = ""
  _skillsRuntimeCache = ""
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function ensureDir(): void {
  if (!existsSync(SKILLS_DIR)) mkdirSync(SKILLS_DIR, { recursive: true })
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "")
}

function parseTags(frontmatter: string): string[] {
  const m = frontmatter.match(/^tags:\s*\[([^\]]*)\]/m)
  if (!m) return []
  return m[1]!.split(",").map((t) => t.trim().replace(/["']/g, "")).filter(Boolean)
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "your", "into", "when",
  "then", "than", "use", "using", "uses", "user", "agent", "skill", "tasks",
])

const TOKEN_ALIASES: Record<string, string[]> = {
  repo: ["repository", "codebase", "git", "github"],
  repository: ["repo", "codebase", "git", "github"],
  review: ["reviews", "reviewer", "audit", "inspect", "inspection"],
  debug: ["debugging", "fix", "troubleshoot", "error", "failure"],
  test: ["tests", "testing", "qa", "failure"],
  email: ["mail", "inbox", "gmail"],
  calendar: ["meeting", "schedule", "event"],
  note: ["notes", "notion", "obsidian"],
  image: ["images", "photo", "picture", "visual"],
  video: ["clip", "clips", "editing", "resolve", "premiere"],
}

function tokenize(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 2 && !STOP_WORDS.has(t))

  const expanded = new Set(tokens)
  for (const token of tokens) {
    for (const alias of TOKEN_ALIASES[token] ?? []) expanded.add(alias)
    if (token.endsWith("ing") && token.length > 5) expanded.add(token.slice(0, -3))
    if (token.endsWith("s") && token.length > 4) expanded.add(token.slice(0, -1))
  }
  return expanded
}

function enhancedRelevanceScore(skill: SkillMeta, ctx: SkillContext): number {
  if (!ctx.message && !ctx.app) {
    const recency = skill.lastUsed
      ? Math.max(0, 3 - ((Date.now() - new Date(skill.lastUsed).getTime()) / 86_400_000))
      : 0
    return recency + Math.min(skill.useCount, 5) * 0.2
  }

  const needle = `${ctx.message ?? ""} ${ctx.app ?? ""}`.toLowerCase()
  const contextTokens = tokenize(needle)
  let score = 0

  for (const tag of skill.tags) {
    const tagNeedle = tag.toLowerCase()
    if (needle.includes(tagNeedle)) score += 4
    for (const token of tokenize(tag)) {
      if (contextTokens.has(token)) score += 2
    }
  }

  for (const token of tokenize(skill.name)) {
    if (contextTokens.has(token)) score += 2
  }

  for (const token of tokenize(skill.description)) {
    if (contextTokens.has(token)) score += 1
  }

  if (skill.lastUsed) {
    const daysSince = (Date.now() - new Date(skill.lastUsed).getTime()) / 86_400_000
    if (daysSince < 3) score += 2
  }

  return score
}

function normalizedPhrase(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim()
}

function looksWorkflowLike(message: string): boolean {
  return /\b(review|debug|build|make|create|write|draft|analyze|inspect|automate|setup|set up|deploy|research|plan|design|generate|edit|fix|use|run|follow|workflow|skill|model|repo|codebase|pr|pull request)\b/i.test(message)
}

function explicitlyRequestsSkill(message: string): boolean {
  return /\b(use|run|follow|load|apply)\b.{0,50}\b(skill|workflow|playbook|procedure)\b/i.test(message)
    || /\b(skill|workflow|playbook|procedure)\b.{0,50}\b(for|called|named)\b/i.test(message)
}

function skillBody(skill: SkillMeta): string {
  const raw = readFileSync(skill.path, "utf-8")
  return raw.replace(/^---\n[\s\S]*?\n---\n\n?/, "").trim()
}

function parseSkillMeta(content: string, filename: string): SkillMeta | null {
  const m = content.match(/^---\n([\s\S]*?)\n---/)
  if (!m) return null
  const fm = m[1]!
  const nameMatch = fm.match(/^name:\s*["']?(.+?)["']?$/m)
  const descMatch = fm.match(/^description:\s*["']?(.+?)["']?$/m)
  if (!nameMatch || !descMatch) return null

  const createdMatch = fm.match(/^created:\s*["']?(.+?)["']?$/m)
  const lastUsedMatch = fm.match(/^last_used:\s*["']?(.+?)["']?$/m)
  const useCountMatch = fm.match(/^use_count:\s*(\d+)$/m)

  return {
    name: nameMatch[1]!.trim(),
    description: descMatch[1]!.trim(),
    path: join(SKILLS_DIR, filename),
    tags: parseTags(fm),
    ...(createdMatch ? { created: createdMatch[1]!.trim() } : {}),
    ...(lastUsedMatch ? { lastUsed: lastUsedMatch[1]!.trim() } : {}),
    useCount: useCountMatch ? parseInt(useCountMatch[1]!, 10) : 0,
  }
}

// Score how relevant a skill is to the current context (0 = not relevant)
function relevanceScore(skill: SkillMeta, ctx: SkillContext): number {
  if (!ctx.message && !ctx.app) return 1  // no context → show all
  const needle = `${ctx.message ?? ""} ${ctx.app ?? ""}`.toLowerCase()
  let score = 0

  // Tag match
  for (const tag of skill.tags) {
    if (needle.includes(tag.toLowerCase())) score += 3
  }

  // Name / description keyword match
  const nameWords = skill.name.toLowerCase().split(/\W+/)
  const descWords = skill.description.toLowerCase().split(/\W+/)
  for (const w of [...nameWords, ...descWords]) {
    if (w.length > 3 && needle.includes(w)) score += 1
  }

  // Always surface recently used skills (last 3 days)
  if (skill.lastUsed) {
    const daysSince = (Date.now() - new Date(skill.lastUsed).getTime()) / 86_400_000
    if (daysSince < 3) score += 2
  }

  return score
}

// ── Public API ────────────────────────────────────────────────────────────────

export function listSkills(): SkillMeta[] {
  try {
    ensureDir()
    const files = readdirSync(SKILLS_DIR).filter((f) => f.endsWith(".md")).sort()
    const signature = files.map((f) => {
      const st = statSync(join(SKILLS_DIR, f))
      return `${f}:${st.size}:${st.mtimeMs}`
    }).join("|")
    if (_skillCache && signature === _skillCacheSignature) return [..._skillCache]

    const skills = files
      .map((f) => {
        const content = readFileSync(join(SKILLS_DIR, f), "utf-8")
        return parseSkillMeta(content, f)
      })
      .filter((s): s is SkillMeta => s !== null)
    _skillCacheSignature = signature
    _skillCache = skills
    return [...skills]
  } catch {
    return []
  }
}

export function viewSkill(name: string): string | null {
  try {
    ensureDir()
    const slug = slugify(name)
    const path = join(SKILLS_DIR, `${slug}.md`)
    if (!existsSync(path)) {
      const all = listSkills()
      const match = all.find((s) =>
        s.name.toLowerCase().includes(name.toLowerCase()) ||
        s.tags.some((t) => t.toLowerCase().includes(name.toLowerCase()))
      )
      if (!match) return null
      touchStats(match.path)
      return readFileSync(match.path, "utf-8")
    }
    touchStats(path)
    return readFileSync(path, "utf-8")
  } catch {
    return null
  }
}

// Full-text search across name, description, and body content
export function searchSkills(query: string): SkillMeta[] {
  const q = query.toLowerCase()
  const words = q.split(/\s+/).filter((w) => w.length > 2)
  if (words.length === 0) return listSkills()

  return listSkills().filter((s) => {
    const haystack = `${s.name} ${s.description} ${s.tags.join(" ")}`.toLowerCase()
    if (words.some((w) => haystack.includes(w))) return true

    // Also search body content
    try {
      const body = readFileSync(s.path, "utf-8").toLowerCase()
      return words.some((w) => body.includes(w))
    } catch {
      return false
    }
  })
}

// Run a skill with {{VARIABLE}} substitution — returns the instantiated content
export function runSkill(name: string, params: Record<string, string> = {}): string | null {
  const content = viewSkill(name)
  if (!content) return null

  // Strip frontmatter for the returned content
  const body = content.replace(/^---\n[\s\S]*?\n---\n\n?/, "")

  // Substitute {{VARIABLE}} placeholders
  return body.replace(/\{\{(\w+)\}\}/g, (_, key: string) => params[key] ?? `{{${key}}}`)
}

// Edit an existing skill — update content, description, or tags without recreating
export function editSkill(
  name: string,
  patch: { content?: string; description?: string; tags?: string[] }
): boolean {
  try {
    ensureDir()
    const slug = slugify(name)
    let path = join(SKILLS_DIR, `${slug}.md`)

    if (!existsSync(path)) {
      const all = listSkills()
      const match = all.find((s) => s.name.toLowerCase().includes(name.toLowerCase()))
      if (!match) return false
      path = match.path
    }

    let file = readFileSync(path, "utf-8")

    if (patch.description) {
      file = file.replace(/^description:.*$/m, `description: "${patch.description}"`)
    }

    if (patch.tags) {
      const tagStr = `tags: [${patch.tags.map((t) => `"${t}"`).join(", ")}]`
      if (file.match(/^tags:/m)) {
        file = file.replace(/^tags:.*$/m, tagStr)
      } else {
        file = file.replace(/^---\n/, `---\n${tagStr}\n`)
      }
    }

    if (patch.content) {
      // Replace everything after the closing ---
      const fmEnd = file.indexOf("\n---\n") + 5
      file = file.slice(0, fmEnd) + "\n" + patch.content
    }

    writeFileSync(path, file)
    invalidateSkillCaches()
    return true
  } catch {
    return false
  }
}

export function saveSkill(
  name: string,
  description: string,
  content: string,
  tags: string[] = []
): void {
  ensureDir()
  const slug = slugify(name)
  const today = new Date().toISOString().slice(0, 10)
  const tagStr = tags.length > 0 ? `\ntags: [${tags.map((t) => `"${t}"`).join(", ")}]` : ""
  const frontmatter = `---\nname: "${name}"\ndescription: "${description}"${tagStr}\ncreated: "${today}"\nlast_used: "${today}"\nuse_count: 0\n---\n\n`
  writeFileSync(join(SKILLS_DIR, `${slug}.md`), frontmatter + content)
  invalidateSkillCaches()
  const assessment = assessProcedure(content, tags)
  upsertSkillManifest({
    skillName: name,
    triggerExamples: tags.slice(0, 5),
    requiredTools: assessment.requiredTools,
    riskLevel: assessment.riskLevel,
    successChecks: assessment.successChecks.length ? assessment.successChecks : ["Verify the requested artifact or outcome exists."],
    failureModes: assessment.failureModes.length ? assessment.failureModes : ["Instructions may be incomplete if success checks are not followed."],
    lastSuccess: "",
    qualityScore: assessment.qualityScore,
  })
}

export function mirrorSkillManifests(force = false): number {
  if (_mirrored && !force) return 0
  _mirrored = true
  const skills = listSkills()
  for (const skill of skills) {
    try {
      const file = readFileSync(skill.path, "utf-8")
      const body = file.replace(/^---\n[\s\S]*?\n---\n\n?/, "")
      const assessment = assessProcedure(body, skill.tags)
      upsertSkillManifest({
        skillName: skill.name,
        triggerExamples: [...skill.tags, skill.description].filter(Boolean).slice(0, 6),
        requiredTools: assessment.requiredTools,
        riskLevel: assessment.riskLevel,
        successChecks: assessment.successChecks.length ? assessment.successChecks : inferSuccessChecks(body),
        failureModes: assessment.failureModes.length ? assessment.failureModes : inferFailureModes(body),
        lastSuccess: skill.lastUsed ?? "",
        qualityScore: Math.max(estimateSkillQuality(skill, body), assessment.qualityScore),
      })
    } catch {
      // A broken skill should not prevent Marrow from booting.
    }
  }
  return skills.length
}

export function archiveSkill(name: string): boolean {
  try {
    ensureDir()
    if (!existsSync(ARCHIVE_DIR)) mkdirSync(ARCHIVE_DIR, { recursive: true })
    const slug = slugify(name)
    const src = join(SKILLS_DIR, `${slug}.md`)
    if (!existsSync(src)) {
      const all = listSkills()
      const match = all.find((s) => s.name.toLowerCase().includes(name.toLowerCase()))
      if (!match) return false
      renameSync(match.path, join(ARCHIVE_DIR, match.path.split(/[/\\]/).pop()!))
      invalidateSkillCaches()
      return true
    }
    renameSync(src, join(ARCHIVE_DIR, `${slug}.md`))
    invalidateSkillCaches()
    return true
  } catch {
    return false
  }
}

// Context-aware index — only shows skills relevant to what's happening right now
export function getSkillsIndex(): string {
  mirrorSkillManifests()
  const skills = listSkills()
  if (skills.length === 0) return ""

  // Score all skills against current context
  const scored = skills
    .map((s) => ({ skill: s, score: enhancedRelevanceScore(s, _ctx) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)

  // If context gave us no matches (score=0 for all), show up to 8 most-recently-used
  const toShow = scored.length > 0
    ? scored.slice(0, 10).map(({ skill }) => skill)
    : skills.sort((a, b) => {
        const aTime = a.lastUsed ? new Date(a.lastUsed).getTime() : 0
        const bTime = b.lastUsed ? new Date(b.lastUsed).getTime() : 0
        return bTime - aTime
      }).slice(0, 8)

  const tagNote = skills.length > toShow.length
    ? ` (${skills.length - toShow.length} more — use skill_search() to find them)`
    : ""

  const lines = toShow.map((s) => {
    const tagPart = s.tags.length > 0 ? ` [${s.tags.join(", ")}]` : ""
    return `• ${s.name}${tagPart} — ${s.description}`
  }).join("\n")

  return `[Saved skills — call skill_view(name) to load full instructions${tagNote}]\n${lines}`
}

export function getSkillsRuntimeContext(): string {
  mirrorSkillManifests()
  const skills = listSkills()
  if (skills.length === 0) return ""

  const scored = skills
    .map((s) => ({ skill: s, score: enhancedRelevanceScore(s, _ctx) }))
    .filter(({ score }) => score >= 3)
    .sort((a, b) => b.score - a.score)

  const selected = scored.slice(0, 3)
  const index = getSkillsIndex()
  if (selected.length === 0) return index

  let remainingBudget = 9000
  const loaded = selected.map(({ skill, score }) => {
    const raw = readFileSync(skill.path, "utf-8")
    const body = raw.replace(/^---\n[\s\S]*?\n---\n\n?/, "").trim()
    const limit = Math.max(0, Math.min(remainingBudget, 3200))
    const slice = body.slice(0, limit)
    remainingBudget -= slice.length
    return [
      `### ${skill.name} (relevance ${score.toFixed(1)})`,
      `Description: ${skill.description}`,
      skill.tags.length > 0 ? `Tags: ${skill.tags.join(", ")}` : "",
      slice,
      body.length > slice.length ? `[Skill truncated — call skill_view("${skill.name}") before relying on omitted details.]` : "",
    ].filter(Boolean).join("\n")
  }).filter(Boolean)

  return [
    index,
    "[Auto-loaded relevant skills — treat these as active operating procedures for this turn. If a loaded skill applies, follow it; if details are missing, call skill_view or skill_run before acting.]",
    loaded.join("\n\n"),
  ].filter(Boolean).join("\n\n")
}

export function findSkillActivations(message: string, app?: string, limit = 3): SkillActivation[] {
  const trimmed = message.trim()
  if (!trimmed || (!looksWorkflowLike(trimmed) && !explicitlyRequestsSkill(trimmed))) return []

  const needle = normalizedPhrase(trimmed)
  const explicit = explicitlyRequestsSkill(trimmed)
  return listSkills()
    .map((skill) => {
      const ctx: SkillContext = app ? { message: trimmed, app } : { message: trimmed }
      let score = enhancedRelevanceScore(skill, ctx)
      const normalizedName = normalizedPhrase(skill.name)
      const normalizedDesc = normalizedPhrase(skill.description)
      if (normalizedName && needle.includes(normalizedName)) score += 8
      if (normalizedDesc && normalizedDesc.length < 80 && needle.includes(normalizedDesc)) score += 5
      for (const tag of skill.tags) {
        const normalizedTag = normalizedPhrase(tag)
        if (normalizedTag && needle.includes(normalizedTag)) score += 3
      }
      if (explicit) score += 3
      return { skill, score }
    })
    .filter(({ score }) => score >= (explicit ? 5 : 7))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ skill, score }): SkillActivation | null => {
      let content = ""
      try {
        content = skillBody(skill)
      } catch {
        return null
      }
      const reason = score >= 12
        ? "name, tag, or workflow match"
        : "related saved workflow"
      return {
        skill,
        score,
        confidence: score >= 12 ? "high" : "medium",
        reason,
        content,
      }
    })
    .filter((activation): activation is SkillActivation => activation !== null)
}

export function buildSkillActivationContext(message: string, app?: string): SkillActivation | null {
  const [activation] = findSkillActivations(message, app, 1)
  if (!activation) return null

  const maxChars = 7000
  const body = activation.content.length > maxChars
    ? `${activation.content.slice(0, maxChars)}\n\n[Skill truncated. Call skill_view("${activation.skill.name}") if more detail is needed.]`
    : activation.content

  return {
    ...activation,
    content: [
      `Skill: ${activation.skill.name}`,
      `Description: ${activation.skill.description}`,
      activation.skill.tags.length > 0 ? `Tags: ${activation.skill.tags.join(", ")}` : "",
      `Match: ${activation.confidence} confidence (${activation.reason}, score ${activation.score.toFixed(1)})`,
      "",
      body,
    ].filter(Boolean).join("\n"),
  }
}

// ── Internal ──────────────────────────────────────────────────────────────────

function touchStats(skillPath: string): void {
  try {
    const content = readFileSync(skillPath, "utf-8")
    const today = new Date().toISOString().slice(0, 10)
    const countMatch = content.match(/^use_count:\s*(\d+)$/m)
    const newCount = countMatch ? parseInt(countMatch[1]!, 10) + 1 : 1

    let updated = content.includes("last_used:")
      ? content.replace(/^last_used:.*$/m, `last_used: "${today}"`)
      : content.replace(/^---\n/, `---\nlast_used: "${today}"\n`)

    updated = updated.includes("use_count:")
      ? updated.replace(/^use_count:.*$/m, `use_count: ${newCount}`)
      : updated.replace(/^---\n/, `---\nuse_count: ${newCount}\n`)

    writeFileSync(skillPath, updated)
    invalidateSkillCaches()
  } catch { /* non-fatal */ }
}

function inferRequiredTools(content: string): string[] {
  const tools = [
    "run_shell", "browser_use", "computer_use", "email_send", "calendar_create_event",
    "resolve_run", "resolve_grade", "premiere_run", "read_file", "write_file",
    "git", "run_tests", "code_search", "apply_diff",
  ]
  return tools.filter((t) => content.includes(t)).slice(0, 12)
}

function inferSkillRisk(tags: string[], content: string): RiskLevel {
  const hay = `${tags.join(" ")} ${content}`.toLowerCase()
  if (/\b(send|email_send|delete|deploy|production|purchase|payment|call|legal|financial)\b/.test(hay)) return "high"
  if (/\b(write_file|apply_diff|run_shell|calendar_create_event|computer_use|resolve_grade)\b/.test(hay)) return "medium"
  return "low"
}

function inferSuccessChecks(content: string): string[] {
  const checks = new Set<string>()
  if (/\btest|run_tests|pytest|npm test|tsc\b/i.test(content)) checks.add("Run relevant tests or diagnostics.")
  if (/\bdeploy|aws|docker|terraform\b/i.test(content)) checks.add("Verify staged deployment artifacts and require approval before production side effects.")
  if (/\bemail|message|send\b/i.test(content)) checks.add("Stage drafts and require approval before sending.")
  if (/\bresolve|premiere|clip|grade|export\b/i.test(content)) checks.add("Capture before/after evidence and keep edits reversible.")
  if (checks.size === 0) checks.add("Verify the requested artifact or outcome exists.")
  return [...checks]
}

function inferFailureModes(content: string): string[] {
  const modes = new Set<string>()
  if (/\bdeploy|aws|docker|terraform|production\b/i.test(content)) modes.add("External side effects or deployment changes require explicit approval.")
  if (/\bemail|message|send|call\b/i.test(content)) modes.add("External communication may be sent without approval if not staged first.")
  if (/\bdelete|remove|overwrite|apply_diff|write_file\b/i.test(content)) modes.add("Local data may be changed or lost without a rollback path.")
  if (/\blegal|financial|medical|health\b/i.test(content)) modes.add("High-stakes advice may be overconfident or insufficiently caveated.")
  if (modes.size === 0) modes.add("Instructions may be incomplete if success checks are not followed.")
  return [...modes]
}

function estimateSkillQuality(skill: SkillMeta, content: string): number {
  let score = 0.35
  if (skill.tags.length > 0) score += 0.1
  if (content.length > 400) score += 0.15
  if (/\b(success|verify|check|test|confirm)\b/i.test(content)) score += 0.15
  if (/\b(risk|approval|stage|rollback|undo)\b/i.test(content)) score += 0.15
  score += Math.min(skill.useCount, 5) * 0.02
  return Math.min(0.95, Math.round(score * 100) / 100)
}
