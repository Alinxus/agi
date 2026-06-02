// Run with: npm run eval:quick-actions

import { isScreenCoachRequest, parseQuickAction } from "../interaction/quick_actions.js"

function assert(ok: boolean, name: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`)
  if (!ok) process.exitCode = 1
}

assert(parseQuickAction("open chrome")?.toolName === "app_launch_verified", "open app fast path")
assert(parseQuickAction("switch to vs code")?.input["appName"] === "Visual Studio Code", "focus app alias")
assert(parseQuickAction("open example.com")?.input["url"] === "https://example.com", "open url normalization")
assert(parseQuickAction("volume 37")?.input["level"] === 37, "volume command")
assert(parseQuickAction("battery status")?.toolName === "system_info", "battery/system status command")
assert(parseQuickAction("wifi status")?.toolName === "get_wifi", "wifi status command")
assert(parseQuickAction("list processes for chrome")?.input["filter"] === "chrome", "process list filter command")
assert(parseQuickAction("show installed apps for chrome")?.toolName === "get_installed_apps", "installed apps command")
assert(parseQuickAction("next track")?.toolName === "media_next", "media next command")
assert(parseQuickAction("copy hello world to clipboard")?.toolName === "set_clipboard", "clipboard write command")
assert(parseQuickAction("read clipboard")?.toolName === "get_clipboard", "clipboard read command")
assert(parseQuickAction("be quiet for 2 minutes")?.input["duration_sec"] === 120, "voice silence command")
assert(parseQuickAction("talk again")?.input["duration_sec"] === 0, "voice unsilence command")
assert(parseQuickAction("snooze for 5 minutes")?.input["duration_sec"] === 300, "proactivity snooze command")
assert(parseQuickAction("only respond to marrow")?.input["mode"] === "directed", "attention filter command")
assert(parseQuickAction("open downloads folder")?.toolName === "show_desktop_file", "known folder command")
assert(parseQuickAction("lock laptop")?.input["action"] === "lock", "lock laptop command")
assert(parseQuickAction("delete files") === null, "dangerous text is not quick action")
assert(isScreenCoachRequest("what do I click?"), "screen coach click request")
assert(isScreenCoachRequest("explain this screen"), "screen coach explain request")
