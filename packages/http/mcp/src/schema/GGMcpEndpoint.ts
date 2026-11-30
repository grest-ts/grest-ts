import type {GGTransportMiddleware} from "@grest-ts/context";

export interface GGMcpEndpointConfig {
    /** Where it is served, like GGHttpSchema's `pathPrefix`: "mcp" serves `/mcp`. */
    path: string
    /** Also serve every path under it, `/mcp/*`: for a client URL that carries a segment of its own. */
    subPaths?: boolean
    /** Wires and a GGAuthority, as on GGHttpSchema, for every schema of the endpoint. */
    use: readonly GGTransportMiddleware[]
    /** `server/discover`'s instructions: how the tools fit together, for the model. */
    instructions?: string
}

/** One MCP endpoint: the path, the wires and the authority its schemas share. Shared code, like the schemas. */
export class GGMcpEndpoint {

    public readonly path: string
    public readonly subPaths: boolean
    public readonly use: readonly GGTransportMiddleware[]
    public readonly instructions: string | undefined

    constructor(config: GGMcpEndpointConfig) {
        if (/[*:]/.test(config.path)) throw new Error(`GGMcpEndpoint ${config.path}: a path has no wildcard or parameter; set subPaths to serve the paths under it`);
        if (!config.path || config.path.startsWith("/") || config.path.endsWith("/")) {
            throw new Error(`GGMcpEndpoint "${config.path}": a path is a non-empty path with no leading or trailing /, like GGHttpSchema's pathPrefix`);
        }
        this.path = config.path;
        this.subPaths = config.subPaths ?? false;
        this.use = Object.freeze([...config.use]);
        this.instructions = config.instructions;
        Object.freeze(this);
    }
}
