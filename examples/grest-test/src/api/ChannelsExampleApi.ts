import {GGContextKey, GGOutbound, GGInbound, GGTransportMiddleware} from "@grest-ts/context"
import {GGHttpSchema, GGRpc} from "@grest-ts/http"
import {GGChannel, GGChannelSchema, IsChannelFrame, IsChannelKey, IsChannelSnapshot} from "@grest-ts/channels"
import {
    GG_NO_PERMISSIONS,
    GGContractClass,
    IsArray,
    IsNumber,
    IsObject,
    IsRecord,
    IsString,
    IsUnknown,
    NOT_AUTHORIZED,
    NOT_FOUND,
    SERVER_ERROR,
    VALIDATION_ERROR,
} from "@grest-ts/schema"

// --- The session: a demo token names a user and their tenant ---

export const IsChannelUser = IsObject({user: IsString, tenant: IsString})
export type ChannelUser = typeof IsChannelUser.infer

/** Client side: the token to send on the handshake. */
export const CHANNEL_CLIENT_TOKEN = new GGContextKey<string>("channelClientToken", IsString)
/** Server side: who the connection belongs to. */
export const CHANNEL_USER = new GGContextKey<ChannelUser>("channelUser", IsChannelUser)

const USERS: Record<string, ChannelUser> = {
    alice: {user: "alice", tenant: "t1"},
    anna: {user: "anna", tenant: "t1"},
    bob: {user: "bob", tenant: "t2"},
}

export const ChannelUserMiddleware: GGTransportMiddleware = {
    update(outbound: GGOutbound): void {
        const token = CHANNEL_CLIENT_TOKEN.get()
        if (token) outbound.headers["x-channel-user"] = token
    },
    parse(inbound: GGInbound): void {
        const user = USERS[inbound.headers["x-channel-user"] ?? ""]
        if (!user) throw new NOT_AUTHORIZED({displayMessage: "Unknown user"})
        CHANNEL_USER.set(user)
    },
}

// --- Channels (shared, browser-safe) ---

export const IsOrder = IsObject({id: IsNumber, title: IsString, version: IsNumber})
export type Order = typeof IsOrder.infer

export const OrderListEvents = new GGContractClass("OrderListEvents", {
    upserted: {input: IsOrder},
    removed: {input: IsObject({id: IsNumber})},
})

export const IsOrderListParams = IsObject({listId: IsNumber})

export const OrderListChannel = new GGChannel("orders.list", {
    events: OrderListEvents,
    params: IsOrderListParams,
    key: IsObject({tenant: IsString, listId: IsNumber}),
    snapshot: IsObject({orders: IsArray(IsOrder)}),
})

/** A ping channel: no snapshot; subscribers refetch over HTTP when it says "changed". */
export const MyNoticesChannel = new GGChannel("notices.mine", {
    events: new GGContractClass("MyNoticesEvents", {changed: {}}),
    params: IsObject({}),
    key: IsObject({user: IsString}),
})

export const ChannelSocket = new GGChannelSchema({path: "/channels", use: [ChannelUserMiddleware]})

// --- The app's own HTTP contracts ---

export const OrdersApi = new GGHttpSchema({
    contract: new GGContractClass("OrdersApi", {
        create: {
            input: IsObject({tenant: IsString, listId: IsNumber, title: IsString}),
            success: IsOrder,
            errors: [VALIDATION_ERROR, SERVER_ERROR], permission: GG_NO_PERMISSIONS,
        },
        remove: {
            input: IsObject({tenant: IsString, listId: IsNumber, id: IsNumber}),
            errors: [NOT_FOUND, VALIDATION_ERROR, SERVER_ERROR], permission: GG_NO_PERMISSIONS,
        },
        notice: {input: IsObject({user: IsString}), errors: [VALIDATION_ERROR, SERVER_ERROR], permission: GG_NO_PERMISSIONS},
        /** Takes `user`'s access to a list away, and ends their subscriptions to it on every socket instance. */
        revokeAccess: {
            input: IsObject({tenant: IsString, listId: IsNumber, user: IsString}),
            errors: [VALIDATION_ERROR, SERVER_ERROR], permission: GG_NO_PERMISSIONS,
        },
    }),
    pathPrefix: "api/orders",
    routes: {
        create: GGRpc.POST("create"),
        remove: GGRpc.POST("remove"),
        notice: GGRpc.POST("notice"),
        revokeAccess: GGRpc.POST("revoke-access"),
    },
})

/** Service → socket server: publish frames. Internal in a real app (GGInternalOnly + a shared-secret wire). */
export const ChannelNotifyApi = new GGHttpSchema({
    contract: new GGContractClass("ChannelNotifyApi", {
        publish: {input: IsObject({frames: IsArray(IsChannelFrame).maxLength(500)}), errors: [VALIDATION_ERROR, SERVER_ERROR], permission: GG_NO_PERMISSIONS},
    }),
    pathPrefix: "internal/channels",
    routes: {publish: GGRpc.POST("publish")},
})

/** Socket server → the service that owns the data: who may subscribe to what, and the current state. */
export const ChannelBackchannelApi = new GGHttpSchema({
    contract: new GGContractClass("ChannelBackchannelApi", {
        resolve: {
            input: IsObject({channel: IsString, params: IsUnknown, user: IsChannelUser}),
            success: IsObject({key: IsChannelKey, tags: IsRecord(IsString, IsString)}),
            errors: [NOT_FOUND, VALIDATION_ERROR, SERVER_ERROR], permission: GG_NO_PERMISSIONS,
        },
        snapshot: {
            input: IsObject({channel: IsString, key: IsChannelKey}),
            success: IsObject({snapshot: IsChannelSnapshot}),
            errors: [NOT_FOUND, VALIDATION_ERROR, SERVER_ERROR], permission: GG_NO_PERMISSIONS,
        },
    }),
    pathPrefix: "internal/channel-backchannel",
    routes: {resolve: GGRpc.POST("resolve"), snapshot: GGRpc.POST("snapshot")},
})
