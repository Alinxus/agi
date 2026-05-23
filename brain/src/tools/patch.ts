// Patch tool - fuzzy find-and-replace for files.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { readFileSync, writeFileSync, existsSync } from "fs"

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length
  if (m === 0) return n; if (n === 0) return m
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i]![0] = i
  for (let j = 0; j <= n; j++) dp[0]![j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
  }
  return dp[m]![n]!
}

function similarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length)
  if (maxLen === 0) return 1
  return 1 - levenshtein(a, b) / maxLen
}

export const patchToolDefinitions: ToolDefinition[] = [
  {
    name: "patch",
    description: "Targeted find-and-replace edits in a file. Fuzzy matching tolerates whitespace and minor text differences. Use for surgical edits when you know the approximate text to change.",
    parameters: { type: "object", properties: { path: { type: "string", description: "File path to edit" }, old_string: { type: "string", description: "Text to find (fuzzy match)" }, new_string: { type: "string", description: "Text to replace it with" } }, required: ["path", "old_string", "new_string"] },
  },
]

export async function executePatchTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const path = input["path"] as string
  const oldString = input["old_string"] as string
  const newString = input["new_string"] as string
  if (!path || !oldString) return { success: false, error: "patch requires path and old_string" }
  if (!existsSync(path)) return { success: false, error: "File not found: " + path }
  const content = readFileSync(path, "utf-8")
  const exactIdx = content.indexOf(oldString)
  if (exactIdx !== -1) {
    const newContent = content.slice(0, exactIdx) + newString + content.slice(exactIdx + oldString.length)
    writeFileSync(path, newContent)
    return { success: true, data: { path, match: "exact", replaced: oldString.slice(0, 50) } }
  }
  const oldLines = oldString.split("\n").filter((l) => l.trim())
  if (oldLines.length === 0) return { success: false, error: "old_string is empty after trimming" }
  const lines = content.split("\n")
  let bestScore = 0, bestStart = -1, bestEnd = -1
  for (let i = 0; i <= lines.length - oldLines.length; i++) {
    const window = lines.slice(i, i + oldLines.length).join("\n")
    const score = similarity(window, oldString)
    if (score > bestScore) { bestScore = score; bestStart = i; bestEnd = i + oldLines.length }
  }
  if (bestScore < 0.7) {
    for (let i = 0; i < lines.length; i++) {
      const score = similarity(lines[i]!.trim(), oldLines[0]!.trim())
      if (score > bestScore) { bestScore = score; bestStart = i; bestEnd = i + 1 }
    }
  }
  if (bestScore < 0.5) return { success: false, error: "No close match found (best similarity: " + Math.round(bestScore * 100) + "%). Use read_file to check exact content." }
  const matchedText = lines.slice(bestStart, bestEnd).join("\n")
  lines.splice(bestStart, bestEnd - bestStart, newString)
  writeFileSync(path, lines.join("\n"))
  return { success: true, data: { path, match: "fuzzy (" + Math.round(bestScore * 100) + "%)", replaced: matchedText.slice(0, 50) } }
}
