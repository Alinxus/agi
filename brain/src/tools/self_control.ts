import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { behavior } from "../brain/behavior.js"

export const selfControlToolDefinitions: ToolDefinition[] = [
  {
    name: "set_silence",
    description: "Mute Marrow's voice (TTS) for N seconds. Use when user says 'don't talk', 'be quiet', 'shh'. duration_sec=0 unmutes immediately.",
    parameters: {
      type: "object",
      properties: {
        duration_sec: { type: "number", description: "Seconds to silence TTS (0 = unmute now)" },
      },
      required: ["duration_sec"],
    },
  },
  {
    name: "snooze",
    description: "Suppress proactive observations and auto-triggers for N seconds. Use when user says 'leave me alone', 'don't bother me for X', 'work quietly'. duration_sec=0 cancels snooze.",
    parameters: {
      type: "object",
      properties: {
        duration_sec: { type: "number", description: "Seconds to suppress proactivity (0 = cancel)" },
      },
      required: ["duration_sec"],
    },
  },
  {
    name: "set_attention_filter",
    description: "Control which voice input Marrow acts on. 'all' = respond to everything (default). 'directed' = only respond when 'marrow' is spoken first. 'mute' = ignore all voice until reset.",
    parameters: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["all", "directed", "mute"], description: "all | directed | mute" },
      },
      required: ["mode"],
    },
  },
  {
    name: "passive_listen",
    description: "Passive audio observation mode. 'start' buffers speech without responding; 'stop' returns the full transcript for analysis; 'status' shows buffer progress. Use for: 'listen to this for X min and give me feedback'.",
    parameters: {
      type: "object",
      properties: {
        action:       { type: "string", enum: ["start", "stop", "status"], description: "start | stop | status" },
        duration_min: { type: "number", description: "Minutes to passively listen (required for start)" },
        goal:         { type: "string", description: "What to analyze/summarize when done (required for start)" },
      },
      required: ["action"],
    },
  },
]

function fmtDur(sec: number): string {
  if (sec >= 3600) return `${Math.round(sec / 3600)}h`
  if (sec >= 60)   return `${Math.round(sec / 60)}m`
  return `${sec}s`
}

export async function executeSelfControlTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  switch (name) {
    case "set_silence": {
      const sec = (input["duration_sec"] as number) ?? 0
      if (sec <= 0) { behavior.unsilence(); return { success: true, data: "Voice output unmuted." } }
      behavior.silence(sec)
      return { success: true, data: `TTS silenced for ${fmtDur(sec)}. Text responses still visible.` }
    }

    case "snooze": {
      const sec = (input["duration_sec"] as number) ?? 0
      if (sec <= 0) { behavior.unsnooze(); return { success: true, data: "Snooze cancelled — proactivity restored." } }
      behavior.snooze(sec)
      return { success: true, data: `Snoozed for ${fmtDur(sec)} — I'll stay quiet unless spoken to.` }
    }

    case "set_attention_filter": {
      const mode = input["mode"] as import("../brain/behavior.js").AttentionFilter
      behavior.setAttentionFilter(mode)
      const label = mode === "all"      ? "responding to all voice input"
                  : mode === "directed" ? "only responding when 'marrow' is spoken"
                  :                      "ignoring all voice input"
      return { success: true, data: `Attention filter set to '${mode}': ${label}.` }
    }

    case "passive_listen": {
      const action = input["action"] as string

      if (action === "start") {
        const mins = (input["duration_min"] as number) ?? 5
        const goal = (input["goal"] as string) ?? "summarize what you heard"
        behavior.startPassiveListen(mins * 60, goal)
        return { success: true, data: `Passive listen active for ${mins} min. Goal: "${goal}". Accumulating transcript silently.` }
      }

      if (action === "stop") {
        if (!behavior.passiveActive) return { success: false, error: "Not currently in passive listen mode." }
        const { goal, transcript } = behavior.stopPassiveListen()
        if (!transcript.trim()) return { success: true, data: "Passive listen stopped. No speech was captured." }
        const words = transcript.split(/\s+/).filter(Boolean).length
        return { success: true, data: { goal, transcript, word_count: words } }
      }

      if (action === "status") {
        const snap = behavior.snapshot()
        return {
          success: true,
          data: snap.passiveListenActive
            ? `Active — ${snap.passiveRemainingMin}m remaining, ${snap.passiveWordCount} words buffered. Goal: "${snap.passiveGoal}"`
            : "Not in passive listen mode.",
        }
      }

      return { success: false, error: "action must be start | stop | status" }
    }

    default:
      return { success: false, error: `Unknown self_control tool: ${name}` }
  }
}
