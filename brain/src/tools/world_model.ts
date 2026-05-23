// Persistent entity graph — Marrow's structured understanding of the user's world.
// Entities: Project, Person, Goal, Pattern, Fact
// Persists to ~/.marrow/world_model.json; extracted from context by the LLM (rate-limited).

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs"
import { homedir } from "os"
import { join } from "path"
import { getProvider } from "../providers/index.js"
import { config } from "../config.js"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

export type EntityType = "project" | "person" | "goal" | "pattern" | "fact" | "app"

export interface Entity {
  name: string
  type: EntityType
  status?: string
  priority: number
  email?: string
  role?: string
  blockers: string[]
  nextActions: string[]
  attributes: Record<string, string>
  relations: [string, string][]
  firstSeen: number
  lastSeen: number
  mentions: number
}

const DB_PATH = join(homedir(), ".marrow", "world_model.json")

function load(): Map<string, Entity> {
  try {
    if (existsSync(DB_PATH)) {
      return new Map(JSON.parse(readFileSync(DB_PATH, "utf-8")) as [string, Entity][])
    }
  } catch {}
  return new Map()
}

function save(entities: Map<string, Entity>): void {
  try {
    const dir = join(homedir(), ".marrow")
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(DB_PATH, JSON.stringify([...entities.entries()]))
  } catch {}
}

class WorldModel {
  private entities: Map<string, Entity> = load()
  private lastExtraction = 0
  private readonly extractionInterval = 60_000

  private key(type: string, name: string): string {
    return `${type}:${name.trim().toLowerCase()}`
  }

  upsert(data: { name: string; type: EntityType } & Partial<Omit<Entity, "name" | "type">>): Entity {
    const k = this.key(data.type, data.name)
    const now = Date.now()
    const e = this.entities.get(k)

    if (e) {
      if (data.status !== undefined) e.status = data.status
      if (data.priority !== undefined) e.priority = data.priority
      if (data.email) e.email = data.email
      if (data.role) e.role = data.role
      if (data.blockers?.length) e.blockers = [...new Set([...e.blockers, ...data.blockers])].slice(0, 5)
      if (data.nextActions?.length) e.nextActions = [...new Set([...e.nextActions, ...data.nextActions])].slice(0, 5)
      if (data.attributes) Object.assign(e.attributes, data.attributes)
      e.lastSeen = now
      e.mentions++
    } else {
      this.entities.set(k, {
        name: data.name,
        type: data.type,
        ...(data.status !== undefined ? { status: data.status } : {}),
        priority: data.priority ?? 3,
        ...(data.email !== undefined ? { email: data.email } : {}),
        ...(data.role !== undefined ? { role: data.role } : {}),
        blockers: data.blockers ?? [],
        nextActions: data.nextActions ?? [],
        attributes: data.attributes ?? {},
        relations: data.relations ?? [],
        firstSeen: now,
        lastSeen: now,
        mentions: 1,
      })
    }

    save(this.entities)
    return this.entities.get(k)!
  }

  search(query: string, typeFilter?: string): Entity[] {
    const q = query.toLowerCase()
    const results: Entity[] = []
    for (const e of this.entities.values()) {
      if (typeFilter && e.type !== typeFilter) continue
      if (
        e.name.toLowerCase().includes(q) ||
        Object.values(e.attributes).some(v => v.toLowerCase().includes(q))
      ) {
        results.push(e)
      }
    }
    return results.sort((a, b) => b.mentions - a.mentions)
  }

  recent(typeFilter?: string, sinceHours = 24): Entity[] {
    const cutoff = Date.now() - sinceHours * 3_600_000
    return [...this.entities.values()].filter(
      e => e.lastSeen >= cutoff && (!typeFilter || e.type === typeFilter)
    )
  }

  openLoops(): Entity[] {
    const stale = Date.now() - 48 * 3_600_000
    return [...this.entities.values()].filter(
      e =>
        (e.type === "project" || e.type === "goal") &&
        e.status !== "done" &&
        e.lastSeen < stale &&
        e.mentions >= 2
    )
  }

  toPromptContext(): string {
    const lines: string[] = []

    const work = [...this.entities.values()]
      .filter(e => (e.type === "project" || e.type === "goal") && e.status !== "done")
      .sort((a, b) => a.priority - b.priority)
      .slice(0, 4)

    if (work.length) {
      lines.push("Active work:")
      for (const e of work) {
        const parts = [`[${e.type}] ${e.name}`]
        if (e.status) parts.push(`status=${e.status}`)
        if (e.blockers[0]) parts.push(`blocker=${e.blockers[0]}`)
        if (e.nextActions[0]) parts.push(`next=${e.nextActions[0]}`)
        lines.push(`  ${parts.join(" | ")}`)
      }
    }

    const people = [...this.entities.values()]
      .filter(e => e.type === "person")
      .sort((a, b) => b.mentions - a.mentions)
      .slice(0, 4)

    if (people.length) {
      lines.push("People:")
      for (const e of people) {
        const parts = [e.name]
        if (e.role) parts.push(e.role)
        if (e.email) parts.push(e.email)
        lines.push(`  ${parts.join(" — ")}`)
      }
    }

    const loops = this.openLoops().slice(0, 3)
    if (loops.length) lines.push(`Open loops: ${loops.map(e => e.name).join(", ")}`)

    return lines.join("\n")
  }

  async extractFromContext(context: string): Promise<void> {
    const now = Date.now()
    if (now - this.lastExtraction < this.extractionInterval) return
    if (context.length < 80) return
    this.lastExtraction = now

    const prompt = `Extract durable entities from this context. Return a JSON array only, no prose.
Each entity: {"name":"...","type":"project|person|goal|pattern|fact","status":"active|blocked|done|pursuing","priority":1-5,"role":"colleague|manager|client","email":"...","blockers":["..."],"next_actions":["..."],"attributes":{"key":"value"}}
Rules: real names only, specific items not generic, return [] if nothing extractable.
Context: ${context.slice(0, 2000)}`

    try {
      const provider = getProvider(config.defaultModel)
      let raw = ""
      for await (const chunk of provider.chat(
        [{ role: "user", content: prompt }],
        { model: config.defaultModel, maxTokens: 600, temperature: 0 }
      )) {
        if (chunk.type === "text") raw += chunk.delta
      }

      const clean = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
      const items = JSON.parse(clean) as Array<Record<string, unknown>>

      for (const item of items) {
        if (typeof item.name === "string" && typeof item.type === "string") {
          this.upsert({
            name: item.name,
            type: item.type as EntityType,
            ...(typeof item.status === "string" ? { status: item.status } : {}),
            priority: typeof item.priority === "number" ? item.priority : 3,
            ...(typeof item.role === "string" ? { role: item.role } : {}),
            ...(typeof item.email === "string" ? { email: item.email } : {}),
            blockers: Array.isArray(item.blockers) ? (item.blockers as string[]) : [],
            nextActions: Array.isArray(item.next_actions) ? (item.next_actions as string[]) : [],
            attributes: (item.attributes as Record<string, string> | undefined) ?? {},
          })
        }
      }
    } catch {}
  }
}

export const worldModel = new WorldModel()
export function getWorldContext(): string { return worldModel.toPromptContext() }

// Returns app names the user has configured for auto-execute (stored via world_remember).
// Example: world_remember("DaVinci Resolve", "app", {auto_execute: "true", trigger: "ungraded clips"})
export function getAutoExecApps(): Array<{ name: string; trigger: string }> {
  return worldModel.search("", "app")
    .filter(e => e.attributes["auto_execute"] === "true")
    .map(e => ({ name: e.name, trigger: e.attributes["trigger"] ?? "when you could help" }))
}

export const worldModelToolDefinitions: ToolDefinition[] = [
  {
    name: "world_query",
    description:
      "Search Marrow's world model for entities (people, projects, goals, facts) remembered across sessions. Use to recall context about a person, project, or topic.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search term — name, keyword, or topic" },
        type: {
          type: "string",
          description: "Filter by entity type",
          enum: ["project", "person", "goal", "pattern", "fact"],
        },
      },
      required: ["query"],
    },
  },
  {
    name: "world_remember",
    description:
      "Store or update a durable fact about a person, project, goal, or pattern in the world model. Use when the user tells you something important to remember about their world.",
    parameters: {
      type: "object",
      properties: {
        type: {
          type: "string",
          description: "Entity type",
          enum: ["project", "person", "goal", "pattern", "fact"],
        },
        name: { type: "string", description: "Name of the entity" },
        status: {
          type: "string",
          description: "Status: active, blocked, done, pursuing, paused",
        },
        details: {
          type: "string",
          description: "Additional context to store (role, blockers, next steps, etc.)",
        },
      },
      required: ["type", "name"],
    },
  },
]

export async function executeWorldModelTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  if (name === "world_query") {
    const query = input.query as string
    const typeFilter = input.type as string | undefined
    const results = worldModel.search(query, typeFilter)

    if (!results.length) {
      return { success: true, data: { results: [], message: `Nothing found matching "${query}"` } }
    }

    return {
      success: true,
      data: {
        results: results.slice(0, 10).map(e => ({
          name: e.name,
          type: e.type,
          status: e.status,
          role: e.role,
          email: e.email,
          blockers: e.blockers,
          nextActions: e.nextActions,
          attributes: e.attributes,
          mentions: e.mentions,
        })),
      },
    }
  }

  if (name === "world_remember") {
    const entity = worldModel.upsert({
      name: input.name as string,
      type: input.type as EntityType,
      ...(typeof input.status === "string" ? { status: input.status } : {}),
      attributes: input.details ? { notes: input.details as string } : {},
    })
    return {
      success: true,
      data: { stored: entity.name, type: entity.type, status: entity.status },
    }
  }

  return { success: false, error: `Unknown world model tool: ${name}` }
}
