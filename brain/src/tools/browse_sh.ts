// browse.sh skill catalog — context injection for browser_use.
//
// When the LLM calls browser_use with a known domain, we fetch the
// browse.sh skill markdown for that site and inject the Workflow +
// Gotchas sections as context. This gives browser-use site-specific
// insider knowledge (SSR blob paths, anti-bot quirks, exact API shapes)
// without the LLM having to rediscover it from scratch.

const CATALOG_URL = "https://browse.sh/llms.txt"
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000   // 6 h
const SKILL_TTL_MS  = 24 * 60 * 60 * 1000   // 24 h
const FETCH_TIMEOUT_MS = 6_000
const MAX_INJECT_CHARS = 2_000

interface CatalogEntry {
  domain: string
  skillUrl: string
  description: string
}

let _catalog: CatalogEntry[] | null = null
let _catalogAt = 0
const _skillCache = new Map<string, { text: string; at: number }>()

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

async function loadCatalog(): Promise<CatalogEntry[]> {
  const now = Date.now()
  if (_catalog && now - _catalogAt < CATALOG_TTL_MS) return _catalog

  try {
    const res = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) return _catalog ?? []
    const text = await res.text()
    const entries: CatalogEntry[] = []
    for (const line of text.split("\n")) {
      // Format: - [domain/skill-id](https://browse.sh/skills/domain/skill-id.md): description
      const m = line.match(/^-\s+\[([^/\]]+)\/[^\]]*\]\((https:\/\/browse\.sh\/skills\/[^)]+\.md)\):\s*(.+)/)
      if (m) {
        const domain = m[1]?.trim()
        const skillUrl = m[2]?.trim()
        const description = m[3]?.trim()
        if (domain && skillUrl && description) {
          entries.push({ domain, skillUrl, description })
        }
      }
    }
    _catalog = entries
    _catalogAt = now
    return entries
  } catch {
    return _catalog ?? []
  }
}

function matchingEntries(catalog: CatalogEntry[], hostname: string): CatalogEntry[] {
  const bare = hostname.replace(/^www\./, "")
  return catalog.filter(e => e.domain === bare || e.domain === hostname)
}

// ---------------------------------------------------------------------------
// Skill fetch + condense
// ---------------------------------------------------------------------------

async function fetchSkill(url: string): Promise<string | null> {
  const cached = _skillCache.get(url)
  if (cached && Date.now() - cached.at < SKILL_TTL_MS) return cached.text

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) return null
    const text = await res.text()
    _skillCache.set(url, { text, at: Date.now() })
    return text
  } catch {
    return null
  }
}

function stripFrontmatter(markdown: string): string {
  // Remove YAML frontmatter block (---...---) at the top
  return markdown.replace(/^---[\s\S]*?---\s*\n/, "")
}

function extractSection(markdown: string, heading: string): string {
  const chunks = markdown.split(/\n(?=## )/)
  const headingLower = heading.toLowerCase()
  for (const chunk of chunks) {
    const firstLine = (chunk.split("\n")[0] ?? "").toLowerCase()
    if (firstLine.startsWith("## ") && firstLine.includes(headingLower)) {
      return chunk.split("\n").slice(1).join("\n").trim()
    }
  }
  return ""
}

function condense(markdown: string): string {
  const body = stripFrontmatter(markdown)
  const parts: string[] = []

  const purpose = extractSection(body, "Purpose") || extractSection(body, "When to Use")
  if (purpose) parts.push(`Purpose:\n${purpose}`)

  const workflow = extractSection(body, "Workflow")
  if (workflow) parts.push(`Workflow:\n${workflow}`)

  const gotchas = extractSection(body, "Site-Specific Gotchas")
  if (gotchas) parts.push(`Gotchas:\n${gotchas}`)

  let out = parts.join("\n\n")
  if (out.length > MAX_INJECT_CHARS) out = out.slice(0, MAX_INJECT_CHARS) + "\n[...truncated]"
  return out
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Returns a condensed browse.sh skill block for the given hostname, or ""
 * if no skill exists or the fetch fails. Never throws.
 */
export async function getBrowseShContext(hostname: string): Promise<string> {
  try {
    const catalog = await loadCatalog()
    const matches = matchingEntries(catalog, hostname)
    if (matches.length === 0) return ""

    // Pick the first (best) match — catalog is ordered by relevance
    const entry = matches[0]
    if (!entry) return ""

    const markdown = await fetchSkill(entry.skillUrl)
    if (!markdown) return ""

    const condensed = condense(markdown)
    if (!condensed) return ""

    return `[browse.sh skill: ${entry.domain}]\n${condensed}`
  } catch {
    return ""
  }
}

/**
 * Return a list of available skill descriptions for a hostname (for logging/display).
 */
export async function listBrowseShSkills(hostname: string): Promise<string[]> {
  try {
    const catalog = await loadCatalog()
    return matchingEntries(catalog, hostname).map(e => `${e.domain}: ${e.description}`)
  } catch {
    return []
  }
}
