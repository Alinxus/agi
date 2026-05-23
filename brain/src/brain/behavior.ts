// Self-regulation state machine: TTS silence, passive listen, attention filter, snooze

export type AttentionFilter = "all" | "directed" | "mute"

class BehaviorController {
  silenceUntil = 0
  snoozeUntil  = 0
  conversationHoldUntil = 0
  conversationHoldReason = ""

  passiveActive = false
  passiveUntil  = 0
  passiveGoal   = ""
  passiveBuffer: string[] = []

  // Default to open mode — responds to all speech. User can switch to "directed"
  // (wake-word required) via set_attention_filter() for ambient/background use.
  attentionFilter: AttentionFilter = "all"
  readonly triggerWords = ["marrow", "hey marrow", "mero", "hey mero", "narrow", "hey narrow", "mario", "hey mario", "marro", "harrow", "martin", "hey martin", "marco", "hey marco", "mark", "hey mark", "maro", "mayo", "arrow"]

  get isSilenced(): boolean { return Date.now() < this.silenceUntil }
  get isSnoozed():  boolean { return Date.now() < this.snoozeUntil }
  get isConversationHoldActive(): boolean {
    return Date.now() < this.conversationHoldUntil
  }

  silence(sec: number): void  { this.silenceUntil = Date.now() + sec * 1000 }
  unsilence(): void            { this.silenceUntil = 0 }
  snooze(sec: number): void   { this.snoozeUntil  = Date.now() + sec * 1000 }
  unsnooze(): void             { this.snoozeUntil  = 0 }

  setAttentionFilter(mode: AttentionFilter): void { this.attentionFilter = mode }

  hasTriggerWord(text: string): boolean {
    const lower = text.toLowerCase()
    return this.triggerWords.some((w) => lower.includes(w))
  }

  stripTriggerWord(text: string): string {
    let cleaned = text.trim()
    for (const trigger of [...this.triggerWords].sort((a, b) => b.length - a.length)) {
      const escaped = trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")
      cleaned = cleaned.replace(new RegExp(`^\\s*(?:${escaped})\\s*[:,\\-]?\\s*`, "i"), "")
    }
    return cleaned.trim() || text.trim()
  }

  startConversationHold(sec = 75, reason = "voice conversation"): void {
    this.conversationHoldUntil = Date.now() + sec * 1000
    this.conversationHoldReason = reason
  }

  extendConversationHold(sec = 75): void {
    if (this.isConversationHoldActive) {
      this.conversationHoldUntil = Date.now() + sec * 1000
    }
  }

  endConversationHold(): void {
    this.conversationHoldUntil = 0
    this.conversationHoldReason = ""
  }

  isConversationEndCommand(text: string): boolean {
    const cleaned = this.stripTriggerWord(text).toLowerCase().replace(/[.!?]+$/g, "").trim()
    return /^(?:that'?s all|never mind|stop listening|stop talking|go quiet|mute|bye|goodbye|thanks(?:,|\s+)?(?:that'?s all)?|i'?m good)$/.test(cleaned)
  }

  shouldProcessTranscription(text: string): boolean {
    if (this.attentionFilter === "mute") return false
    if (this.attentionFilter === "all")  return true
    if (this.hasTriggerWord(text)) return true
    return this.isConversationHoldActive
  }

  isSafeLocalVoiceCommand(text: string): boolean {
    const cleaned = this.stripTriggerWord(text).toLowerCase().replace(/[^\w\s]/g, " ").replace(/\s+/g, " ").trim()
    if (!cleaned) return false
    if (/\b(?:send|email|delete|remove|buy|pay|purchase|submit|publish|post|call|message|deploy|transfer)\b/.test(cleaned)) return false
    if (/^(?:open|launch|start|focus|switch to)\s+[a-z0-9][a-z0-9 ._-]{1,40}$/.test(cleaned)) return true
    if (/^(?:stop|pause|be quiet|mute|snooze|stop talking|stop listening)$/.test(cleaned)) return true
    return false
  }

  startPassiveListen(sec: number, goal: string): void {
    this.passiveActive = true
    this.passiveUntil  = Date.now() + sec * 1000
    this.passiveGoal   = goal
    this.passiveBuffer = []
  }

  addToPassiveBuffer(text: string): void {
    this.passiveBuffer.push(text)
    if (Date.now() >= this.passiveUntil) this.passiveActive = false
  }

  isPassiveExpired(): boolean {
    return this.passiveActive && Date.now() >= this.passiveUntil
  }

  stopPassiveListen(): { goal: string; transcript: string } {
    const result = { goal: this.passiveGoal, transcript: this.passiveBuffer.join("\n") }
    this.passiveActive = false
    this.passiveBuffer = []
    this.passiveGoal   = ""
    this.passiveUntil  = 0
    return result
  }

  snapshot() {
    const now = Date.now()
    return {
      silenced:             this.isSilenced,
      silencedRemainingMin: this.isSilenced ? Math.round((this.silenceUntil - now) / 6000) / 10 : 0,
      snoozed:              this.isSnoozed,
      snoozedRemainingMin:  this.isSnoozed  ? Math.round((this.snoozeUntil  - now) / 6000) / 10 : 0,
      passiveListenActive:  this.passiveActive,
      passiveRemainingMin:  this.passiveActive ? Math.round((this.passiveUntil - now) / 6000) / 10 : 0,
      passiveGoal:          this.passiveGoal,
      passiveWordCount:     this.passiveBuffer.join(" ").split(/\s+/).filter(Boolean).length,
      attentionFilter:      this.attentionFilter,
      conversationHoldActive: this.isConversationHoldActive,
      conversationHoldRemainingSec: this.isConversationHoldActive ? Math.round((this.conversationHoldUntil - now) / 1000) : 0,
      conversationHoldReason: this.conversationHoldReason,
    }
  }
}

export const behavior = new BehaviorController()
