import { internalMutation, internalQuery } from "./_generated/server"
import { v } from "convex/values"

export const record = internalMutation({
  args: {
    userId: v.id("users"),
    sessionExternalId: v.optional(v.union(v.string(), v.null())),
    eventType: v.string(),
    provider: v.optional(v.union(v.string(), v.null())),
    model: v.optional(v.union(v.string(), v.null())),
    inputTokens: v.optional(v.number()),
    outputTokens: v.optional(v.number()),
    estimatedCostCents: v.optional(v.number()),
    metadata: v.optional(v.any()),
    createdAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("usageEvents", {
      userId: args.userId,
      sessionExternalId: args.sessionExternalId ?? undefined,
      eventType: args.eventType,
      provider: args.provider ?? undefined,
      model: args.model ?? undefined,
      inputTokens: args.inputTokens ?? 0,
      outputTokens: args.outputTokens ?? 0,
      estimatedCostCents: args.estimatedCostCents ?? 0,
      metadata: args.metadata,
      createdAt: args.createdAt ?? Date.now(),
    })
  },
})

export const summary = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const now = Date.now()
    const monthStart = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime()
    const dayStart = now - 24 * 60 * 60 * 1000
    const events = await ctx.db.query("usageEvents").withIndex("by_user_created", (q) => q.eq("userId", args.userId).gte("createdAt", monthStart)).collect()
    const modelEvents = events.filter((event) => event.eventType.startsWith("openai_proxy"))
    const voiceEvents = events.filter((event) => event.eventType.startsWith("deepgram_"))
    const dailyModel = modelEvents.filter((event) => event.createdAt >= dayStart)
    const dailyVoice = voiceEvents.filter((event) => event.createdAt >= dayStart)
    return {
      month: sumUsage(modelEvents),
      day: { requests: dailyModel.length },
      voice_month: {
        chars: voiceEvents.reduce((sum, event) => sum + event.inputTokens, 0),
        estimated_cost_cents: voiceEvents.reduce((sum, event) => sum + event.estimatedCostCents, 0),
        requests: voiceEvents.length,
      },
      voice_day: { requests: dailyVoice.length },
    }
  },
})

function sumUsage(events: Array<{ inputTokens: number; outputTokens: number; estimatedCostCents: number }>) {
  return {
    input_tokens: events.reduce((sum, event) => sum + event.inputTokens, 0),
    output_tokens: events.reduce((sum, event) => sum + event.outputTokens, 0),
    estimated_cost_cents: events.reduce((sum, event) => sum + event.estimatedCostCents, 0),
    requests: events.length,
  }
}
