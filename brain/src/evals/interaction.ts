// Interaction/presence evals.
// Run with: npm run eval:interaction

import { presenceForWork, presenceFromPerception } from "../interaction/presence.js"
import type { PerceptionState } from "../context/perception_state.js"

function perception(partial: Partial<PerceptionState>): PerceptionState {
  return {
    mode: "understanding",
    confidence: 0.82,
    coverage: {
      app: true,
      window: true,
      url: false,
      windowText: true,
      ocr: true,
      accessibility: true,
      audio: false,
      selection: false,
      clipboard: false,
      openWindows: true,
      shell: true,
    },
    coverageScore: 0.72,
    understanding: "debugging a failing build; goal: get tests green",
    changed: ["error: test failed"],
    attentionTargets: ["blocker: test failed"],
    blindSpots: [],
    persistentObjects: [],
    suggestedUiMode: "understanding",
    lastSignalType: "window_text",
    lastUpdated: Date.now(),
    ...partial,
  }
}

const cases = [
  {
    name: "perception-drives-visible-understanding",
    run: () => {
      const update = presenceFromPerception(perception({}))
      return update.mode === "understanding" &&
        /blocker/.test(update.detail) &&
        update.confidence > 0.8
    },
  },
  {
    name: "approval-is-first-class-presence",
    run: () => {
      const update = presenceForWork("waiting_for_approval", "approval required", 0.95)
      return update.mode === "waiting_for_approval" && update.confidence >= 0.95
    },
  },
  {
    name: "blocked-mode-is-explicit",
    run: () => {
      const update = presenceFromPerception(perception({
        mode: "blocked",
        suggestedUiMode: "blocked",
        attentionTargets: ["blocker: TypeError in server.ts"],
      }))
      return update.mode === "blocked" && /TypeError/.test(update.detail)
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
