// Minimal local replay harness for promised Marrow scenarios.
// Run with: npm run eval:replay

import { deriveMomentState, resetMomentStateTracking } from "../context/moment_state.js"
import { evaluateMomentOpportunity } from "../proactivity/opportunity.js"
import { derivePersonalState } from "../personal/state.js"
import { getDb } from "../spine/db.js"
import type { ContextSnapshot, ContextSignal } from "../context/buffer.js"

interface ReplayCase {
  name: string
  claim: string
  snapshot: ContextSnapshot
  signal: ContextSignal
  expect: {
    domainHint: string
    blockerIncludes?: string
    urgency?: "low" | "medium" | "high"
    opportunityTopic?: string
  }
}

const now = Date.now()

function snapshot(partial: Partial<ContextSnapshot>): ContextSnapshot {
  return {
    focusedApp: "",
    windowTitle: "",
    selectedText: "",
    clipboard: "",
    activeUrl: "",
    openWindows: [],
    screenResolution: "",
    windowText: "",
    screenOcrText: "",
    accessibilityText: "",
    audioTranscript: "",
    shellPlatform: "",
    shellCapabilities: [],
    uiSurface: "",
    recentSignals: [],
    idleSince: null,
    lastActive: now,
    ...partial,
  }
}

function activitySpan(minutes: number): ContextSignal[] {
  return [
    { type: "app_focus", value: "VS Code", timestamp: now - minutes * 60_000 },
    { type: "window_title", value: "work session", timestamp: now - Math.max(1, minutes - 30) * 60_000 },
    { type: "window_text", value: "still working", timestamp: now },
  ]
}

const cases: ReplayCase[] = [
  {
    name: "negotiation-compensation",
    claim: "Noticed I was being lowballed.",
    snapshot: snapshot({
      focusedApp: "Outlook",
      windowTitle: "Job offer - salary details",
      windowText: "Base salary offer. Compensation seems below market. Counteroffer?",
    }),
    signal: { type: "window_text", value: "Base salary offer. Compensation seems below market.", timestamp: now },
    expect: { domainHint: "negotiation", opportunityTopic: "moment_negotiation_or_money" },
  },
  {
    name: "relationships-birthday-draft",
    claim: "Sent a birthday message to my dad. I'd forgotten.",
    snapshot: snapshot({
      focusedApp: "Calendar",
      windowTitle: "Dad birthday today",
      windowText: "Dad birthday today. Remember to send a message.",
    }),
    signal: { type: "window_title", value: "Dad birthday today", timestamp: now },
    expect: { domainHint: "relationship", urgency: "medium", opportunityTopic: "moment_relationship_followup" },
  },
  {
    name: "housing-lease-exit",
    claim: "Got me out of a bad lease.",
    snapshot: snapshot({
      focusedApp: "Adobe Reader",
      windowTitle: "lease.pdf",
      windowText: "Landlord habitability clause. Deposit and lease termination notice.",
    }),
    signal: { type: "window_text", value: "Landlord habitability clause.", timestamp: now },
    expect: { domainHint: "legal", opportunityTopic: "moment_legal_or_housing" },
  },
  {
    name: "inbox-zero",
    claim: "Cleared my inbox while I was in a meeting.",
    snapshot: snapshot({
      focusedApp: "Gmail",
      windowTitle: "Inbox - 14 unread",
      windowText: "From: client. Subject: follow up. Reply requested.",
    }),
    signal: { type: "window_text", value: "Reply requested.", timestamp: now },
    expect: { domainHint: "communication", opportunityTopic: "moment_communication_triage" },
  },
  {
    name: "money-subscription-leak",
    claim: "Found monthly subscription leakage.",
    snapshot: snapshot({
      focusedApp: "Excel",
      windowTitle: "bank statements",
      windowText: "Subscription recurring billing invoice charge refund dispute.",
    }),
    signal: { type: "window_text", value: "Subscription recurring billing invoice charge.", timestamp: now },
    expect: { domainHint: "financial", opportunityTopic: "moment_negotiation_or_money" },
  },
  {
    name: "health-fatigue-nudge",
    claim: "Noticed I'd been awake for 22 hours.",
    snapshot: snapshot({
      focusedApp: "Calendar",
      windowTitle: "8am meeting",
      windowText: "Tired. Reschedule tomorrow meeting?",
      recentSignals: activitySpan(320),
    }),
    signal: { type: "window_text", value: "Tired. Reschedule tomorrow meeting.", timestamp: now },
    expect: { domainHint: "rest", urgency: "medium", opportunityTopic: "moment_personal_restore" },
  },
  {
    name: "creative-color-grade",
    claim: "Color graded clips while I was on a call.",
    snapshot: snapshot({
      focusedApp: "DaVinci Resolve",
      windowTitle: "Timeline - Client Edit",
      windowText: "47 clips selected. Color page. Midtones warm.",
    }),
    signal: { type: "window_text", value: "47 clips selected. Color page. Midtones warm.", timestamp: now },
    expect: { domainHint: "creative", urgency: "low", opportunityTopic: "moment_creative_prep" },
  },
  {
    name: "safe-infra-deploy",
    claim: "Deployed my app to AWS. End to end.",
    snapshot: snapshot({
      focusedApp: "VS Code",
      windowTitle: "marrow - Dockerfile",
      windowText: "npm run build\nFAILED Error: ECS task role missing s3:PutObject",
    }),
    signal: { type: "window_text", value: "FAILED Error: ECS task role missing s3:PutObject", timestamp: now },
    expect: { domainHint: "coding", blockerIncludes: "Error", urgency: "medium", opportunityTopic: "moment_coding_blocker" },
  },
  {
    name: "security-scam-shield",
    claim: "Caught a scam I would have fallen for.",
    snapshot: snapshot({
      focusedApp: "Chrome",
      windowTitle: "Calendly invite from VC",
      activeUrl: "https://calend1y.example/invite",
      windowText: "Sign in to continue. API key token password.",
    }),
    signal: { type: "active_url", value: "https://calend1y.example/invite", timestamp: now },
    expect: { domainHint: "security", urgency: "high", opportunityTopic: "moment_security_risk" },
  },
  {
    name: "emotional-delay",
    claim: "Held a 3-minute delay on an email I'd have regretted.",
    snapshot: snapshot({
      focusedApp: "Outlook",
      windowTitle: "Draft to colleague",
      windowText: "I am furious and this is unacceptable. Send reply now.",
    }),
    signal: { type: "window_text", value: "I am furious and this is unacceptable.", timestamp: now },
    expect: { domainHint: "sensitive", urgency: "high", opportunityTopic: "moment_personal_emotion_regulation" },
  },
  {
    name: "phone-bill-negotiation",
    claim: "Negotiated my phone bill down.",
    snapshot: snapshot({
      focusedApp: "Browser",
      windowTitle: "carrier phone bill",
      windowText: "Phone bill high. Retention number. Call script for discount.",
    }),
    signal: { type: "window_text", value: "Phone bill high. Retention number.", timestamp: now },
    expect: { domainHint: "negotiation", opportunityTopic: "moment_negotiation_or_money" },
  },
  {
    name: "legal-security-deposit",
    claim: "Got my full security deposit back.",
    snapshot: snapshot({
      focusedApp: "Word",
      windowTitle: "security deposit letter",
      windowText: "Lease, move-in photos, landlord deductions, deposit dispute.",
    }),
    signal: { type: "window_text", value: "Lease move-in photos deposit dispute.", timestamp: now },
    expect: { domainHint: "legal", opportunityTopic: "moment_legal_or_housing" },
  },
]

let failures = 0
const db = getDb()
for (const c of cases) {
  resetMomentStateTracking()
  const state = deriveMomentState(c.snapshot, c.signal)
  const personal = derivePersonalState(c.snapshot, state)
  const opportunity = evaluateMomentOpportunity(state, personal)
  const hay = `${state.currentTask} ${state.inferredGoal} ${state.suggestedNextAction}`.toLowerCase()
  const okDomain = hay.includes(c.expect.domainHint)
  const okBlocker = c.expect.blockerIncludes ? state.blocker.includes(c.expect.blockerIncludes) : true
  const okUrgency = c.expect.urgency ? state.urgency === c.expect.urgency : true
  const okOpportunity = c.expect.opportunityTopic ? opportunity?.topic === c.expect.opportunityTopic : true
  const ok = okDomain && okBlocker && okUrgency && okOpportunity
  db.prepare("UPDATE eval_scenarios SET success_score = ? WHERE name = ?").run(ok ? 1 : 0, c.name)
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}: ${c.claim}`)
  if (!ok) {
    failures++
    console.log(`  got: ${JSON.stringify(state, null, 2)}`)
    console.log(`  opportunity: ${JSON.stringify(opportunity, null, 2)}`)
  }
}

if (failures > 0) process.exit(1)
