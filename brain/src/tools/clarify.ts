// Clarify tool — ask the user a clarifying question mid-task.
// Blocks the agent until the user responds (via WS clarify_answer event).
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

const MAX_CHOICES = 4
const CLARIFY_TIMEOUT_MS = 120_000

type ClarifyCallback = (question: string, choices: string[]) => Promise<string>
let _callback: ClarifyCallback | null = null

export function setClarifyCallback(fn: ClarifyCallback): void {
  _callback = fn
}

export const clarifyToolDefinitions: ToolDefinition[] = [
  {
    name: "clarify",
    description: "Ask the user a clarifying question when you need more information to proceed. Supports multiple-choice (up to 4 options + Other) or open-ended. Blocks until the user responds. Use when the task is genuinely ambiguous — don't ask for trivial decisions you can make yourself.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question to present to the user" },
        choices: {
          type: "array",
          items: { type: "string" },
          description: "Up to 4 predefined choices. Omit for open-ended. UI always appends an Other option.",
        },
      },
      required: ["question"],
    },
  },
]

export async function executeClarifyTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const question = (input["question"] as string)?.trim()
  if (!question) return { success: false, error: "clarify requires 'question'" }

  let choices: string[] = []
  if (Array.isArray(input["choices"])) {
    choices = (input["choices"] as unknown[]).map((c) => String(c).trim()).filter(Boolean).slice(0, MAX_CHOICES)
  }

  if (!_callback) {
    return { success: false, error: "Clarify not available — shell not connected" }
  }

  try {
    const answer = await _callback(question, choices)
    return {
      success: true,
      data: {
        question,
        choices_offered: choices.length > 0 ? choices : null,
        user_response: answer.trim(),
      },
    }
  } catch (e) {
    return { success: false, error: "Clarify failed: " + String(e) }
  }
}
