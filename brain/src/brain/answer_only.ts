import type { ChatOptions, MarrowEvent } from "../../../protocol/types.js"
import type { PresenceMode } from "../context/perception_state.js"
import { config } from "../config.js"
import { getProvider } from "../providers/index.js"

export interface AnswerOnlyState {
  sessionId: string
  isBusy: boolean
  generationId: number
  currentAbortController: AbortController | null
  lastProgressAt: number
  lastStaleNoticeAt: number
  lastAssistantMessage: string
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

export interface AnswerOnlyDeps<S extends AnswerOnlyState> {
  sendPresence: (state: S, mode: PresenceMode, detail: string, confidence: number) => void
  setPerceptionBusy: (busy: boolean) => void
  recordIdleStart: () => void
}

export async function handleAnswerOnlyMessage<S extends AnswerOnlyState>(
  state: S,
  text: string,
  deps: AnswerOnlyDeps<S>
): Promise<void> {
  if (state.isBusy) {
    state.send("status", { text: "Still on it - hang on." })
    return
  }

  state.isBusy = true
  state.generationId++
  const runId = state.generationId
  const abortController = new AbortController()
  state.currentAbortController = abortController
  state.lastProgressAt = Date.now()
  state.lastStaleNoticeAt = 0
  deps.setPerceptionBusy(true)
  state.send("status", { text: "Answer-only eval..." })

  let finalText = ""
  try {
    const model = config.agentModel
    const provider = getProvider(model)
    const systemPrompt = [
      "You are Marrow running in benchmark answer-only mode.",
      "Return exactly the requested answer. Do not use tools, ask for approval, create todos, mention policies, or add explanation unless the task explicitly asks for it.",
    ].join("\n")

    for await (const chunk of provider.chat(
      [{ role: "user", content: text }],
      { model, systemPrompt, maxTokens: 4096, temperature: 0 } as ChatOptions,
    )) {
      if (abortController.signal.aborted || runId !== state.generationId) return
      if (chunk.type === "text") {
        finalText += chunk.delta
        state.lastProgressAt = Date.now()
        state.send("assistant_chunk", { delta: chunk.delta })
      }
    }

    if (runId !== state.generationId) return
    state.lastAssistantMessage = finalText
    state.send("assistant_done", { text: finalText })
    deps.sendPresence(state, "watching", "ready", 0.7)
  } catch (err) {
    if (runId === state.generationId) {
      state.send("error", { message: String(err) })
      deps.sendPresence(state, "blocked", String(err).slice(0, 180), 0.9)
    }
  } finally {
    if (runId === state.generationId) {
      state.isBusy = false
      state.currentAbortController = null
      deps.setPerceptionBusy(false)
      deps.recordIdleStart()
      deps.sendPresence(state, "watching", "watching context", 0.65)
    }
  }
}
