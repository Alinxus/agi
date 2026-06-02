// PerceptionState evals.
// Run with: npm run eval:perception

process.env.MARROW_EVAL_NO_PERSIST = "1"

import { updateSceneModel, resetSceneModel } from "../context/scene_model.js"
import { updateWorkingContext, resetWorkingContext } from "../context/working_context.js"
import { updatePerceptionState, resetPerceptionState, getPerceptionContextPrompt } from "../context/perception_state.js"
import type { ContextSignal, ContextSnapshot } from "../context/buffer.js"

const now = Date.now()

function snapshot(partial: Partial<ContextSnapshot>): ContextSnapshot {
  return {
    focusedApp: "",
    windowTitle: "",
    selectedText: "",
    clipboard: "",
    activeUrl: "",
    openWindows: [],
    screenResolution: "",
    windowText: "",
    screenOcrText: "",
    accessibilityText: "",
    audioTranscript: "",
    shellPlatform: "",
    shellCapabilities: [],
    uiSurface: "",
    recentSignals: [],
    idleSince: null,
    lastActive: now,
    ...partial,
  }
}

function signal(type: ContextSignal["type"], value: string, offsetMs = 0): ContextSignal {
  return { type, value, timestamp: now + offsetMs, source: `eval_${type}` }
}

function reduce(s: ContextSnapshot, sig: ContextSignal) {
  updateSceneModel(s, sig)
  updateWorkingContext(s, sig)
  return updatePerceptionState(s, sig)
}

const cases = [
  {
    name: "rich-scene-becomes-understanding",
    run: () => {
      resetSceneModel(); resetWorkingContext(); resetPerceptionState()
      const s = snapshot({
        focusedApp: "Cursor",
        windowTitle: "kernel.ts - marrow",
        activeUrl: "",
        openWindows: ["Cursor - kernel.ts", "Windows Terminal - npm test"],
        windowText: "function planTask() { return successChecks; }\nError: test failed",
        screenOcrText: "Error: test failed",
        accessibilityText: "editor kernel.ts selected function planTask",
      })
      const state = reduce(s, signal("window_text", s.windowText))
      return state.mode === "blocked" &&
        state.coverageScore > 0.5 &&
        state.attentionTargets.some((t) => /blocker|error/i.test(t)) &&
        state.blindSpots.length <= 1
    },
  },
  {
    name: "meeting-without-audio-is-called-out",
    run: () => {
      resetSceneModel(); resetWorkingContext(); resetPerceptionState()
      const s = snapshot({
        focusedApp: "Zoom",
        windowTitle: "Launch review call",
        windowText: "meeting agenda launch deadline tomorrow",
        accessibilityText: "mute button camera button share screen button",
      })
      const state = reduce(s, signal("window_text", s.windowText))
      return state.blindSpots.includes("meeting visible but no transcript") &&
        /meeting|call/i.test(getPerceptionContextPrompt())
    },
  },
  {
    name: "low-context-is-honest",
    run: () => {
      resetSceneModel(); resetWorkingContext(); resetPerceptionState()
      const s = snapshot({ focusedApp: "Unknown App" })
      const state = reduce(s, signal("app_focus", s.focusedApp))
      return state.mode === "blind" || state.mode === "low_context"
    },
  },
  {
    name: "stale-visible-text-lowers-confidence",
    run: () => {
      resetSceneModel(); resetWorkingContext(); resetPerceptionState()
      const old = signal("screen_ocr", "Checkout page submit payment button", -10 * 60_000)
      const s = snapshot({
        focusedApp: "Chrome",
        windowTitle: "Checkout",
        screenOcrText: old.value,
        recentSignals: [old],
      })
      const state = reduce(s, signal("window_title", s.windowTitle))
      return !state.coverage.ocr &&
        state.blindSpots.includes("visible text is stale") &&
        state.confidence < 0.55
    },
  },
  {
    name: "disagreeing-visual-sources-are-called-out",
    run: () => {
      resetSceneModel(); resetWorkingContext(); resetPerceptionState()
      const win = "Invoice total due tomorrow vendor account payable remittance address"
      const ocr = "Video timeline color grade clip saturation lift gamma gain waveform"
      const s = snapshot({
        focusedApp: "Preview",
        windowTitle: "Invoice.pdf",
        windowText: win,
        screenOcrText: ocr,
        recentSignals: [signal("window_text", win), signal("screen_ocr", ocr)],
      })
      const state = reduce(s, signal("screen_ocr", s.screenOcrText))
      return state.blindSpots.includes("visible text sources disagree")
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
