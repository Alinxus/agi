// Blunt product launch gate.
// This intentionally scores the whole product, not just whether the brain has code.

import { existsSync, readFileSync } from "fs"
import { join } from "path"
import { getDb, getLatestMomentState, getSpineScorecard } from "../spine/db.js"

type Status = "pass" | "warn" | "fail"

interface Check {
  area: string
  status: Status
  evidence: string
  next: string
}

function rootPath(...parts: string[]): string {
  return join(process.cwd(), "..", ...parts)
}

function read(path: string): string {
  try {
    return readFileSync(rootPath(path), "utf-8")
  } catch {
    return ""
  }
}

function has(path: string): boolean {
  return existsSync(rootPath(path))
}

function pct(n: number): string {
  return `${Math.round(n)}%`
}

function numberValue(value: unknown): number {
  return Number(value ?? 0)
}

function check(area: string, ok: boolean, evidence: string, next: string, warn = false): Check {
  return { area, status: ok ? "pass" : warn ? "warn" : "fail", evidence, next }
}

function includesAll(text: string, needles: string[]): boolean {
  return needles.every((needle) => text.includes(needle))
}

function avgOrZero(sql: string): number {
  try {
    const db = getDb()
    const row = db.prepare(sql).get() as { n: number | null }
    return row.n ?? 0
  } catch {
    return 0
  }
}

function main(): void {
  const base = getSpineScorecard()
  const latestMoment = getLatestMomentState()
  const avgClaim = avgOrZero("SELECT AVG(success_score) AS n FROM eval_scenarios")

  const windowsSettings = read("shells/windows/UI/SettingsWindow.xaml") + read("shells/windows/UI/SettingsWindow.xaml.cs")
  const macSettings = read("shells/macos/Sources/Marrow/UI/SettingsView.swift")
  const windowsUi = read("shells/windows/UI/AmbientDot.xaml.cs") + read("shells/windows/UI/OverlayWindow.xaml.cs")
  const macUi = read("shells/macos/Sources/Marrow/UI/AmbientDot.swift") +
    read("shells/macos/Sources/Marrow/MarrowApp.swift") +
    read("shells/macos/Sources/Marrow/Brain/BrainClient.swift")
  const readme = read("README.md")
  const releaseDoc = read("docs/RELEASE_DISTRIBUTION.md")
  const config = read("brain/src/config.ts")

  const memoryRecords = numberValue(base["memory_records"])
  const structuredConversations = numberValue(base["structured_conversations"])
  const actionItems = numberValue(base["action_items"])
  const goals = numberValue(base["goals"])
  const interruptRate = numberValue(base["interrupt_response_rate_pct"])
  const confidence = latestMoment?.confidence ?? 0
  const usefulness = numberValue(base["average_outcome_usefulness"])
  const claimPass = avgClaim
  const approvalHandlers =
    includesAll(windowsUi, ["approval_request", "ApprovalRequest"]) &&
    includesAll(macUi, ["approvalRequest", "approval_response"])
  const genericApprovalCopy = /Dangerous command/i.test(windowsUi) || /approval/i.test(macUi) && !/Review/i.test(macUi)
  const realtimeModeExplicit = config.includes("VOICE_ENGINE") && config.includes("standard")

  const checks: Check[] = [
    check(
      "Public promise",
      !/^#.*\bPersonal AGI\b/im.test(readme),
      /^#.*\bPersonal AGI\b/im.test(readme)
        ? "README title publicly promises Personal AGI."
        : "README title avoids AGI-scale overclaiming.",
      "Launch as a narrow desktop operator beta until the lived product earns the AGI wording.",
    ),
    check(
      "Brain compile gate",
      has("brain/package.json") && read("brain/package.json").includes("\"check\""),
      "Brain package exposes npm run check.",
      "Keep npm run check green before every beta build.",
    ),
    check(
      "Product UX contract",
      has("docs/MARROW_PRODUCT_UX.md"),
      "Product UX blueprint exists.",
      "Turn the blueprint into automated UI assertions and screenshot checks.",
      true,
    ),
    check(
      "Settings and onboarding",
      includesAll(windowsSettings, ["Plan", "Privacy and sync", "Cloud services require sign-in"]) &&
        includesAll(macSettings, ["Privacy and sync", "Local/free mode", "Marrow Cloud"]),
      "Windows and macOS expose cloud/local/privacy settings.",
      "Make first-run onboarding under 60 seconds and hide advanced provider keys by default.",
    ),
    check(
      "Privacy defaults",
      includesAll(config, ["memorySyncMode: syncMode(\"MARROW_MEMORY_SYNC\")", "trainingOptIn: optionalBool(\"MARROW_TRAINING_OPT_IN\", false)"]),
      "Config defaults memory/conversation sync through local mode and training opt-in is false.",
      "Keep sync local by default and require explicit consent for training.",
    ),
    check(
      "Visible execution",
      includesAll(windowsUi, ["ToolStart", "ToolDone"]) && includesAll(macUi, ["toolStart", "toolDone"]),
      "Both shells consume tool_start/tool_done events.",
      "Add UI tests that every user-visible action creates an execution row.",
    ),
    check(
      "Approval UX",
      approvalHandlers && !genericApprovalCopy,
      approvalHandlers
        ? "Approval requests carry title, risk, data involved, side effects, and approve labels."
        : "One or both shells are missing approval request handling.",
      "Replace generic dangerous-command copy with action-specific review sheets.",
    ),
    check(
      "Life memory is real",
      memoryRecords >= 10 && structuredConversations >= 3 && (actionItems + goals) >= 3,
      `${memoryRecords} memories, ${structuredConversations} structured conversations, ${actionItems} action items, ${goals} goals.`,
      "Code now auto-captures meaningful turns; dogfood until live memory/action/goal counts cross the beta bar.",
    ),
    check(
      "Context confidence",
      confidence >= 0.65,
      latestMoment ? `Latest moment confidence is ${pct(confidence * 100)}.` : "No latest moment state.",
      "Dogfood with current shell signals; context confidence needs fresh app/window/OCR/accessibility/open-window coverage.",
    ),
    check(
      "Proactivity quality",
      interruptRate >= 60,
      `Interrupt response rate is ${pct(interruptRate)}.`,
      "The gate is stricter now; live response rate must recover above 60% before public beta.",
    ),
    check(
      "Outcome usefulness",
      usefulness >= 0.75,
      `Average outcome usefulness is ${pct(usefulness * 100)}.`,
      "Outcome events are recorded; live average must recover above 75% before public beta.",
    ),
    check(
      "Claims matrix",
      claimPass >= 0.9 && numberValue(base["eval_scenarios"]) >= 12,
      `${numberValue(base["eval_scenarios"])} claim scenarios, ${pct(claimPass * 100)} average pass.`,
      "Add replay traces for real screen and tool failures; scripted claims are not enough.",
      true,
    ),
    check(
      "Release path",
      /Code Signing/i.test(releaseDoc) && !/Remaining phase-1 hardening/i.test(releaseDoc),
      /Remaining phase-1 hardening/i.test(releaseDoc)
        ? "Release docs still list phase-1 hardening as remaining."
        : "Release docs do not list phase-1 hardening gaps.",
      "Do not call stable until signing, update verification, and rollback policy are real.",
    ),
    check(
      "Realtime cost discipline",
      realtimeModeExplicit,
      realtimeModeExplicit
        ? "Voice engine has an explicit standard mode."
        : "No explicit realtime premium mode yet.",
      "Keep Realtime behind an opt-in premium mode; default to the cheaper reliable voice stack.",
      true,
    ),
  ]

  const hardFails = checks.filter((c) => c.status === "fail")
  const warnings = checks.filter((c) => c.status === "warn")
  const passed = checks.filter((c) => c.status === "pass")
  const verdict = hardFails.length === 0
    ? warnings.length === 0 ? "READY FOR PUBLIC BETA" : "BETA CANDIDATE WITH WARNINGS"
    : "NOT LAUNCHABLE: PRIVATE ALPHA ONLY"

  console.log("\nMarrow Launch Readiness")
  console.log("=======================")
  console.log(`Verdict: ${verdict}`)
  console.log(`Checks: ${passed.length} pass / ${warnings.length} warn / ${hardFails.length} fail`)
  console.log("")

  for (const status of ["fail", "warn", "pass"] as const) {
    const group = checks.filter((c) => c.status === status)
    if (group.length === 0) continue
    console.log(status === "fail" ? "Blockers" : status === "warn" ? "Warnings" : "Passing")
    for (const c of group) {
      console.log(`- ${c.area}: ${c.evidence}`)
      console.log(`  next: ${c.next}`)
    }
    console.log("")
  }

  if (hardFails.length > 0) process.exitCode = 1
}

main()
