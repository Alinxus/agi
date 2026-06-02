// Run with: npm run eval:life

import { autoCaptureLifeTurn, structureConversationText, saveStructuredConversation, updateGoalsFromText } from "../life/structuring.js"
import { suggestFollowupQuestion } from "../life/followup.js"
import { createGoal, getDb, listActionItems, listStructuredConversations, recordScreenActivity, searchScreenActivity } from "../spine/db.js"

function cleanup(): void {
  const db = getDb()
  db.prepare("DELETE FROM screen_activity WHERE source = 'eval'").run()
  db.prepare("DELETE FROM goals WHERE reasoning = 'eval'").run()
  db.prepare("DELETE FROM goals WHERE reasoning = 'auto-captured from conversation' AND title LIKE '%launch beta%'").run()
  db.prepare("DELETE FROM structured_conversations WHERE transcript LIKE '%review the lease tomorrow%' OR transcript LIKE '%recorded 3 videos%'").run()
  db.prepare("DELETE FROM structured_conversations WHERE transcript LIKE '%launch beta%'").run()
  db.prepare("DELETE FROM action_items WHERE source = 'conversation:audio' AND description LIKE '%review the lease%'").run()
  db.prepare("DELETE FROM action_items WHERE source = 'conversation:chat' AND description LIKE '%email testers%'").run()
}

cleanup()

const cases = [
  {
    name: "conversation-structuring-extracts-actions",
    run: () => {
      const s = structureConversationText("We need to email Sarah tomorrow and schedule the launch review meeting. The API deploy is blocked by IAM.")
      return s.category === "work" &&
        s.actionItems.some((a) => /email Sarah/i.test(a)) &&
        s.events.some((e) => /meeting/i.test(e)) &&
        !s.discarded
    },
  },
  {
    name: "conversation-capture-saves-action-items",
    run: () => {
      const before = listActionItems({ completed: false, limit: 500 }).length
      const saved = saveStructuredConversation({
        source: "audio",
        transcript: "Need to review the lease tomorrow and send a draft note to the landlord.",
      })
      const after = listActionItems({ completed: false, limit: 500 }).length
      return !!saved.conversationId &&
        saved.actionItemIds.length > 0 &&
        after > before &&
        listStructuredConversations(5).some((c) => c.id === saved.conversationId)
    },
  },
  {
    name: "screen-rewind-search",
    run: () => {
      recordScreenActivity({
        appName: "DaVinci Resolve",
        windowTitle: "Color page timeline",
        activeUrl: "",
        ocrText: "Timeline clip midtones are too warm",
        source: "eval",
      })
      return searchScreenActivity("midtones warm", 5).some((r) => /DaVinci/.test(r.appName))
    },
  },
  {
    name: "goal-progress-updates-from-text",
    run: () => {
      const id = createGoal({
        title: "record videos",
        kind: "numeric",
        targetValue: 10,
        currentValue: 0,
        unit: "videos",
        active: true,
        reasoning: "eval",
      })
      const updates = updateGoalsFromText("I recorded 3 videos for the videos goal today.")
      return updates.some((u) => u.goalId === id && u.newValue >= 3)
    },
  },
  {
    name: "auto-capture-chat-turn-saves-life-memory",
    run: () => {
      const saved = autoCaptureLifeTurn({
        userText: "My goal is to launch beta and I need to email testers tomorrow.",
        assistantText: "Good. I'll help you stage the beta checklist and tester email.",
        source: "chat",
        persistMemory: false,
      })
      return !!saved &&
        saved.conversationId.length > 0 &&
        saved.actionItemIds.length > 0 &&
        saved.goalIds.length > 0
    },
  },
  {
    name: "followup-question-is-specific",
    run: () => {
      const suggestion = suggestFollowupQuestion("I'm stuck on the deploy because the ECS task keeps failing with an IAM error.")
      return /blocker|screen/i.test(suggestion.question) && suggestion.confidence > 0.7
    },
  },
]

let failures = 0
for (const c of cases) {
  const ok = c.run()
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) failures++
}

if (failures > 0) process.exit(1)
cleanup()
