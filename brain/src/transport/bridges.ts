import type { AutomationActionPayload, MarrowEvent } from "../../../protocol/types.js"
import type { PresenceMode } from "../context/perception_state.js"
import { approxBytes, perfLog } from "../perf.js"
import {
  setActionExecutor,
  setApprovalCallback,
  setCardFlowBroadcaster,
  setClarifyCallback,
  setClipboardBridge,
  setScreenshotRequester,
  setTeachBroadcaster,
} from "../tools/index.js"

type PendingScreenshot = (payload: { data: string; width: number; height: number; ocrText?: string; gridAnnotated?: boolean }) => void
type PendingAutomation = (result: { success: boolean; error?: string }) => void
type PendingClipboardRead = (text: string) => void

export interface BridgeSessionState {
  sessionId: string
  isShell: boolean
  lastActivity: number
  pendingScreenshots: Map<string, PendingScreenshot>
  pendingAutomation: Map<string, PendingAutomation>
  pendingClipboardRead: Array<PendingClipboardRead>
  pendingClarify: ((answer: string) => void) | null
  pendingApproval: ((approved: boolean) => void) | null
  pendingCardFlows: Map<string, { topic: string; agentPrompt?: string }>
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

export interface BridgeDeps<S extends BridgeSessionState> {
  getActiveShellSession: () => S | null
  newId: () => string
  sendPresence: (state: S, mode: PresenceMode, detail: string, confidence: number) => void
  speakProactiveIfEnabled: (state: S, text: string) => void
}

export function configureShellBridges<S extends BridgeSessionState>(deps: BridgeDeps<S>): void {
  setClarifyCallback((question, choices) => {
    const session = deps.getActiveShellSession()
    if (!session) return Promise.reject(new Error("No shell connected - cannot clarify"))
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        session.pendingClarify = null
        reject(new Error("Clarify timed out - user didn't respond within 120s"))
      }, 120_000)
      session.pendingClarify = (answer) => { clearTimeout(timeout); resolve(answer) }
      session.send("clarify_question", { question, choices })
      deps.sendPresence(session, "waiting_for_approval", "needs clarification", 0.9)
    })
  })

  setApprovalCallback((approval) => {
    const session = deps.getActiveShellSession()
    if (!session) return Promise.resolve(false)
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        session.pendingApproval = null
        resolve(false)
      }, 60_000)
      session.pendingApproval = (approved) => { clearTimeout(timeout); resolve(approved) }
      session.send("approval_request", {
        cmd: approval.cmd,
        reason: approval.reason,
        title: approval.title,
        summary: approval.summary,
        risk: approval.risk,
        toolName: approval.toolName,
        input: approval.input,
        sideEffects: approval.sideEffects,
        dataInvolved: approval.dataInvolved,
        approveLabel: approval.approveLabel,
      })
      deps.sendPresence(session, "waiting_for_approval", "approval required", 0.95)
    })
  })

  setScreenshotRequester((options = {}) => {
    const session = deps.getActiveShellSession()
    if (!session) return Promise.reject(new Error("No shell connected - cannot take screenshot"))

    return new Promise((resolve, reject) => {
      const requestId = deps.newId()
      const started = Date.now()
      const timeout = setTimeout(() => {
        session.pendingScreenshots.delete(requestId)
        perfLog("screenshot.timeout", { requestId, pending: session.pendingScreenshots.size })
        reject(new Error("Screenshot timeout - shell did not respond within 8s"))
      }, 10_000)

      session.pendingScreenshots.set(requestId, (payload) => {
        clearTimeout(timeout)
        perfLog("screenshot.response", {
          requestId,
          durationMs: Date.now() - started,
          width: payload.width,
          height: payload.height,
          bytes: approxBytes(payload.data),
          ocrChars: payload.ocrText?.length ?? 0,
          gridAnnotated: Boolean(payload.gridAnnotated),
          pending: session.pendingScreenshots.size,
        })
        resolve(payload)
      })

      session.send("screenshot_request", {
        requestId,
        quality: options.quality ?? "high",
        withGrid: Boolean(options.withGrid),
        gridColumns: options.columns,
        gridRows: options.rows,
        includeOcr: Boolean(options.includeOcr),
        maxDimension: options.maxDimension,
      })
    })
  })

  setActionExecutor((payload: AutomationActionPayload) => {
    const session = deps.getActiveShellSession()
    if (!session) return Promise.resolve({ success: false, error: "No shell connected" })

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        session.pendingAutomation.delete(payload.actionId)
        resolve({ success: false, error: "Automation timeout" })
      }, 10_000)

      session.pendingAutomation.set(payload.actionId, (result) => {
        clearTimeout(timeout)
        resolve({ success: result.success, ...(result.error ? { error: result.error } : {}) })
      })

      session.send("automation_action", payload as unknown as Record<string, unknown>)
    })
  })

  setTeachBroadcaster((payload) => {
    const session = deps.getActiveShellSession()
    if (session) {
      session.send("card_flow_start", payload)
      deps.speakProactiveIfEnabled(session, cardFlowSpeechText(payload))
    }
  })

  setCardFlowBroadcaster((payload) => {
    const session = deps.getActiveShellSession()
    if (!session) return
    const flowId = String(payload["flowId"] ?? "")
    const topic = String(payload["topic"] ?? "")
    if (flowId) {
      session.pendingCardFlows.set(flowId, { topic })
    }
    session.send("card_flow_start", payload)
    deps.speakProactiveIfEnabled(session, cardFlowSpeechText(payload))
  })

  setClipboardBridge(
    () => {
      const session = deps.getActiveShellSession()
      if (!session) return Promise.resolve("")

      return new Promise((resolve) => {
        const timeout = setTimeout(() => resolve(""), 3000)
        session.pendingClipboardRead.push((text) => {
          clearTimeout(timeout)
          resolve(text)
        })
        session.send("automation_action", { actionId: deps.newId(), type: "clipboard_read" })
      })
    },
    (text: string) => {
      const session = deps.getActiveShellSession()
      if (session) {
        session.send("automation_action", { actionId: deps.newId(), type: "clipboard_write", text })
      }
      return Promise.resolve()
    }
  )
}

function cardFlowSpeechText(payload: Record<string, unknown>): string {
  const topic = String(payload["topic"] ?? "").trim()
  const steps = Array.isArray(payload["steps"]) ? payload["steps"] : []
  const firstStep = (steps[0] ?? {}) as Record<string, unknown>
  const parts = [
    String(firstStep["title"] ?? "").trim(),
    String(firstStep["content"] ?? firstStep["prompt"] ?? "").trim(),
  ]
  if (Array.isArray(firstStep["bullets"])) parts.push(firstStep["bullets"].map(String).join(". "))
  if (Array.isArray(firstStep["items"])) parts.push(firstStep["items"].map(String).join(". "))
  const body = parts.filter(Boolean).join(". ")
  return [topic, body].filter(Boolean).join(". ").slice(0, 1200)
}
