import {GGHttp} from "@grest-ts/http";
import type {GGContractApiDefinition, GGContractImplementation} from "@grest-ts/schema";
import type {GGMcpSchema} from "../schema/GGMcpSchema";
import {mountMcp} from "./GGMcpServer";

declare module "@grest-ts/http" {
    interface GGHttp {
        /** Serves the schema's tools at its path with this implementation of its contract, as `.http()` serves routes. */
        mcp<TContract extends GGContractApiDefinition>(schema: GGMcpSchema<TContract>, implementation: GGContractImplementation<TContract>): this
    }
}

GGHttp.prototype.mcp = function (this: GGHttp, schema: GGMcpSchema<any>, implementation: GGContractImplementation<any>): GGHttp {
    mountMcp(schema, implementation, this.httpServer, this.middlewares);
    return this;
};
