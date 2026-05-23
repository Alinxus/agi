// WorkingContext replay harness.
// Run with: npm run eval:context

process.env.MARROW_EVAL_NO_PERSIST = "1"

import { resetSceneModel, updateSceneModel } from "../context/scene_model.js"
import { getWorkingContext, resetWorkingContext, updateWorkingContext } from "../context/working_context.js"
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

function push(s: ContextSnapshot, sig: ContextSignal): void {
  updateSceneModel(s, sig)
  updateWorkingContext(s, sig)
}

const cases = [
  {
    name: "goal-blocker-deadline-continuity",
    run: () => {
      resetSceneModel()
      resetWorkingContext()
      const first = snapshot({
        focusedApp: "VS Code",
        windowTitle: "marrow - deploy",
        windowText: "Goal: deploy the app by tonight. TODO follow up after tests.",
      })
      push(first, signal("window_text", first.windowText))
      const second = snapshot({
        ...first,
        windowText: "npm run build\nFAILED Error: ECS task role missing s3:PutObject",
      })
      push(second, signal("window_text", second.windowText, 11 * 60_000))
      const ctx = getWorkingContext()
      return ctx.activeGoals.some((g) => /deploy|app/i.test(g.label)) &&
        ctx.blockers.some((b) => /ECS task role/i.test(b.label)) &&
        ctx.deadlines.some((d) => /tonight/i.test(d.label)) &&
        ctx.reminders.some((r) => /follow up/i.test(r.label))
    },
  },
  {
    name: "emotional-tone-and-dont-forget",
    run: () => {
      resetSceneModel()
      resetWorkingContext()
      const s = snapshot({
        focusedApp: "Outlook",
        windowTitle: "Draft to colleague",
        windowText: "I am furious and this is unacceptable. Don't forget to reread before sending.",
      })
      push(s, signal("window_text", s.windowText))
      const ctx = getWorkingContext()
      return ctx.emotionalTone === "heated" &&
        ctx.reminders.some((r) => /reread/i.test(r.label)) &&
        ctx.openLoops.some((l) => /communication/i.test(l.label))
    },
  },
  {
    name: "ambient-audio-deadline-open-loop",
    run: () => {
      resetSceneModel()
      resetWorkingContext()
      const s = snapshot({
        focusedApp: "Zoom",
        windowTitle: "Launch sync",
        audioTranscript: "Maya needs the launch checklist by tomorrow. Remember to follow up with Sam.",
      })
      push(s, signal("audio_transcript", s.audioTranscript))
      const ctx = getWorkingContext()
      return ctx.deadlines.some((d) => /tomorrow/i.test(d.label)) &&
        ctx.reminders.some((r) => /follow up with Sam/i.test(r.label)) &&
        ctx.people.some((p) => /Maya|Sam/.test(p.label))
    },
  },
]

let failures = 0
for (const c of cases) {
  const ok = c.run()
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) {
    failures++
    console.log(JSON.stringify(getWorkingContext(), null, 2))
  }
}

if (failures > 0) process.exit(1)
