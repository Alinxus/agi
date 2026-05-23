// Visual perception — screenshot analysis as fallback for things text signals miss.
// Runs every 30s only when screen has actually changed.
// The reactor (context/reactor.ts) handles all text-signal-based detection.
// Delivery gates live in server.ts so benchmark/test clients don't trigger
// screenshot loops or repeated proactive surfaces.

import { captureRawScreen, hiddenGridPrompt, resolveGridPoint } from "../tools/screen.js"
import { getProvider } from "../providers/index.js"
import { getAutoExecApps } from "../tools/world_model.js"
import { getAwarenessContext } from "../context/session_awareness.js"
import { pushSignal } from "../context/buffer.js"
import { config } from "../config.js"
import type { MessageContentPart } from "../../../protocol/types.js"

const INTERVAL_MS = 30_000  // 30s — text reactor handles the fast stuff

export interface PerceptionObservation {
  text: string
  requiresConfirmation: boolean
  topic: string
  autoExecute?: boolean
  agentPrompt?: string
  targetX?: number
  targetY?: number
}

type OnObservation = (obs: PerceptionObservation) => void

let _running      = false
let _busy         = false
let _lastHash     = ""
let _onObservation: OnObservation | null = null

export function startPerceptionLoop(onObservation: OnObservation): void {
  if (_running) return
  _running = true
  _onObservation = onObservation
  console.log("[perception] Visual loop started (30s interval)")
  setTimeout(tick, INTERVAL_MS)
}

export function stopPerceptionLoop(): void {
  _running = false
  _onObservation = null
}

export function setPerceptionBusy(busy: boolean): void {
  _busy = busy
}

async function tick(): Promise<void> {
  if (!_running) return
  if (!_busy) {
    try { await analyze() } catch (err) { console.error("[perception] tick error:", err) }
  }
  if (_running) setTimeout(tick, INTERVAL_MS)
}

const BASE_PROMPT = `You are Marrow — a personal AGI living on the user's computer. You check the screen every 30 seconds to see if you can help.

What the user is working on right now:
{{AWARENESS_CONTEXT}}

Auto-execute apps (run agent directly for these, no user prompt needed): {{AUTO_EXEC_APPS}}

Your job: look at the screen and decide if you can offer SPECIFIC, IMMEDIATE help. Not just observations — actionable offers.

GOOD surfaces (be this specific):
- "Your build is failing with a TypeScript error on line 47 of auth.ts — I can fix it"
- "I see 47 ungraded clips in DaVinci Resolve — want me to grade them while you edit?"
- "You have a meeting in 8 minutes: Design review with Ahmed. Conflicting with current code session."
- "That AWS error means your IAM role is missing s3:PutObject — I can add that permission"
- "You've been on this Stack Overflow page for 20 minutes — I can implement what it describes"
- "There's an API key visible in your terminal output — you should rotate it"
- "Your package.json has a dependency conflict that's causing that install failure"

BAD surfaces (never do these):
- "I see you're writing code" — not actionable
- "The terminal shows some output" — not actionable
- "You might want to consider..." — vague
- Repeating what you said when nothing has changed

WHEN TO autoExecute:
- Only when you're confident what to do AND it's reversible (code fix, color grade, format)
- Never for sends (email, deploy), deletes, or purchases

Reply ONLY with JSON:
{"notable": false}
OR
{
  "notable": true,
  "topic": "<code|creative|calendar|email|security|system|opportunity>",
  "observation": "<direct, specific one-sentence offer — state what you can DO, not just what you see>",
  "agentPrompt": "<the instruction to give the agent if user says yes — be specific>",
  "targetCell": <optional hidden grid cell number near the relevant visible UI element>,
  "targetX": <optional screen pixel x coordinate near the relevant visible UI element>,
  "targetY": <optional screen pixel y coordinate near the relevant visible UI element>,
  "requiresConfirmation": false,
  "autoExecute": false
}`

async function analyze(): Promise<void> {
  const screenshot = await captureRawScreen()
  if (!screenshot) return

  const hash = screenshot.data.slice(-32)
  if (hash === _lastHash) return
  _lastHash = hash
  pushSignal({
    type: "screen_frame",
    value: `changed:${hash}`,
    timestamp: Date.now(),
    source: "perception",
  })
  if (screenshot.ocrText?.trim()) {
    pushSignal({
      type: "screen_ocr",
      value: screenshot.ocrText.slice(0, 8000),
      timestamp: Date.now(),
      source: "perception_ocr",
    })
  }

  const autoExecApps = getAutoExecApps()
  const autoExecStr = autoExecApps.length > 0
    ? autoExecApps.map(a => `${a.name}: ${a.trigger}`).join("; ")
    : "none"

  const awareness = getAwarenessContext()
  const awarenessStr = awareness || "No session context yet."

  const prompt = BASE_PROMPT
    .replace("{{AUTO_EXEC_APPS}}", autoExecStr)
    .replace("{{AWARENESS_CONTEXT}}", `${awarenessStr}\n\n${hiddenGridPrompt(screenshot.width, screenshot.height)}`)

  const provider = getProvider(config.defaultModel)
  const imageContent: MessageContentPart = {
    type: "image",
    data: screenshot.data,
    mediaType: "image/png",
  }

  let raw = ""
  try {
    for await (const chunk of provider.chat(
      [{ role: "user", content: [imageContent, { type: "text", text: prompt }] }],
      { model: config.defaultModel, maxTokens: 220, temperature: 0 }
    )) {
      if (chunk.type === "text") raw += chunk.delta
    }
  } catch (err) {
    console.error("[perception] Vision call failed:", err)
    return
  }

  let result: Record<string, unknown>
  try {
    const clean = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
    result = JSON.parse(clean)
  } catch {
    return
  }

  if (!result["notable"]) return

  const topic = (result["topic"] as string | undefined) ?? "visual"
  const observation = result["observation"] as string | undefined
  const agentPrompt = result["agentPrompt"] as string | undefined
  if (!observation?.trim()) return

  const autoExecute = !!(result["autoExecute"]) && !(result["requiresConfirmation"])
  let targetX = typeof result["targetX"] === "number" && Number.isFinite(result["targetX"]) ? result["targetX"] : undefined
  let targetY = typeof result["targetY"] === "number" && Number.isFinite(result["targetY"]) ? result["targetY"] : undefined
  const targetCell = typeof result["targetCell"] === "number" && Number.isFinite(result["targetCell"]) ? result["targetCell"] : undefined
  if ((targetX === undefined || targetY === undefined) && targetCell !== undefined) {
    const point = resolveGridPoint(targetCell, screenshot.width, screenshot.height)
    targetX = point.x
    targetY = point.y
  }

  console.log(`[perception] Visual: [${topic}]${autoExecute ? " [auto]" : ""} ${observation}`)
  _onObservation?.({
    text: observation,
    requiresConfirmation: !!(result["requiresConfirmation"]),
    topic,
    autoExecute,
    ...(agentPrompt ? { agentPrompt } : {}),
    ...(targetX !== undefined ? { targetX } : {}),
    ...(targetY !== undefined ? { targetY } : {}),
  })
}
