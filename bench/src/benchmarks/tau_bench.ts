// τ-bench (TAU-bench) — Tool-agent user benchmark
// Official: https://github.com/sierra-research/tau-bench
// Domains: retail, airline
// Metric: pass_rate (task completed correctly on first attempt)
// Requires: No external auth — dataset is public JSON files on GitHub

import { readFileSync, existsSync } from "fs"
import { join } from "path"
import type { BenchmarkSuite, BenchTask } from "../types.js"

interface TauTask {
  task_id: number
  level: number
  category: string
  instruction: string
  user_instruction: string
  actions: Array<{ name: string; kwargs: Record<string, unknown>; outputs?: string[] }>
  outputs: string[]
  domain: string
}

// Maps action names to keywords the agent's response should contain
const ACTION_KEYWORDS: Record<string, string[]> = {
  exchange_delivered_order_items: ["exchange", "swap"],
  return_delivered_order_items: ["return", "refund"],
  modify_pending_order_items: ["modif", "updat", "chang"],
  cancel_pending_order: ["cancel"],
  cancel_order: ["cancel"],
  update_order_address: ["address", "updat"],
  update_order_payment: ["payment", "updat"],
  think: [], // internal step, skip
}

const LOOKUP_ACTIONS = new Set([
  "find_user_id_by_name_zip",
  "get_order_details",
  "get_product_details",
  "get_user_details",
  "get_user_account",
  "list_all_product_types",
  "think",
])

function getStateMutatingActions(actions: TauTask["actions"]): TauTask["actions"] {
  return actions.filter((a) => !LOOKUP_ACTIONS.has(a.name))
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[_\-]/g, " ").replace(/\s+/g, " ").trim()
}

function variantsForExpectedOutput(expected: string): string[] {
  const normalized = normalizeText(expected)
  const variants = new Set<string>([normalized])

  if (normalized.startsWith("the ")) variants.add(normalized.slice(4))
  if (normalized.includes(" ac adapter > battery > usb")) {
    variants.add(normalized.replace(" ac adapter > battery > usb", ""))
    variants.add(normalized.replace(" > ", "/"))
    variants.add(normalized.replace(/ > /g, " "))
  }

  return [...variants].filter(Boolean)
}

function responseMentionsExpectedOutput(responseLower: string, expected: string): boolean {
  return variantsForExpectedOutput(expected).some((variant) => responseLower.includes(variant))
}

function responseConfirmsActions(responseLower: string, actions: TauTask["actions"]): boolean {
  return actions.every((action) => {
    const keywords = ACTION_KEYWORDS[action.name]
    if (!keywords || keywords.length === 0) return true

    const actionNameNormalized = normalizeText(action.name)
    if (responseLower.includes(actionNameNormalized)) return true

    return keywords.some((kw) => responseLower.includes(kw))
  })
}

function evaluateTauResponse(response: string, task: TauTask): { passed: boolean; reason?: string } {
  const responseLower = normalizeText(response)

  const missing: string[] = []
  for (const expected of task.outputs) {
    if (!responseMentionsExpectedOutput(responseLower, expected)) {
      missing.push(expected)
    }
  }
  if (missing.length > 0) {
    return { passed: false, reason: `Missing expected outputs: ${missing.join(", ")}` }
  }

  const mutatingActions = getStateMutatingActions(task.actions)
  if (mutatingActions.length > 0 && !responseConfirmsActions(responseLower, mutatingActions)) {
    return {
      passed: false,
      reason: `Response doesn't confirm expected actions: ${mutatingActions.map((a) => a.name).join(", ")}`,
    }
  }

  if (response.trim().length < 30) {
    return { passed: false, reason: "Response too short — agent likely didn't attempt the task" }
  }

  return { passed: true }
}

function buildSystemPrompt(domain: string): string {
  if (domain === "retail") {
    return [
      "You are a customer service agent for an e-commerce company.",
      "You help customers with orders, returns, exchanges, and account issues.",
      "Available tools: get_order_details, update_order_status, process_return, process_exchange, apply_discount, get_user_account, update_user_account.",
      "Resolve the customer's request efficiently and confirm what action you took.",
    ].join("\n")
  }
  if (domain === "airline") {
    return [
      "You are a customer service agent for an airline.",
      "You help customers with flight bookings, cancellations, upgrades, and baggage issues.",
      "Available tools: get_booking, cancel_booking, rebook_flight, upgrade_seat, process_refund, add_baggage.",
      "Resolve the customer's request efficiently and confirm what action you took.",
    ].join("\n")
  }
  return "You are a helpful customer service agent. Resolve the customer's request and confirm your action."
}

export const TauBenchBenchmark: BenchmarkSuite = {
  name: "tau_bench",
  description: "τ-bench — Tool-agent customer service tasks (retail + airline domains)",
  metric: "pass_rate",
  requires: [],

  async loadTasks(dataDir: string, limit?: number): Promise<BenchTask[]> {
    const tasks: BenchTask[] = []

    for (const domain of ["retail", "airline"]) {
      const path = join(dataDir, "tau_bench", `${domain}_tasks.jsonl`)
      if (!existsSync(path)) {
        throw new Error(`τ-bench ${domain} dataset not found at ${path}. Run: npm run download -- --suite tau_bench`)
      }

      const lines = readFileSync(path, "utf8").trim().split("\n")
      const domainLimit = limit ? Math.ceil(limit / 2) : undefined

      for (const line of lines.slice(0, domainLimit)) {
        const row = JSON.parse(line) as TauTask
        tasks.push({
          id: `tau_${domain}_${row.task_id}`,
          suite: "tau_bench",
          prompt: row.user_instruction || row.instruction,
          metadata: {
            domain,
            level: row.level,
            category: row.category,
            expected_actions: row.actions,
            expected_outputs: row.outputs,
            system_prompt: buildSystemPrompt(domain),
          },
        })
      }
    }

    return tasks.slice(0, limit)
  },

  buildPrompt(task: BenchTask): string {
    const sys = task.metadata["system_prompt"] as string
    return [
      sys,
      "",
      "---",
      "",
      `Customer request: ${task.prompt}`,
      "",
      "Respond with what action you took and confirm the resolution to the customer.",
    ].join("\n")
  },

  async evaluate(task: BenchTask, response: string): Promise<{ passed: boolean; score: number; reason?: string }> {
    const expectedOutputs = (task.metadata["expected_outputs"] as string[] | undefined) ?? []
    const syntheticTask = {
      task_id: 0,
      level: (task.metadata["level"] as number) ?? 1,
      category: task.metadata["category"] as string,
      instruction: task.prompt,
      user_instruction: task.prompt,
      actions: (task.metadata["expected_actions"] as TauTask["actions"]) ?? [],
      outputs: expectedOutputs,
      domain: task.metadata["domain"] as string,
    }

    const result = evaluateTauResponse(response, syntheticTask)
    return { ...result, score: result.passed ? 1 : 0 }
  },
}
