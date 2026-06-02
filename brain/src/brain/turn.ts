import type { Message } from "../../../protocol/types.js"
import type { QuickAction } from "../interaction/quick_actions.js"
import type { SkillActivation } from "../agent/skills.js"

export type BrainInputSource = "typed" | "voice" | "proactive" | "passive_audio"

export interface BrainTurnInput {
  text: string
  source?: BrainInputSource
  conversationFollowup?: boolean
  history: Message[]
  lastAssistantMessage: string
  activeApp?: string
  isBusy: boolean
  hasCurrentRunner: boolean
  hasPendingApproval: boolean
}

export type BrainRouteKind =
  | "approval_reply"
  | "feedback"
  | "busy_stop"
  | "busy_steer"
  | "busy_wait"
  | "stop_idle"
  | "quick_action"
  | "screen_coach"
  | "small_talk"
  | "background_mission"
  | "skill_workflow"
  | "task"

export interface BrainTurnPlan {
  route: BrainRouteKind
  originalText: string
  text: string
  statusText: string
  approved?: boolean
  feedback?: boolean
  quickAction?: QuickAction
  smallTalkReply?: string
  skillActivation?: SkillActivation
  conversationFollowup: boolean
  reason: string
}
