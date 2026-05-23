import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import {
  createActionItem,
  createGoal,
  getDailyRecap,
  listActionItems,
  listGoals,
  listStructuredConversations,
  searchScreenActivity,
  updateActionItem,
  updateGoalProgress,
} from "../spine/db.js"
import { saveStructuredConversation, structureConversationText, updateGoalsFromText } from "../life/structuring.js"
import { suggestFollowupQuestion } from "../life/followup.js"

export const lifeToolDefinitions: ToolDefinition[] = [
  {
    name: "life_rewind_search",
    description: "Search local screen/activity history by app, window title, URL, or OCR text.",
    parameters: { type: "object", properties: { query: { type: "string" }, limit: { type: "number" } }, required: ["query"] },
  },
  {
    name: "life_daily_recap",
    description: "Get a local daily recap: screen activity, recent structured conversations, action items, and goals.",
    parameters: { type: "object", properties: { hours: { type: "number" } }, required: [] },
  },
  {
    name: "life_conversation_capture",
    description: "Structure a transcript/text into title, overview, category, action items, and events, then save it.",
    parameters: { type: "object", properties: { transcript: { type: "string" }, source: { type: "string" } }, required: ["transcript"] },
  },
  {
    name: "life_conversation_preview",
    description: "Preview how a transcript/text would be structured without saving it.",
    parameters: { type: "object", properties: { transcript: { type: "string" } }, required: ["transcript"] },
  },
  {
    name: "life_conversation_list",
    description: "List recent structured conversations captured from audio, screen, chat, or external text.",
    parameters: { type: "object", properties: { limit: { type: "number" } }, required: [] },
  },
  {
    name: "life_followup_question",
    description: "Suggest one sharp, context-specific follow-up question for an active conversation.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  {
    name: "life_action_item_create",
    description: "Create a local action item/task from a conversation, screen moment, or user request.",
    parameters: { type: "object", properties: { description: { type: "string" }, dueAt: { type: "string" }, source: { type: "string" } }, required: ["description"] },
  },
  {
    name: "life_action_item_list",
    description: "List local action items/tasks. Use for follow-ups and open loops.",
    parameters: { type: "object", properties: { completed: { type: "boolean" }, limit: { type: "number" } }, required: [] },
  },
  {
    name: "life_action_item_update",
    description: "Update or complete a local action item/task.",
    parameters: { type: "object", properties: { id: { type: "string" }, description: { type: "string" }, completed: { type: "boolean" }, dueAt: { type: "string" } }, required: ["id"] },
  },
  {
    name: "life_goal_create",
    description: "Create a local goal to track over time.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        kind: { type: "string", enum: ["boolean", "numeric", "scale"] },
        targetValue: { type: "number" },
        currentValue: { type: "number" },
        unit: { type: "string" },
        reasoning: { type: "string" },
      },
      required: ["title"],
    },
  },
  {
    name: "life_goal_list",
    description: "List local active goals and progress.",
    parameters: { type: "object", properties: { activeOnly: { type: "boolean" } }, required: [] },
  },
  {
    name: "life_goal_update",
    description: "Update progress for a local goal.",
    parameters: { type: "object", properties: { id: { type: "string" }, currentValue: { type: "number" } }, required: ["id", "currentValue"] },
  },
  {
    name: "life_goal_extract_progress",
    description: "Extract and apply goal progress from user text if it mentions an active goal.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
]

export async function executeLifeTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  switch (name) {
    case "life_rewind_search":
      return { success: true, data: { results: searchScreenActivity(input["query"] as string, (input["limit"] as number | undefined) ?? 20) } }
    case "life_daily_recap":
      return { success: true, data: getDailyRecap(Date.now() - ((input["hours"] as number | undefined) ?? 24) * 3_600_000) }
    case "life_conversation_preview":
      return { success: true, data: structureConversationText(input["transcript"] as string) }
    case "life_conversation_capture": {
      const source = (input["source"] as string | undefined) ?? "chat"
      const normalizedSource = ["audio", "screen", "chat", "external"].includes(source) ? source as "audio" | "screen" | "chat" | "external" : "chat"
      return { success: true, data: saveStructuredConversation({ source: normalizedSource, transcript: input["transcript"] as string }) }
    }
    case "life_conversation_list":
      return { success: true, data: { conversations: listStructuredConversations((input["limit"] as number | undefined) ?? 20) } }
    case "life_followup_question":
      return { success: true, data: suggestFollowupQuestion(input["text"] as string) }
    case "life_action_item_create": {
      const id = createActionItem({
        description: input["description"] as string,
        completed: false,
        dueAt: (input["dueAt"] as string | undefined) ?? "",
        source: (input["source"] as string | undefined) ?? "manual",
        conversationId: "",
        confidence: 0.85,
      })
      return { success: true, data: { id } }
    }
    case "life_action_item_list":
      return {
        success: true,
        data: {
          actionItems: listActionItems({
            ...(typeof input["completed"] === "boolean" ? { completed: input["completed"] as boolean } : {}),
            limit: (input["limit"] as number | undefined) ?? 50,
          }),
        },
      }
    case "life_action_item_update": {
      const ok = updateActionItem(input["id"] as string, {
        ...(typeof input["description"] === "string" ? { description: input["description"] as string } : {}),
        ...(typeof input["completed"] === "boolean" ? { completed: input["completed"] as boolean } : {}),
        ...(typeof input["dueAt"] === "string" ? { dueAt: input["dueAt"] as string } : {}),
      })
      return ok ? { success: true, data: { updated: input["id"] } } : { success: false, error: "Action item not found" }
    }
    case "life_goal_create": {
      const id = createGoal({
        title: input["title"] as string,
        kind: (input["kind"] as "boolean" | "numeric" | "scale" | undefined) ?? "numeric",
        targetValue: (input["targetValue"] as number | undefined) ?? 1,
        currentValue: (input["currentValue"] as number | undefined) ?? 0,
        unit: (input["unit"] as string | undefined) ?? "",
        active: true,
        reasoning: (input["reasoning"] as string | undefined) ?? "",
      })
      return { success: true, data: { id } }
    }
    case "life_goal_list":
      return { success: true, data: { goals: listGoals(input["activeOnly"] as boolean | undefined ?? true) } }
    case "life_goal_update": {
      const ok = updateGoalProgress(input["id"] as string, input["currentValue"] as number)
      return ok ? { success: true, data: { updated: input["id"] } } : { success: false, error: "Goal not found" }
    }
    case "life_goal_extract_progress":
      return { success: true, data: { updates: updateGoalsFromText(input["text"] as string) } }
    default:
      return { success: false, error: `Unknown life tool: ${name}` }
  }
}
