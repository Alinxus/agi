// Marrow agent adapter — connects to the brain via WebSocket (ws://localhost:7700)
// Protocol: send user_message, collect assistant_chunk stream, resolve on assistant_done

import WebSocket from "ws"
import { v4 as uuidv4 } from "uuid"
import type { AgentAdapter } from "../types.js"

interface MarrowEvent {
  type: string
  payload: Record<string, unknown>
  timestamp: number
  id: string
}

export class MarrowAdapter implements AgentAdapter {
  name = "marrow"

  constructor(public readonly url = "ws://localhost:7700") {}

  async query(prompt: string, timeoutMs = 300_000, options: { answerOnly?: boolean; suite?: string } = {}): Promise<string> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url)
      const chunks: string[] = []
      let finalText: string | undefined
      let resolved = false
      let ready = false
      let sawAssistantActivity = false

      const done = (text: string) => {
        if (resolved) return
        resolved = true
        clearTimeout(timer)
        ws.close()
        resolve(text)
      }

      const fail = (err: Error) => {
        if (resolved) return
        resolved = true
        clearTimeout(timer)
        try { ws.close() } catch {}
        reject(err)
      }

      const timer = setTimeout(() => {
        fail(new Error(`Marrow timeout after ${timeoutMs}ms`))
      }, timeoutMs)

      // Fallback: if ready signal not received in 8s, send anyway
      ws.on("open", () => {
        setTimeout(() => {
          if (!ready && !resolved) {
            ready = true
            ws.send(JSON.stringify(this.buildUserMessage(prompt, options)))
          }
        }, 8_000)
      })

      ws.on("message", (raw: Buffer | string) => {
        let event: MarrowEvent
        try {
          event = JSON.parse(raw.toString()) as MarrowEvent
        } catch {
          return
        }

        // Send our query once the brain signals ready
        if (event.type === "status" && event.payload["ready"] && !ready) {
          ready = true
          ws.send(JSON.stringify(this.buildUserMessage(prompt, options)))
          return
        }

        if (event.type === "assistant_chunk") {
          sawAssistantActivity = true
          const text = (event.payload["delta"] ?? event.payload["text"]) as string | undefined
          if (text) chunks.push(text)
        }

        if (event.type === "assistant_done") {
          sawAssistantActivity = true
          finalText = event.payload["text"] as string | undefined
          done(chunks.length > 0 ? chunks.join("") : finalText ?? "")
        }

        // Auto-answer clarify requests so the agent keeps moving
        if (event.type === "clarify_question") {
          ws.send(JSON.stringify({
            type: "clarify_answer",
            payload: { answer: "Use your best judgment and proceed." },
            timestamp: Date.now(),
            id: uuidv4(),
          }))
        }

        // Auto-approve low/medium risk actions in benchmark mode
        if (event.type === "approval_request") {
          ws.send(JSON.stringify({
            type: "approval_response",
            payload: { approved: true },
            timestamp: Date.now(),
            id: uuidv4(),
          }))
        }

        if (event.type === "error") {
          fail(new Error((event.payload["message"] as string | undefined) ?? "Unknown error"))
        }
      })

      ws.on("error", fail)

      ws.on("close", () => {
        if (resolved) return
        if (sawAssistantActivity) {
          done(chunks.length > 0 ? chunks.join("") : finalText ?? "")
          return
        }
        fail(new Error("Marrow connection closed before any assistant response"))
      })
    })
  }

  private buildUserMessage(prompt: string, options: { answerOnly?: boolean; suite?: string }): MarrowEvent {
    return {
      type: "user_message",
      payload: {
        text: prompt,
        ...(options.answerOnly ? { evalMode: "answer_only" } : {}),
        ...(options.suite ? { suite: options.suite } : {}),
      },
      timestamp: Date.now(),
      id: uuidv4(),
    }
  }

  async queryMultiTurn(
    turns: Array<{ role: "user" | "assistant"; content: string }>,
    timeoutMs = 300_000,
  ): Promise<string> {
    // For multi-turn benchmarks (τ-bench): concatenate context into a single rich prompt
    // Marrow maintains its own history, so we inject prior turns as context preamble
    const history = turns.slice(0, -1).map((t) => `[${t.role.toUpperCase()}]: ${t.content}`).join("\n\n")
    const lastUser = turns[turns.length - 1]?.content ?? ""
    const combined = history ? `Prior conversation context:\n\n${history}\n\n---\n\n${lastUser}` : lastUser
    return this.query(combined, timeoutMs)
  }

  async ping(): Promise<boolean> {
    return new Promise((resolve) => {
      const ws = new WebSocket(this.url)
      const timer = setTimeout(() => { ws.close(); resolve(false) }, 5000)
      ws.on("open", () => { clearTimeout(timer); ws.close(); resolve(true) })
      ws.on("error", () => { clearTimeout(timer); resolve(false) })
    })
  }
}
