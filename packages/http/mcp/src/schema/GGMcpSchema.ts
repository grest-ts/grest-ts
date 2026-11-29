import type {GGContractClass, GGContractMethod, GGMethodTag} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";

export type GGMcpContracts = Record<string, GGContractClass<any>>

export interface GGMcpSchemaConfig<TContracts extends GGMcpContracts> {
    /** The MCP server name reported on `initialize`. */
    name: string
    /** Where it is served, like GGHttpSchema's `pathPrefix`: "mcp" serves `/mcp`. */
    path: string
    /** Also served at every path under `path` (`/mcp/<label>`), e.g. so a client can add the server more than once. */
    subPaths?: boolean
    /** Wires and a GGAuthority, as on GGHttpSchema: they decide every call. */
    use?: readonly GGTransportMiddleware[]
    /** Serves the methods carrying any of these tags. */
    tags: readonly GGMethodTag[]
    /** The contracts it serves, keyed by namespace: the tool `sites_list_files` is `listFiles` of `sites`. */
    contracts: TContracts
    /** Longest tool name allowed. Default 64, what most MCP clients accept. */
    maxNameLength?: number
}

/** A contract method served as an MCP tool. */
export interface GGMcpTool {
    /** `<namespace>_<snake_case(method)>` */
    readonly name: string
    readonly namespace: string
    readonly method: string
    readonly contract: GGContractClass<any>
    readonly def: GGContractMethod
}

const TOOL_NAME = /^[a-zA-Z0-9_-]+$/;
const DEFAULT_MAX_NAME_LENGTH = 64;

/**
 * An MCP server's surface: the tagged methods of the contracts it lists, each a tool. Shared like GGHttpSchema;
 * mount it with `new GGHttp(server).mcp(schema)` (`@grest-ts/mcp` on node).
 */
export class GGMcpSchema<TContracts extends GGMcpContracts = GGMcpContracts> {

    public readonly name: string
    public readonly path: string
    public readonly subPaths: boolean
    public readonly use: readonly GGTransportMiddleware[]
    public readonly tags: readonly GGMethodTag[]
    public readonly contracts: TContracts
    public readonly tools: readonly GGMcpTool[]

    constructor(config: GGMcpSchemaConfig<TContracts>) {
        this.name = config.name;
        this.path = config.path;
        this.subPaths = config.subPaths ?? false;
        this.use = Object.freeze([...config.use ?? []]);
        this.tags = Object.freeze([...config.tags]);
        this.contracts = config.contracts;
        this.tools = Object.freeze(toolsOf(config));
        Object.freeze(this);
    }
}

function toolsOf(config: GGMcpSchemaConfig<GGMcpContracts>): GGMcpTool[] {
    const at = `GGMcpSchema "${config.name}"`;
    const maxNameLength = config.maxNameLength ?? DEFAULT_MAX_NAME_LENGTH;
    const tools: GGMcpTool[] = [];
    const byName = new Map<string, string>();
    for (const [namespace, contract] of Object.entries(config.contracts)) {
        const tagged = Object.entries(contract.methods as Record<string, GGContractMethod>)
            .filter(([, def]) => def.tags?.some(tag => config.tags.includes(tag)));
        if (!tagged.length) throw new Error(`${at}: ${contract.name} (${namespace}) has no method tagged ${config.tags.join(" or ")}`);
        for (const [method, def] of tagged) {
            const where = `${contract.name}.${method}`;
            const name = `${namespace}_${snakeCase(method)}`;
            if (!TOOL_NAME.test(name)) throw new Error(`${at}: tool ${name} (${where}) may use only letters, digits, _ and -`);
            if (name.length > maxNameLength) throw new Error(`${at}: tool ${name} (${where}) is longer than ${maxNameLength}`);
            const taken = byName.get(name);
            if (taken) throw new Error(`${at}: ${where} and ${taken} are both tool ${name}`);
            if (!def.description) throw new Error(`${at}: ${where} needs a description to be a tool`);
            const input = def.input?.toSchemaDescription();
            if (input && (input.node.kind !== "object" || input.nullable || input.optional)) {
                throw new Error(`${at}: ${where} takes no object, and a tool's arguments are one`);
            }
            byName.set(name, where);
            tools.push(Object.freeze({name, namespace, method, contract, def}));
        }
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
