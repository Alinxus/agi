// Run with: npm run eval:voice

import { assessTranscriptTrust } from "../voice/stt.js"
import { behavior } from "../brain/behavior.js"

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
]

let failures = 0
for (const c of cases) {
  const ok = c.ok()
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) failures++
}

if (failures > 0) process.exit(1)
