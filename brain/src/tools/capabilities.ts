import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { executeAutomationTool } from "./automation.js"
import { executeScreenTool } from "./screen.js"

type CapabilityId =
  | "camera_vision"
  | "screen_vision"
  | "app_feature"

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const CAPABILITIES = [
  {
    id: "camera_vision",
    label: "See through the camera",
    source: "Native camera preview app + screen vision",
    status: "available_when_shell_connected",
    permission: "Uses the native camera preview app, so OS camera permission stays visible and user-controlled.",
    examples: [
      "Look through my camera and tell me whether the notebook is in frame.",
      "Use the camera to read the label in front of me.",
    ],
  },
  {
    id: "screen_vision",
    label: "See the current screen",
    source: "Marrow screenshot + OCR + vision model",
    status: "available_when_shell_connected",
    permission: "Requires screen capture permission from the shell.",
    examples: [
      "Summarize what is on my screen.",
      "Find the button I should click next.",
    ],
  },
  {
    id: "app_feature",
    label: "Use an app's visible UI as a capability",
    source: "Native app launch/focus + computer-use loop",
    status: "available_when_shell_connected",
    permission: "Only uses app UI that the user can see and control.",
    examples: [
      "Open Calculator and calculate this.",
      "Open Spotify and play focus music.",
    ],
  },
] as const

export const capabilityToolDefinitions: ToolDefinition[] = [
  {
    name: "capability_list",
    description:
      "List high-level capabilities Marrow can compose from connected apps, OS features, and existing tools. Use before deciding how to route requests like camera, seeing, app features, sensors, or using another app as a tool.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "capability_use",
    description:
      "Use a high-level app-backed capability. For camera_vision, opens the native camera preview app, waits for the feed, then analyzes the visible camera view. Use camera_vision only when the user explicitly asks Marrow to look/see through the camera.",
    parameters: {
      type: "object",
      properties: {
        capability: {
          type: "string",
          enum: ["camera_vision", "screen_vision", "app_feature"],
          description: "The capability to use.",
        },
        question: {
          type: "string",
          description: "The specific thing to answer from the camera/screen/app state.",
        },
        appName: {
          type: "string",
          description: "For app_feature: app to open/focus, e.g. Calculator, Spotify, Chrome.",
        },
        goal: {
          type: "string",
          description: "For app_feature: what to accomplish inside the app UI.",
        },
      },
      required: ["capability"],
    },
  },
]

function normalizeCapability(value: unknown): CapabilityId | null {
  const raw = String(value ?? "").trim().toLowerCase().replace(/[-\s]+/g, "_")
  if (raw === "camera" || raw === "webcam" || raw === "see_camera") return "camera_vision"
  if (raw === "screen" || raw === "screenshot") return "screen_vision"
  if (raw === "app" || raw === "app_ui") return "app_feature"
  return ["camera_vision", "screen_vision", "app_feature"].includes(raw)
    ? raw as CapabilityId
    : null
}

async function useCameraVision(input: Record<string, unknown>): Promise<ToolResult> {
  const question = String(input["question"] ?? "What can you see through the camera feed?")
  const launched = await executeAutomationTool("app_launch", { appName: "Camera" })
  if (!launched.success) {
    return {
      success: false,
      error: launched.error ?? "Could not open the native camera preview app.",
      data: { capability: "camera_vision", launch: launched },
    }
  }

  await sleep(2600)
  const analyzed = await executeScreenTool("screenshot", {
    question: `The native camera preview app should be visible. Answer this using the camera preview if present: ${question}`,
  })

  return analyzed.success
    ? {
        success: true,
        data: {
          capability: "camera_vision",
          source: "Native camera preview app",
          launch: launched,
          analysis: analyzed.data,
        },
      }
    : {
        success: false,
        error: analyzed.error ?? "Camera opened, but screen analysis failed.",
        data: {
          capability: "camera_vision",
          source: "Native camera preview app",
          launch: launched,
          analysis: analyzed.data,
        },
      }
}

async function useScreenVision(input: Record<string, unknown>): Promise<ToolResult> {
  const question = String(input["question"] ?? "What is visible on the current screen?")
  const analyzed = await executeScreenTool("screenshot", { question })
  return analyzed.success
    ? { success: true, data: { capability: "screen_vision", analysis: analyzed.data } }
    : analyzed
}

async function useAppFeature(input: Record<string, unknown>): Promise<ToolResult> {
  const appName = String(input["appName"] ?? "").trim()
  const goal = String(input["goal"] ?? input["question"] ?? "").trim()
  if (!appName) return { success: false, error: "app_feature requires appName." }
  if (!goal) return { success: false, error: "app_feature requires goal or question." }

  const launched = await executeAutomationTool("app_launch_verified", { appName, waitMs: 2200 })
  const launchResult = launched.success
    ? launched
    : await executeAutomationTool("app_launch", { appName })
  if (!launchResult.success) {
    return {
      success: false,
      error: launchResult.error ?? `Could not open ${appName}.`,
      data: { capability: "app_feature", appName, launch: launchResult },
    }
  }

  await sleep(700)
  const result = await executeScreenTool("computer_use", {
    goal: `Use ${appName}'s visible app UI to accomplish: ${goal}`,
  })
  return result.success
    ? { success: true, data: { capability: "app_feature", appName, launch: launchResult, result: result.data } }
    : { success: false, error: result.error ?? `${appName} UI automation failed.`, data: { capability: "app_feature", appName, launch: launchResult, result: result.data } }
}

export async function executeCapabilityTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  if (name === "capability_list") {
    return { success: true, data: { capabilities: CAPABILITIES } }
  }

  if (name !== "capability_use") {
    return { success: false, error: `Unknown capability tool: ${name}` }
  }

  const capability = normalizeCapability(input["capability"])
  if (!capability) return { success: false, error: "Unknown capability. Use capability_list first." }

  if (capability === "camera_vision") return useCameraVision(input)
  if (capability === "screen_vision") return useScreenVision(input)
  return useAppFeature(input)
}
