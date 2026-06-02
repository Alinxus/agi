const CODE_BLOCK_RX = /```[\s\S]*?```/g

export function cleanAssistantTextForDisplay(text: string): string {
  let out = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")

  out = out
    .replace(/\s*\[POINT:[^\]\n]*\]\s*/gi, " ")
    .replace(/\[Cursor pointing available:[\s\S]*?user sees it\.?\]/gi, "")
    .replace(/\[Voice conversation mode:[^\]]*\]/gi, "")
    .replace(/\[(?:Current context|Active file|User redirect|System|Redirecting)[^\]]*\]/gi, "")
    .replace(/\[\d+\s+steps?\s+remaining\]/gi, "")

  out = out
    .replace(/^\s*(?:start\s+){1,3}(?:before\s+)?(?:response|answer)\s*[:.\-–—]?\s*/i, "")
    .replace(/^\s*(?:assistant\s+)?(?:final\s+)?(?:response|answer)\s*[:.\-–—]\s*/i, "")
    .replace(/^\s*(?:BEGIN|START)_?(?:RESPONSE|ANSWER)\s*[:.\-–—]?\s*/i, "")
    .replace(/\s*(?:END)_?(?:RESPONSE|ANSWER)\s*$/i, "")

  return compactText(out)
}

export function formatAssistantTextForSpeech(text: string): string {
  let out = cleanAssistantTextForDisplay(text)

  out = out.replace(CODE_BLOCK_RX, (block) => {
    const body = block
      .replace(/^```[^\n]*\n?/, "")
      .replace(/```\s*$/, "")
      .trim()
    return body ? " I included a code block in the response. " : " "
  })

  out = out
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*\d+[\.)]\s+/gm, "")
    .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/https?:\/\/\S+/gi, "the link")

  out = pronounceCodeTokens(out)
  out = out
    .replace(/[{}[\]<>]/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")

  return compactText(out)
}

function pronounceCodeTokens(text: string): string {
  return text
    .replace(/\.tsx\b/gi, " dot tee ess ex")
    .replace(/\.ts\b/gi, " dot tee ess")
    .replace(/\.jsx\b/gi, " dot jay ess ex")
    .replace(/\.js\b/gi, " dot jay ess")
    .replace(/\.csproj\b/gi, " dot C sharp project")
    .replace(/\.cs\b/gi, " dot C sharp")
    .replace(/\.json\b/gi, " dot jay son")
    .replace(/\.xaml\b/gi, " dot zamel")
    .replace(/\.xml\b/gi, " dot X M L")
    .replace(/\.env\b/gi, " dot env")
    .replace(/\.md\b/gi, " dot markdown")
    .replace(/\.py\b/gi, " dot pie")
}

function compactText(text: string): string {
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim()
}
