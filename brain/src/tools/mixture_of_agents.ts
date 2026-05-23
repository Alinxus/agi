// Mixture of Agents - ensemble reasoning via multiple model calls.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { getProvider } from "../providers/index.js"

export const moaToolDefinitions: ToolDefinition[] = [
  {
    name: "mixture_of_agents",
    description: "Route a hard problem through multiple models and aggregate their responses. Use for complex reasoning tasks. Makes 4 reference calls + 1 aggregator call.",
    parameters: { type: "object", properties: { task: { type: "string", description: "The complex task to reason about" }, models: { type: "array", items: { type: "string" }, description: "Models to use as reference" } }, required: ["task"] },
  },
]

export async function executeMOATool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const task = input["task"] as string
  if (!task) return { success: false, error: "mixture_of_agents requires a task" }
  const models = (input["models"] as string[]) ?? ["claude-sonnet-4-20250514", "gpt-4o", "claude-opus-4-20250414", "o4-mini"]
  console.log("[moa] Running " + models.length + " reference models")
  const referenceResponses = await Promise.allSettled(
    models.map(async (model) => {
      const provider = getProvider(model)
      let response = ""
      for await (const chunk of provider.chat([{ role: "user", content: task }], { model, maxTokens: 2000 })) {
        if (chunk.type === "text") response += chunk.delta
      }
      return { model, response }
    })
  )
  const references = referenceResponses.filter((r): r is PromiseFulfilledResult<{ model: string; response: string }> => r.status === "fulfilled").map((r) => r.value)
  if (references.length === 0) return { success: false, error: "All reference model calls failed" }
  const refText = references.map((r, i) => "--- Model " + (i+1) + ": " + r.model + " ---\n" + r.response).join("\n\n")
  const aggregatorPrompt = "You are an expert synthesizer. Below are responses from " + references.length + " different AI models to the same task. Synthesize the best insights into a single comprehensive answer.\n\nTask: " + task + "\n\n" + refText + "\n\nProvide your synthesized response:"
  const aggregator = getProvider("claude-sonnet-4-20250514")
  let finalResponse = ""
  for await (const chunk of aggregator.chat([{ role: "user", content: aggregatorPrompt }], { model: "claude-sonnet-4-20250514", maxTokens: 4000 })) {
    if (chunk.type === "text") finalResponse += chunk.delta
  }
  return { success: true, data: { response: finalResponse, references: references.map((r) => ({ model: r.model, response_length: r.response.length })) } }
}
