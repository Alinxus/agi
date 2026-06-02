import { internalMutation, internalQuery } from "./_generated/server"
import { v } from "convex/values"

export const upsert = internalMutation({
  args: {
    userId: v.string(),
    memoryType: v.string(),
    contentRedacted: v.string(),
    source: v.optional(v.string()),
    confidence: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = ctx.db.normalizeId("users", args.userId)
    if (!userId) throw new Error("invalid_user_id")
    const now = Date.now()
    return await ctx.db.insert("memoryItems", {
      userId,
      memoryType: args.memoryType,
      contentRedacted: args.contentRedacted,
      source: args.source ?? "cloud_brain",
      confidence: args.confidence ?? 0.8,
      status: "active",
      createdAt: now,
      updatedAt: now,
    })
  },
})

export const search = internalQuery({
  args: { userId: v.string(), query: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const userId = ctx.db.normalizeId("users", args.userId)
    if (!userId) return []
    const query = args.query.toLowerCase()
    const rows = await ctx.db.query("memoryItems").withIndex("by_user_type", (q) => q.eq("userId", userId)).collect()
    return rows
      .filter((row) => row.status === "active" && row.contentRedacted.toLowerCase().includes(query))
      .slice(0, args.limit ?? 10)
  },
})
