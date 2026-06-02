import { internalMutation } from "./_generated/server"
import { v } from "convex/values"

export const enqueue = internalMutation({
  args: {
    userId: v.string(),
    deviceExternalId: v.optional(v.union(v.string(), v.null())),
    actionId: v.string(),
    actionType: v.string(),
    payload: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const userId = ctx.db.normalizeId("users", args.userId)
    if (!userId) throw new Error("invalid_user_id")
    const now = Date.now()
    return await ctx.db.insert("actionRequests", {
      userId,
      deviceExternalId: args.deviceExternalId ?? undefined,
      actionId: args.actionId,
      actionType: args.actionType,
      payload: args.payload,
      status: "queued",
      createdAt: now,
      updatedAt: now,
    })
  },
})

export const complete = internalMutation({
  args: {
    userId: v.string(),
    actionId: v.string(),
    success: v.boolean(),
    error: v.optional(v.union(v.string(), v.null())),
    payload: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const userId = ctx.db.normalizeId("users", args.userId)
    if (!userId) throw new Error("invalid_user_id")
    const request = await ctx.db.query("actionRequests").withIndex("by_action_id", (q) => q.eq("actionId", args.actionId)).unique()
    if (request) {
      await ctx.db.patch(request._id, { status: args.success ? "done" : "failed", updatedAt: Date.now() })
    }
    return await ctx.db.insert("actionResults", {
      userId,
      actionId: args.actionId,
      success: args.success,
      error: args.error ?? undefined,
      payload: args.payload,
      createdAt: Date.now(),
    })
  },
})
