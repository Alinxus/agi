import { defineSchema, defineTable } from "convex/server"
import { v } from "convex/values"

const metadata = v.optional(v.any())

export default defineSchema({
  users: defineTable({
    externalUserId: v.optional(v.string()),
    email: v.optional(v.string()),
    firebaseUid: v.optional(v.string()),
    whopUserId: v.optional(v.string()),
    authProvider: v.string(),
    name: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_external_user_id", ["externalUserId"])
    .index("by_firebase_uid", ["firebaseUid"])
    .index("by_email", ["email"])
    .index("by_whop_user", ["whopUserId"]),

  devices: defineTable({
    externalId: v.string(),
    userId: v.optional(v.id("users")),
    deviceCodeHash: v.string(),
    deviceSecretHash: v.optional(v.string()),
    deviceName: v.optional(v.string()),
    platform: v.optional(v.string()),
    status: v.string(),
    expiresAt: v.number(),
    approvedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_external_id", ["externalId"])
    .index("by_code_hash", ["deviceCodeHash"])
    .index("by_user", ["userId"]),

  sessions: defineTable({
    externalId: v.string(),
    userId: v.id("users"),
    deviceId: v.optional(v.id("devices")),
    tokenHash: v.string(),
    refreshHash: v.string(),
    expiresAt: v.number(),
    refreshExpiresAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    lastSeenAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_external_id", ["externalId"])
    .index("by_token_hash", ["tokenHash"])
    .index("by_refresh_hash", ["refreshHash"])
    .index("by_user", ["userId"]),

  plans: defineTable({
    slug: v.string(),
    name: v.string(),
    monthlyPriceCents: v.number(),
    hostedModelEnabled: v.boolean(),
    monthlyModelCreditCents: v.number(),
    monthlyInputTokens: v.number(),
    monthlyOutputTokens: v.number(),
    dailyRequests: v.number(),
    monthlyVoiceChars: v.number(),
    dailyVoiceRequests: v.number(),
    whopProductId: v.optional(v.string()),
    whopPlanId: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_slug", ["slug"]),

  entitlements: defineTable({
    userId: v.id("users"),
    planSlug: v.string(),
    status: v.string(),
    whopMembershipId: v.optional(v.string()),
    whopProductId: v.optional(v.string()),
    whopPlanId: v.optional(v.string()),
    currentPeriodEnd: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  usageEvents: defineTable({
    userId: v.id("users"),
    sessionExternalId: v.optional(v.string()),
    eventType: v.string(),
    provider: v.optional(v.string()),
    model: v.optional(v.string()),
    inputTokens: v.number(),
    outputTokens: v.number(),
    estimatedCostCents: v.number(),
    metadata,
    createdAt: v.number(),
  })
    .index("by_user_created", ["userId", "createdAt"])
    .index("by_user_event_created", ["userId", "eventType", "createdAt"]),

  conversations: defineTable({
    userId: v.id("users"),
    deviceExternalId: v.optional(v.string()),
    title: v.optional(v.string()),
    source: v.string(),
    privacyMode: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    deletedAt: v.optional(v.number()),
  }).index("by_user_updated", ["userId", "updatedAt"]),

  messages: defineTable({
    conversationId: v.id("conversations"),
    userId: v.id("users"),
    role: v.string(),
    contentRedacted: v.optional(v.string()),
    contentRef: v.optional(v.string()),
    model: v.optional(v.string()),
    tokenInput: v.number(),
    tokenOutput: v.number(),
    createdAt: v.number(),
    deletedAt: v.optional(v.number()),
  }).index("by_conversation_created", ["conversationId", "createdAt"]),

  agentThreads: defineTable({
    userId: v.id("users"),
    deviceExternalId: v.optional(v.string()),
    conversationId: v.optional(v.id("conversations")),
    status: v.string(),
    summary: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user_updated", ["userId", "updatedAt"]),

  agentMessages: defineTable({
    threadId: v.id("agentThreads"),
    userId: v.id("users"),
    role: v.string(),
    content: v.string(),
    model: v.optional(v.string()),
    metadata,
    createdAt: v.number(),
  }).index("by_thread_created", ["threadId", "createdAt"]),

  tasks: defineTable({
    userId: v.id("users"),
    conversationId: v.optional(v.id("conversations")),
    title: v.string(),
    status: v.string(),
    priority: v.number(),
    source: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  }).index("by_user_status", ["userId", "status"]),

  toolRuns: defineTable({
    userId: v.id("users"),
    conversationId: v.optional(v.id("conversations")),
    messageId: v.optional(v.id("messages")),
    toolName: v.string(),
    status: v.string(),
    inputRedacted: metadata,
    outputRedacted: metadata,
    risk: v.optional(v.string()),
    durationMs: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_user_created", ["userId", "createdAt"]),

  memoryItems: defineTable({
    userId: v.id("users"),
    memoryType: v.string(),
    contentRedacted: v.string(),
    source: v.string(),
    confidence: v.number(),
    status: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    deletedAt: v.optional(v.number()),
  }).index("by_user_type", ["userId", "memoryType"]),

  contextFrames: defineTable({
    userId: v.id("users"),
    deviceExternalId: v.optional(v.string()),
    sessionExternalId: v.optional(v.string()),
    signalType: v.string(),
    value: v.string(),
    source: v.string(),
    createdAt: v.number(),
  }).index("by_user_created", ["userId", "createdAt"]),

  actionRequests: defineTable({
    userId: v.id("users"),
    deviceExternalId: v.optional(v.string()),
    actionId: v.string(),
    actionType: v.string(),
    payload: metadata,
    status: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_action_id", ["actionId"])
    .index("by_user_status", ["userId", "status"]),

  actionResults: defineTable({
    actionId: v.string(),
    userId: v.id("users"),
    success: v.boolean(),
    error: v.optional(v.string()),
    payload: metadata,
    createdAt: v.number(),
  }).index("by_action_id", ["actionId"]),

  appReleases: defineTable({
    channelSlug: v.string(),
    platform: v.string(),
    version: v.string(),
    artifactUrl: v.string(),
    sha256: v.optional(v.string()),
    notes: v.optional(v.string()),
    minSupportedVersion: v.optional(v.string()),
    rolloutPercent: v.number(),
    createdAt: v.number(),
    publishedAt: v.optional(v.number()),
  }).index("by_platform_channel", ["platform", "channelSlug", "version"]),

  feedbackEvents: defineTable({
    userId: v.id("users"),
    kind: v.string(),
    message: v.string(),
    metadata,
    createdAt: v.number(),
  }).index("by_user_created", ["userId", "createdAt"]),

  consentRecords: defineTable({
    userId: v.id("users"),
    consentType: v.string(),
    status: v.string(),
    source: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user_type", ["userId", "consentType"]),

  telemetryEvents: defineTable({
    userId: v.id("users"),
    sessionExternalId: v.optional(v.string()),
    eventName: v.string(),
    severity: v.string(),
    platform: v.optional(v.string()),
    appVersion: v.optional(v.string()),
    metadata,
    createdAt: v.number(),
  }).index("by_user_created", ["userId", "createdAt"]),
})
