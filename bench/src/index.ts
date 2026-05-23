// Marrow Benchmark Runner — CLI entry point
// Usage:
//   npm run bench                                    # all suites
//   npm run bench -- --suites gaia,humaneval         # specific suites
//   npm run bench -- --limit 10                      # 10 tasks per suite
//   npm run bench -- --suites humaneval --limit 20   # quick HumanEval run

import { runBench } from "./runner.js"
import { printLeaderboard } from "./leaderboard.js"
import { MarrowAdapter } from "./adapters/marrow.js"
import { GaiaBenchmark } from "./benchmarks/gaia.js"
import { TauBenchBenchmark } from "./benchmarks/tau_bench.js"
import { SweBenchBenchmark } from "./benchmarks/swe_bench.js"
import { OSWorldBenchmark } from "./benchmarks/osworld.js"
import { AgentBenchBenchmark } from "./benchmarks/agentbench.js"
import { HumanEvalBenchmark } from "./benchmarks/humaneval.js"
import type { BenchmarkSuite } from "./types.js"
import { join } from "path"

const ALL_SUITES: Record<string, BenchmarkSuite> = {
  gaia:       GaiaBenchmark,
  tau_bench:  TauBenchBenchmark,
  swe_bench:  SweBenchBenchmark,
  osworld:    OSWorldBenchmark,
  agentbench: AgentBenchBenchmark,
  humaneval:  HumanEvalBenchmark,
}

function parseArgs(): { suites: string[]; limit?: number; timeout?: number; marrowUrl: string } {
  const args = process.argv.slice(2)

  const suitesArg = args.find((a) => a.startsWith("--suites"))
  let suites: string[]
  if (suitesArg) {
    const val = suitesArg.includes("=")
      ? suitesArg.split("=")[1]
      : args[args.indexOf(suitesArg) + 1]
    suites = (val ?? "").split(",").map((s) => s.trim()).filter(Boolean)
  } else {
    suites = Object.keys(ALL_SUITES)
  }

  const limitArg = args.find((a) => a.startsWith("--limit"))
  const limitVal = limitArg
    ? (limitArg.includes("=") ? limitArg.split("=")[1] : args[args.indexOf(limitArg) + 1])
    : undefined
  const limit = limitVal ? parseInt(limitVal, 10) : undefined

  const timeoutArg = args.find((a) => a.startsWith("--timeout"))
  const timeoutVal = timeoutArg
    ? (timeoutArg.includes("=") ? timeoutArg.split("=")[1] : args[args.indexOf(timeoutArg) + 1])
    : undefined
  const timeout = timeoutVal ? parseInt(timeoutVal, 10) * 1000 : undefined

  const urlArg = args.find((a) => a.startsWith("--marrow-url"))
  const marrowUrl = urlArg
    ? (urlArg.includes("=") ? urlArg.split("=")[1] : args[args.indexOf(urlArg) + 1]) ?? "ws://localhost:7700"
    : "ws://localhost:7700"

  return { suites, limit, timeout, marrowUrl }
}

async function main(): Promise<void> {
  const { suites: suiteNames, limit, timeout, marrowUrl } = parseArgs()

  const unknown = suiteNames.filter((n) => !ALL_SUITES[n])
  if (unknown.length > 0) {
    console.error(`Unknown suite(s): ${unknown.join(", ")}`)
    console.error(`Available: ${Object.keys(ALL_SUITES).join(", ")}`)
    process.exit(1)
  }

  const suites = suiteNames.map((n) => ALL_SUITES[n]!)
  const adapter = new MarrowAdapter(marrowUrl)

  const run = await runBench(suites, adapter, {
    limit,
    timeoutMs: timeout ?? 90_000,
    dataDir: join(process.cwd(), "data"),
    resultsDir: join(process.cwd(), "results"),
    skipIfMissing: true,
  })

  printLeaderboard(run)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
