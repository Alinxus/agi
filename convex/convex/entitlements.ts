import { internalMutation, internalQuery } from "./_generated/server"
import { v } from "convex/values"

export const ensureDefault = internalMutation({
  args: { userId: v.id("users"), defaultPlanSlug: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("entitlements").withIndex("by_user", (q) => q.eq("userId", args.userId)).unique()
    if (existing) return existing
    const now = Date.now()
    const entitlementId = await ctx.db.insert("entitlements", {
      userId: args.userId,
      planSlug: args.defaultPlanSlug ?? "free",
      status: "active",
      whopMembershipId: undefined,
      whopProductId: undefined,
      whopPlanId: undefined,
      currentPeriodEnd: undefined,
      updatedAt: now,
    })
    return await ctx.db.get(entitlementId)
  },
})

export const get = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const entitlement = await ctx.db.query("entitlements").withIndex("by_user", (q) => q.eq("userId", args.userId)).unique()
    if (!entitlement) return null
    const plan = await ctx.db.query("plans").withIndex("by_slug", (q) => q.eq("slug", entitlement.planSlug)).unique()
    return { ...entitlement, plan }
  },
})

export const upsert = internalMutation({
  args: {
    userId: v.id("users"),
    planSlug: v.string(),
    status: v.string(),
    whopMembershipId: v.optional(v.union(v.string(), v.null())),
    whopProductId: v.optional(v.union(v.string(), v.null())),
    whopPlanId: v.optional(v.union(v.string(), v.null())),
    currentPeriodEnd: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args) => {
    const now = Date.now()
    const existing = await ctx.db.query("entitlements").withIndex("by_user", (q) => q.eq("userId", args.userId)).unique()
    const value = {
      userId: args.userId,
      planSlug: args.planSlug,
      status: args.status,
      whopMembershipId: args.whopMembershipId ?? undefined,
      whopProductId: args.whopProductId ?? undefined,
      whopPlanId: args.whopPlanId ?? undefined,
      currentPeriodEnd: args.currentPeriodEnd ?? undefined,
      updatedAt: now,
    }
    if (existing) {
      await ctx.db.patch(existing._id, value)
      return existing._id
    }
    return await ctx.db.insert("entitlements", value)
  },
})
