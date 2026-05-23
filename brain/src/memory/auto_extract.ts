// Auto-extract memorable facts from conversation turns without agent intervention.
// Runs fire-and-forget after each assistant_done. Uses a cheap fast model.

import { getProvider } from "../providers/index.js"
import { appendFact, getFacts } from "./facts.js"
import { config } from "../config.js"

const SYSTEM = `You extract concise personal facts from conversation turns for a personal AI assistant's long-term memory.
Rules:
- Only facts about the user's life, work, projects, people they know, preferences, or goals
- Skip anything generic, transient, or already-known
- Max 3 facts per turn, often 0
- One fact per line. If nothing worth remembering, reply exactly: NONE`

export async function autoExtractFacts(userMsg: string, assistantMsg: string): Promise<void> {
  // Skip trivial turns
  if (userMsg.length < 12 || assistantMsg.length < 15) return
  // Skip pure tool-call turns with no real content
  if (/^(ok|okay|sure|yes|no|thanks|got it)\.?$/i.test(userMsg.trim())) return

  const existing = getFacts().slice(0, 1500)
  const provider = getProvider(config.defaultModel)

  const userContent = [
    existing ? `Existing facts (do not duplicate):\n${existing}` : "",
    `User: ${userMsg.slice(0, 400)}`,
    `Assistant: ${assistantMsg.slice(0, 400)}`,
    "\nExtract 0-3 new facts worth remembering long-term:",
  ].filter(Boolean).join("\n\n")

  try {
    let response = ""
    for await (const chunk of provider.chat(
      [{ role: "user", content: userContent }],
      { model: config.defaultModel, systemPrompt: SYSTEM, maxTokens: 120, temperature: 0 }
    )) {
      if (chunk.type === "text") response += chunk.delta
    }

    const lines = response.trim().split("\n").map((l) => l.replace(/^[-*•]\s*/, "").trim())
    const facts = lines.filter((l) => l.length > 8 && l !== "NONE" && !/^(none|nothing|no new)/i.test(l))

    for (const fact of facts.slice(0, 3)) {
      appendFact(fact)
      console.log(`[memory:auto] ${fact}`)
    }
  } catch (err) {
    // Silent — auto-extraction is best-effort
    console.error("[memory:auto] failed:", String(err).slice(0, 80))
  }
}
