// Generator — given that gate fired, produce the actual surface.
// One sentence + one optional action. Optimized for brevity and usefulness.
import { getProvider } from "../providers/index.js"
import { formatContextForPrompt } from "../context/buffer.js"
import { selectToolDefinitionsForTask } from "../tools/index.js"
import type { Message } from "../../../protocol/types.js"

const GENERATOR_SYSTEM = `You are producing a proactive surface for a personal AI assistant. The gate determined there's something worth saying.

Rules:
- Maximum one sentence of text
- One action if applicable (use a tool)
- Sound like a colleague, not a bot
- Don't ask "would you like me to..." — either do it or say it directly
- Don't start with "I noticed" or "It looks like"
- Don't be sycophantic

Examples of good surfaces:
- "Your build failed — missing env var in staging. Want me to push a fix?"
- "That tab's been open for 3 hours. I summarized it. Close it?"
- "The PR comments came in. Two are worth reading — I flagged them."
- "Your 11am is in 8 minutes. You haven't opened the thread yet."

Output your response as if speaking directly to the user.`

export interface GeneratedSurface {
  text: string
  hasAction: boolean
}

export async function generateSurface(
  reason: string,
  model: string
): Promise<GeneratedSurface> {
  const contextStr = formatContextForPrompt()
  const prompt = `Reason to surface: ${reason}\n\n${contextStr}`

  const provider = getProvider(model)
  const messages: Message[] = [{ role: "user", content: prompt }]

  let text = ""
  for await (const chunk of provider.chat(messages, {
    model,
    systemPrompt: GENERATOR_SYSTEM,
    tools: await selectToolDefinitionsForTask(prompt),
    maxTokens: 256,
    temperature: 0.7,
  })) {
    if (chunk.type === "text") text += chunk.delta
  }

  return {
    text: text.trim(),
    hasAction: text.includes("?") || text.toLowerCase().includes("want me"),
  }
}
