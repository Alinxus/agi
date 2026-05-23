// Scene model replay harness.
// Run with: npm run eval:scene

process.env.MARROW_EVAL_NO_PERSIST = "1"

import { getSceneModel, resetSceneModel, updateSceneModel } from "../context/scene_model.js"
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

const cases = [
  {
    name: "persistent-terminal-error",
    run: () => {
      resetSceneModel()
      const s = snapshot({
        focusedApp: "Windows Terminal",
        windowTitle: "npm test",
        windowText: "FAILED Error: expected 200 received 500",
      })
      updateSceneModel(s, signal("window_text", s.windowText, 0))
      updateSceneModel(s, signal("window_text", s.windowText, 10 * 60_000))
      const err = getSceneModel().objects.find((o) => o.kind === "error")
      return !!err && err.seenCount >= 2 && Math.round((err.lastSeen - err.firstSeen) / 60_000) === 10
    },
  },
  {
    name: "ocr-accessibility-fusion",
    run: () => {
      resetSceneModel()
      const s = snapshot({
        focusedApp: "Chrome",
        windowTitle: "Checkout",
        screenOcrText: "Submit payment button",
        accessibilityText: "button Submit payment selected",
      })
      updateSceneModel(s, signal("screen_ocr", s.screenOcrText))
      updateSceneModel(s, signal("accessibility_tree", s.accessibilityText))
      const controls = getSceneModel().objects.filter((o) => o.kind === "control")
      return controls.some((o) => /submit payment/i.test(o.label) && o.source.includes("screen_ocr")) &&
        controls.some((o) => /button submit payment/i.test(o.label) && o.source.includes("accessibility"))
    },
  },
  {
    name: "ambient-audio-topic",
    run: () => {
      resetSceneModel()
      const s = snapshot({
        focusedApp: "Zoom",
        windowTitle: "Design call",
        audioTranscript: "We need to follow up with Maya about the launch deadline tomorrow.",
      })
      updateSceneModel(s, signal("audio_transcript", s.audioTranscript))
      return getSceneModel().objects.some((o) => o.kind === "audio_topic" && /Maya/.test(o.evidence.join(" ")))
    },
  },
]

let failures = 0
for (const c of cases) {
  const ok = c.run()
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) {
    failures++
    console.log(JSON.stringify(getSceneModel(), null, 2))
  }
}

if (failures > 0) process.exit(1)
