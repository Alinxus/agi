// Gate — continuously evaluates context signals and decides whether to surface.
// Runs on an interval. Returns true when something is worth saying.
// Cheap model, fast evaluation, high threshold. Most checks should return false.
import { getProvider } from "../providers/index.js"
import { getSnapshot, formatContextForPrompt, type ContextSnapshot } from "../context/buffer.js"
import type { Message } from "../../../protocol/types.js"

const GATE_SYSTEM = `You are the attention gate for a personal AI assistant. Your only job: decide if the assistant should interrupt the user right now.

Output ONLY a JSON object:
{ "should_surface": true/false, "reason": "one sentence" }

Surface only when one of these is clearly true:
- The user is visibly stuck (same app, no activity, task half-done for 5+ min)
- Something time-sensitive just happened (build failed, email arrived for ongoing task)
- The user is about to make an obvious mistake you can see in context
- A task the assistant was running needs a decision
- The user explicitly triggered a watch condition

Do NOT surface for:
- Normal browsing or working
- Idle/away (respect the user's time)
- Anything that can wait
- Anything the user didn't ask to be alerted about

Be conservative. One good interruption > ten annoying ones.`

// Track last surface time to enforce cooldown
let lastSurfaceTime = 0
const COOLDOWN_MS = 60_000 // minimum 1 minute between proactive surfaces

export interface GateDecision {
  shouldSurface: boolean
  reason: string
}

export async function evaluateGate(
  model: string,
  extraContext?: string
): Promise<GateDecision> {
  const now = Date.now()
  if (now - lastSurfaceTime < COOLDOWN_MS) {
    return { shouldSurface: false, reason: "cooldown" }
  }

  const snapshot = getSnapshot()
  const contextStr = formatContextForPrompt()

  // Fast-exit: user is active and nothing unusual in context
  if (!contextStr && !extraContext) {
    return { shouldSurface: false, reason: "no signals" }
  }

  const prompt = [
    contextStr,
    extraContext,
    `User idle since: ${snapshot.idleSince ? new Date(snapshot.idleSince).toISOString() : "not idle"}`,
    `Last active: ${new Date(snapshot.lastActive).toISOString()}`,
  ]
    .filter(Boolean)
    .join("\n")

  const provider = getProvider(model)
  const messages: Message[] = [{ role: "user", content: prompt }]

  let raw = ""
  for await (const chunk of provider.chat(messages, {
    model,
    systemPrompt: GATE_SYSTEM,
    maxTokens: 128,
    temperature: 0,
  })) {
    if (chunk.type === "text") raw += chunk.delta
  }

  try {
    const clean = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
    const parsed = JSON.parse(clean) as { should_surface: boolean; reason: string }
    if (parsed.should_surface) lastSurfaceTime = now
    return { shouldSurface: parsed.should_surface, reason: parsed.reason }
  } catch {
    return { shouldSurface: false, reason: "parse error" }
  }
}
