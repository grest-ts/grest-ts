import {GGContextKey} from "@grest-ts/context"
import {GGChannelMemoryBus, GGChannelServer} from "@grest-ts/channels"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {FORBIDDEN, IsString, NOT_AUTHORIZED, SERVER_ERROR} from "@grest-ts/schema"
import {BEARER_WIRE, FRONT_SEEN, ProtocolChannelSchema, ProtocolCustomClientApi, ProtocolRawApi, ProtocolSocketApi, WhoamiChannel} from "./api/SocketProtocolApi"

const PROTOCOL_USER = new GGContextKey("socketProtocolUser", IsString)

const TOKENS: Record<string, string> = {"alice-token": "alice", "bob-token": "bob"}

export class SocketProtocolUsers {
    public verify(token: string | undefined): string {
        if (token === "store-down-token") throw new SERVER_ERROR({debugMessage: "User store unavailable"})
        if (token === "banned-token") throw new FORBIDDEN({debugMessage: "Banned"})
        const user = TOKENS[token ?? ""]
        if (user === undefined) throw new NOT_AUTHORIZED({debugMessage: "Unknown bearer"})
        return user
    }
}

export const BEARER_WIRE_HANDLER = BEARER_WIRE.define((users: SocketProtocolUsers) => ({
    process: async () => {
        PROTOCOL_USER.set(users.verify(BEARER_WIRE.get()))
    },
}))

export class SocketProtocolRuntime extends GGRuntime {
    public static readonly NAME = "socket-protocol"

    protected compose(): void {
        BEARER_WIRE_HANDLER.create(new SocketProtocolUsers())
        const channels = new GGChannelServer({
            bus: new GGChannelMemoryBus(),
            channels: [WhoamiChannel.handle<string>({
                resolve: (_params, user) => ({key: {user}}),
                snapshot: ({user}) => ({user}),
            })],
            principal: () => PROTOCOL_USER.assert(),
        })
        new GGHttp(new GGHttpServer())
            .ws(ProtocolSocketApi, (incoming) => {
                incoming.on({
                    whoami: async () => PROTOCOL_USER.assert(),
                    frontSeen: async () => FRONT_SEEN.assert(),
                })
            })
            .wsRaw(ProtocolRawApi, (socket) => {
                socket.onMessage(() => socket.send(JSON.stringify({user: PROTOCOL_USER.assert(), ...FRONT_SEEN.assert()})))
            })
            .wsRaw(ProtocolCustomClientApi, (socket) => {
                socket.onMessage(() => socket.send(PROTOCOL_USER.assert()))
            })
            .channels(ProtocolChannelSchema, channels)
    }
}

SocketProtocolRuntime.cli(import.meta.url).then()
