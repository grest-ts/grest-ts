import {GGHttp} from "@grest-ts/http";
import type {GGContractApiDefinition, GGContractImplementation} from "@grest-ts/schema";
import type {GGMcpEndpoint} from "../schema/GGMcpEndpoint";
import type {GGMcpSchema} from "../schema/GGMcpSchema";
import {type GGMcpUpstream, mountMcp, mountMcpUpstream} from "./GGMcpServer";

declare module "@grest-ts/http" {
    interface GGHttp {
        /** Serves the schema's tools at its path with this implementation of its contract, as `.http()` serves routes. */
        mcp<TContract extends GGContractApiDefinition>(schema: GGMcpSchema<TContract>, implementation: GGContractImplementation<TContract>): this
        /** Fronts another server's endpoint at the same path: its tools are listed after this server's own, and a call to
         *  one goes to it with the caller's wire headers, its answer back as it comes. Before the endpoint's schemas. */
        mcpUpstream(endpoint: GGMcpEndpoint, upstream: GGMcpUpstream): this
    }
}

GGHttp.prototype.mcp = function (this: GGHttp, schema: GGMcpSchema<any>, implementation: GGContractImplementation<any>): GGHttp {
    mountMcp(schema, implementation, this.httpServer, this.middlewares);
    return this;
};

GGHttp.prototype.mcpUpstream = function (this: GGHttp, endpoint: GGMcpEndpoint, upstream: GGMcpUpstream): GGHttp {
    mountMcpUpstream(endpoint, upstream, this.httpServer, this.middlewares);
    return this;
};
