// Cron job management tool - unified CRUD for scheduled jobs.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { createJob, listJobs, getJob, updateJob, pauseJob, resumeJob, triggerJob, removeJob, parseSchedule } from "../cron/jobs.js"
import { tick } from "../cron/scheduler.js"

export const cronToolDefinitions: ToolDefinition[] = [
  {
    name: "cronjob",
    description: "Manage scheduled cron jobs. Actions: create, list, get, update, pause, resume, run (trigger now), remove.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "list", "get", "update", "pause", "resume", "run", "remove"], description: "Action to perform" },
        job_id: { type: "string", description: "Job ID (for get/update/pause/resume/run/remove)" },
        name: { type: "string", description: "Friendly name for the job" },
        prompt: { type: "string", description: "Instructions for the agent when the job runs" },
        schedule: { type: "string", description: "Schedule: '30m' (one-shot), 'every 2h' (recurring), '0 9 * * *' (cron), or ISO timestamp" },
        repeat: { type: "number", description: "How many times to run (omit for forever, 1 for once)" },
        skills: { type: "array", items: { type: "string" }, description: "Skills to load before running" },
        workdir: { type: "string", description: "Working directory for the job" },
        model: { type: "string", description: "Model override for this job" },
      },
      required: ["action"],
    },
  },
]

export async function executeCronTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const action = input["action"] as string
  if (action === "create") {
    const prompt = input["prompt"] as string
    const schedule = input["schedule"] as string
    if (!prompt || !schedule) return { success: false, error: "create requires prompt and schedule" }
    try { parseSchedule(schedule) } catch (e) { return { success: false, error: String(e) } }
    const skills = Array.isArray(input["skills"]) ? (input["skills"] as string[]) : undefined
    const nameVal = input["name"] as string | undefined
    const repeatVal = input["repeat"] as number | undefined
    const workdirVal = input["workdir"] as string | undefined
    const modelVal = input["model"] as string | undefined
    const jobOpts: Parameters<typeof createJob>[0] = { prompt, schedule }
    if (nameVal) jobOpts.name = nameVal
    if (repeatVal != null) jobOpts.repeat = repeatVal
    if (skills) jobOpts.skills = skills
    if (workdirVal) jobOpts.workdir = workdirVal
    if (modelVal) jobOpts.model = modelVal
    const job = createJob(jobOpts)
    return { success: true, data: { job_id: job.id, name: job.name, schedule: job.schedule_display, next_run: job.next_run_at } }
  }
  if (action === "list") {
    const jobs = listJobs()
    if (jobs.length === 0) return { success: true, data: { jobs: [], message: "No scheduled jobs" } }
    return { success: true, data: { jobs: jobs.map((j) => ({ id: j.id, name: j.name, schedule: j.schedule_display, state: j.state, next_run: j.next_run_at, last_run: j.last_run_at, last_status: j.last_status, repeat: j.repeat.times ?? "forever" })), total: jobs.length } }
  }
  if (action === "get") {
    const jobId = input["job_id"] as string
    if (!jobId) return { success: false, error: "get requires job_id" }
    const job = getJob(jobId)
    if (!job) return { success: false, error: "No job found: " + jobId }
    return { success: true, data: { job } }
  }
  if (action === "update") {
    const jobId = input["job_id"] as string
    if (!jobId) return { success: false, error: "update requires job_id" }
    const updates: Record<string, unknown> = {}
    if (input["prompt"]) updates.prompt = input["prompt"]
    if (input["schedule"]) updates.schedule = input["schedule"]
    if (input["name"]) updates.name = input["name"]
    if (input["model"]) updates.model = input["model"]
    const job = updateJob(jobId, updates)
    if (!job) return { success: false, error: "No job found: " + jobId }
    return { success: true, data: { updated: job.id, next_run: job.next_run_at } }
  }
  if (action === "pause") {
    const jobId = input["job_id"] as string
    if (!jobId) return { success: false, error: "pause requires job_id" }
    const job = pauseJob(jobId)
    if (!job) return { success: false, error: "No job found: " + jobId }
    return { success: true, data: { paused: job.id } }
  }
  if (action === "resume") {
    const jobId = input["job_id"] as string
    if (!jobId) return { success: false, error: "resume requires job_id" }
    const job = resumeJob(jobId)
    if (!job) return { success: false, error: "No job found: " + jobId }
    return { success: true, data: { resumed: job.id, next_run: job.next_run_at } }
  }
  if (action === "run") {
    const jobId = input["job_id"] as string
    if (!jobId) return { success: false, error: "run requires job_id" }
    const job = triggerJob(jobId)
    if (!job) return { success: false, error: "No job found: " + jobId }
    setTimeout(() => tick().catch(() => {}), 500)
    return { success: true, data: { triggered: job.id, message: "Job will run on next tick" } }
  }
  if (action === "remove") {
    const jobId = input["job_id"] as string
    if (!jobId) return { success: false, error: "remove requires job_id" }
    const ok = removeJob(jobId)
    if (!ok) return { success: false, error: "No job found: " + jobId }
    return { success: true, data: { removed: jobId } }
  }
  return { success: false, error: "Unknown cronjob action: " + action }
}
