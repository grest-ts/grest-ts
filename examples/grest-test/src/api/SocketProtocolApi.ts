import {GGContextKey, type GGInbound, type GGTransportMiddleware} from "@grest-ts/context"
import {GGChannel, GGChannelSchema} from "@grest-ts/channels"
import {GGRawWebSocketSchema, GGSocketProtocol, GGWebSocketSchema} from "@grest-ts/websocket"
import {GG_NO_PERMISSIONS, GGContractClass, GGDuplexContract, GGRawSocketContract, IsObject, IsString} from "@grest-ts/schema"

/** The credential rides the upgrade as an offered subprotocol: `test.bearer.<base64url(token)>`. */
export const BEARER_WIRE = new GGSocketProtocol("test.bearer.")

export const IsFrontSeen = IsObject({
    frame: IsString.orUndefined,
    upgrade: IsString.orUndefined,
})
export type FrontSeen = typeof IsFrontSeen.infer

/** Server side: `x-front` as the handshake frame carried it and as the upgrade request carried it. */
export const FRONT_SEEN = new GGContextKey("socketProtocolFrontSeen", IsFrontSeen)

export const FrontProbe: GGTransportMiddleware = {
    parse(inbound: GGInbound): void {
        FRONT_SEEN.set({frame: inbound.headers["x-front"], upgrade: inbound.upgrade?.headers["x-front"]})
    },
}

export const ProtocolSocketApi = new GGWebSocketSchema({
    contract: new GGDuplexContract("ProtocolSocketApi", {
        connect: {},
        clientToServer: {
            whoami: {success: IsString, permission: GG_NO_PERMISSIONS},
            frontSeen: {success: IsFrontSeen, permission: GG_NO_PERMISSIONS},
        },
        serverToClient: {},
    }),
    path: "ws/protocol-typed",
    use: [FrontProbe, BEARER_WIRE],
})

export const ProtocolRawApi = new GGRawWebSocketSchema({
    contract: new GGRawSocketContract("ProtocolRawApi", {connect: {}}),
    path: "ws/protocol-raw",
    use: [FrontProbe, BEARER_WIRE],
})

export const ProtocolCustomClientApi = new GGRawWebSocketSchema({
    contract: new GGRawSocketContract("ProtocolCustomClientApi", {connect: {}, customClient: true}),
    path: "ws/protocol-custom",
    use: [BEARER_WIRE],
})

export const ProtocolChannelSchema = new GGChannelSchema({path: "ws/protocol-channels", use: [BEARER_WIRE]})

export const WhoamiChannel = new GGChannel("protocol.whoami", {
    events: new GGContractClass("ProtocolWhoamiEvents", {}),
    params: IsObject({}),
    key: IsObject({user: IsString}),
    snapshot: IsObject({user: IsString}),
})
