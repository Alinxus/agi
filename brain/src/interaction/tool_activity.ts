export function describeToolActivity(name: string, input: Record<string, unknown>): string {
  const text = (v: unknown, fallback = "") => String(v ?? fallback).trim()
  const path = text(input["path"] ?? input["file"] ?? input["cwd"])
  const command = text(input["command"] ?? input["cmd"])
  const appName = text(input["appName"] ?? input["name"])
  const url = text(input["url"])

  switch (name) {
    case "app_launch":
    case "app_launch_verified":
      return appName ? `Opening ${appName}` : "Opening an app"
    case "app_focus_by_name":
    case "app_focus_by_name_verified":
      return appName ? `Switching to ${appName}` : "Switching apps"
    case "window_focus_verified":
      return text(input["title"]) ? `Switching to ${text(input["title"])}` : "Switching windows"
    case "open_url":
      return url ? "Opening a web page" : "Opening the browser"
    case "screenshot":
      return "Looking at the screen"
    case "find_element":
      return "Finding the right thing to click"
    case "click_element":
      return "Clicking the described control"
    case "type_into_element":
      return "Typing into the described field"
    case "mouse_click":
      return "Clicking the selected spot"
    case "mouse_move":
      return "Moving the pointer"
    case "keyboard_type":
      return "Typing into the current app"
    case "keyboard_key":
      return "Pressing a keyboard shortcut"
    case "scroll":
      return "Scrolling the current view"
    case "computer_use":
      return "Working through the screen step by step"
    case "browser_use":
      return "Using the browser to complete the task"
    case "browser_use_health":
      return "Checking the browser operator"
    case "browser_use_setup":
      return "Installing the browser operator runtime"
    case "browser_use_reset":
      return "Resetting the browser session"
    case "browser_navigate":
      return "Reading a web page"
    case "web_search":
      return "Searching the web"
    case "read_file":
      return path ? `Reading ${shortenPath(path)}` : "Reading a file"
    case "write_file":
    case "edit_file":
    case "patch":
    case "apply_diff":
      return path ? `Updating ${shortenPath(path)}` : "Updating a local file"
    case "delete_file":
      return path ? `Preparing to delete ${shortenPath(path)}` : "Preparing a delete action"
    case "list_dir":
      return path ? `Checking ${shortenPath(path)}` : "Checking a folder"
    case "search_files":
    case "code_search":
      return "Searching the project files"
    case "get_diagnostics":
      return "Checking for code errors"
    case "run_tests":
      return "Running the test/check suite"
    case "run_shell":
    case "run_shell_streaming":
      return command ? `Running a local check: ${summarizeCommand(command)}` : "Running a local command"
    case "git":
      return `Checking version control${input["action"] ? `: ${input["action"]}` : ""}`
    case "stage_artifact":
      return "Preparing something for your review"
    case "email_read":
      return "Reading email"
    case "email_send":
      return "Preparing an email action"
    case "calendar_read":
      return "Checking your calendar"
    case "calendar_create_event":
      return "Preparing a calendar event"
    case "memory_query":
    case "memory_list":
    case "session_search":
      return "Checking memory"
    case "memory_store":
      return "Saving something to memory"
    case "skill_search":
    case "skill_view":
    case "skill_run":
      return "Checking the skill library"
    case "skill_save":
    case "skill_edit":
      return "Improving a reusable skill"
    case "mission":
      return `Managing a background mission${input["action"] ? `: ${input["action"]}` : ""}`
    case "teach_lesson":
      return input["topic"] ? `Opening interactive lesson: ${String(input["topic"]).slice(0, 50)}` : "Launching teaching overlay"
    case "card_flow":
      return input["topic"] ? `Surfacing card: ${String(input["topic"]).slice(0, 50)}` : "Launching interactive card"
    default:
      return humanizeToolName(name)
  }
}

function shortenPath(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean)
  return parts.slice(-2).join("/") || path
}

function summarizeCommand(command: string): string {
  const c = command.replace(/\s+/g, " ").trim()
  if (/\bnpm\s+run\s+check\b/.test(c)) return "checking the app for code errors"
  if (/\bnpm\s+(?:run\s+)?test\b/.test(c)) return "running tests"
  if (/\bnpm\s+run\s+build\b/.test(c)) return "building the app"
  if (/\btsc\b/.test(c)) return "checking TypeScript"
  if (/\bdotnet\s+build\b/.test(c)) return "building the Windows app"
  if (/\bgit\s+status\b/.test(c)) return "checking changed files"
  if (/\brg\b|\bgrep\b/.test(c)) return "searching files"
  return c.length > 70 ? `${c.slice(0, 67)}...` : c
}

function humanizeToolName(name: string): string {
  return name
    .replace(/_/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase())
}
