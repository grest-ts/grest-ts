import type {GGTransportMiddleware} from "@grest-ts/context";
import {
    FORBIDDEN,
    GG_NO_PERMISSIONS,
    GGDuplexContract,
    IsNumber,
    IsObject,
    IsString,
    IsUnknown,
    NOT_AUTHORIZED,
    NOT_FOUND,
    SERVER_ERROR,
    VALIDATION_ERROR,
} from "@grest-ts/schema";
import {GGWebSocketSchema} from "@grest-ts/websocket";
import {CHANNEL_NAME_PATTERN, IsChannelKey} from "../channel/frames";

/** Errors that end a subscription for good; any other is retried. */
export const PERMANENT_CHANNEL_ERRORS: ReadonlySet<string> = new Set([NOT_FOUND.TYPE, FORBIDDEN.TYPE, NOT_AUTHORIZED.TYPE, VALIDATION_ERROR.TYPE]);

/** The channel protocol version a client announces in its connect query. */
export const CHANNEL_PROTOCOL_VERSION = 1;

export const IsChannelSubscribe = IsObject({
    id: IsNumber,
    channel: IsString.regex(CHANNEL_NAME_PATTERN),
    params: IsUnknown,
});

const IsChannelId = IsObject({id: IsNumber});

/**
 * The framework-owned protocol between the browser and the socket server (docs/design/channels.md §8). Clients
 * ignore frame types and fields they don't know; the server answers an unknown method with a typed error.
 * Server-to-client frames are written pre-encoded, so their schemas only say "some object".
 */
export const GGChannelsContract = new GGDuplexContract("GGChannels", {
    connect: {
        input: IsObject({lv: IsNumber.orUndefined}).orUndefined,
        errors: [NOT_AUTHORIZED, FORBIDDEN, SERVER_ERROR],
    },
    clientToServer: {
        subscribe: {
            input: IsChannelSubscribe,
            success: IsObject({key: IsChannelKey}),
            errors: [NOT_FOUND, NOT_AUTHORIZED, FORBIDDEN, VALIDATION_ERROR, SERVER_ERROR],
            permission: GG_NO_PERMISSIONS,
        },
        unsubscribe: {input: IsChannelId, errors: [VALIDATION_ERROR, SERVER_ERROR], permission: GG_NO_PERMISSIONS},
        resync: {input: IsChannelId, errors: [VALIDATION_ERROR, SERVER_ERROR], permission: GG_NO_PERMISSIONS},
        /** A round trip: every frame the server sent before answering has arrived when the answer does. */
        flush: {success: IsObject({}), errors: [SERVER_ERROR], permission: GG_NO_PERMISSIONS},
    },
    serverToClient: {
        /** An event, shared by every connection with a synced subscription to its key: `{t, k, m, h?}`. */
        e: {input: IsUnknown, permission: GG_NO_PERMISSIONS},
        /** A snapshot for subscription `i` of key `k`: `{i, k, a?, d?}`; `a` when it replaces every listener's state. */
        s: {input: IsUnknown, permission: GG_NO_PERMISSIONS},
        /** An event queued while subscription `i` was syncing, delivered after its snapshot: `{i, m, h?}`. */
        q: {input: IsUnknown, permission: GG_NO_PERMISSIONS},
        /** Subscription `i` failed: `{i, error, permanent}`. Permanent ends it; otherwise the client resyncs. */
        x: {input: IsUnknown, permission: GG_NO_PERMISSIONS},
    },
});

export interface GGChannelSchemaConfig {
    path: string
    /** Auth wires the handshake runs, as on any socket schema. */
    use?: readonly GGTransportMiddleware[]
}

/** Where the browser connects to subscribe to channels: a path and the wires that authenticate the connection. */
export class GGChannelSchema {

    /** The socket schema underneath; the framework binds and connects it. */
    public readonly ws: GGWebSocketSchema<typeof GGChannelsContract extends GGDuplexContract<infer D> ? D : never>

    constructor(config: GGChannelSchemaConfig) {
        this.ws = new GGWebSocketSchema({contract: GGChannelsContract, path: config.path, use: config.use});
        Object.freeze(this);
    }
}
