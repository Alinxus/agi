// Web search tool - multi-backend with environment-based routing.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

export const webSearchToolDefinitions: ToolDefinition[] = [
  {
    name: "web_search",
    description: "Search the web for current information. Uses Exa, Brave, or Tavily based on available API keys. Falls back to DuckDuckGo via browser if no API keys configured.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        num_results: { type: "number", description: "Number of results to return (default: 5)" },
      },
      required: ["query"],
    },
  },
]

export async function executeWebSearchTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const query = input["query"] as string
  if (!query) return { success: false, error: "web_search requires a query" }
  const numResults = (input["num_results"] as number) ?? 5

  const exaKey = process.env.EXA_API_KEY
  const braveKey = process.env.BRAVE_API_KEY
  const tavilyKey = process.env.TAVILY_API_KEY

  // Exa (best quality)
  if (exaKey) {
    try {
      const res = await fetch("https://api.exa.ai/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": exaKey },
        body: JSON.stringify({ query, num_results: numResults, use_autoprompt: true }),
        signal: AbortSignal.timeout(10_000),
      })
      if (res.ok) {
        const data = (await res.json()) as { results?: Array<{ title: string; url: string; snippet?: string; author?: string }> }
        if (data.results?.length) {
          return {
            success: true,
            data: {
              results: data.results.slice(0, numResults).map((r) => ({
                title: r.title,
                url: r.url,
                snippet: r.snippet ?? "",
              })),
              source: "exa",
            },
          }
        }
      }
    } catch { /* fall through */ }
  }

  // Tavily
  if (tavilyKey) {
    try {
      const res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: tavilyKey, query, max_results: numResults }),
        signal: AbortSignal.timeout(10_000),
      })
      if (res.ok) {
        const data = (await res.json()) as { results?: Array<{ title: string; url: string; content: string }> }
        if (data.results?.length) {
          return {
            success: true,
            data: {
              results: data.results.slice(0, numResults).map((r) => ({
                title: r.title,
                url: r.url,
                snippet: r.content,
              })),
              source: "tavily",
            },
          }
        }
      }
    } catch { /* fall through */ }
  }

  // Brave
  if (braveKey) {
    try {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${numResults}`
      const res = await fetch(url, {
        headers: { "Accept": "application/json", "X-Subscription-Token": braveKey },
        signal: AbortSignal.timeout(10_000),
      })
      if (res.ok) {
        const data = (await res.json()) as { web?: { results?: Array<{ title: string; url: string; description: string }> } }
        if (data.web?.results?.length) {
          return {
            success: true,
            data: {
              results: data.web.results.slice(0, numResults).map((r) => ({
                title: r.title,
                url: r.url,
                snippet: r.description,
              })),
              source: "brave",
            },
          }
        }
      }
    } catch { /* fall through */ }
  }

  // Fallback: instruct to use browser
  return {
    success: true,
    data: {
      message: "No search API configured (set EXA_API_KEY, BRAVE_API_KEY, or TAVILY_API_KEY). Use browser_use to search: 'Search DuckDuckGo for: " + query + "'",
      fallback: true,
    },
  }
}
