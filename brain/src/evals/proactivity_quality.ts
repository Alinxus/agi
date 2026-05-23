// Proactive quality gate evals.
// Run with: npm run eval:proactivity

import { evaluateProactiveQuality, resetProactiveQualityGate } from "../proactivity/quality_gate.js"
import type { Reaction } from "../context/reactor.js"

function reaction(partial: Partial<Reaction>): Reaction {
  return {
    topic: "eval",
    text: "That build failed with Error TS2345 in auth.ts; I can stage the smallest fix.",
    urgency: "high",
    requiresConfirmation: false,
    confidence: 0.78,
    proactiveMode: "prepare_artifact",
    agentPrompt: "Stage a verified fix plan.",
    ...partial,
  }
}

const cases = [
  {
    name: "specific-high-signal-passes",
    run: () => {
      resetProactiveQualityGate()
      return evaluateProactiveQuality(reaction({})).approved
    },
  },
  {
    name: "vague-low-signal-fails",
    run: () => {
      resetProactiveQualityGate()
      return !evaluateProactiveQuality(reaction({
        text: "I see you're working on something; maybe I can help.",
        urgency: "low",
        confidence: 0.5,
        proactiveMode: "surface_suggestion",
      })).approved
    },
  },
  {
    name: "duplicate-is-suppressed",
    run: () => {
      resetProactiveQualityGate()
      const first = evaluateProactiveQuality(reaction({ topic: "dupe" }))
      const second = evaluateProactiveQuality(reaction({
        topic: "dupe",
        text: "Build failed with Error TS2345 in auth.ts; I can stage a small fix.",
      }))
      return first.approved && !second.approved
    },
  },
]

let failures = 0
for (const c of cases) {
  const ok = c.run()
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) failures++
}

if (failures > 0) process.exit(1)
