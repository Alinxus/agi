import { executeScreenTool, setScreenshotRequester } from "../tools/screen.js"
import { setActionExecutor } from "../tools/automation.js"
import { executeCardFlowTool, setCardFlowBroadcaster } from "../tools/card_flow.js"

const actions: Array<Record<string, unknown>> = []
const cards: Array<Record<string, unknown>> = []

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

function asRecord(value: unknown): Record<string, unknown> {
  assert(value && typeof value === "object", "Expected object")
  return value as Record<string, unknown>
}

setScreenshotRequester(async () => ({
  data: "fake-base64",
  width: 1920,
  height: 1080,
}))

setActionExecutor(async (payload) => {
  actions.push(payload as unknown as Record<string, unknown>)
  return { success: true }
})

setCardFlowBroadcaster((payload) => cards.push(payload))

const gridResult = await executeScreenTool("screen_grid", {})
assert(gridResult.success, "screen_grid should succeed")
const grid = asRecord(gridResult.data)
assert(grid["columns"] === 64, "default columns should be 64")
assert(grid["rows"] === 36, "default rows should be 36")
assert(grid["totalCells"] === 2304, "default total cells should be 2304")
assert(grid["cellWidth"] === 30, "1920/64 cell width should be 30")
assert(grid["cellHeight"] === 30, "1080/36 cell height should be 30")

const fineGrid = await executeScreenTool("screen_grid", { targetCellPx: 20 })
assert(fineGrid.success, "targetCellPx grid should succeed")
assert(asRecord(fineGrid.data)["columns"] === 96, "20px target should create 96 columns on 1920px screen")
assert(asRecord(fineGrid.data)["rows"] === 54, "20px target should create 54 rows on 1080px screen")

const region = await executeScreenTool("grid_region", { cell: 1, endCell: 66 })
assert(region.success, "grid_region should succeed")
const regionData = asRecord(region.data)
assert(regionData["left"] === 0 && regionData["top"] === 0, "region should start at top-left")
assert(regionData["right"] === 60 && regionData["bottom"] === 60, "region should cover first 2x2 cells")

const clickFirst = await executeScreenTool("click_grid_cell", { cell: 1 })
assert(clickFirst.success, "click_grid_cell cell 1 should succeed")
assert(actions.at(-1)?.["type"] === "mouse_click", "cell 1 should send mouse_click")
assert(actions.at(-1)?.["x"] === 15 && actions.at(-1)?.["y"] === 15, "cell 1 center should be 15,15")
const clickFirstData = asRecord(clickFirst.data)
const clickFirstVerification = asRecord(clickFirstData["verification"])
assert(clickFirstVerification["changed"] === false, "click_grid_cell should report unchanged when before/after screenshots match")
assert(typeof clickFirstVerification["next"] === "string", "click_grid_cell should include recovery guidance")

const clickLast = await executeScreenTool("click_grid_cell", { cell: 2304 })
assert(clickLast.success, "click_grid_cell cell 2304 should succeed")
assert(actions.at(-1)?.["x"] === 1905 && actions.at(-1)?.["y"] === 1065, "cell 2304 center should be 1905,1065")

const move = await executeScreenTool("move_grid_cell", { cell: 66 })
assert(move.success, "move_grid_cell should succeed")
assert(actions.at(-1)?.["type"] === "mouse_move", "move_grid_cell should send mouse_move")

const scroll = await executeScreenTool("scroll_grid_cell", { cell: 66, direction: "down", amount: 500 })
assert(scroll.success, "scroll_grid_cell should succeed")
assert(actions.at(-1)?.["type"] === "scroll", "scroll_grid_cell should send scroll")
assert(actions.at(-1)?.["amount"] === 500, "scroll amount should pass through")

const clickFine = await executeScreenTool("click_grid_cell", { cell: 66, xOffsetPct: 0.25, yOffsetPct: 0.75, clickCount: 2 })
assert(clickFine.success, "fine offset click should succeed")
assert(actions.at(-1)?.["x"] === 38 && actions.at(-1)?.["y"] === 53, "cell 66 fine point should be 38,53")
assert(actions.at(-1)?.["clickCount"] === 2, "clickCount should pass through")

const typed = await executeScreenTool("type_into_grid_cell", { cell: 66, text: "hello" })
assert(typed.success, "type_into_grid_cell should succeed")
assert(actions.at(-2)?.["type"] === "mouse_click", "type should click first")
assert(actions.at(-1)?.["type"] === "keyboard_type", "type should send keyboard_type")
assert(actions.at(-1)?.["text"] === "hello", "type should send expected text")
assert(asRecord(asRecord(typed.data)["verification"])["changed"] === false, "type_into_grid_cell should include a post-action change check")

const card = await executeCardFlowTool("card_flow", {
  topic: "Grid anchor",
  anchor: "point",
  targetCell: 66,
  steps: [{ type: "info", title: "Anchored", content: "This should anchor by hidden grid cell." }],
})
assert(card.success, "card_flow with targetCell should succeed")
assert(cards.at(-1)?.["targetX"] === 45 && cards.at(-1)?.["targetY"] === 45, "card targetCell should map to 45,45")

console.log("screen_grid eval passed")
