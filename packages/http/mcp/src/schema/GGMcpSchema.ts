import type {GGContractApiDefinition, GGContractClass, GGContractMethod} from "@grest-ts/schema";
import type {GGMcpEndpoint} from "./GGMcpEndpoint";

/** How a method is shown to the model: `title` and `readOnly` to `openWorld` are its MCP tool annotations. */
export interface GGMcpToolOptions {
    title?: string
    /** In place of the contract's description. */
    description?: string
    readOnly?: boolean
    destructive?: boolean
    idempotent?: boolean
    openWorld?: boolean
    /** False leaves it out of tools/list, still called by its name: a tool for another service, not for the model. */
    listed?: boolean
}

/** A method served as a tool, in a GGMcpSchema's `tools`. */
export interface GGMcpToolEntry {
    readonly kind: "tool"
    readonly options: GGMcpToolOptions
}

export const GGMcp = {
    tool: (options: GGMcpToolOptions = {}): GGMcpToolEntry => Object.freeze({kind: "tool", options}),
}

/** Every method of the contract: `GGMcp.tool(...)`, or `false` for no tool. */
export type GGMcpEntries<TContract> = {readonly [K in keyof TContract]: GGMcpToolEntry | false}

/** The methods `entries` serves as tools. */
export type GGMcpToolMethods<TEntries> = {[K in keyof TEntries]: TEntries[K] extends GGMcpToolEntry ? K : never}[keyof TEntries]

export interface GGMcpSchemaConfig<TContract extends GGContractApiDefinition, TEntries extends GGMcpEntries<TContract>> {
    contract: GGContractClass<TContract>
    endpoint: GGMcpEndpoint
    /** The tools' name prefix: `listFiles` of namespace `sites` is the tool `sites_list_files`. */
    namespace: string
    /** Every method of the contract, and only those: `GGMcp.tool(...)`, or `false` for no tool. */
    tools: TEntries & {readonly [K in Exclude<keyof TEntries, keyof TContract>]: never}
}

/** A contract method served as an MCP tool. */
export interface GGMcpTool {
    /** `<namespace>_<snake_case(method)>` */
    readonly name: string
    readonly method: string
    readonly def: GGContractMethod
    readonly description: string
    readonly options: GGMcpToolOptions
}

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * A contract's MCP surface, the way GGHttpSchema is its HTTP one: which methods are tools, and how they read.
 * Shared code; mount it with `new GGHttp(server).mcp(schema, implementation)` (`@grest-ts/mcp` on node).
 */
export class GGMcpSchema<TContract extends GGContractApiDefinition = GGContractApiDefinition, TEntries extends GGMcpEntries<TContract> = GGMcpEntries<TContract>> {

    public readonly name: string
    public readonly contract: GGContractClass<TContract>
    public readonly endpoint: GGMcpEndpoint
    public readonly namespace: string
    /** The `tools` map as written: which methods are tools, typed. */
    public readonly entries: TEntries
    public readonly tools: readonly GGMcpTool[]

    constructor(config: GGMcpSchemaConfig<TContract, TEntries>) {
        this.name = config.contract.name;
        this.contract = config.contract;
        this.endpoint = config.endpoint;
        this.namespace = config.namespace;
        this.entries = config.tools;
        this.tools = Object.freeze(toolsOf(config));
        Object.freeze(this);
    }
}

function toolsOf<TContract extends GGContractApiDefinition, TEntries extends GGMcpEntries<TContract>>(config: GGMcpSchemaConfig<TContract, TEntries>): GGMcpTool[] {
    const methods: GGContractApiDefinition = config.contract.methods;
    const tools: GGMcpTool[] = [];
    for (const [method, entry] of Object.entries(config.tools)) {
        if (entry === false) continue;
        const where = `GGMcpSchema ${config.contract.name}.${method}`;
        const def = methods[method];
        const name = `${config.namespace}_${snakeCase(method)}`;
        if (!TOOL_NAME.test(name)) throw new Error(`${where}: tool ${name} must be 1-64 letters, digits, _, . or -`);
        const description = entry.options.description ?? def.description;
        if (!description) throw new Error(`${where}: a tool needs a description, in the contract or GGMcp.tool's options`);
        if (def.input?.toCompilerDef().hasNonJsonData) throw new Error(`${where}: a tool's arguments are JSON, and its input takes a file; set it to false`);
        const input = def.input?.toSchemaDescription();
        if (input && (input.node.kind !== "object" || input.nullable)) {
            throw new Error(`${where}: a tool's arguments are an object, and its input isn't one`);
        }
        tools.push(Object.freeze({
            name,
            method,
            def,
            description,
            options: entry.options,
        }));
    }
    return tools;
}

/** `listFiles` → `list_files`, `getHTTPStatus` → `get_http_status`. */
export function snakeCase(name: string): string {
    return name
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
        .toLowerCase();
}
