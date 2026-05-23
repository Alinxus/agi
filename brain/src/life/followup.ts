export interface FollowupSuggestion {
  question: string
  reason: string
  confidence: number
}

const STOP_WORDS = new Set([
  "about", "after", "again", "also", "because", "being", "could", "doing", "going", "have", "just", "like",
  "need", "really", "should", "that", "their", "there", "thing", "think", "this", "want", "with", "would",
])

export function suggestFollowupQuestion(text: string): FollowupSuggestion {
  const cleaned = text.replace(/\s+/g, " ").trim()
  if (cleaned.length < 20) {
    return { question: "", reason: "not enough conversational signal", confidence: 0.1 }
  }

  const lower = cleaned.toLowerCase()
  if (/[?]\s*$/.test(cleaned)) {
    return { question: "", reason: "the last turn is already a question", confidence: 0.2 }
  }

  if (/\b(blocked|stuck|broken|error|failing|failed|can't|cannot|wont|won't)\b/.test(lower)) {
    return {
      question: "What's the exact blocker on screen right now?",
      reason: "the conversation mentions a blocker",
      confidence: 0.82,
    }
  }

  if (/\b(not sure|decide|choice|choose|option|maybe|which way|what if)\b/.test(lower)) {
    return {
      question: "What matters most for this decision: speed, quality, money, or risk?",
      reason: "the user is deciding between options",
      confidence: 0.78,
    }
  }

  if (/\b(todo|to do|need to|should|follow up|email|call|send|schedule|book|review|finish|ship)\b/.test(lower)) {
    return {
      question: "Which follow-up should I capture first, and does it have a deadline?",
      reason: "the conversation contains a possible commitment",
      confidence: 0.76,
    }
  }

  if (/\b(overwhelmed|tired|stressed|anxious|frustrated|annoyed|burned out|burnt out)\b/.test(lower)) {
    return {
      question: "Do you want me to solve the next step, shrink it, or just stay with you for a minute?",
      reason: "the user may need support or reduced surface area",
      confidence: 0.74,
    }
  }

  if (/\b(build|design|product|app|feature|roadmap|prototype|ship|launch)\b/.test(lower)) {
    return {
      question: "What's the smallest version of this that would still feel impressive?",
      reason: "the user is shaping a project or product",
      confidence: 0.72,
    }
  }

  const topic = inferTopic(cleaned)
  return {
    question: topic ? `What would make ${topic} feel done?` : "What would make this feel done?",
    reason: "fallback completion-oriented follow-up",
    confidence: topic ? 0.58 : 0.45,
  }
}

function inferTopic(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3 && !STOP_WORDS.has(w))

  const counts = new Map<string, number>()
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0]?.[0] ?? ""
  return best ? `the ${best} thread` : ""
}
