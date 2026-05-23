// Cron job storage and schedule parsing.
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "fs"
import { join } from "path"
import { homedir } from "os"
import { Cron } from "croner"

const CRON_DIR = join(homedir(), ".marrow", "cron")
const JOBS_FILE = join(CRON_DIR, "jobs.json")
const OUTPUT_DIR = join(CRON_DIR, "output")
const ONESHOT_GRACE_SECONDS = 120

export interface JobSchedule {
  kind: "once" | "interval" | "cron"
  minutes?: number
  expr?: string
  run_at?: string
  display?: string
}

export interface Job {
  id: string
  name: string
  prompt: string
  skills: string[]
  schedule: JobSchedule
  schedule_display: string
  repeat: { times: number | null; completed: number }
  enabled: boolean
  state: "scheduled" | "paused" | "completed" | "error"
  created_at: string
  next_run_at: string | null
  last_run_at: string | null
  last_status: string | null
  last_error: string | null
  deliver: string
  workdir: string | null
  model: string | null
}

function ensureDir(): void {
  if (!existsSync(CRON_DIR)) mkdirSync(CRON_DIR, { recursive: true })
  if (!existsSync(OUTPUT_DIR)) mkdirSync(OUTPUT_DIR, { recursive: true })
}

function parseDuration(s: string): number {
  s = s.trim().toLowerCase()
  const m = s.match(/^(\d+)\s*(m|min|mins|h|hr|hrs|d|day|days)$/)
  if (!m) throw new Error("Invalid duration: " + s)
  const value = parseInt(m[1] as string, 10)
  const unit = (m[2] as string)[0] as string
  const multipliers: Record<string, number> = { m: 1, h: 60, d: 1440 }
  return value * (multipliers[unit] ?? 1)
}

export function parseSchedule(schedule: string): JobSchedule {
  const s = schedule.trim()
  const lower = s.toLowerCase()
  if (lower.startsWith("every ")) {
    const minutes = parseDuration(s.slice(6))
    return { kind: "interval", minutes, display: "every " + minutes + "m" }
  }
  const parts = s.split(/\s+/)
  if (parts.length >= 5 && parts.slice(0, 5).every((p) => /^[\d*\-,/]+$/.test(p))) {
    try { new Cron(s); return { kind: "cron", expr: s, display: s } } catch { /* fall through */ }
  }
  if (s.includes("T") || /^\d{4}-\d{2}-\d{2}/.test(s)) {
    const dt = new Date(s)
    if (!isNaN(dt.getTime())) return { kind: "once", run_at: dt.toISOString(), display: "once at " + dt.toLocaleString() }
  }
  try {
    const minutes = parseDuration(s)
    const runAt = new Date(Date.now() + minutes * 60_000)
    return { kind: "once", run_at: runAt.toISOString(), display: "once in " + s }
  } catch { /* fall through */ }
  throw new Error("Invalid schedule: " + s)
}

function computeNextRun(schedule: JobSchedule, lastRunAt?: string | null): string | null {
  const now = new Date()
  if (schedule.kind === "once") {
    if (!schedule.run_at || lastRunAt) return null
    const runAt = new Date(schedule.run_at)
    if (runAt >= new Date(now.getTime() - ONESHOT_GRACE_SECONDS * 1000)) return schedule.run_at
    return null
  }
  if (schedule.kind === "interval" && schedule.minutes) {
    const base = lastRunAt ? new Date(lastRunAt) : now
    return new Date(base.getTime() + schedule.minutes * 60_000).toISOString()
  }
  if (schedule.kind === "cron" && schedule.expr) {
    try {
      const base = lastRunAt ? new Date(lastRunAt) : now
      const cron = new Cron(schedule.expr, { startAt: new Date(base.getTime() + 1000) })
      const next = cron.nextRun()
      return next ? next.toISOString() : null
    } catch { return null }
  }
  return null
}

function computeGraceSeconds(schedule: JobSchedule): number {
  const MIN_GRACE = 120, MAX_GRACE = 7200
  if (schedule.kind === "interval" && schedule.minutes) {
    return Math.max(MIN_GRACE, Math.min(Math.floor(schedule.minutes * 30), MAX_GRACE))
  }
  if (schedule.kind === "cron" && schedule.expr) {
    try {
      const cron = new Cron(schedule.expr)
      const first = cron.nextRun()
      const second = first ? cron.nextRun(new Date(first.getTime() + 1000)) : null
      if (first && second) {
        const period = Math.floor((second.getTime() - first.getTime()) / 1000)
        return Math.max(MIN_GRACE, Math.min(Math.floor(period / 2), MAX_GRACE))
      }
    } catch { /* fall through */ }
  }
  return MIN_GRACE
}

export function loadJobs(): Job[] {
  ensureDir()
  if (!existsSync(JOBS_FILE)) return []
  try { return JSON.parse(readFileSync(JOBS_FILE, "utf-8")).jobs ?? [] } catch { return [] }
}

export function saveJobs(jobs: Job[]): void {
  ensureDir()
  const tmp = JOBS_FILE + ".tmp"
  writeFileSync(tmp, JSON.stringify({ jobs, updated_at: new Date().toISOString() }, null, 2))
  renameSync(tmp, JOBS_FILE)
}

export function createJob(opts: {
  prompt: string; schedule: string; name?: string; repeat?: number | null
  deliver?: string; skills?: string[]; workdir?: string | null; model?: string | null
}): Job {
  const parsed = parseSchedule(opts.schedule)
  const id = Math.random().toString(16).slice(2, 14)
  const now = new Date().toISOString()
  const repeatTimes = opts.repeat ?? (parsed.kind === "once" ? 1 : null)
  const job: Job = {
    id,
    name: opts.name ?? opts.prompt.slice(0, 50),
    prompt: opts.prompt,
    skills: opts.skills ?? [],
    schedule: parsed,
    schedule_display: parsed.display ?? opts.schedule,
    repeat: { times: repeatTimes, completed: 0 },
    enabled: true,
    state: "scheduled",
    created_at: now,
    next_run_at: computeNextRun(parsed),
    last_run_at: null,
    last_status: null,
    last_error: null,
    deliver: opts.deliver ?? "local",
    workdir: opts.workdir ?? null,
    model: opts.model ?? null,
  }
  const jobs = loadJobs()
  jobs.push(job)
  saveJobs(jobs)
  return job
}

export function getJob(id: string): Job | null { return loadJobs().find((j) => j.id === id) ?? null }
export function listJobs(includeDisabled = false): Job[] {
  const jobs = loadJobs(); return includeDisabled ? jobs : jobs.filter((j) => j.enabled)
}

export function updateJob(id: string, updates: Record<string, unknown>): Job | null {
  const jobs = loadJobs()
  const idx = jobs.findIndex((j) => j.id === id)
  if (idx === -1) return null
  const existing = jobs[idx] as Job
  const updated: Job = { ...existing, ...(updates as Partial<Job>) }
  if (typeof updates["schedule"] === "string") {
    const parsed = parseSchedule(updates["schedule"])
    updated.schedule = parsed
    updated.schedule_display = parsed.display ?? updated.schedule_display
    if (updated.state !== "paused") updated.next_run_at = computeNextRun(parsed)
  }
  if (updated.enabled && updated.state !== "paused" && !updated.next_run_at) {
    updated.next_run_at = computeNextRun(updated.schedule)
  }
  jobs[idx] = updated
  saveJobs(jobs)
  return updated
}

export function pauseJob(id: string): Job | null { return updateJob(id, { enabled: false, state: "paused" }) }
export function resumeJob(id: string): Job | null {
  const job = getJob(id)
  return job ? updateJob(id, { enabled: true, state: "scheduled", next_run_at: computeNextRun(job.schedule) }) : null
}
export function triggerJob(id: string): Job | null {
  return updateJob(id, { enabled: true, state: "scheduled", next_run_at: new Date().toISOString() })
}
export function removeJob(id: string): boolean {
  const jobs = loadJobs()
  const filtered = jobs.filter((j) => j.id !== id)
  if (filtered.length === jobs.length) return false
  saveJobs(filtered); return true
}

export function markJobRun(id: string, success: boolean, error?: string | null): void {
  const jobs = loadJobs()
  const job = jobs.find((j) => j.id === id)
  if (!job) return
  job.last_run_at = new Date().toISOString()
  job.last_status = success ? "ok" : "error"
  job.last_error = success ? null : (error ?? null)
  if (job.repeat.times != null) {
    job.repeat.completed++
    if (job.repeat.completed >= job.repeat.times) { saveJobs(jobs.filter((j) => j.id !== id)); return }
  }
  job.next_run_at = computeNextRun(job.schedule, job.last_run_at)
  if (job.next_run_at === null) {
    job.state = job.schedule.kind === "once" ? "completed" : "error"
    if (job.state === "error" && !job.last_error) job.last_error = "Failed to compute next run"
  } else if (job.state !== "paused") { job.state = "scheduled" }
  saveJobs(jobs)
}

export function advanceNextRun(id: string): boolean {
  const jobs = loadJobs()
  const job = jobs.find((j) => j.id === id)
  if (!job || job.schedule.kind === "once") return false
  const now = new Date().toISOString()
  const next = computeNextRun(job.schedule, now)
  if (next && next !== job.next_run_at) { job.next_run_at = next; saveJobs(jobs); return true }
  return false
}

export function getDueJobs(): Job[] {
  const now = new Date()
  const jobs = loadJobs()
  const due: Job[] = []
  for (const job of jobs) {
    if (!job.enabled) continue
    if (!job.next_run_at) {
      const recovered = computeNextRun(job.schedule, job.last_run_at)
      if (recovered) job.next_run_at = recovered; else continue
    }
    const nextRun = new Date(job.next_run_at)
    if (nextRun <= now) {
      if (job.schedule.kind !== "once") {
        const grace = computeGraceSeconds(job.schedule)
        const overdue = (now.getTime() - nextRun.getTime()) / 1000
        if (overdue > grace) {
          const newNext = computeNextRun(job.schedule, now.toISOString())
          if (newNext) { job.next_run_at = newNext; saveJobs(jobs) }
          continue
        }
      }
      due.push(job)
    }
  }
  return due
}

export function saveJobOutput(jobId: string, output: string): string {
  ensureDir()
  const jobDir = join(OUTPUT_DIR, jobId)
  if (!existsSync(jobDir)) mkdirSync(jobDir, { recursive: true })
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)
  const file = join(jobDir, timestamp + ".md")
  writeFileSync(file, output)
  return file
}
