// Context signal types — shells emit these, brain's context buffer consumes them.
// Both sides import this to stay in sync.

export const SIGNAL_TYPES = [
  "app_focus",       // focused app name changed
  "window_title",    // active window title changed
  "selected_text",   // user selected text in any app
  "clipboard",       // clipboard contents changed
  "active_url",      // browser URL bar changed
  "terminal_output", // terminal produced output
  "file_opened",     // user opened a file
  "screen_frame",    // periodic screen frame (base64 PNG, low FPS)
  "user_idle",       // user went idle (no input for N seconds)
  "user_active",     // user became active again
] as const

export type SignalType = typeof SIGNAL_TYPES[number]
