import { browseCliToolDefinitions } from "../tools/browse_cli.js"
import { getToolCatalogMarkdown, selectToolDefinitions } from "../tools/index.js"

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error("FAIL:", msg)
    process.exitCode = 1
  } else {
    console.log("PASS:", msg)
  }
}

assert(browseCliToolDefinitions.some((tool) => tool.name === "browse_cli"), "browse_cli tool definition exists")

const webTools = new Set(selectToolDefinitions("use browse.sh browser skills to automate github and inspect network traces").map((tool) => tool.name))
assert(webTools.has("browse_cli"), "selector includes browse_cli for browse.sh/browser skill tasks")

const authTools = new Set(selectToolDefinitions("debug a browser login flow with console and network trace").map((tool) => tool.name))
assert(authTools.has("browse_cli") || authTools.has("browser_use"), "selector includes browser automation for login/debug flow")

const catalog = getToolCatalogMarkdown()
assert(catalog.includes("browse_cli"), "tool catalog advertises browse_cli")

if (!process.exitCode) console.log("Browse CLI eval passed.")
