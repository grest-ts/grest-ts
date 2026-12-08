import type http from "http";
import {pipeline} from "node:stream/promises";
import {ERROR, type ERROR_JSON, FORBIDDEN, GGContractExecutor, GGContractImplementation, GGContractMethod, OK, PAYLOAD_TOO_LARGE, SERVER_ERROR} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";
import {GGLocator} from "@grest-ts/locator";
import {abortedOnClose, announcedApi, applyRequestMiddleware, applyResponseMiddleware, contractMethodCall, DEFAULT_MAX_BODY_BYTES, discoveryUrlResolver, errorResponseSchema, GGAuthority, GGCall, GGContractMethodCall, GGHttpServer, nodeDefaultTransport, readBody, wireChallengeOf} from "@grest-ts/http";
import {schemaDescriptionToOpenApi} from "@grest-ts/openapi";
import {GGLog} from "@grest-ts/logger";
import {GG_METRICS} from "@grest-ts/metrics";
import type {GGMcpEndpoint} from "../schema/GGMcpEndpoint";
import type {GGMcpSchema, GGMcpTool} from "../schema/GGMcpSchema";
import {PACKAGE_VERSION} from "../_dedupCheck";
import {GGMcpMetrics} from "./GGMcpMetrics";

export const MCP_PROTOCOL_VERSION = "2026-07-28";

const PAGE_SIZE = 100;
/** Room for the JSON-RPC envelope around a tool's arguments, which the tool's maxBodyBytes doesn't count. */
const ENVELOPE_BYTES = 64 * 1024;
const LIST_TTL_MS = 5 * 60_000;
const KEEPALIVE_MS = 10_000;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

const RPC_ERROR_NAMES: Record<number, string> = {
    [PARSE_ERROR]: "PARSE_ERROR",
    [INVALID_REQUEST]: "INVALID_REQUEST",
    [METHOD_NOT_FOUND]: "METHOD_NOT_FOUND",
    [INVALID_PARAMS]: "INVALID_PARAMS",
    [INTERNAL_ERROR]: "INTERNAL_ERROR",
    [HEADER_MISMATCH]: "HEADER_MISMATCH",
    [UNSUPPORTED_PROTOCOL_VERSION]: "UNSUPPORTED_PROTOCOL_VERSION",
};
const SERVED_METHODS = new Set(["server/discover", "tools/list", "tools/call"]);

type JsonObject = Record<string, unknown>
type RequestId = string | number

interface ServedTool {
    /** Its schema's name, the contract's. */
    api: string
    tool: GGMcpTool
    listed: GGMcpListedTool
    run: GGContractMethodCall
}

class RpcFailure extends Error {
    public readonly code: number
    public readonly data: unknown

    constructor(code: number, message: string, data?: unknown) {
        super(message);
        this.code = code;
        this.data = data;
    }

    /** As the transport spec answers it: -32602 is 200, -32601 404, -32603 500, the rest 400. */
    public get status(): number {
        return this.code === INVALID_PARAMS ? 200 : this.code === METHOD_NOT_FOUND ? 404 : this.code === INTERNAL_ERROR ? 500 : 400;
    }
}

/** The api name service discovery knows the endpoint by. */
export function mcpDiscoveryApi(endpoint: GGMcpEndpoint): string {
    return announcedApi(ownerOf(endpoint), "/" + endpoint.path);
}

function ownerOf(endpoint: GGMcpEndpoint): string {
    return `mcp:${endpoint.path}`;
}

const ENDPOINTS = new WeakMap<GGHttpServer, Map<GGMcpEndpoint, McpEndpoint>>();

/** Another server's endpoint at the same path, which this one fronts: its tools are this endpoint's too. */
export interface GGMcpUpstream {
    /** The other server's base URL; undefined: service discovery of the path. */
    url?: () => string | undefined
}

/** Serves the schema's tools at its endpoint, joining the schemas mounted there before it. */
export function mountMcp(schema: GGMcpSchema<any>, implementation: GGContractImplementation<any>, http: GGHttpServer, middlewares: readonly GGTransportMiddleware[]): void {
    http._registerContractSurface({
        name: `MCP ${schema.name}`,
        apiMiddlewares: schema.endpoint.use,
        contract: {methods: Object.fromEntries(schema.tools.map(tool => [tool.method, tool.def]))},
    });
    const byEndpoint = endpointsOf(http);
    let endpoint = byEndpoint.get(schema.endpoint);
    if (!endpoint) {
        checkPathFree(byEndpoint, schema.endpoint, schema.name);
        byEndpoint.set(schema.endpoint, endpoint = new McpEndpoint(http, schema.endpoint, schema.name, middlewares));
    }
    endpoint.add(schema, implementation, middlewares);
}

/** Serves the endpoint with `upstream`'s tools too, before any schema of it is mounted. */
export function mountMcpUpstream(endpoint: GGMcpEndpoint, upstream: GGMcpUpstream, http: GGHttpServer, middlewares: readonly GGTransportMiddleware[]): void {
    http._registerContractSurface({name: `MCP upstream /${endpoint.path}`, apiMiddlewares: endpoint.use, contract: {methods: {}}});
    const byEndpoint = endpointsOf(http);
    if (byEndpoint.has(endpoint)) throw new Error(`MCP /${endpoint.path}: its upstream is set once, before its schemas are mounted`);
    checkPathFree(byEndpoint, endpoint, "its upstream");
    byEndpoint.set(endpoint, new McpEndpoint(http, endpoint, "its upstream", middlewares, upstream));
}

function endpointsOf(http: GGHttpServer): Map<GGMcpEndpoint, McpEndpoint> {
    let byEndpoint = ENDPOINTS.get(http);
    if (!byEndpoint) ENDPOINTS.set(http, byEndpoint = new Map());
    return byEndpoint;
}

function checkPathFree(byEndpoint: Map<GGMcpEndpoint, McpEndpoint>, endpoint: GGMcpEndpoint, name: string): void {
    if ([...byEndpoint.keys()].some(other => other.path === endpoint.path)) {
        throw new Error(`MCP /${endpoint.path}: ${name}'s GGMcpEndpoint is another one than an earlier schema's on that path; share one GGMcpEndpoint`);
    }
}

class McpEndpoint {

    private readonly tools = new Map<string, ServedTool>();
    private readonly serverInfo = {name: GGLocator.getScope().serviceName, version: PACKAGE_VERSION};
    private readonly http: GGHttpServer;
    private readonly endpoint: GGMcpEndpoint;
    private readonly at: string;
    /** The first schema mounted, whose GGHttp's middleware every other schema's must be. */
    private readonly firstName: string;
    private readonly middlewares: readonly GGTransportMiddleware[];
    private readonly wires: readonly GGTransportMiddleware[];
    private readonly upstream: GGMcpUpstream | undefined;

    constructor(http: GGHttpServer, endpoint: GGMcpEndpoint, firstName: string, middlewares: readonly GGTransportMiddleware[], upstream?: GGMcpUpstream) {
        this.http = http;
        this.endpoint = endpoint;
        this.firstName = firstName;
        this.middlewares = middlewares;
        this.upstream = upstream;
        this.wires = [...this.endpoint.use.filter(mw => !(mw instanceof GGAuthority)), ...middlewares];
        this.at = "/" + this.endpoint.path;
        const owner = ownerOf(this.endpoint);
        http.registerCorsHeaders(["mcp-protocol-version", "mcp-method", "mcp-name"]);
        http.registerCorsExposeHeaders(["www-authenticate"]);
        for (const mw of this.wires) {
            http.registerCorsHeaders(Object.keys(mw.headers ?? {}));
            http.registerCorsExposeHeaders(Object.keys(mw.responseHeaders ?? {}));
        }
        for (const path of this.endpoint.subPaths ? [this.at, `${this.at}/*`] : [this.at]) {
            http.registerRoute("POST", path, this.post, owner);
            for (const method of ["GET", "DELETE"] as const) {
                http.registerRoute(method, path, async (_req, res) => {
                    res.writeHead(405, {allow: "POST"}).end();
                }, owner);
            }
        }
        // Discovery routes by path, and finds the upstream there: a client reaches this server by its own host.
        if (!upstream) http.announce(this.at, owner);
    }

    public add(schema: GGMcpSchema<any>, implementation: GGContractImplementation<any>, middlewares: readonly GGTransportMiddleware[]): void {
        if (middlewares.length !== this.middlewares.length || middlewares.some((mw, i) => mw !== this.middlewares[i])) {
            throw new Error(`MCP ${this.at}: ${schema.name} and ${this.firstName} are mounted through GGHttps with different .use() middleware; mount an endpoint's schemas through the same`);
        }
        for (const tool of schema.tools) {
            const taken = this.tools.get(tool.name);
            if (taken) throw new Error(`MCP ${this.at}: tool ${tool.name} is both ${schema.name}.${tool.method} and ${taken.api}.${taken.tool.method}`);
            this.tools.set(tool.name, {
                api: schema.name,
                tool,
                listed: listedTool(tool),
                run: contractMethodCall({
                    api: schema.name,
                    method: tool.method,
                    transport: "mcp",
                    contract: tool.def,
                    implementation,
                    use: this.endpoint.use,
                }),
            });
        }
    }

    private post = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
        const startTime = performance.now();
        const sent = header(req, "mcp-method");
        const method = sent !== undefined && SERVED_METHODS.has(sent) ? sent : "other";
        let result = "INTERNAL_ERROR";
        try {
            result = await this.answer(req, res);
        } finally {
            if (GG_METRICS.has()) {
                const labels = {endpoint: this.at, method};
                GGMcpMetrics.requests.inc(1, {...labels, result});
                GGMcpMetrics.requestDuration.observe(performance.now() - startTime, labels);
            }
        }
    };

    /** Answers the request; returns its `result` label. */
    private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<string> {
        let body: Buffer;
        try {
            if (!this.http.allowsOrigin(req)) throw new FORBIDDEN({displayMessage: "Origin not allowed"});
            await applyRequestMiddleware(req, queryOf(req), this.wires);
            body = await readBody(req, this.bodyLimitOf(req));
        } catch (error: unknown) {
            return refuse(res, error, this.wires);
        }
        applyResponseMiddleware(res, this.wires);

        let id: RequestId | null = null;
        try {
            const message = parseMessage(body.toString("utf8"));
            if (!("id" in message)) {
                // No client notification is defined on Streamable HTTP in this revision.
                res.writeHead(202).end();
                return "OK";
            }
            id = requestIdOf(message.id);
            checkHeaders(req, message);
            const params = message.params ?? {};
            if (message.method === "server/discover") sendJson(res, 200, {jsonrpc: "2.0", id, result: this.discover()});
            else if (message.method === "tools/list") sendJson(res, 200, {jsonrpc: "2.0", id, result: this.list(params, await this.upstreamTools(req, id))});
            else if (message.method === "tools/call") return await this.call(req, res, id, params, body);
            else throw new RpcFailure(METHOD_NOT_FOUND, `Method not found: ${message.method}`);
            return "OK";
        } catch (error: unknown) {
            // Mid-stream, only the server can end it: it destroys a half-sent response.
            if (res.headersSent) throw error;
            if (error instanceof UpstreamAnswer) return relay(res, error.response, error.body);
            if (error instanceof PAYLOAD_TOO_LARGE) return refuse(res, error, this.wires);
            const failed = error instanceof RpcFailure ? error : internalError(error);
            sendJson(res, failed.status, {jsonrpc: "2.0", id, error: {code: failed.code, message: failed.message, data: failed.data}});
            return RPC_ERROR_NAMES[failed.code];
        }
    }

    /** A tool call's own tool's limit and the envelope, the tool named by its Mcp-Name (checkHeaders holds the body
     *  to it); else the default. */
    private bodyLimitOf(req: http.IncomingMessage): number {
        const tool = header(req, "mcp-method") === "tools/call" ? this.tools.get(decoded(header(req, "mcp-name")) ?? "") : undefined;
        return tool ? (tool.tool.def.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES) + ENVELOPE_BYTES : DEFAULT_MAX_BODY_BYTES;
    }

    private discover(): GGMcpDiscovery {
        return {
            resultType: "complete",
            supportedVersions: [MCP_PROTOCOL_VERSION],
            instructions: this.endpoint.instructions,
            capabilities: {tools: {listChanged: false}},
            _meta: {"io.modelcontextprotocol/serverInfo": this.serverInfo},
            ttlMs: LIST_TTL_MS,
            cacheScope: "public",
        };
    }

    /** This server's listed tools, then the upstream's it doesn't have. */
    private list(params: JsonObject, upstreamTools: GGMcpListedTool[]): JsonObject {
        const cursor = params.cursor;
        const start = cursor === undefined ? 0 : typeof cursor === "string" && /^\d+$/.test(cursor) ? Number(cursor) : -1;
        const tools = [
            ...[...this.tools.values()].filter(tool => tool.tool.options.listed !== false).map(tool => tool.listed),
            ...upstreamTools.filter(tool => !this.tools.has(tool.name)),
        ];
        if (start < 0 || start > tools.length) throw new RpcFailure(INVALID_PARAMS, "Invalid cursor");
        const end = start + PAGE_SIZE;
        return {
            resultType: "complete",
            tools: tools.slice(start, end),
            nextCursor: end < tools.length ? String(end) : undefined,
            ttlMs: LIST_TTL_MS,
            // The upstream's tools are the ones it lists to this caller.
            cacheScope: this.upstream ? "private" : "public",
        };
    }

    /** Answers the call; returns its `result` label: OK, FORWARDED to the upstream, or CANCELLED when the caller left first. */
    private async call(req: http.IncomingMessage, res: http.ServerResponse, id: RequestId, params: JsonObject, body: Buffer): Promise<string> {
        const name = params.name;
        const args = params.arguments ?? undefined;
        if (typeof name !== "string") throw new RpcFailure(INVALID_PARAMS, "params.name must be a tool name");
        if (args !== undefined && !isObject(args)) throw new RpcFailure(INVALID_PARAMS, "params.arguments must be an object");
        const tool = this.tools.get(name);
        if (!tool && this.upstream) return this.forward(this.upstream, req, res, body);
        if (!tool) throw new RpcFailure(INVALID_PARAMS, `Unknown tool: ${name}`, {[UNKNOWN_TOOL_KEY]: name});
        // The body may be over the tool's limit by the envelope; its arguments, as over HTTP, may not.
        const limit = tool.tool.def.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
        if (body.length > limit && Buffer.byteLength(JSON.stringify(args ?? {})) > limit) {
            throw new PAYLOAD_TOO_LARGE({displayMessage: `${name}'s arguments exceed its limit of ${limit} bytes`});
        }

        const send = (message: JsonObject) => {
            if (!res.headersSent) {
                res.writeHead(200, {"content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no"});
            }
            res.write(`data: ${JSON.stringify(message)}\n\n`);
        };
        GGCall.SIGNAL.set(abortedOnClose(res));
        const progressToken = (params._meta as JsonObject | undefined)?.progressToken;
        let keepalive: ReturnType<typeof setInterval> | undefined;
        if (typeof progressToken === "string" || typeof progressToken === "number") {
            // MCP requires each notification's progress to increase, so a report that doesn't is dropped. A keepalive tick
            // nudges the last value sent up by a billionth of it: increasing, and invisible next to a tool's own steps.
            let sent = -Infinity, lastTotal: number | undefined;
            const report = (progress: number, total?: number) => {
                if (progress <= sent || res.writableEnded || res.closed) return;
                sent = progress;
                send({jsonrpc: "2.0", method: "notifications/progress", params: {progressToken, progress, total}});
            };
            GGCall.PROGRESS.set((progress, total) => {
                lastTotal = total;
                report(progress, total);
            });
            // A client and the proxies between restart their idle timeouts on progress, so a long tool body stays alive.
            const tick = () => report(sent === -Infinity ? 0 : sent + Math.max(Math.abs(sent), 1) * 1e-9, lastTotal);
            keepalive = GGLocator.setInterval(tick, KEEPALIVE_MS);
            if (res.closed) clearInterval(keepalive);
            else res.once("close", () => clearInterval(keepalive));
        }

        // Missing arguments are an optional input's undefined, as over HTTP; else the empty object a client may leave out.
        const input = tool.tool.def.input && (args ?? (tool.tool.def.input.def.optional ? undefined : {}));
        const result = await tool.run(input).finally(() => clearInterval(keepalive));
        if (res.closed) return "CANCELLED";
        const response = {jsonrpc: "2.0", id, result: result.success === true ? success(tool, result) : failure(tool.tool.def, result)};
        if (res.headersSent) {
            send(response);
            res.end();
        } else {
            sendJson(res, 200, response);
        }
        return "OK";
    }

    /** The call as it came, to the upstream; its answer, a progress stream too, back as it comes. */
    private async forward(upstream: GGMcpUpstream, req: http.IncomingMessage, res: http.ServerResponse, body: Buffer): Promise<string> {
        const signal = abortedOnClose(res)();
        try {
            const response = await this.toUpstream(upstream, req, req.headers, body.toString("utf8"), signal);
            res.writeHead(response.status, relayedHeaders(response));
            if (response.body) await pipeline(response.body, res);
            else res.end();
            return "FORWARDED";
        } catch (error: unknown) {
            if (signal.aborted) return "CANCELLED";
            throw error;
        }
    }

    /** Every page of the upstream's tools/list, asked as the caller in the caller's request id; its answer as it came
     *  when it isn't a list. */
    private async upstreamTools(req: http.IncomingMessage, id: RequestId): Promise<GGMcpListedTool[]> {
        const upstream = this.upstream;
        if (!upstream) return [];
        const tools: GGMcpListedTool[] = [];
        let cursor: unknown;
        do {
            const message = {
                jsonrpc: "2.0",
                id,
                method: "tools/list",
                params: {cursor, _meta: {"io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION}},
            };
            const headers = {...req.headers, "mcp-method": "tools/list", "mcp-protocol-version": MCP_PROTOCOL_VERSION};
            const response = await this.toUpstream(upstream, req, headers, JSON.stringify(message), AbortSignal.timeout(UPSTREAM_LIST_TIMEOUT_MS));
            const text = await response.text();
            const page = response.status === 200 && response.headers.get("content-type")?.startsWith("application/json") ? JSON.parse(text) as JsonObject : undefined;
            const result = page?.result as {tools: GGMcpListedTool[], nextCursor?: string} | undefined;
            if (!result) throw new UpstreamAnswer(response, text);
            if (result.nextCursor !== undefined && result.nextCursor === cursor) throw new Error(`Upstream repeated its tools/list cursor ${cursor}`);
            tools.push(...result.tools);
            cursor = result.nextCursor;
        } while (cursor !== undefined);
        return tools;
    }

    /** POSTs to the upstream at the request's path, with the MCP headers and the endpoint's wire headers it was sent. */
    private async toUpstream(upstream: GGMcpUpstream, req: http.IncomingMessage, sent: http.IncomingHttpHeaders, body: string, signal: AbortSignal): Promise<Response> {
        const base = upstream.url?.() ?? await discoveryUrlResolver(mcpDiscoveryApi(this.endpoint));
        const names = ["content-type", "accept", "user-agent", "mcp-protocol-version", "mcp-method", "mcp-name", ...this.wires.flatMap(mw => Object.keys(mw.headers ?? {}))];
        const headers: Record<string, string> = {};
        for (const name of names.map(n => n.toLowerCase())) {
            const value = sent[name];
            if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(", ") : value;
        }
        // The router matched `${at}/*` on the raw path, which `..` can leave: fetch would resolve it.
        const {pathname, search} = new URL(req.url ?? this.at, "http://x");
        if (pathname !== this.at && !pathname.startsWith(this.at + "/")) throw new RpcFailure(INVALID_REQUEST, "Path outside the endpoint");
        const path = pathname + search;
        return nodeDefaultTransport(base + path, {
            method: "POST",
            headers,
            body,
            signal,
            path,
        });
    }
}

const UPSTREAM_LIST_TIMEOUT_MS = 15_000;
/** The upstream's answer headers passed back: what MCP and a refusal carry. */
const RELAYED_HEADERS = ["content-type", "cache-control", "x-accel-buffering", "www-authenticate", "retry-after"];

/** An upstream answer that isn't a tools/list (a refusal, a JSON-RPC error), for the caller as it came. */
class UpstreamAnswer extends Error {
    public readonly response: Response
    public readonly body: string

    constructor(response: Response, body: string) {
        super(`Upstream answered ${response.status}`);
        this.response = response;
        this.body = body;
    }
}

function relayedHeaders(response: Response): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const name of RELAYED_HEADERS) {
        const value = response.headers.get(name);
        if (value !== null) headers[name] = value;
    }
    return headers;
}

function relay(res: http.ServerResponse, response: Response, body: string): string {
    res.writeHead(response.status, relayedHeaders(response)).end(body);
    return "FORWARDED";
}

/** The endpoint as `server/discover` describes it. */
export interface GGMcpDiscovery {
    resultType: "complete"
    supportedVersions: string[]
    instructions?: string
    capabilities: {tools: {listChanged: boolean}}
    _meta: {"io.modelcontextprotocol/serverInfo": {name: string, version: string}}
    ttlMs: number
    cacheScope: "public"
}

/** A tool as `tools/list` lists it. */
export interface GGMcpListedTool {
    name: string
    description: string
    inputSchema: JsonObject
    outputSchema?: JsonObject
    annotations?: {
        title?: string
        readOnlyHint?: boolean
        destructiveHint?: boolean
        idempotentHint?: boolean
        openWorldHint?: boolean
    }
}

/** As tools/list sends it, JSON leaving out what is undefined. Only an object is structured output: what every client
 *  revision takes (an earlier one refuses a whole list with another `outputSchema`); any other result is its JSON text. */
function listedTool(tool: GGMcpTool): GGMcpListedTool {
    const {title, readOnly, destructive, idempotent, openWorld} = tool.options;
    const annotations = {
        title,
        readOnlyHint: readOnly,
        destructiveHint: destructive,
        idempotentHint: idempotent,
        openWorldHint: openWorld,
    };
    // Its result always carries the structured content the schema promises: not one that may be absent or null.
    const output = tool.def.success?.toSchemaDescription();
    const structured = output?.node.kind === "object" && !output.optional && !output.nullable;
    return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.def.input ? jsonSchemaOf(tool.def.input) : {type: "object"},
        outputSchema: structured ? schemaDescriptionToOpenApi(output) as JsonObject : undefined,
        annotations: Object.values(annotations).some(value => value !== undefined) ? annotations : undefined,
    };
}

function jsonSchemaOf(schema: NonNullable<GGContractMethod["input"]>): JsonObject {
    return schemaDescriptionToOpenApi(schema.toSchemaDescription()) as JsonObject;
}

function success({tool: {def}, listed}: ServedTool, result: OK<unknown>): JsonObject {
    if (!def.success) return {resultType: "complete", content: [{type: "text", text: "OK"}]};
    try {
        GGContractExecutor.assertResponse(def.success, result);
    } catch (invalid: unknown) {
        const error = ERROR.fromUnknown(invalid);
        GGLog.error("MCP", error);
        return failure(def, error);
    }
    const json = def.success.unsafeStringify(result.data) ?? "null";
    return {resultType: "complete", content: [{type: "text", text: json}], structuredContent: listed.outputSchema ? JSON.parse(json) : undefined};
}

/** The error as the caller reads it: its type, display message and declared data, never its debug context. */
function failure(def: GGContractMethod, error: ERROR<string, unknown>): JsonObject {
    let shown: ERROR<string, unknown> = error;
    let data: unknown;
    try {
        const dataSchema = errorResponseSchema(def, error);
        if (dataSchema && error.data !== undefined) {
            GGContractExecutor.assertResponse(dataSchema, error);
            data = JSON.parse(dataSchema.unsafeStringify(error.data) ?? "null");
        }
    } catch (invalid: unknown) {
        shown = ERROR.fromUnknown(invalid);
        GGLog.error("MCP", shown);
    }
    return {resultType: "complete", isError: true, content: [{type: "text", text: JSON.stringify({...shownError(shown), data})}]};
}

/** Refused before the JSON-RPC message (origin, a wire, the body's size): its status, `{error, message}`, and on a 401 the wire's challenge. */
function refuse(res: http.ServerResponse, error: unknown, wires: readonly GGTransportMiddleware[]): string {
    const refused = ERROR.fromUnknown(error);
    applyResponseMiddleware(res, wires);
    if (refused instanceof SERVER_ERROR) GGLog.error("MCP", refused);
    const challenge = wireChallengeOf(refused);
    res.writeHead(refused.statusCode, {"content-type": "application/json", ...challenge ? {"www-authenticate": challenge} : {}});
    res.end(JSON.stringify(shownError(refused)));
    return refused.type;
}

/** A throw that isn't an RpcFailure (a bug: what the protocol expects throws one): logged, answered as JSON-RPC's
 *  internal error. */
function internalError(error: unknown): RpcFailure {
    GGLog.error("MCP", ERROR.fromUnknown(error));
    return new RpcFailure(INTERNAL_ERROR, "Internal error");
}

/** The `data` key of the -32602 an unknown tool answers, naming it. */
export const UNKNOWN_TOOL_KEY = "unknownTool";

/** An error as the caller reads it, in an `isError` result's text (with `data`) or a refusal's body. */
export interface GGMcpShownError {
    error: string
    message: string
    data?: unknown
}

function shownError(error: ERROR<string, unknown>): GGMcpShownError {
    return {error: error.type, message: error.context?.displayMessage ?? error.type};
}

/** The error a shown one was: a message that is its type was no display message. */
export function errorJsonOf(shown: GGMcpShownError): ERROR_JSON {
    return {
        success: false,
        type: shown.error,
        data: shown.data,
        context: shown.message === shown.error ? undefined : {displayMessage: shown.message},
    };
}

type RpcMessage = JsonObject & {method: string, params?: JsonObject}

function parseMessage(body: string): RpcMessage {
    let message: unknown;
    try {
        message = JSON.parse(body);
    } catch {
        throw new RpcFailure(PARSE_ERROR, "Parse error");
    }
    if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string" || (message.params !== undefined && !isObject(message.params))) {
        throw new RpcFailure(INVALID_REQUEST, "Not a JSON-RPC 2.0 request");
    }
    return message as RpcMessage;
}

function requestIdOf(id: unknown): RequestId {
    if (typeof id === "string" || (typeof id === "number" && Number.isInteger(id))) return id;
    throw new RpcFailure(INVALID_REQUEST, "A request id is a string or an integer");
}

/** The transport's request metadata: the version this server speaks, and headers that match the body. */
function checkHeaders(req: http.IncomingMessage, message: RpcMessage): void {
    const version = header(req, "mcp-protocol-version");
    if (version === undefined) throw new RpcFailure(HEADER_MISMATCH, `Missing MCP-Protocol-Version header (this server speaks ${MCP_PROTOCOL_VERSION})`);
    if (version !== MCP_PROTOCOL_VERSION) {
        throw new RpcFailure(UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {supported: [MCP_PROTOCOL_VERSION], requested: version});
    }
    const meta = message.params?._meta;
    if (!isObject(meta) || meta["io.modelcontextprotocol/protocolVersion"] !== version) {
        throw new RpcFailure(HEADER_MISMATCH, "MCP-Protocol-Version header doesn't match _meta's io.modelcontextprotocol/protocolVersion");
    }
    if (header(req, "mcp-method") !== message.method) throw new RpcFailure(HEADER_MISMATCH, "Mcp-Method header doesn't match the body's method");
    if (message.method === "tools/call" && decoded(header(req, "mcp-name")) !== message.params?.name) {
        throw new RpcFailure(HEADER_MISMATCH, "Mcp-Name header doesn't match the body's params.name");
    }
}

function header(req: http.IncomingMessage, name: string): string | undefined {
    const value = req.headers[name];
    return Array.isArray(value) ? value[0] : value;
}

/** A header value in the transport's Base64 sentinel form, `=?base64?…?=`, decoded. */
function decoded(value: string | undefined): string | undefined {
    const base64 = value?.match(/^=\?base64\?(.*)\?=$/)?.[1];
    return base64 === undefined ? value : Buffer.from(base64, "base64").toString("utf8");
}

function isObject(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendJson(res: http.ServerResponse, status: number, body: JsonObject): void {
    res.writeHead(status, {"content-type": "application/json"}).end(JSON.stringify(body));
}

function queryOf(req: http.IncomingMessage): Record<string, string> {
    const url = req.url ?? "/";
    const at = url.indexOf("?");
    return at === -1 ? {} : Object.fromEntries(new URLSearchParams(url.substring(at + 1)));
}
