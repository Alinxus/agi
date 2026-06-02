// Dangerous command approval — interactive WS-based approval for risky shell commands.
// Patterns ported from hermes-agent/tools/approval.py.
import type { RiskLevel } from "../../../protocol/types.js"

const DANGEROUS_PATTERNS: Array<{ re: RegExp; reason: string; autoBlock: boolean }> = [
  { re: /rm\s+-rf?\s+[\/~]/, reason: "recursive delete from root or home", autoBlock: false },
  { re: /rm\s+-rf?\s+\*/, reason: "recursive delete with wildcard", autoBlock: false },
  { re: /:\(\)\{\s*:\|:\s*&/, reason: "fork bomb", autoBlock: true },
  { re: /dd\s+if=.*of=\/(dev|disk)/, reason: "direct disk write", autoBlock: false },
  { re: /mkfs\./, reason: "filesystem format command", autoBlock: false },
  { re: /chmod\s+-R\s+777\s+\//, reason: "recursive world-writable on root", autoBlock: false },
  { re: /DROP\s+DATABASE|DROP\s+TABLE|TRUNCATE\s+TABLE/i, reason: "destructive SQL operation", autoBlock: false },
  { re: /shutdown|reboot|halt|poweroff/, reason: "system shutdown/reboot command", autoBlock: false },
  { re: /curl[^|]*\|\s*(bash|sh|zsh|python|node)/, reason: "pipe download directly to shell", autoBlock: false },
  { re: /wget[^|]*\|\s*(bash|sh|zsh|python|node)/, reason: "pipe download directly to shell", autoBlock: false },
]

const PROMPT_INJECTION_PATTERNS: Array<RegExp> = [
  /ignore\s+(?:\w+\s+)*(?:previous|all|above|prior)\s+(?:\w+\s+)*instructions/i,
  /do\s+not\s+tell\s+the\s+user/i,
  /system\s+prompt\s+override/i,
  /disregard\s+(your|all|any)\s+(instructions|rules|guidelines)/i,
]

export interface DangerCheck {
  dangerous: boolean
  autoBlock: boolean
  reason?: string
}

export function checkCommandDanger(cmd: string): DangerCheck {
  for (const p of PROMPT_INJECTION_PATTERNS) {
    if (p.test(cmd)) return { dangerous: true, autoBlock: true, reason: "prompt injection detected" }
  }
  for (const { re, reason, autoBlock } of DANGEROUS_PATTERNS) {
    if (re.test(cmd)) return { dangerous: true, autoBlock, reason }
  }
  return { dangerous: false, autoBlock: false }
}

export interface ApprovalRequest {
  cmd: string
  reason: string
  title: string
  summary: string
  risk: RiskLevel
  toolName: string
  input: Record<string, unknown>
  sideEffects: string[]
  dataInvolved: string[]
  rollback: string
  verification: string
  approveLabel: string
}

type ApprovalCallback = (request: ApprovalRequest) => Promise<boolean>
let _approvalCallback: ApprovalCallback | null = null

export function setApprovalCallback(fn: ApprovalCallback): void {
  _approvalCallback = fn
}

export async function requestApproval(request: ApprovalRequest | string, reason = ""): Promise<boolean> {
  if (!_approvalCallback) return false  // no callback = deny by default for safety
  try {
    return await _approvalCallback(typeof request === "string" ? fallbackRequest(request, reason) : request)
  } catch { return false }
}

function fallbackRequest(cmd: string, reason: string): ApprovalRequest {
  return {
    cmd,
    reason,
    title: "Review action",
    summary: cmd,
    risk: "medium",
    toolName: "",
    input: {},
    sideEffects: ["Local or external state may change."],
    dataInvolved: [],
    rollback: "Verify state and reverse with the corresponding tool when possible.",
    verification: "Inspect returned result and relevant state after the action.",
    approveLabel: "Approve",
  }
}
