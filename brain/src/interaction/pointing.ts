export const POINTING_INSTRUCTION = [
  "[Cursor pointing available: when answering a screen or UI question and a concrete visible target would help,",
  "end the final answer with exactly one hidden coordinate tag like [POINT:123,456:short label] or [POINT:123,456:short label:screen1].",
  "Use screenshot pixel coordinates. Do not add the tag unless pointing is genuinely useful.",
  "Keep the spoken/displayed answer natural; the tag will be removed before the user sees it.]",
].join(" ")

export function extractPointTarget(text: string): {
  text: string
  point?: { x: number; y: number; label?: string }
} {
  const match = text.match(/\s*\[POINT:\s*(?:(none)|(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?::([^\]\n:]+))?(?::screen\d+)?)\s*\]\s*$/i)
  if (!match || match.index === undefined) return { text }
  const cleanText = text.slice(0, match.index).trim()
  if (match[1]) return { text: cleanText }
  const x = Number(match[2])
  const y = Number(match[3])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { text }
  const label = match[4]?.trim()
  return {
    text: cleanText,
    point: {
      x: Math.round(x),
      y: Math.round(y),
      ...(label ? { label } : {}),
    },
  }
}
