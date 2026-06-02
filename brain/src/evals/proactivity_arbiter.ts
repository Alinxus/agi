// Proactive arbiter replay.
// Run with: npm run eval:proactivity-arbiter

import { decideProactiveDelivery } from "../proactivity/arbiter.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

const now = Date.now()

{
  const decision = decideProactiveDelivery({
    topic: "build_failure",
    text: "Build failed with Error TS2345 in auth.ts; I can stage the smallest verified fix.",
    urgency: "high",
    confidence: 0.78,
    requiresConfirmation: false,
    agentPrompt: "Stage a fix plan.",
    mode: "prepare_artifact",
    source: "reactor",
    isBusy: false,
    lastActivity: now - 20_000,
    isShell: true,
    now,
  })
  assert(decision.approved, "specific high-signal surface should pass")
  assert(decision.delivery === "surface", "non-auto surface should remain a surface")
  pass("specific surfaces pass")
}

{
  const decision = decideProactiveDelivery({
    topic: "ambient",
    text: "I see you're working on something, maybe I can help.",
    urgency: "low",
    confidence: 0.5,
    requiresConfirmation: false,
    source: "reactor",
    isBusy: false,
    lastActivity: now - 1_000,
    isShell: true,
    now,
  })
  assert(!decision.approved, "vague active-work surface should be dropped")
  pass("vague surfaces drop")
}

{
  const decision = decideProactiveDelivery({
    topic: "moment_open_loop",
    text: "Open loop: reply due today.",
    urgency: "medium",
    confidence: 0.76,
    requiresConfirmation: false,
    agentPrompt: "Stage a reply plan.",
    mode: "prepare_artifact",
    source: "perception",
    isBusy: true,
    lastActivity: now - 15_000,
    isShell: true,
    now,
  })
  assert(!decision.approved, "busy session should suppress non-confirmation medium surface")
  pass("busy sessions suppress non-urgent surfaces")
}

{
  const decision = decideProactiveDelivery({
    topic: "moment_security_risk",
    text: "That login page asks for a token; verify the sender and domain before entering anything.",
    urgency: "high",
    confidence: 0.86,
    requiresConfirmation: false,
    source: "perception",
    isBusy: true,
    lastActivity: now - 2_000,
    isShell: true,
    now,
  })
  assert(decision.approved, "high urgency security warning should pass even while busy")
  assert(decision.text.startsWith("Careful:"), "security warning should be shaped as a warning")
  pass("urgent security surfaces pass")
}
