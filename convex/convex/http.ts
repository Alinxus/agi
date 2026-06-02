import { httpRouter } from "convex/server"
import { httpAction } from "./_generated/server"
import { internal } from "./_generated/api"

declare const process: { env: Record<string, string | undefined> }

const http = httpRouter()

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  })
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const data = await request.json()
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function requireInternal(request: Request): Response | null {
  const expected = process.env.CONVEX_INTERNAL_SECRET
  if (!expected) return json({ error: "convex_internal_secret_not_configured" }, 500)
  const auth = request.headers.get("authorization") ?? ""
  const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : ""
  if (token !== expected) return json({ error: "unauthorized" }, 401)
  return null
}

function route(path: string, handler: (ctx: any, request: Request) => Promise<Response> | Response) {
  http.route({
    path,
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const unauthorized = requireInternal(request)
      if (unauthorized) return unauthorized
      return handler(ctx, request)
    }),
  })
}

route("/internal/auth/upsertFirebaseUser", async (ctx, request) => {
  return json(await ctx.runMutation(internal.auth.upsertFirebaseUser, await readBody(request)))
})

route("/internal/auth/getByExternalUserId", async (ctx, request) => {
  return json(await ctx.runQuery(internal.auth.getByExternalUserId, await readBody(request)))
})

route("/internal/plans/ensureDefaults", async (ctx) => {
  return json(await ctx.runMutation(internal.plans.ensureDefaults, {}))
})

route("/internal/plans/list", async (ctx) => {
  return json(await ctx.runQuery(internal.plans.list, {}))
})

route("/internal/entitlements/ensureDefault", async (ctx, request) => {
  return json(await ctx.runMutation(internal.entitlements.ensureDefault, await readBody(request)))
})

route("/internal/entitlements/get", async (ctx, request) => {
  return json(await ctx.runQuery(internal.entitlements.get, await readBody(request)))
})

route("/internal/entitlements/upsert", async (ctx, request) => {
  return json(await ctx.runMutation(internal.entitlements.upsert, await readBody(request)))
})

route("/internal/devices/mirrorDevice", async (ctx, request) => {
  return json(await ctx.runMutation(internal.devices.mirrorDevice, await readBody(request)))
})

route("/internal/devices/mirrorSession", async (ctx, request) => {
  return json(await ctx.runMutation(internal.devices.mirrorSession, await readBody(request)))
})

route("/internal/devices/validateSession", async (ctx, request) => {
  return json(await ctx.runQuery(internal.devices.validateSession, await readBody(request)))
})

route("/internal/usage/record", async (ctx, request) => {
  return json(await ctx.runMutation(internal.usage.record, await readBody(request)))
})

route("/internal/usage/summary", async (ctx, request) => {
  return json(await ctx.runQuery(internal.usage.summary, await readBody(request)))
})

route("/internal/agent/createThread", async (ctx, request) => {
  return json(await ctx.runMutation(internal.agent.createThread, await readBody(request)))
})

route("/internal/agent/sendMessage", async (ctx, request) => {
  return json(await ctx.runMutation(internal.agent.sendMessage, await readBody(request)))
})

route("/internal/agent/threadMessages", async (ctx, request) => {
  return json(await ctx.runQuery(internal.agent.threadMessages, await readBody(request)))
})

route("/internal/context/ingestFrame", async (ctx, request) => {
  return json(await ctx.runMutation(internal.context.ingestFrame, await readBody(request)))
})

route("/internal/deviceActions/enqueue", async (ctx, request) => {
  return json(await ctx.runMutation(internal.deviceActions.enqueue, await readBody(request)))
})

route("/internal/deviceActions/complete", async (ctx, request) => {
  return json(await ctx.runMutation(internal.deviceActions.complete, await readBody(request)))
})

route("/internal/memory/upsert", async (ctx, request) => {
  return json(await ctx.runMutation(internal.memory.upsert, await readBody(request)))
})

route("/internal/memory/search", async (ctx, request) => {
  return json(await ctx.runQuery(internal.memory.search, await readBody(request)))
})

export default http
