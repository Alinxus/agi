// Context compression — prevents model context limit crashes on long sessions.
// Mirrors hermes's structured summarization: Active Task / Completed Actions / Blocked / etc.
// Iterative: 2nd+ compression updates the previous summary instead of rebuilding from scratch.
// Phase 1: cheap pruning (no LLM). Phase 2: structured LLM summarization.

import { getProvider } from "../providers/index.js"
import { config } from "../config.js"
import type { Message } from "../../../protocol/types.js"

const COMPRESS_AFTER_MESSAGES = 30
const PROTECT_HEAD = 2
const PROTECT_TAIL = 8

// Phase 1: strip large tool results before sending to LLM (cheap, no API call)
function pruneToolResults(messages: Message[]): Message[] {
  return messages.map((m) => {
    if (m.role !== "user") return m
    const text = typeof m.content === "string" ? m.content : ""
    // Compress large [Tool: X] result blocks
    if (!text.startsWith("[Tool:")) return m
    if (text.length <= 1000) return m
    const header = text.slice(0, text.indexOf("\n") + 1)
    return { ...m, content: `${header}[output omitted — ${text.length} chars]` }
  })
}

const SUMMARIZER_SYSTEM = `You are compressing a conversation transcript for context management.
Produce a structured continuity packet using EXACTLY these sections. Be specific — include file paths, commands, values.

## Active Task
[Copy the user's current/most recent request verbatim]

## Goal
[What the user is trying to accomplish overall]

## Completed Actions
[Numbered list: 1. ACTION on target — outcome. Include file names, commands, results]

## Active State
[Working directory, modified files, current test/build status, server state]

## Continuity Packet
[The exact next action the agent should take, current step, pending approvals, staged artifacts, active todos, task/run IDs if known, and what must not be repeated]

## Blocked / Errors
[Any unresolved errors, blockers, or failures]

## Key Decisions
[WHY specific approaches were chosen — constraints, preferences, trade-offs]

## Remaining Work
[What still needs to be done, in order]

## Critical Values
[Config values, passwords (write "[REDACTED]"), port numbers, env vars, exact strings the agent needs]

Rules: Third-person past tense except Continuity Packet may be imperative. Specific over vague. Under 550 words total. Plain text only.`

const UPDATER_SYSTEM = `You are UPDATING an existing context summary with new information from additional conversation turns.
Preserve all existing information. Add new completed actions to the list. Update "Active State", "Continuity Packet", and "Remaining Work".
Do not re-summarize from scratch — treat the existing summary as ground truth and ADD to it.

Output the complete updated summary using the same section structure.`

// Per-session compression state (keyed by sessionId)
const compressionState = new Map<string, { previousSummary: string; lastSavings: number }>()

export function getCompressionState(sessionId: string): { previousSummary: string; lastSavings: number } {
  return compressionState.get(sessionId) ?? { previousSummary: "", lastSavings: 100 }
}

export function needsCompression(messages: Message[]): boolean {
  if (messages.length >= COMPRESS_AFTER_MESSAGES) return true
  const size = messages.reduce((acc, m) => {
    const t = typeof m.content === "string" ? m.content : JSON.stringify(m.content)
    return acc + t.length
  }, 0)
  return size > 100_000
}

export async function compressHistory(messages: Message[], sessionId: string): Promise<Message[]> {
  const compressable = messages.length - PROTECT_HEAD - PROTECT_TAIL
  if (compressable <= 0) return messages

  const state = getCompressionState(sessionId)

  // Anti-thrashing: if last compression saved <10%, skip
  if (state.lastSavings < 10 && state.previousSummary.length > 0) {
    console.log("[compressor] Skipping — last compression saved <10%")
    return messages
  }

  const head = messages.slice(0, PROTECT_HEAD)
  const middle = messages.slice(PROTECT_HEAD, messages.length - PROTECT_TAIL)
  const tail = messages.slice(-PROTECT_TAIL)

  if (middle.length === 0) return messages

  const isUpdate = !!state.previousSummary

  // Phase 1: prune large tool results (no LLM)
  const pruned = pruneToolResults(middle)

  const middleText = pruned
    .map((m) => {
      const text = typeof m.content === "string"
        ? m.content
        : (m.content as Array<{ type: string; text?: string }>)
            .filter((p) => p.type === "text")
            .map((p) => p.text ?? "")
            .join(" ")
      return `${m.role}: ${text.slice(0, 800)}`
    })
    .join("\n")

  let summary = ""
  try {
    const provider = getProvider(config.defaultModel)
    const isUpdate = !!state.previousSummary

    const userContent = isUpdate
      ? `Existing summary:\n${state.previousSummary}\n\nNew turns to incorporate:\n${middleText}`
      : `Conversation transcript:\n${middleText}`

    for await (const chunk of provider.chat(
      [{ role: "user", content: userContent }],
      {
        model: config.defaultModel,
        systemPrompt: isUpdate ? UPDATER_SYSTEM : SUMMARIZER_SYSTEM,
        maxTokens: 600,
        temperature: 0,
      }
    )) {
      if (chunk.type === "text") summary += chunk.delta
    }
  } catch {
    summary = `[${middle.length} earlier turns summarized — context compressed to fit model limits]`
  }

  const summaryMessage: Message = {
    role: "user",
    content: `[Context summary — earlier turns]\n${summary.trim()}\n\n--- END SUMMARY — respond to the most recent message below, not this summary ---`,
  }

  const compressed = [...head, summaryMessage, ...tail]

  // Track state for next compression
  const savings = Math.round((1 - compressed.length / messages.length) * 100)
  compressionState.set(sessionId, { previousSummary: summary.trim(), lastSavings: savings })

  console.log(`[compressor] ${messages.length} → ${compressed.length} messages (saved ${savings}%, ${isUpdate ? "updated" : "fresh"} summary)`)
  return compressed
}
