import type {GGOutbound} from "@grest-ts/context";
import {applyOutboundWires, discoveryUrlResolver, expandWireAlternatives, nodeDefaultTransport, withWireValues, type GGHttpClientWire} from "@grest-ts/http";
import {
    ERROR,
    type ERROR_JSON,
    GGContractExecutor,
    GGPromise,
    OK,
    SERVER_ERROR,
    type GGContractApiDefinition,
    type GGContractClient,
    type GGContractMethod,
} from "@grest-ts/schema";
import type {GGMcpEndpoint} from "../schema/GGMcpEndpoint";
import {GGMcpSchema, type GGMcpEntries, type GGMcpToolMethods} from "../schema/GGMcpSchema";
import {errorJsonOf, type GGMcpDiscovery, type GGMcpListedTool, type GGMcpShownError, MCP_PROTOCOL_VERSION, mcpDiscoveryApi, UNKNOWN_TOOL_KEY} from "../server/GGMcpServer";

/** The endpoint has no tool of that name. */
export const MCP_UNKNOWN_TOOL = ERROR.define("MCP_UNKNOWN_TOOL", 404);
/** The caller cancelled the call: its stream was closed before the result. */
export const MCP_CANCELLED = ERROR.define("MCP_CANCELLED", 499);

export interface GGMcpRequestOptions {
    /** The server's base URL; default: service discovery. */
    url?: string
    /** Under the endpoint's path: `work` posts to `/mcp/work`. */
    subPath?: string
    /** In ms; default 15 s. A held call (one that waits for something) needs more. */
    timeout?: number
    /** Sends a progress token; called with each `notifications/progress`. */
    onProgress?: (progress: number, total?: number) => void
    /** Closes the stream: the server aborts the call's GGCall.signal. */
    signal?: AbortSignal
    /** Wire values attached to the request, as `GGHttpClientConfig.wires`; else the endpoint's wires read the context. */
    wires?: GGHttpClientWire[]
}

export type GGMcpClientConfig = Omit<GGMcpRequestOptions, "onProgress" | "signal">

/** A schema's tools as a client: only the methods it serves, typed as their contract methods. */
export type GGMcpClient<TContract extends GGContractApiDefinition, TEntries> = GGContractClient<Pick<TContract, GGMcpToolMethods<TEntries> & keyof TContract>>

declare module "../schema/GGMcpSchema" {
    interface GGMcpSchema<TContract extends GGContractApiDefinition, TEntries extends GGMcpEntries<TContract>> {
        /** Calls the schema's tools on its endpoint over MCP, as another service or a gateway does. Node only. */
        createClient(config?: GGMcpClientConfig): GGMcpClient<TContract, TEntries>
    }
}

GGMcpSchema.prototype.createClient = function (this: GGMcpSchema, config: GGMcpClientConfig = {}) {
    for (const {wire} of config.wires ?? []) {
        if (!expandWireAlternatives(this.endpoint.use).includes(wire)) {
            throw new Error(`Wire "${wire.name}" is not used by MCP ${this.name}, so its value would never be sent.`);
        }
    }
    const client: Record<string, (data?: unknown) => GGPromise<unknown, ERROR<string, unknown>>> = {};
    for (const tool of this.tools) {
        client[tool.method] = data => new GGPromise(callMcpTool(this.endpoint, tool.name, data, tool.def, config));
    }
    return client as GGMcpClient<GGContractApiDefinition, GGMcpEntries<GGContractApiDefinition>>;
};

type JsonObject = Record<string, unknown>

const DEFAULT_TIMEOUT_MS = 15_000;

interface RpcError {
    code: number
    message: string
    data?: {[UNKNOWN_TOOL_KEY]?: string}
}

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
        const result = await mcpRequest<ToolResult>(endpoint, "tools/call", {name, arguments: args}, options);
        const text = result.content[0]?.text ?? "";
        let response: OK<unknown> | ERROR_JSON;
        if (result.isError) {
            response = errorJsonOf(JSON.parse(text) as GGMcpShownError);
        } else {
            // `OK` (unquoted, so no string success) is a method without one.
            const data = result.structuredContent ?? (text === "OK" ? undefined : JSON.parse(text));
            // The server writes an optional success's undefined as null, which HTTP's client reads as undefined.
            const success = def?.success;
            response = {success: true, type: "OK", data: data === null && success?.def.optional && !success.def.nullable ? undefined : data};
        }
        if (def) return GGContractExecutor.toContractResult(def, response, true);
        return response.success ? response : ERROR.fromJson(response);
    } catch (error: unknown) {
        return ERROR.fromUnknown(error);
    }
}

/** The endpoint's `server/discover`. */
export function discoverMcp(endpoint: GGMcpEndpoint, options: GGMcpRequestOptions): Promise<GGMcpDiscovery> {
    return mcpRequest<GGMcpDiscovery>(endpoint, "server/discover", {}, options);
}

/** Every page of the endpoint's `tools/list`. */
export async function listMcpTools(endpoint: GGMcpEndpoint, options: GGMcpRequestOptions): Promise<GGMcpListedTool[]> {
    const tools: GGMcpListedTool[] = [];
    let cursor: string | undefined;
    do {
        const page = await mcpRequest<{tools: GGMcpListedTool[], nextCursor?: string}>(endpoint, "tools/list", {cursor}, options);
        tools.push(...page.tools);
        cursor = page.nextCursor;
    } while (cursor !== undefined);
    return tools;
}

/** One JSON-RPC request to the endpoint: its result, or a thrown ERROR. */
async function mcpRequest<T>(endpoint: GGMcpEndpoint, method: string, params: JsonObject, options: GGMcpRequestOptions): Promise<T> {
    const baseUrl = options.url ?? await discoveryUrlResolver(mcpDiscoveryApi(endpoint));
    const outbound: GGOutbound = {
        headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": MCP_PROTOCOL_VERSION,
            "mcp-method": method,
        },
    };
    if (method === "tools/call") outbound.headers["mcp-name"] = headerValue(String(params.name));
    const wire = () => applyOutboundWires(endpoint.use, outbound);
    const connectionSettings = await (options.wires ? withWireValues(options.wires, wire) : wire());
    const meta = {
        "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
        "io.modelcontextprotocol/clientCapabilities": {},
        ...options.onProgress ? {progressToken: 1} : {},
    };
    const timeout = AbortSignal.timeout(options.timeout ?? DEFAULT_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let status: number;
    let message: JsonObject;
    try {
        const path = "/" + endpoint.path + (options.subPath === undefined ? "" : "/" + options.subPath);
        const res = await nodeDefaultTransport(baseUrl + path, {
            method: "POST",
            headers: outbound.headers,
            body: JSON.stringify({jsonrpc: "2.0", id: 1, method, params: {...params, _meta: meta}}),
            signal,
            path,
            connectionSettings,
        });
        status = res.status;
        const type = res.headers.get("content-type") ?? "";
        if (type.startsWith("text/event-stream")) message = await readStream(res, signal, options.onProgress);
        else if (type.startsWith("application/json")) message = await res.json() as JsonObject;
        else throw new SERVER_ERROR({debugMessage: `MCP answered ${status}: ${await res.text()}`});
    } catch (error: unknown) {
        throw options.signal?.aborted ? new MCP_CANCELLED() : error;
    }
    if (!("jsonrpc" in message)) {
        // Refused before the JSON-RPC message (origin, a wire, the body's size): `{error, message}`.
        if (typeof message.error !== "string" || typeof message.message !== "string") {
            throw new SERVER_ERROR({debugMessage: `MCP answered ${status}: ${JSON.stringify(message)}`});
        }
        throw ERROR.fromJson(errorJsonOf(message as unknown as GGMcpShownError));
    }
    if (message.error) throw rpcError(message.error as RpcError);
    return message.result as T;
}

/** The SSE answer's progress notifications, to `onProgress`, then its response. */
async function readStream(res: Response, signal: AbortSignal, onProgress: GGMcpRequestOptions["onProgress"]): Promise<JsonObject> {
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
                if ("id" in event) return event;
                const {progress, total} = event.params as {progress: number, total?: number};
                onProgress?.(progress, total);
            }
        }
    } finally {
        // Done reading: close the body, unless aborting already did.
        if (!signal.aborted) await reader.cancel();
    }
}

/** A header carries ASCII; any other name goes in the transport's Base64 sentinel form. */
function headerValue(value: string): string {
    return /^[\x20-\x7e]*$/.test(value) ? value : `=?base64?${Buffer.from(value).toString("base64")}?=`;
}

function rpcError(error: RpcError): ERROR<string, unknown> {
    if (error.data?.[UNKNOWN_TOOL_KEY] !== undefined) return new MCP_UNKNOWN_TOOL({displayMessage: error.message});
    return new SERVER_ERROR({debugMessage: `JSON-RPC ${error.code}: ${error.message}`});
}
