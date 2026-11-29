import type http from "http";
import {existsSync, readFileSync} from "fs";
import {ERROR, GGContractExecutor, GGContractImplementation, GGContractMethod, GGPermissionChecker, type GGRequirement, NOT_AUTHORIZED, OK, SERVER_ERROR} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";
import {GGLocator} from "@grest-ts/locator";
import {abortedOnClose, applyRequestMiddleware, applyResponseMiddleware, contractMethodCall, DEFAULT_MAX_BODY_BYTES, GGAuthority, GGCall, GGContractMethodCall, GGHttpServer, wireChallenge} from "@grest-ts/http";
import {schemaDescriptionToOpenApi} from "@grest-ts/openapi";
import {GGLog} from "@grest-ts/logger";
import type {GGMcpSchema, GGMcpTool} from "../schema/GGMcpSchema";

export const MCP_PROTOCOL_VERSION = "2026-07-28";

const PAGE_SIZE = 100;
const LIST_TTL_MS = 5 * 60_000;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

type JsonObject = Record<string, unknown>
type RequestId = string | number

interface ListedTool {
    name: string
    description: string
    inputSchema: JsonObject
    outputSchema?: JsonObject
    annotations?: JsonObject
}

interface ServedTool {
    schema: GGMcpSchema<any>
    tool: GGMcpTool
    listed: ListedTool
    authority: GGAuthority | undefined
    requirements: readonly GGRequirement[]
    run: GGContractMethodCall
}

interface CallerWires {
    schema: string
    wires: readonly GGTransportMiddleware[]
}

class RpcFailure {
    public readonly status: number
    public readonly code: number
    public readonly message: string
    public readonly data?: unknown

    constructor(status: number, code: number, message: string, data?: unknown) {
        this.status = status;
        this.code = code;
        this.message = message;
        this.data = data;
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
    if (!endpoint) byPath.set(schema.path, endpoint = new McpEndpoint(http, schema.path));
    endpoint.add(schema, implementation, middlewares);
}

class McpEndpoint {

    private readonly tools = new Map<string, ServedTool>();
    private readonly serverInfo = {name: GGLocator.getScope().serviceName, version: packageVersion()};
    private callerWires: CallerWires | undefined;
    private maxBodyBytes = DEFAULT_MAX_BODY_BYTES;
    private readonly http: GGHttpServer;

    constructor(http: GGHttpServer, path: string) {
        this.http = http;
        const at = "/" + path;
        const owner = `mcp:${path}`;
        http.registerCorsHeaders(["mcp-protocol-version", "mcp-method", "mcp-name"]);
        http.registerRoute("POST", at, this.post, owner);
        for (const method of ["GET", "DELETE"] as const) {
            http.registerRoute(method, at, async (_req, res) => {
                res.writeHead(405, {allow: "POST"}).end();
            }, owner);
        }
        http.announce(at.replace(/(\/[*:]|\*).*$/, ""), owner);
    }

    public add(schema: GGMcpSchema<any>, implementation: GGContractImplementation<any>, middlewares: readonly GGTransportMiddleware[]): void {
        const wires = [...schema.use.filter(mw => !(mw instanceof GGAuthority)), ...middlewares];
        if (!this.callerWires) {
            this.callerWires = {schema: schema.name, wires};
            for (const mw of wires) {
                this.http.registerCorsHeaders(Object.keys(mw.headers ?? {}));
                this.http.registerCorsExposeHeaders(Object.keys(mw.responseHeaders ?? {}));
            }
        } else if (wires.length !== this.callerWires.wires.length || wires.some((mw, i) => mw !== this.callerWires?.wires[i])) {
            throw new Error(`MCP /${schema.path}: ${schema.name} and ${this.callerWires.schema} identify the caller with different wires; every schema of a path needs the same ones (its authority may differ)`);
        }
        const authority = schema.use.find((mw): mw is GGAuthority => mw instanceof GGAuthority);
        for (const tool of schema.tools) {
            const taken = this.tools.get(tool.name);
            if (taken) throw new Error(`MCP /${schema.path}: tool ${tool.name} is both ${schema.name}.${tool.method} and ${taken.schema.name}.${taken.tool.method}`);
            this.maxBodyBytes = Math.max(this.maxBodyBytes, tool.def.maxBodyBytes ?? 0);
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
        const wires = this.callerWires?.wires ?? [];
        try {
            await applyRequestMiddleware(req, queryOf(req), wires);
        } catch (error: unknown) {
            refuse(res, error);
            return;
        }
        applyResponseMiddleware(res, wires);

        const body = await readBody(req, this.maxBodyBytes);
        if (body === undefined) {
            res.writeHead(413).end();
            return;
        }
        let id: RequestId | null = null;
        try {
            const message = parseMessage(body);
            if (message.notification) {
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
            throw new RpcFailure(404, METHOD_NOT_FOUND, `Method not found: ${message.method}`);
        } catch (error: unknown) {
            if (!(error instanceof RpcFailure)) throw error;
            sendJson(res, error.status, {jsonrpc: "2.0", id, error: {code: error.code, message: error.message, ...error.data !== undefined ? {data: error.data} : {}}});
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
        if (start < 0 || start > visible.length) throw new RpcFailure(200, INVALID_PARAMS, "Invalid cursor");
        const end = start + PAGE_SIZE;
        return {
            resultType: "complete",
            tools: visible.slice(start, end).map(tool => tool.listed),
            ...end < visible.length ? {nextCursor: String(end)} : {},
            ttlMs: LIST_TTL_MS,
            cacheScope: served.some(tool => tool.authority?.listsPerCaller()) ? "private" : "public",
        };
    }

    private canList(tool: ServedTool): Promise<boolean> {
        return tool.authority ? tool.authority.canList({api: tool.schema.name, method: tool.tool.method}, tool.requirements) : Promise.resolve(true);
    }

    private async call(req: http.IncomingMessage, res: http.ServerResponse, id: RequestId, params: JsonObject): Promise<void> {
        const name = params.name;
        const args = params.arguments ?? {};
        if (typeof name !== "string") throw new RpcFailure(200, INVALID_PARAMS, "params.name must be a tool name");
        if (typeof args !== "object" || args === null || Array.isArray(args)) throw new RpcFailure(200, INVALID_PARAMS, "params.arguments must be an object");
        const tool = this.tools.get(name);
        if (!tool || !await this.canList(tool)) throw new RpcFailure(200, INVALID_PARAMS, `Unknown tool: ${name}`);

        let streaming = false;
        let done = false;
        const send = (message: JsonObject) => {
            if (!streaming) {
                streaming = true;
                res.writeHead(200, {"content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no"});
            }
            res.write(`data: ${JSON.stringify(message)}\n\n`);
        };
        const signal = abortedOnClose(res);
        GGCall.SIGNAL.set(signal);
        const progressToken = (params._meta as JsonObject | undefined)?.progressToken;
        if (typeof progressToken === "string" || typeof progressToken === "number") {
            GGCall.PROGRESS.set((progress, total) => {
                if (done || signal.aborted) return;
                send({jsonrpc: "2.0", method: "notifications/progress", params: {progressToken, progress, ...total !== undefined ? {total} : {}}});
            });
        }

        const result = await tool.run(tool.tool.def.input ? args : undefined);
        done = true;
        if (signal.aborted) return;
        const response = {jsonrpc: "2.0", id, result: result.success === true ? success(tool.tool.def, result) : failure(tool.tool.def, result)};
        if (!streaming) return sendJson(res, 200, response);
        send(response);
        res.end();
    }
}

function listedTool(tool: GGMcpTool): ListedTool {
    const {title, readOnly, destructive, idempotent, openWorld} = tool.options;
    const annotations = Object.fromEntries(Object.entries({
        title,
        readOnlyHint: readOnly,
        destructiveHint: destructive,
        idempotentHint: idempotent,
        openWorldHint: openWorld,
    }).filter(([, value]) => value !== undefined));
    return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.def.input ? jsonSchemaOf(tool.def.input) : {type: "object"},
        ...tool.def.success ? {outputSchema: jsonSchemaOf(tool.def.success)} : {},
        ...Object.keys(annotations).length ? {annotations} : {},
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
    const body = {
        error: shown.type,
        message: shown.context?.displayMessage ?? shown.type,
        ...data !== undefined ? {data} : {},
    };
    return {resultType: "complete", isError: true, content: [{type: "text", text: JSON.stringify(body)}]};
}

/** A wire refused the request: its status, `{error, message}`, and on a 401 the wire's challenge. */
function refuse(res: http.ServerResponse, error: unknown): void {
    const refused = ERROR.fromUnknown(error);
    if (refused instanceof SERVER_ERROR) GGLog.error("MCP", refused);
    const challenge = refused instanceof NOT_AUTHORIZED ? wireChallenge() : undefined;
    res.writeHead(refused.statusCode, {"content-type": "application/json", ...challenge ? {"www-authenticate": challenge} : {}});
    res.end(JSON.stringify({error: refused.type, message: refused.context?.displayMessage ?? refused.type}));
}

interface RpcMessage {
    /** A notification has none. */
    id?: unknown
    method: string
    params?: JsonObject
    notification: boolean
}

function parseMessage(body: string): RpcMessage {
    let message: unknown;
    try {
        message = JSON.parse(body);
    } catch {
        throw new RpcFailure(400, PARSE_ERROR, "Parse error");
    }
    if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string" || (message.params !== undefined && !isObject(message.params))) {
        throw new RpcFailure(400, INVALID_REQUEST, "Not a JSON-RPC 2.0 request");
    }
    return {id: message.id, method: message.method, params: message.params, notification: !("id" in message)};
}

function requestIdOf(id: unknown): RequestId {
    if (typeof id === "string" || (typeof id === "number" && Number.isInteger(id))) return id;
    throw new RpcFailure(400, INVALID_REQUEST, "A request id is a string or an integer");
}

/** The transport's request metadata: the version this server speaks, and headers that match the body. */
function checkHeaders(req: http.IncomingMessage, message: RpcMessage): void {
    const version = header(req, "mcp-protocol-version");
    if (version === undefined) throw new RpcFailure(400, HEADER_MISMATCH, `Missing MCP-Protocol-Version header (this server speaks ${MCP_PROTOCOL_VERSION})`);
    if (version !== MCP_PROTOCOL_VERSION) {
        throw new RpcFailure(400, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {supported: [MCP_PROTOCOL_VERSION], requested: version});
    }
    const meta = message.params?._meta;
    if (!isObject(meta) || meta["io.modelcontextprotocol/protocolVersion"] !== version) {
        throw new RpcFailure(400, HEADER_MISMATCH, "MCP-Protocol-Version header doesn't match _meta's io.modelcontextprotocol/protocolVersion");
    }
    if (header(req, "mcp-method") !== message.method) throw new RpcFailure(400, HEADER_MISMATCH, "Mcp-Method header doesn't match the body's method");
    if (message.method === "tools/call" && decoded(header(req, "mcp-name")) !== message.params?.name) {
        throw new RpcFailure(400, HEADER_MISMATCH, "Mcp-Name header doesn't match the body's params.name");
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

/** The body as text; undefined when it is over `maxBytes`. */
async function readBody(req: http.IncomingMessage, maxBytes: number): Promise<string | undefined> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
        total += chunk.length;
        // Over the cap: keep draining so the 413 reaches the client, but hold nothing.
        if (total > maxBytes) chunks.length = 0;
        else chunks.push(chunk);
    }
    return total > maxBytes ? undefined : Buffer.concat(chunks).toString("utf8");
}

function queryOf(req: http.IncomingMessage): Record<string, string> {
    const url = req.url ?? "/";
    const at = url.indexOf("?");
    return at === -1 ? {} : Object.fromEntries(new URLSearchParams(url.substring(at + 1)));
}

/** This package's version: serverInfo's, as grest-ts runtimes carry none of their own. */
function packageVersion(): string {
    for (let dir = new URL(".", import.meta.url); ; dir = new URL("..", dir)) {
        const file = new URL("package.json", dir);
        if (existsSync(file)) return (JSON.parse(readFileSync(file, "utf8")) as {version: string}).version;
        if (dir.pathname === "/") throw new Error("@grest-ts/mcp: no package.json above " + import.meta.url);
    }
}
