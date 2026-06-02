// Run with: npm run eval:feedback

import { classifyNaturalFeedback } from "../interaction/feedback.js"
import { getDb, recordOutcomeEvent, updateLatestOutcomeFeedback } from "../spine/db.js"

function assert(ok: boolean, name: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`)
  if (!ok) process.exitCode = 1
}

const db = getDb()
db.prepare("DELETE FROM outcome_events WHERE predicted_outcome = 'feedback eval'").run()

const positive = classifyNaturalFeedback("that helped")
assert(positive?.reaction === "accepted" && positive.usefulnessScore > 0.9 && positive.consume, "positive feedback classification")

const correction = classifyNaturalFeedback("no, you misunderstood the product")
assert(correction?.reaction === "corrected" && !correction.consume, "correction feedback classification")

recordOutcomeEvent({
  predictedOutcome: "feedback eval",
  actualOutcome: "pending",
  userReaction: "unknown",
  usefulnessScore: 0.4,
  timeSavedSec: 0,
  mistakeClass: "",
  newRuleOrSkill: "",
})
const updated = updateLatestOutcomeFeedback({ reaction: "accepted", usefulnessScore: 0.95 })
const row = db.prepare("SELECT user_reaction, usefulness_score FROM outcome_events WHERE predicted_outcome = 'feedback eval' ORDER BY ts DESC LIMIT 1").get() as { user_reaction: string; usefulness_score: number }
assert(updated && row.user_reaction === "accepted" && row.usefulness_score > 0.9, "latest outcome feedback update")

db.prepare("DELETE FROM outcome_events WHERE predicted_outcome = 'feedback eval'").run()
