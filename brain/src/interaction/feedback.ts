import type { OutcomeEventRecord } from "../spine/db.js"

export interface NaturalFeedback {
  reaction: OutcomeEventRecord["userReaction"]
  usefulnessScore: number
  reply: string
  consume: boolean
}

export function classifyNaturalFeedback(text: string): NaturalFeedback | null {
  const cleaned = text.toLowerCase().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim()
  if (!cleaned) return null

  if (/^(?:thanks|thank you|thx|nice|perfect|great|that helped|helpful|works|worked|good|good job|exactly|yes that|that is right|that's right|looks good)(?:\s+marrow)?$/.test(cleaned)) {
    return { reaction: "accepted", usefulnessScore: 0.95, reply: "Good. I’ll treat that pattern as useful.", consume: true }
  }

  if (/^(?:not useful|unhelpful|bad|wrong|that's wrong|that is wrong|nope wrong|not right|missed it|you missed it|you misunderstood|incorrect)$/.test(cleaned)) {
    return { reaction: "rejected", usefulnessScore: 0.1, reply: "Got it. I’ll mark that outcome as not useful.", consume: true }
  }

  if (/^(?:no|nah|nope),?\s+/.test(cleaned) || /\b(?:you misunderstood|that's not what i meant|that is not what i meant|wrong because|incorrect because)\b/.test(cleaned)) {
    return { reaction: "corrected", usefulnessScore: 0.25, reply: "Got the correction. I’ll use it to adjust the next attempt.", consume: false }
  }

  if (/^(?:i changed it|i edited it|edited|fixed it myself|i had to edit)\b/.test(cleaned)) {
    return { reaction: "edited", usefulnessScore: 0.55, reply: "Noted. I’ll count that as partly useful but needing revision.", consume: true }
  }

  return null
}
