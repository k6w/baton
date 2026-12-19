/** A two-tool MCP server on stdio, for mcp-servers.test.ts (checks that env arrives, too). */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"

const server = new McpServer({ name: "echo", version: "1" })
server.registerTool("echo", { inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: "text", text }] }))
server.registerTool("token", {}, async () => ({ content: [{ type: "text", text: process.env.ECHO_TOKEN ?? "" }] }))
if (process.env.ECHO_TOKEN !== "s3cret") process.exit(3)
await server.connect(new StdioServerTransport())
