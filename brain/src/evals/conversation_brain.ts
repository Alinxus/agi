// Conversation brain replay.
// Run with: npm run eval:conversation-brain

import { analyzeConversationTurn } from "../interaction/conversation.js"
import { planBrainTurn } from "../brain/router.js"
import type { BrainTurnInput } from "../brain/turn.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

function input(text: string, patch: Partial<BrainTurnInput> = {}): BrainTurnInput {
  return {
    text,
    history: [],
    lastAssistantMessage: "",
    isBusy: false,
    hasCurrentRunner: false,
    hasPendingApproval: false,
    ...patch,
  }
}

{
  const turn = planBrainTurn(input("hey marrow"))
  assert(turn.route === "small_talk", "greeting should stay conversational")
  assert(turn.smallTalkReply === "Hey. I'm here.", "greeting reply should be warm and short")
  pass("simple chat handled without task runtime")
}

{
  const turn = planBrainTurn(input("I don't think you understand, the brain itself is mediocre"))
  assert(turn.route === "task", "repair with substance should continue to task brain")
  assert(turn.text.includes("[Conversation brain]"), "repair should inject conversation framing")
  assert(turn.text.includes("correcting"), "repair primer should name the mode")
  pass("repair turns prime the task brain")
}

{
  const analysis = analyzeConversationTurn({
    text: "why",
    history: [{ role: "assistant", content: "The core issue is the proactivity layer." }],
    lastAssistantMessage: "The core issue is the proactivity layer.",
    conversationFollowup: true,
  })
  assert(analysis.mode === "followup", "short voice follow-up should bind to recent context")
  assert(analysis.primer?.includes("immediately previous topic") === true, "follow-up should prime recency binding")
  pass("voice follow-up is context-bound")
}

{
  const analysis = analyzeConversationTurn({
    text: "I'm overwhelmed by all of this",
    history: [],
    lastAssistantMessage: "",
  })
  assert(analysis.mode === "overwhelm", "overwhelm should be recognized")
  assert(Boolean(analysis.reply), "overwhelm without a command should get a stabilizing reply")
  pass("overwhelm gets a conversational response")
}
