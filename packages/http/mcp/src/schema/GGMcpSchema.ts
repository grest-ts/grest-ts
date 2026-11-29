import type {GGContractApiDefinition, GGContractClass, GGContractMethod} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";

/** How a method is shown to the model. Each field is the MCP tool annotation of the same name. */
export interface GGMcpToolOptions {
    title?: string
    /** In place of the contract's description. */
    description?: string
    readOnly?: boolean
    destructive?: boolean
    idempotent?: boolean
    openWorld?: boolean
}

export interface GGMcpSchemaConfig<TContract extends GGContractApiDefinition> {
    contract: GGContractClass<TContract>
    /** Where it is served, like GGHttpSchema's `pathPrefix`: "mcp" serves `/mcp`. Schemas with one path are one endpoint. */
    path: string
    /** The tools' name prefix: `listFiles` of namespace `sites` is the tool `sites_list_files`. */
    namespace: string
    /** Wires and a GGAuthority, as on GGHttpSchema. The wires must be the same on every schema of the path. */
    use?: readonly GGTransportMiddleware[]
    /** Every method of the contract: its tool options, or `false` for no tool. */
    tools: NoInfer<{readonly [K in keyof TContract]: GGMcpToolOptions | false}>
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
export class GGMcpSchema<TContract extends GGContractApiDefinition = GGContractApiDefinition> {

    public readonly name: string
    public readonly contract: GGContractClass<TContract>
    public readonly path: string
    public readonly namespace: string
    public readonly use: readonly GGTransportMiddleware[]
    public readonly tools: readonly GGMcpTool[]

    constructor(config: GGMcpSchemaConfig<TContract>) {
        this.name = config.contract.name;
        this.contract = config.contract;
        this.path = config.path;
        this.namespace = config.namespace;
        this.use = Object.freeze([...config.use ?? []]);
        this.tools = Object.freeze(toolsOf(config));
        Object.freeze(this);
    }
}

function toolsOf<TContract extends GGContractApiDefinition>(config: GGMcpSchemaConfig<TContract>): GGMcpTool[] {
    const methods: GGContractApiDefinition = config.contract.methods;
    const tools: GGMcpTool[] = [];
    for (const [method, options] of Object.entries(config.tools)) {
        if (options === false) continue;
        const where = `GGMcpSchema ${config.contract.name}.${method}`;
        const def = methods[method];
        const name = `${config.namespace}_${snakeCase(method)}`;
        if (!TOOL_NAME.test(name)) throw new Error(`${where}: tool ${name} must be 1-64 letters, digits, _, . or -`);
        const description = options.description ?? def.description;
        if (!description) throw new Error(`${where}: a tool needs a description, in the contract or the tool's options`);
        const input = def.input?.toSchemaDescription();
        if (input && (input.node.kind !== "object" || input.nullable || input.optional)) {
            throw new Error(`${where}: a tool's arguments are an object, and its input isn't one`);
        }
        tools.push(Object.freeze({
            name,
            method,
            def,
            description,
            options,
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
