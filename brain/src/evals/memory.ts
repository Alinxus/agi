// Memory record replay.
// Run with: npm run eval:memory

import { buildMemoryRecord } from "../memory/facts.js"
import { predictFromMemory, reduceMemoryRecords } from "../memory/beliefs.js"

const cases = [
  {
    name: "sensitive-health",
    fact: "User has a health appointment tomorrow.",
    existing: "",
    expect: {
      sensitivity: "high",
      implication: "sensitive",
      expires: true,
    },
  },
  {
    name: "durable-preference",
    fact: "User prefers concise status updates.",
    existing: "",
    expect: {
      sensitivity: "low",
      implication: "adapt tone",
      expires: false,
    },
  },
  {
    name: "contradiction-newer-fact",
    fact: "User no longer wants verbose morning briefings.",
    existing: "- [2026-01-01] User wants verbose morning briefings.\n",
    expect: {
      sensitivity: "low",
      implication: "possible contradiction",
      expires: true,
    },
  },
  {
    name: "project-linking",
    fact: "User is building Marrow for Bad Theory Labs.",
    existing: "",
    expect: {
      sensitivity: "low",
      project: "Marrow",
      expires: false,
    },
  },
] as const

let failures = 0
for (const c of cases) {
  const rec = buildMemoryRecord(c.fact, c.existing)
  const ok =
    rec.sensitivity === c.expect.sensitivity &&
    ("implication" in c.expect ? rec.behavioralImplication.includes(c.expect.implication) : true) &&
    ("project" in c.expect ? rec.relatedProjects.includes(c.expect.project) : true) &&
    (c.expect.expires ? rec.expiresAt.length > 0 : rec.expiresAt.length === 0)
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!ok) {
    failures++
    console.log(`  got: ${JSON.stringify(rec, null, 2)}`)
  }
}

if (failures > 0) process.exit(1)

const today = "2026-05-19"
const oldPref = buildMemoryRecord("User prefers verbose morning briefings.", "", {
  source: "eval",
  confidence: 0.8,
})
oldPref.lastConfirmed = "2026-01-01"
const newPref = buildMemoryRecord("User no longer wants verbose morning briefings.", "User prefers verbose morning briefings.", {
  source: "eval",
  confidence: 0.9,
})
newPref.lastConfirmed = today
const relationship = buildMemoryRecord("User wants to remember Dad's birthday tomorrow.", "", {
  source: "eval",
  confidence: 0.85,
})
relationship.lastConfirmed = today

const beliefs = reduceMemoryRecords([
  { ...oldPref, ts: 1 },
  { ...newPref, ts: 2 },
  { ...relationship, ts: 3 },
], Date.parse("2026-05-19T12:00:00Z"))
const activeVerbose = beliefs.filter((b) => b.status === "active" && b.fact.includes("verbose morning")).length
const supersededVerbose = beliefs.some((b) => b.status === "superseded" && b.fact.includes("prefers verbose"))
const predictions = predictFromMemory(beliefs)
const relationshipPrediction = predictions.some((p) => p.kind === "relationship" || p.text.includes("Dad"))
const beliefOk = activeVerbose === 1 && supersededVerbose && relationshipPrediction
console.log(`${beliefOk ? "PASS" : "FAIL"} belief-management-and-prediction`)
if (!beliefOk) {
  console.log(JSON.stringify({ beliefs, predictions }, null, 2))
  process.exit(1)
}
