// SWE-bench — Software Engineering benchmark
// Official: https://github.com/princeton-nlp/SWE-bench
// Variant: SWE-bench Lite (300 tasks) — filtered for quality and diversity
// Metric: % resolved (agent-generated patch makes FAIL_TO_PASS tests pass)
// Requires: docker (for sandboxed test execution), HF_TOKEN (to download dataset)

import { readFileSync, existsSync } from "fs"
import { join } from "path"
import { spawnSync } from "child_process"
import type { BenchmarkSuite, BenchTask } from "../types.js"

interface SweBenchInstance {
  instance_id: string
  repo: string
  problem_statement: string
  base_commit: string
  patch: string
  test_patch: string
  FAIL_TO_PASS: string   // JSON array of test ids
  PASS_TO_PASS: string   // JSON array of test ids
  environment_setup_commit: string
  version: string
  created_at: string
}

function extractPatch(response: string): string {
  // Extract unified diff from response
  const diffBlock = response.match(/```(?:diff|patch)?\n([\s\S]+?)```/)
  if (diffBlock) return diffBlock[1].trim()

  // Look for raw diff markers
  const rawDiff = response.match(/^(diff --git[\s\S]+)/m)
  if (rawDiff) return rawDiff[1].trim()

  return response.trim()
}

function evaluateWithDocker(instanceId: string, repo: string, patch: string, failToPass: string[]): boolean {
  // SWE-bench evaluation uses Docker images per repo/version
  // Image naming: swe-bench/{repo_slug}:{version}
  const repoSlug = repo.replace("/", "__")
  const image = `swebench/${repoSlug}`

  const applyAndTest = [
    "set -e",
    `cd /testbed`,
    `echo "${Buffer.from(patch).toString("base64")}" | base64 -d > /tmp/pred.patch`,
    `git apply /tmp/pred.patch || git apply --whitespace=fix /tmp/pred.patch`,
    `python -m pytest ${failToPass.map((t) => `"${t}"`).join(" ")} -x --tb=no -q 2>&1`,
  ].join(" && ")

  const result = spawnSync("docker", [
    "run", "--rm", "--network=none",
    "-e", "PYTHONDONTWRITEBYTECODE=1",
    image,
    "bash", "-c", applyAndTest,
  ], {
    timeout: 300_000,
    encoding: "utf8",
  })

  return result.status === 0
}

export const SweBenchBenchmark: BenchmarkSuite = {
  name: "swe_bench",
  description: "SWE-bench Lite — Resolve real GitHub issues via git patches (300 tasks)",
  metric: "% resolved",
  requires: ["docker", "HF_TOKEN"],

  async loadTasks(dataDir: string, limit?: number): Promise<BenchTask[]> {
    const path = join(dataDir, "swe_bench", "swe_bench_lite.jsonl")
    if (!existsSync(path)) {
      throw new Error(`SWE-bench Lite dataset not found at ${path}. Run: npm run download -- --suite swe_bench`)
    }

    const lines = readFileSync(path, "utf8").trim().split("\n")
    const tasks: BenchTask[] = []

    for (const line of lines.slice(0, limit)) {
      const row = JSON.parse(line) as SweBenchInstance
      tasks.push({
        id: row.instance_id,
        suite: "swe_bench",
        prompt: row.problem_statement,
        metadata: {
          repo: row.repo,
          base_commit: row.base_commit,
          fail_to_pass: JSON.parse(row.FAIL_TO_PASS) as string[],
          pass_to_pass: JSON.parse(row.PASS_TO_PASS) as string[],
          version: row.version,
        },
      })
    }

    return tasks
  },

  buildPrompt(task: BenchTask): string {
    return [
      `Repository: ${task.metadata["repo"]}`,
      "",
      "You are a software engineer. The following is a GitHub issue that needs to be resolved.",
      "Generate a unified git diff patch that fixes the issue. Return ONLY the patch, wrapped in a diff code block.",
      "",
      "ISSUE:",
      task.prompt,
      "",
      "Requirements:",
      "- Use unified diff format (git diff output)",
      "- Make minimal changes to fix the issue",
      "- Ensure your fix does not break existing functionality",
    ].join("\n")
  },

  async evaluate(task: BenchTask, response: string): Promise<{ passed: boolean; score: number; reason?: string }> {
    const patch = extractPatch(response)
    if (!patch || patch.length < 10) {
      return { passed: false, score: 0, reason: "No valid patch extracted from response" }
    }

    const failToPass = task.metadata["fail_to_pass"] as string[]
    if (!failToPass || failToPass.length === 0) {
      return { passed: false, score: 0, reason: "No FAIL_TO_PASS tests defined" }
    }

    const passed = evaluateWithDocker(task.id, task.metadata["repo"] as string, patch, failToPass)
    return {
      passed,
      score: passed ? 1 : 0,
      reason: passed ? undefined : "Patch did not make FAIL_TO_PASS tests pass",
    }
  },
}
