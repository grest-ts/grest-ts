import {GGHttp} from "@grest-ts/http";
import type {GGMcpSchema} from "../schema/GGMcpSchema";
import {GGMcpOptions, startMcpServer} from "./GGMcpServer";

declare module "@grest-ts/http" {
    interface GGHttp {
        /** Serves the schema's tools at its path. Mount it after the `.http()` schemas whose implementations it calls. */
        mcp(schema: GGMcpSchema<any>, options?: GGMcpOptions): this
    }
}

GGHttp.prototype.mcp = function (this: GGHttp, schema: GGMcpSchema<any>, options?: GGMcpOptions): GGHttp {
    startMcpServer(schema, options ?? {}, this.httpServer, this.middlewares);
    return this;
};
