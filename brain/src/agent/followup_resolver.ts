import type { Message } from "../../../protocol/types.js"

const AFFIRMATIVE = new Set([
  "yes", "yep", "yeah", "sure", "ok", "okay", "do it", "go ahead", "proceed",
  "sounds good", "that one", "same", "same one", "do that", "continue", "go on",
])

const NEGATIVE = new Set(["no", "nope", "nah", "cancel", "don't", "dont", "stop that", "never mind", "nevermind"])

function normalize(text: string): string {
  return text.toLowerCase().replace(/[.!?,;:]+/g, " ").replace(/\s+/g, " ").trim()
}

function textOf(message: Message): string {
  if (typeof message.content === "string") return message.content
  return message.content.filter((p) => p.type === "text").map((p) => p.text).join(" ")
}

function recentTurns(history: Message[], limit = 10): Array<{ role: Message["role"]; text: string }> {
  return history
    .slice(-limit)
    .map((m) => ({ role: m.role, text: textOf(m).trim() }))
    .filter((m) => m.text.length > 0)
}

function lastAssistantQuestion(turns: Array<{ role: Message["role"]; text: string }>): string {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (!turn || turn.role !== "assistant") continue
    const low = turn.text.toLowerCase()
    if (turn.text.includes("?") || /\b(?:want me to|should i|shall i|can i|proceed|approve)\b/.test(low)) {
      return turn.text.slice(0, 600)
    }
  }
  return ""
}

function lastUserRequest(turns: Array<{ role: Message["role"]; text: string }>): string {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (!turn || turn.role !== "user") continue
    const n = normalize(turn.text)
    if (n.length > 6 && !AFFIRMATIVE.has(n) && !NEGATIVE.has(n)) return turn.text.slice(0, 600)
  }
  return ""
}

export function resolveFollowupMessage(
  text: string,
  history: Message[],
  lastAssistantMessage = ""
): { text: string; changed: boolean; reason?: string } {
  const norm = normalize(text)
  if (norm.length > 40 || (!AFFIRMATIVE.has(norm) && !NEGATIVE.has(norm))) {
    return { text, changed: false }
  }

  const turns = recentTurns(history)
  if (lastAssistantMessage.trim()) turns.push({ role: "assistant", text: lastAssistantMessage.trim() })
  const question = lastAssistantQuestion(turns)
  const previousRequest = lastUserRequest(turns)

  if (AFFIRMATIVE.has(norm)) {
    if (question) {
      return {
        changed: true,
        reason: "affirmed previous assistant question",
        text: [
          "The user confirmed YES to the immediately previous assistant question.",
          "Infer the intended next action from recent conversation. Do not ask the same question again.",
          `Previous assistant question: ${question}`,
          previousRequest ? `Previous user request: ${previousRequest}` : "",
        ].filter(Boolean).join("\n"),
      }
    }
    if (previousRequest) {
      return {
        changed: true,
        reason: "confirmed previous user request",
        text: `The user confirmed continuation. Proceed with their previous request if it is still safe and clear:\n${previousRequest}`,
      }
    }
  }

  if (NEGATIVE.has(norm)) {
    return {
      changed: true,
      reason: "declined previous assistant question",
      text: question
        ? `The user declined the previous assistant question/request. Do not execute it. Previous assistant question: ${question}`
        : "The user declined/cancelled the pending action. Confirm cancellation briefly.",
    }
  }

  return { text, changed: false }
}
