// Screen vision tools.
// screenshot / find_element â€” single-shot vision queries
// computer_use â€” native OpenAI Responses API computer use loop (full feedback cycle)

import { getProvider } from "../providers/index.js"
import { config } from "../config.js"
import { executeAutomationTool } from "./automation.js"
import { approxBytes, lowPowerMode, perfLog } from "../perf.js"
import type { ToolDefinition, ToolResult, MessageContentPart } from "../../../protocol/types.js"

interface ScreenshotOptions {
  withGrid?: boolean
  columns?: number
  rows?: number
  quality?: "low" | "high"
  includeOcr?: boolean
  maxDimension?: number
}

interface ScreenshotData {
  data: string
  width: number
  height: number
  ocrText?: string
  gridAnnotated?: boolean
}

interface ScreenChangeCheck {
  changed: boolean
  status: "changed" | "unchanged" | "unavailable"
  beforeHash?: string
  afterHash?: string
  beforeOcr?: string
  afterOcr?: string
  next: string
}

let screenshotRequester: ((options?: ScreenshotOptions) => Promise<ScreenshotData>) | null = null
const DEFAULT_GRID_COLUMNS = 64
const DEFAULT_GRID_ROWS = 36

export function setScreenshotRequester(
  fn: (options?: ScreenshotOptions) => Promise<ScreenshotData>
): void {
  screenshotRequester = fn
}

export const screenToolDefinitions: ToolDefinition[] = [
  {
    name: "screenshot",
    description:
      "Take a screenshot and answer a question about what's on screen. Returns the active app, window title, visible text, and your answer. Use this to understand the current state before acting.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "What do you want to know about the screen?" },
      },
      required: ["question"],
    },
  },
  {
    name: "screen_grid",
    description:
      "Return Marrow's hidden numbered screen grid for the current screenshot. Use this when you need reliable screen understanding/control: inspect grid metadata, identify target cells, then inspect/move/scroll/click/type by cell.",
    parameters: {
      type: "object",
      properties: {
        columns: { type: "number", description: "Grid columns. Default 64. Use more columns for finer horizontal precision." },
        rows: { type: "number", description: "Grid rows. Default 36. Use more rows for finer vertical precision." },
        targetCellPx: { type: "number", description: "Optional preferred cell size in pixels. Example: 20 creates a very fine grid." },
      },
      required: [],
    },
  },
  {
    name: "grid_region",
    description:
      "Convert one hidden grid cell or a range of cells into exact pixel bounds. Use this for screen reasoning, verification, screenshots, layout planning, or deciding where to move/scroll/click later.",
    parameters: {
      type: "object",
      properties: {
        cell: { type: "number", description: "Start cell, or the only cell if endCell is omitted." },
        endCell: { type: "number", description: "Optional end cell for a rectangular region. The tool computes the bounding rectangle." },
        columns: { type: "number", description: "Grid columns used for the cell number. Default 64." },
        rows: { type: "number", description: "Grid rows used for the cell number. Default 36." },
        targetCellPx: { type: "number", description: "Optional preferred cell size in pixels." },
      },
      required: ["cell"],
    },
  },
  {
    name: "inspect_grid_cell",
    description:
      "Inspect a hidden numbered grid cell or cell range without clicking. Use this to read small UI areas, verify state, identify icons/buttons, or understand a region before acting.",
    parameters: {
      type: "object",
      properties: {
        cell: { type: "number", description: "Start cell, or the only cell if endCell is omitted." },
        endCell: { type: "number", description: "Optional end cell for a rectangular region." },
        question: { type: "string", description: "What to inspect or verify in that region." },
        columns: { type: "number", description: "Grid columns used for the cell number. Default 64." },
        rows: { type: "number", description: "Grid rows used for the cell number. Default 36." },
        targetCellPx: { type: "number", description: "Optional preferred cell size in pixels." },
      },
      required: ["cell", "question"],
    },
  },
  {
    name: "find_grid_cell",
    description:
      "Find a visible UI element and return the hidden numbered grid cell containing its center. This is more reliable than raw pixel guessing because Marrow maps cells back to exact pixels.",
    parameters: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "What to find, e.g. 'the blue Save button', 'the search field', 'the selected VS Code tab'",
        },
        columns: { type: "number", description: "Grid columns. Default 64." },
        rows: { type: "number", description: "Grid rows. Default 36." },
        targetCellPx: { type: "number", description: "Optional preferred cell size in pixels." },
      },
      required: ["description"],
    },
  },
  {
    name: "move_grid_cell",
    description:
      "Move the cursor to the center or fine-adjusted point inside a hidden numbered grid cell without clicking.",
    parameters: {
      type: "object",
      properties: {
        cell: { type: "number", description: "1-based row-major grid cell number. Cell 1 is top-left." },
        columns: { type: "number", description: "Grid columns used for the cell number. Default 64." },
        rows: { type: "number", description: "Grid rows used for the cell number. Default 36." },
        targetCellPx: { type: "number", description: "Optional preferred cell size in pixels." },
        xOffsetPct: { type: "number", description: "Optional 0.0-1.0 horizontal position inside the cell. Default 0.5 center." },
        yOffsetPct: { type: "number", description: "Optional 0.0-1.0 vertical position inside the cell. Default 0.5 center." },
      },
      required: ["cell"],
    },
  },
  {
    name: "scroll_grid_cell",
    description:
      "Scroll at a hidden numbered grid cell. Use for screen navigation where the target is a panel/list/page region, not a clickable button.",
    parameters: {
      type: "object",
      properties: {
        cell: { type: "number", description: "1-based row-major grid cell number. Cell 1 is top-left." },
        direction: { type: "string", enum: ["up", "down"], description: "Scroll direction." },
        amount: { type: "number", description: "Scroll amount in pixels. Default 300." },
        columns: { type: "number", description: "Grid columns used for the cell number. Default 64." },
        rows: { type: "number", description: "Grid rows used for the cell number. Default 36." },
        targetCellPx: { type: "number", description: "Optional preferred cell size in pixels." },
        xOffsetPct: { type: "number", description: "Optional 0.0-1.0 horizontal position inside the cell. Default 0.5 center." },
        yOffsetPct: { type: "number", description: "Optional 0.0-1.0 vertical position inside the cell. Default 0.5 center." },
      },
      required: ["cell", "direction"],
    },
  },
  {
    name: "click_grid_cell",
    description:
      "Click the center or fine-adjusted point inside a hidden numbered screen grid cell. Use after screen_grid or find_grid_cell for accurate clicking without showing the user an overlay.",
    parameters: {
      type: "object",
      properties: {
        cell: { type: "number", description: "1-based row-major grid cell number. Cell 1 is top-left." },
        columns: { type: "number", description: "Grid columns used for the cell number. Default 64." },
        rows: { type: "number", description: "Grid rows used for the cell number. Default 36." },
        targetCellPx: { type: "number", description: "Optional preferred cell size in pixels." },
        xOffsetPct: { type: "number", description: "Optional 0.0-1.0 horizontal position inside the cell. Default 0.5 center." },
        yOffsetPct: { type: "number", description: "Optional 0.0-1.0 vertical position inside the cell. Default 0.5 center." },
        button: { type: "string", description: "Mouse button", enum: ["left", "right", "middle"] },
        clickCount: { type: "number", description: "Usually 1. Use 2 for double-click." },
      },
      required: ["cell"],
    },
  },
  {
    name: "type_into_grid_cell",
    description:
      "Click a hidden numbered screen grid cell, then type text. Use for inputs/editors when you already know the target cell.",
    parameters: {
      type: "object",
      properties: {
        cell: { type: "number", description: "1-based row-major grid cell number. Cell 1 is top-left." },
        text: { type: "string", description: "Text to type after clicking the cell." },
        columns: { type: "number", description: "Grid columns used for the cell number. Default 64." },
        rows: { type: "number", description: "Grid rows used for the cell number. Default 36." },
        targetCellPx: { type: "number", description: "Optional preferred cell size in pixels." },
        xOffsetPct: { type: "number", description: "Optional 0.0-1.0 horizontal position inside the cell. Default 0.5 center." },
        yOffsetPct: { type: "number", description: "Optional 0.0-1.0 vertical position inside the cell. Default 0.5 center." },
      },
      required: ["cell", "text"],
    },
  },
  {
    name: "find_element",
    description:
      "Find a specific UI element on screen and return its exact pixel coordinates. Use this before mouse_click when you need precise coordinates for a button, input field, link, or any UI element.",
    parameters: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "What to find, e.g. 'the blue Post button', 'the tweet compose area', 'the search bar at the top'",
        },
      },
      required: ["description"],
    },
  },
  {
    name: "click_element",
    description:
      "Find a visible UI element by description and click its center. Use this instead of raw mouse_click when you can describe the button, link, field, menu item, or control.",
    parameters: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "What to click, e.g. 'the blue Submit button', 'Chrome address bar', 'OK dialog button'",
        },
        button: { type: "string", description: "Mouse button", enum: ["left", "right", "middle"] },
        clickCount: { type: "number", description: "Usually 1. Use 2 for double-click." },
      },
      required: ["description"],
    },
  },
  {
    name: "type_into_element",
    description:
      "Find a visible input/editor by description, click it, then type text. Use this for UI entry when there is no richer app/API tool.",
    parameters: {
      type: "object",
      properties: {
        description: { type: "string", description: "The field/editor to type into, e.g. 'search box', 'message compose area'" },
        text: { type: "string", description: "Text to type" },
      },
      required: ["description", "text"],
    },
  },
  {
    name: "computer_use",
    description:
      "Autonomously complete a task on the computer screen. This runs a full vision-action loop: the model takes screenshots, decides what to click/type/scroll, executes the actions, checks the result, and repeats until done. Use this for multi-step UI tasks like posting a tweet, filling a form, navigating a website, etc. Just describe the goal â€” the model handles everything.",
    parameters: {
      type: "object",
      properties: {
        goal: {
          type: "string",
          description: "What you want to accomplish on screen. Be specific: 'Post a tweet saying X', 'Click the Settings button', 'Fill in the name field with Y'",
        },
      },
      required: ["goal"],
    },
  },
]

async function captureScreen(options: ScreenshotOptions = {}): Promise<ScreenshotData> {
  if (!screenshotRequester) throw new Error("No shell connected â€” cannot take screenshot.")
  const shot = await screenshotRequester(options)
  if (!shot.data) throw new Error("Shell returned empty screenshot.")
  return shot
}

// Cached screenshot â€” reused within 3s to avoid adding latency to every message.
// The perception loop refreshes this every 10s in the background.
interface CachedShot {
  data: string; width: number; height: number; ocrText?: string; ts: number
}
let _screenCache: CachedShot | null = null
const CACHE_TTL = 3000

export async function captureRawScreen(): Promise<{ data: string; width: number; height: number; ocrText?: string } | null> {
  try {
    if (!screenshotRequester) return null
    const now = Date.now()
    if (_screenCache && now - _screenCache.ts < CACHE_TTL) return _screenCache
    const started = Date.now()
    const shot = await screenshotRequester({
      withGrid: false,
      quality: "low",
      maxDimension: config.screenshotMaxDimension,
      includeOcr: !lowPowerMode,
    })
    if (!shot.data) return null
    _screenCache = { ...shot, ts: now }
    perfLog("screen.cache.refresh", {
      durationMs: Date.now() - started,
      width: shot.width,
      height: shot.height,
      bytes: approxBytes(shot.data),
      ocrChars: shot.ocrText?.length ?? 0,
    })
    return _screenCache
  } catch {
    return _screenCache ?? null  // serve stale cache on error rather than null
  }
}

export function clearScreenCache(): void {
  _screenCache = null
}

export function getScreenCacheStats(): { present: boolean; bytes: number; ageMs: number; width?: number; height?: number } {
  if (!_screenCache) return { present: false, bytes: 0, ageMs: 0 }
  return {
    present: true,
    bytes: approxBytes(_screenCache.data),
    ageMs: Date.now() - _screenCache.ts,
    width: _screenCache.width,
    height: _screenCache.height,
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function captureActionBaseline(): Promise<ScreenshotData | null> {
  try {
    return await captureScreen({
      quality: "low",
      includeOcr: !lowPowerMode,
      maxDimension: config.screenshotMaxDimension,
    })
  } catch {
    return null
  }
}

async function checkScreenChanged(before: ScreenshotData | null, waitMs = 350): Promise<ScreenChangeCheck> {
  if (!before) {
    return {
      changed: false,
      status: "unavailable",
      next: "Could not capture a before screenshot; inspect the screen before deciding the next action.",
    }
  }
  await sleep(waitMs)
  try {
    const after = await captureScreen({
      quality: "low",
      includeOcr: !lowPowerMode,
      maxDimension: config.screenshotMaxDimension,
    })
    const beforeHash = stableHash(before.data)
    const afterHash = stableHash(after.data)
    const changed = beforeHash !== afterHash || normalizeOcr(before.ocrText) !== normalizeOcr(after.ocrText)
    return {
      changed,
      status: changed ? "changed" : "unchanged",
      beforeHash,
      afterHash,
      beforeOcr: snippet(before.ocrText),
      afterOcr: snippet(after.ocrText),
      next: changed
        ? "Screen changed after the action; inspect/verify the new state before the next risky step."
        : "No visible change detected; if the click/type was meant to change state, inspect the screen and retry with a selector, grid cell, or different route.",
    }
  } catch {
    return {
      changed: false,
      status: "unavailable",
      beforeHash: stableHash(before.data),
      next: "Could not capture an after screenshot; inspect the screen before retrying.",
    }
  }
}

function stableHash(text: string): string {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function normalizeOcr(text?: string): string {
  return String(text ?? "").replace(/\s+/g, " ").trim()
}

function snippet(text?: string): string {
  const normalized = normalizeOcr(text)
  return normalized.length > 300 ? `${normalized.slice(0, 300)}...` : normalized
}

interface LocatedElement {
  found: true
  x: number
  y: number
  grid?: ReturnType<typeof pointToGridCell>
  label?: unknown
  confidence?: unknown
}

interface ScreenGrid {
  width: number
  height: number
  columns: number
  rows: number
  cellWidth: number
  cellHeight: number
  totalCells: number
  numbering: string
  examples: Array<{ cell: number; row: number; column: number; center: { x: number; y: number } }>
}

interface GridSpec {
  columns: number
  rows: number
}

interface GridRegion {
  startCell: number
  endCell: number
  start: { cell: number; row: number; column: number }
  end: { cell: number; row: number; column: number }
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
  center: { x: number; y: number }
  grid: ScreenGrid
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function clampPct(value: unknown, fallback = 0.5): number {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.min(1, n))
}

function gridSpecFor(width: number, height: number, input: Record<string, unknown>): GridSpec {
  const targetCellPx = typeof input["targetCellPx"] === "number" ? input["targetCellPx"] : Number(input["targetCellPx"])
  if (Number.isFinite(targetCellPx) && targetCellPx > 0) {
    return {
      columns: clampInt(Math.ceil(width / targetCellPx), DEFAULT_GRID_COLUMNS, 4, 160),
      rows: clampInt(Math.ceil(height / targetCellPx), DEFAULT_GRID_ROWS, 4, 120),
    }
  }
  return {
    columns: clampInt(input["columns"], DEFAULT_GRID_COLUMNS, 4, 160),
    rows: clampInt(input["rows"], DEFAULT_GRID_ROWS, 4, 120),
  }
}

function buildGrid(width: number, height: number, columnsInput?: unknown, rowsInput?: unknown): ScreenGrid {
  const columns = clampInt(columnsInput, DEFAULT_GRID_COLUMNS, 4, 160)
  const rows = clampInt(rowsInput, DEFAULT_GRID_ROWS, 4, 120)
  const cellWidth = width / columns
  const cellHeight = height / rows
  const examples = [1, Math.ceil((columns * rows) / 2), columns * rows].map((cell) => {
    const p = gridCellToPoint(cell, width, height, columns, rows)
    return { cell, row: p.row, column: p.column, center: { x: p.x, y: p.y } }
  })
  return {
    width,
    height,
    columns,
    rows,
    cellWidth: Math.round(cellWidth * 100) / 100,
    cellHeight: Math.round(cellHeight * 100) / 100,
    totalCells: columns * rows,
    numbering: "1-based row-major: cell 1 is top-left, cells increase left-to-right, then top-to-bottom.",
    examples,
  }
}

export function resolveGridRegion(
  cellInput: unknown,
  endCellInput: unknown,
  width: number,
  height: number,
  input: Record<string, unknown> = {}
): GridRegion {
  const { columns, rows } = gridSpecFor(width, height, input)
  const total = columns * rows
  const startCell = clampInt(cellInput, 1, 1, total)
  const endCell = clampInt(endCellInput ?? startCell, startCell, 1, total)
  const a = gridCellToPoint(startCell, width, height, columns, rows)
  const b = gridCellToPoint(endCell, width, height, columns, rows)
  const minColumn = Math.min(a.column, b.column)
  const maxColumn = Math.max(a.column, b.column)
  const minRow = Math.min(a.row, b.row)
  const maxRow = Math.max(a.row, b.row)
  const cellWidth = width / columns
  const cellHeight = height / rows
  const left = Math.max(0, Math.round((minColumn - 1) * cellWidth))
  const top = Math.max(0, Math.round((minRow - 1) * cellHeight))
  const right = Math.min(width, Math.round(maxColumn * cellWidth))
  const bottom = Math.min(height, Math.round(maxRow * cellHeight))
  return {
    startCell,
    endCell,
    start: { cell: startCell, row: a.row, column: a.column },
    end: { cell: endCell, row: b.row, column: b.column },
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    center: { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) },
    grid: buildGrid(width, height, columns, rows),
  }
}

export function resolveGridPoint(
  cellInput: unknown,
  width: number,
  height: number,
  input: Record<string, unknown> = {}
): { cell: number; row: number; column: number; x: number; y: number; xOffsetPct: number; yOffsetPct: number; columns: number; rows: number } {
  const { columns, rows } = gridSpecFor(width, height, input)
  return {
    ...gridCellToPoint(cellInput, width, height, columns, rows, input["xOffsetPct"], input["yOffsetPct"]),
    columns,
    rows,
  }
}

function gridCellToPoint(
  cellInput: unknown,
  width: number,
  height: number,
  columns: number,
  rows: number,
  xOffsetPctInput?: unknown,
  yOffsetPctInput?: unknown
): { cell: number; row: number; column: number; x: number; y: number; xOffsetPct: number; yOffsetPct: number } {
  const total = columns * rows
  const cell = clampInt(cellInput, 1, 1, total)
  const zero = cell - 1
  const row = Math.floor(zero / columns) + 1
  const column = (zero % columns) + 1
  const xOffsetPct = clampPct(xOffsetPctInput, 0.5)
  const yOffsetPct = clampPct(yOffsetPctInput, 0.5)
  const x = Math.max(0, Math.min(width - 1, Math.round((column - 1 + xOffsetPct) * (width / columns))))
  const y = Math.max(0, Math.min(height - 1, Math.round((row - 1 + yOffsetPct) * (height / rows))))
  return { cell, row, column, x, y, xOffsetPct, yOffsetPct }
}

function pointToGridCell(
  x: number,
  y: number,
  width: number,
  height: number,
  columns: number,
  rows: number
): { cell: number; row: number; column: number; xOffsetPct: number; yOffsetPct: number } {
  const column = Math.max(1, Math.min(columns, Math.floor((x / width) * columns) + 1))
  const row = Math.max(1, Math.min(rows, Math.floor((y / height) * rows) + 1))
  const cell = (row - 1) * columns + column
  const cellLeft = (column - 1) * (width / columns)
  const cellTop = (row - 1) * (height / rows)
  const xOffsetPct = Math.max(0, Math.min(1, (x - cellLeft) / (width / columns)))
  const yOffsetPct = Math.max(0, Math.min(1, (y - cellTop) / (height / rows)))
  return {
    cell,
    row,
    column,
    xOffsetPct: Math.round(xOffsetPct * 100) / 100,
    yOffsetPct: Math.round(yOffsetPct * 100) / 100,
  }
}

export function hiddenGridPrompt(width: number, height: number, columns = DEFAULT_GRID_COLUMNS, rows = DEFAULT_GRID_ROWS): string {
  const grid = buildGrid(width, height, columns, rows)
  return `Hidden screen grid: ${grid.columns} columns x ${grid.rows} rows (${grid.totalCells} numbered cells). ${grid.numbering}
Each cell is about ${grid.cellWidth}x${grid.cellHeight}px. When identifying targets, prefer the numbered cell plus fine offsets inside that cell.`
}

async function locateElement(
  description: string,
  screenshot: ScreenshotData,
  imageContent: MessageContentPart,
  columns = DEFAULT_GRID_COLUMNS,
  rows = DEFAULT_GRID_ROWS
): Promise<ToolResult & { data?: LocatedElement }> {
  const provider = getProvider(config.defaultModel)
  const ocrHint = screenshot.ocrText?.trim()
    ? `\nOCR text on screen (use this to locate exact labels):\n${screenshot.ocrText.slice(0, 1500)}\n`
    : ""
  const gridNote = screenshot.gridAnnotated
    ? "The image has an internal grid overlay drawn into it for you. The user does not see this overlay.\n"
    : ""
  const prompt = `Screen: ${screenshot.width}x${screenshot.height}px
${hiddenGridPrompt(screenshot.width, screenshot.height, columns, rows)}
${gridNote}
${ocrHint}
Find this UI element: "${description}"

Carefully examine the screenshot. Return ONLY JSON (no markdown, no explanation):

If found:
{"found": true, "cell": <numbered grid cell>, "xOffsetPct": <0.0-1.0 inside cell>, "yOffsetPct": <0.0-1.0 inside cell>, "x_pct": <0.0-1.0 fraction of width>, "y_pct": <0.0-1.0 fraction of height>, "label": "<exact text/label>", "confidence": "high|medium|low"}

If not found:
{"found": false, "reason": "<why - e.g. need to scroll, wrong screen, not visible>"}

Prefer the visible grid cell and offsets when the screenshot has grid labels. x_pct/y_pct are fallback coordinates.
x_pct=0.0 is left edge, x_pct=1.0 is right edge.
y_pct=0.0 is top edge, y_pct=1.0 is bottom edge.
Target the CENTER of the clickable area.`

  let raw = ""
  for await (const chunk of provider.chat(
    [{ role: "user", content: [imageContent, { type: "text", text: prompt }] }],
    { model: config.defaultModel, maxTokens: 200, temperature: 0 }
  )) {
    if (chunk.type === "text") raw += chunk.delta
  }

  try {
    const clean = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
    const result = JSON.parse(clean) as Record<string, unknown>
    if (result["found"] === false) {
      return { success: false, error: `Element not found: ${result["reason"]}` }
    }

    let x: number
    let y: number
    const cell = Number(result["cell"])
    if (Number.isFinite(cell) && cell > 0) {
      const point = resolveGridPoint(cell, screenshot.width, screenshot.height, {
        columns,
        rows,
        xOffsetPct: result["xOffsetPct"] ?? result["x_offset_pct"] ?? result["offsetX"] ?? 0.5,
        yOffsetPct: result["yOffsetPct"] ?? result["y_offset_pct"] ?? result["offsetY"] ?? 0.5,
      })
      x = point.x
      y = point.y
    } else {
      const xPct = result["x_pct"] as number
      const yPct = result["y_pct"] as number
      if (!Number.isFinite(xPct) || !Number.isFinite(yPct)) {
        return { success: false, error: `Vision model did not return valid coordinates: ${raw.slice(0, 200)}` }
      }
      x = Math.round(Math.max(0, Math.min(1, xPct)) * screenshot.width)
      y = Math.round(Math.max(0, Math.min(1, yPct)) * screenshot.height)
    }
    return { success: true, data: { found: true, x, y, grid: pointToGridCell(x, y, screenshot.width, screenshot.height, columns, rows), label: result["label"], confidence: result["confidence"] } }
  } catch {
    return { success: false, error: `Vision model returned unparseable response: ${raw.slice(0, 200)}` }
  }
}

// â”€â”€ Native OpenAI Responses API computer use loop â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

async function runNativeComputerUse(goal: string): Promise<ToolResult> {
  if (!config.openaiApiKey) {
    return runGridComputerUse(goal)
  }

  const MAX_ITER = 25
  let previousResponseId: string | null = null
  let pendingCallId: string | null = null
  let iteration = 0

  while (iteration < MAX_ITER) {
    iteration++

    // Build request body
    let body: Record<string, unknown>

    if (previousResponseId === null) {
      // First call â€” send the task as text
      body = {
        model: "computer-use-preview",
        tools: [{ type: "computer" }],
        input: goal,
      }
    } else {
      // Continuation â€” send screenshot as output for the last computer_call
      const screenshot = await captureScreen({ quality: "high", includeOcr: false })
      body = {
        model: "computer-use-preview",
        tools: [{ type: "computer" }],
        previous_response_id: previousResponseId,
        input: [
          {
            type: "computer_call_output",
            call_id: pendingCallId,
            output: {
              type: "computer_screenshot",
              image_url: `data:image/png;base64,${screenshot.data}`,
              detail: "original", // full resolution â€” critical for coordinate accuracy
            },
          },
        ],
      }
    }

    // Call the Responses API
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.openaiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    })

    if (!res.ok) {
      const text = await res.text()
      return { success: false, error: `OpenAI Responses API error ${res.status}: ${text.slice(0, 300)}` }
    }

    const response = (await res.json()) as {
      id: string
      output?: Array<{
        type: string
        call_id?: string
        actions?: Array<Record<string, unknown>>
        content?: Array<{ type: string; text?: string }>
      }>
    }

    previousResponseId = response.id

    // Find the computer_call in the output
    const computerCall = response.output?.find((o) => o.type === "computer_call")

    if (!computerCall) {
      // No more computer calls â€” task is done
      const message = response.output?.find((o) => o.type === "message")
      const text = message?.content?.find((c) => c.type === "text")?.text ?? "Task completed."
      return { success: true, data: { result: text, iterations: iteration } }
    }

    pendingCallId = computerCall.call_id ?? null
    const actions = computerCall.actions ?? []

    // Execute each action in sequence
    for (const action of actions) {
      const type = action["type"] as string

      switch (type) {
        case "screenshot":
          // Model wants to see current state before deciding â€” we'll take one at top of next loop
          await sleep(200)
          break

        case "click":
        case "double_click": {
          const x = action["x"] as number
          const y = action["y"] as number
          const button = (action["button"] as string | undefined) ?? "left"
          await executeAutomationTool("mouse_click", { x, y, button, clickCount: type === "double_click" ? 2 : 1 })
          await sleep(120)
          break
        }

        case "move":
          await executeAutomationTool("mouse_move", {
            x: action["x"] as number,
            y: action["y"] as number,
          })
          await sleep(50)
          break

        case "type":
          await executeAutomationTool("keyboard_type", { text: action["text"] as string })
          await sleep(80)
          break

        case "keypress": {
          // keys array = modifiers, key = the main key
          const modifiers = ((action["keys"] as string[] | undefined) ?? []).map((k) => k.toLowerCase())
          const key = (action["key"] as string | undefined)?.toLowerCase() ?? ""
          const combo = [...modifiers, key].filter(Boolean).join("+")
          await executeAutomationTool("keyboard_key", { key: combo })
          await sleep(80)
          break
        }

        case "scroll": {
          const scrollY = (action["scrollY"] as number | undefined) ?? 0
          const scrollX = (action["scrollX"] as number | undefined) ?? 0
          if (scrollY !== 0 || scrollX !== 0) {
            await executeAutomationTool("scroll", {
              x: action["x"] as number,
              y: action["y"] as number,
              direction: scrollY > 0 ? "down" : "up",
              amount: Math.abs(scrollY || scrollX) || 300,
            })
            await sleep(100)
          }
          break
        }

        case "wait":
          await sleep((action["duration"] as number | undefined) ?? 500)
          break

        case "drag":
          // Drag from path[0] to path[-1] via mouse_move + click simulation
          // TODO: implement drag properly if needed
          break
      }
    }

    // Wait for UI to settle before next screenshot
    await sleep(400)
  }

  return { success: false, error: `computer_use hit max iterations (${MAX_ITER}) without completing.` }
}

async function runGridComputerUse(goal: string): Promise<ToolResult> {
  const provider = getProvider(config.defaultModel)
  const actions: Array<Record<string, unknown>> = []
  const MAX_ITER = 12

  for (let iteration = 1; iteration <= MAX_ITER; iteration++) {
    const screenshot = await captureScreen({ withGrid: true, columns: DEFAULT_GRID_COLUMNS, rows: DEFAULT_GRID_ROWS, quality: "high", includeOcr: false })
    const imageContent: MessageContentPart = {
      type: "image",
      data: screenshot.data,
      mediaType: "image/png",
    }
    const prompt = `You are controlling the user's computer with Marrow's hidden screen grid.
Goal: ${goal}

${hiddenGridPrompt(screenshot.width, screenshot.height)}
The image has an internal grid overlay drawn into it for you. The user does not see this overlay.
Use the small printed cell numbers when choosing where to inspect, move, click, scroll, or type.

Previous actions:
${actions.length ? JSON.stringify(actions.slice(-6), null, 2) : "none"}

Choose exactly one next action. Reply ONLY with JSON, no markdown.

Allowed actions:
{"action":"inspect","cell":123,"endCell":130,"question":"what is in this region?"}
{"action":"move","cell":123,"xOffsetPct":0.5,"yOffsetPct":0.5}
{"action":"click","cell":123,"xOffsetPct":0.5,"yOffsetPct":0.5,"button":"left","clickCount":1}
{"action":"type","cell":123,"text":"text to type"}
{"action":"key","key":"Enter"}
{"action":"scroll","cell":123,"direction":"down","amount":400}
{"action":"done","result":"what was accomplished"}
{"action":"fail","reason":"why it cannot be done"}

Use small grid cells for accuracy. Do not click destructive/send/purchase/delete actions unless the user's goal explicitly asked for that exact action. Prefer inspect before uncertain clicks.`

    let raw = ""
    for await (const chunk of provider.chat(
      [{ role: "user", content: [imageContent, { type: "text", text: prompt }] }],
      { model: config.defaultModel, maxTokens: 500, temperature: 0 }
    )) {
      if (chunk.type === "text") raw += chunk.delta
    }

    let next: Record<string, unknown>
    try {
      const clean = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
      next = JSON.parse(clean) as Record<string, unknown>
    } catch {
      return { success: false, error: `grid computer_use returned unparseable action: ${raw.slice(0, 300)}` }
    }

    const action = String(next["action"] ?? "")
    actions.push({ iteration, ...next })

    if (action === "done") {
      return { success: true, data: { result: String(next["result"] ?? "Task completed."), iterations: iteration, mode: "grid", actions } }
    }
    if (action === "fail") {
      return { success: false, error: String(next["reason"] ?? "grid computer_use failed"), data: { iterations: iteration, mode: "grid", actions } }
    }
    if (action === "inspect") {
      const region = resolveGridRegion(next["cell"], next["endCell"], screenshot.width, screenshot.height, next)
      actions[actions.length - 1] = { ...actions[actions.length - 1], region }
      continue
    }
    if (action === "move") {
      const point = resolveGridPoint(next["cell"], screenshot.width, screenshot.height, next)
      const result = await executeAutomationTool("mouse_move", { x: point.x, y: point.y })
      if (!result.success) return result
    } else if (action === "click") {
      const point = resolveGridPoint(next["cell"], screenshot.width, screenshot.height, next)
      const result = await executeAutomationTool("mouse_click", {
        x: point.x,
        y: point.y,
        button: (next["button"] as string | undefined) ?? "left",
        clickCount: (next["clickCount"] as number | undefined) ?? 1,
      })
      if (!result.success) return result
    } else if (action === "type") {
      const point = resolveGridPoint(next["cell"], screenshot.width, screenshot.height, next)
      const clicked = await executeAutomationTool("mouse_click", { x: point.x, y: point.y, button: "left" })
      if (!clicked.success) return clicked
      await sleep(150)
      const typed = await executeAutomationTool("keyboard_type", { text: String(next["text"] ?? "") })
      if (!typed.success) return typed
    } else if (action === "key") {
      const result = await executeAutomationTool("keyboard_key", { key: String(next["key"] ?? "") })
      if (!result.success) return result
    } else if (action === "scroll") {
      const point = resolveGridPoint(next["cell"], screenshot.width, screenshot.height, next)
      const result = await executeAutomationTool("scroll", {
        x: point.x,
        y: point.y,
        direction: String(next["direction"] ?? "down"),
        amount: (next["amount"] as number | undefined) ?? 300,
      })
      if (!result.success) return result
    } else {
      return { success: false, error: `grid computer_use chose unknown action: ${action}` }
    }

    _screenCache = null
    await sleep(450)
  }

  return { success: false, error: `grid computer_use hit max iterations (${MAX_ITER}) without completing.`, data: { mode: "grid", actions } }
}

// â”€â”€ Tool handler â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export async function executeScreenTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  try {
    if (name === "computer_use") {
      return runNativeComputerUse(input["goal"] as string)
    }

    const visualOnly = name === "screenshot"
    const screenshot = await captureScreen(visualOnly
      ? { quality: "low", includeOcr: !lowPowerMode, maxDimension: config.screenshotMaxDimension }
      : { quality: "high", includeOcr: false })
    const provider = getProvider(config.defaultModel)
    const imageContent: MessageContentPart = {
      type: "image",
      data: screenshot.data,
      mediaType: "image/png",
    }

    if (name === "screenshot") {
      const question = input["question"] as string
      const ocrSection = screenshot.ocrText?.trim()
        ? `\n\nOCR text extracted from screen:\n${screenshot.ocrText.slice(0, 2000)}`
        : ""
      const prompt = `You are analyzing a screenshot (${screenshot.width}Ã—${screenshot.height}px image pixels).${ocrSection}

${hiddenGridPrompt(screenshot.width, screenshot.height)}

Question: ${question}

Respond with:
1. Active application and window title
2. Direct, specific answer to the question â€” quote visible text verbatim
3. Any relevant button labels, form values, error messages, or page content visible
4. If elements need to be clicked: their hidden grid cell number and exact coordinates as (x, y)`

      let response = ""
      for await (const chunk of provider.chat(
        [{ role: "user", content: [imageContent, { type: "text", text: prompt }] }],
        { model: config.defaultModel, maxTokens: 1500 }
      )) {
        if (chunk.type === "text") response += chunk.delta
      }

      return { success: true, data: { answer: response, width: screenshot.width, height: screenshot.height, grid: buildGrid(screenshot.width, screenshot.height) } }
    }

    if (name === "screen_grid") {
      const spec = gridSpecFor(screenshot.width, screenshot.height, input)
      return { success: true, data: buildGrid(screenshot.width, screenshot.height, spec.columns, spec.rows) }
    }

    if (name === "grid_region") {
      return { success: true, data: resolveGridRegion(input["cell"], input["endCell"], screenshot.width, screenshot.height, input) }
    }

    if (name === "inspect_grid_cell") {
      const spec = gridSpecFor(screenshot.width, screenshot.height, input)
      const region = resolveGridRegion(input["cell"], input["endCell"], screenshot.width, screenshot.height, input)
      const visionShot = await captureScreen({ withGrid: true, columns: spec.columns, rows: spec.rows, quality: "high", includeOcr: false })
      const visionImage: MessageContentPart = {
        type: "image",
        data: visionShot.data,
        mediaType: "image/png",
      }
      const prompt = `You are inspecting only this hidden-grid screen region:
Grid: ${spec.columns} columns x ${spec.rows} rows over ${screenshot.width}x${screenshot.height}px
Cells: ${region.startCell}${region.endCell !== region.startCell ? ` through ${region.endCell}` : ""}
Pixel bounds: left=${region.left}, top=${region.top}, right=${region.right}, bottom=${region.bottom}, center=(${region.center.x}, ${region.center.y})
The image has an internal grid overlay drawn into it for you. The user does not see this overlay.

Question: ${input["question"] as string}

Look at the full screenshot, but answer ONLY about that bounded region. If text/icons/buttons are visible there, be specific. Do not click.`

      let response = ""
      for await (const chunk of provider.chat(
        [{ role: "user", content: [visionImage, { type: "text", text: prompt }] }],
        { model: config.defaultModel, maxTokens: 700, temperature: 0 }
      )) {
        if (chunk.type === "text") response += chunk.delta
      }
      return { success: true, data: { region, answer: response } }
    }

    if (name === "find_element") {
      const description = input["description"] as string
      const spec = gridSpecFor(screenshot.width, screenshot.height, input)
      const columns = spec.columns
      const rows = spec.rows
      const visionShot = await captureScreen({ withGrid: true, columns, rows, quality: "high", includeOcr: false })
      const visionImage: MessageContentPart = {
        type: "image",
        data: visionShot.data,
        mediaType: "image/png",
      }
      return locateElement(description, visionShot, visionImage, columns, rows)
    }

    if (name === "find_grid_cell") {
      const spec = gridSpecFor(screenshot.width, screenshot.height, input)
      const columns = spec.columns
      const rows = spec.rows
      const visionShot = await captureScreen({ withGrid: true, columns, rows, quality: "high", includeOcr: false })
      const visionImage: MessageContentPart = {
        type: "image",
        data: visionShot.data,
        mediaType: "image/png",
      }
      const located = await locateElement(input["description"] as string, visionShot, visionImage, columns, rows)
      if (!located.success || !located.data) return located
      return {
        success: true,
        data: {
          ...located.data.grid,
          x: located.data.x,
          y: located.data.y,
          label: located.data.label,
          confidence: located.data.confidence,
          grid: buildGrid(screenshot.width, screenshot.height, columns, rows),
        },
      }
    }

    if (name === "click_grid_cell") {
      const point = resolveGridPoint(input["cell"], screenshot.width, screenshot.height, input)
      const before = await captureActionBaseline()
      const clicked = await executeAutomationTool("mouse_click", {
        x: point.x,
        y: point.y,
        button: (input["button"] as string | undefined) ?? "left",
        clickCount: (input["clickCount"] as number | undefined) ?? 1,
      })
      if (!clicked.success) return clicked
      _screenCache = null
      const verification = await checkScreenChanged(before)
      return { success: true, data: { clicked: point, grid: { columns: point.columns, rows: point.rows, width: screenshot.width, height: screenshot.height }, verification } }
    }

    if (name === "move_grid_cell") {
      const point = resolveGridPoint(input["cell"], screenshot.width, screenshot.height, input)
      const moved = await executeAutomationTool("mouse_move", { x: point.x, y: point.y })
      if (!moved.success) return moved
      return { success: true, data: { movedTo: point, grid: { columns: point.columns, rows: point.rows, width: screenshot.width, height: screenshot.height } } }
    }

    if (name === "scroll_grid_cell") {
      const point = resolveGridPoint(input["cell"], screenshot.width, screenshot.height, input)
      const before = await captureActionBaseline()
      const scrolled = await executeAutomationTool("scroll", {
        x: point.x,
        y: point.y,
        direction: input["direction"] as string,
        amount: (input["amount"] as number | undefined) ?? 300,
      })
      if (!scrolled.success) return scrolled
      _screenCache = null
      const verification = await checkScreenChanged(before)
      return { success: true, data: { scrolledAt: point, direction: input["direction"], amount: (input["amount"] as number | undefined) ?? 300, verification } }
    }

    if (name === "type_into_grid_cell") {
      const point = resolveGridPoint(input["cell"], screenshot.width, screenshot.height, input)
      const before = await captureActionBaseline()
      const clicked = await executeAutomationTool("mouse_click", { x: point.x, y: point.y, button: "left" })
      if (!clicked.success) return clicked
      await sleep(150)
      const typed = await executeAutomationTool("keyboard_type", { text: input["text"] as string })
      if (!typed.success) return typed
      _screenCache = null
      const verification = await checkScreenChanged(before)
      return { success: true, data: { typedInto: point, textLength: String(input["text"] ?? "").length, verification } }
    }

    if (name === "click_element") {
      const visionShot = await captureScreen({ withGrid: true, columns: DEFAULT_GRID_COLUMNS, rows: DEFAULT_GRID_ROWS, quality: "high", includeOcr: false })
      const visionImage: MessageContentPart = {
        type: "image",
        data: visionShot.data,
        mediaType: "image/png",
      }
      const located = await locateElement(input["description"] as string, visionShot, visionImage)
      if (!located.success || !located.data) return located
      const before = await captureActionBaseline()
      const clicked = await executeAutomationTool("mouse_click", {
        x: located.data.x,
        y: located.data.y,
        button: (input["button"] as string | undefined) ?? "left",
        clickCount: (input["clickCount"] as number | undefined) ?? 1,
      })
      if (!clicked.success) return clicked
      _screenCache = null
      const verification = await checkScreenChanged(before)
      return { success: true, data: { clicked: located.data, verification } }
    }

    if (name === "type_into_element") {
      const visionShot = await captureScreen({ withGrid: true, columns: DEFAULT_GRID_COLUMNS, rows: DEFAULT_GRID_ROWS, quality: "high", includeOcr: false })
      const visionImage: MessageContentPart = {
        type: "image",
        data: visionShot.data,
        mediaType: "image/png",
      }
      const located = await locateElement(input["description"] as string, visionShot, visionImage)
      if (!located.success || !located.data) return located
      const before = await captureActionBaseline()
      const clicked = await executeAutomationTool("mouse_click", {
        x: located.data.x,
        y: located.data.y,
        button: "left",
      })
      if (!clicked.success) return clicked
      await sleep(150)
      const typed = await executeAutomationTool("keyboard_type", { text: input["text"] as string })
      if (!typed.success) return typed
      _screenCache = null
      const verification = await checkScreenChanged(before)
      return { success: true, data: { typedInto: located.data, textLength: String(input["text"] ?? "").length, verification } }
    }

    return { success: false, error: `Unknown screen tool: ${name}` }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}

