// Workflow learning — observe repeated tool-call sequences, propose automations.
// After each agent turn, records the tool sequence. Analyzes for patterns ≥3 times.
// When a pattern is found, surfaces a skill proposal to the user.

import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"

const SEQ_PATH  = path.join(os.homedir(), ".marrow", "tool_sequences.jsonl")
const PROP_PATH = path.join(os.homedir(), ".marrow", "proposed_workflows.json")
const MIN_OCCURRENCES = 3
const MIN_TOOLS = 2

interface ToolSequence {
  ts: number
  tools: string[]
  userIntent: string
}

interface ProposedWorkflow {
  pattern: string     // comma-joined tool names
  count: number
  examples: string[]  // user intents that triggered it
  proposed: boolean   // already surfaced to user
  proposedAt?: number
}

async function loadSequences(): Promise<ToolSequence[]> {
  try {
    const text = await fs.readFile(SEQ_PATH, "utf8")
    const all = text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as ToolSequence)
    return all.slice(-200)  // keep last 200
  } catch { return [] }
}

async function loadProposed(): Promise<Record<string, ProposedWorkflow>> {
  try { return JSON.parse(await fs.readFile(PROP_PATH, "utf8")) }
  catch { return {} }
}

async function saveProposed(proposals: Record<string, ProposedWorkflow>): Promise<void> {
  await fs.mkdir(path.dirname(PROP_PATH), { recursive: true })
  await fs.writeFile(PROP_PATH, JSON.stringify(proposals, null, 2), "utf8")
}

export async function recordToolSequence(tools: string[], userIntent: string): Promise<void> {
  if (tools.length < MIN_TOOLS) return
  // Filter out low-signal tools (read-only, status)
  const filtered = tools.filter((t) => !["screenshot", "world_query", "memory_query", "introspect", "todo"].includes(t))
  if (filtered.length < MIN_TOOLS) return

  const record: ToolSequence = { ts: Date.now(), tools: filtered, userIntent: userIntent.slice(0, 80) }
  await fs.mkdir(path.dirname(SEQ_PATH), { recursive: true })
  await fs.appendFile(SEQ_PATH, JSON.stringify(record) + "\n", "utf8").catch(() => {})
}

// Analyze sequences and return a workflow proposal if a new pattern is found
export async function analyzeAndPropose(): Promise<{ pattern: string; examples: string[] } | null> {
  const sequences = await loadSequences()
  const proposed  = await loadProposed()

  // Build frequency map of tool sequences (3-tool and 4-tool windows)
  const freq: Record<string, { count: number; examples: string[] }> = {}

  for (const seq of sequences) {
    for (let len = MIN_TOOLS; len <= Math.min(5, seq.tools.length); len++) {
      for (let i = 0; i <= seq.tools.length - len; i++) {
        const key = seq.tools.slice(i, i + len).join(",")
        if (!freq[key]) freq[key] = { count: 0, examples: [] }
        freq[key].count++
        if (!freq[key].examples.includes(seq.userIntent)) {
          freq[key].examples.push(seq.userIntent)
        }
      }
    }
  }

  // Find patterns above threshold that haven't been proposed
  for (const [pattern, data] of Object.entries(freq)) {
    if (data.count < MIN_OCCURRENCES) continue
    if (proposed[pattern]?.proposed) continue

    // Mark as proposed
    proposed[pattern] = { pattern, count: data.count, examples: data.examples, proposed: true, proposedAt: Date.now() }
    await saveProposed(proposed)
    return { pattern, examples: data.examples.slice(0, 3) }
  }

  return null
}

// Format a workflow proposal as a proactive surface message
export function formatWorkflowProposal(pattern: string, examples: string[]): string {
  const tools = pattern.split(",")
  const exampleStr = examples.slice(0, 2).map((e) => `"${e}"`).join(", ")
  return `I've noticed you often run this sequence of steps: ${tools.join(" → ")}.\nTriggered by: ${exampleStr}.\n\nWant me to save this as a one-word skill so you can trigger it instantly next time?`
}
