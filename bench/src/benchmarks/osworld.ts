// OSWorld benchmark — Computer use on real desktop environments
// Official: https://github.com/xlang-ai/OSWorld
// Metric: task success rate (screenshot/state-based evaluation)
// Requires: VMware/VirtualBox VM running Ubuntu 22.04 with apps installed
//           + osworld_vm_endpoint env var pointing to the VM API

import { readFileSync, existsSync } from "fs"
import { join } from "path"
import type { BenchmarkSuite, BenchTask } from "../types.js"

interface OSWorldTask {
  id: string
  instruction: string
  result: { type: string; value: string; dest?: string }
  evaluator: { func: string; expected: Record<string, unknown>; result: Record<string, unknown> }
  snapshot: string
  config: Array<{ type: string; parameters: Record<string, unknown> }>
}

// OSWorld test_all.json is either:
//   { "chrome": [task, ...], "libreoffice": [task, ...], ... }   (dict form)
//   or a flat array of tasks with a "category" field
type OSWorldDataset = Record<string, OSWorldTask[]> | OSWorldTask[]

// OSWorld VM API — runs alongside the VM, exposes REST endpoints
// for environment reset, screenshot capture, and state evaluation
async function callVMApi(endpoint: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${endpoint}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw new Error(`VM API ${path} failed: ${res.status}`)
  return res.json()
}

async function resetEnvironment(vmEndpoint: string, snapshot: string, config: unknown[]): Promise<void> {
  await callVMApi(vmEndpoint, "/setup", { snapshot, config })
}

async function getScreenshot(vmEndpoint: string): Promise<string> {
  const data = await callVMApi(vmEndpoint, "/screenshot") as { screenshot: string }
  return data.screenshot // base64 PNG
}

async function evaluateTask(vmEndpoint: string, evaluatorFunc: string, expected: unknown): Promise<boolean> {
  const result = await callVMApi(vmEndpoint, "/evaluate", {
    func: evaluatorFunc,
    expected,
  }) as { success: boolean }
  return result.success
}

export const OSWorldBenchmark: BenchmarkSuite = {
  name: "osworld",
  description: "OSWorld — GUI computer use tasks across desktop apps (Chrome, LibreOffice, VS Code, OS)",
  metric: "task success rate",
  requires: ["vm_endpoint", "VMware or VirtualBox with Ubuntu 22.04"],

  async loadTasks(dataDir: string, limit?: number): Promise<BenchTask[]> {
    const dataPath = join(dataDir, "osworld")
    if (!existsSync(dataPath)) {
      throw new Error(`OSWorld dataset not found at ${dataPath}. Run: npm run download -- --suite osworld`)
    }

    const tasks: BenchTask[] = []
    const categoriesPath = join(dataPath, "tasks.json")

    if (!existsSync(categoriesPath)) {
      throw new Error(`OSWorld tasks.json not found at ${categoriesPath}`)
    }

    const raw = JSON.parse(readFileSync(categoriesPath, "utf8")) as OSWorldDataset

    // Normalize both dict-of-categories and flat-array formats
    const pairs: Array<[string, OSWorldTask]> = Array.isArray(raw)
      ? raw.map((t) => [t.id ?? "unknown", t])
      : Object.entries(raw).flatMap(([cat, examples]) =>
          (examples as OSWorldTask[]).map((ex) => [cat, ex] as [string, OSWorldTask])
        )

    for (const [category, ex] of pairs) {
      tasks.push({
        id: ex.id,
        suite: "osworld",
        prompt: ex.instruction,
        metadata: {
          category,
          snapshot: ex.snapshot,
          config: ex.config,
          evaluator_func: ex.evaluator.func,
          evaluator_expected: ex.evaluator.expected,
        },
      })
      if (limit && tasks.length >= limit) break
    }

    return tasks
  },

  buildPrompt(task: BenchTask): string {
    return [
      "You have full control of a desktop computer. Complete the following task:",
      "",
      task.prompt,
      "",
      "Use computer_use tools (screenshot, mouse_click, keyboard_type, etc.) to complete the task.",
      "Take a screenshot first to see the current state, then execute the required steps.",
      "When done, describe what you accomplished.",
    ].join("\n")
  },

  async evaluate(task: BenchTask, _response: string): Promise<{ passed: boolean; score: number; reason?: string }> {
    const vmEndpoint = process.env["OSWORLD_VM_ENDPOINT"]
    if (!vmEndpoint) {
      return { passed: false, score: 0, reason: "OSWORLD_VM_ENDPOINT not set — VM evaluation skipped" }
    }

    try {
      const passed = await evaluateTask(
        vmEndpoint,
        task.metadata["evaluator_func"] as string,
        task.metadata["evaluator_expected"],
      )
      return { passed, score: passed ? 1 : 0 }
    } catch (err) {
      return { passed: false, score: 0, reason: `VM evaluation error: ${err}` }
    }
  },
}

// Helper: reset and prepare the VM for a task before running it
export async function prepareOSWorldTask(task: BenchTask): Promise<void> {
  const vmEndpoint = process.env["OSWORLD_VM_ENDPOINT"]
  if (!vmEndpoint) return
  await resetEnvironment(
    vmEndpoint,
    task.metadata["snapshot"] as string,
    task.metadata["config"] as unknown[],
  )
}
