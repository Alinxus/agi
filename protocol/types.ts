// Marrow shared protocol — imported by brain and all shells
// Lock this. Everything iterates independently around it.

export type EventType =
  | "user_message"
  | "assistant_chunk"
  | "assistant_done"
  | "tool_start"
  | "tool_done"
  | "proactive_surface"
  | "presence_update"
  | "action_result"
  | "context_update"
  | "task_status"
  | "status"
  | "error"
  | "audio_chunk"
  | "audio_done"
  | "tts_chunk"
  | "tts_done"
  | "screenshot_request"
  | "screenshot_response"
  | "automation_action"
  | "automation_result"
  | "clipboard_update"
  | "wake_word_detected"
  | "voice_input_state"
  | "stop_generation"
  | "session_resume"
  | "steer"
  | "clarify_question"
  | "clarify_answer"
  | "approval_request"
  | "approval_response"
  | "teach_start"
  | "teach_response"
  | "card_flow_start"
  | "card_flow_response"
  | "pointer_target"

export interface MarrowEvent {
  type: EventType
  payload: Record<string, unknown>
  timestamp: number
  id: string
}

export type ActionType =
  | "open_file"
  | "run_shell"
  | "browser_navigate"
  | "browser_click"
  | "browser_type"
  | "browser_extract"
  | "read_file"
  | "write_file"
  | "delete_file"
  | "list_dir"
  | "clipboard_read"
  | "clipboard_write"
  | "screenshot"
  | "computer_use"
  | "mouse_click"
  | "mouse_move"
  | "keyboard_type"
  | "keyboard_key"
  | "app_launch"
  | "app_focus"
  | "notify"
  | "memory_store"
  | "memory_query"
  | "memory_delete"
  | "watch_path"
  | "unwatch_path"

export type RiskLevel = "low" | "medium" | "high"

export interface MarrowAction {
  type: ActionType
  params: Record<string, unknown>
  requiresConfirmation: boolean
  risk: RiskLevel
}

export interface ToolResult {
  success: boolean
  data?: unknown
  error?: string
  undoPayload?: UndoPayload
  action?: ActionResultEnvelope
}

export interface ActionResultEnvelope {
  toolName: string
  inputHash: string
  risk: RiskLevel
  tier: string
  preconditions: string[]
  sideEffects: string[]
  effects: string[]
  undoStrategy: string
  verificationStrategy: string
  verification: {
    status: "verified" | "needs_verification" | "failed"
    evidence: string[]
    next: string
  }
  sharedState: Record<string, unknown>
  startedAt: number
  completedAt: number
  durationMs: number
}

export interface UndoPayload {
  type: "file_write" | "file_delete" | "clipboard"
  data: unknown
}

export type MessageContentPart =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mediaType: "image/png" | "image/jpeg" | "image/webp" }

export interface Message {
  role: "user" | "assistant" | "system"
  content: string | MessageContentPart[]
}

export interface ChatOptions {
  model: string
  temperature?: number
  maxTokens?: number
  systemPrompt?: string
  tools?: ToolDefinition[]
  thinking?: boolean | { budget?: number }  // extended thinking (Anthropic claude-3-7+ only)
}

export interface ToolDefinition {
  name: string
  description: string
  parameters: {
    type: "object"
    properties: Record<string, ToolParameter>
    required: string[]
  }
}

export interface ToolParameter {
  type: "string" | "number" | "boolean" | "array" | "object"
  description?: string
  enum?: string[]
  items?: { type: string }
  additionalProperties?: { type: string }
  properties?: Record<string, ToolParameter>
}

// Audio
export interface AudioChunkPayload {
  data: string
  final: boolean
}

export interface TranscriptionPayload {
  text: string
  language: string
  confidence: number
}

export interface TTSChunkPayload {
  data: string
  format: "wav" | "pcm"
  final: boolean
}

// Screen
export interface ScreenshotRequestPayload {
  requestId: string
  quality?: "low" | "high"
  withGrid?: boolean
  gridColumns?: number
  gridRows?: number
  includeOcr?: boolean
  maxDimension?: number
}

export interface ScreenshotResponsePayload {
  requestId: string
  data: string // base64 PNG
  width: number
  height: number
  ocrText?: string
  gridAnnotated?: boolean
}

// Automation — brain sends, shell executes
export type AutomationActionType =
  | "mouse_move"
  | "mouse_click"
  | "mouse_scroll"
  | "scroll"
  | "keyboard_type"
  | "keyboard_key"
  | "app_launch"
  | "app_launch_verified"
  | "app_focus_by_name"
  | "app_focus_by_name_verified"
  | "window_focus_by_title"
  | "window_focus_by_title_verified"
  | "clipboard_read"
  | "clipboard_write"

export interface AutomationActionPayload {
  actionId: string
  type: AutomationActionType
  x?: number
  y?: number
  button?: "left" | "right" | "middle"
  clickCount?: number
  durationMs?: number
  text?: string
  key?: string
  appName?: string
  appPath?: string
  title?: string
  waitMs?: number
  scrollAmount?: number
  direction?: string
  amount?: number
}

export interface AutomationResultPayload {
  actionId: string
  success: boolean
  error?: string
}

// Audit log entry
export interface AuditEntry {
  id: string
  timestamp: number
  sessionId: string
  toolName: string
  input: Record<string, unknown>
  result: ToolResult
  risk: RiskLevel
  undoAvailable: boolean
}
