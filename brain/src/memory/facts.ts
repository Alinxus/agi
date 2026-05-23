// Persistent flat-file memory — the most important memory layer.
// Stored at ~/.marrow/MEMORY.md. Injected into every agent turn.
// User can edit this file directly. Agent appends facts via memory_store tool.

import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from "fs"
import { join } from "path"
import { homedir } from "os"
import { recordMemoryRecord } from "../spine/db.js"
import type { MemoryRecord } from "../spine/db.js"
import { getManagedMemoryContext } from "./beliefs.js"

const MEMORY_PATH = join(homedir(), ".marrow", "MEMORY.md")

function ensureDir(): void {
  const dir = join(homedir(), ".marrow")
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

export function getFacts(): string {
  try {
    if (!existsSync(MEMORY_PATH)) return ""
    return readFileSync(MEMORY_PATH, "utf-8").trim()
  } catch {
    return ""
  }
}

export function appendFact(fact: string, opts: { source?: string; confidence?: number } = {}): void {
  ensureDir()
  const date = new Date().toISOString().slice(0, 10)
  const clean = fact.trim()
  if (!clean) return
  const existing = getFacts()
  if (!alreadyRemembered(clean, existing)) {
    appendFileSync(MEMORY_PATH, `- [${date}] ${clean}\n`)
  }
  recordMemoryRecord(buildMemoryRecord(clean, existing, {
    source: opts.source ?? "memory_store",
    confidence: opts.confidence ?? 0.7,
  }))
}

export function removeFacts(match: string): number {
  try {
    if (!existsSync(MEMORY_PATH)) return 0
    const lines = readFileSync(MEMORY_PATH, "utf-8").split("\n")
    const q = match.toLowerCase()
    const kept = lines.filter((l) => !l.toLowerCase().includes(q))
    const removed = lines.length - kept.length
    if (removed > 0) writeFileSync(MEMORY_PATH, kept.join("\n"))
    return removed
  } catch {
    return 0
  }
}

export function searchFacts(query: string): string[] {
  const q = query.toLowerCase()
  return getFacts()
    .split("\n")
    .filter((l) => l.trim() && l.toLowerCase().includes(q))
}

export function getFactsContext(): string {
  const facts = getFacts()
  const managed = getManagedMemoryContext()
  if (!facts && !managed) return ""
  return [
    managed,
    facts ? `[Persistent memory log]\n${facts}` : "",
  ].filter(Boolean).join("\n\n")
}

function inferSensitivity(fact: string): "low" | "medium" | "high" {
  if (/\b(password|token|api key|ssn|bank|medical|health|legal|salary|address)\b/i.test(fact)) return "high"
  if (/\b(family|relationship|money|work|client|email|phone)\b/i.test(fact)) return "medium"
  return "low"
}

export function buildMemoryRecord(
  fact: string,
  existingFacts = "",
  opts: { source?: string; confidence?: number } = {}
): MemoryRecord {
  const today = new Date().toISOString().slice(0, 10)
  const contradiction = detectContradiction(fact, existingFacts)
  return {
    fact: fact.trim(),
    source: opts.source ?? "memory_store",
    confidence: Math.max(0.1, Math.min(0.99, opts.confidence ?? 0.7)),
    sensitivity: inferSensitivity(fact),
    lastConfirmed: today,
    expiresAt: inferExpiry(fact),
    relatedPeople: inferPeople(fact),
    relatedProjects: inferProjects(fact),
    behavioralImplication: inferBehavioralImplication(fact, contradiction),
  }
}

function alreadyRemembered(fact: string, existingFacts: string): boolean {
  const needle = normalizeFact(fact)
  return existingFacts
    .split("\n")
    .some((line) => normalizeFact(line.replace(/^-\s+\[[^\]]+\]\s*/, "")) === needle)
}

function normalizeFact(fact: string): string {
  return fact.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
}

function inferExpiry(fact: string): string {
  const lower = fact.toLowerCase()
  const days =
    /\b(today|tomorrow|tonight|this week|next week|deadline|temporary|for now)\b/.test(lower) ? 30 :
    /\b(api key|token|password|code|link|url|meeting|appointment)\b/.test(lower) ? 90 :
    /\b(prefer|prefers|likes|dislikes|works on|building|family|friend|project|goal|bad theory labs|marrow)\b/.test(lower) ? 0 :
    365
  if (days === 0) return ""
  const d = new Date(Date.now() + days * 86_400_000)
  return d.toISOString().slice(0, 10)
}

function inferProjects(fact: string): string[] {
  const projects = new Set<string>()
  for (const m of fact.matchAll(/\b(project|repo|app|company|startup|client)\s+["']?([A-Za-z0-9_-]{3,40})/gi)) {
    projects.add(m[2]!)
  }
  if (/\bmarrow\b/i.test(fact)) projects.add("Marrow")
  if (/\bbad theory labs\b/i.test(fact)) projects.add("Bad Theory Labs")
  return [...projects].slice(0, 5)
}

function detectContradiction(fact: string, existingFacts: string): boolean {
  const lower = fact.toLowerCase()
  if (!/\b(no longer|not|don't|do not|stopped|instead|changed|prefer)\b/.test(lower)) return false
  const tokens = normalizeFact(fact).split(" ").filter((t) => t.length > 3)
  return existingFacts
    .split("\n")
    .some((line) => {
      const hay = normalizeFact(line)
      const overlap = tokens.filter((t) => hay.includes(t)).length
      return overlap >= Math.min(3, tokens.length)
    })
}

function inferBehavioralImplication(fact: string, contradiction: boolean): string {
  const lower = fact.toLowerCase()
  const implications: string[] = []
  if (contradiction) implications.push("possible contradiction with older memory; prefer newest confirmed fact")
  if (/\bprefer|likes|dislikes|favorite|hate|avoid\b/.test(lower)) implications.push("adapt tone, recommendations, or defaults to this preference")
  if (/\bdeadline|due|meeting|appointment|birthday|anniversary|follow up\b/.test(lower)) implications.push("consider proactive reminders or staged follow-up")
  if (/\bhealth|medical|legal|financial|bank|salary|address|token|password|api key\b/.test(lower)) implications.push("treat as sensitive; avoid unnecessary exposure")
  return implications.join("; ")
}

function inferPeople(fact: string): string[] {
  return [...new Set(fact.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g) ?? [])].slice(0, 5)
}
