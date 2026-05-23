// Music and media control via Spotify Web API.
// Fallback: sends media key automation actions via the shell connection.
// Setup in ~/.marrow/.env:
//   SPOTIFY_CLIENT_ID=...
//   SPOTIFY_CLIENT_SECRET=...
//   SPOTIFY_REFRESH_TOKEN=...   ← run: node dist/tools/media.js --setup

import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

const API = "https://api.spotify.com/v1"
const TOKEN_URL = "https://accounts.spotify.com/api/token"

let mediaKeyExecutor: ((key: string) => Promise<void>) | null = null

export function setMediaKeyExecutor(fn: (key: string) => Promise<void>): void {
  mediaKeyExecutor = fn
}

function spotifyCreds() {
  return {
    clientId:     process.env.SPOTIFY_CLIENT_ID ?? "",
    clientSecret: process.env.SPOTIFY_CLIENT_SECRET ?? "",
    refreshToken: process.env.SPOTIFY_REFRESH_TOKEN ?? "",
  }
}

async function getAccessToken(): Promise<string | null> {
  const { clientId, clientSecret, refreshToken } = spotifyCreds()
  if (!clientId || !clientSecret || !refreshToken) return null

  try {
    const b64 = Buffer.from(`${clientId}:${clientSecret}`).toString("base64")
    const resp = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${b64}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
    })
    if (!resp.ok) return null
    const data = await resp.json() as { access_token?: string }
    return data.access_token ?? null
  } catch {
    return null
  }
}

async function spotify(
  method: string,
  path: string,
  opts: { json?: unknown; params?: Record<string, string> } = {}
): Promise<Record<string, unknown> | null> {
  const token = await getAccessToken()
  if (!token) return null

  let url = `${API}${path}`
  if (opts.params) url += "?" + new URLSearchParams(opts.params)

  try {
    const resp = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(opts.json ? { "Content-Type": "application/json" } : {}),
      },
      ...(opts.json ? { body: JSON.stringify(opts.json) } : {}),
    })
    if (resp.status === 204) return {}
    if (!resp.ok) return null
    return await resp.json() as Record<string, unknown>
  } catch {
    return null
  }
}

async function mediaKey(key: string): Promise<string> {
  if (mediaKeyExecutor) {
    try {
      await mediaKeyExecutor(key)
      return `Media key: ${key}`
    } catch {}
  }
  return `[media] No shell connected for media key ${key}. Configure Spotify for full control.`
}

function notConfiguredMsg(): string {
  return (
    "[media] Spotify not configured. Set SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, " +
    "SPOTIFY_REFRESH_TOKEN in ~/.marrow/.env."
  )
}

export const mediaToolDefinitions: ToolDefinition[] = [
  {
    name: "media_play_pause",
    description: "Play or pause music (Spotify or system media keys).",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "media_next",
    description: "Skip to the next track.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "media_prev",
    description: "Go back to the previous track.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "media_search_play",
    description: "Search Spotify for a track, artist, or playlist and play it.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Track name, artist, or playlist to search for" },
      },
      required: ["query"],
    },
  },
  {
    name: "media_current_track",
    description: "Get the currently playing track from Spotify.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "media_volume",
    description: "Set Spotify playback volume (0–100).",
    parameters: {
      type: "object",
      properties: {
        percent: { type: "number", description: "Volume level 0–100" },
      },
      required: ["percent"],
    },
  },
  {
    name: "media_queue",
    description: "Add a track to the Spotify playback queue.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Track name to search for and queue" },
      },
      required: ["query"],
    },
  },
]

export async function executeMediaTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  if (name === "media_play_pause") {
    const token = await getAccessToken()
    if (token) {
      const state = await spotify("GET", "/me/player") as Record<string, unknown> | null
      const isPlaying = state?.is_playing === true
      const result = await spotify("PUT", isPlaying ? "/me/player/pause" : "/me/player/play")
      return { success: true, data: { status: result !== null ? (isPlaying ? "paused" : "playing") : "error" } }
    }
    return { success: true, data: { status: await mediaKey("playpause") } }
  }

  if (name === "media_next") {
    const token = await getAccessToken()
    if (token) {
      const r = await spotify("POST", "/me/player/next")
      return { success: r !== null, data: { status: "skipped" }, ...(r === null ? { error: "Spotify skip failed" } : {}) }
    }
    return { success: true, data: { status: await mediaKey("nexttrack") } }
  }

  if (name === "media_prev") {
    const token = await getAccessToken()
    if (token) {
      const r = await spotify("POST", "/me/player/previous")
      return { success: r !== null, data: { status: "previous" }, ...(r === null ? { error: "Spotify prev failed" } : {}) }
    }
    return { success: true, data: { status: await mediaKey("prevtrack") } }
  }

  if (name === "media_search_play") {
    const query = input.query as string
    const token = await getAccessToken()
    if (!token) return { success: false, error: notConfiguredMsg() }

    const search = await spotify("GET", "/search", {
      params: { q: query, type: "track,playlist,artist", limit: "5" },
    })
    if (!search) return { success: false, error: "[media] Spotify search failed" }

    for (const [key] of [["tracks"], ["playlists"], ["artists"]] as [string][]) {
      const items = (search[key] as Record<string, unknown>)?.items as Record<string, unknown>[] | undefined
      if (!items?.length) continue
      const item = items[0]
      if (!item) continue
      const uri = item.uri as string | undefined
      const itemName = item.name as string | undefined
      if (!uri) continue

      const playBody = key === "tracks" ? { uris: [uri] } : { context_uri: uri }
      const r = await spotify("PUT", "/me/player/play", { json: playBody })
      if (r !== null) return { success: true, data: { playing: itemName ?? query } }
    }

    return { success: false, error: `Could not find or play: ${query}` }
  }

  if (name === "media_current_track") {
    const token = await getAccessToken()
    if (!token) return { success: false, error: notConfiguredMsg() }

    const state = await spotify("GET", "/me/player/currently-playing") as Record<string, unknown> | null
    if (!state) return { success: true, data: { status: "Nothing playing on Spotify" } }

    const item = (state.item ?? {}) as Record<string, unknown>
    const trackName = item.name as string | undefined ?? "Unknown"
    const artists = ((item.artists as Record<string, unknown>[] | undefined) ?? [])
      .map(a => a.name as string)
      .join(", ")
    const isPlaying = state.is_playing === true

    return {
      success: true,
      data: { track: trackName, artist: artists, playing: isPlaying },
    }
  }

  if (name === "media_volume") {
    const pct = Math.max(0, Math.min(100, input.percent as number))
    const token = await getAccessToken()
    if (!token) return { success: false, error: notConfiguredMsg() }

    const r = await spotify("PUT", "/me/player/volume", { params: { volume_percent: String(pct) } })
    return { success: r !== null, data: { volume: pct }, ...(r === null ? { error: "Volume change failed" } : {}) }
  }

  if (name === "media_queue") {
    const query = input.query as string
    const token = await getAccessToken()
    if (!token) return { success: false, error: notConfiguredMsg() }

    const search = await spotify("GET", "/search", { params: { q: query, type: "track", limit: "1" } })
    const items = (search?.tracks as Record<string, unknown>)?.items as Record<string, unknown>[] | undefined
    if (!items?.length) return { success: false, error: `No track found for: ${query}` }

    const first = items[0]
    if (!first) return { success: false, error: `No track found for: ${query}` }
    const uri = first.uri as string
    const trackName = first.name as string
    const r = await spotify("POST", "/me/player/queue", { params: { uri } })
    return { success: r !== null, data: { queued: trackName }, ...(r === null ? { error: "Queue failed — is Spotify open?" } : {}) }
  }

  return { success: false, error: `Unknown media tool: ${name}` }
}
