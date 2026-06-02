import { internalMutation, internalQuery } from "./_generated/server"

const DEFAULT_PLANS = [
  ["free", "Free / Hosted Starter", 0, true, 300, 2_000_000, 250_000, 100, 25_000, 60],
  ["starter", "Starter", 1900, true, 1200, 2_000_000, 300_000, 500, 250_000, 500],
  ["pro", "Pro", 4900, true, 3500, 10_000_000, 1_500_000, 2000, 1_000_000, 2000],
  ["team", "Team", 9900, true, 8000, 25_000_000, 4_000_000, 8000, 3_000_000, 8000],
] as const

export const ensureDefaults = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    for (const [
      slug,
      name,
      monthlyPriceCents,
      hostedModelEnabled,
      monthlyModelCreditCents,
      monthlyInputTokens,
      monthlyOutputTokens,
      dailyRequests,
      monthlyVoiceChars,
      dailyVoiceRequests,
    ] of DEFAULT_PLANS) {
      const existing = await ctx.db.query("plans").withIndex("by_slug", (q) => q.eq("slug", slug)).unique()
      const value = {
        slug,
        name,
        monthlyPriceCents,
        hostedModelEnabled,
        monthlyModelCreditCents,
        monthlyInputTokens,
        monthlyOutputTokens,
        dailyRequests,
        monthlyVoiceChars,
        dailyVoiceRequests,
        whopProductId: undefined,
        whopPlanId: undefined,
        createdAt: now,
      }
      if (existing) await ctx.db.patch(existing._id, value)
      else await ctx.db.insert("plans", value)
    }
    return { ok: true, count: DEFAULT_PLANS.length }
  },
})

export const list = internalQuery({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("plans").collect()
  },
})
