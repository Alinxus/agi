// Memory tools — local file-based, no external service required.
// Backed by ~/.marrow/MEMORY.md (facts) + episodes.jsonl + session files.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { appendFact, searchFacts, getFacts, removeFacts } from "../memory/facts.js"
import { queryEpisodes } from "../memory/episodic.js"
import { listSessions, loadSession } from "../session/store.js"
import type { Message } from "../../../protocol/types.js"

export const memoryToolDefinitions: ToolDefinition[] = [
  {
    name: "memory_store",
    description:
      "Save a fact to persistent memory that survives across sessions. Use this whenever the user tells you their preferences, name, work, goals, tools they use, or anything they'd want you to remember. Prefer specific over generic: 'User prefers tabs over spaces in Python' not 'user has preferences'.",
    parameters: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description: "The fact to remember. Be specific and write it as a standalone sentence.",
        },
      },
      required: ["content"],
    },
  },
  {
    name: "memory_query",
    description:
      "Search persistent memory and past activity for relevant information. Use before answering questions where past context matters — 'what was the command I used last time', 'what project am I working on', etc.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look up" },
      },
      required: ["query"],
    },
  },
  {
    name: "memory_delete",
    description: "Remove facts from memory that contain the given text. Use when the user says to forget something.",
    parameters: {
      type: "object",
      properties: {
        match: { type: "string", description: "Text to match — all lines containing this will be removed" },
      },
      required: ["match"],
    },
  },
  {
    name: "memory_list",
    description: "Show everything stored in persistent memory.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "session_search",
    description:
      "Search across all past conversation sessions for specific content — commands used, files worked on, problems solved. Use when the user asks 'what did we do last time' or 'what was that command/file/thing from before'.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to search for in past sessions" },
        limit: { type: "number", description: "Max matching messages to return (default: 10)" },
      },
      required: ["query"],
    },
  },
]

export async function executeMemoryTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  switch (name) {
    case "memory_store": {
      const content = input["content"] as string
      appendFact(content)
      return { success: true, data: { stored: content.slice(0, 120) } }
    }

    case "memory_query": {
      const query = input["query"] as string
      const facts = searchFacts(query)
      const episodes = queryEpisodes({ query, limit: 8 })
      return {
        success: true,
        data: {
          facts: facts.length > 0 ? facts : ["(nothing found in persistent memory)"],
          recent_activity: episodes.map(
            (e) => `[${new Date(e.timestamp).toLocaleDateString()}] ${e.summary}`
          ),
        },
      }
    }

    case "memory_delete": {
      const match = input["match"] as string
      const removed = removeFacts(match)
      return { success: true, data: { removed, message: removed > 0 ? `Removed ${removed} line(s)` : "Nothing matched" } }
    }

    case "memory_list": {
      const all = getFacts()
      return { success: true, data: { memory: all || "(memory is empty)" } }
    }

    case "session_search": {
      const query = (input["query"] as string).toLowerCase()
      const limit = (input["limit"] as number | undefined) ?? 10
      const sessionIds = listSessions().slice(-20)  // check last 20 sessions
      const matches: Array<{ sessionId: string; role: string; excerpt: string }> = []

      for (const sid of sessionIds) {
        if (matches.length >= limit) break
        const messages = await loadSession(sid)
        for (const m of messages) {
          const text = typeof m.content === "string"
            ? m.content
            : (m.content as Array<{ type: string; text?: string }>)
                .filter((p) => p.type === "text")
                .map((p) => p.text ?? "")
                .join(" ")

          if (text.toLowerCase().includes(query)) {
            matches.push({
              sessionId: sid.slice(0, 8),
              role: m.role,
              excerpt: text.slice(0, 300),
            })
            if (matches.length >= limit) break
          }
        }
      }

      return {
        success: true,
        data: {
          matches,
          count: matches.length,
          message: matches.length === 0 ? `Nothing found matching "${query}"` : undefined,
        },
      }
    }

    default:
      return { success: false, error: `Unknown memory tool: ${name}` }
  }
}
