import type { MarrowEvent } from "../../../protocol/types.js"
import { behavior } from "../brain/behavior.js"
import { handleTranscriptEvent, type VoiceControllerState } from "../voice/controller.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

function makeState(): VoiceControllerState & { events: Array<{ type: MarrowEvent["type"]; payload: Record<string, unknown> }> } {
  const events: Array<{ type: MarrowEvent["type"]; payload: Record<string, unknown> }> = []
  return {
    realtimeSTT: null,
    ws: { readyState: 1, OPEN: 1 },
    partialTranscript: "",
    pushToTalkActive: false,
    pushToTalkUntil: 0,
    voiceOutputUntil: 0,
    lastLowConfidenceAt: 0,
    isBusy: false,
    events,
    send: (type, payload) => { events.push({ type, payload }) },
  }
}

function resetBehavior(): void {
  behavior.unsilence()
  behavior.unsnooze()
  behavior.endConversationHold()
  behavior.setAttentionFilter("directed")
  if (behavior.passiveActive) behavior.stopPassiveListen()
}

resetBehavior()

{
  const state = makeState()
  const routed: Array<{ text: string; source?: string; conversationFollowup?: boolean }> = []
  handleTranscriptEvent(state, { type: "final", text: "Marrow open notepad" }, {
    handleUserMessage: async (_state, text, options) => { routed.push({ text, ...options }) },
    stopCurrentRun: () => {},
    speakIfEnabled: () => {},
  })
  assert(routed.length === 1, "wake word should route one user message")
  assert(routed[0]?.text === "open notepad", "wake word should be stripped")
  assert(routed[0]?.source === "voice", "wake word should route as voice")
  pass("wake word routes to brain input")
}

resetBehavior()

{
  const state = makeState()
  state.voiceOutputUntil = Date.now() + 5_000
  let routed = 0
  handleTranscriptEvent(state, { type: "final", text: "Marrow what did you say" }, {
    handleUserMessage: async () => { routed++ },
    stopCurrentRun: () => {},
    speakIfEnabled: () => {},
  })
  assert(routed === 0, "transcripts during TTS echo window should be ignored")
  pass("tts echo suppresses transcript")
}

resetBehavior()

{
  const state = makeState()
  state.voiceOutputUntil = Date.now() + 5_000
  state.pushToTalkActive = true
  const routed: Array<{ text: string; source?: string }> = []
  handleTranscriptEvent(state, { type: "final", text: "wait do this instead" }, {
    handleUserMessage: async (_state, text, options) => { routed.push({ text, ...options }) },
    stopCurrentRun: () => {},
    speakIfEnabled: () => {},
  })
  assert(routed.length === 1, "push-to-talk should pierce the TTS echo window")
  assert(routed[0]?.text === "wait do this instead", "push-to-talk barge-in should route the spoken text")
  pass("push-to-talk pierces tts echo window")
}

resetBehavior()

{
  const state = makeState()
  let routed = 0
  handleTranscriptEvent(state, { type: "low_confidence", text: "mumble" }, {
    handleUserMessage: async () => { routed++ },
    stopCurrentRun: () => {},
    speakIfEnabled: () => {},
  })
  assert(routed === 0, "low confidence should not route to brain")
  assert(!state.events.some((event) => event.type === "proactive_surface"), "undirected low confidence should stay quiet")
  pass("undirected low confidence stays quiet")
}

resetBehavior()

{
  const state = makeState()
  const routed: Array<{ text: string; source?: string; conversationFollowup?: boolean }> = []
  handleTranscriptEvent(state, { type: "final", text: "Marrow be quiet for 2 minutes" }, {
    handleUserMessage: async (_state, text, options) => { routed.push({ text, ...options }) },
    stopCurrentRun: () => {},
    speakIfEnabled: () => {},
  })
  assert(routed.length === 1, "voice self-control should route")
  assert(routed[0]?.text === "be quiet for 2 minutes", "self-control wake word should be stripped")
  assert(routed[0]?.conversationFollowup === false, "self-control should not be treated as conversational follow-up")
  pass("voice self-control routes immediately")
}

resetBehavior()

{
  const state = makeState()
  state.voiceOutputUntil = Date.now() + 5_000
  const routed: Array<{ text: string; source?: string; conversationFollowup?: boolean }> = []
  handleTranscriptEvent(state, { type: "final", text: "Marrow stop talking" }, {
    handleUserMessage: async (_state, text, options) => { routed.push({ text, ...options }) },
    stopCurrentRun: () => {},
    speakIfEnabled: () => {},
  })
  assert(routed.length === 1, "explicit stop talking should pierce TTS echo window")
  assert(routed[0]?.text === "stop talking", "echo-window self-control should strip wake word")
  pass("voice self-control pierces echo window")
}

resetBehavior()

{
  const state = makeState()
  state.isBusy = true
  let stopped = false
  const routed: Array<{ text: string; source?: string; conversationFollowup?: boolean }> = []
  handleTranscriptEvent(state, { type: "final", text: "Marrow be quiet" }, {
    handleUserMessage: async (_state, text, options) => { routed.push({ text, ...options }) },
    stopCurrentRun: () => { stopped = true },
    speakIfEnabled: () => {},
  })
  assert(!stopped, "voice self-control should not stop the active task")
  assert(routed.length === 1 && routed[0]?.text === "be quiet", "busy self-control should route to the brain")
  pass("busy self-control does not cancel work")
}

resetBehavior()

{
  const state = makeState()
  state.isBusy = true
  let stopped = false
  handleTranscriptEvent(state, { type: "final", text: "Marrow stop" }, {
    handleUserMessage: async () => {},
    stopCurrentRun: () => { stopped = true },
    speakIfEnabled: () => {},
  })
  assert(stopped, "explicit stop should still cancel active work")
  pass("busy stop still cancels work")
}

resetBehavior()

{
  const state = makeState()
  const routed: Array<{ text: string; source: string | undefined }> = []
  behavior.startPassiveListen(-1, "capture meeting decisions")
  handleTranscriptEvent(state, { type: "final", text: "We decided to launch Friday" }, {
    handleUserMessage: async (_state, text, options) => { routed.push({ text, source: options.source }) },
    stopCurrentRun: () => {},
    speakIfEnabled: () => {},
  })
  assert(routed.length === 1, "expired passive listen should route one analysis prompt")
  assert(routed[0]?.source === "passive_audio", "passive listen completion should use passive_audio source")
  assert(routed[0]?.text.includes("We decided to launch Friday") === true, "passive transcript should be included")
  pass("passive listen expiry routes transcript")
}

resetBehavior()
