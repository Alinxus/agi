// Brain turn router replay.
// Run with: npm run eval:turn-router

import { planBrainTurn } from "../brain/router.js"
import type { BrainTurnInput } from "../brain/turn.js"

function assert(ok: boolean, name: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`)
  if (!ok) process.exitCode = 1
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

assert(planBrainTurn(input("yes", { hasPendingApproval: true })).route === "approval_reply", "approval reply routes first")
assert(planBrainTurn(input("stop", { isBusy: true, hasCurrentRunner: true })).route === "busy_stop", "busy stop beats steer")
assert(planBrainTurn(input("make it shorter", { isBusy: true, hasCurrentRunner: true })).route === "busy_steer", "busy text steers runner")
assert(planBrainTurn(input("open chrome")).route === "quick_action", "open app uses quick action")
assert(planBrainTurn(input("what do I click?")).route === "screen_coach", "screen question routes to coach")
assert(planBrainTurn(input("hi marrow")).route === "small_talk", "small talk stays conversational")
assert(planBrainTurn(input("keep working on this in the background")).route === "background_mission", "background request routes to mission")
assert(planBrainTurn(input("use the github code review skill on this pull request")).route === "skill_workflow", "matching skill routes to skill workflow")
assert(planBrainTurn(input("what is 2 plus 2")).route === "task", "ordinary work routes to task")
