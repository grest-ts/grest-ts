import "./_dedupCheck";
export * from "./schema/GGMcpEndpoint";
export * from "./schema/GGMcpSchema";
export * from "./server/GGMcpServer";
export * from "./server/GGMcpMetrics";
export {MCP_CANCELLED, MCP_UNKNOWN_TOOL, type GGMcpClient, type GGMcpClientConfig} from "./client/GGMcpSchema.createClient";

// Extensions
import "./server/GGHttp.mcp";
