import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homedir } from "node:os"
import { v4 as uuidv4 } from "uuid"
import type { Message } from "../../../protocol/types.js"

export type MissionStatus = "queued" | "running" | "paused" | "stopped" | "done" | "failed" | "interrupted"

export interface MissionRecord {
  id: string
  goal: string
  context: string
  status: MissionStatus
  model: string
  sessionId: string
  createdAt: number
  updatedAt: number
  startedAt?: number
  completedAt?: number
  lastHeartbeatAt?: number
  steps?: number
  result?: string
  error?: string
  toolsUsed?: string[]
  resumable: boolean
}

const MISSIONS_FILE = join(homedir(), ".marrow", "missions.json")
const controllers = new Map<string, AbortController>()

function ensureStore(): void {
  const dir = dirname(MISSIONS_FILE)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  if (!existsSync(MISSIONS_FILE)) writeFileSync(MISSIONS_FILE, JSON.stringify({ missions: [] }, null, 2), "utf8")
}

export function loadMissions(): MissionRecord[] {
  ensureStore()
  try {
    const parsed = JSON.parse(readFileSync(MISSIONS_FILE, "utf8")) as { missions?: MissionRecord[] }
    return Array.isArray(parsed.missions) ? parsed.missions : []
  } catch {
    return []
  }
}

function saveMissions(missions: MissionRecord[]): void {
  ensureStore()
  writeFileSync(MISSIONS_FILE, JSON.stringify({ missions, updatedAt: Date.now() }, null, 2), "utf8")
}

function patchMission(id: string, patch: Partial<MissionRecord>): MissionRecord | null {
  const missions = loadMissions()
  const index = missions.findIndex((m) => m.id === id)
  if (index < 0) return null
  missions[index] = { ...missions[index], ...patch, updatedAt: Date.now() } as MissionRecord
  saveMissions(missions)
  return missions[index]
}

export function getMission(id: string): MissionRecord | null {
  return loadMissions().find((m) => m.id === id) ?? null
}

export function listMissions(limit = 20): MissionRecord[] {
  return loadMissions()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(1, limit))
}

export function recoverInterruptedMissions(): void {
  const missions = loadMissions()
  let changed = false
  for (const mission of missions) {
    if (mission.status === "running" || mission.status === "queued") {
      mission.status = "interrupted"
      mission.error = "Brain restarted or disconnected while mission was running."
      mission.updatedAt = Date.now()
      mission.resumable = true
      changed = true
    }
  }
  if (changed) saveMissions(missions)
}

export async function startMission(input: {
  goal: string
  context?: string
  sessionId: string
  model: string
  history?: Message[]
}): Promise<MissionRecord> {
  const mission: MissionRecord = {
    id: uuidv4(),
    goal: input.goal.trim(),
    context: input.context?.trim() ?? "",
    status: "queued",
    model: input.model,
    sessionId: input.sessionId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    resumable: true,
  }
  saveMissions([mission, ...loadMissions()])
  void runMission(mission.id, input.history ?? [])
  return mission
}

export async function resumeMission(id: string, history: Message[] = []): Promise<MissionRecord | null> {
  const mission = getMission(id)
  if (!mission) return null
  if (!["failed", "interrupted", "stopped", "paused"].includes(mission.status)) return mission
  patchMission(id, { status: "queued", error: "", resumable: true })
  void runMission(id, history)
  return getMission(id)
}

export function stopMission(id: string): MissionRecord | null {
  const controller = controllers.get(id)
  if (controller && !controller.signal.aborted) controller.abort()
  controllers.delete(id)
  return patchMission(id, { status: "stopped", completedAt: Date.now(), resumable: true })
}

async function runMission(id: string, history: Message[]): Promise<void> {
  const mission = getMission(id)
  if (!mission) return
  const controller = new AbortController()
  controllers.set(id, controller)
  patchMission(id, { status: "running", startedAt: Date.now(), lastHeartbeatAt: Date.now() })

  const heartbeat = setInterval(() => {
    patchMission(id, { lastHeartbeatAt: Date.now() })
  }, 15_000)
  heartbeat.unref?.()

  try {
    const { TaskExecutor } = await import("../agent/executor.js")
    const prompt = [
      "[Long-running mission mode]",
      "Work persistently toward the goal. Use tools, verify progress, and stop at approval boundaries.",
      "If blocked, record exactly what blocked you and what a future resume should try next.",
      "",
      `Goal: ${mission.goal}`,
      mission.context ? `Context:\n${mission.context}` : "",
    ].filter(Boolean).join("\n")
    const runner = new TaskExecutor({
      model: mission.model,
      history,
      sessionId: `mission-${mission.id}`,
      abortSignal: controller.signal,
      onStep: (step) => { patchMission(id, { steps: step, lastHeartbeatAt: Date.now() }) },
    })
    const result = await runner.run(prompt)
    if (controller.signal.aborted) return
    patchMission(id, {
      status: result.aborted ? "stopped" : "done",
      completedAt: Date.now(),
      steps: result.steps,
      result: result.finalText,
      toolsUsed: result.toolsUsed,
      resumable: Boolean(result.hitLimit),
    })
  } catch (err) {
    if (!controller.signal.aborted) {
      patchMission(id, {
        status: "failed",
        completedAt: Date.now(),
        error: String(err),
        resumable: true,
      })
    }
  } finally {
    clearInterval(heartbeat)
    controllers.delete(id)
  }
}
