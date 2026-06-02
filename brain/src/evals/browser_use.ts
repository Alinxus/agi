import { webToolDefinitions, executeWebTool } from "../tools/web.js"
import { getToolCatalogMarkdown, selectToolDefinitions } from "../tools/index.js"

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error("FAIL:", msg)
    process.exitCode = 1
  } else {
    console.log("PASS:", msg)
  }
}

const names = new Set(webToolDefinitions.map((tool) => tool.name))
for (const name of ["browser_use", "browser_state", "web_research", "browser_use_health", "browser_use_setup", "browser_use_reset", "browser_screenshot", "browser_url"]) {
  assert(names.has(name), `web tool exists: ${name}`)
}

const browserUse = webToolDefinitions.find((tool) => tool.name === "browser_use")
assert(Boolean(browserUse?.parameters.properties["url"]), "browser_use accepts a direct url")
assert(Boolean(browserUse?.parameters.properties["approval_boundary"]), "browser_use accepts an approval boundary")
assert(Boolean(webToolDefinitions.find((tool) => tool.name === "web_research")?.description.includes("search -> open -> extract -> compare")), "web_research advertises the research pipeline")

const siteTools = new Set(selectToolDefinitions("go to https://example.com and fill the website form for me").map((tool) => tool.name))
assert(siteTools.has("browser_use"), "selector includes browser_use for website operation")
assert(siteTools.has("browser_state"), "selector includes browser_state for website operation")
assert(siteTools.has("browser_use_health"), "selector includes browser_use_health for website operation")

const setupTools = new Set(selectToolDefinitions("browser-use is broken set up the browser operator runtime").map((tool) => tool.name))
assert(setupTools.has("browser_use_setup"), "selector includes browser_use_setup for setup requests")

const catalog = getToolCatalogMarkdown()
assert(catalog.includes("browser_use_setup"), "tool catalog advertises browser_use_setup")

const health = await executeWebTool("browser_use_health", {})
assert(health.success === true, "browser_use_health returns diagnostics without throwing")
const data = health.data as Record<string, unknown>
assert(typeof data["python"] === "string", "browser_use_health reports python path")
assert(typeof data["packageReady"] === "boolean", "browser_use_health reports package readiness")

const state = await executeWebTool("browser_state", {})
assert(state.success === true, "browser_state returns without starting sidecar")
const stateData = state.data as Record<string, unknown>
assert(Array.isArray(stateData["extractedFacts"]), "browser_state reports extracted facts array")
assert(typeof stateData["pendingAuth"] === "boolean", "browser_state reports pending auth boundary")

if (!process.exitCode) console.log("Browser-use eval passed.")
