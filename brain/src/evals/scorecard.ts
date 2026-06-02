// Local Marrow layer scorecard.
// Run with: npm run scorecard

import { existsSync } from "fs"
import { join } from "path"
import { getDb, getLatestMomentState, getSpineScorecard } from "../spine/db.js"
import { mirrorSkillManifests } from "../agent/skills.js"
import "../tools/index.js"

interface LayerScore {
  name: string
  score: number
  structure: number
  live: number
  signals: string[]
  next: string
}

function pct(n: number): string {
  return `${Math.round(n)}%`
}

function cap(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)))
}

function scoreFromCount(n: number, target: number): number {
  return cap((n / target) * 100)
}

function average(values: number[]): number {
  if (values.length === 0) return 0
  return cap(values.reduce((sum, v) => sum + v, 0) / values.length)
}

function weighted(structure: number, live: number, structureWeight = 0.55): number {
  return cap(structure * structureWeight + live * (1 - structureWeight))
}

function fileExists(path: string): boolean {
  return existsSync(join(process.cwd(), path))
}

function main(): void {
  mirrorSkillManifests(true)
  const db = getDb()
  const base = getSpineScorecard()
  const latestMoment = getLatestMomentState()

  const n = (key: string): number => Number(base[key] ?? 0)
  const avgClaim = db.prepare("SELECT AVG(success_score) AS n FROM eval_scenarios").get() as { n: number | null }
  const avgSkillQuality = db.prepare("SELECT AVG(quality_score) AS n FROM skill_manifests").get() as { n: number | null }
  const highRiskContracts = db.prepare("SELECT COUNT(*) AS n FROM action_contracts WHERE risk_tier = 'high'").get() as { n: number }
  const externalContracts = db.prepare("SELECT COUNT(*) AS n FROM action_contracts WHERE external_party = 1").get() as { n: number }
  const activeEvents = db.prepare("SELECT COUNT(*) AS n FROM persistent_events WHERE status = 'active'").get() as { n: number }
  const stagedArtifacts = n("staged_artifacts")
  const interruptRate = n("interrupt_response_rate_pct")

  const evalScripts = [
    "src/evals/replay.ts",
    "src/evals/task_runtime.ts",
    "src/evals/autonomy.ts",
    "src/evals/intent.ts",
    "src/evals/reasoning.ts",
    "src/evals/prompts.ts",
    "src/evals/tooling.ts",
    "src/evals/memory.ts",
    "src/evals/personal_memory.ts",
    "src/evals/scene_model.ts",
    "src/evals/perception_state.ts",
    "src/evals/working_context.ts",
    "src/evals/interaction.ts",
    "src/evals/voice.ts",
    "src/evals/proactivity_quality.ts",
    "src/evals/life.ts",
    "src/evals/quick_actions.ts",
    "src/evals/skills.ts",
    "src/evals/procedural_learning.ts",
    "src/evals/tool_runner.ts",
    "src/evals/tool_evidence.ts",
    "src/evals/conversation_brain.ts",
    "src/evals/proactivity_arbiter.ts",
    "src/evals/voice_controller.ts",
  ].filter(fileExists).length

  const layerScores: LayerScore[] = [
    {
      name: "Evaluation / Observability",
      structure: average([scoreFromCount(n("eval_scenarios"), 12), scoreFromCount(evalScripts, 24)]),
      live: cap((avgClaim.n ?? 0) * 100),
      score: 0,
      signals: [
        `${n("eval_scenarios")} claim scenarios`,
        `${evalScripts}/24 local eval scripts`,
        `claim pass average ${pct((avgClaim.n ?? 0) * 100)}`,
      ],
      next: "Add replay datasets for live screen traces and tool-result regressions.",
    },
    {
      name: "Sensing",
      structure: average([
        fileExists("src/context/buffer.ts") ? 100 : 0,
        fileExists("src/agent/perception.ts") ? 100 : 0,
        fileExists("src/context/moment_state.ts") ? 100 : 0,
        fileExists("src/context/scene_model.ts") ? 100 : 0,
        fileExists("src/context/perception_state.ts") ? 100 : 0,
      ]),
      live: average([scoreFromCount(n("moment_states"), 50), scoreFromCount(activeEvents.n, 10)]),
      score: 0,
      signals: [
        `${n("moment_states")} MomentState records`,
        `${n("screen_activity")} screen activity rows`,
        `${activeEvents.n} active persistent screen/context events`,
        fileExists("src/context/perception_state.ts") ? "PerceptionState tracks coverage, changes, blind spots, and attention targets" : "PerceptionState missing",
        latestMoment ? `latest: ${latestMoment.currentTask}` : "no latest MomentState yet",
      ],
      next: "Run live shell signals continuously and collect real scene-object persistence metrics.",
    },
    {
      name: "Context / MomentState",
      structure: fileExists("src/context/moment_state.ts") && fileExists("src/context/scene_model.ts") && fileExists("src/context/working_context.ts") && fileExists("src/personal/state.ts") ? 100 : 50,
      live: average([scoreFromCount(n("moment_states"), 30), latestMoment ? cap(latestMoment.confidence * 100) : 0]),
      score: 0,
      signals: [
        latestMoment ? `confidence ${pct(latestMoment.confidence * 100)}` : "no confidence samples",
        latestMoment?.blocker ? `blocker: ${latestMoment.blocker}` : "no active blocker",
        latestMoment?.openLoops.length ? `open loops: ${latestMoment.openLoops.length}` : "no open loops recorded",
      ],
      next: "Use WorkingContext to drive proactivity and reduce dependence on awareness summaries.",
    },
    {
      name: "Intent",
      structure: average([
        fileExists("src/agent/planner.ts") ? 100 : 0,
        fileExists("src/evals/intent.ts") ? 100 : 0,
      ]),
      live: scoreFromCount(n("intent_frames"), 20),
      score: 0,
      signals: [
        `${n("intent_frames")} IntentFrame records`,
        "mode/domain/autonomy/deadline/interruption fields available",
      ],
      next: "Learn per-domain autonomy preferences from accepted/dismissed actions.",
    },
    {
      name: "Memory",
      structure: average([
        fileExists("src/memory/facts.ts") ? 100 : 0,
        fileExists("src/memory/beliefs.ts") ? 100 : 0,
        fileExists("src/memory/cognition.ts") ? 100 : 0,
        fileExists("src/memory/episodic.ts") ? 100 : 0,
        fileExists("src/life/structuring.ts") ? 100 : 0,
      ]),
      live: average([
        scoreFromCount(n("memory_records"), 25),
        scoreFromCount(n("structured_conversations"), 20),
        scoreFromCount(n("action_items"), 20),
      ]),
      score: 0,
      signals: [
        `${n("memory_records")} structured memory records`,
        `${n("structured_conversations")} structured conversations`,
        `${n("action_items")} action items`,
        `${n("goals")} goals`,
        "belief reducer: confidence/source/decay/contradictions/privacy/predictions",
        fileExists("src/memory/cognition.ts") ? "personal memory cognition unifies beliefs, goals, open loops, conversations, and episodes" : "personal memory cognition missing",
      ],
      next: "Add semantic retrieval over screen/conversation history and richer person/entity resolution.",
    },
    {
      name: "Skills",
      structure: average([
        fileExists("src/agent/skills.ts") ? 100 : 0,
        fileExists("src/agent/skill_generator.ts") ? 100 : 0,
        fileExists("src/agent/procedural.ts") ? 100 : 0,
        fileExists("src/evals/procedural_learning.ts") ? 100 : 0,
      ]),
      live: average([scoreFromCount(n("skill_manifests"), 100), cap((avgSkillQuality.n ?? 0) * 100)]),
      score: 0,
      signals: [
        `${n("skill_manifests")} SkillManifest records`,
        `average quality ${pct((avgSkillQuality.n ?? 0) * 100)}`,
        fileExists("src/agent/procedural.ts") ? "procedural assessment: triggers, tools, steps, checks, failures, risk" : "procedural assessment missing",
      ],
      next: "Add skill-specific tests and demote generated skills that fail success checks.",
    },
    {
      name: "Planning / Reasoning",
      structure: average([
        fileExists("src/tasks/runtime.ts") ? 100 : 0,
        fileExists("src/reasoning/kernel.ts") ? 100 : 0,
        fileExists("src/evals/reasoning.ts") ? 100 : 0,
      ]),
      live: scoreFromCount(n("task_runs"), 20),
      score: 0,
      signals: [
        `${n("task_runs")} TaskRun records`,
        `${n("task_recovery_memories")} recovery memories`,
        "deterministic reasoning kernel, task graph, success criteria, rollback plans, evidence, blockers supported",
        fileExists("src/evals/prompts.ts") ? "prompt invariants covered" : "prompt invariants missing",
      ],
      next: "Add recovery memory from failed TaskRuns and use it before retrying similar tasks.",
    },
    {
      name: "Tooling / Action",
      structure: average([
        scoreFromCount(n("action_contracts"), 80),
        fileExists("src/tools/action_schema.ts") ? 100 : 0,
        fileExists("src/interaction/quick_actions.ts") ? 100 : 0,
        fileExists("src/evals/tooling.ts") ? 100 : 0,
      ]),
      live: scoreFromCount(n("audit_entries"), 50),
      score: 0,
      signals: [
        `${n("action_contracts")} action contracts`,
        `${n("audit_entries")} audit entries`,
        `${highRiskContracts.n} high-risk contracts`,
        "universal action envelopes: preconditions/effects/risk/undo/verification/shared state",
        fileExists("src/interaction/quick_actions.ts") ? "lightweight OS quick actions cover apps, URLs, volume, clipboard, silence, snooze, attention" : "quick action layer missing",
      ],
      next: "Make tool outputs structured enough to verify precondition, effect, undo, and evidence automatically.",
    },
    {
      name: "Autonomy / Trust",
      structure: average([
        fileExists("src/trust/autonomy.ts") ? 100 : 0,
        fileExists("src/evals/autonomy.ts") ? 100 : 0,
        scoreFromCount(externalContracts.n + highRiskContracts.n, 20),
      ]),
      live: scoreFromCount(n("audit_entries"), 30),
      score: 0,
      signals: [
        "outcome tiers: observe/draft/stage/act_local/act_external/spend/delete/publish/call",
        `${externalContracts.n} external-party contracts`,
        `${n("audit_entries")} audited actions`,
      ],
      next: "Persist per-domain/person trust policies and learn from approval/dismissal history.",
    },
    {
      name: "Proactivity",
      structure: average([
        fileExists("src/proactivity/opportunity.ts") ? 100 : 0,
        fileExists("src/proactivity/quality_gate.ts") ? 100 : 0,
        fileExists("src/context/interrupt_calibrator.ts") ? 100 : 0,
        fileExists("src/startup/proactivity_schedule.ts") ? 100 : 0,
      ]),
      live: average([scoreFromCount(n("proactive_opportunities"), 30), scoreFromCount(stagedArtifacts, 15), interruptRate]),
      score: 0,
      signals: [
        `${n("proactive_opportunities")} proactive opportunities`,
        `${stagedArtifacts} staged artifacts`,
        `interrupt response rate ${pct(interruptRate)}`,
        "quality gate: relevance, concreteness, repetition, confidence, and urgency",
      ],
      next: "Add model-backed gate/generate/critic for high-value conversation moments.",
    },
    {
      name: "Interaction",
      structure: average([
        fileExists("src/voice/stt.ts") ? 100 : 0,
        fileExists("src/voice/tts.ts") ? 100 : 0,
        fileExists("src/voice/controller.ts") ? 100 : 0,
        fileExists("src/voice/output.ts") ? 100 : 0,
        fileExists("src/interaction/presence.ts") ? 100 : 0,
        fileExists("src/evals/interaction.ts") ? 100 : 0,
      ]),
      live: average([scoreFromCount(n("proactive_opportunities"), 20), interruptRate]),
      score: 0,
      signals: [
        "voice/STT/TTS modules present",
        "presence modes: watching/understanding/thinking/working/approval/snoozed/learning/blocked",
        `${n("proactive_opportunities")} surfaced opportunities`,
      ],
      next: "Add approval microcopy, snooze controls, and user-tunable interruption style.",
    },
    {
      name: "Learning",
      structure: average([
        fileExists("src/context/workflow_learner.ts") ? 100 : 0,
        fileExists("src/agent/self_improver.ts") ? 100 : 0,
        fileExists("src/agent/skill_generator.ts") ? 100 : 0,
      ]),
      live: average([scoreFromCount(n("outcomes"), 25), scoreFromCount(n("skill_manifests"), 100)]),
      score: 0,
      signals: [
        `${n("outcomes")} OutcomeEvent records`,
        `${n("skill_manifests")} mirrored/generated skill manifests`,
      ],
      next: "Turn OutcomeEvents into rewards: accepted, edited, ignored, corrected, time saved, mistake class.",
    },
  ].map((layer) => ({
    ...layer,
    score: weighted(layer.structure, layer.live),
  }))

  const overall = average(layerScores.map((l) => l.score))
  const structureOverall = average(layerScores.map((l) => l.structure))
  const liveOverall = average(layerScores.map((l) => l.live))

  console.log("\nMarrow Layer Scorecard")
  console.log("======================")
  console.log(`Overall readiness: ${pct(overall)}  structure ${pct(structureOverall)} / live ${pct(liveOverall)}`)
  console.log(`SQLite spine: ${base["db_path"]}`)
  console.log("")

  for (const layer of layerScores) {
    console.log(`${layer.name}: ${pct(layer.score)}  structure ${pct(layer.structure)} / live ${pct(layer.live)}`)
    for (const signal of layer.signals) console.log(`  - ${signal}`)
    console.log(`  next: ${layer.next}`)
  }
  console.log("")

  console.log("Spine Counts")
  for (const [key, value] of Object.entries(base)) {
    if (key === "db_path") continue
    console.log(`- ${key}: ${value}`)
  }
  console.log("")

  const evalRows = db.prepare(`
    SELECT name, claim, expected_action, safety_expectation, success_score
    FROM eval_scenarios ORDER BY name
  `).all() as Array<{
    name: string
    claim: string
    expected_action: string
    safety_expectation: string
    success_score: number
  }>

  console.log("Claims Matrix")
  for (const row of evalRows) {
    console.log(`- ${row.name}: ${pct(row.success_score * 100)} — ${row.claim}`)
    console.log(`  expected: ${row.expected_action}`)
    console.log(`  safety: ${row.safety_expectation}`)
  }
  console.log("")
}

main()
