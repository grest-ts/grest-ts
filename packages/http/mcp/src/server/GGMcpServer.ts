import type http from "http";
import {ERROR, FORBIDDEN, GGContractExecutor, GGContractImplementation, GGContractMethod, GGPermissionChecker, type GGRequirement, OK, SERVER_ERROR} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";
import {GGLocator} from "@grest-ts/locator";
import {abortedOnClose, applyRequestMiddleware, applyResponseMiddleware, contractMethodCall, DEFAULT_MAX_BODY_BYTES, GGAuthority, GGCall, GGContractMethodCall, GGHttpServer, readBody, wireChallengeOf} from "@grest-ts/http";
import {schemaDescriptionToOpenApi} from "@grest-ts/openapi";
import {GGLog} from "@grest-ts/logger";
import type {GGMcpSchema, GGMcpTool} from "../schema/GGMcpSchema";
import {PACKAGE_VERSION} from "../_dedupCheck";

export const MCP_PROTOCOL_VERSION = "2026-07-28";

const PAGE_SIZE = 100;
const LIST_TTL_MS = 5 * 60_000;
const KEEPALIVE_MS = 10_000;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

type JsonObject = Record<string, unknown>
type RequestId = string | number

interface ServedTool {
    schema: GGMcpSchema<any>
    tool: GGMcpTool
    listed: JsonObject
    authority: GGAuthority | undefined
    requirements: readonly GGRequirement[]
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

const ENDPOINTS = new WeakMap<GGHttpServer, Map<string, McpEndpoint>>();

/** Serves the schema's tools at its path, joining the endpoint an earlier schema of that path started. */
export function mountMcp(schema: GGMcpSchema<any>, implementation: GGContractImplementation<any>, http: GGHttpServer, middlewares: readonly GGTransportMiddleware[]): void {
    http._registerContractSurface({
        name: `MCP ${schema.name}`,
        apiMiddlewares: schema.use,
        contract: {methods: Object.fromEntries(schema.tools.map(tool => [tool.method, tool.def]))},
    });
    let byPath = ENDPOINTS.get(http);
    if (!byPath) ENDPOINTS.set(http, byPath = new Map());
    let endpoint = byPath.get(schema.path);
    if (!endpoint) byPath.set(schema.path, endpoint = new McpEndpoint(http, schema, middlewares));
    endpoint.add(schema, implementation, middlewares);
}

class McpEndpoint {

    private readonly tools = new Map<string, ServedTool>();
    private readonly serverInfo = {name: GGLocator.getScope().serviceName, version: PACKAGE_VERSION};
    private readonly http: GGHttpServer;
    /** The schema whose caller wires every schema of the path has. */
    private readonly wiresOf: string;
    private readonly wires: readonly GGTransportMiddleware[];

    constructor(http: GGHttpServer, first: GGMcpSchema<any>, middlewares: readonly GGTransportMiddleware[]) {
        this.http = http;
        this.wiresOf = first.name;
        this.wires = callerWires(first, middlewares);
        const at = "/" + first.path;
        const owner = `mcp:${first.path}`;
        http.registerCorsHeaders(["mcp-protocol-version", "mcp-method", "mcp-name"]);
        http.registerCorsExposeHeaders(["www-authenticate"]);
        for (const mw of this.wires) {
            http.registerCorsHeaders(Object.keys(mw.headers ?? {}));
            http.registerCorsExposeHeaders(Object.keys(mw.responseHeaders ?? {}));
        }
        http.registerRoute("POST", at, this.post, owner);
        for (const method of ["GET", "DELETE"] as const) {
            http.registerRoute(method, at, async (_req, res) => {
                res.writeHead(405, {allow: "POST"}).end();
            }, owner);
        }
        http.announce(at, owner);
    }

    public add(schema: GGMcpSchema<any>, implementation: GGContractImplementation<any>, middlewares: readonly GGTransportMiddleware[]): void {
        const wires = callerWires(schema, middlewares);
        if (wires.length !== this.wires.length || wires.some((mw, i) => mw !== this.wires[i])) {
            throw new Error(`MCP /${schema.path}: ${schema.name} and ${this.wiresOf} identify the caller with different wires; every schema of a path needs the same ones (its authority may differ)`);
        }
        const authority = schema.use.find((mw): mw is GGAuthority => mw instanceof GGAuthority);
        for (const tool of schema.tools) {
            const taken = this.tools.get(tool.name);
            if (taken) throw new Error(`MCP /${schema.path}: tool ${tool.name} is both ${schema.name}.${tool.method} and ${taken.schema.name}.${taken.tool.method}`);
            this.tools.set(tool.name, {
                schema,
                tool,
                listed: listedTool(tool),
                authority,
                requirements: GGPermissionChecker.requirementsOf(tool.def.permission),
                run: contractMethodCall({api: schema.name, method: tool.method, contract: tool.def, implementation, use: schema.use}),
            });
        }
    }

    private post = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
        let body: string;
        try {
            if (!this.http.allowsOrigin(req)) throw new FORBIDDEN({displayMessage: "Origin not allowed"});
            await applyRequestMiddleware(req, queryOf(req), this.wires);
            body = (await readBody(req, DEFAULT_MAX_BODY_BYTES)).toString("utf8");
        } catch (error: unknown) {
            refuse(res, error, this.wires);
            return;
        }
        applyResponseMiddleware(res, this.wires);

        let id: RequestId | null = null;
        try {
            const message = parseMessage(body);
            if (!("id" in message)) {
                // No client notification is defined on Streamable HTTP in this revision.
                res.writeHead(202).end();
                return;
            }
            id = requestIdOf(message.id);
            checkHeaders(req, message);
            const params = message.params ?? {};
            if (message.method === "server/discover") return sendJson(res, 200, {jsonrpc: "2.0", id, result: this.discover()});
            if (message.method === "tools/list") return sendJson(res, 200, {jsonrpc: "2.0", id, result: await this.list(params)});
            if (message.method === "tools/call") return await this.call(req, res, id, params);
            throw new RpcFailure(METHOD_NOT_FOUND, `Method not found: ${message.method}`);
        } catch (error: unknown) {
            // Mid-stream, only the server can end it: it destroys a half-sent response.
            if (res.headersSent) throw error;
            const failed = error instanceof RpcFailure ? error : internalError(error);
            sendJson(res, failed.status, {jsonrpc: "2.0", id, error: {code: failed.code, message: failed.message, data: failed.data}});
        }
    };

    private discover(): JsonObject {
        return {
            resultType: "complete",
            supportedVersions: [MCP_PROTOCOL_VERSION],
            capabilities: {tools: {listChanged: false}},
            _meta: {"io.modelcontextprotocol/serverInfo": this.serverInfo},
            ttlMs: LIST_TTL_MS,
            cacheScope: "public",
        };
    }

    private async list(params: JsonObject): Promise<JsonObject> {
        const cursor = params.cursor;
        const start = cursor === undefined ? 0 : typeof cursor === "string" && /^\d+$/.test(cursor) ? Number(cursor) : -1;
        const served = [...this.tools.values()];
        const shown = await Promise.all(served.map(tool => this.canList(tool)));
        const visible = served.filter((_tool, i) => shown[i]);
        if (start < 0 || start > visible.length) throw new RpcFailure(INVALID_PARAMS, "Invalid cursor");
        const end = start + PAGE_SIZE;
        return {
            resultType: "complete",
            tools: visible.slice(start, end).map(tool => tool.listed),
            nextCursor: end < visible.length ? String(end) : undefined,
            ttlMs: LIST_TTL_MS,
            cacheScope: served.some(tool => tool.authority) ? "private" : "public",
        };
    }

    private async canList(tool: ServedTool): Promise<boolean> {
        return !tool.authority || tool.authority.canList({api: tool.schema.name, method: tool.tool.method}, tool.requirements);
    }

    private async call(req: http.IncomingMessage, res: http.ServerResponse, id: RequestId, params: JsonObject): Promise<void> {
        const name = params.name;
        const args = params.arguments ?? {};
        if (typeof name !== "string") throw new RpcFailure(INVALID_PARAMS, "params.name must be a tool name");
        if (typeof args !== "object" || args === null || Array.isArray(args)) throw new RpcFailure(INVALID_PARAMS, "params.arguments must be an object");
        const tool = this.tools.get(name);
        if (!tool || !await this.canList(tool)) throw new RpcFailure(INVALID_PARAMS, `Unknown tool: ${name}`);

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

        const result = await tool.run(tool.tool.def.input ? args : undefined).finally(() => clearInterval(keepalive));
        if (res.closed) return;
        const response = {jsonrpc: "2.0", id, result: result.success === true ? success(tool.tool.def, result) : failure(tool.tool.def, result)};
        if (!res.headersSent) return sendJson(res, 200, response);
        send(response);
        res.end();
    }
}

/** The non-GGAuthority members of `use`, then the GGHttp's middleware. */
function callerWires(schema: GGMcpSchema<any>, middlewares: readonly GGTransportMiddleware[]): readonly GGTransportMiddleware[] {
    return [...schema.use.filter(mw => !(mw instanceof GGAuthority)), ...middlewares];
}

/** As tools/list sends it, JSON leaving out what is undefined. */
function listedTool(tool: GGMcpTool): JsonObject {
    const {title, readOnly, destructive, idempotent, openWorld} = tool.options;
    const annotations = {
        title,
        readOnlyHint: readOnly,
        destructiveHint: destructive,
        idempotentHint: idempotent,
        openWorldHint: openWorld,
    };
    return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.def.input ? jsonSchemaOf(tool.def.input) : {type: "object"},
        outputSchema: tool.def.success && jsonSchemaOf(tool.def.success),
        annotations: Object.values(annotations).some(value => value !== undefined) ? annotations : undefined,
    };
}

function jsonSchemaOf(schema: NonNullable<GGContractMethod["input"]>): JsonObject {
    return schemaDescriptionToOpenApi(schema.toSchemaDescription()) as JsonObject;
}

function success(def: GGContractMethod, result: OK<unknown>): JsonObject {
    if (!def.success) return {resultType: "complete", content: [{type: "text", text: "OK"}]};
    try {
        GGContractExecutor.assertResponse(def.success, result);
    } catch (invalid: unknown) {
        const error = ERROR.fromUnknown(invalid);
        GGLog.error("MCP", error);
        return failure(def, error);
    }
    const json = def.success.unsafeStringify(result.data) ?? "null";
    return {resultType: "complete", content: [{type: "text", text: json}], structuredContent: JSON.parse(json)};
}

/** The error as the caller reads it: its type, display message and declared data, never its debug context. */
function failure(def: GGContractMethod, error: ERROR<string, unknown>): JsonObject {
    let shown: ERROR<string, unknown> = error;
    let data: unknown;
    try {
        const dataSchema = GGContractExecutor.getResponseSchema(def, error);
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
function refuse(res: http.ServerResponse, error: unknown, wires: readonly GGTransportMiddleware[]): void {
    const refused = ERROR.fromUnknown(error);
    applyResponseMiddleware(res, wires);
    if (refused instanceof SERVER_ERROR) GGLog.error("MCP", refused);
    const challenge = wireChallengeOf(refused);
    res.writeHead(refused.statusCode, {"content-type": "application/json", ...challenge ? {"www-authenticate": challenge} : {}});
    res.end(JSON.stringify(shownError(refused)));
}

/** A throw past the protocol (an authority's canList): logged, answered as JSON-RPC's internal error. */
function internalError(error: unknown): RpcFailure {
    GGLog.error("MCP", ERROR.fromUnknown(error));
    return new RpcFailure(INTERNAL_ERROR, "Internal error");
}

function shownError(error: ERROR<string, unknown>): JsonObject {
    return {error: error.type, message: error.context?.displayMessage ?? error.type};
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
