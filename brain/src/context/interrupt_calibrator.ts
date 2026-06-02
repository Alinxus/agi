// Proactivity calibration — track which surfaces the user responds to vs ignores.
// Computes a response-rate score per (hour-of-day, app-context, topic-type).
// Reactions scoring below threshold get suppressed.

import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { recordInterruptSurface, recordInterruptResponse } from "../spine/db.js"

interface SurfaceRecord {
  ts: number
  topic: string
  app: string
  hour: number
  responded: boolean
}

const DATA_PATH = path.join(os.homedir(), ".marrow", "interrupt_calibration.jsonl")
const THRESHOLD = 0.45  // suppress if response rate below 45% in similar context
const MIN_SAMPLES = 3   // learn faster; noisy proactivity is expensive trust-wise

let _records: SurfaceRecord[] = []
let _loaded = false

async function load(): Promise<void> {
  if (_loaded) return
  _loaded = true
  try {
    const text = await fs.readFile(DATA_PATH, "utf8")
    _records = text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    // Keep last 500 records
    if (_records.length > 500) _records = _records.slice(-500)
  } catch { _records = [] }
}

async function append(record: SurfaceRecord): Promise<void> {
  _records.push(record)
  await fs.mkdir(path.dirname(DATA_PATH), { recursive: true })
  await fs.appendFile(DATA_PATH, JSON.stringify(record) + "\n", "utf8").catch(() => {})
}

// Record that a proactive surface was shown
export async function recordSurface(topic: string, app: string): Promise<string> {
  await load()
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const record: SurfaceRecord = { ts: Date.now(), topic, app, hour: new Date().getHours(), responded: false }
  await append(record)
  return recordInterruptSurface(topic, app) || id
}

// Record that the user responded to a proactive surface
export async function recordResponse(topic: string, usefulnessScore = 1): Promise<void> {
  await load()
  // Mark most recent matching unresponded record
  for (let i = _records.length - 1; i >= 0; i--) {
    const rec = _records[i]
    if (rec && !rec.responded && (rec.topic === topic || topic === "_any") && Date.now() - rec.ts < 120_000) {
      rec.responded = true
      const text = _records.map((r) => JSON.stringify(r)).join("\n") + "\n"
      await fs.writeFile(DATA_PATH, text, "utf8").catch(() => {})
      break
    }
  }
  recordInterruptResponse(topic, usefulnessScore)
}

// Should we surface a proactive reaction right now?
export async function shouldSurface(topic: string, app: string): Promise<boolean> {
  await load()
  const hour = new Date().getHours()
  const topicFamily = (topic.split("_")[0]) ?? topic

  // Find similar records: same hour window (±1h) and same topic family
  const similar = _records.filter((r): r is SurfaceRecord =>
    r !== undefined && Math.abs(r.hour - hour) <= 1 && r.topic.startsWith(topicFamily)
  )

  if (similar.length < MIN_SAMPLES) return true  // not enough data — allow
  const responseRate = similar.filter((r) => r.responded).length / similar.length
  return responseRate >= THRESHOLD
}

// Get calibration summary for introspect
export async function getCalibrationSummary(): Promise<Record<string, unknown>> {
  await load()
  const total = _records.length
  const responded = _records.filter((r) => r.responded).length
  return {
    total_surfaces: total,
    response_rate: total > 0 ? Math.round(responded / total * 100) : 0,
    suppression_threshold_pct: Math.round(THRESHOLD * 100),
  }
}
