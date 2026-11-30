import {definePackage} from "#scripts/packager/definePackage";

definePackage({
    name: "@grest-ts/mcp",
    description: "Serve a contract's methods as MCP tools (Model Context Protocol 2026-07-28, Streamable HTTP) next to its HTTP routes",
    publishToNpm: true,
    keywords: ["mcp", "model-context-protocol", "ai", "agents", "tools"],
    targets: {node: true, browser: true},
    hasTests: true,
    hasTestsFolder: true,
    extendsTestKit: true,
})
