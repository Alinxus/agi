import type { ActionResultEnvelope, ToolResult as ProtocolToolResult } from "../../../protocol/types.js"

export interface ToolEvidence {
  toolName: string
  success: boolean
  risk?: string
  tier?: string
  verificationStatus?: ActionResultEnvelope["verification"]["status"]
  evidence: string[]
  effects: string[]
  next: string
  error?: string
  summary: string
}

export interface ToolObservationInput {
  name: string
  input?: Record<string, unknown>
  result?: unknown
  error?: string
  blocked?: boolean
  blockReason?: string
  durationMs?: number
}

export function summarizeToolEvidence(
  toolName: string,
  input: Record<string, unknown>,
  result: unknown
): ToolEvidence {
  const toolResult = normalizeToolResult(result)
  const action = toolResult?.action
  const success = Boolean(toolResult?.success)
  const error = toolResult?.error
  const evidence = action?.verification.evidence.length
    ? action.verification.evidence
    : inferFallbackEvidence(toolName, input, toolResult)
  const effects = action?.effects ?? []
  const next = action?.verification.next ?? (success ? "Use returned data as evidence." : "Diagnose the error before retrying.")
  const verificationStatus = action?.verification.status
  const summary = [
    success ? "success" : "failed",
    action?.risk ? `risk=${action.risk}` : "",
    action?.tier ? `tier=${action.tier}` : "",
    verificationStatus ? `verification=${verificationStatus}` : "",
    error ? `error=${error.slice(0, 160)}` : "",
  ].filter(Boolean).join(" ")

  return {
    toolName,
    success,
    ...(action?.risk ? { risk: action.risk } : {}),
    ...(action?.tier ? { tier: action.tier } : {}),
    ...(verificationStatus ? { verificationStatus } : {}),
    evidence,
    effects,
    next,
    ...(error ? { error } : {}),
    summary,
  }
}

export function formatToolObservation(input: ToolObservationInput, maxRawChars: number): string {
  const header = `[Tool: ${input.name} | ${input.durationMs ?? 0}ms]`
  if (input.blocked) return `${header}\nBLOCKED: ${input.blockReason ?? "blocked"}`
  if (input.error) return `${header}\nERROR: ${input.error}`

  const evidence = summarizeToolEvidence(input.name, input.input ?? {}, input.result)
  const raw = JSON.stringify(input.result, null, 2) ?? "null"
  const truncated = raw.length > maxRawChars
    ? `${raw.slice(0, maxRawChars)}\n...[truncated ${raw.length - maxRawChars} chars]`
    : raw
  const lines = [
    header,
    `RESULT: ${evidence.summary}`,
    evidence.evidence.length ? `EVIDENCE:\n${evidence.evidence.map((item) => `- ${item}`).join("\n")}` : "EVIDENCE: none returned",
    evidence.effects.length ? `EFFECTS:\n${evidence.effects.map((item) => `- ${item}`).join("\n")}` : "",
    evidence.verificationStatus === "failed" || evidence.verificationStatus === "needs_verification"
      ? `NEXT_REQUIRED: ${evidence.next}`
      : `NEXT: ${evidence.next}`,
    "RAW:",
    truncated,
  ].filter(Boolean)
  return lines.join("\n")
}

function normalizeToolResult(result: unknown): ProtocolToolResult | null {
  if (!result || typeof result !== "object") return null
  const r = result as Partial<ProtocolToolResult>
  if (typeof r.success !== "boolean") return null
  return r as ProtocolToolResult
}

function inferFallbackEvidence(
  toolName: string,
  input: Record<string, unknown>,
  result: ProtocolToolResult | null
): string[] {
  if (!result) return []
  if (!result.success) return [result.error ?? "tool returned success=false"]
  const evidence = new Set<string>()
  const data = result.data && typeof result.data === "object" ? result.data as Record<string, unknown> : {}
  const path = String(data["path"] ?? input["path"] ?? "")
  const url = String(data["url"] ?? input["url"] ?? "")
  const id = String(data["id"] ?? data["task_id"] ?? "")
  if (path) evidence.add(`path: ${path}`)
  if (url) evidence.add(`url: ${url}`)
  if (id) evidence.add(`id: ${id}`)
  if (toolName.includes("screenshot")) evidence.add("screen observation completed")
  if (evidence.size === 0) evidence.add("tool returned success=true")
  return [...evidence]
}
