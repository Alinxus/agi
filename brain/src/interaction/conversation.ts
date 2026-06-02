import type { Message } from "../../../protocol/types.js"

export type ConversationMode =
  | "simple_chat"
  | "acknowledgement"
  | "gratitude"
  | "repair"
  | "overwhelm"
  | "thinking_partner"
  | "followup"
  | "execution"

export interface ConversationAnalysis {
  mode: ConversationMode
  confidence: number
  reason: string
  reply?: string
  primer?: string
}

export interface ConversationTurnInput {
  text: string
  history: Message[]
  lastAssistantMessage: string
  conversationFollowup?: boolean
  source?: string
}

const EXECUTION_RX = /\b(open|launch|close|click|type|run|install|build|fix|implement|create|write|edit|delete|move|copy|send|email|schedule|book|research|scan|analyze|summarize|deploy|commit|push|pull|test|verify|make|start|continue)\b/i
const THINKING_RX = /\b(what do you think|how should|how can|why is|i think|i feel|i want|i don't know|not sure|confused|mediocre|aspire|strategy|plan|decide|choice|rebuild|product|startup|launch)\b/i
const OVERWHELM_RX = /\b(overwhelmed|stressed|anxious|tired|burned out|burnt out|frustrated|annoyed|scared|too much|idek|omfg)\b/i
const REPAIR_RX = /\b(don'?t think you understand|you don'?t understand|not what i meant|that'?s not it|wrong|no i mean|listen|i promise|be honest|think harder)\b/i
const FOLLOWUP_RX = /^(why|how|what do you mean|go on|say more|yeah|yep|ok but|and|so|then what|continue|more)$/i

export function analyzeConversationTurn(input: ConversationTurnInput): ConversationAnalysis {
  const text = clean(input.text)
  const lower = text.toLowerCase()
  const hasExecution = EXECUTION_RX.test(text)
  const hasHistory = input.history.length > 0 || input.lastAssistantMessage.trim().length > 0

  if (!text) {
    return { mode: "simple_chat", confidence: 0.4, reason: "empty conversational turn", reply: "I'm here." }
  }

  if (/^(hi|hey|hello|yo|sup|hiya|heya|good morning|good afternoon|good evening)( marrow)?$/i.test(lower)) {
    return { mode: "simple_chat", confidence: 0.95, reason: "greeting", reply: "Hey. I'm here." }
  }

  if (/^(are you there|you there|marrow are you there)$/i.test(lower)) {
    return { mode: "simple_chat", confidence: 0.9, reason: "presence check", reply: "Yeah, I'm here." }
  }

  if (/^(thanks|thank you|thx|ty|appreciate it)( marrow)?$/i.test(lower)) {
    return { mode: "gratitude", confidence: 0.95, reason: "gratitude", reply: "Anytime. I've got you." }
  }

  if (/^(ok|okay|cool|nice|got it|alright|sounds good|bet)$/i.test(lower)) {
    return { mode: "acknowledgement", confidence: 0.9, reason: "acknowledgement", reply: "Got it." }
  }

  if (input.conversationFollowup && FOLLOWUP_RX.test(lower) && hasHistory) {
    return {
      mode: "followup",
      confidence: 0.86,
      reason: "short follow-up bound to recent conversation",
      primer: buildConversationPrimer("followup", "Bind this short turn to the immediately previous topic. Answer the implied question directly before starting any new task."),
    }
  }

  if (REPAIR_RX.test(lower)) {
    return {
      mode: "repair",
      confidence: 0.84,
      reason: "user is correcting the assistant's frame",
      primer: buildConversationPrimer("repair", "The user is correcting your understanding. First restate the corrected crux in one sentence, then act on it. Do not defend the previous answer."),
    }
  }

  if (OVERWHELM_RX.test(lower) && !hasExecution) {
    return {
      mode: "overwhelm",
      confidence: 0.82,
      reason: "emotional load without direct execution request",
      reply: "Yeah. Let's shrink the surface area: one concrete next move, then momentum.",
    }
  }

  if (THINKING_RX.test(lower) && !isDirectImperative(text)) {
    return {
      mode: "thinking_partner",
      confidence: 0.76,
      reason: "user wants judgment or co-thinking",
      primer: buildConversationPrimer("thinking_partner", "Think with the user. Name the crux, choose a strong next move, and ask at most one question only if it unlocks progress."),
    }
  }

  return {
    mode: "execution",
    confidence: hasExecution ? 0.82 : 0.55,
    reason: hasExecution ? "execution language" : "default task/conversation handoff",
  }
}

export function buildConversationPrimer(mode: ConversationMode, instruction: string): string {
  return [
    "[Conversation brain]",
    `Mode: ${mode}`,
    instruction,
    "Keep the user's latest message primary. Be conversational, specific, and brief unless the task needs execution.",
  ].join("\n")
}

export function quickSmallTalkReply(text: string): string | null {
  const analysis = analyzeConversationTurn({ text, history: [], lastAssistantMessage: "" })
  return analysis.reply ?? null
}

function isDirectImperative(text: string): boolean {
  const lower = text.toLowerCase().trim()
  if (/^(please\s+)?(open|launch|close|click|type|run|install|build|fix|implement|create|write|edit|delete|move|copy|send|schedule|book|research|scan|analyze|summarize|deploy|commit|test|verify|make|start|continue)\b/.test(lower)) {
    return true
  }
  return /\b(now|do it|one shot|start|continue|implement it|fix them all|make .+ better)\b/.test(lower)
}

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}
