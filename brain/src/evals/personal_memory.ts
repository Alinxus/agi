// Personal memory cognition replay.
// Run with: npm run eval:personal-memory

import { buildPersonalMemoryContextFromSnapshot, extractPersonalMemoryCandidates, type PersonalMemorySnapshot } from "../memory/cognition.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

{
  const candidates = extractPersonalMemoryCandidates(
    "I prefer short direct replies, and my goal is launch Marrow as a startup.",
    "Got it."
  )
  assert(candidates.some((c) => c.kind === "preference"), "preference should be extracted")
  assert(candidates.some((c) => c.kind === "goal" && c.text.toLowerCase().includes("launch marrow")), "goal should be extracted")
  pass("extracts durable preferences and goals")
}

{
  const candidates = extractPersonalMemoryCandidates("Remind me to review the lease tomorrow before I email the landlord.", "")
  assert(candidates.some((c) => c.kind === "commitment"), "commitment should be extracted")
  assert(candidates.some((c) => c.kind === "relationship" || c.kind === "sensitive"), "lease/follow-up context should be categorized")
  pass("extracts commitments")
}

const now = Date.now()
const snapshot: PersonalMemorySnapshot = {
  memoryRecords: [
    {
      fact: "User preference: prefers direct, high-signal engineering answers.",
      source: "eval",
      confidence: 0.9,
      sensitivity: "low",
      lastConfirmed: new Date(now).toISOString().slice(0, 10),
      expiresAt: "",
      relatedPeople: [],
      relatedProjects: ["Marrow"],
      behavioralImplication: "adapt tone, recommendations, or defaults to this preference",
      ts: now,
    },
    {
      fact: "User has an active goal: launch Marrow as a startup.",
      source: "eval",
      confidence: 0.86,
      sensitivity: "medium",
      lastConfirmed: new Date(now).toISOString().slice(0, 10),
      expiresAt: "",
      relatedPeople: [],
      relatedProjects: ["Marrow"],
      behavioralImplication: "consider proactive reminders or staged follow-up",
      ts: now,
    },
  ],
  actionItems: [
    {
      id: "a1",
      ts: now,
      updatedTs: now,
      description: "review launch checklist tomorrow",
      completed: false,
      dueAt: new Date(now + 86_400_000).toISOString(),
      source: "eval",
      conversationId: "",
      confidence: 0.8,
    },
  ],
  goals: [
    {
      id: "g1",
      ts: now,
      updatedTs: now,
      title: "launch Marrow as a startup",
      kind: "numeric",
      targetValue: 1,
      currentValue: 0,
      unit: "",
      active: true,
      reasoning: "eval",
    },
  ],
  conversations: [
    {
      id: "c1",
      ts: now,
      source: "chat",
      startedAt: now,
      finishedAt: now,
      transcript: "Marrow launch planning",
      title: "Marrow launch planning",
      overview: "Discussed rebuilding the brain, proactivity, voice, and memory before launch.",
      category: "work",
      actionItems: ["review launch checklist tomorrow"],
      events: [],
      discarded: false,
      confidence: 0.82,
    },
  ],
  episodes: [
    {
      id: "e1",
      timestamp: now,
      sessionId: "eval",
      type: "task_completed",
      summary: "Rebuilt reliable action core for Marrow.",
      detail: {},
      tags: ["coding", "memory"],
    },
  ],
}

{
  const context = buildPersonalMemoryContextFromSnapshot(snapshot, "Marrow launch")
  assert(context.includes("[Personal memory cognition]"), "context should have a recognizable section")
  assert(context.includes("Durable beliefs:"), "context should include beliefs")
  assert(context.includes("Active goals:"), "context should include goals")
  assert(context.includes("Open loops/action items:"), "context should include open loops")
  assert(context.includes("Recent structured conversations:"), "context should include conversations")
  assert(context.includes("Relevant episodes:"), "context should include episodes")
  pass("builds unified personal memory context")
}
