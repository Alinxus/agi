import type { RiskLevel, ToolDefinition } from "../../../protocol/types.js"

export type ToolCapability =
  | "computer"
  | "browser"
  | "files"
  | "code"
  | "memory"
  | "skills"
  | "communication"
  | "calendar"
  | "media"
  | "system"
  | "automation"
  | "background"
  | "creative"
  | "life"
  | "teaching"
  | "staging"
  | "dynamic"

export interface ToolMetadata {
  name: string
  description: string
  capabilities: ToolCapability[]
  risk: RiskLevel
  mutates: boolean
  requiresNetwork: boolean
  externalParty: boolean
  preconditions: string[]
  sideEffects: string[]
  verification: string
  undo: string
}

export interface ToolRegistryEntry extends ToolMetadata {
  definition: ToolDefinition
}

export class ToolRegistry {
  private readonly entries = new Map<string, ToolRegistryEntry>()

  constructor(definitions: ToolDefinition[], riskByName: Record<string, RiskLevel>) {
    for (const definition of definitions) {
      const risk = riskByName[definition.name] ?? "medium"
      const sideEffects = inferSideEffects(definition.name, risk)
      this.entries.set(definition.name, {
        definition,
        name: definition.name,
        description: definition.description,
        capabilities: inferCapabilities(definition.name, definition.description),
        risk,
        mutates: risk !== "low" || sideEffects.length > 0,
        requiresNetwork: inferRequiresNetwork(definition.name),
        externalParty: inferExternalParty(definition.name),
        preconditions: inferPreconditions(definition.name),
        sideEffects,
        verification: inferVerificationStrategy(definition.name),
        undo: inferUndoStrategy(definition.name, risk),
      })
    }
  }

  get(name: string): ToolRegistryEntry | undefined {
    return this.entries.get(name)
  }

  risk(name: string): RiskLevel {
    return this.get(name)?.risk ?? "medium"
  }

  byCapability(capability: ToolCapability): ToolRegistryEntry[] {
    return [...this.entries.values()].filter((entry) => entry.capabilities.includes(capability))
  }

  all(): ToolRegistryEntry[] {
    return [...this.entries.values()]
  }
}

export function buildToolRegistry(
  definitions: ToolDefinition[],
  riskByName: Record<string, RiskLevel>
): ToolRegistry {
  return new ToolRegistry(definitions, riskByName)
}

export function inferCapabilities(name: string, description = ""): ToolCapability[] {
  const hay = `${name} ${description}`.toLowerCase()
  const capabilities = new Set<ToolCapability>()
  if (/\b(screen|mouse|keyboard|app_|window_|computer|clipboard|click|type|scroll)\b/.test(hay)) capabilities.add("computer")
  if (/\b(browser|web|url|search|browse)\b/.test(hay)) capabilities.add("browser")
  if (/\b(file|dir|document|patch|diff|artifact)\b/.test(hay)) capabilities.add("files")
  if (/\b(code|git|test|diagnostic|shell|execute_code|project)\b/.test(hay)) capabilities.add("code")
  if (/\b(memory|profile|world|session|remember|recall)\b/.test(hay)) capabilities.add("memory")
  if (/\b(skill)\b/.test(hay)) capabilities.add("skills")
  if (/\b(email|message|send)\b/.test(hay)) capabilities.add("communication")
  if (/\b(calendar|schedule|event)\b/.test(hay)) capabilities.add("calendar")
  if (/\b(media|volume|music|audio|speech)\b/.test(hay)) capabilities.add("media")
  if (/\b(system|process|power|wifi|silence|snooze|attention)\b/.test(hay)) capabilities.add("system")
  if (/\b(operator|agent|mission|watch|cron|background)\b/.test(hay)) capabilities.add("background")
  if (/\b(resolve|premiere|photoshop|image|video|creative)\b/.test(hay)) capabilities.add("creative")
  if (/\b(life|goal|followup|conversation)\b/.test(hay)) capabilities.add("life")
  if (/\b(teach|lesson|card_flow|card)\b/.test(hay)) capabilities.add("teaching")
  if (/\b(stage|staged)\b/.test(hay)) capabilities.add("staging")
  if (/\b(dynamic|mcp|register_tool)\b/.test(hay)) capabilities.add("dynamic")
  if (capabilities.size === 0) capabilities.add("automation")
  return [...capabilities]
}

function inferPreconditions(name: string): string[] {
  if (name.includes("email")) return ["Email credentials are configured.", "User intent is clear."]
  if (name.includes("calendar")) return ["Calendar credentials are configured.", "Date/time details are unambiguous."]
  if (name.includes("browser")) return ["Network is available for web actions."]
  if (name.includes("resolve") || name.includes("premiere") || name.includes("photoshop")) return ["Target creative app is open with the intended project active."]
  if (["write_file", "edit_file", "patch", "apply_diff"].includes(name)) return ["Target path is known.", "Current file contents have been inspected."]
  if (name === "stage_artifact") return ["Artifact content is ready for user review."]
  return []
}

function inferSideEffects(name: string, risk: RiskLevel): string[] {
  if (["read_file", "list_dir", "code_search", "memory_query", "skill_view", "skill_search", "screenshot", "screen_grid", "find_element", "find_grid_cell"].includes(name)) return []
  if (name === "open_url") return ["Browser state may change."]
  if (name.includes("send") || name === "email_send") return ["External communication may be sent."]
  if (name.includes("delete") || name === "memory_delete") return ["Data may be deleted."]
  if (["write_file", "edit_file", "patch", "apply_diff", "create_document"].includes(name)) return ["Local files may change."]
  if (name === "stage_artifact") return ["A local review artifact may be created under ~/.marrow/staged."]
  if (["mouse_click", "keyboard_type", "computer_use", "browser_use"].includes(name)) return ["UI state may change."]
  if (name.includes("calendar_create")) return ["Calendar may be modified."]
  if (risk === "low") return []
  return ["Local or app state may change."]
}

function inferRequiresNetwork(name: string): boolean {
  return /\b(browser|web_search|email|calendar|send_message|mcp|image_generate)\b/.test(name)
}

function inferExternalParty(name: string): boolean {
  return /\b(email_send|send_message|calendar_create_event|browser_use|browser_navigate)\b/.test(name)
}

function inferUndoStrategy(name: string, risk: RiskLevel): string {
  if (name === "stage_artifact") return "Dismiss or delete the staged artifact."
  if (["write_file", "edit_file", "delete_file", "patch"].includes(name)) return "Use audit undo payload when available."
  if (risk === "high") return "Stage first; require explicit approval; document manual rollback."
  return "Verify state and reverse with the corresponding tool when possible."
}

function inferVerificationStrategy(name: string): string {
  if (["run_tests", "get_diagnostics"].includes(name)) return "Check command result and diagnostics output."
  if (["write_file", "edit_file", "patch", "apply_diff"].includes(name)) return "Read the changed file and run relevant diagnostics/tests."
  if (name.includes("email")) return "Confirm draft/send result and recipients."
  if (name.includes("calendar")) return "Read calendar event back after creation."
  if (name.includes("resolve") || name.includes("premiere")) return "Capture before/after project or timeline evidence."
  if (name === "stage_artifact") return "Read staged artifact path and confirm it contains reviewable content."
  return "Inspect returned ToolResult success/data/error."
}
