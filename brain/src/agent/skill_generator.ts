// Auto skill generator — after the agent completes a complex task (5+ distinct tool calls),
// it asks the LLM to decide if the approach is worth saving as a reusable skill.
// This is the primary self-learning mechanism: Marrow gets better at tasks it's done before.
//
// Skills are saved to agi/brain/skills/<slug>.md in the standard frontmatter format
// so the repository ships with its learned procedures.
// The curator will eventually review and refine these.

import { getProvider } from "../providers/index.js"
import { saveSkill, listSkills } from "./skills.js"
import { config } from "../config.js"

// Tools that indicate real work was done (not just talking)
const WORK_TOOLS = new Set([
  "run_shell", "write_file", "edit_file", "delete_file", "move_file", "copy_file",
  "git", "run_tests", "apply_diff", "create_project", "code_search",
  "browser_use", "browser_navigate", "computer_use", "mouse_click", "keyboard_type",
  "execute_code", "mixture_of_agents", "delegate_task",
  "resolve_run", "resolve_grade", "premiere_run", "aftereffects_run", "photoshop_run",
  "email_send", "calendar_create_event", "send_message",
  "image_generate", "text_to_speech",
  "memory_store", "patch",
])

// Tasks likely to produce reusable skills
const SKILL_WORTHY_TOOLS = new Set([
  "run_shell", "write_file", "edit_file", "git", "run_tests", "execute_code",
  "apply_diff", "create_project", "browser_use", "computer_use",
  "resolve_run", "resolve_grade", "premiere_run", "aftereffects_run",
])

interface SkillCandidate {
  name: string
  description: string
  tags: string[]
  content: string
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Called after every completed agent run. If the task was complex enough and
 * used work-oriented tools, ask the LLM to distill it into a reusable skill.
 * Fire-and-forget — never throws.
 */
export async function maybeAutoGenerateSkill(
  userMessage: string,
  finalText: string,
  toolsUsed: string[],
  model: string
): Promise<void> {
  try {
    await _generate(userMessage, finalText, toolsUsed, model)
  } catch (err) {
    console.error("[skill_gen] Error:", (err as Error).message)
  }
}

async function _generate(
  userMessage: string,
  finalText: string,
  toolsUsed: string[],
  model: string
): Promise<void> {
  const distinctTools = [...new Set(toolsUsed)]
  const workTools = distinctTools.filter((t) => WORK_TOOLS.has(t))
  const skillWorthyTools = distinctTools.filter((t) => SKILL_WORTHY_TOOLS.has(t))

  // Only generate if the task was genuinely complex and work-oriented
  if (distinctTools.length < 4) return
  if (workTools.length < 2) return
  if (skillWorthyTools.length === 0) return
  if (userMessage.length < 20) return

  // Don't generate duplicates — check if a similar skill exists
  const existingSkills = listSkills()
  const queryWords = userMessage.toLowerCase().split(/\W+/).filter((w) => w.length > 4)
  const tooSimilar = existingSkills.some((s) => {
    const skillWords = (s.name + " " + s.description).toLowerCase().split(/\W+/)
    const overlap = queryWords.filter((w) => skillWords.includes(w)).length
    return overlap >= 3  // 3+ overlapping meaningful words = probably a duplicate
  })
  if (tooSimilar) {
    console.log("[skill_gen] Similar skill already exists, skipping")
    return
  }

  console.log(`[skill_gen] Generating skill for: "${userMessage.slice(0, 60)}..."`)

  const prompt = `You are a skill distiller. The agent just completed a task — decide if it's worth saving as a reusable skill.

USER REQUEST: ${userMessage.slice(0, 400)}

TOOLS USED: ${distinctTools.join(", ")}

AGENT RESPONSE SUMMARY: ${finalText.slice(0, 600)}

---

A skill is worth saving if:
- The task requires a non-obvious multi-step procedure that would be hard to reconstruct from scratch
- It's likely to be requested again in a similar form
- The approach contains domain knowledge, command sequences, or a workflow that generalizes

NOT worth saving:
- Simple single-step tasks ("open Chrome", "what time is it", "what's the weather")
- Pure Q&A with no tools
- One-off tasks that won't recur

If this is worth saving, respond with a JSON object:
{
  "save": true,
  "name": "short-kebab-case-name (max 5 words)",
  "description": "One sentence describing what this skill does (max 100 chars)",
  "tags": ["tag1", "tag2", "tag3"],
  "content": "Full markdown skill document with step-by-step instructions, commands, pitfalls, and examples. Be specific and actionable."
}

If NOT worth saving, respond with: {"save": false}

Respond ONLY with valid JSON. No explanation.`

  const provider = getProvider(config.defaultModel)
  let jsonText = ""

  for await (const chunk of provider.chat(
    [{ role: "user", content: prompt }],
    { model: config.defaultModel, maxTokens: 1200, temperature: 0.3 }
  )) {
    if (chunk.type === "text") jsonText += chunk.delta
    if (chunk.type === "stop") break
  }

  jsonText = jsonText.trim()
  // Strip markdown fences if present
  const fenceMatch = jsonText.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenceMatch) jsonText = fenceMatch[1]!.trim()

  let parsed: { save: boolean; name?: string; description?: string; tags?: string[]; content?: string }
  try {
    parsed = JSON.parse(jsonText) as typeof parsed
  } catch {
    console.log("[skill_gen] Failed to parse LLM response as JSON")
    return
  }

  if (!parsed.save) {
    console.log("[skill_gen] LLM decided not to save skill")
    return
  }

  if (!parsed.name || !parsed.description || !parsed.content) {
    console.log("[skill_gen] Incomplete skill response from LLM")
    return
  }

  const tags = parsed.tags ?? []
  // Add tool-based tags automatically
  if (skillWorthyTools.includes("git")) tags.push("git")
  if (skillWorthyTools.includes("run_tests")) tags.push("testing")
  if (skillWorthyTools.includes("browser_use")) tags.push("browser", "web")
  if (skillWorthyTools.some((t) => ["resolve_run", "resolve_grade"].includes(t))) tags.push("davinci-resolve", "video")

  saveSkill(parsed.name, parsed.description, parsed.content, [...new Set(tags)])
  console.log(`[skill_gen] ✓ Auto-saved skill: "${parsed.name}"`)
}
