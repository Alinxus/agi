// Core benchmark runner
// Loads tasks from a suite, sends them to the agent adapter, scores results

import { existsSync, mkdirSync, writeFileSync } from "fs"
import { join } from "path"
import { spawnSync } from "child_process"
import type { AgentAdapter, BenchmarkSuite, BenchResult, SuiteRun, BenchRun } from "./types.js"
import { prepareOSWorldTask } from "./benchmarks/osworld.js"

export interface RunOptions {
  limit?: number        // max tasks per suite
  concurrency?: number  // parallel tasks (default 1)
  timeoutMs?: number    // per-task timeout
  dataDir?: string      // dataset directory
  resultsDir?: string   // output directory
  skipIfMissing?: boolean // skip suites with missing datasets
}

function checkRequirements(suite: BenchmarkSuite): { ok: boolean; missing: string[] } {
  const missing: string[] = []

  for (const req of suite.requires) {
    if (req === "docker") {
      const { status } = spawnSyncSafe("docker", ["info"])
      if (status !== 0) missing.push("docker (not running or not installed)")
    } else if (req === "HF_TOKEN") {
      if (!process.env["HF_TOKEN"]) missing.push("HF_TOKEN env var (HuggingFace access token)")
    } else if (req === "python3") {
      const py = process.platform === "win32" ? "python" : "python3"
      const { status } = spawnSyncSafe(py, ["--version"])
      if (status !== 0) missing.push("python3")
    } else if (req === "vm_endpoint") {
      if (!process.env["OSWORLD_VM_ENDPOINT"]) missing.push("OSWORLD_VM_ENDPOINT env var")
    }
  }

  return { ok: missing.length === 0, missing }
}

function spawnSyncSafe(cmd: string, args: string[]): { status: number } {
  try {
    const result = spawnSync(cmd, args, { timeout: 5000, encoding: "utf8" })
    return { status: result.status ?? 1 }
  } catch {
    return { status: 1 }
  }
}

async function runTask(
  suite: BenchmarkSuite,
  task: import("./types.js").BenchTask,
  adapter: AgentAdapter,
  timeoutMs: number,
): Promise<BenchResult> {
  const start = Date.now()

  try {
    // OSWorld needs VM reset before each task
    if (suite.name === "osworld") {
      await prepareOSWorldTask(task)
    }

    const prompt = suite.buildPrompt(task)
    const response = await adapter.query(prompt, timeoutMs, {
      answerOnly: suite.name === "humaneval",
      suite: suite.name,
    })
    const latencyMs = Date.now() - start

    const evaluation = await suite.evaluate(task, response)

    return {
      taskId: task.id,
      suite: suite.name,
      response: response.slice(0, 2000), // truncate for storage
      passed: evaluation.passed,
      score: evaluation.score,
      latencyMs,
      reason: evaluation.reason,
    }
  } catch (err) {
    return {
      taskId: task.id,
      suite: suite.name,
      response: "",
      passed: false,
      score: 0,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function runSuite(
  suite: BenchmarkSuite,
  adapter: AgentAdapter,
  opts: RunOptions = {},
): Promise<SuiteRun> {
  const {
    limit,
    timeoutMs = 90_000,
    dataDir = join(process.cwd(), "data"),
    skipIfMissing = true,
  } = opts

  // Check requirements
  const { ok, missing } = checkRequirements(suite)
  if (!ok) {
    const reason = `Missing: ${missing.join(", ")}`
    console.log(`  [SKIP] ${suite.name} — ${reason}`)
    return {
      suite: suite.name,
      description: suite.description,
      results: [],
      passRate: 0,
      avgLatencyMs: 0,
      totalTasks: 0,
      skipped: true,
      skipReason: reason,
    }
  }

  // Load tasks
  let tasks: import("./types.js").BenchTask[]
  try {
    tasks = await suite.loadTasks(dataDir, limit)
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    if (skipIfMissing) {
      console.log(`  [SKIP] ${suite.name} — ${reason}`)
      return {
        suite: suite.name,
        description: suite.description,
        results: [],
        passRate: 0,
        avgLatencyMs: 0,
        totalTasks: 0,
        skipped: true,
        skipReason: reason,
      }
    }
    throw err
  }

  console.log(`\n[${suite.name}] Running ${tasks.length} tasks against ${adapter.name}...`)
  const results: BenchResult[] = []
  let passed = 0

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i]!
    process.stdout.write(`  Task ${i + 1}/${tasks.length} (${task.id})... `)

    const result = await runTask(suite, task, adapter, timeoutMs)
    results.push(result)

    if (result.passed) {
      passed++
      process.stdout.write("PASS\n")
    } else {
      const detail = result.error ?? result.reason ?? "failed"
      process.stdout.write(`FAIL — ${detail.slice(0, 80)}\n`)
    }
  }

  const passRate = tasks.length > 0 ? passed / tasks.length : 0
  const avgLatencyMs = results.length > 0
    ? results.reduce((s, r) => s + r.latencyMs, 0) / results.length
    : 0

  console.log(`  Result: ${passed}/${tasks.length} passed (${(passRate * 100).toFixed(1)}%)`)

  return {
    suite: suite.name,
    description: suite.description,
    results,
    passRate,
    avgLatencyMs,
    totalTasks: tasks.length,
    skipped: false,
  }
}

export async function runBench(
  suites: BenchmarkSuite[],
  adapter: AgentAdapter,
  opts: RunOptions = {},
): Promise<BenchRun> {
  const { resultsDir = join(process.cwd(), "results") } = opts

  console.log(`\nMarrow Benchmark Run`)
  console.log(`====================`)
  console.log(`Agent:  ${adapter.name}`)
  console.log(`Suites: ${suites.map((s) => s.name).join(", ")}`)
  console.log(`Limit:  ${opts.limit ?? "all"} tasks per suite`)

  // Ping Marrow before starting
  if ("ping" in adapter && typeof (adapter as any).ping === "function") {
    const alive = await (adapter as any).ping()
    if (!alive) {
      console.error("\nError: Marrow brain is not running. Start it with: cd agi/brain && npm run dev")
      process.exit(1)
    }
    const adapterUrl = "url" in adapter && typeof adapter.url === "string" ? ` (${adapter.url})` : ""
    console.log(`Brain: connected${adapterUrl}`)
  }

  console.log("")

  const suiteRuns: SuiteRun[] = []
  for (const suite of suites) {
    suiteRuns.push(await runSuite(suite, adapter, opts))
  }

  const activeSuites = suiteRuns.filter((s) => !s.skipped && s.totalTasks > 0)
  const overallPassRate = activeSuites.length > 0
    ? activeSuites.reduce((s, r) => s + r.passRate, 0) / activeSuites.length
    : 0
  const avgLatencyMs = activeSuites.length > 0
    ? activeSuites.reduce((s, r) => s + r.avgLatencyMs, 0) / activeSuites.length
    : 0

  const run: BenchRun = {
    agent: adapter.name,
    timestamp: new Date().toISOString(),
    suites: suiteRuns,
    overallPassRate,
    avgLatencyMs,
  }

  // Save results
  if (!existsSync(resultsDir)) mkdirSync(resultsDir, { recursive: true })
  const outFile = join(resultsDir, `${run.agent}_${run.timestamp.replace(/[:.]/g, "-")}.json`)
  writeFileSync(outFile, JSON.stringify(run, null, 2))
  console.log(`\nResults saved → ${outFile}`)

  return run
}
