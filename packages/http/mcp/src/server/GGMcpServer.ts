import type http from "http";
import {Server} from "@modelcontextprotocol/sdk/server/index.js";
import {StreamableHTTPServerTransport} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
    CallToolRequestSchema,
    ErrorCode,
    ListToolsRequestSchema,
    McpError,
    type CallToolResult,
    type ServerNotification,
    type Tool,
    type ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import {ERROR, GGContractExecutor, GGContractMethod, NOT_AUTHORIZED, OK, SERVER_ERROR, VALIDATION_ERROR} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";
import {GGContext, GGContextStore} from "@grest-ts/context";
import {applyRequestMiddleware, applyResponseMiddleware, contractMethodCall, GGContractMethodCall, GGHttpServer} from "@grest-ts/http";
import {schemaDescriptionToOpenApi} from "@grest-ts/openapi";
import {GGLog} from "@grest-ts/logger";
import type {GGMcpSchema, GGMcpTool} from "../schema/GGMcpSchema";

/** The MCP request a hook runs for. The caller's identity is in context, put there by the schema's wires. */
export interface GGMcpRequestContext {
    /** The HTTP request carrying the MCP message. */
    request: http.IncomingMessage
    /** Aborts when the client goes away. */
    signal: AbortSignal
    /** Set on a call whose client asked for progress (`notifications/progress` with it). */
    progressToken?: string | number
    sendNotification(notification: ServerNotification): Promise<void>
}

/** Input fields taken from the caller's context, never from the model: each by field name. */
export type GGMcpFill = Record<string, (ctx: GGMcpRequestContext) => unknown | Promise<unknown>>

/** Calls this server's tools as the caller in context, for an extra tool that searches or dispatches them. */
export interface GGMcpTools {
    /** Every tool the caller may call (`visible`), listed or not, as `tools/list` would list it (extra tools excluded). */
    list(): Promise<Tool[]>
    /** Calls a tool the caller sees, as `tools/call` would (`onCall` included). Unknown or hidden: an McpError. */
    call(name: string, args: Record<string, unknown>): Promise<CallToolResult>
}

/** A tool the host serves itself, next to the contract's. */
export interface GGMcpExtraTool {
    tool: Tool
    /** Whether `tools/list` lists it to this caller; default always. Listed or not, it answers a call. */
    listed?(ctx: GGMcpRequestContext): boolean
    call(args: Record<string, unknown>, ctx: GGMcpRequestContext, tools: GGMcpTools): Promise<CallToolResult>
}

export interface GGMcpOptions {
    /** The server version reported on `initialize`. Default "0.0.0". */
    version?: string
    /** Implementations by namespace, for a contract no HTTP schema on this server serves. */
    implementations?: Record<string, object>
    annotate?(tool: GGMcpTool): ToolAnnotations | undefined
    /** The tools the caller may call, of `tools`; once per request. A tool left out isn't listed, and a call to it is an
     *  unknown tool. */
    visible?(tools: readonly GGMcpTool[], ctx: GGMcpRequestContext): readonly GGMcpTool[] | Promise<readonly GGMcpTool[]>
    /** The tools `tools/list` lists, of the visible ones; once per list. Only the listing: every visible tool stays
     *  callable by name and through `GGMcpTools` (a client that lists a few and searches the rest). */
    listed?(tools: readonly GGMcpTool[], ctx: GGMcpRequestContext): readonly GGMcpTool[] | Promise<readonly GGMcpTool[]>
    /** The tool's listed inputSchema, from the one built (fill and defaults applied). Only how the tool looks: pair a
     *  changed field with `input`, which maps the caller's arguments back to the contract's input. */
    inputSchema?(tool: GGMcpTool, schema: Tool["inputSchema"]): Tool["inputSchema"]
    /** The caller's arguments as the contract's input takes them, before fill, defaults and the input schema. A thrown
     *  contract error (e.g. VALIDATION_ERROR) is the tool's isError. */
    input?(tool: GGMcpTool, args: Record<string, unknown>, ctx: GGMcpRequestContext): Record<string, unknown> | Promise<Record<string, unknown>>
    /** Whether a listed tool carries its success's outputSchema. Default true; structuredContent is sent either way. */
    outputSchema?: boolean
    /** Fields every tool whose input has them takes from context, or the fields of each tool. A filled field isn't in
     *  the listed inputSchema, and a call that sends it is a VALIDATION_ERROR. */
    fill?: GGMcpFill | ((tool: GGMcpTool) => GGMcpFill | undefined)
    /** Like `fill`, but the caller may still send the field: it stays in inputSchema as optional, and only a field left
     *  out takes its value from context. A field can't be both filled and defaulted. */
    defaults?: GGMcpFill | ((tool: GGMcpTool) => GGMcpFill | undefined)
    /** The success as the caller gets it, structured and as text, e.g. without a field the model shouldn't see. The
     *  listed outputSchema stays the contract's: keep the value within it, or list none (`outputSchema: false`). */
    output?(tool: GGMcpTool, output: unknown): unknown
    /** The success's text content; default its JSON. `structuredContent` is the success either way. */
    format?(tool: GGMcpTool, output: unknown): string
    extraTools?: readonly GGMcpExtraTool[]
    /** Wraps each contract tool call, in the call's own context: audit, in-flight caps, timeouts. */
    onCall?(tool: GGMcpTool, ctx: GGMcpRequestContext, next: () => Promise<CallToolResult>): Promise<CallToolResult>
    /** The `WWW-Authenticate` header of the 401 a refused wire answers, e.g. an OAuth resource metadata challenge. */
    wwwAuthenticate?(request: http.IncomingMessage): string | undefined
}

interface ServedTool {
    tool: GGMcpTool
    listed: Tool
    fill: GGMcpFill
    defaults: GGMcpFill
    /** The success isn't an object, so it is `{result}`. */
    wrapped: boolean
    run: GGContractMethodCall
}

type JsonObjectSchema = Tool["inputSchema"];

export function startMcpServer(schema: GGMcpSchema, options: GGMcpOptions = {}, http: GGHttpServer, middlewares: readonly GGTransportMiddleware[]): void {
    const served = new Map(schema.tools.map(tool => [tool.name, serve(schema, tool, options, http)]));
    const extraTools = new Map((options.extraTools ?? []).map(extra => [extra.tool.name, extra]));
    for (const name of extraTools.keys()) {
        if (served.has(name)) throw new Error(`GGMcpSchema "${schema.name}": extra tool ${name} is also a contract tool`);
    }
    for (const namespace of Object.keys(schema.contracts)) {
        const methods = Object.fromEntries(schema.tools.filter(t => t.namespace === namespace).map(t => [t.method, t.def]));
        http._registerContractSurface({name: `${schema.name}/${namespace}`, apiMiddlewares: schema.use, contract: {methods}});
    }

    const pipeline = [...schema.use, ...middlewares];
    for (const mw of pipeline) {
        http.registerCorsHeaders(Object.keys(mw.headers ?? {}));
        http.registerCorsExposeHeaders(Object.keys(mw.responseHeaders ?? {}));
    }
    http.registerCorsHeaders(["mcp-protocol-version"]);
    http.registerCorsExposeHeaders(["mcp-session-id"]);

    const path = "/" + schema.path;
    const paths = schema.subPaths ? [path, `${path}/*`] : [path];
    const owner = `mcp:${schema.name}`;
    const post = async (req: http.IncomingMessage, res: http.ServerResponse) => {
        try {
            await applyRequestMiddleware(req, queryOf(req), pipeline);
        } catch (error: unknown) {
            const refused = ERROR.fromUnknown(error);
            if (refused instanceof SERVER_ERROR) GGLog.error(owner, refused);
            const challenge = refused instanceof NOT_AUTHORIZED ? options.wwwAuthenticate?.(req) : undefined;
            res.writeHead(refused.statusCode, {"content-type": "application/json", ...challenge ? {"www-authenticate": challenge} : {}});
            res.end(JSON.stringify({error: refused.type, message: refused.context?.displayMessage ?? refused.type}));
            return;
        }
        applyResponseMiddleware(res, pipeline);
        await handle(schema, options, served, extraTools, req, res);
    };
    for (const at of paths) {
        http.registerRoute("POST", at, post, owner);
        for (const method of ["GET", "DELETE"] as const) {
            // Stateless: no session to stream to or end.
            http.registerRoute(method, at, async (_req, res) => {
                res.writeHead(405, {allow: "POST"}).end();
            }, owner);
        }
    }
    http.announce(path, owner);
}

function serve(schema: GGMcpSchema, tool: GGMcpTool, options: GGMcpOptions, http: GGHttpServer): ServedTool {
    const where = `GGMcpSchema "${schema.name}": ${tool.contract.name}.${tool.method}`;
    const implementation = options.implementations?.[tool.namespace]
        ?? implementationOf(http, tool);
    if (!implementation) {
        throw new Error(`${where} has no implementation: mount an HTTP schema of ${tool.contract.name} on this server first, or pass implementations.${tool.namespace}`);
    }
    const inputSchema = toJsonSchema(tool.def.input) ?? {type: "object" as const, properties: {}};
    const fields = Object.keys(inputSchema.properties ?? {});
    const fill = fromContext(options.fill, tool, fields, `${where} fills`);
    const defaults = fromContext(options.defaults, tool, fields, `${where} defaults`);
    for (const field of Object.keys(fill)) {
        if (field in defaults) throw new Error(`${where} both fills and defaults ${field}`);
        delete inputSchema.properties?.[field];
    }
    for (const field of Object.keys(defaults)) {
        const property = inputSchema.properties?.[field] as {description?: string};
        const defaulted = "Defaults from the caller's context when left out.";
        property.description = property.description ? `${property.description.replace(/\.?$/, ".")} ${defaulted}` : defaulted;
    }
    const required = inputSchema.required?.filter(field => !(field in fill) && !(field in defaults));
    if (required?.length) inputSchema.required = required;
    else delete inputSchema.required;
    const wrapped = tool.def.success !== undefined && isWrapped(tool.def.success);
    const outputSchema = options.outputSchema === false ? undefined : outputSchemaOf(tool.def, wrapped);
    const annotations = options.annotate?.(tool);
    return {
        tool,
        fill,
        defaults,
        wrapped,
        listed: {
            name: tool.name,
            description: tool.def.description,
            inputSchema: options.inputSchema ? options.inputSchema(tool, inputSchema) : inputSchema,
            ...outputSchema ? {outputSchema} : {},
            ...annotations ? {annotations} : {},
        },
        run: contractMethodCall({
            api: tool.contract.name,
            method: tool.method,
            contract: tool.def,
            implementation,
            use: schema.use,
        }),
    };
}

/** A record names fields any tool may have; a function's fields must be in this tool's input. */
function fromContext(option: GGMcpOptions["fill"], tool: GGMcpTool, fields: readonly string[], at: string): GGMcpFill {
    if (typeof option !== "function") return Object.fromEntries(Object.entries(option ?? {}).filter(([field]) => fields.includes(field)));
    const picked = option(tool) ?? {};
    for (const field of Object.keys(picked)) {
        if (!fields.includes(field)) throw new Error(`${at} ${field}, which its input doesn't have`);
    }
    return picked;
}

function implementationOf(http: GGHttpServer, tool: GGMcpTool): object | undefined {
    const httpSchema = http.registeredSchemas.find(s => s.contract === tool.contract);
    return httpSchema && http.implementationOf(httpSchema);
}

async function handle(
    schema: GGMcpSchema,
    options: GGMcpOptions,
    served: ReadonlyMap<string, ServedTool>,
    extraTools: ReadonlyMap<string, GGMcpExtraTool>,
    req: http.IncomingMessage,
    res: http.ServerResponse,
): Promise<void> {
    const server = new Server({name: schema.name, version: options.version ?? "0.0.0"}, {capabilities: {tools: {}}});
    let visibleOnce: Promise<ReadonlySet<string>> | undefined;
    // One request, one decision: an extra tool's list and calls reuse it.
    const visible = (ctx: GGMcpRequestContext): Promise<ReadonlySet<string>> => visibleOnce ??= (async () => {
        const all = schema.tools;
        const shown = options.visible ? await options.visible(all, ctx) : all;
        return new Set(shown.map(tool => tool.name));
    })();
    const visibleTools = async (ctx: GGMcpRequestContext) => {
        const names = await visible(ctx);
        return [...served.values()].filter(tool => names.has(tool.tool.name));
    };
    const listed = async (ctx: GGMcpRequestContext) => {
        const tools = await visibleTools(ctx);
        if (!options.listed) return tools.map(tool => tool.listed);
        const names = new Set((await options.listed(tools.map(tool => tool.tool), ctx)).map(tool => tool.name));
        return tools.filter(tool => names.has(tool.tool.name)).map(tool => tool.listed);
    };
    const callTool = async (name: string, args: Record<string, unknown>, ctx: GGMcpRequestContext): Promise<CallToolResult> => {
        const tool = served.get(name);
        if (!tool || !(await visible(ctx)).has(name)) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
        // A context of its own per call, as an HTTP request has: one call's state never reaches the next.
        return new GGContext("mcp-call", GGContextStore.tryGetContext()).run(() => {
            const next = () => runTool(tool, args, ctx, options);
            return options.onCall ? options.onCall(tool.tool, ctx, next) : next();
        });
    };

    server.setRequestHandler(ListToolsRequestSchema, async (_request, extra) => {
        const ctx = contextOf(req, extra);
        const extraListed = [...extraTools.values()].filter(extra => extra.listed?.(ctx) ?? true).map(extra => extra.tool);
        return {tools: [...await listed(ctx), ...extraListed]};
    });
    server.setRequestHandler(CallToolRequestSchema, async ({params}, extra) => {
        const ctx = contextOf(req, extra, params._meta?.progressToken);
        const args = params.arguments ?? {};
        const extraTool = extraTools.get(params.name);
        if (extraTool) {
            return extraTool.call(args, ctx, {
                list: async () => (await visibleTools(ctx)).map(tool => tool.listed),
                call: (name, toolArgs) => callTool(name, toolArgs, ctx),
            });
        }
        return callTool(params.name, args, ctx);
    });

    const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined});
    res.on("close", () => {
        transport.close().catch((error: unknown) => GGLog.warn(`mcp:${schema.name}`, "transport didn't close", {error: String(error)}));
        server.close().catch((error: unknown) => GGLog.warn(`mcp:${schema.name}`, "server didn't close", {error: String(error)}));
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
}

function contextOf(
    request: http.IncomingMessage,
    extra: {signal: AbortSignal, sendNotification: (n: ServerNotification) => Promise<void>},
    progressToken?: string | number,
): GGMcpRequestContext {
    return {
        request,
        signal: extra.signal,
        progressToken,
        sendNotification: extra.sendNotification,
    };
}

async function runTool(tool: ServedTool, args: Record<string, unknown>, ctx: GGMcpRequestContext, options: GGMcpOptions): Promise<CallToolResult> {
    try {
        const adapted = options.input ? await options.input(tool.tool, args, ctx) : args;
        const result = await tool.run(await filled(tool, adapted, ctx));
        return result.success === true ? success(tool, result, options) : failure(tool.tool.def, result);
    } catch (error: unknown) {
        const failed: ERROR<string, unknown> = ERROR.fromUnknown(error);
        if (failed instanceof SERVER_ERROR) GGLog.error(`MCP ${tool.tool.name}`, failed);
        return failure(tool.tool.def, failed);
    }
}

async function filled(tool: ServedTool, args: Record<string, unknown>, ctx: GGMcpRequestContext): Promise<Record<string, unknown>> {
    const sent = Object.keys(tool.fill).filter(field => args[field] !== undefined);
    if (sent.length) {
        throw new VALIDATION_ERROR(sent.map(field => ({path: field, code: "mcp.filled", message: "Set by the server, not the caller"})), {displayMessage: "Invalid arguments"});
    }
    const input = {...args};
    for (const [field, value] of Object.entries(tool.fill)) input[field] = await value(ctx);
    for (const [field, value] of Object.entries(tool.defaults)) if (input[field] === undefined) input[field] = await value(ctx);
    return input;
}

function success(tool: ServedTool, result: OK<unknown>, options: GGMcpOptions): CallToolResult {
    const schema = tool.tool.def.success;
    if (!schema) return {content: [{type: "text", text: options.format?.(tool.tool, undefined) ?? "OK"}]};
    GGContractExecutor.assertResponse(schema, result);
    const contractJson = schema.unsafeStringify(result.data);
    const parsed: unknown = contractJson === undefined ? undefined : JSON.parse(contractJson);
    const value = options.output ? options.output(tool.tool, parsed) : parsed;
    const json = options.output ? JSON.stringify(value) : contractJson;
    return {
        content: [{type: "text", text: options.format?.(tool.tool, value) ?? json ?? "null"}],
        structuredContent: tool.wrapped ? (value === undefined ? {} : {result: value}) : value as Record<string, unknown>,
    };
}

/** The error as the caller reads it: its type, display message and declared data, never its debug context. */
function failure(def: GGContractMethod, error: ERROR<string, unknown>): CallToolResult {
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
    return {isError: true, content: [{type: "text", text: JSON.stringify(body)}]};
}

function toJsonSchema(schema: GGContractMethod["input"]): JsonObjectSchema | undefined {
    if (!schema) return undefined;
    return schemaDescriptionToOpenApi(schema.toSchemaDescription()) as JsonObjectSchema;
}

/** MCP's outputSchema and structuredContent are objects: any other success is `{result}`. */
function isWrapped(schema: NonNullable<GGContractMethod["success"]>): boolean {
    const desc = schema.toSchemaDescription();
    return desc.node.kind !== "object" || desc.nullable || desc.optional;
}

function outputSchemaOf(def: GGContractMethod, wrapped: boolean): JsonObjectSchema | undefined {
    if (!def.success) return undefined;
    const json = schemaDescriptionToOpenApi(def.success.toSchemaDescription());
    if (!wrapped) return json as JsonObjectSchema;
    const optional = def.success.toSchemaDescription().optional;
    return {type: "object", properties: {result: json as Record<string, unknown>}, ...optional ? {} : {required: ["result"]}};
}

function queryOf(req: http.IncomingMessage): Record<string, string> {
    const url = req.url ?? "/";
    const at = url.indexOf("?");
    return at === -1 ? {} : Object.fromEntries(new URLSearchParams(url.substring(at + 1)));
}
