import {GGContext} from "@grest-ts/context";
import {CALL_ON_FACTORY, type GGCallOnFactory} from "@grest-ts/testkit";
import {ERROR, type FORBIDDEN, type GGContractApiDefinition, type GGContractMethod, type GGContractMethodErrors, type GGSchema, type NOT_AUTHORIZED, type Raw, type SERVER_ERROR, type VALIDATION_ERROR} from "@grest-ts/schema";
import {GGMcpEndpoint} from "../src/schema/GGMcpEndpoint";
import {GGMcpSchema, type GGMcpEntries, type GGMcpToolMethods} from "../src/schema/GGMcpSchema";
import {GGMcpCall} from "./GGMcpCall";
import type {GGMcpDiscovery, GGMcpListedTool} from "../src/server/GGMcpServer";
import {callMcpTool, discoverMcp, listMcpTools, type MCP_CANCELLED, type MCP_UNKNOWN_TOOL} from "./mcpTestClient";

type McpErrors = typeof SERVER_ERROR.infer | typeof MCP_UNKNOWN_TOOL.infer | typeof MCP_CANCELLED.infer

type Input<M extends GGContractMethod> = NonNullable<M["input"]>["infer"]
type Success<M extends GGContractMethod> = NonNullable<M["success"]>["infer"]

/** A schema's tools as test calls: only the methods it serves, typed as their contract methods. */
export type GGMcpCallMap<TContract extends Record<string, GGContractMethod>, TEntries> = {
    [K in GGMcpToolMethods<TEntries> & keyof TContract]: TContract[K] extends {input: GGSchema<any>}
        ? (data: Raw<Input<TContract[K]>>) => GGMcpCall<Input<TContract[K]>, Success<TContract[K]>, GGContractMethodErrors<TContract[K]> | typeof VALIDATION_ERROR.infer | McpErrors>
        : () => GGMcpCall<void, Success<TContract[K]>, GGContractMethodErrors<TContract[K]> | McpErrors>
}

declare module "../src/schema/GGMcpSchema" {
    interface GGMcpSchema<TContract extends GGContractApiDefinition, TEntries extends GGMcpEntries<TContract>> extends GGCallOnFactory {
        [CALL_ON_FACTORY](ctx: GGContext): GGMcpCallMap<TContract, TEntries>;
    }
}

GGMcpSchema.prototype[CALL_ON_FACTORY] = function (this: GGMcpSchema, ctx: GGContext) {
    const calls: Record<string, (data?: unknown) => GGMcpCall<unknown, unknown, McpErrors>> = {};
    for (const tool of this.tools) {
        calls[tool.method] = data => new GGMcpCall(ctx, this.endpoint, tool.name, data, (input, options) => callMcpTool(this.endpoint, tool.name, input, tool.def, options));
    }
    return calls as GGMcpCallMap<GGContractApiDefinition, GGMcpEntries<GGContractApiDefinition>>;
};

/** `tools/list`, every page: the endpoint's tools, or the schema's. */
export function listTools(
    target: GGMcpEndpoint | GGMcpSchema<any, any>,
    ctx = new GGContext("Test"),
): GGMcpCall<void, GGMcpListedTool[], typeof SERVER_ERROR.infer | typeof NOT_AUTHORIZED.infer | typeof FORBIDDEN.infer> {
    const endpoint = target instanceof GGMcpEndpoint ? target : target.endpoint;
    const names = target instanceof GGMcpEndpoint ? undefined : new Set(target.tools.map(tool => tool.name));
    return new GGMcpCall(ctx, endpoint, "tools/list", undefined, async (_data, options) => {
        try {
            const tools = await listMcpTools(endpoint, options);
            return {success: true, type: "OK", data: names ? tools.filter(tool => names.has(tool.name)) : tools};
        } catch (error: unknown) {
            return ERROR.fromUnknown(error);
        }
    });
}

/** `server/discover`: the endpoint's versions, capabilities and instructions. */
export function discover(
    endpoint: GGMcpEndpoint,
    ctx = new GGContext("Test"),
): GGMcpCall<void, GGMcpDiscovery, typeof SERVER_ERROR.infer | typeof NOT_AUTHORIZED.infer | typeof FORBIDDEN.infer> {
    return new GGMcpCall(ctx, endpoint, "server/discover", undefined, async (_data, options) => {
        try {
            return {success: true, type: "OK", data: await discoverMcp(endpoint, options)};
        } catch (error: unknown) {
            return ERROR.fromUnknown(error);
        }
    });
}

/** A tool by its name, untyped: a tool no schema of the test has, or MCP_UNKNOWN_TOOL for one the endpoint lacks. */
export function callTool(endpoint: GGMcpEndpoint, name: string, args?: Record<string, unknown>, ctx = new GGContext("Test")): GGMcpCall<Record<string, unknown> | undefined, unknown, ERROR<string, unknown>> {
    return new GGMcpCall(ctx, endpoint, name, args, (input, options) => callMcpTool(endpoint, name, input, undefined, options));
}
