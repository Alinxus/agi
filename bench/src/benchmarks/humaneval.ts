// HumanEval benchmark — 164 Python function completion tasks
// Official: https://github.com/openai/human-eval
// Metric: pass@1 (generated code passes provided unit tests)
// Dataset: HumanEval.jsonl.gz — no auth required

import { readFileSync, existsSync } from "fs"
import { join } from "path"
import { spawnSync } from "child_process"
import type { BenchmarkSuite, BenchTask } from "../types.js"

interface HumanEvalTask {
  task_id: string
  prompt: string
  canonical_solution: string
  test: string
  entry_point: string
}

function extractPythonCode(response: string): string {
  const trimmed = response.trim()

  // Fenced python block
  const fenced = response.match(/```python\n?([\s\S]*?)```/)
  if (fenced) return fenced[1].trim()

  // Any fenced block
  const plain = response.match(/```\n?([\s\S]*?)```/)
  if (plain) return plain[1].trim()

  // Indented block after a colon/newline (conversational response)
  const indented = response.match(/(?:here(?:'s| is)[^:\n]*:?\s*\n)((?:[ \t]+.+\n?)+)/i)
  if (indented) return indented[1].trim()

  // Any def...return block
  const defBlock = response.match(/((?:[ \t]*def\s+\w+[\s\S]*?return[^\n]+))/)
  if (defBlock) return defBlock[1].trim()

  // If response contains only code-like lines (no prose paragraphs)
  const lines = trimmed.split("\n")
  const codeLines = lines.filter(l => /^[\s]*(def |return |if |for |while |#|import |from )/.test(l))
  if (codeLines.length > 2) return trimmed

  // Allow short body-only completions like "return x", but reject plain prose.
  if (lines.length <= 3 && codeLines.length > 0) return trimmed

  return ""
}

function promptPrelude(prompt: string, entryPoint: string): string {
  const marker = new RegExp(`\\ndef\\s+${entryPoint}\\s*\\(`)
  const match = marker.exec(prompt)
  if (!match) return ""
  return prompt.slice(0, match.index).trim()
}

const PYTHON = process.platform === "win32" ? "python" : "python3"

function runPythonTest(code: string, testCode: string, entryPoint: string): { passed: boolean; error?: string } {
  const fullCode = `${code}\n\n${testCode}\n\ncheck(${entryPoint})\n`

  const result = spawnSync(PYTHON, ["-c", fullCode], {
    timeout: 10_000,
    encoding: "utf8",
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  })

  if (result.status === 0) return { passed: true }
  return { passed: false, error: (result.stderr ?? result.stdout ?? "").slice(0, 500) }
}

export const HumanEvalBenchmark: BenchmarkSuite = {
  name: "humaneval",
  description: "HumanEval — Python function completion (164 tasks, pass@1)",
  metric: "pass@1",
  requires: ["python3"],

  async loadTasks(dataDir: string, limit?: number): Promise<BenchTask[]> {
    const path = join(dataDir, "humaneval", "HumanEval.jsonl")
    if (!existsSync(path)) {
      throw new Error(`HumanEval dataset not found at ${path}. Run: npm run download -- --suite humaneval`)
    }

    const lines = readFileSync(path, "utf8").trim().split("\n")
    const tasks: BenchTask[] = []

    for (const line of lines.slice(0, limit)) {
      const row = JSON.parse(line) as HumanEvalTask
      tasks.push({
        id: row.task_id,
        suite: "humaneval",
        prompt: row.prompt,
        metadata: {
          entry_point: row.entry_point,
          test: row.test,
          canonical_solution: row.canonical_solution,
        },
      })
    }

    return tasks
  },

  buildPrompt(task: BenchTask): string {
    return [
      "Complete this Python function. Reply with ONLY a python code block containing the full function — no explanation, no prose.",
      "",
      "```python",
      task.prompt,
      "```",
      "",
      "Return the complete function including the signature and docstring, with your implementation added.",
    ].join("\n")
  },

  async evaluate(task: BenchTask, response: string): Promise<{ passed: boolean; score: number; reason?: string }> {
    const code = extractPythonCode(response)
    if (!code) return { passed: false, score: 0, reason: "No code extracted from response" }

    // If the extracted code already contains the full function, preserve the dataset import prelude.
    // Otherwise prepend the prompt (signature + docstring) to a body-only completion.
    const entryPoint = task.metadata["entry_point"] as string
    const prelude = promptPrelude(task.prompt, entryPoint)
    const fullFn = code.includes("def ")
      ? `${prelude ? `${prelude}\n\n` : ""}${code}`
      : `${task.prompt}${code}`
    const testCode = task.metadata["test"] as string

    const result = runPythonTest(fullFn, testCode, entryPoint)
    return {
      passed: result.passed,
      score: result.passed ? 1 : 0,
      reason: result.error,
    }
  },
}
