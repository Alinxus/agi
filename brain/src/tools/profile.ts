import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import {
  createProfileFromTemplate,
  deleteProfile,
  getActiveProfile,
  getProfile,
  listProfileTemplates,
  listProfiles,
  setActiveProfile,
  upsertProfile,
  type UpsertProfileInput,
  type ProfileKind,
} from "../memory/profiles.js"

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.map(String).map((s) => s.trim()).filter(Boolean)
}

function kind(value: unknown): ProfileKind | undefined {
  return value === "person" || value === "use_case" ? value : undefined
}

export const profileToolDefinitions: ToolDefinition[] = [
  {
    name: "profile",
    description:
      "Manage the active person/use-case profile that shapes Marrow's behavior. Use when the user wants Marrow tuned for a role, workflow, client, friend, family member, project mode, or audience.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "templates", "create_from_template", "get", "create", "update", "activate", "deactivate", "delete"],
          description: "Profile operation",
        },
        id: { type: "string", description: "Profile id or label" },
        templateId: { type: "string", description: "Built-in template id, such as startup-founder" },
        kind: { type: "string", enum: ["person", "use_case"], description: "What the profile represents" },
        label: { type: "string", description: "Human-readable profile name" },
        summary: { type: "string", description: "One concise paragraph describing the person/use case" },
        triggers: { type: "array", items: { type: "string" }, description: "Situations where this profile should be used" },
        instructions: { type: "array", items: { type: "string" }, description: "Standing response/behavior rules" },
        priorities: { type: "array", items: { type: "string" }, description: "What to optimize for in this profile" },
        boundaries: { type: "array", items: { type: "string" }, description: "Things to avoid or approval boundaries" },
        toolPolicy: { type: "array", items: { type: "string" }, description: "Tool preferences, required checks, or default workflows" },
        playbooks: { type: "array", items: { type: "string" }, description: "Reusable workflows this profile should reach for" },
        artifacts: { type: "array", items: { type: "string" }, description: "Outputs this profile should naturally create or stage" },
        metrics: { type: "array", items: { type: "string" }, description: "Metrics or signals this profile should optimize and inspect" },
        activate: { type: "boolean", description: "Set this profile active after create/update" },
      },
      required: ["action"],
    },
  },
]

export async function executeProfileTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const action = String(input["action"] ?? "").toLowerCase()

  if (action === "list") {
    return { success: true, data: { active: getActiveProfile()?.id ?? null, profiles: listProfiles() } }
  }

  if (action === "templates") {
    return { success: true, data: { templates: listProfileTemplates() } }
  }

  if (action === "create_from_template") {
    const templateId = String(input["templateId"] ?? input["id"] ?? "").trim()
    if (!templateId) return { success: false, error: "profile create_from_template requires templateId" }
    const profile = createProfileFromTemplate(templateId, input["activate"] === true)
    return profile
      ? { success: true, data: { profile, active: getActiveProfile()?.id ?? null } }
      : { success: false, error: `Profile template not found: ${templateId}` }
  }

  if (action === "get") {
    const id = String(input["id"] ?? "").trim()
    if (!id) return { success: false, error: "profile get requires id" }
    const profile = getProfile(id)
    return profile ? { success: true, data: profile } : { success: false, error: `Profile not found: ${id}` }
  }

  if (action === "create" || action === "update") {
    const id = String(input["id"] ?? "").trim()
    const label = String(input["label"] ?? "").trim()
    if (action === "update" && !id) return { success: false, error: "profile update requires id" }
    if (action === "create" && !id && !label) return { success: false, error: "profile create requires label or id" }

    const nextKind = kind(input["kind"])
    const triggers = stringList(input["triggers"])
    const instructions = stringList(input["instructions"])
    const priorities = stringList(input["priorities"])
    const boundaries = stringList(input["boundaries"])
    const toolPolicy = stringList(input["toolPolicy"])
    const playbooks = stringList(input["playbooks"])
    const artifacts = stringList(input["artifacts"])
    const metrics = stringList(input["metrics"])
    const update: UpsertProfileInput = {
      activate: input["activate"] === true,
      ...(id ? { id } : {}),
      ...(nextKind ? { kind: nextKind } : {}),
      ...(label ? { label } : {}),
      ...(typeof input["summary"] === "string" ? { summary: String(input["summary"]).trim() } : {}),
      ...(triggers ? { triggers } : {}),
      ...(instructions ? { instructions } : {}),
      ...(priorities ? { priorities } : {}),
      ...(boundaries ? { boundaries } : {}),
      ...(toolPolicy ? { toolPolicy } : {}),
      ...(playbooks ? { playbooks } : {}),
      ...(artifacts ? { artifacts } : {}),
      ...(metrics ? { metrics } : {}),
    }
    const profile = upsertProfile(update)
    return { success: true, data: { profile, active: getActiveProfile()?.id ?? null } }
  }

  if (action === "activate") {
    const id = String(input["id"] ?? "").trim()
    if (!id) return { success: false, error: "profile activate requires id" }
    const profile = setActiveProfile(id)
    return profile ? { success: true, data: { active: profile } } : { success: false, error: `Profile not found: ${id}` }
  }

  if (action === "deactivate") {
    setActiveProfile(null)
    return { success: true, data: { active: null } }
  }

  if (action === "delete") {
    const id = String(input["id"] ?? "").trim()
    if (!id) return { success: false, error: "profile delete requires id" }
    const deleted = deleteProfile(id)
    return deleted ? { success: true, data: { deleted: id } } : { success: false, error: `Profile not found: ${id}` }
  }

  return { success: false, error: `Unknown profile action: ${action}` }
}
