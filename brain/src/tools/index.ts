import type { ToolDefinition, ToolResult, RiskLevel } from "../../../protocol/types.js"
import { osToolDefinitions, executeOsTool } from "./os.js"
import { webToolDefinitions, executeWebTool } from "./web.js"
import { browseCliToolDefinitions, executeBrowseCliTool } from "./browse_cli.js"
import { memoryToolDefinitions, executeMemoryTool } from "./memory.js"
import { profileToolDefinitions, executeProfileTool } from "./profile.js"
import { screenToolDefinitions, executeScreenTool } from "./screen.js"
import { automationToolDefinitions, executeAutomationTool } from "./automation.js"
import { capabilityToolDefinitions, executeCapabilityTool } from "./capabilities.js"
import { clipboardToolDefinitions, executeClipboardTool } from "./clipboard.js"
import { watchToolDefinitions, executeWatchTool } from "./watch.js"
import { calendarToolDefinitions, executeCalendarTool } from "./calendar.js"
import { emailToolDefinitions, executeEmailTool } from "./email.js"
import { mediaToolDefinitions, executeMediaTool } from "./media.js"
import { worldModelToolDefinitions, executeWorldModelTool } from "./world_model.js"
import { systemToolDefinitions, executeSystemTool } from "./system.js"
import { creativeToolDefinitions, executeCreativeTool } from "./creative.js"
import { cronToolDefinitions, executeCronTool } from "./cron.js"
import { todoToolDefinitions, executeTodoTool, setTodoSession } from "./todo.js"
import { clarifyToolDefinitions, executeClarifyTool, setClarifyCallback } from "./clarify.js"
import { patchToolDefinitions, executePatchTool } from "./patch.js"
import { processToolDefinitions, executeProcessTool } from "./process.js"
import { visionAnalyzeToolDefinitions, executeVisionAnalyzeTool } from "./vision_analyze.js"
import { documentToolDefinitions, executeDocumentTool } from "./document.js"
import { selfControlToolDefinitions, executeSelfControlTool } from "./self_control.js"
import { introspectToolDefinitions, executeIntrospectTool, setIntrospectToolCount } from "./introspect.js"
import { dynamicToolsToolDefinitions, executeDynamicToolsTool, isDynamicTool, executeDynamic, loadDynamicTools } from "./dynamic_tools.js"
import { webSearchToolDefinitions, executeWebSearchTool } from "./web_search.js"
import { moaToolDefinitions, executeMOATool } from "./mixture_of_agents.js"
import { executeCodeToolDefinitions, executeCodeTool } from "./execute_code.js"
import { mediaGenToolDefinitions, executeMediaGenTool } from "./media_gen.js"
import { sendMessageToolDefinitions, executeSendMessageTool } from "./send_message.js"
import { mcpToolDefinitions, executeMCPTool, initMCPServers } from "./mcp.js"
import { codingToolDefinitions, executeCodingTool } from "./coding.js"
import { stagingToolDefinitions, executeStagingTool } from "./staging.js"
import { lifeToolDefinitions, executeLifeTool } from "./life.js"
import { missionToolDefinitions, executeMissionTool, setMissionContext } from "./mission.js"
import { agentToolDefinitions, executeAgentTool, setAgentToolContext } from "./agents.js"
import { operatorToolDefinitions, executeOperatorTool, setOperatorToolContext } from "./operator.js"
import { teachToolDefinitions, executeTeachTool, setTeachBroadcaster } from "./teach.js"
import { cardFlowToolDefinitions, executeCardFlowTool, setCardFlowBroadcaster } from "./card_flow.js"
import { viewSkill, saveSkill, listSkills, searchSkills, editSkill, runSkill } from "../agent/skills.js"
import { config } from "../config.js"
import { executeUndo, pushUndo, peekUndo } from "../trust/undo.js"
import { upsertActionContract } from "../spine/db.js"
import { getActionContract, wrapToolResult } from "./action_schema.js"

export { setScreenshotRequester } from "./screen.js"
export { setActionExecutor } from "./automation.js"
export { setClipboardBridge } from "./clipboard.js"
export { worldModel, getWorldContext } from "./world_model.js"
export { getActionState, getActionStateContext } from "./action_schema.js"
export { setMediaKeyExecutor } from "./media.js"
export { setTodoSession, setClarifyCallback, setMissionContext, setAgentToolContext, setOperatorToolContext, setTeachBroadcaster, setCardFlowBroadcaster, initMCPServers }
export { setApprovalCallback } from "./approval.js"
export { loadDynamicTools } from "./dynamic_tools.js"
export { loadCustomCapabilities } from "./introspect.js"

const skillToolDefinitions: ToolDefinition[] = [
  { name: "skill_view", description: "Load a saved skill (reusable procedure) by name or tag. Check the skills index in the system prompt first.", parameters: { type: "object", properties: { name: { type: "string", description: "Skill name or tag to load" } }, required: ["name"] } },
  { name: "skill_save", description: "Save a reusable procedure as a skill with tags and {{VARIABLE}} placeholders.", parameters: { type: "object", properties: { name: { type: "string" }, description: { type: "string" }, content: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["name", "description", "content"] } },
  { name: "skill_list", description: "List all saved skills with names, descriptions, tags, and usage stats.", parameters: { type: "object", properties: {}, required: [] } },
  { name: "skill_search", description: "Full-text search through skill names, descriptions, tags, and content body.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "skill_edit", description: "Update an existing skill content, description, or tags.", parameters: { type: "object", properties: { name: { type: "string" }, content: { type: "string" }, description: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["name"] } },
  { name: "skill_run", description: "Load a parameterized skill and substitute {{VARIABLE}} placeholders.", parameters: { type: "object", properties: { name: { type: "string" }, params: { type: "object", additionalProperties: { type: "string" } } }, required: ["name"] } },
]

async function executeSkillTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (name === "skill_view") { const c = viewSkill(input["name"] as string); return c ? { success: true, data: { content: c } } : { success: false, error: "No skill found matching \"" + input["name"] + "\"" } }
  if (name === "skill_save") { const tags = Array.isArray(input["tags"]) ? input["tags"] as string[] : []; saveSkill(input["name"] as string, input["description"] as string, input["content"] as string, tags); return { success: true, data: { saved: input["name"], tags } } }
  if (name === "skill_list") { const skills = listSkills(); return { success: true, data: { skills: skills.map((s) => ({ name: s.name, description: s.description, tags: s.tags, useCount: s.useCount, lastUsed: s.lastUsed ?? "never" })), total: skills.length } } }
  if (name === "skill_search") { const results = searchSkills(input["query"] as string); return results.length === 0 ? { success: true, data: { results: [], message: "No skills matched" } } : { success: true, data: { results: results.map((s) => ({ name: s.name, description: s.description, tags: s.tags, useCount: s.useCount })) } } }
  if (name === "skill_edit") { const patch: Parameters<typeof editSkill>[1] = {}; if (input["content"]) patch.content = input["content"] as string; if (input["description"]) patch.description = input["description"] as string; if (Array.isArray(input["tags"])) patch.tags = input["tags"] as string[]; if (Object.keys(patch).length === 0) return { success: false, error: "Provide at least one of: content, description, tags" }; const ok = editSkill(input["name"] as string, patch); return ok ? { success: true, data: { edited: input["name"], fields: Object.keys(patch) } } : { success: false, error: "No skill found matching \"" + input["name"] + "\"" } }
  if (name === "skill_run") { const params = (input["params"] as Record<string, string> | undefined) ?? {}; const result = runSkill(input["name"] as string, params); if (!result) return { success: false, error: "No skill found matching \"" + input["name"] + "\"" }; const unfilled = [...result.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]); return { success: true, data: { content: result, ...(unfilled.length > 0 ? { unfilled_params: unfilled } : {}) } } }
  return { success: false, error: "Unknown skill tool: " + name }
}

const undoToolDefinitions: ToolDefinition[] = [
  { name: "undo", description: "Undo the last file write or delete performed by the agent.", parameters: { type: "object", properties: { audit_id: { type: "string" } }, required: [] } },
]

async function executeUndoTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> { return executeUndo(input["audit_id"] as string | undefined) }

export { pushUndo, peekUndo }

export const allToolDefinitions: ToolDefinition[] = [
  ...systemToolDefinitions, ...osToolDefinitions, ...webToolDefinitions,
  ...memoryToolDefinitions, ...profileToolDefinitions, ...skillToolDefinitions, ...agentToolDefinitions, ...teachToolDefinitions, ...cardFlowToolDefinitions,
  ...undoToolDefinitions, ...screenToolDefinitions, ...automationToolDefinitions, ...capabilityToolDefinitions,
  ...clipboardToolDefinitions, ...watchToolDefinitions, ...calendarToolDefinitions,
  ...emailToolDefinitions, ...mediaToolDefinitions, ...worldModelToolDefinitions,
  ...creativeToolDefinitions, ...cronToolDefinitions, ...todoToolDefinitions,
  ...clarifyToolDefinitions, ...patchToolDefinitions, ...webSearchToolDefinitions,
  ...moaToolDefinitions, ...executeCodeToolDefinitions, ...mediaGenToolDefinitions,
  ...sendMessageToolDefinitions, ...mcpToolDefinitions,
  ...browseCliToolDefinitions,
  ...processToolDefinitions, ...visionAnalyzeToolDefinitions,
  ...documentToolDefinitions,
  ...stagingToolDefinitions,
  ...missionToolDefinitions,
  ...operatorToolDefinitions,
  ...lifeToolDefinitions,
  ...selfControlToolDefinitions, ...introspectToolDefinitions, ...dynamicToolsToolDefinitions,
  ...codingToolDefinitions,
]

const CORE_TOOL_NAMES = [
  "clarify",
  "capability_list", "capability_use",
  "screenshot", "screen_grid", "grid_region", "inspect_grid_cell", "find_element", "find_grid_cell", "move_grid_cell", "scroll_grid_cell", "click_grid_cell", "type_into_grid_cell", "click_element", "type_into_element",
  "app_launch_verified", "app_focus_by_name_verified", "window_focus_verified",
  "app_launch", "app_focus_by_name",
  "mouse_click", "mouse_move", "scroll", "keyboard_type", "keyboard_key",
  "clipboard_read", "clipboard_write",
  "stage_artifact", "list_staged_artifacts", "update_staged_artifact",
  "skill_search", "skill_view", "skill_run",
  "memory_query", "memory_store", "profile",
  "todo", "mission", "operator_start", "operator_status", "operator_list", "operator_checkpoint", "agent_spawn", "agent_status", "agent_list", "agent_collect", "undo", "teach_lesson", "card_flow",
]

const MINIMAL_CORE_TOOL_NAMES = [
  "clarify",
  "capability_list", "capability_use",
  "screenshot", "screen_grid", "grid_region", "inspect_grid_cell", "find_element", "find_grid_cell",
  "app_launch_verified", "app_focus_by_name_verified", "window_focus_verified",
  "app_launch", "app_focus_by_name",
  "stage_artifact", "skill_search", "skill_view", "memory_query", "todo", "mission", "operator_start", "operator_status", "operator_checkpoint", "undo",
]

const DOMAIN_TOOL_NAMES: Array<{ test: RegExp; names: string[] }> = [
  {
    test: /\b(camera|webcam|look through|see through|look at me|see me|sensor|sensors|capability|capabilities|use .* app|app feature|app's feature|apps feature)\b/i,
    names: ["capability_list", "capability_use", "screenshot", "app_launch", "app_launch_verified", "computer_use", "vision_analyze"],
  },
  {
    test: /\b(code|repo|bug|build|test|typescript|python|git|commit|diff|diagnostic|file|folder|directory|project|npm|package|docker|deploy|aws|terraform)\b/i,
    names: [
      "read_file", "write_file", "edit_file", "delete_file", "move_file", "copy_file", "list_dir", "search_files", "patch",
      "run_shell", "open_in_editor", "git", "run_tests", "code_search", "apply_diff", "get_diagnostics", "create_project",
      "execute_code", "agent_spawn", "agent_batch", "agent_status", "agent_collect", "delegate_task", "check_delegate",
    ],
  },
  {
    test: /\b(web|browser|site|url|link|search|google|page|form|download|scrape|internet|online)\b/i,
    names: ["open_url", "web_search", "browser_use", "browser_use_health", "browse_cli", "operator_start", "browser_navigate", "browser_extract", "browser_screenshot", "browser_url"],
  },
  {
    test: /\b(browse\.sh|browse cli|browser skill|browser skills|selector|xhr|network trace|console trace|browserbase|cloud browser|captcha|residential proxy)\b/i,
    names: ["browse_cli", "browser_use", "browser_use_health", "web_search", "browser_screenshot", "browser_url"],
  },
  {
    test: /\b(email|gmail|inbox|reply|send|draft|message|dm|slack|discord|whatsapp|cold email|cold outbound|outbound|prospect|lead list|sales email|sequence|investor update|intro request|candidate outreach|recruiting outreach)\b/i,
    names: ["email_read", "email_send", "send_message", "stage_artifact", "web_search", "browser_navigate", "browser_extract", "todo", "life_conversation_preview", "life_action_item_create"],
  },
  {
    test: /\b(calendar|meeting|schedule|appointment|remind|reminder|deadline|birthday|anniversary|follow up|follow-up|check in|check-in|errand|paperwork|open loop|bill|subscription|doctor|dentist|health appointment|chore|maintenance)\b/i,
    names: ["calendar_read", "calendar_create_event", "todo", "cronjob", "life_action_item_create", "life_action_item_list", "life_followup_question"],
  },
  {
    test: /\b(music|spotify|song|volume|play|pause|track|queue|audio)\b/i,
    names: ["media_current_track", "media_play_pause", "media_next", "media_prev", "media_search_play", "media_volume", "media_queue", "set_volume", "get_volume", "text_to_speech"],
  },
  {
    test: /\b(resolve|premiere|photoshop|after effects|clip|timeline|export|grade|color|video|image|generate image)\b/i,
    names: ["resolve_run", "resolve_grade", "resolve_info", "resolve_export", "premiere_run", "aftereffects_run", "photoshop_run", "vision_analyze", "video_analyze", "image_generate"],
  },
  {
    test: /\b(teach|learn|lesson|tutorial|explain interactively|walk me through|step by step|interactive|card|decision|checklist|confirm|summary card|choose|pick one)\b/i,
    names: ["card_flow", "teach_lesson", "profile", "web_search", "memory_query"],
  },
  {
    test: /\b(memory|remember|recall|preference|profile|persona|person|use case|use-case|role|audience|startup|founder|company|gtm|go-to-market|fundraising|investor|customer discovery|interview guide|sales call|demo call|launch|product hunt|icp|positioning|sales motion|pipeline|prospecting|lead list|hiring|recruiting|job description|candidate|weekly review|decision log|runway|traction|deck|diligence|personal|life admin|relationship|family|friend|partner|wellbeing|overwhelm|habit|routine|learning|study plan|writing voice|personal writing|trip plan|travel plan|event plan|paperwork|errand|focus mode|focus session|deep work|distraction|block distractions|blocklist|allowlist|late night|late-night|brightness|night light|laptop lighting|screen comfort|eye strain|break reminder|recovery nudge|shutdown plan|meeting notes|meeting companion|action items|finance admin|bills|subscription|tax prep|receipts|health appointment|doctor visit|symptom log|career|resume|interview prep|job search|digital declutter|downloads folder|desktop cleanup|tab cleanup|home routine|chores|grocery list|meal plan|maintenance|fact|who am i|what did i|rewind|conversation|goal|routine)\b/i,
    names: [
      "memory_list", "memory_delete", "profile", "session_search", "world_query", "world_remember",
      "life_rewind_search", "life_daily_recap", "life_conversation_capture", "life_conversation_list",
      "life_goal_create", "life_goal_list", "life_goal_update", "life_goal_extract_progress",
    ],
  },
  {
    test: /\b(process|kill|wifi|desktop|power|system|settings|capability|introspect|silence|snooze|listen|brightness|night light|focus mode|notification|notifications|block app|block site|close app|shutdown)\b/i,
    names: ["system_info", "get_wifi", "get_installed_apps", "list_processes", "kill_process", "power", "set_silence", "snooze", "set_attention_filter", "passive_listen", "introspect", "set_capability", "process"],
  },
  {
    test: /\b(watch|monitor|cron|job|scheduled|every day|every hour|background|mission|long running|keep working|async)\b/i,
    names: ["mission", "operator_start", "operator_status", "operator_list", "operator_stop", "operator_resume", "operator_checkpoint", "agent_spawn", "agent_batch", "agent_status", "agent_list", "agent_stop", "agent_resume", "agent_collect", "cronjob", "watch_path", "unwatch_path", "watch_process", "delegate_task", "check_delegate"],
  },
  {
    test: /\b(end[- ]?to[- ]?end|operator|autonomous|do it for me|set up|setup|install|configure|deploy|wrangler|cloudflare|aws|gcp|google services|api key|oauth|login flow|production)\b/i,
    names: ["operator_start", "operator_status", "operator_list", "operator_stop", "operator_resume", "operator_checkpoint", "mission", "agent_spawn", "agent_batch", "browse_cli", "browser_use", "browser_use_health", "browser_use_setup", "run_shell", "run_tests", "get_diagnostics", "stage_artifact"],
  },
  {
    test: /\b(document|pdf|docx|xlsx|pptx|csv|report|letter|write|create document)\b/i,
    names: ["read_document", "create_document"],
  },
  {
    test: /\b(tool|adapter|mcp|dynamic|register|server|integration)\b/i,
    names: ["list_dynamic_tools", "register_tool", "remove_dynamic_tool", "mcp_list", "mcp_call"],
  },
]

function byName(names: string[]): ToolDefinition[] {
  const map = new Map(allToolDefinitions.map((tool) => [tool.name, tool]))
  return names.map((name) => map.get(name)).filter((tool): tool is ToolDefinition => Boolean(tool))
}

function toolMap(): Map<string, ToolDefinition> {
  return new Map(allToolDefinitions.map((tool) => [tool.name, tool]))
}

function addTools(selected: Map<string, ToolDefinition>, tools: ToolDefinition[], maxTools: number): void {
  for (const tool of tools) {
    if (selected.size >= maxTools) return
    selected.set(tool.name, tool)
  }
}

function deterministicToolNames(context: string): string[] {
  const names: string[] = []
  for (const group of DOMAIN_TOOL_NAMES) {
    if (group.test.test(context)) names.push(...group.names)
  }
  return names
}

function isBroadOrComplex(context: string): boolean {
  return /\b(anything|everything|all tools|full control|figure out|investigate|research|debug|build|implement|fix|deploy|plan|analyze|compare|audit|background|mission|long running|keep working)\b/i.test(context)
    || context.split(/\s+/).length > 22
}

function tokenize(text: string): Set<string> {
  return new Set(text.toLowerCase().replace(/[_-]/g, " ").replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((t) => t.length > 2))
}

function scoreToolForContext(tool: ToolDefinition, contextTokens: Set<string>): number {
  const hay = tokenize(`${tool.name} ${tool.description} ${Object.keys(tool.parameters.properties).join(" ")}`)
  let score = 0
  for (const token of contextTokens) {
    if (hay.has(token)) score += 3
    else if ([...hay].some((h) => h.includes(token) || token.includes(h))) score += 1
  }
  if (tool.name.includes("verified")) score += 1
  return score
}

export function selectToolDefinitions(context: string, maxTools = 96): ToolDefinition[] {
  const selected = new Map<string, ToolDefinition>()
  const add = (tools: ToolDefinition[]) => addTools(selected, tools, maxTools)

  add(byName(isBroadOrComplex(context) ? CORE_TOOL_NAMES : MINIMAL_CORE_TOOL_NAMES))
  const text = context.toLowerCase()
  add(byName(deterministicToolNames(text)))

  if (isBroadOrComplex(context)) {
    const tokens = tokenize(context)
    const scored = allToolDefinitions
      .filter((tool) => !selected.has(tool.name))
      .map((tool) => ({ tool, score: scoreToolForContext(tool, tokens) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((row) => row.tool)
    add(scored)
  }

  return [...selected.values()].slice(0, maxTools)
}

export function getToolCatalogMarkdown(maxDesc = 110): string {
  const lines = [
    "# Marrow Tool Catalog",
    "The following tools exist locally. Select only the tools needed for the current task.",
  ]
  for (const tool of allToolDefinitions) {
    const desc = tool.description.replace(/\s+/g, " ").slice(0, maxDesc)
    lines.push(`- ${tool.name}: ${desc}`)
  }
  return lines.join("\n")
}

function parseToolNamesFromText(text: string): string[] {
  const raw = text.trim().replace(/```json\n?/g, "").replace(/```\n?/g, "")
  try {
    const parsed = JSON.parse(raw) as { tools?: unknown }
    if (Array.isArray(parsed.tools)) return parsed.tools.map(String)
  } catch { }
  return [...raw.matchAll(/[a-z][a-z0-9_]+/g)].map((m) => m[0])
}

export async function selectToolDefinitionsForTask(
  context: string,
  model = config.defaultModel,
  maxTools = 96
): Promise<ToolDefinition[]> {
  const selected = new Map<string, ToolDefinition>()
  addTools(selected, selectToolDefinitions(context, maxTools), maxTools)

  const names = toolMap()
  const catalog = getToolCatalogMarkdown()
  const prompt = `You are Marrow's tool router. Choose the smallest useful toolbelt for this task.

Rules:
- Return strict JSON only: {"tools":["tool_name"],"reason":"short"}
- Choose tools from the catalog exactly by name.
- Include direct/native tools for simple computer actions.
- Include broad investigation/edit/verification tools for complex tasks.
- Do not include tools just because they exist.
- Keep the list lean: simple tasks 5-20 tools, complex tasks 25-80 tools.

Task:
${context.slice(0, 4000)}

${catalog}`

  try {
    const { getProvider } = await import("../providers/index.js")
    const provider = getProvider(model)
    let raw = ""
    const routerCall = (async () => {
      for await (const chunk of provider.chat(
        [{ role: "user", content: prompt }],
        { model, maxTokens: 700, temperature: 0 }
      )) {
        if (chunk.type === "text") raw += chunk.delta
      }
      return raw
    })()
    const timeout = new Promise<string>((resolve) => setTimeout(() => resolve(""), 2500))
    const routed = await Promise.race([routerCall, timeout])
    for (const name of parseToolNamesFromText(routed)) {
      const tool = names.get(name)
      if (tool) addTools(selected, [tool], maxTools)
    }
  } catch {
    // Deterministic selector is the reliable fallback.
  }

  return [...selected.values()].slice(0, maxTools)
}

// Expose total count to introspect tool, then load persisted dynamic tools
setIntrospectToolCount(allToolDefinitions.length)
loadDynamicTools().catch(console.error)

const TOOL_RISK: Record<string, RiskLevel> = {
  read_file: "low", edit_file: "medium", move_file: "medium", copy_file: "low",
  search_files: "low", open_in_editor: "low", notify: "low", system_info: "low",
  set_volume: "low", get_volume: "low", get_clipboard: "low", set_clipboard: "medium",
  open_url: "low", show_desktop_file: "low", get_wifi: "low", get_installed_apps: "low",
  list_processes: "low", kill_process: "high", power: "high", list_dir: "low",
  browser_use: "medium", browser_use_health: "low", browser_use_setup: "medium", browser_use_reset: "low",
  browse_cli: "medium", browser_navigate: "low", browser_extract: "low",
  browser_screenshot: "low", browser_url: "low",
  memory_query: "low", memory_list: "low", session_search: "low",
  profile: "medium",
  skill_view: "low", skill_list: "low", skill_search: "low", skill_run: "low",
  skill_save: "medium", skill_edit: "medium",
  agent_spawn: "medium", agent_batch: "medium", agent_status: "low", agent_list: "low",
  agent_stop: "low", agent_resume: "medium", agent_collect: "low",
  operator_start: "medium", operator_status: "low", operator_list: "low", operator_stop: "low", operator_resume: "medium",
  operator_checkpoint: "low",
  delegate_task: "medium", check_delegate: "low",
  screenshot: "low", find_element: "low", click_element: "medium", type_into_element: "medium", mouse_move: "low", scroll: "low",
  clipboard_read: "low", watch_path: "low", unwatch_path: "low", watch_process: "low",
  capability_list: "low", capability_use: "medium",
  app_focus_by_name: "low", world_query: "low", calendar_read: "low",
  app_launch_verified: "medium", app_focus_by_name_verified: "low", window_focus_verified: "low",
  email_read: "low", media_current_track: "low",
  write_file: "medium", run_shell: "medium", run_shell_streaming: "medium",
  keyboard_type: "medium", keyboard_key: "medium", mouse_click: "medium",
  memory_store: "medium", clipboard_write: "medium", app_launch: "medium",
  computer_use: "medium", world_remember: "medium", calendar_create_event: "medium",
  email_send: "medium", media_play_pause: "medium", media_next: "medium",
  media_prev: "medium", media_search_play: "medium", media_volume: "medium",
  media_queue: "medium",
  undo: "low",
  teach_lesson: "low",
  card_flow: "low",
  delete_file: "high", memory_delete: "high",
  resolve_run: "medium", resolve_grade: "medium", resolve_info: "low",
  resolve_export: "medium", premiere_run: "medium", aftereffects_run: "medium",
  photoshop_run: "medium",
  cronjob: "medium", todo: "low", clarify: "low", patch: "medium",
  web_search: "low", mixture_of_agents: "medium", execute_code: "medium",
  image_generate: "low", text_to_speech: "low", send_message: "medium",
  process: "medium", vision_analyze: "low", video_analyze: "low",
  set_silence: "low", snooze: "low", set_attention_filter: "low", passive_listen: "low",
  introspect: "low", set_capability: "medium",
  register_tool: "high", list_dynamic_tools: "low", remove_dynamic_tool: "medium",
  read_document: "low", create_document: "medium",
  life_rewind_search: "low", life_daily_recap: "low",
  life_conversation_preview: "low", life_conversation_capture: "medium", life_conversation_list: "low", life_followup_question: "low",
  life_action_item_create: "low", life_action_item_list: "low", life_action_item_update: "low",
  life_goal_create: "low", life_goal_list: "low", life_goal_update: "low", life_goal_extract_progress: "low",
  git: "medium", run_tests: "low", code_search: "low",
  apply_diff: "medium", get_diagnostics: "low", create_project: "medium",
  stage_artifact: "low", list_staged_artifacts: "low", update_staged_artifact: "medium",
  mission: "medium",
}

const ROUTERS: Record<string, (name: string, input: Record<string, unknown>) => Promise<ToolResult>> = {}

for (const def of osToolDefinitions)          ROUTERS[def.name] = executeOsTool
for (const def of webToolDefinitions)         ROUTERS[def.name] = executeWebTool
for (const def of browseCliToolDefinitions)   ROUTERS[def.name] = executeBrowseCliTool
for (const def of memoryToolDefinitions)      ROUTERS[def.name] = executeMemoryTool
for (const def of profileToolDefinitions)     ROUTERS[def.name] = executeProfileTool
for (const def of skillToolDefinitions)       ROUTERS[def.name] = executeSkillTool
for (const def of agentToolDefinitions)       ROUTERS[def.name] = executeAgentTool
for (const def of undoToolDefinitions)        ROUTERS[def.name] = executeUndoTool
for (const def of screenToolDefinitions)      ROUTERS[def.name] = executeScreenTool
for (const def of automationToolDefinitions)  ROUTERS[def.name] = executeAutomationTool
for (const def of capabilityToolDefinitions)  ROUTERS[def.name] = executeCapabilityTool
for (const def of clipboardToolDefinitions)   ROUTERS[def.name] = executeClipboardTool
for (const def of watchToolDefinitions)       ROUTERS[def.name] = executeWatchTool
for (const def of calendarToolDefinitions)    ROUTERS[def.name] = executeCalendarTool
for (const def of emailToolDefinitions)       ROUTERS[def.name] = executeEmailTool
for (const def of mediaToolDefinitions)       ROUTERS[def.name] = executeMediaTool
for (const def of worldModelToolDefinitions)  ROUTERS[def.name] = executeWorldModelTool
for (const def of systemToolDefinitions)      ROUTERS[def.name] = executeSystemTool
for (const def of creativeToolDefinitions)    ROUTERS[def.name] = executeCreativeTool
for (const def of cronToolDefinitions)        ROUTERS[def.name] = executeCronTool
for (const def of todoToolDefinitions)        ROUTERS[def.name] = executeTodoTool
for (const def of clarifyToolDefinitions)     ROUTERS[def.name] = executeClarifyTool
for (const def of patchToolDefinitions)       ROUTERS[def.name] = executePatchTool
for (const def of webSearchToolDefinitions)   ROUTERS[def.name] = executeWebSearchTool
for (const def of moaToolDefinitions)         ROUTERS[def.name] = executeMOATool
for (const def of executeCodeToolDefinitions) ROUTERS[def.name] = executeCodeTool
for (const def of mediaGenToolDefinitions)    ROUTERS[def.name] = executeMediaGenTool
for (const def of sendMessageToolDefinitions)    ROUTERS[def.name] = executeSendMessageTool
for (const def of mcpToolDefinitions)            ROUTERS[def.name] = executeMCPTool
for (const def of processToolDefinitions)        ROUTERS[def.name] = executeProcessTool
for (const def of visionAnalyzeToolDefinitions)  ROUTERS[def.name] = executeVisionAnalyzeTool
for (const def of documentToolDefinitions)        ROUTERS[def.name] = executeDocumentTool
for (const def of stagingToolDefinitions)         ROUTERS[def.name] = executeStagingTool
for (const def of missionToolDefinitions)         ROUTERS[def.name] = executeMissionTool
for (const def of operatorToolDefinitions)        ROUTERS[def.name] = executeOperatorTool
for (const def of lifeToolDefinitions)            ROUTERS[def.name] = executeLifeTool
for (const def of selfControlToolDefinitions)    ROUTERS[def.name] = executeSelfControlTool
for (const def of introspectToolDefinitions)     ROUTERS[def.name] = executeIntrospectTool
for (const def of dynamicToolsToolDefinitions)   ROUTERS[def.name] = executeDynamicToolsTool
for (const def of codingToolDefinitions)          ROUTERS[def.name] = executeCodingTool
for (const def of teachToolDefinitions)           ROUTERS[def.name] = executeTeachTool
for (const def of cardFlowToolDefinitions)        ROUTERS[def.name] = executeCardFlowTool

export function getToolRisk(name: string): RiskLevel { return TOOL_RISK[name] ?? "medium" }
export async function executeTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const startedAt = Date.now()
  const risk = getToolRisk(name)
  const router = ROUTERS[name]
  if (router) {
    const result = await router(name, input)
    return wrapToolResult({ toolName: name, toolInput: input, risk, result, startedAt })
  }
  // Fall through to dynamic tools (registered at runtime)
  if (isDynamicTool(name)) {
    const result = await executeDynamic(name, input)
    return wrapToolResult({ toolName: name, toolInput: input, risk, result, startedAt })
  }
  return wrapToolResult({
    toolName: name,
    toolInput: input,
    risk,
    result: { success: false, error: "Unknown tool: " + name },
    startedAt,
  })
}

for (const def of allToolDefinitions) {
  const risk = getToolRisk(def.name)
  upsertActionContract(getActionContract(def.name, risk))
}

function inferPreconditions(name: string): string[] {
  if (name.includes("email")) return ["Email credentials are configured.", "User intent is clear."]
  if (name.includes("calendar")) return ["Calendar credentials are configured.", "Date/time details are unambiguous."]
  if (name.includes("browser")) return ["Network is available for web actions."]
  if (name.includes("resolve") || name.includes("premiere") || name.includes("photoshop")) return ["Target creative app is open with the intended project active."]
  if (["write_file", "edit_file", "patch", "apply_diff"].includes(name)) return ["Target path is known.", "Current file contents have been inspected."]
  if (name === "stage_artifact") return ["Artifact content is ready for user review."]
  return []
}

function inferSideEffects(name: string): string[] {
  if (["read_file", "list_dir", "code_search", "memory_query", "skill_view", "skill_search"].includes(name)) return []
  if (name.includes("send") || name === "email_send") return ["External communication may be sent."]
  if (name.includes("delete") || name === "memory_delete") return ["Data may be deleted."]
  if (["write_file", "edit_file", "patch", "apply_diff", "create_document"].includes(name)) return ["Local files may change."]
  if (name === "stage_artifact") return ["A local review artifact may be created under ~/.marrow/staged."]
  if (["mouse_click", "keyboard_type", "computer_use", "browser_use"].includes(name)) return ["UI state may change."]
  if (name.includes("calendar_create")) return ["Calendar may be modified."]
  return ["Local or app state may change."]
}

function inferRequiresNetwork(name: string): boolean {
  return /\b(browser|web_search|email|calendar|send_message|mcp|image_generate)\b/.test(name)
}

function inferExternalParty(name: string): boolean {
  return /\b(email_send|send_message|calendar_create_event|browser_use|browser_navigate)\b/.test(name)
}

function inferUndoStrategy(name: string, risk: RiskLevel): string {
  if (name === "stage_artifact") return "Dismiss or delete the staged artifact."
  if (["write_file", "edit_file", "delete_file", "patch"].includes(name)) return "Use audit undo payload when available."
  if (risk === "high") return "Stage first; require explicit approval; document manual rollback."
  return "Verify state and reverse with the corresponding tool when possible."
}

function inferVerificationStrategy(name: string): string {
  if (["run_tests", "get_diagnostics"].includes(name)) return "Check command result and diagnostics output."
  if (["write_file", "edit_file", "patch", "apply_diff"].includes(name)) return "Read the changed file and run relevant diagnostics/tests."
  if (name.includes("email")) return "Confirm draft/send result and recipients."
  if (name.includes("calendar")) return "Read calendar event back after creation."
  if (name.includes("resolve") || name.includes("premiere")) return "Capture before/after project or timeline evidence."
  if (name === "stage_artifact") return "Read staged artifact path and confirm it contains reviewable content."
  return "Inspect returned ToolResult success/data/error."
}
