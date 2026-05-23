// teach_lesson is a focused alias for card_flow, pre-scoped to interactive learning.
// The card_flow tool is the general-purpose primitive; use it directly for non-teaching use cases.
import { executeCardFlowTool, setCardFlowBroadcaster } from "./card_flow.js"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

export { setCardFlowBroadcaster as setTeachBroadcaster }

export const teachToolDefinitions: ToolDefinition[] = [
  {
    name: "teach_lesson",
    description:
      "Launch an interactive step-by-step teaching overlay (alias for card_flow with lesson-optimized defaults). Use when the active profile is interactive-learner or the user asks to 'teach me', 'walk me through', or 'explain interactively'. For non-teaching interactive cards (decisions, confirmations, summaries) use card_flow directly.",
    parameters: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Topic being taught" },
        steps: {
          type: "array",
          description: "Lesson steps. Each: {title, content, type('info'|'quiz'|'demo'), choices[]?, correctIndex?, hint?}. 4-8 steps ideal.",
          items: { type: "object" },
        },
        style: { type: "string", enum: ["tooltip", "sidebar"], description: "tooltip (default) or sidebar" },
      },
      required: ["topic", "steps"],
    },
  },
]

export async function executeTeachTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  return executeCardFlowTool("card_flow", {
    ...input,
    anchor: "cursor",
    style: input["style"] ?? "tooltip",
  })
}
