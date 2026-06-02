import { internalMutation, internalQuery } from "./_generated/server"
import { v } from "convex/values"

const nullableString = v.optional(v.union(v.string(), v.null()))

export const upsertFirebaseUser = internalMutation({
  args: {
    externalUserId: v.string(),
    email: nullableString,
    firebaseUid: nullableString,
    name: nullableString,
    avatarUrl: nullableString,
  },
  handler: async (ctx, args) => {
    const now = Date.now()
    const existing =
      (args.firebaseUid
        ? await ctx.db.query("users").withIndex("by_firebase_uid", (q) => q.eq("firebaseUid", args.firebaseUid ?? undefined)).unique()
        : null) ??
      (args.email
        ? await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", args.email ?? undefined)).unique()
        : null)

    const patch = {
      externalUserId: args.externalUserId,
      email: args.email ?? undefined,
      firebaseUid: args.firebaseUid ?? undefined,
      authProvider: "firebase",
      name: args.name ?? undefined,
      avatarUrl: args.avatarUrl ?? undefined,
      updatedAt: now,
    }

    if (existing) {
      await ctx.db.patch(existing._id, patch)
      return { userId: existing._id }
    }

    const userId = await ctx.db.insert("users", {
      ...patch,
      whopUserId: undefined,
      createdAt: now,
    })
    return { userId }
  },
})

export const getAccount = internalQuery({
  args: { firebaseUid: nullableString, email: nullableString },
  handler: async (ctx, args) => {
    const user =
      (args.firebaseUid
        ? await ctx.db.query("users").withIndex("by_firebase_uid", (q) => q.eq("firebaseUid", args.firebaseUid ?? undefined)).unique()
        : null) ??
      (args.email
        ? await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", args.email ?? undefined)).unique()
        : null)
    return user ? { user } : null
  },
})

export const getByExternalUserId = internalQuery({
  args: { externalUserId: v.string() },
  handler: async (ctx, args) => {
    const user = await ctx.db.query("users").withIndex("by_external_user_id", (q) => q.eq("externalUserId", args.externalUserId)).unique()
    return user ? { user } : null
  },
})
