import { internalMutation, internalQuery } from "./_generated/server"
import { v } from "convex/values"

const nullableString = v.optional(v.union(v.string(), v.null()))
const nullableNumber = v.optional(v.union(v.number(), v.null()))

export const mirrorDevice = internalMutation({
  args: {
    externalId: v.string(),
    userConvexId: nullableString,
    deviceCodeHash: v.string(),
    deviceSecretHash: nullableString,
    deviceName: nullableString,
    platform: nullableString,
    status: v.string(),
    expiresAt: v.number(),
    approvedAt: nullableNumber,
  },
  handler: async (ctx, args) => {
    const now = Date.now()
    const existing = await ctx.db.query("devices").withIndex("by_external_id", (q) => q.eq("externalId", args.externalId)).unique()
    const value = {
      externalId: args.externalId,
      userId: args.userConvexId ? ctx.db.normalizeId("users", args.userConvexId) ?? undefined : undefined,
      deviceCodeHash: args.deviceCodeHash,
      deviceSecretHash: args.deviceSecretHash ?? undefined,
      deviceName: args.deviceName ?? undefined,
      platform: args.platform ?? undefined,
      status: args.status,
      expiresAt: args.expiresAt,
      approvedAt: args.approvedAt ?? undefined,
      updatedAt: now,
    }
    if (existing) {
      await ctx.db.patch(existing._id, value)
      return existing._id
    }
    return await ctx.db.insert("devices", { ...value, createdAt: now })
  },
})

export const mirrorSession = internalMutation({
  args: {
    externalId: v.string(),
    userConvexId: v.string(),
    deviceExternalId: nullableString,
    tokenHash: v.string(),
    refreshHash: v.string(),
    expiresAt: v.number(),
    refreshExpiresAt: nullableNumber,
    revokedAt: nullableNumber,
  },
  handler: async (ctx, args) => {
    const userId = ctx.db.normalizeId("users", args.userConvexId)
    if (!userId) throw new Error("invalid_user_id")
    let deviceId = undefined
    if (args.deviceExternalId) {
      const device = await ctx.db.query("devices").withIndex("by_external_id", (q) => q.eq("externalId", args.deviceExternalId!)).unique()
      deviceId = device?._id
    }
    const existing = await ctx.db.query("sessions").withIndex("by_external_id", (q) => q.eq("externalId", args.externalId)).unique()
    const value = {
      externalId: args.externalId,
      userId,
      deviceId,
      tokenHash: args.tokenHash,
      refreshHash: args.refreshHash,
      expiresAt: args.expiresAt,
      refreshExpiresAt: args.refreshExpiresAt ?? undefined,
      revokedAt: args.revokedAt ?? undefined,
    }
    if (existing) {
      await ctx.db.patch(existing._id, { ...value, lastSeenAt: Date.now() })
      return existing._id
    }
    return await ctx.db.insert("sessions", { ...value, createdAt: Date.now() })
  },
})

export const validateSession = internalQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db.query("sessions").withIndex("by_token_hash", (q) => q.eq("tokenHash", args.tokenHash)).unique()
    if (!session) return null
    const user = await ctx.db.get(session.userId)
    const device = session.deviceId ? await ctx.db.get(session.deviceId) : null
    return { session, user, device }
  },
})
