// GAIA benchmark — General AI Assistants (Level 1/2/3 real-world tasks)
// Official: https://huggingface.co/datasets/gaia-benchmark/GAIA
// Metric: % correct (exact match after normalization, per level + overall)
// Requires: HF_TOKEN env var to download dataset

import { readFileSync, existsSync } from "fs"
import { join } from "path"
import type { BenchmarkSuite, BenchTask } from "../types.js"

interface GaiaRow {
  task_id: string
  Question: string
  Level: number
  "Final answer": string
  file_name?: string
  Annotator_Metadata?: Record<string, unknown>
}

// Official GAIA answer normalization
function normalizeNumber(s: string): string {
  const cleaned = s.replace(/[,$€£%]/g, "").trim()
  const n = parseFloat(cleaned)
  if (!isNaN(n)) return String(n)
  return cleaned
}

function normalizeAnswer(raw: string): string {
  let s = raw.toLowerCase().trim()
  // Strip leading articles
  s = s.replace(/^(a |an |the )/, "")
  // Normalize punctuation
  s = s.replace(/['']/g, "'").replace(/[""]/g, '"')
  // Try number normalization
  const asNum = normalizeNumber(s)
  if (asNum !== s && !isNaN(Number(asNum))) return asNum
  return s
}

function answersMatch(predicted: string, expected: string): boolean {
  const p = normalizeAnswer(predicted)
  const e = normalizeAnswer(expected)
  if (p === e) return true

  // Numeric tolerance: within 1%
  const pNum = parseFloat(p.replace(/,/g, ""))
  const eNum = parseFloat(e.replace(/,/g, ""))
  if (!isNaN(pNum) && !isNaN(eNum)) {
    if (eNum === 0) return pNum === 0
    return Math.abs(pNum - eNum) / Math.abs(eNum) < 0.01
  }

  // List matching (comma or semicolon separated)
  const pParts = p.split(/[,;]\s*/).map((x) => x.trim()).sort()
  const eParts = e.split(/[,;]\s*/).map((x) => x.trim()).sort()
  if (pParts.length > 1 && pParts.length === eParts.length) {
    return pParts.every((v, i) => v === eParts[i])
  }

  return false
}

function extractFinalAnswer(response: string): string {
  // GAIA-standard extraction: look for "FINAL ANSWER:" or answer on last line
  const match = response.match(/(?:final answer|answer)[:\s]+([^\n]+)/i)
  if (match) return match[1].trim()

  // Last non-empty line
  const lines = response.split("\n").map((l) => l.trim()).filter(Boolean)
  return lines[lines.length - 1] ?? response.trim()
}

export const GaiaBenchmark: BenchmarkSuite = {
  name: "gaia",
  description: "GAIA — Real-world multi-step tasks (L1/L2/L3, HuggingFace validation set)",
  metric: "% correct by level",
  requires: ["HF_TOKEN"],

  async loadTasks(dataDir: string, limit?: number): Promise<BenchTask[]> {
    const path = join(dataDir, "gaia", "validation.jsonl")
    if (!existsSync(path)) {
      throw new Error(`GAIA dataset not found at ${path}. Run: npm run download -- --suite gaia`)
    }

    const lines = readFileSync(path, "utf8").trim().split("\n")
    const tasks: BenchTask[] = []

    for (const line of lines.slice(0, limit)) {
      const row = JSON.parse(line) as GaiaRow
      tasks.push({
        id: row.task_id,
        suite: "gaia",
        prompt: row.Question,
        expectedAnswer: row["Final answer"],
        metadata: {
          level: row.Level,
          file_name: row.file_name ?? null,
          annotator_steps: (row.Annotator_Metadata as any)?.Steps ?? null,
          annotator_tools: (row.Annotator_Metadata as any)?.Tools ?? null,
        },
      })
    }

    return tasks
  },

  buildPrompt(task: BenchTask): string {
    const lines = [
      "You are a capable AI assistant. Answer the following question as accurately as possible.",
      "At the end of your response, provide your final answer on its own line, prefixed with 'FINAL ANSWER:'.",
      "The final answer should be as concise as possible — a number, name, short phrase, or list.",
      "",
      `QUESTION: ${task.prompt}`,
    ]

    if (task.metadata["file_name"]) {
      lines.push("", `Note: This task references an attached file: ${task.metadata["file_name"]}`)
    }

    return lines.join("\n")
  },

  async evaluate(task: BenchTask, response: string): Promise<{ passed: boolean; score: number; reason?: string }> {
    if (!task.expectedAnswer) return { passed: false, score: 0, reason: "No expected answer" }

    const predicted = extractFinalAnswer(response)
    const passed = answersMatch(predicted, task.expectedAnswer)

    return {
      passed,
      score: passed ? 1 : 0,
      reason: passed
        ? undefined
        : `Expected "${task.expectedAnswer}", got "${predicted}"`,
    }
  },
}
