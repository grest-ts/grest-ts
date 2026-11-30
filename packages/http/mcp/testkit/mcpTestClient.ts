import {GG_DISCOVERY} from "@grest-ts/discovery";
import {GGContextKey, type GGOutbound} from "@grest-ts/context";
import {GGContextKeySynchronizer, outboundWires} from "@grest-ts/http";
import {ERROR, GGContractExecutor, type GGContractMethod, OK, SERVER_ERROR} from "@grest-ts/schema";
import type {GGMcpEndpoint} from "../src/schema/GGMcpEndpoint";
import {MCP_PROTOCOL_VERSION, mcpDiscoveryApi} from "../src/server/GGMcpServer";

/** The endpoint has no tool of that name. */
export const MCP_UNKNOWN_TOOL = ERROR.define("MCP_UNKNOWN_TOOL", 404);
/** The test cancelled the call: its stream was closed before the result. */
export const MCP_CANCELLED = ERROR.define("MCP_CANCELLED", 499);

/** A tool as `tools/list` lists it. */
export interface GGMcpListedTool {
    name: string
    description: string
    inputSchema: Record<string, unknown>
    outputSchema?: Record<string, unknown>
    annotations?: Record<string, unknown>
}

export interface GGMcpRequestOptions {
    /** Sends a progress token; called with each `notifications/progress`. */
    onProgress?: (progress: number, total?: number) => void
    /** Closes the stream: the server aborts the call's GGCall.signal. */
    signal?: AbortSignal
}

type JsonObject = Record<string, unknown>

interface ToolResult {
    content: {type: string, text: string}[]
    structuredContent?: unknown
    isError?: boolean
}

/** One `tools/call` as the method's result: its success, or its error rebuilt from the `isError` text. */
export async function callMcpTool(
    endpoint: GGMcpEndpoint,
    name: string,
    args: unknown,
    def: GGContractMethod | undefined,
    options: GGMcpRequestOptions,
): Promise<OK<unknown> | ERROR<string, unknown>> {
    try {
        const result = await mcpRequest(endpoint, "tools/call", {name, arguments: args}, options) as unknown as ToolResult;
        const text = result.content[0]?.text ?? "";
        if (result.isError) {
            const shown = JSON.parse(text) as {error: string, message: string, data?: unknown};
            const context = shown.message === shown.error ? undefined : {displayMessage: shown.message};
            const json = {
                success: false as const,
                type: shown.error,
                data: shown.data,
                context,
            };
            return def ? GGContractExecutor.createErrorObj(json, def.errors) : ERROR.fromJson(json);
        }
        const data = def && !def.success ? undefined : result.structuredContent ?? JSON.parse(text);
        return {success: true, type: "OK", data};
    } catch (error: unknown) {
        return ERROR.fromUnknown(error);
    }
}

/** Every page of the endpoint's `tools/list`. */
export async function listMcpTools(endpoint: GGMcpEndpoint): Promise<GGMcpListedTool[]> {
    const tools: GGMcpListedTool[] = [];
    let cursor: string | undefined;
    do {
        const page = await mcpRequest(endpoint, "tools/list", cursor === undefined ? {} : {cursor}, {});
        tools.push(...page.tools as GGMcpListedTool[]);
        cursor = page.nextCursor as string | undefined;
    } while (cursor !== undefined);
    return tools;
}

/** One JSON-RPC request to the endpoint, as the test's caller: its result, or a thrown ERROR. */
async function mcpRequest(endpoint: GGMcpEndpoint, method: string, params: JsonObject, options: GGMcpRequestOptions): Promise<JsonObject> {
    const baseUrl = await GG_DISCOVERY.get().discoverApi(mcpDiscoveryApi(endpoint));
    const outbound: GGOutbound = {
        headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": MCP_PROTOCOL_VERSION,
            "mcp-method": method,
        },
    };
    if (typeof params.name === "string") outbound.headers["mcp-name"] = params.name;
    for (const mw of outboundWires(endpoint.use)) {
        if (mw instanceof GGContextKey) await GGContextKeySynchronizer.waitFor(mw);
    }
    for (const mw of endpoint.use) mw.update?.(outbound);
    const meta = {
        "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
        "io.modelcontextprotocol/clientCapabilities": {},
        ...options.onProgress ? {progressToken: 1} : {},
    };
    let res: Response;
    try {
        res = await fetch(`${baseUrl}/${endpoint.path}`, {
            method: "POST",
            headers: outbound.headers,
            body: JSON.stringify({jsonrpc: "2.0", id: 1, method, params: {...params, _meta: meta}}),
            signal: options.signal,
        });
    } catch (error: unknown) {
        throw options.signal?.aborted ? new MCP_CANCELLED() : error;
    }
    const message = res.headers.get("content-type") === "text/event-stream" ? await readStream(res, options) : await res.json() as JsonObject;
    if (!("jsonrpc" in message)) {
        // Refused before the JSON-RPC message (origin, a wire, the body's size): `{error, message}`.
        throw ERROR.fromJson({
            success: false,
            type: String(message.error),
            data: undefined,
            context: {displayMessage: String(message.message)},
        });
    }
    if (message.error) throw rpcError(message.error as {code: number, message: string, data?: {unknownTool?: string}});
    return message.result as JsonObject;
}

/** The SSE answer's progress notifications, to `onProgress`, then its response. */
async function readStream(res: Response, options: GGMcpRequestOptions): Promise<JsonObject> {
    const body = res.body;
    if (!body) throw new SERVER_ERROR({debugMessage: "An event stream without a body"});
    const reader = body.pipeThrough(new TextDecoderStream()).getReader();
    let buffered = "";
    try {
        for (;;) {
            const {value, done} = await reader.read();
            if (done) throw new SERVER_ERROR({debugMessage: "The event stream ended without a response"});
            buffered += value;
            let end: number;
            while ((end = buffered.indexOf("\n\n")) !== -1) {
                const event = JSON.parse(buffered.slice(0, end).replace(/^data: /, "")) as JsonObject;
                buffered = buffered.slice(end + 2);
                if (!("id" in event)) {
                    const {progress, total} = event.params as {progress: number, total?: number};
                    options.onProgress?.(progress, total);
                    continue;
                }
                return event;
            }
        }
    } catch (error: unknown) {
        throw options.signal?.aborted ? new MCP_CANCELLED() : error;
    } finally {
        reader.releaseLock();
    }
}

function rpcError(error: {code: number, message: string, data?: {unknownTool?: string}}): ERROR<string, unknown> {
    if (error.data?.unknownTool !== undefined) return new MCP_UNKNOWN_TOOL({displayMessage: error.message});
    return new SERVER_ERROR({debugMessage: `JSON-RPC ${error.code}: ${error.message}`});
}
