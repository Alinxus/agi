// Web and browser tools.
//
// browser_use(task) - full LLM-driven browser agent through agi/browser_sidecar.py.
//   Automatically injects browse.sh skill context when a matching site skill exists,
//   giving browser-use insider knowledge about the site's internal APIs and gotchas.
// browser_navigate  - fast fetch-based page retrieval for simple public pages.
// browser_extract   - filter text from the last fetched page.

import { spawn } from "child_process"
import { existsSync, mkdirSync } from "fs"
import { dirname, join } from "path"
import { fileURLToPath } from "url"
import { homedir } from "os"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { getBrowseShContext } from "./browse_sh.js"
import { executeWebSearchTool } from "./web_search.js"
import "../config.js"

const SIDECAR_PORT = Number(process.env.BROWSER_USE_SIDECAR_PORT ?? 7701)
const SIDECAR_BASE = `http://127.0.0.1:${SIDECAR_PORT}`
const MAX_OUTPUT = 24_000
const DEFAULT_BROWSER_TIMEOUT_MS = 600_000

const __dir = fileURLToPath(new URL(".", import.meta.url))
const SIDECAR_SCRIPT = join(__dir, "..", "..", "..", "browser_sidecar.py")

const BROWSER_USE_HOME = join(homedir(), ".marrow", "browser-use")
const MANAGED_VENV = join(BROWSER_USE_HOME, ".venv")
const MANAGED_PYTHON = process.platform === "win32"
  ? join(MANAGED_VENV, "Scripts", "python.exe")
  : join(MANAGED_VENV, "bin", "python")
const LEGACY_VENV_PYTHON = join(
  __dir,
  "..",
  "..",
  "..",
  "..",
  "marrow",
  "marrow",
  ".venv",
  process.platform === "win32" ? "Scripts" : "bin",
  process.platform === "win32" ? "python.exe" : "python",
)

function browserPython(): string {
  if (process.env.BROWSER_USE_PYTHON?.trim()) return process.env.BROWSER_USE_PYTHON.trim()
  if (existsSync(MANAGED_PYTHON)) return MANAGED_PYTHON
  if (existsSync(LEGACY_VENV_PYTHON)) return LEGACY_VENV_PYTHON
  return process.platform === "win32" ? "python" : "python3"
}

let _sidecarStarting = false
let _sidecarReady = false

async function isSidecarUp(): Promise<boolean> {
  try {
    const res = await fetch(`${SIDECAR_BASE}/health`, { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

async function startSidecar(): Promise<void> {
  if (_sidecarStarting) {
    for (let i = 0; i < 24; i++) {
      await sleep(500)
      if (_sidecarReady || (await isSidecarUp())) {
        _sidecarReady = true
        return
      }
    }
    return
  }

  _sidecarStarting = true
  const py = browserPython()
  console.log(`[browser] Starting sidecar: ${py} ${SIDECAR_SCRIPT}`)

  const proc = spawn(py, [SIDECAR_SCRIPT], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    cwd: SIDECAR_SCRIPT.replace(/[/\\][^/\\]+$/, ""),
    env: { ...process.env, BROWSER_USE_SIDECAR_PORT: String(SIDECAR_PORT) },
  })
  proc.unref()

  for (let i = 0; i < 40; i++) {
    await sleep(500)
    if (await isSidecarUp()) {
      _sidecarReady = true
      _sidecarStarting = false
      console.log("[browser] Sidecar ready")
      return
    }
  }

  _sidecarStarting = false
  throw new Error(helpfulSidecarError(py))
}

async function ensureSidecar(): Promise<void> {
  if (_sidecarReady && (await isSidecarUp())) return
  _sidecarReady = false
  await startSidecar()
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

let lastUrl = ""
let lastText = ""
let lastTitle = ""

interface BrowserSessionState {
  currentUrl: string
  title: string
  goal: string
  extractedFacts: string[]
  formsFilled: string[]
  pendingAuth: boolean
  pendingApproval: boolean
  approvalBoundary: string
  lastEvidence: string[]
  siteSkill: string
  lastUpdated: number
}

const browserState: BrowserSessionState = {
  currentUrl: "",
  title: "",
  goal: "",
  extractedFacts: [],
  formsFilled: [],
  pendingAuth: false,
  pendingApproval: false,
  approvalBoundary: "",
  lastEvidence: [],
  siteSkill: "",
  lastUpdated: 0,
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/h[1-6]>/gi, "\n\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n")
    .trim()
}

async function fetchPage(url: string) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/125.0.0.0" },
    redirect: "follow",
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} - ${url}`)
  const html = await res.text()
  const title = (html.match(/<title[^>]*>([^<]{1,200})<\/title>/i)?.[1] ?? "").trim()
  const text = htmlToText(html).slice(0, 10000)
  return { title, text, finalUrl: res.url }
}

export const webToolDefinitions: ToolDefinition[] = [
  {
    name: "browser_use",
    description:
      "Operate a real website with a live Chrome browser. Use for direct URL visits, login/auth flows, form submission, JS-heavy pages, dashboards, scraping, account setup, and multi-step website workflows. Stage or stop before submitting irreversible actions.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Starting URL. Always set this when the site is known — skips search detours." },
        task: { type: "string", description: "What to accomplish. Be specific: describe the goal, what to find/fill/click, and what to return." },
        max_steps: { type: "number", description: "Max agent steps. Default 25. Increase to 50+ for deep multi-page flows." },
        visible: { type: "boolean", description: "Show a real browser window (true) or run silently in the background (false). Default true." },
        approval_boundary: { type: "string", description: "What the browser must NOT submit or click without explicit user approval first." },
      },
      required: ["task"],
    },
  },
  {
    name: "browser_use_health",
    description: "Diagnose Marrow's browser-use integration: Python path, package availability, API keys, sidecar health, and setup commands.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "browser_use_setup",
    description: "Bootstrap the local browser-use runtime in ~/.marrow/browser-use: create venv, install browser-use/FastAPI/Uvicorn, and install the managed browser.",
    parameters: {
      type: "object",
      properties: {
        installBrowser: { type: "boolean", description: "Also run browser-use install for Chromium/Playwright. Default true." },
        force: { type: "boolean", description: "Reinstall dependencies even if browser_use imports already work." },
      },
      required: [],
    },
  },
  {
    name: "browser_use_reset",
    description: "Reset/close the persistent browser-use browser session.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "browser_state",
    description:
      "Return durable state for the current browser task: URL, goal, extracted facts, forms filled, pending auth/input, approval boundary, and last evidence. Use after browser_use/browser_navigate before continuing.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "web_research",
    description:
      "Agentic research pipeline for public web questions: search -> open -> extract -> compare -> return cited evidence. Use before acting on internet facts. Login/auth, purchases, sends, and account changes remain gated.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Research question or search query." },
        max_sources: { type: "number", description: "Number of sources to compare. Default 4." },
      },
      required: ["query"],
    },
  },
  {
    name: "browser_navigate",
    description:
      "Fetch a URL and return its text content. Fast, no browser, no JavaScript. Use for documentation, news articles, and public static pages. For login or JS-rendered pages, use browser_use.",
    parameters: { type: "object", properties: { url: { type: "string", description: "URL to fetch" } }, required: ["url"] },
  },
  {
    name: "browser_extract",
    description: "Return text from the last browser_navigate page, optionally filtered by keyword.",
    parameters: {
      type: "object",
      properties: { keyword: { type: "string", description: "Return only lines containing this word" } },
      required: [],
    },
  },
  {
    name: "browser_screenshot",
    description: "Take a screenshot of the current browser_use browser page.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "browser_url",
    description: "Return the current URL and title of the browser_use browser.",
    parameters: { type: "object", properties: {}, required: [] },
  },
]

export async function executeWebTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (name) {
      case "browser_use": {
        const task = String(input["task"] ?? "").trim()
        if (!task) return { success: false, error: "browser_use requires task" }
        const url = String(input["url"] ?? "").trim()
        const maxSteps = Math.max(1, Math.min(200, Number(input["max_steps"] ?? 35)))
        const visible = input["visible"] !== false
        const approvalBoundary = String(input["approval_boundary"] ?? "").trim()
        const onProgress = input["_onProgress"] as ((text: string) => void) | undefined

        await ensureSidecar()

        // Inject browse.sh skill context if a skill exists for this domain
        let skillContext = ""
        let skillDomain = ""
        if (url) {
          try {
            const hostname = new URL(url).hostname
            skillDomain = hostname
            skillContext = await getBrowseShContext(hostname)
            if (skillContext) console.log(`[browser] Injecting browse.sh skill for ${hostname}`)
          } catch { /* invalid URL or network failure — continue without */ }
        }

        const guardedTask = buildBrowserTask({ task, url, visible, approvalBoundary, skillContext })
        updateBrowserState({
          goal: task,
          currentUrl: url,
          approvalBoundary,
          siteSkill: skillContext ? skillDomain : "",
          pendingAuth: false,
          pendingApproval: false,
        })

        const res = await fetch(`${SIDECAR_BASE}/run`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ task: guardedTask, max_steps: maxSteps, visible }),
          signal: AbortSignal.timeout(Math.max(DEFAULT_BROWSER_TIMEOUT_MS, maxSteps * 30_000)),
        })

        if (!res.body) return { success: false, error: "No response body from sidecar" }

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        let finalResult = ""
        let finalSteps = 0
        let lastError = ""

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })

          const lines = buffer.split("\n")
          buffer = lines.pop() ?? ""

          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed) continue
            try {
              const msg = JSON.parse(trimmed) as { type: string; text?: string; result?: string; steps?: number; message?: string }
              if (msg.type === "step" && msg.text) {
                onProgress?.(msg.text)
                console.log(`[browser] ${msg.text}`)
              } else if (msg.type === "done") {
                finalResult = msg.result ?? "Done."
                finalSteps = msg.steps ?? 0
              } else if (msg.type === "error") {
                lastError = msg.message ?? "Unknown error"
              }
            } catch {}
          }
        }

        if (lastError && !finalResult) {
          updateBrowserState({ lastEvidence: [lastError], pendingAuth: detectsAuthBoundary(lastError), pendingApproval: detectsApprovalBoundary(lastError) })
          return { success: false, error: lastError, data: { setup: await browserUseHealth(false), browserState: getBrowserState() } }
        }
        const resultText = finalResult || "Task completed."
        updateBrowserState({
          currentUrl: url || browserState.currentUrl,
          extractedFacts: mergeBounded(browserState.extractedFacts, extractBrowserFacts(resultText), 24),
          formsFilled: mergeBounded(browserState.formsFilled, extractFormsFilled(resultText), 12),
          pendingAuth: detectsAuthBoundary(resultText),
          pendingApproval: detectsApprovalBoundary(resultText) || Boolean(approvalBoundary && /needs_approval|approval|submit|purchase|send|publish/i.test(resultText)),
          lastEvidence: extractEvidenceLines(resultText),
        })
        return { success: true, data: { result: resultText, steps: finalSteps, url, visible, browserState: getBrowserState() } }
      }

      case "browser_use_health": {
        return { success: true, data: await browserUseHealth(true) }
      }

      case "browser_use_setup": {
        const force = input["force"] === true
        const installBrowser = input["installBrowser"] !== false
        return await setupBrowserUse({ force, installBrowser })
      }

      case "browser_use_reset": {
        await closeBrowser()
        _sidecarReady = false
        resetBrowserState()
        return { success: true, data: { reset: true } }
      }

      case "browser_state": {
        return { success: true, data: getBrowserState() }
      }

      case "web_research": {
        return executeWebResearch(input)
      }

      case "browser_navigate": {
        const url = input["url"] as string
        const { title, text, finalUrl } = await fetchPage(url)
        lastUrl = finalUrl
        lastTitle = title
        lastText = text
        updateBrowserState({
          currentUrl: finalUrl,
          title,
          extractedFacts: mergeBounded(browserState.extractedFacts, extractFactsFromText(text), 24),
          lastEvidence: [`Fetched ${finalUrl}`, title ? `Title: ${title}` : ""].filter(Boolean),
        })
        return { success: true, data: { title, url: finalUrl, text: text.slice(0, 6000) } }
      }

      case "browser_extract": {
        if (!lastText) return { success: false, error: "No page loaded - call browser_navigate first" }
        const keyword = (input["keyword"] as string | undefined)?.toLowerCase()
        let text = lastText
        if (keyword) {
          const relevant = text.split("\n").filter((line) => line.toLowerCase().includes(keyword))
          text = relevant.join("\n") || text
        }
        return { success: true, data: { title: lastTitle, url: lastUrl, text: text.slice(0, 8000) } }
      }

      case "browser_screenshot": {
        await ensureSidecar()
        const res = await fetch(`${SIDECAR_BASE}/screenshot`, {
          method: "POST",
          signal: AbortSignal.timeout(10_000),
        })
        const data = (await res.json()) as { success: boolean; data?: string; error?: string }
        if (!data.success) return { success: false, error: data.error ?? "Screenshot failed" }
        return { success: true, data: { imageBase64: data.data } }
      }

      case "browser_url": {
        await ensureSidecar()
        const res = await fetch(`${SIDECAR_BASE}/url`, { signal: AbortSignal.timeout(5_000) })
        const data = (await res.json()) as { success: boolean; url?: string; title?: string; error?: string }
        if (!data.success) return { success: false, error: data.error ?? "Could not get URL" }
        updateBrowserState({ currentUrl: data.url ?? "", title: data.title ?? "", lastEvidence: [`Current URL: ${data.url ?? ""}`] })
        return { success: true, data: { url: data.url, title: data.title, browserState: getBrowserState() } }
      }

      default:
        return { success: false, error: `Unknown web tool: ${name}` }
    }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}

export async function closeBrowser(): Promise<void> {
  lastUrl = ""
  lastText = ""
  lastTitle = ""
  resetBrowserState()
  try {
    await fetch(`${SIDECAR_BASE}/close`, { method: "POST", signal: AbortSignal.timeout(3000) })
  } catch {}
}

function getBrowserState(): BrowserSessionState {
  return {
    ...browserState,
    extractedFacts: [...browserState.extractedFacts],
    formsFilled: [...browserState.formsFilled],
    lastEvidence: [...browserState.lastEvidence],
  }
}

function resetBrowserState(): void {
  browserState.currentUrl = ""
  browserState.title = ""
  browserState.goal = ""
  browserState.extractedFacts = []
  browserState.formsFilled = []
  browserState.pendingAuth = false
  browserState.pendingApproval = false
  browserState.approvalBoundary = ""
  browserState.lastEvidence = []
  browserState.siteSkill = ""
  browserState.lastUpdated = Date.now()
}

function updateBrowserState(patch: Partial<BrowserSessionState>): void {
  Object.assign(browserState, patch)
  browserState.lastUpdated = Date.now()
}

async function executeWebResearch(input: Record<string, unknown>): Promise<ToolResult> {
  const query = String(input["query"] ?? "").trim()
  if (!query) return { success: false, error: "web_research requires query" }
  const maxSources = Math.max(1, Math.min(8, Number(input["max_sources"] ?? 4)))
  const search = await executeWebSearchTool("web_search", { query, num_results: maxSources })
  const searchData = search.data && typeof search.data === "object" ? search.data as Record<string, unknown> : {}
  const results = Array.isArray(searchData["results"]) ? searchData["results"] as Array<Record<string, unknown>> : []
  if (!results.length) {
    return {
      success: true,
      data: {
        query,
        pipeline: ["search"],
        fallback: searchData["message"] ?? "No search backend returned sources.",
        evidence: [],
        browserState: getBrowserState(),
      },
    }
  }

  const sources: Array<Record<string, unknown>> = []
  for (const result of results.slice(0, maxSources)) {
    const url = String(result["url"] ?? "")
    if (!url) continue
    try {
      const page = await fetchPage(url)
      sources.push({
        title: page.title || String(result["title"] ?? ""),
        url: page.finalUrl,
        snippet: String(result["snippet"] ?? "").slice(0, 500),
        extracted: extractRelevantLines(page.text, query).slice(0, 6),
      })
    } catch (err) {
      sources.push({
        title: String(result["title"] ?? ""),
        url,
        snippet: String(result["snippet"] ?? "").slice(0, 500),
        error: String(err).slice(0, 240),
      })
    }
  }

  const findings = sources.flatMap((source) => {
    const extracted = Array.isArray(source["extracted"]) ? source["extracted"] as string[] : []
    return extracted.slice(0, 2).map((line) => ({
      claim: line,
      sourceTitle: source["title"],
      url: source["url"],
    }))
  }).slice(0, 10)
  const evidence = sources.map((source, index) => `[${index + 1}] ${source["title"] || source["url"]} - ${source["url"]}`)
  updateBrowserState({
    goal: query,
    extractedFacts: mergeBounded(browserState.extractedFacts, findings.map((f) => String(f.claim)), 24),
    lastEvidence: evidence,
    pendingAuth: false,
    pendingApproval: false,
  })
  return {
    success: true,
    data: {
      query,
      pipeline: ["search", "open", "extract", "compare", "cite/evidence"],
      sourceCount: sources.length,
      sources,
      findings,
      evidence,
      browserState: getBrowserState(),
    },
  }
}

function extractRelevantLines(text: string, query: string): string[] {
  const terms = query.toLowerCase().split(/\W+/).filter((term) => term.length > 3).slice(0, 8)
  const lines = text.split(/\n+/).map((line) => line.trim()).filter((line) => line.length > 40)
  const scored = lines.map((line) => ({
    line,
    score: terms.reduce((acc, term) => acc + (line.toLowerCase().includes(term) ? 1 : 0), 0),
  }))
  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.line.slice(0, 500))
    .slice(0, 10)
}

function extractFactsFromText(text: string): string[] {
  return text.split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 50 && line.length <= 260)
    .slice(0, 8)
}

function extractBrowserFacts(text: string): string[] {
  return text.split(/\n|;|\./)
    .map((line) => line.trim())
    .filter((line) => line.length >= 20 && !/^need(s)?_(input|approval)$/i.test(line))
    .slice(0, 10)
}

function extractFormsFilled(text: string): string[] {
  const matches = text.match(/(?:filled|entered|typed|selected|set)\s+[^.\n]{3,120}/gi) ?? []
  return matches.slice(0, 8)
}

function extractEvidenceLines(text: string): string[] {
  return text.split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => /(?:final url|verified|changed|completed|found|created|updated|needs_input|needs_approval)/i.test(line))
    .slice(0, 8)
}

function detectsAuthBoundary(text: string): boolean {
  return /\b(NEEDS_INPUT|password|2FA|MFA|captcha|OAuth|login|sign in|credential|secret|API key)\b/i.test(text)
}

function detectsApprovalBoundary(text: string): boolean {
  return /\b(NEEDS_APPROVAL|purchase|buy|submit|send|publish|deploy|delete|irreversible|approval)\b/i.test(text)
}

function mergeBounded(existing: string[], next: string[], max: number): string[] {
  const merged = [...existing]
  for (const item of next.map((value) => value.trim()).filter(Boolean)) {
    if (!merged.some((old) => old.toLowerCase() === item.toLowerCase())) merged.push(item)
  }
  return merged.slice(-max)
}

function buildBrowserTask(input: {
  task: string
  url: string
  visible: boolean
  approvalBoundary: string
  skillContext?: string
}): string {
  return [
    input.url ? `Start at this exact URL first; do not search for it: ${input.url}` : "",
    `Goal: ${input.task}`,
    input.skillContext ? `\nSite-specific knowledge from browse.sh:\n${input.skillContext}\n` : "",
    "Marrow browser safety rules:",
    "- Prefer direct navigation, visible page state, DOM/clickable element state, and page evidence over search-engine detours.",
    "- You may click, type, fill forms, navigate, extract text, download files, and inspect the page.",
    "- Stop before submitting purchases, production publishes/deploys, external messages, legal/financial forms, account deletion, or irreversible account changes unless the user explicitly approved it.",
    "- Stop and report NEEDS_INPUT when a password, 2FA/MFA, captcha, OAuth approval, secret/API key, or private credential entry is required.",
    "- If the task is to sign in, open the login page and guide the user to enter credentials; do not ask Marrow to know secrets.",
    input.approvalBoundary ? `Explicit approval boundary: ${input.approvalBoundary}` : "",
    input.visible ? "Browser window is visible to the user." : "Browser is running headlessly in the background (no window).",
    "Return concise evidence: final URL, what changed, what you verified, and whether user input/approval is needed.",
  ].filter(Boolean).join("\n")
}

async function browserUseHealth(checkSidecar: boolean): Promise<Record<string, unknown>> {
  const py = browserPython()
  const importCheck = await runProcess(py, ["-c", "import browser_use, fastapi, uvicorn, dotenv; print('browser-use-ok')"], 15_000)
  const versionCheck = await runProcess(py, ["--version"], 8_000)
  const cli = browserUseCliPath(py)
  const cliExists = existsSync(cli)
  const sidecar = checkSidecar ? await isSidecarUp() : _sidecarReady
  const hasBrowserUseApiKey = Boolean(process.env.BROWSER_USE_API_KEY)
  const hasAnyModelKey =
    hasBrowserUseApiKey ||
    Boolean(process.env.OPENAI_API_KEY) ||
    Boolean(process.env.ANTHROPIC_API_KEY) ||
    Boolean(process.env.GEMINI_API_KEY) ||
    Boolean(process.env.OPENROUTER_API_KEY) ||
    Boolean(process.env.GROQ_API_KEY) ||
    Boolean(process.env.DEEPSEEK_API_KEY) ||
    Boolean(process.env.MISTRAL_API_KEY) ||
    Boolean(process.env.OLLAMA_BASE_URL)

  return {
    sidecar,
    sidecarUrl: SIDECAR_BASE,
    python: py,
    pythonVersion: versionCheck.stdout.trim() || versionCheck.stderr.trim(),
    packageReady: importCheck.code === 0,
    packageError: importCheck.code === 0 ? "" : trimOutput(importCheck.stderr || importCheck.stdout),
    cli,
    cliExists,
    hasBrowserUseApiKey,
    hasAnyModelKey,
    setupTool: "browser_use_setup",
    setupCommands: [
      `${py} -m venv ${MANAGED_VENV}`,
      `${MANAGED_PYTHON} -m pip install --upgrade pip`,
      `${MANAGED_PYTHON} -m pip install browser-use fastapi uvicorn python-dotenv langchain-openai langchain-anthropic uv`,
      `${browserUseCliPath(MANAGED_PYTHON)} install`,
    ],
  }
}

async function setupBrowserUse(input: { force: boolean; installBrowser: boolean }): Promise<ToolResult> {
  mkdirSync(BROWSER_USE_HOME, { recursive: true })
  const existing = await browserUseHealth(false)
  if (!input.force && existing.packageReady === true && !input.installBrowser) {
    return { success: true, data: { alreadyReady: true, health: existing } }
  }

  const basePython = process.env.BROWSER_USE_BOOTSTRAP_PYTHON?.trim() || (process.platform === "win32" ? "python" : "python3")
  const steps: Array<{ label: string; command: string; code: number | null; stdout: string; stderr: string }> = []
  const runStep = async (label: string, bin: string, args: string[], timeoutMs: number): Promise<boolean> => {
    const result = await runProcess(bin, args, timeoutMs)
    steps.push({ label, command: [bin, ...args].join(" "), code: result.code, stdout: result.stdout, stderr: result.stderr })
    return result.code === 0
  }

  if (!existsSync(MANAGED_PYTHON)) {
    const ok = await runStep("create venv", basePython, ["-m", "venv", MANAGED_VENV], 120_000)
    if (!ok) return { success: false, error: "Could not create browser-use venv", data: { steps, health: await browserUseHealth(false) } }
  }
  if (!await runStep("upgrade pip", MANAGED_PYTHON, ["-m", "pip", "install", "--upgrade", "pip"], 180_000)) {
    return { success: false, error: "Could not upgrade pip in browser-use venv", data: { steps, health: await browserUseHealth(false) } }
  }
  if (!await runStep("install browser-use dependencies", MANAGED_PYTHON, ["-m", "pip", "install", "browser-use", "fastapi", "uvicorn", "python-dotenv", "langchain-openai", "langchain-anthropic", "uv"], 600_000)) {
    return { success: false, error: "Could not install browser-use dependencies", data: { steps, health: await browserUseHealth(false) } }
  }
  if (input.installBrowser) {
    await runStep("ensure uvx for browser installer", MANAGED_PYTHON, ["-m", "pip", "install", "uv"], 180_000)
    const cli = browserUseCliPath(MANAGED_PYTHON)
    const ok = existsSync(cli)
      ? await runStep("install browser runtime", cli, ["install"], 600_000)
      : await runStep("install browser runtime", MANAGED_PYTHON, ["-m", "browser_use", "install"], 600_000)
    if (!ok) return { success: false, error: "Installed browser-use package, but browser runtime install failed", data: { steps, health: await browserUseHealth(false) } }
  }

  _sidecarReady = false
  const health = await browserUseHealth(false)
  return { success: health.packageReady === true, data: { steps, health } }
}

function browserUseCliPath(py: string): string {
  const dir = dirname(py)
  if (process.platform === "win32") {
    const exe = join(dir, "browser-use.exe")
    if (existsSync(exe)) return exe
    return join(dir, "browser-use.cmd")
  }
  return join(dir, "browser-use")
}

function helpfulSidecarError(py: string): string {
  return [
    "Browser-use sidecar failed to start.",
    `Python used: ${py}`,
    "Run browser_use_health for diagnostics or browser_use_setup to install the local runtime.",
    "Required env: BROWSER_USE_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, DEEPSEEK_API_KEY, MISTRAL_API_KEY, or OLLAMA_BASE_URL.",
  ].join(" ")
}

function runProcess(bin: string, args: string[], timeoutMs: number): Promise<{
  code: number | null
  stdout: string
  stderr: string
}> {
  return new Promise((resolve) => {
    let stdout = ""
    let stderr = ""
    let settled = false
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "Path"
    const pathPrefix = [dirname(bin), dirname(MANAGED_PYTHON)].filter(Boolean).join(process.platform === "win32" ? ";" : ":")
    const child = spawn(bin, args, {
      cwd: process.cwd(),
      env: {
        ...process.env,
        [pathKey]: pathPrefix ? `${pathPrefix}${process.platform === "win32" ? ";" : ":"}${process.env[pathKey] ?? ""}` : process.env[pathKey],
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
      windowsHide: true,
      shell: false,
    })
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill("SIGTERM")
      resolve({ code: null, stdout, stderr: appendBounded(stderr, `\nTimed out after ${timeoutMs}ms`) })
    }, timeoutMs)
    timer.unref?.()
    child.stdout.on("data", (chunk) => { stdout = appendBounded(stdout, String(chunk)) })
    child.stderr.on("data", (chunk) => { stderr = appendBounded(stderr, String(chunk)) })
    child.on("error", (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: null, stdout, stderr: err instanceof Error ? err.message : String(err) })
    })
    child.on("close", (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

function appendBounded(existing: string, chunk: string): string {
  const next = existing + chunk
  if (next.length <= MAX_OUTPUT) return next
  return next.slice(next.length - MAX_OUTPUT)
}

function trimOutput(text: string): string {
  return text.length > 2000 ? text.slice(text.length - 2000) : text
}
