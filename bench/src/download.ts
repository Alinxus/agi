// Dataset downloader for all 6 benchmark suites
// Usage: npm run download                    # download all
//        npm run download -- --suite gaia    # specific suite
//
// HumanEval  — GitHub raw (no auth)
// GAIA       — HuggingFace datasets API (requires HF_TOKEN)
// τ-bench    — GitHub raw (no auth)
// SWE-bench  — HuggingFace datasets API (requires HF_TOKEN)
// OSWorld    — GitHub release (no auth)
// AgentBench — GitHub raw (no auth)

import { existsSync, mkdirSync, writeFileSync, createWriteStream } from "fs"
import { join, dirname } from "path"
import { pipeline } from "stream/promises"
import { createGunzip } from "zlib"

const DATA_DIR = join(process.cwd(), "data")

function ensureDir(p: string): void {
  if (!existsSync(p)) mkdirSync(p, { recursive: true })
}

async function fetchText(url: string, headers: Record<string, string> = {}): Promise<string> {
  const res = await fetch(url, { headers })
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`)
  return res.text()
}

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, { headers })
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`)
  return res.json()
}

function hfHeaders(): Record<string, string> {
  const token = process.env["HF_TOKEN"]
  if (!token) throw new Error("HF_TOKEN environment variable required. Get one at https://huggingface.co/settings/tokens")
  return { Authorization: `Bearer ${token}` }
}

// ── HumanEval ────────────────────────────────────────────────────────────────

async function downloadHumanEval(): Promise<void> {
  const outDir = join(DATA_DIR, "humaneval")
  const outPath = join(outDir, "HumanEval.jsonl")

  if (existsSync(outPath)) {
    console.log("  HumanEval: already downloaded")
    return
  }

  ensureDir(outDir)
  console.log("  HumanEval: downloading from GitHub...")

  // Download the gzipped JSONL from official openai/human-eval repo
  const url = "https://raw.githubusercontent.com/openai/human-eval/master/data/HumanEval.jsonl.gz"
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to download HumanEval: HTTP ${res.status}`)

  const gunzip = createGunzip()
  const out = createWriteStream(outPath)
  await pipeline(res.body as any, gunzip, out)

  const lines = (await import("fs")).readFileSync(outPath, "utf8").trim().split("\n").length
  console.log(`  HumanEval: ${lines} tasks saved → ${outPath}`)
}

// ── GAIA ─────────────────────────────────────────────────────────────────────

async function downloadGaia(): Promise<void> {
  const outDir = join(DATA_DIR, "gaia")
  const outPath = join(outDir, "validation.jsonl")

  if (existsSync(outPath)) {
    console.log("  GAIA: already downloaded")
    return
  }

  ensureDir(outDir)
  console.log("  GAIA: downloading from HuggingFace (requires HF_TOKEN)...")

  const headers = hfHeaders()
  const dataset = "gaia-benchmark/GAIA"
  const config = "2023_all"

  // HuggingFace datasets server API — paginated row access
  const rows: unknown[] = []
  let offset = 0
  const limit = 100

  while (true) {
    const url = `https://datasets-server.huggingface.co/rows?dataset=${encodeURIComponent(dataset)}&config=${config}&split=validation&offset=${offset}&limit=${limit}`
    const data = await fetchJson(url, headers) as { rows: Array<{ row: unknown }>; num_rows_total: number }
    const batch = data.rows.map((r) => r.row)
    rows.push(...batch)

    if (rows.length >= data.num_rows_total || batch.length < limit) break
    offset += limit
    process.stdout.write(`\r  GAIA: ${rows.length}/${data.num_rows_total} rows...`)
  }

  console.log(`\r  GAIA: ${rows.length} rows downloaded`)
  writeFileSync(outPath, rows.map((r) => JSON.stringify(r)).join("\n"))
  console.log(`  GAIA: saved → ${outPath}`)
}

// ── τ-bench ───────────────────────────────────────────────────────────────────

async function downloadTauBench(): Promise<void> {
  const outDir = join(DATA_DIR, "tau_bench")

  // Tasks are embedded in historical trajectory JSON files
  const files: Array<{ domain: string; url: string }> = [
    {
      domain: "retail",
      url: "https://raw.githubusercontent.com/sierra-research/tau-bench/main/historical_trajectories/gpt-4o-retail.json",
    },
    {
      domain: "airline",
      url: "https://raw.githubusercontent.com/sierra-research/tau-bench/main/historical_trajectories/gpt-4o-airline.json",
    },
  ]

  ensureDir(outDir)

  for (const { domain, url } of files) {
    const outPath = join(outDir, `${domain}_tasks.jsonl`)
    if (existsSync(outPath)) {
      console.log(`  τ-bench ${domain}: already downloaded`)
      continue
    }

    console.log(`  τ-bench: downloading ${domain} tasks...`)
    const text = await fetchText(url)
    const trajectories = JSON.parse(text) as Array<{
      task_id: number
      reward: number
      info: { task: { instruction: string; actions: string[]; outputs: string[] } }
    }>

    // Extract task definitions from trajectories
    const jsonl = trajectories.map((t) =>
      JSON.stringify({
        task_id: t.task_id,
        domain,
        instruction: t.info.task.instruction,
        actions: t.info.task.actions,
        outputs: t.info.task.outputs,
        level: 1,
        category: domain,
        user_instruction: t.info.task.instruction,
      })
    ).join("\n")

    writeFileSync(outPath, jsonl)
    console.log(`  τ-bench: ${trajectories.length} tasks saved → ${outPath}`)
  }
}

// ── SWE-bench ─────────────────────────────────────────────────────────────────

async function downloadSweBench(): Promise<void> {
  const outDir = join(DATA_DIR, "swe_bench")
  const outPath = join(outDir, "swe_bench_lite.jsonl")

  if (existsSync(outPath)) {
    console.log("  SWE-bench: already downloaded")
    return
  }

  ensureDir(outDir)
  console.log("  SWE-bench Lite: downloading from HuggingFace (requires HF_TOKEN)...")

  const headers = hfHeaders()
  const dataset = "princeton-nlp/SWE-bench_Lite"
  const rows: unknown[] = []
  let offset = 0
  const limit = 100

  while (true) {
    const url = `https://datasets-server.huggingface.co/rows?dataset=${encodeURIComponent(dataset)}&config=default&split=test&offset=${offset}&limit=${limit}`
    const data = await fetchJson(url, headers) as { rows: Array<{ row: unknown }>; num_rows_total: number }
    const batch = data.rows.map((r) => r.row)
    rows.push(...batch)

    if (rows.length >= data.num_rows_total || batch.length < limit) break
    offset += limit
    process.stdout.write(`\r  SWE-bench: ${rows.length}/${data.num_rows_total} instances...`)
  }

  console.log(`\r  SWE-bench: ${rows.length} instances downloaded`)
  writeFileSync(outPath, rows.map((r) => JSON.stringify(r)).join("\n"))
  console.log(`  SWE-bench: saved → ${outPath}`)
}

// ── OSWorld ───────────────────────────────────────────────────────────────────

async function downloadOSWorld(): Promise<void> {
  const outDir = join(DATA_DIR, "osworld")
  const outPath = join(outDir, "tasks.json")

  if (existsSync(outPath)) {
    console.log("  OSWorld: already downloaded")
    return
  }

  ensureDir(outDir)
  console.log("  OSWorld: downloading task definitions from GitHub...")

  // OSWorld task definitions (without VM snapshots — those are multi-GB)
  const url = "https://raw.githubusercontent.com/xlang-ai/OSWorld/main/evaluation_examples/test_all.json"
  const text = await fetchText(url)
  writeFileSync(outPath, text)

  const tasks = JSON.parse(text) as unknown[]
  console.log(`  OSWorld: ${tasks.length} task definitions saved → ${outPath}`)
  console.log("  OSWorld: Note: VM snapshots (~50GB) must be downloaded separately.")
  console.log("           See: https://github.com/xlang-ai/OSWorld#setup")
}

// ── AgentBench ────────────────────────────────────────────────────────────────

async function downloadAgentBench(): Promise<void> {
  const outDir = join(DATA_DIR, "agentbench")
  const outPath = join(outDir, "tasks.jsonl")

  if (existsSync(outPath)) {
    console.log("  AgentBench: already downloaded")
    return
  }

  ensureDir(outDir)
  console.log("  AgentBench: downloading task definitions from GitHub...")

  const domainUrls: Array<{ domain: string; url: string }> = [
    { domain: "os",           url: "https://raw.githubusercontent.com/THUDM/AgentBench/main/data/os_interaction/dev.jsonl" },
    { domain: "db",           url: "https://raw.githubusercontent.com/THUDM/AgentBench/main/data/dbbench/dev.json" },
    { domain: "kg",           url: "https://raw.githubusercontent.com/THUDM/AgentBench/main/data/knowledgegraph/dev.jsonl" },
    { domain: "web_shopping", url: "https://raw.githubusercontent.com/THUDM/AgentBench/main/data/webshop/dev.jsonl" },
    { domain: "mind2web",     url: "https://raw.githubusercontent.com/THUDM/AgentBench/main/data/mind2web/dev.jsonl" },
    { domain: "lateral",      url: "https://raw.githubusercontent.com/THUDM/AgentBench/main/data/lateralthinkingpuzzle/dev.jsonl" },
  ]

  const allTasks: unknown[] = []

  for (const { domain, url } of domainUrls) {
    try {
      const text = await fetchText(url)
      let tasks: unknown[]

      if (url.endsWith(".json")) {
        tasks = JSON.parse(text) as unknown[]
      } else {
        tasks = text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      }

      const tagged = tasks.map((t: any, i: number) => ({
        id: `${domain}_${i}`,
        environment: domain,
        instruction: t.instruction ?? t.problem ?? t.question ?? t.goal ?? "",
        expected_output: t.answer ?? t.expected ?? t.result ?? "",
        evaluation: t.evaluation ?? { type: "contain", value: t.answer ?? "" },
        ...t,
      }))

      allTasks.push(...tagged)
      console.log(`  AgentBench: ${domain} — ${tasks.length} tasks`)
    } catch (err) {
      console.log(`  AgentBench: ${domain} — failed (${err instanceof Error ? err.message : err})`)
    }
  }

  writeFileSync(outPath, allTasks.map((t) => JSON.stringify(t)).join("\n"))
  console.log(`  AgentBench: ${allTasks.length} total tasks saved → ${outPath}`)
}

// ── Main ──────────────────────────────────────────────────────────────────────

const ALL_DOWNLOADERS: Record<string, () => Promise<void>> = {
  humaneval: downloadHumanEval,
  gaia:      downloadGaia,
  tau_bench: downloadTauBench,
  swe_bench: downloadSweBench,
  osworld:   downloadOSWorld,
  agentbench: downloadAgentBench,
}

async function main(): Promise<void> {
  const suiteArg = process.argv.find((a) => a.startsWith("--suite"))
  const selected = suiteArg
    ? (suiteArg.includes("=") ? suiteArg.split("=")[1] : process.argv[process.argv.indexOf(suiteArg) + 1])?.split(",")
    : Object.keys(ALL_DOWNLOADERS)

  console.log(`\nMarrow Benchmark Dataset Downloader`)
  console.log(`===================================`)
  console.log(`Data directory: ${DATA_DIR}\n`)

  for (const suite of (selected ?? Object.keys(ALL_DOWNLOADERS))) {
    const fn = ALL_DOWNLOADERS[suite]
    if (!fn) {
      console.log(`Unknown suite: ${suite}`)
      continue
    }

    console.log(`[${suite}]`)
    try {
      await fn()
    } catch (err) {
      console.error(`  Error: ${err instanceof Error ? err.message : err}`)
    }
  }

  console.log("\nDownload complete. Run: npm run bench")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
