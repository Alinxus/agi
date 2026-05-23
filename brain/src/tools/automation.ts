// Automation tool — sends mouse/keyboard/app actions to the connected shell.
// The shell executes them using native OS APIs (CGEvent on macOS, SendInput on Windows).
// Brain decides WHAT to do (via computer_use vision loop), shell decides HOW.

import { v4 as uuidv4 } from "uuid"
import type {
  ToolDefinition,
  ToolResult,
  AutomationActionPayload,
} from "../../../protocol/types.js"

// Injected by server.ts — sends an action to the shell and awaits the result
let actionExecutor:
  | ((payload: AutomationActionPayload) => Promise<{ success: boolean; error?: string }>)
  | null = null

export function setActionExecutor(
  fn: (payload: AutomationActionPayload) => Promise<{ success: boolean; error?: string }>
): void {
  actionExecutor = fn
}

export const automationToolDefinitions: ToolDefinition[] = [
  {
    name: "mouse_click",
    description: "Click the mouse at a specific screen coordinate.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate in pixels" },
        y: { type: "number", description: "Y coordinate in pixels" },
        button: {
          type: "string",
          description: "Mouse button",
          enum: ["left", "right", "middle"],
        },
        clickCount: {
          type: "number",
          description: "Number of clicks at this coordinate, usually 1; use 2 for double-click.",
        },
        durationMs: {
          type: "number",
          description: "Optional cursor travel duration in ms. Default is a short smooth move.",
        },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "mouse_move",
    description: "Move the mouse cursor to a screen coordinate without clicking.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate in pixels" },
        y: { type: "number", description: "Y coordinate in pixels" },
        durationMs: {
          type: "number",
          description: "Optional cursor travel duration in ms. Default is a short smooth move.",
        },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "keyboard_type",
    description:
      "Type text as if typed on the keyboard. Use for filling text fields, writing in editors, composing messages.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to type" },
        delayMs: {
          type: "number",
          description: "Delay between keystrokes in ms (default: 30)",
        },
      },
      required: ["text"],
    },
  },
  {
    name: "keyboard_key",
    description:
      "Press a key or key combination. E.g. Enter, Tab, Escape, cmd+c, ctrl+v, cmd+t.",
    parameters: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description:
            "Key name or combo. Modifiers: cmd/ctrl/alt/shift. E.g. 'Enter', 'cmd+t', 'ctrl+shift+i'",
        },
      },
      required: ["key"],
    },
  },
  {
    name: "app_launch",
    description: "Launch an application directly through the native OS shell by name or path. Use this for direct commands like 'open Chrome', 'launch Spotify', or 'open VS Code' before using screenshot/computer_use.",
    parameters: {
      type: "object",
      properties: {
        appName: {
          type: "string",
          description: "Application name or common alias, e.g. 'Chrome', 'Google Chrome', 'Safari', 'Terminal', 'VS Code', 'Spotify'",
        },
        appPath: {
          type: "string",
          description: "Full path to executable (optional, overrides appName)",
        },
      },
      required: ["appName"],
    },
  },
  {
    name: "app_launch_verified",
    description: "Launch an application directly, wait briefly, and verify that its process or main window appeared. Prefer this for user-facing commands like 'open Chrome' when Marrow should be certain it actually opened.",
    parameters: {
      type: "object",
      properties: {
        appName: {
          type: "string",
          description: "Application name or common alias, e.g. 'Chrome', 'Google Chrome', 'VS Code', 'Spotify'",
        },
        appPath: {
          type: "string",
          description: "Full path to executable (optional, overrides appName)",
        },
        waitMs: {
          type: "number",
          description: "How long to wait before verifying, default 1800ms",
        },
      },
      required: ["appName"],
    },
  },
  {
    name: "scroll",
    description: "Scroll at a screen coordinate. direction: 'up' or 'down'. amount: pixels (default 300).",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate to scroll at" },
        y: { type: "number", description: "Y coordinate to scroll at" },
        direction: { type: "string", enum: ["up", "down"], description: "Scroll direction" },
        amount: { type: "number", description: "Scroll amount in pixels (default 300)" },
        durationMs: { type: "number", description: "Optional cursor travel duration in ms before scrolling" },
      },
      required: ["x", "y", "direction"],
    },
  },
  {
    name: "app_focus_by_name",
    description: "Bring a running application to the foreground by name without screen-clicking. Use for direct commands like 'switch to Chrome' or 'focus VS Code'.",
    parameters: {
      type: "object",
      properties: {
        appName: { type: "string", description: "Application name to focus" },
      },
      required: ["appName"],
    },
  },
  {
    name: "app_focus_by_name_verified",
    description: "Bring a running application to the foreground and verify that a matching process/window exists. Prefer this when the user explicitly asks to switch/focus an app.",
    parameters: {
      type: "object",
      properties: {
        appName: { type: "string", description: "Application name to focus" },
        waitMs: { type: "number", description: "How long to wait before verification, default 500ms" },
      },
      required: ["appName"],
    },
  },
  {
    name: "window_focus_verified",
    description: "Focus a visible window by partial title and verify the window exists. Use this when the user names a document, tab, or window title rather than an app name.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Partial window title to focus, e.g. 'package.json', 'Gmail', 'Marrow'" },
        waitMs: { type: "number", description: "How long to wait before verification, default 500ms" },
      },
      required: ["title"],
    },
  },
]

async function sendAction(
  type: AutomationActionPayload["type"],
  params: Partial<AutomationActionPayload>
): Promise<ToolResult> {
  if (!actionExecutor) {
    return { success: false, error: "No shell connected — cannot execute automation." }
  }

  const payload: AutomationActionPayload = {
    actionId: uuidv4(),
    type,
    ...params,
  }

  try {
    const result = await actionExecutor(payload)
    return result.success
      ? { success: true, data: `${type} executed` }
      : { success: false, ...(result.error ? { error: result.error } : { error: "Action failed" }) }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}

export async function executeAutomationTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  switch (name) {
    case "mouse_click":
      return sendAction("mouse_click", {
        x: input["x"] as number,
        y: input["y"] as number,
        button: (input["button"] as AutomationActionPayload["button"]) ?? "left",
        clickCount: (input["clickCount"] as number | undefined) ?? 1,
        durationMs: (input["durationMs"] as number | undefined) ?? 140,
      })

    case "mouse_move":
      return sendAction("mouse_move", {
        x: input["x"] as number,
        y: input["y"] as number,
        durationMs: (input["durationMs"] as number | undefined) ?? 120,
      })

    case "keyboard_type":
      return sendAction("keyboard_type", {
        text: input["text"] as string,
      })

    case "keyboard_key":
      return sendAction("keyboard_key", {
        key: input["key"] as string,
      })

    case "app_launch":
      return sendAction("app_launch", {
        appName: input["appName"] as string,
        ...(input["appPath"] ? { appPath: input["appPath"] as string } : {}),
      })

    case "app_launch_verified":
      return sendAction("app_launch_verified", {
        appName: input["appName"] as string,
        ...(input["appPath"] ? { appPath: input["appPath"] as string } : {}),
        waitMs: (input["waitMs"] as number | undefined) ?? 1800,
      })

    case "scroll":
      return sendAction("scroll", {
        x: input["x"] as number,
        y: input["y"] as number,
        direction: input["direction"] as string,
        amount: (input["amount"] as number | undefined) ?? 300,
        durationMs: (input["durationMs"] as number | undefined) ?? 90,
      })

    case "app_focus_by_name":
      return sendAction("app_focus_by_name", {
        appName: input["appName"] as string,
      })

    case "app_focus_by_name_verified":
      return sendAction("app_focus_by_name_verified", {
        appName: input["appName"] as string,
        waitMs: (input["waitMs"] as number | undefined) ?? 500,
      })

    case "window_focus_verified":
      return sendAction("window_focus_by_title_verified", {
        title: input["title"] as string,
        waitMs: (input["waitMs"] as number | undefined) ?? 500,
      })

    default:
      return { success: false, error: `Unknown automation tool: ${name}` }
  }
}
