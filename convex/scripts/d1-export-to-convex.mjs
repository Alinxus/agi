#!/usr/bin/env node
import { readFile } from "node:fs/promises"

const [, , inputPath] = process.argv
const baseUrl = process.env.CONVEX_HTTP_URL
const secret = process.env.CONVEX_INTERNAL_SECRET

if (!inputPath || !baseUrl || !secret) {
  console.error("Usage: CONVEX_HTTP_URL=... CONVEX_INTERNAL_SECRET=... node scripts/d1-export-to-convex.mjs export.json")
  process.exit(1)
}

const payload = JSON.parse(await readFile(inputPath, "utf8"))

async function post(path, body) {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${await res.text()}`)
  return await res.json()
}

await post("/internal/plans/ensureDefaults", {})

for (const row of payload.users ?? []) {
  await post("/internal/auth/upsertFirebaseUser", {
    externalUserId: row.id,
    email: row.email,
    firebaseUid: row.firebase_uid,
    name: row.name,
    avatarUrl: row.avatar_url,
  })
}

console.log("Imported users and default plans. Device/session/usage import should be run after IDs are mapped from Convex export.")
