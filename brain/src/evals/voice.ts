// Run with: npm run eval:voice

import { assessTranscriptTrust, RealtimeSTT, type TranscriptEvent } from "../voice/stt.js"
import { behavior } from "../brain/behavior.js"
import { cleanAssistantTextForDisplay, formatAssistantTextForSpeech } from "../agent/response_text.js"

behavior.setAttentionFilter("directed")
behavior.endConversationHold()

const cases = [
  {
    name: "reject-common-whisper-hallucination",
    ok: () => !assessTranscriptTrust("Thanks for watching.", 1.8).ok,
  },
  {
    name: "reject-one-word-noise",
    ok: () => !assessTranscriptTrust("you", 1.2).ok,
  },
  {
    name: "accept-wake-word-short-command",
    ok: () => assessTranscriptTrust("Marrow stop", 0.8).ok,
  },
  {
    name: "accept-command-phrase",
    ok: () => assessTranscriptTrust("open chrome", 1.2).ok,
  },
  {
    name: "accept-natural-request",
    ok: () => assessTranscriptTrust("can you summarize what I was just reading", 2.2).ok,
  },
  {
    name: "deepgram-final-fragments-buffer-to-one-turn",
    ok: () => {
      const events: TranscriptEvent[] = []
      const stt = new RealtimeSTT((evt) => { events.push(evt) })
      const handle = (stt as unknown as { _handle: (msg: Record<string, unknown>) => void })._handle.bind(stt)
      handle({ type: "Results", is_final: true, speech_final: false, channel: { alternatives: [{ transcript: "open" }] } })
      handle({ type: "Results", is_final: true, speech_final: false, channel: { alternatives: [{ transcript: "chrome" }] } })
      handle({ type: "UtteranceEnd" })
      const finals = events.filter((event) => event.type === "final")
      stt.close()
      return finals.length === 1 && finals[0]?.text === "open chrome"
    },
  },
  {
    name: "default-attention-filter-is-directed",
    ok: () => behavior.attentionFilter === "directed" &&
      !behavior.shouldProcessTranscription("open chrome") &&
      behavior.shouldProcessTranscription("Marrow open chrome"),
  },
  {
    name: "safe-local-command-can-bypass-wake-word",
    ok: () => behavior.isSafeLocalVoiceCommand("open chrome") &&
      behavior.isSafeLocalVoiceCommand("launch calculator") &&
      !behavior.isSafeLocalVoiceCommand("send email to Alex"),
  },
  {
    name: "wake-word-is-stripped-for-natural-conversation",
    ok: () => behavior.stripTriggerWord("Marrow, what do you think?") === "what do you think?",
  },
  {
    name: "wake-word-matches-word-boundaries",
    ok: () => behavior.hasTriggerWord("hey Marrow, open chrome") &&
      !behavior.hasTriggerWord("I marked that one") &&
      !behavior.hasTriggerWord("the arrow key is stuck"),
  },
  {
    name: "voice-self-control-is-not-conversation-end",
    ok: () => !behavior.isConversationEndCommand("stop talking") &&
      !behavior.isConversationEndCommand("mute yourself") &&
      behavior.isConversationEndCommand("that's all"),
  },
  {
    name: "conversation-hold-allows-follow-up-without-wake-word",
    ok: () => {
      behavior.startConversationHold(60, "eval")
      const acceptsFollowup = behavior.shouldProcessTranscription("yeah tell me more")
      behavior.endConversationHold()
      return acceptsFollowup && !behavior.shouldProcessTranscription("yeah tell me more")
    },
  },
  {
    name: "conversation-end-command-exits-hold",
    ok: () => {
      behavior.startConversationHold(60, "eval")
      const isEnd = behavior.isConversationEndCommand("that's all")
      behavior.endConversationHold()
      return isEnd && !behavior.isConversationHoldActive
    },
  },
  {
    name: "speech-strips-leaked-response-markers",
    ok: () => formatAssistantTextForSpeech("start start before response: Fixed it.") === "Fixed it.",
  },
  {
    name: "speech-pronounces-typescript-extension",
    ok: () => formatAssistantTextForSpeech("Open src/server.ts next.") === "Open src/server dot tee ess next.",
  },
  {
    name: "display-strips-hidden-point-tag",
    ok: () => cleanAssistantTextForDisplay("Click the Save button. [POINT:123,456:Save]") === "Click the Save button.",
  },
]

let failures = 0
for (const c of cases) {
  const ok = c.ok()
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) failures++
}

if (failures > 0) process.exit(1)
