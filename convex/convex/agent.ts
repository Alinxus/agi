import { internalMutation, internalQuery } from "./_generated/server"
import { v } from "convex/values"

const nullableString = v.optional(v.union(v.string(), v.null()))

export const createThread = internalMutation({
  args: {
    userId: v.string(),
    deviceExternalId: nullableString,
    conversationId: nullableString,
  },
  handler: async (ctx, args) => {
    const userId = ctx.db.normalizeId("users", args.userId)
    if (!userId) throw new Error("invalid_user_id")
    const now = Date.now()
    return await ctx.db.insert("agentThreads", {
      userId,
      deviceExternalId: args.deviceExternalId ?? undefined,
      conversationId: args.conversationId ? ctx.db.normalizeId("conversations", args.conversationId) ?? undefined : undefined,
      status: "active",
      summary: undefined,
      createdAt: now,
      updatedAt: now,
    })
  },
})

export const sendMessage = internalMutation({
  args: {
    userId: v.string(),
    threadId: nullableString,
    deviceExternalId: nullableString,
    role: v.string(),
    content: v.string(),
    model: nullableString,
    metadata: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const userId = ctx.db.normalizeId("users", args.userId)
    if (!userId) throw new Error("invalid_user_id")
    const now = Date.now()
    let threadId = args.threadId ? ctx.db.normalizeId("agentThreads", args.threadId) : null
    if (!threadId) {
      threadId = await ctx.db.insert("agentThreads", {
        userId,
        deviceExternalId: args.deviceExternalId ?? undefined,
        conversationId: undefined,
        status: "active",
        summary: undefined,
        createdAt: now,
        updatedAt: now,
      })
    }
    const messageId = await ctx.db.insert("agentMessages", {
      threadId,
      userId,
      role: args.role,
      content: args.content,
      model: args.model ?? undefined,
      metadata: args.metadata,
      createdAt: now,
    })
    await ctx.db.patch(threadId, { updatedAt: now })
    return { threadId, messageId }
  },
})

export const threadMessages = internalQuery({
  args: { threadId: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const threadId = ctx.db.normalizeId("agentThreads", args.threadId)
    if (!threadId) return []
    const messages = await ctx.db.query("agentMessages").withIndex("by_thread_created", (q) => q.eq("threadId", threadId)).collect()
    return messages.slice(-(args.limit ?? 24))
  },
})
