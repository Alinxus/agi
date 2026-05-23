import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { getMission, listMissions, resumeMission, startMission, stopMission } from "../tasks/missions.js"
import { config } from "../config.js"

let missionSessionId = "default"
let missionModel = config.defaultModel

export function setMissionContext(sessionId: string, model: string): void {
  missionSessionId = sessionId
  missionModel = model
}

export const missionToolDefinitions: ToolDefinition[] = [
  {
    name: "mission",
    description:
      "Create, inspect, resume, or stop a long-running background mission. Use this for work that may take many minutes/hours, needs persistence, or should continue without blocking chat.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["start", "list", "status", "stop", "resume"], description: "Mission operation" },
        goal: { type: "string", description: "Goal for action=start" },
        context: { type: "string", description: "Extra context for action=start" },
        missionId: { type: "string", description: "Mission id for status/stop/resume" },
        limit: { type: "number", description: "Max missions to list" },
      },
      required: ["action"],
    },
  },
]

export async function executeMissionTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const action = String(input["action"] ?? "").toLowerCase()

  if (action === "start") {
    const goal = String(input["goal"] ?? "").trim()
    if (!goal) return { success: false, error: "mission start requires goal" }
    const mission = await startMission({
      goal,
      context: String(input["context"] ?? ""),
      sessionId: missionSessionId,
      model: missionModel,
      history: [],
    })
    return { success: true, data: { missionId: mission.id, status: mission.status, goal: mission.goal } }
  }

  if (action === "list") {
    const limit = Math.max(1, Math.min(100, Number(input["limit"] ?? 20)))
    return { success: true, data: { missions: listMissions(limit) } }
  }

  if (action === "status") {
    const id = String(input["missionId"] ?? "")
    const mission = getMission(id)
    return mission ? { success: true, data: mission } : { success: false, error: "Mission not found: " + id }
  }

  if (action === "stop") {
    const id = String(input["missionId"] ?? "")
    const mission = stopMission(id)
    return mission ? { success: true, data: mission } : { success: false, error: "Mission not found: " + id }
  }

  if (action === "resume") {
    const id = String(input["missionId"] ?? "")
    const mission = await resumeMission(id)
    return mission ? { success: true, data: mission } : { success: false, error: "Mission not found: " + id }
  }

  return { success: false, error: "Unknown mission action: " + action }
}
