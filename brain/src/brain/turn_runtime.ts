import type { MarrowEvent, Message, ToolResult } from "../../../protocol/types.js"
import type { PresenceMode } from "../context/perception_state.js"
import { AgentLoop, shouldUseScreenContext } from "../agent/loop.js"
import { TaskExecutor } from "../agent/executor.js"
import { classifyIntent, planTask, buildIntentFrame } from "../agent/planner.js"
import { cleanAssistantTextForDisplay } from "../agent/response_text.js"
import { maybeAutoGenerateSkill } from "../agent/skill_generator.js"
import { looksLikeCorrection, recordCorrection, maybeSelfImprove } from "../agent/self_improver.js"
import { maybeRunCurator } from "../agent/curator.js"
import { detectAndStoreCorrection } from "../memory/preferences.js"
import { recordEpisode } from "../memory/episodic.js"
import { autoExtractFacts } from "../memory/auto_extract.js"
import { promotePersonalMemoryFromTurn } from "../memory/cognition.js"
import { autoCaptureLifeTurn } from "../life/structuring.js"
import { behavior } from "./behavior.js"
import { startMission } from "../tasks/missions.js"
import { buildTaskRuntimeDraft, completeTaskRuntime, failTaskRuntime } from "../tasks/runtime.js"
import { createTaskRun, updateTaskRun, recordIntentFrame, recordOutcomeEvent } from "../spine/db.js"
import { recordToolSequence, analyzeAndPropose, formatWorkflowProposal } from "../context/workflow_learner.js"
import { recordResponse } from "../context/interrupt_calibrator.js"
import { recordAction } from "../trust/audit.js"
import { getToolRisk } from "../tools/index.js"
import { stripImageParts } from "../perf.js"
import { POINTING_INSTRUCTION, extractPointTarget } from "../interaction/pointing.js"
import { describeToolActivity } from "../interaction/tool_activity.js"
import { summarizeToolEvidence } from "../tools/evidence.js"
import { evidencePayload, gracefulFailureLine, toolDoneTimelineEvent, toolStartTimelineEvent, type TaskTimelineEvent } from "../interaction/task_timeline.js"
import type { BrainInputSource, BrainTurnPlan } from "./turn.js"

export interface TurnRuntimeState {
  sessionId: string
  history: Message[]
  lastAssistantMessage: string
  isBusy: boolean
  model: string
  generationId: number
  currentAbortController: AbortController | null
  currentRunner: { steer(msg: string): void } | null
  lastProgressAt: number
  lastStaleNoticeAt: number
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

export interface TurnRuntimeOptions {
  source?: BrainInputSource
}

export interface TurnRuntimeDeps<S extends TurnRuntimeState> {
  saveSession: (sessionId: string, history: Message[]) => Promise<void>
  sendPresence: (state: S, mode: PresenceMode, detail: string, confidence: number) => void
  shouldSpeakForSource: (source?: BrainInputSource) => boolean
  speakIfEnabled: (state: S, text: string) => void
  speakProactiveIfEnabled: (state: S, text: string) => void
  setPerceptionBusy: (busy: boolean) => void
  recordIdleStart: () => void
}

export async function runPlannedTurn<S extends TurnRuntimeState>(
  state: S,
  turn: BrainTurnPlan,
  text: string,
  options: TurnRuntimeOptions,
  deps: TurnRuntimeDeps<S>
): Promise<void> {
  const originalText = turn.originalText

  if (state.lastAssistantMessage) {
    detectAndStoreCorrection(originalText, state.lastAssistantMessage).catch(() => {})
    if (looksLikeCorrection(originalText, state.lastAssistantMessage)) {
      recordCorrection(originalText, state.lastAssistantMessage)
    }
  }

  state.isBusy = true
  const runId = ++state.generationId
  state.lastProgressAt = Date.now()
  state.lastStaleNoticeAt = 0
  deps.setPerceptionBusy(true)
  deps.sendPresence(state, "thinking", "classifying intent", 0.8)

  if (turn.route === "background_mission") {
    await runBackgroundMission(state, originalText, deps)
    return
  }

  const skillActivation = turn.skillActivation
  state.send("status", {
    text: skillActivation ? `Using skill: ${skillActivation.skill.name}` : "On it...",
  })

  const abortController = new AbortController()
  state.currentAbortController = abortController

  const timeoutId: ReturnType<typeof setTimeout> | null = null
  let taskRunId = ""
  let taskStartedAt = 0
  const timeline: TaskTimelineEvent[] = []

  try {
    const intent = await classifyIntent(text, state.history, state.model)
    const intentFrame = buildIntentFrame(text, intent)
    recordIntentFrame({
      userMessage: intentFrame.userMessage,
      mode: intentFrame.mode,
      desiredAutonomy: intentFrame.desiredAutonomy,
      domain: intentFrame.domain,
      risk: intentFrame.risk,
      successCondition: intentFrame.successCondition,
      deadline: intentFrame.deadline,
      whetherToInterrupt: intentFrame.whetherToInterrupt,
      primaryTool: intentFrame.primaryTool,
    })

    let plannedSteps: unknown[] = []
    if (intent.type === "high_risk") {
      state.send("status", { text: "Planning..." })
      deps.sendPresence(state, "thinking", "planning a gated action", 0.82)
      const plan = await planTask(text, state.history, state.model, intent)
      plannedSteps = plan.steps
      if (plan.needsConfirmation) {
        const planText = `Here's my plan:\n${plan.steps.map((s) => `${s.index}. ${s.description}`).join("\n")}\n\nSome steps need your approval. Proceed?`
        state.send("proactive_surface", {
          text: planText,
          requiresConfirmation: true,
          planSteps: plan.steps,
        })
        deps.speakIfEnabled(state, planText)
        deps.sendPresence(state, "waiting_for_approval", "plan needs confirmation", 0.95)
        return
      }
    }

    const useExecutor = intent.type === "multi" || intent.risk === "high"
    const contextMode: "direct" | "screen" | "proactive" =
      options.source === "proactive" || options.source === "passive_audio"
        ? "proactive"
        : shouldUseScreenContext(originalText) || shouldUseScreenContext(text)
          ? "screen"
          : "direct"

    const runnerOpts = {
      model: state.model,
      history: state.history,
      sessionId: state.sessionId,
      contextMode,
      ...(skillActivation ? { skillContext: skillActivation.content } : {}),
      abortSignal: abortController.signal,
      onChunk: (delta: string) => {
        if (runId !== state.generationId) return
        state.lastProgressAt = Date.now()
        state.send("assistant_chunk", { delta })
      },
      onToolStart: (name: string, input: Record<string, unknown>) => {
        if (runId !== state.generationId) return
        state.lastProgressAt = Date.now()
        const display = describeToolActivity(name, input)
        const event = toolStartTimelineEvent(name, input)
        timeline.push(event)
        state.send("tool_start", { name, input, display })
        state.send("task_status", { text: display, phase: event.phase, toolName: name, timeline: timeline.slice(-8) })
        state.send("status", { text: display })
      },
      onToolDone: (name: string, result: unknown, durationMs: number, input: Record<string, unknown>) => {
        if (runId !== state.generationId) return
        state.lastProgressAt = Date.now()
        const evidence = summarizeToolEvidence(name, input, result)
        const event = toolDoneTimelineEvent(evidence, durationMs)
        timeline.push(event)
        state.send("tool_done", { name, result, durationMs, evidence, timelineEvent: event })
        state.send("task_status", {
          text: event.text,
          phase: event.phase,
          toolName: name,
          evidence: event.evidence,
          effects: event.effects,
          next: event.next,
          timeline: timeline.slice(-8),
        })
        recordAction({
          sessionId: state.sessionId,
          toolName: name,
          input,
          result: result as ToolResult,
          risk: getToolRisk(name),
        })
      },
    }

    if (useExecutor) {
      state.send("status", { text: skillActivation ? `Using ${skillActivation.skill.name} - investigating...` : "On it - investigating..." })
      deps.sendPresence(state, "working", skillActivation ? `skill: ${skillActivation.skill.name}` : "investigating with task runtime", 0.82)
    } else {
      state.send("status", { text: skillActivation ? `Using ${skillActivation.skill.name}...` : "On it..." })
      deps.sendPresence(state, "working", skillActivation ? `skill: ${skillActivation.skill.name}` : "responding", 0.78)
    }

    taskStartedAt = Date.now()
    const taskDraft = buildTaskRuntimeDraft({
      sessionId: state.sessionId,
      userMessage: originalText,
      intent,
      intentFrame,
      plannedSteps,
      useExecutor,
    })
    taskRunId = createTaskRun(taskDraft.record)

    const runner = useExecutor ? new TaskExecutor(runnerOpts) : new AgentLoop(runnerOpts)
    state.currentRunner = runner
    const runnerBaseText = [taskDraft.directive, text].join("\n\n")
    const runnerText = options.source === "voice"
      ? [POINTING_INSTRUCTION, runnerBaseText].join("\n\n")
      : runnerBaseText
    let result = await runner.run(runnerText)
    if (runId !== state.generationId) return

    const pointed = extractPointTarget(result.finalText)
    const finalText = cleanAssistantTextForDisplay(pointed.text)
    if (finalText !== result.finalText) {
      result = { ...result, finalText }
    }
    state.currentRunner = null
    state.history = stripImageParts(result.history)
    state.lastAssistantMessage = result.finalText
    await deps.saveSession(state.sessionId, state.history)

    const completion = completeTaskRuntime({
      taskRunId,
      intentFrame,
      result,
      startedAt: taskStartedAt,
    })
    updateTaskRun(taskRunId, completion.patch)
    recordOutcomeEvent(completion.outcome)

    const episodeSummary = result.finalText
      ? `${originalText.slice(0, 60)} -> ${result.finalText.slice(0, 120)}`
      : originalText.slice(0, 120)
    recordEpisode({
      timestamp: Date.now(),
      sessionId: state.sessionId,
      type: "task_completed",
      summary: episodeSummary,
      detail: { steps: result.steps, userMessage: originalText.slice(0, 200), source: options.source ?? "typed" },
      tags: [],
    })

    const gracefulFailure = gracefulFailureLine(result.toolEvidence)
    state.send("assistant_done", {
      text: result.finalText,
      timeline,
      evidence: evidencePayload(result.toolEvidence),
      ...(gracefulFailure ? { gracefulFailure } : {}),
    })
    if (pointed.point) {
      state.send("pointer_target", {
        x: pointed.point.x,
        y: pointed.point.y,
        label: pointed.point.label ?? "",
        text: result.finalText.slice(0, 180),
      })
    }
    deps.sendPresence(state, "watching", "ready", 0.7)
    if (options.source === "voice") {
      behavior.startConversationHold(90, "voice follow-up")
      state.send("status", { text: "Listening for follow-up..." })
    }
    if (deps.shouldSpeakForSource(options.source)) deps.speakIfEnabled(state, result.finalText)

    autoExtractFacts(originalText, result.finalText).catch(() => {})
    try {
      const promoted = promotePersonalMemoryFromTurn(originalText, result.finalText)
      if (promoted.facts.length || promoted.actionItems.length || promoted.goals.length) {
        recordEpisode({
          timestamp: Date.now(),
          sessionId: state.sessionId,
          type: "task_completed",
          summary: `Memory promoted: ${[...promoted.facts, ...promoted.actionItems, ...promoted.goals].slice(0, 3).join("; ").slice(0, 180)}`,
          detail: { facts: promoted.facts, actionItems: promoted.actionItems, goals: promoted.goals },
          tags: ["memory", "personalization"],
        })
      }
    } catch (err) {
      console.error("[memory:cognition] failed:", String(err).slice(0, 120))
    }
    try {
      autoCaptureLifeTurn({
        userText: originalText,
        assistantText: result.finalText,
        source: options.source === "voice" || options.source === "passive_audio" ? "audio" : "chat",
      })
    } catch (err) {
      console.error("[life:auto_capture] failed:", String(err).slice(0, 120))
    }

    const toolsUsed = result.toolsUsed
    maybeAutoGenerateSkill(originalText, result.finalText, toolsUsed, state.model).catch(() => {})
    maybeSelfImprove().catch(() => {})

    if (toolsUsed.length >= 2) {
      recordToolSequence(toolsUsed, originalText).then(async () => {
        const proposal = await analyzeAndPropose()
        if (proposal) {
          const msg = formatWorkflowProposal(proposal.pattern, proposal.examples)
          state.send("proactive_surface", { text: msg, requiresConfirmation: true, topic: "workflow_proposal" })
          deps.speakProactiveIfEnabled(state, msg)
        }
      }).catch(() => {})
    }

    recordResponse("_any").catch(() => {})
  } catch (err) {
    if (runId !== state.generationId) return
    if (taskRunId) {
      updateTaskRun(taskRunId, failTaskRuntime({ error: err }))
    }
    state.send("error", { message: String(err) })
    deps.sendPresence(state, "blocked", String(err).slice(0, 180), 0.9)
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId)
    if (runId === state.generationId) {
      state.isBusy = false
      state.currentAbortController = null
      state.currentRunner = null
      deps.setPerceptionBusy(false)
      deps.recordIdleStart()
      deps.sendPresence(state, "watching", "watching context", 0.65)
      maybeRunCurator().catch(() => {})
    }
  }
}

async function runBackgroundMission<S extends TurnRuntimeState>(
  state: S,
  originalText: string,
  deps: TurnRuntimeDeps<S>
): Promise<void> {
  try {
    const mission = await startMission({
      goal: originalText,
      context: "Started from the chat as a background mission. Continue without blocking the user, verify progress, and stop at approval boundaries.",
      sessionId: state.sessionId,
      model: state.model,
      history: state.history,
    })
    const message = `Started background mission ${mission.id.slice(0, 8)}. You can ask "mission status ${mission.id.slice(0, 8)}" or use mission(action: "status").`
    state.send("status", { text: message })
    state.send("assistant_done", { text: message, missionId: mission.id, background: true })
    deps.speakIfEnabled(state, message)
    recordEpisode({
      timestamp: Date.now(),
      sessionId: state.sessionId,
      type: "tool_executed",
      summary: `Background mission: ${originalText.slice(0, 100)}`,
      detail: { missionId: mission.id },
      tags: ["background", "mission"],
    })
    deps.sendPresence(state, "working", `mission ${mission.id.slice(0, 8)}`, 0.75)
  } finally {
    state.isBusy = false
    deps.setPerceptionBusy(false)
    deps.recordIdleStart()
  }
}
