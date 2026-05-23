// Critic — final quality gate before a surface reaches the user.
// Filters noise. Only passes what a senior colleague would actually say.
import { getProvider } from "../providers/index.js"
import type { Message } from "../../../protocol/types.js"

const CRITIC_SYSTEM = `You are reviewing a proposed proactive message before it reaches the user.

Output ONLY JSON: { "pass": true/false, "reason": "one sentence" }

Reject if:
- It's obvious or the user already knows
- It's vague ("you should check this")
- It's a question the user would find annoying
- It restates what the user can already see on their screen
- It adds no clear value
- The tone is corporate, hedging, or sycophantic

Pass only if a brilliant, direct colleague would actually say this and it would save the user time or prevent a mistake.`

export interface CriticDecision {
  pass: boolean
  reason: string
}

export async function criticReview(
  surface: string,
  model: string
): Promise<CriticDecision> {
  const provider = getProvider(model)
  const messages: Message[] = [
    { role: "user", content: `Proposed surface:\n"${surface}"` },
  ]

  let raw = ""
  for await (const chunk of provider.chat(messages, {
    model,
    systemPrompt: CRITIC_SYSTEM,
    maxTokens: 128,
    temperature: 0,
  })) {
    if (chunk.type === "text") raw += chunk.delta
  }

  try {
    const clean = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
    return JSON.parse(clean) as CriticDecision
  } catch {
    return { pass: false, reason: "parse error" }
  }
}

// Run the full Gate → Generator → Critic pipeline
export async function runProactivityPipeline(params: {
  gateReason: string
  model: string
  onSurface: (text: string) => void
}): Promise<void> {
  const { generateSurface } = await import("./generator.js")

  const surface = await generateSurface(params.gateReason, params.model)
  if (!surface.text) return

  const decision = await criticReview(surface.text, params.model)
  if (decision.pass) {
    params.onSurface(surface.text)
  }
}
