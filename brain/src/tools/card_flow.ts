import { v4 as uuidv4 } from "uuid"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { captureRawScreen, resolveGridPoint } from "./screen.js"

export type CardFlowBroadcaster = (payload: Record<string, unknown>) => void
let _broadcaster: CardFlowBroadcaster | null = null

export function setCardFlowBroadcaster(fn: CardFlowBroadcaster): void {
  _broadcaster = fn
}

// ── Tool definitions ─────────────────────────────────────────────────────────

export const cardFlowToolDefinitions: ToolDefinition[] = [
  {
    name: "card_flow",
    description: `Launch a floating interactive card overlay on the user's screen. Use this instead of long text responses whenever structured interaction, a decision, a status update, or a learning moment would serve better. The card appears in the right screen position for the context.

Step types:
- info: title + explanation (Prev/Next navigation)
- quiz: title + content + choices + correctIndex + hint (comprehension check with correct/wrong feedback)
- demo: title + code or example content (styled distinctly)
- choice: title + content + choices (user picks one, brain receives answer and acts on it — use for decisions)
- checklist: title + items[] (user checks each item, Continue when done)
- input: title + prompt + placeholder (user types a response, brain receives it)
- confirm: title + content + consequences[] + yesLabel/noLabel (approval card, brain receives yes/no)
- summary: title + content + bullets[] + icon (evidence/completion card, just dismiss)

Anchoring — where the card appears:
- cursor (default): near the cursor — good for teaching, in-context decisions
- bottom-right: unobtrusive corner — good for background task summaries, notifications
- top-right: good for status updates during active work
- center: demands attention — use for confirm steps and important decisions
- top-left: rare, good for passive monitoring feedback

Use card_flow proactively: after completing a complex operator task (summary card), when the user needs to make a decision (choice card), when gathering a required input (input card), or when teaching a concept (lesson steps).`,
    parameters: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description: "Short label shown in the card header (e.g. 'Deployment', 'React Hooks', 'File cleanup')",
        },
        steps: {
          type: "array",
          description: `Array of step objects. Each has: title (string), content (string, optional for checklist/summary), type (see above). Additional per type:
- quiz: choices (string[]), correctIndex (number), hint (string, optional)
- choice: choices (string[])
- checklist: items (string[])
- input: prompt (string), placeholder (string, optional)
- confirm: consequences (string[], optional), yesLabel (string, optional), noLabel (string, optional)
- summary: bullets (string[], optional), icon ("success"|"warning"|"info", optional)`,
          items: { type: "object" },
        },
        anchor: {
          type: "string",
          enum: ["cursor", "point", "active-window", "bottom-right", "top-right", "center", "top-left"],
          description: "Where the card appears on screen. Use point + targetX/targetY when the card should point at a visible UI element.",
        },
        targetX: {
          type: "number",
          description: "Optional screen pixel X coordinate for anchor='point'.",
        },
        targetY: {
          type: "number",
          description: "Optional screen pixel Y coordinate for anchor='point'.",
        },
        targetCell: {
          type: "number",
          description: "Optional hidden screen-grid cell for anchor='point'. Marrow maps it to targetX/targetY in the background.",
        },
        columns: {
          type: "number",
          description: "Optional grid columns used with targetCell. Default 64.",
        },
        rows: {
          type: "number",
          description: "Optional grid rows used with targetCell. Default 36.",
        },
        targetCellPx: {
          type: "number",
          description: "Optional preferred hidden-grid cell size in pixels, used with targetCell.",
        },
        xOffsetPct: {
          type: "number",
          description: "Optional 0.0-1.0 horizontal position inside targetCell. Default 0.5.",
        },
        yOffsetPct: {
          type: "number",
          description: "Optional 0.0-1.0 vertical position inside targetCell. Default 0.5.",
        },
        style: {
          type: "string",
          enum: ["tooltip", "sidebar"],
          description: "tooltip = compact (default), sidebar = wider for more content",
        },
        flowId: {
          type: "string",
          description: "Optional ID to correlate card_flow_response events. Auto-generated if omitted.",
        },
      },
      required: ["topic", "steps"],
    },
  },
]

// ── Execution ─────────────────────────────────────────────────────────────────

export async function executeCardFlowTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const topic   = String(input["topic"] ?? "").trim()
  const rawSteps = input["steps"]
  const anchor  = String(input["anchor"] ?? "cursor")
  const style   = String(input["style"] ?? "tooltip")
  const flowId  = String(input["flowId"] ?? uuidv4())
  let targetX = num(input["targetX"] ?? input["anchorX"] ?? input["x"])
  let targetY = num(input["targetY"] ?? input["anchorY"] ?? input["y"])

  if (!topic) return { success: false, error: "card_flow requires topic" }
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return { success: false, error: "card_flow requires at least one step" }
  }

  const targetCell = num(input["targetCell"] ?? input["cell"])
  if ((targetX === undefined || targetY === undefined) && targetCell !== undefined) {
    const screen = await captureRawScreen()
    if (!screen) return { success: false, error: "card_flow targetCell requires a connected shell screenshot." }
    const point = resolveGridPoint(targetCell, screen.width, screen.height, input)
    targetX = point.x
    targetY = point.y
  }

  const steps = rawSteps.map((s: unknown) => {
    const step = (s ?? {}) as Record<string, unknown>
    const type = String(step["type"] ?? "info")
    const base: Record<string, unknown> = {
      title:   String(step["title"] ?? "").trim(),
      content: String(step["content"] ?? "").trim(),
      type,
    }
    if (Array.isArray(step["choices"]))      base["choices"]      = step["choices"].map(String)
    if (Array.isArray(step["items"]))        base["items"]        = step["items"].map(String)
    if (Array.isArray(step["consequences"])) base["consequences"] = step["consequences"].map(String)
    if (Array.isArray(step["bullets"]))      base["bullets"]      = step["bullets"].map(String)
    if (typeof step["correctIndex"] === "number") base["correctIndex"] = step["correctIndex"]
    if (step["hint"])        base["hint"]        = String(step["hint"])
    if (step["prompt"])      base["prompt"]      = String(step["prompt"])
    if (step["placeholder"]) base["placeholder"] = String(step["placeholder"])
    if (step["yesLabel"])    base["yesLabel"]    = String(step["yesLabel"])
    if (step["noLabel"])     base["noLabel"]     = String(step["noLabel"])
    if (step["icon"])        base["icon"]        = String(step["icon"])
    return base
  })

  if (!_broadcaster) {
    return { success: false, error: "No shell connected — card_flow requires the Marrow desktop shell." }
  }

  _broadcaster({
    flowId,
    topic,
    steps,
    anchor,
    style,
    ...(targetX !== undefined ? { targetX } : {}),
    ...(targetY !== undefined ? { targetY } : {}),
  })

  return {
    success: true,
    data: {
      flowId,
      topic,
      stepCount: steps.length,
      anchor,
      style,
      ...(targetX !== undefined ? { targetX } : {}),
      ...(targetY !== undefined ? { targetY } : {}),
      note: `Card launched on screen (flowId: ${flowId}). Choice/input/confirm responses will arrive as card_flow_response events and be automatically injected into the conversation.`,
    },
  }
}

function num(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
  return Number.isFinite(n) ? n : undefined
}
