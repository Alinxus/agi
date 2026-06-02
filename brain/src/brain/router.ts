import { buildSkillActivationContext } from "../agent/skills.js"
import { resolveFollowupMessage } from "../agent/followup_resolver.js"
import { analyzeConversationTurn, quickSmallTalkReply } from "../interaction/conversation.js"
import { classifyNaturalFeedback } from "../interaction/feedback.js"
import { isScreenCoachRequest, parseQuickAction } from "../interaction/quick_actions.js"
import { behavior } from "./behavior.js"
import type { BrainTurnInput, BrainTurnPlan } from "./turn.js"

export function planBrainTurn(input: BrainTurnInput): BrainTurnPlan {
  const originalText = input.text
  const approval = input.hasPendingApproval ? parseApprovalReply(originalText) : null
  if (approval !== null) {
    return {
      route: "approval_reply",
      originalText,
      text: originalText,
      statusText: approval ? "Approved." : "Cancelled.",
      approved: approval,
      conversationFollowup: false,
      reason: "pending approval reply",
    }
  }

  if (classifyNaturalFeedback(originalText)) {
    return {
      route: "feedback",
      originalText,
      text: originalText,
      statusText: "Feedback recorded.",
      feedback: true,
      conversationFollowup: false,
      reason: "natural feedback phrase",
    }
  }

  if (input.isBusy) {
    if (isStopRequest(originalText)) {
      return route("busy_stop", originalText, originalText, "Stopped.", "stop while busy")
    }
    if (input.hasCurrentRunner) {
      return route("busy_steer", originalText, behavior.stripTriggerWord(originalText).trim(), "Got it - redirecting...", "runner redirect")
    }
    return route("busy_wait", originalText, originalText, "Still on it - hang on.", "busy without steerable runner")
  }

  if (isStopRequest(originalText)) {
    return route("stop_idle", originalText, originalText, "Stopped.", "stop while idle")
  }

  const quickAction = parseQuickAction(originalText)
  if (quickAction) {
    return {
      route: "quick_action",
      originalText,
      text: originalText,
      statusText: "Running quick action...",
      quickAction,
      conversationFollowup: false,
      reason: `quick action: ${quickAction.toolName}`,
    }
  }

  if (isScreenCoachRequest(originalText)) {
    return route("screen_coach", originalText, originalText, "Reading the screen...", "screen coach request")
  }

  let text = originalText
  let conversationFollowup = Boolean(input.conversationFollowup)
  if (conversationFollowup) {
    text = [
      "[Voice conversation mode: this may be a follow-up to the immediately previous assistant/user turns. Bind short phrases, pronouns, and ellipses to recent chat history before treating it as a new task. Stay conversational unless the user clearly asks for action.]",
      text,
    ].join("\n")
  } else {
    const resolved = resolveFollowupMessage(text, input.history, input.lastAssistantMessage)
    if (resolved.changed) text = resolved.text
  }

  const conversation = analyzeConversationTurn({
    text: originalText,
    history: input.history,
    lastAssistantMessage: input.lastAssistantMessage,
    conversationFollowup,
    ...(input.source ? { source: input.source } : {}),
  })
  if (conversation.primer) text = [conversation.primer, text].join("\n\n")

  if (conversation.reply) {
    return {
      route: "small_talk",
      originalText,
      text,
      statusText: "Ready.",
      smallTalkReply: conversation.reply,
      conversationFollowup,
      reason: `conversation: ${conversation.mode}`,
    }
  }

  if (isBackgroundRequest(text)) {
    return route("background_mission", originalText, text, "Starting background mission...", "background request", conversationFollowup)
  }

  const skillActivation = buildSkillActivationContext(text, input.activeApp)
  if (skillActivation) {
    return {
      route: "skill_workflow",
      originalText,
      text,
      statusText: `Using skill: ${skillActivation.skill.name}`,
      skillActivation,
      conversationFollowup,
      reason: `skill activation: ${skillActivation.skill.name}`,
    }
  }

  return route("task", originalText, text, "On it...", "default task route", conversationFollowup)
}

export function isStopRequest(text: string): boolean {
  const cleaned = behavior.stripTriggerWord(text).toLowerCase().replace(/[.!?]+$/g, "").trim()
  return /^(?:stop|cancel|halt|abort|shut up|pause|enough|stop generation|stop talking|stop working|never mind|nevermind)$/.test(cleaned)
}

export function parseApprovalReply(text: string): boolean | null {
  const cleaned = behavior.stripTriggerWord(text).toLowerCase().replace(/[.!?]+$/g, "").trim()
  if (/^(?:yes|yeah|yep|yup|approve|approved|ok|okay|sure|go ahead|proceed|do it|yes do it|run it|continue)$/.test(cleaned)) {
    return true
  }
  if (/^(?:no|nah|nope|stop|cancel|don't|do not|not now|hold off|skip|deny)$/.test(cleaned)) {
    return false
  }
  return null
}

export function isBackgroundRequest(text: string): boolean {
  return /\b(in the background|while i|background|async|don'?t block|keep working)\b/i.test(text)
}

function route(
  routeName: BrainTurnPlan["route"],
  originalText: string,
  text: string,
  statusText: string,
  reason: string,
  conversationFollowup = false
): BrainTurnPlan {
  return {
    route: routeName,
    originalText,
    text,
    statusText,
    conversationFollowup,
    reason,
  }
}
