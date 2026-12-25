import {GGHeader, GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {GG_NO_PERMISSIONS, GGContractClass, IsString, NOT_AUTHORIZED} from "@grest-ts/schema"
import {GGMcp, GGMcpEndpoint, GGMcpSchema} from "../src/index-node"
import {TEST_SERVER, USER_WIRE} from "./McpTestRuntime"

/** The gateway's own check of the caller: any name, which the upstream then checks for itself. */
export const GATEWAY_WIRE = new GGHeader("authorization", {scheme: "bearer", key: "mcpGatewayUser"})

const GATEWAY_WIRE_HANDLER = GATEWAY_WIRE.define(() => ({
    process: async () => {
        if (!GATEWAY_WIRE.get()) throw new NOT_AUTHORIZED({displayMessage: "Sign in at the gateway."})
    },
}))

/** In front of McpTestRuntime's /mcp, at its own port. */
export const GATEWAY_ENDPOINT = new GGMcpEndpoint({path: "mcp", use: [GATEWAY_WIRE], instructions: "The gateway."})

/** In front of McpTestRuntime's /clock and every path under it, at its URL: only the upstream's tools, called there as alice. */
export const CLOCK_GATEWAY_ENDPOINT = new GGMcpEndpoint({path: "clock", subPaths: true, use: [GATEWAY_WIRE]})

export const GatewayApiContract = new GGContractClass("GatewayApi", {
    hello: {
        success: IsString,
        permission: GG_NO_PERMISSIONS,
        description: "Answered by the gateway.",
    },
    hidden: {
        success: IsString,
        permission: GG_NO_PERMISSIONS,
        description: "Called by name only.",
    },
})

export const GatewayMcp = new GGMcpSchema({
    contract: GatewayApiContract,
    endpoint: GATEWAY_ENDPOINT,
    namespace: "gateway",
    tools: {
        hello: GGMcp.tool({readOnly: true}),
        hidden: GGMcp.tool({listed: false}),
    },
})

/** McpGatewayRuntime's server, which the test router doesn't know. */
export const GATEWAY_SERVER = {port: 0}

export class McpGatewayRuntime extends GGRuntime {
    public static readonly NAME = "mcp-gateway"

    protected compose(): void {
        const server = new GGHttpServer()
        server.onStart(() => {
            GATEWAY_SERVER.port = server.port ?? 0
        })
        GATEWAY_WIRE_HANDLER.create(undefined)
        new GGHttp(server)
            .mcpUpstream(GATEWAY_ENDPOINT, {})
            .mcp(GatewayMcp, {hello: async () => "hello from the gateway", hidden: async () => "found"})
            .mcpUpstream(CLOCK_GATEWAY_ENDPOINT, {url: () => `http://127.0.0.1:${TEST_SERVER.port}`, wires: [{wire: USER_WIRE, value: () => "alice"}]})
    }
}

McpGatewayRuntime.cli(import.meta.url).then()

/** A schema mounted before the upstream is set. */
export class LateUpstreamRuntime extends GGRuntime {
    public static readonly NAME = "mcp-late-upstream"

    protected compose(): void {
        GATEWAY_WIRE_HANDLER.create(undefined)
        new GGHttp(new GGHttpServer())
            .mcp(GatewayMcp, {hello: async () => "hello", hidden: async () => "found"})
            .mcpUpstream(GATEWAY_ENDPOINT, {})
    }
}

LateUpstreamRuntime.cli(import.meta.url).then()
