import type { MarrowEvent } from "../../../protocol/types.js"
import { behavior } from "../brain/behavior.js"
import { deliverPerceptionObservation, type ProactiveSessionState } from "../proactivity/controller.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

function makeSession(overrides: Partial<ProactiveSessionState> = {}): ProactiveSessionState & {
  events: Array<{ type: MarrowEvent["type"]; payload: Record<string, unknown> }>
} {
  const events: Array<{ type: MarrowEvent["type"]; payload: Record<string, unknown> }> = []
  return {
    sessionId: "s1",
    isBusy: false,
    isShell: true,
    lastActivity: Date.now(),
    pendingCardFlows: new Map(),
    ws: { readyState: 1, OPEN: 1 },
    events,
    send: (type, payload) => { events.push({ type, payload }) },
    ...overrides,
  }
}

const baseDeps = {
  autoExecuteEnabled: false,
  newId: () => "flow1",
  shouldDeliverSurface: () => true,
  handleUserMessage: async () => {},
  speakProactiveIfEnabled: () => {},
}

behavior.unsnooze()

{
  const session = makeSession({ isBusy: true })
  deliverPerceptionObservation({
    topic: "code",
    text: "Build is failing; I can inspect it.",
    requiresConfirmation: false,
  }, [session], baseDeps)
  assert(session.events.length === 0, "busy non-confirmation perception should stay quiet")
  pass("busy non-confirmation is gated")
}

{
  const session = makeSession()
  deliverPerceptionObservation({
    topic: "code",
    text: "Build is failing; I can inspect it.",
    requiresConfirmation: false,
    agentPrompt: "Inspect the build failure.",
    targetX: 10,
    targetY: 20,
  }, [session], baseDeps)
  const surface = session.events.find((event) => event.type === "proactive_surface")
  assert(Boolean(surface), "perception should surface when allowed")
  assert(surface?.payload["targetX"] === 10, "perception target x should pass through")
  pass("allowed perception surfaces")
}

{
  const session = makeSession()
  deliverPerceptionObservation({
    topic: "code",
    text: "Build is failing; I can inspect it.",
    requiresConfirmation: false,
  }, [session], { ...baseDeps, shouldDeliverSurface: () => false })
  assert(session.events.length === 0, "duplicate perception should be suppressed")
  pass("duplicate gate suppresses perception")
}
