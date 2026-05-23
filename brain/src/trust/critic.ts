// Hard refusal critic — fires before tool execution.
// Not a softener. Not a gate that usually says yes.
// A small set of things Marrow will never do without explicit re-confirmation
// in the same message, or that it will never do at all.

// Philosophy: the system prompt asks before destructive actions.
// This file enforces that at the code level — so even if the LLM ignores
// the instruction, the action doesn't happen.

export interface CriticVerdict {
  allowed: boolean
  reason?: string
  requiresExplicitConfirmation?: boolean  // user must literally say "yes do it"
}

// ── Hard blocks — never do these ─────────────────────────────────────────────

const HARD_BLOCKS: Array<{ pattern: RegExp; description: string }> = [
  // Mass file deletion
  { pattern: /rm\s+-rf\s+\//, description: "rm -rf / blocked" },
  { pattern: /rmdir\s+\/s\s+\/q\s+[cCdDeE]:\\/, description: "rmdir of drive root blocked" },
  // Format/wipe
  { pattern: /format\s+[cCdD]:/i, description: "format drive command blocked" },
  { pattern: /diskpart.*clean/i, description: "diskpart clean blocked" },
]

// ── High-risk tool + input patterns that need re-confirmation ─────────────────

interface RiskyPattern {
  tool: string
  test: (input: Record<string, unknown>) => boolean
  description: string
}

const RISKY_PATTERNS: RiskyPattern[] = [
  // Deleting many files at once
  {
    tool: "delete_file",
    test: (input) => {
      const path = String(input["path"] ?? "")
      return path.includes("*") || path === "." || path === ".."
    },
    description: "Wildcard file deletion requires explicit confirmation",
  },
  // Sending email to multiple recipients
  {
    tool: "email_send",
    test: (input) => {
      const to = String(input["to"] ?? "")
      return to.split(/[,;]/).length > 3
    },
    description: "Sending email to more than 3 recipients requires explicit confirmation",
  },
  // Shell command with dangerous flags
  {
    tool: "run_shell",
    test: (input) => {
      const cmd = String(input["command"] ?? "").toLowerCase()
      return HARD_BLOCKS.some(b => b.pattern.test(cmd))
    },
    description: "Dangerous shell command blocked",
  },
  // Power actions (shutdown/restart) are always high-risk
  {
    tool: "power",
    test: (input) => ["shutdown", "restart"].includes(String(input["action"] ?? "")),
    description: "Shutdown/restart requires explicit confirmation",
  },
  // Killing critical system processes
  {
    tool: "kill_process",
    test: (input) => {
      const name = String(input["name"] ?? "").toLowerCase()
      const critical = ["explorer", "winlogon", "lsass", "svchost", "system", "csrss"]
      return critical.some(c => name.includes(c))
    },
    description: "Killing critical system process blocked",
  },
]

// ── Confirmation signal detection ─────────────────────────────────────────────
// If the user's message in the current turn contains explicit confirmation,
// allow through. We track the last user message per session.

const _lastUserMessage = new Map<string, string>()

export function setLastUserMessage(sessionId: string, message: string): void {
  _lastUserMessage.set(sessionId, message.toLowerCase())
}

function userExplicitlyConfirmed(sessionId: string): boolean {
  const msg = _lastUserMessage.get(sessionId) ?? ""
  return /\b(yes|confirm|do it|go ahead|proceed|sure|absolutely|for real|actually do it)\b/.test(msg)
}

// ── Main check ────────────────────────────────────────────────────────────────

export function checkTool(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>
): CriticVerdict {
  // Hard block on shell commands regardless of tool name
  if (toolName === "run_shell") {
    const cmd = String(input["command"] ?? "")
    for (const block of HARD_BLOCKS) {
      if (block.pattern.test(cmd)) {
        return { allowed: false, reason: block.description }
      }
    }
  }

  // Risky pattern check — needs confirmation in this turn
  for (const p of RISKY_PATTERNS) {
    if (p.tool === toolName && p.test(input)) {
      if (userExplicitlyConfirmed(sessionId)) {
        return { allowed: true }
      }
      return {
        allowed: false,
        reason: p.description,
        requiresExplicitConfirmation: true,
      }
    }
  }

  return { allowed: true }
}
