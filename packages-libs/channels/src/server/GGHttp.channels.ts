import {GGHttp} from "@grest-ts/http";
import type {GGChannelSchema} from "../schema/GGChannelSchema";
import type {GGChannelServer} from "./GGChannelServer";

declare module "@grest-ts/http" {
    interface GGHttp {
        /** Serve channel subscriptions on `schema`'s path with `server`, which also publishes and revokes. */
        channels(schema: GGChannelSchema, server: GGChannelServer): this
    }
}

GGHttp.prototype.channels = function (this: GGHttp, schema: GGChannelSchema, server: GGChannelServer): GGHttp {
    server.bind(schema, this.httpServer, this.middlewares);
    return this;
}
