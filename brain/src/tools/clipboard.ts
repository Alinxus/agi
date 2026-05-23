import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

// Injected by server.ts — reads/writes clipboard via connected shell
let clipboardReader: (() => Promise<string>) | null = null
let clipboardWriter: ((text: string) => Promise<void>) | null = null

export function setClipboardBridge(
  reader: () => Promise<string>,
  writer: (text: string) => Promise<void>
): void {
  clipboardReader = reader
  clipboardWriter = writer
}

export const clipboardToolDefinitions: ToolDefinition[] = [
  {
    name: "clipboard_read",
    description: "Read the current contents of the clipboard.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "clipboard_write",
    description: "Write text to the clipboard.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to copy to clipboard" },
      },
      required: ["text"],
    },
  },
]

export async function executeClipboardTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  if (!clipboardReader || !clipboardWriter) {
    return { success: false, error: "No shell connected — clipboard unavailable." }
  }

  try {
    if (name === "clipboard_read") {
      const text = await clipboardReader()
      return { success: true, data: text }
    }

    if (name === "clipboard_write") {
      const text = input["text"] as string
      const previous = await clipboardReader()
      await clipboardWriter(text)
      return {
        success: true,
        data: "Copied to clipboard",
        undoPayload: { type: "clipboard", data: previous },
      }
    }

    return { success: false, error: `Unknown clipboard tool: ${name}` }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}
