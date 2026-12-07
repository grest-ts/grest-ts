import {GGContextKey, GGOutbound, GGInbound, GGTransportMiddleware} from "@grest-ts/context"
import {GGHeader, GGHttpSchema, GGRpc} from "@grest-ts/http"
import {GGInternalOnly} from "@grest-ts/service-auth"
import {CHANNEL_INCOMPATIBLE, GGChannel, GGChannelSchema, IsChannelFrame, IsChannelKey, IsChannelSnapshot} from "@grest-ts/channels"
import {
    FORBIDDEN,
    GGContractClass,
    IsArray,
    IsBoolean,
    IsNumber,
    IsObject,
    IsRecord,
    IsString,
    IsUnknown,
    NOT_AUTHORIZED,
    NOT_FOUND,
} from "@grest-ts/schema"

// --- The session: a demo token names a user and their tenant ---

export const IsChannelUser = IsObject({user: IsString, tenant: IsString, admin: IsBoolean})
export type ChannelUser = typeof IsChannelUser.infer

/** Client side: the token to send on the handshake. */
export const CHANNEL_CLIENT_TOKEN = new GGContextKey<string>("channelClientToken", IsString)
/** Server side: who the connection belongs to. */
export const CHANNEL_USER = new GGContextKey<ChannelUser>("channelUser", IsChannelUser)

const USERS: Record<string, ChannelUser> = {
    alice: {user: "alice", tenant: "t1", admin: true},
    anna: {user: "anna", tenant: "t1", admin: false},
    bob: {user: "bob", tenant: "t2", admin: false},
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
    snapshotVersions: ({orders}) => orders.map(o => ({id: o.id, v: o.version})),
})

/** Another module's events on the order lists: the same keys, access check and wire subscription. */
export const OrderNotesChannel = OrderListChannel.extend("notes", {
    events: new GGContractClass("OrderNoteEvents", {noted: {input: IsObject({text: IsString})}}),
})

/** One audience for everyone: no key, no params. */
export const AnnouncementsChannel = new GGChannel("announcements", {
    events: new GGContractClass("AnnouncementEvents", {posted: {input: IsObject({text: IsString})}}),
})

/** A ping channel: no snapshot; subscribers refetch over HTTP when it says "changed". */
export const MyNoticesChannel = new GGChannel("notices.mine", {
    events: new GGContractClass("MyNoticesEvents", {changed: {}}),
    params: IsObject({}),
    key: IsObject({user: IsString}),
})

export const ChannelSocket = new GGChannelSchema({path: "/channels", use: [ChannelUserMiddleware]})

// --- The app's own HTTP contracts ---

/** The app's API: who acts comes from the session (the same middleware as the socket), never from the input. */
export const OrdersApi = new GGHttpSchema({
    contract: new GGContractClass("OrdersApi", {
        create: {
            input: IsObject({listId: IsNumber, title: IsString}),
            success: IsOrder,
            errors: [NOT_AUTHORIZED],
        },
        remove: {
            input: IsObject({listId: IsNumber, id: IsNumber}),
            errors: [NOT_FOUND, NOT_AUTHORIZED],
        },
        notice: {input: IsObject({user: IsString}), errors: [NOT_AUTHORIZED]},
        /** A tenant admin takes `user`'s access to a list away, and ends their subscriptions to it on every socket instance. */
        revokeAccess: {
            input: IsObject({listId: IsNumber, user: IsString}),
            errors: [NOT_AUTHORIZED, FORBIDDEN],
        },
    }),
    pathPrefix: "api/orders",
    use: [ChannelUserMiddleware],
    routes: {
        create: GGRpc.POST("create"),
        remove: GGRpc.POST("remove"),
        notice: GGRpc.POST("notice"),
        revokeAccess: GGRpc.POST("revoke-access"),
    },
})

/** The secret the services present to each other on the two internal contracts below. */
export const CHANNELS_INTERNAL_SECRET = new GGHeader("x-channels-secret")

/** Service → socket server: publish frames. Internal only: anyone who can call it can push to every subscriber. */
export const ChannelNotifyApi = new GGHttpSchema({
    contract: new GGContractClass("ChannelNotifyApi", {
        publish: {input: IsObject({frames: IsArray(IsChannelFrame).maxLength(500)}), errors: [NOT_AUTHORIZED]},
    }),
    pathPrefix: "internal/channels",
    use: [GGInternalOnly, CHANNELS_INTERNAL_SECRET],
    routes: {publish: GGRpc.POST("publish")},
})

/** Socket server → the service that owns the data: who may subscribe to what (for the user the socket server vouches for), and the state. */
export const ChannelBackchannelApi = new GGHttpSchema({
    contract: new GGContractClass("ChannelBackchannelApi", {
        resolve: {
            input: IsObject({channel: IsString, params: IsUnknown.orUndefined, user: IsChannelUser}),
            success: IsObject({key: IsChannelKey, tags: IsRecord(IsString, IsString).orUndefined}),
            errors: [NOT_FOUND, NOT_AUTHORIZED, CHANNEL_INCOMPATIBLE],
        },
        snapshot: {
            input: IsObject({channel: IsString, key: IsChannelKey}),
            success: IsObject({snapshot: IsChannelSnapshot}),
            errors: [NOT_FOUND, NOT_AUTHORIZED, CHANNEL_INCOMPATIBLE],
        },
    }),
    pathPrefix: "internal/channel-backchannel",
    use: [GGInternalOnly, CHANNELS_INTERNAL_SECRET],
    routes: {resolve: GGRpc.POST("resolve"), snapshot: GGRpc.POST("snapshot")},
})
