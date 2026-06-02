import type { MarrowEvent } from "../../../protocol/types.js"
import { cancelSpeech, shouldSpeakForSource, type VoiceOutputState } from "../voice/output.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

const events: Array<{ type: MarrowEvent["type"]; payload: Record<string, unknown> }> = []
const state: VoiceOutputState = {
  isShell: true,
  ttsGeneration: 2,
  voiceOutputUntil: Date.now() + 10_000,
  ws: { readyState: 1, OPEN: 1 },
  send: (type, payload) => { events.push({ type, payload }) },
}

cancelSpeech(state)
assert(state.ttsGeneration === 3, "cancel should bump tts generation")
assert(state.voiceOutputUntil === 0, "cancel should close echo window")
assert(events.some((event) => event.type === "tts_done" && event.payload["cancelled"] === true), "cancel should emit tts_done")
pass("cancel speech resets output state")

assert(shouldSpeakForSource("voice") === true, "voice source should speak")
assert(shouldSpeakForSource(undefined) === false, "undefined source should stay silent")
pass("source speech policy")
