// Stage First tools: prepare artifacts without performing external-world actions.

import type { ToolDefinition, ToolResult, RiskLevel } from "../../../protocol/types.js"
import {
  createStagedArtifact,
  listStagedArtifacts,
  updateStagedArtifactStatus,
  type StagedArtifactRecord,
} from "../spine/db.js"

const artifactKinds = ["draft", "plan", "diff", "script", "warning", "creative_edit", "deploy_plan", "note"]
const artifactStatuses = ["staged", "approved", "applied", "dismissed"]

export const stagingToolDefinitions: ToolDefinition[] = [
  {
    name: "stage_artifact",
    description: "Create a local staged artifact for user review before any risky/external action.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: artifactKinds },
        title: { type: "string" },
        body: { type: "string" },
        risk: { type: "string", enum: ["low", "medium", "high"] },
        source: { type: "string" },
      },
      required: ["kind", "title", "body"],
    },
  },
  {
    name: "list_staged_artifacts",
    description: "List staged artifacts waiting for review or recently approved/applied.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: artifactStatuses },
        limit: { type: "number" },
      },
      required: [],
    },
  },
  {
    name: "update_staged_artifact",
    description: "Mark a staged artifact as approved, applied, or dismissed.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        status: { type: "string", enum: artifactStatuses },
      },
      required: ["id", "status"],
    },
  },
]

export async function executeStagingTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (name === "stage_artifact") {
    const kind = normalizeKind(input["kind"])
    const title = String(input["title"] ?? "Staged artifact")
    const body = String(input["body"] ?? "")
    const risk = normalizeRisk(input["risk"])
    const source = String(input["source"] ?? "agent")
    if (!body.trim()) return { success: false, error: "body is required" }
    const staged = createStagedArtifact({
      kind,
      title,
      body,
      risk,
      source,
      status: "staged",
    })
    return { success: true, data: staged }
  }

  if (name === "list_staged_artifacts") {
    const status = normalizeStatus(input["status"])
    const limit = Math.max(1, Math.min(100, Number(input["limit"] ?? 20)))
    return { success: true, data: { artifacts: listStagedArtifacts(status, limit) } }
  }

  if (name === "update_staged_artifact") {
    const id = String(input["id"] ?? "")
    const status = normalizeStatus(input["status"])
    if (!id) return { success: false, error: "id is required" }
    const ok = updateStagedArtifactStatus(id, status)
    return ok ? { success: true, data: { id, status } } : { success: false, error: `No staged artifact found with id ${id}` }
  }

  return { success: false, error: `Unknown staging tool: ${name}` }
}

function normalizeKind(value: unknown): StagedArtifactRecord["kind"] {
  const raw = String(value ?? "note")
  return artifactKinds.includes(raw) ? raw as StagedArtifactRecord["kind"] : "note"
}

function normalizeStatus(value: unknown): StagedArtifactRecord["status"] {
  const raw = String(value ?? "staged")
  return artifactStatuses.includes(raw) ? raw as StagedArtifactRecord["status"] : "staged"
}

function normalizeRisk(value: unknown): RiskLevel {
  const raw = String(value ?? "medium")
  return raw === "low" || raw === "medium" || raw === "high" ? raw : "medium"
}

