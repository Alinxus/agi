import { internalMutation } from "./_generated/server"
import { v } from "convex/values"

export const ingestFrame = internalMutation({
  args: {
    userId: v.string(),
    deviceExternalId: v.optional(v.union(v.string(), v.null())),
    sessionExternalId: v.optional(v.union(v.string(), v.null())),
    signalType: v.string(),
    value: v.string(),
    source: v.string(),
    createdAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = ctx.db.normalizeId("users", args.userId)
    if (!userId) throw new Error("invalid_user_id")
    return await ctx.db.insert("contextFrames", {
      userId,
      deviceExternalId: args.deviceExternalId ?? undefined,
      sessionExternalId: args.sessionExternalId ?? undefined,
      signalType: args.signalType,
      value: args.value.slice(0, 24_000),
      source: args.source,
      createdAt: args.createdAt ?? Date.now(),
    })
  },
})
