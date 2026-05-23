// Leaderboard display — reads all result JSON files and ranks by suite + overall
// Run: npm run leaderboard
// Also called by the runner after each benchmark run

import { readFileSync, readdirSync, existsSync } from "fs"
import { join } from "path"
import type { BenchRun, SuiteRun } from "./types.js"

// Published reference scores from leaderboards (as of 2025)
// Sources: official benchmark leaderboards — update these when new scores are published
const REFERENCE_SCORES: Record<string, Record<string, number>> = {
  gaia: {
    "GPT-4o (OpenAI)":        0.532,
    "Claude 3.5 Sonnet":      0.537,
    "Gemini 1.5 Pro":         0.461,
    "Hermes (top reported)":  0.372,
    "Random baseline":        0.007,
  },
  tau_bench: {
    "GPT-4o (OpenAI)":        0.694,
    "Claude 3.5 Sonnet":      0.718,
    "Llama 3.1 70B":          0.595,
    "Random baseline":        0.031,
  },
  swe_bench: {
    "Devin 1.0":              0.138,
    "Claude 3.5 Sonnet (SWE-agent)": 0.499,
    "GPT-4o (SWE-agent)":     0.184,
    "Hermes (top reported)":  0.063,
    "OpenClaw (top reported)": 0.091,
  },
  osworld: {
    "GPT-4V":                 0.119,
    "Claude 3.5 Sonnet":      0.148,
    "Gemini 1.5 Pro":         0.081,
    "Human":                  0.724,
    "Random baseline":        0.017,
  },
  agentbench: {
    "GPT-4":                  0.448,
    "Claude 2":               0.417,
    "GPT-3.5 Turbo":          0.305,
    "LLaMA-2 70B":            0.179,
  },
  humaneval: {
    "GPT-4o":                 0.902,
    "Claude 3.5 Sonnet":      0.924,
    "GPT-3.5 Turbo":          0.721,
    "Llama 3 70B":            0.810,
    "Hermes 3 (top reported)": 0.871,
  },
}

const OFFICIAL_TASK_COUNTS: Record<string, number> = {
  humaneval: 164,
}

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length)
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`
}

function bar(score: number, width = 20): string {
  const filled = Math.round(score * width)
  return "█".repeat(filled) + "░".repeat(width - filled)
}

function ms(n: number): string {
  if (n >= 60_000) return `${(n / 60_000).toFixed(1)}m`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}s`
  return `${Math.round(n)}ms`
}

function printSuiteLeaderboard(suiteName: string, marrowScore: number, totalTasks: number): void {
  const refs = REFERENCE_SCORES[suiteName]
  if (!refs) return

  const officialCount = OFFICIAL_TASK_COUNTS[suiteName]
  if (officialCount !== undefined && totalTasks < officialCount) {
    console.log(`\n  ${suiteName.toUpperCase()} Reference Comparison`)
    console.log(`  ${"â”€".repeat(60)}`)
    console.log(`  Partial smoke run: ${totalTasks}/${officialCount} tasks. Run the full suite before comparing to published leaderboard scores.`)
    return
  }

  console.log(`\n  ${suiteName.toUpperCase()} Leaderboard`)
  console.log(`  ${"─".repeat(60)}`)

  const entries: Array<[string, number]> = [
    ["Marrow (this run)", marrowScore],
    ...Object.entries(refs),
  ]
  entries.sort((a, b) => b[1] - a[1])

  entries.forEach(([name, score], i) => {
    const rank = i + 1
    const isMarrow = name === "Marrow (this run)"
    const prefix = isMarrow ? "→ " : "  "
    const nameCol = pad(`${prefix}${rank}. ${name}`, 40)
    const pctCol = pad(pct(score), 7)
    const barCol = bar(score)
    console.log(`  ${nameCol} ${pctCol} ${barCol}`)
  })
}

export function printLeaderboard(run: BenchRun): void {
  const suiteNames = run.suites.filter((s) => !s.skipped && s.totalTasks > 0).map((s) => s.suite)

  console.log("\n")
  console.log("╔══════════════════════════════════════════════════════════════╗")
  console.log("║              MARROW BENCHMARK RESULTS                       ║")
  console.log("╠══════════════════════════════════════════════════════════════╣")
  console.log(`║  Agent:     ${pad(run.agent, 50)}║`)
  console.log(`║  Timestamp: ${pad(run.timestamp.slice(0, 19), 50)}║`)
  console.log("╠══════════════════════════════════════════════════════════════╣")
  console.log("║  Suite               Tasks  Pass Rate  Avg Latency  Status  ║")
  console.log("╠══════════════════════════════════════════════════════════════╣")

  for (const suite of run.suites) {
    if (suite.skipped) {
      const name = pad(suite.suite, 20)
      const reason = (suite.skipReason ?? "skipped").slice(0, 32)
      console.log(`║  ${name} SKIPPED  ${pad(reason, 35)}║`)
      continue
    }

    const name = pad(suite.suite, 20)
    const tasks = pad(String(suite.totalTasks), 5)
    const rate = pad(pct(suite.passRate), 8)
    const lat = pad(ms(suite.avgLatencyMs), 10)
    const status = suite.passRate >= 0.5 ? "✓" : suite.passRate >= 0.3 ? "~" : "✗"
    console.log(`║  ${name} ${tasks}  ${rate}   ${lat}   ${status}      ║`)
  }

  const activeSuites = run.suites.filter((s) => !s.skipped && s.totalTasks > 0)
  if (activeSuites.length > 0) {
    console.log("╠══════════════════════════════════════════════════════════════╣")
    const overall = pad(pct(run.overallPassRate), 8)
    const avgLat = pad(ms(run.avgLatencyMs), 10)
    console.log(`║  ${"OVERALL".padEnd(20)} ${"─".repeat(5)}  ${overall}   ${avgLat}         ║`)
  }

  console.log("╚══════════════════════════════════════════════════════════════╝")

  // Per-suite leaderboard vs published scores
  for (const suite of activeSuites) {
    printSuiteLeaderboard(suite.suite, suite.passRate, suite.totalTasks)
  }

  // Summary assessment
  console.log("\n── Analysis ──────────────────────────────────────────────────────")
  for (const suite of activeSuites) {
    const refs = REFERENCE_SCORES[suite.suite]
    if (!refs) continue
    const officialCount = OFFICIAL_TASK_COUNTS[suite.suite]
    if (officialCount !== undefined && suite.totalTasks < officialCount) {
      console.log(`  ${suite.suite}: Smoke run only (${suite.totalTasks}/${officialCount} tasks) — not comparable to published scores yet`)
      continue
    }

    const scores = Object.values(refs)
    const max = Math.max(...scores)
    const median = scores.sort((a, b) => a - b)[Math.floor(scores.length / 2)] ?? 0

    if (suite.passRate >= max) {
      console.log(`  ${suite.suite}: State-of-the-art — beats all published reference scores!`)
    } else if (suite.passRate >= median) {
      console.log(`  ${suite.suite}: Above median — competitive with top agents`)
    } else {
      const gap = ((median - suite.passRate) * 100).toFixed(1)
      console.log(`  ${suite.suite}: ${gap}pp below median — room to improve`)
    }
  }
  console.log("")
}

// Standalone: compare all saved results
function loadAllRuns(resultsDir: string): BenchRun[] {
  if (!existsSync(resultsDir)) return []
  return readdirSync(resultsDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(resultsDir, f), "utf8")) as BenchRun
      } catch {
        return null
      }
    })
    .filter(Boolean) as BenchRun[]
}

// Standalone leaderboard across all saved runs
if (import.meta.url === `file://${process.argv[1]}`) {
  const resultsDir = join(process.cwd(), "results")
  const runs = loadAllRuns(resultsDir)

  if (runs.length === 0) {
    console.log("No benchmark results found. Run: npm run bench")
    process.exit(0)
  }

  // Print each run
  for (const run of runs.sort((a, b) => a.timestamp.localeCompare(b.timestamp))) {
    printLeaderboard(run)
  }

  // Cross-run comparison if multiple runs exist
  if (runs.length > 1) {
    console.log("\n── Run Comparison ────────────────────────────────────────────────")
    console.log(pad("Run", 30), pad("Overall", 10), "Suites")
    for (const run of runs) {
      const suites = run.suites.filter((s) => !s.skipped && s.totalTasks > 0).map((s) => `${s.suite}:${pct(s.passRate)}`).join(", ")
      console.log(pad(run.timestamp.slice(0, 19), 30), pad(pct(run.overallPassRate), 10), suites)
    }
  }
}
