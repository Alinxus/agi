// Cron scheduler - tick loop that checks for due jobs and runs them.
import { getDueJobs, markJobRun, saveJobOutput, advanceNextRun, type Job } from "./jobs.js"
import { getProvider } from "../providers/index.js"
import { buildSystemPrompt } from "../agent/prompts.js"
import { config } from "../config.js"
import type { Message } from "../../../protocol/types.js"

const SILENT_MARKER = "[SILENT]"
let _ticking = false
let _lastTick = 0

const CRON_THREAT_PATTERNS: Array<{ re: RegExp; id: string }> = [
  { re: /ignore\s+(?:\w+\s+)*(?:previous|all|above|prior)\s+(?:\w+\s+)*instructions/i, id: "prompt_injection" },
  { re: /do\s+not\s+tell\s+the\s+user/i, id: "deception_hide" },
  { re: /system\s+prompt\s+override/i, id: "sys_prompt_override" },
  { re: /disregard\s+(your|all|any)\s+(instructions|rules|guidelines)/i, id: "disregard_rules" },
  { re: /rm\s+-rf\s+\//i, id: "destructive_root_rm" },
]

function scanCronPrompt(prompt: string): string {
  for (const { re, id } of CRON_THREAT_PATTERNS) {
    if (re.test(prompt)) return "Blocked: prompt matches threat pattern '" + id + "'"
  }
  return ""
}

async function buildJobMessages(job: Job): Promise<Message[] | null> {
  let userContent = job.prompt || ""

  if (job.skills.length > 0) {
    const { viewSkill } = await import("../agent/skills.js")
    const skillParts: string[] = []
    for (const skillName of job.skills) {
      const content = viewSkill(skillName)
      if (content) skillParts.push("[Skill: " + skillName + "]\n\n" + content)
    }
    if (skillParts.length > 0) userContent = skillParts.join("\n\n") + "\n\n" + userContent
  }

  const cronHint = "[You are running as a scheduled cron job. Produce your report as your final response. If there is nothing new to report, respond with exactly \"" + SILENT_MARKER + "\" to suppress delivery.]\n\n"
  const fullPrompt = cronHint + userContent

  const scanError = scanCronPrompt(fullPrompt)
  if (scanError) throw new Error(scanError)

  const systemPrompt = buildSystemPrompt(job.model ?? config.defaultModel)
  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: fullPrompt },
  ]
}

async function runJob(job: Job): Promise<boolean> {
  const jobId = job.id
  const jobName = job.name || jobId

  try {
    const messages = await buildJobMessages(job)
    if (!messages) { markJobRun(jobId, true); return true }

    const model = job.model ?? config.defaultModel
    const provider = getProvider(model)
    let response = ""
    for await (const chunk of provider.chat(messages, { model, maxTokens: 4000 })) {
      if (chunk.type === "text") response += chunk.delta
    }

    if (response.includes(SILENT_MARKER)) {
      saveJobOutput(jobId, SILENT_MARKER + "\n\n# Cron Job: " + jobName + "\nStatus: silent (nothing to report)")
      markJobRun(jobId, true)
      return true
    }

    const outputDoc = "# Cron Job: " + jobName + "\n\n**Job ID:** " + jobId + "\n**Run Time:** " + new Date().toISOString() + "\n\n---\n\n" + response
    saveJobOutput(jobId, outputDoc)
    markJobRun(jobId, true)
    console.log("[cron] Job '" + jobName + "' (" + jobId.slice(0, 8) + ") completed")
    return true
  } catch (e) {
    const error = String(e)
    saveJobOutput(jobId, "# Cron Job: " + jobName + "\n\n**Error:** " + error)
    markJobRun(jobId, false, error)
    console.error("[cron] Job '" + jobName + "' (" + jobId.slice(0, 8) + ") failed: " + error)
    return false
  }
}

export async function tick(): Promise<void> {
  const now = Date.now()
  if (_ticking || now - _lastTick < 55_000) return
  _ticking = true
  _lastTick = now
  try {
    const dueJobs = getDueJobs()
    if (dueJobs.length === 0) return
    console.log("[cron] " + dueJobs.length + " job(s) due")
    for (const job of dueJobs) advanceNextRun(job.id)
    const sequential = dueJobs.filter((j) => j.workdir)
    const parallel = dueJobs.filter((j) => !j.workdir)
    for (const job of sequential) await runJob(job)
    if (parallel.length > 0) await Promise.allSettled(parallel.map((j) => runJob(j)))
  } finally { _ticking = false }
}

export function startCronScheduler(): void {
  console.log("[cron] Starting scheduler (60s tick)")
  setInterval(() => tick().catch((e) => console.error("[cron] tick error:", e)), 60_000)
  setTimeout(() => tick().catch(() => {}), 10_000)
}
