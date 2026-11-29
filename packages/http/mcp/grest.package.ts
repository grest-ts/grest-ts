import {definePackage} from "#scripts/packager/definePackage";

definePackage({
    name: "@grest-ts/mcp",
    description: "Serve contract methods as MCP tools (Model Context Protocol, Streamable HTTP) on a grest-ts HTTP server",
    publishToNpm: true,
    keywords: ["mcp", "model-context-protocol", "ai", "agents", "tools"],
    targets: {node: true, browser: true},
    hasTests: true,
    hasTestsFolder: true,
    dependencies: {
        "@modelcontextprotocol/sdk": "^1.32.2"
    }
})
