import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { behavior } from "../brain/behavior.js"
import { listSkills } from "../agent/skills.js"
import { listJobs } from "../cron/jobs.js"
import { config } from "../config.js"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"

let _toolCount = 0
export function setIntrospectToolCount(n: number): void { _toolCount = n }

const _startTime = Date.now()

export const introspectToolDefinitions: ToolDefinition[] = [
  {
    name: "introspect",
    description: "Return a complete self-picture: model, tool/skill/memory counts, cron jobs, behavior state (silence/snooze/attention), uptime, custom capabilities. Call before any self-improvement task.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "set_capability",
    description: "Rewrite Marrow's custom capabilities section — injected into every system prompt turn. Use to add persistent behavioral rules, workflow instructions, or domain knowledge to yourself.",
    parameters: {
      type: "object",
      properties: {
        content: { type: "string", description: "Full replacement text for ~/.marrow/custom_capabilities.md. Use markdown." },
      },
      required: ["content"],
    },
  },
]

const marrowDir = path.join(os.homedir(), ".marrow")
const capFile   = path.join(marrowDir, "custom_capabilities.md")

export async function executeIntrospectTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (name === "set_capability") {
    const content = (input["content"] as string | undefined) ?? ""
    await fs.mkdir(marrowDir, { recursive: true })
    await fs.writeFile(capFile, content, "utf8")
    return { success: true, data: "Custom capabilities updated. Takes effect on next agent turn." }
  }

  if (name === "introspect") {
    const skills = listSkills()
    const jobs   = listJobs()

    let factCount = 0
    try {
      const mem = await fs.readFile(path.join(marrowDir, "MEMORY.md"), "utf8")
      factCount = (mem.match(/^## /gm) ?? []).length
    } catch { /* no memory file yet */ }

    let dynamicCount = 0
    let dynamicNames: string[] = []
    try {
      const dynDir = path.join(marrowDir, "dynamic_tools")
      const files = await fs.readdir(dynDir)
      const defs = files.filter((f) => f.endsWith(".def.json"))
      dynamicCount = defs.length
      dynamicNames = defs.map((f) => f.replace(".def.json", ""))
    } catch { /* no dynamic tools yet */ }

    const customCap = await fs.readFile(capFile, "utf8").catch(() => "(none)")

    const uptimeSec = Math.round((Date.now() - _startTime) / 1000)
    const h = Math.floor(uptimeSec / 3600)
    const m = Math.floor((uptimeSec % 3600) / 60)
    const uptime = h > 0 ? `${h}h ${m}m` : `${m}m`

    return {
      success: true,
      data: {
        identity:     "Marrow",
        model:        config.defaultModel,
        uptime,
        built_in_tools:  _toolCount,
        dynamic_tools:   { count: dynamicCount, names: dynamicNames },
        skills:          { count: skills.length, names: skills.map((s) => s.name) },
        cron_jobs:       { total: jobs.length, active: jobs.filter((j) => j.enabled && j.state === "scheduled").length },
        memory_facts:    factCount,
        behavior:        behavior.snapshot(),
        voice_enabled:   config.voiceEnabled,
        custom_capabilities: customCap,
      },
    }
  }

  return { success: false, error: `Unknown introspect tool: ${name}` }
}

export async function loadCustomCapabilities(): Promise<string> {
  try {
    const content = await fs.readFile(capFile, "utf8")
    return content.trim() ? `\n## CUSTOM CAPABILITIES (self-written)\n${content}` : ""
  } catch { return "" }
}
