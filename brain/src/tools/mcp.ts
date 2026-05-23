// MCP (Model Context Protocol) integration - dynamically register tools from MCP servers.
// Optional dependency: npm install @modelcontextprotocol/sdk
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

export interface MCPServerConfig { name: string; command: string; args?: string[]; env?: Record<string, string> }

// Mutable arrays updated after init
export const mcpToolDefinitions: ToolDefinition[] = []
const _mcpRouters: Record<string, (name: string, input: Record<string, unknown>) => Promise<ToolResult>> = {}

export async function executeMCPTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const router = _mcpRouters[name]
  if (!router) return { success: false, error: "MCP tool not found: " + name }
  return router(name, input)
}

export async function initMCPServers(servers: MCPServerConfig[]): Promise<void> {
  if (servers.length === 0) return

  let Client: unknown = null
  let StdioClientTransport: unknown = null

  try {
    const sdkClient = await import("@modelcontextprotocol/sdk/client/index.js" as string)
    Client = (sdkClient as Record<string, unknown>)["Client"]
  } catch {
    console.log("[mcp] SDK not installed. Run: npm install @modelcontextprotocol/sdk")
    return
  }

  try {
    const sdkTransport = await import("@modelcontextprotocol/sdk/client/stdio.js" as string)
    StdioClientTransport = (sdkTransport as Record<string, unknown>)["StdioClientTransport"]
  } catch {
    console.log("[mcp] StdioClientTransport not available")
    return
  }

  if (!Client || !StdioClientTransport) return

  type MCPClient = {
    connect: (transport: unknown) => Promise<void>
    listTools: () => Promise<{ tools?: Array<{ name: string; description?: string }> }>
    callTool: (args: { name: string; arguments: Record<string, unknown> }) => Promise<unknown>
  }
  const ClientCtor = Client as new (info: object, opts: object) => MCPClient
  const TransportCtor = StdioClientTransport as new (cfg: object) => unknown

  for (const cfg of servers) {
    try {
      const transport = new TransportCtor({ command: cfg.command, args: cfg.args ?? [], env: { ...process.env, ...cfg.env } })
      const client = new ClientCtor({ name: "marrow", version: "0.1.0" }, { capabilities: {} })
      await client.connect(transport)
      const toolsResult = await client.listTools()
      for (const tool of toolsResult.tools ?? []) {
        const def: ToolDefinition = {
          name: "mcp_" + cfg.name + "_" + tool.name,
          description: tool.description ?? "",
          parameters: { type: "object", properties: {}, required: [] },
        }
        mcpToolDefinitions.push(def)
        _mcpRouters[def.name] = async (_n, input) => {
          const result = await client.callTool({ name: tool.name, arguments: input })
          return { success: true, data: result }
        }
      }
      console.log("[mcp] Connected to: " + cfg.name + " (" + (toolsResult.tools?.length ?? 0) + " tools)")
    } catch (e) { console.error("[mcp] Failed to connect to " + cfg.name + ": " + e) }
  }
}
