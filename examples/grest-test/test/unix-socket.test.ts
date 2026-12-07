import {statSync} from "fs"
import {callOn, GGTest} from "@grest-ts/testkit"
import {GGContext, type GGTransportMiddleware} from "@grest-ts/context"
import {CHANNEL_CLIENT_TOKEN, OrderListChannel, ChannelSocket, OrdersApi, type Order} from "../src/api/ChannelsExampleApi"
import {ClientTestSocketApi} from "../src/api/ClientTestSocketApi"
import {RawEchoApi} from "../src/api/RawEchoApi"
import {ECHO_SOCKET_PATH, ORDERS_SOCKET_PATH, UnixOrdersCaller, UnixSocketRuntime} from "../src/UnixSocketRuntime"

const orders = {socketPath: ORDERS_SOCKET_PATH}
const echo = {socketPath: ECHO_SOCKET_PATH}

function asAlice<T>(fn: () => Promise<T>): Promise<T> {
    const ctx = new GGContext("unix-socket-test")
    ctx.set(CHANNEL_CLIENT_TOKEN, "alice")
    return ctx.run(fn)
}

const BEARER_ALICE: GGTransportMiddleware = {update: (outbound) => { outbound.headers["authorization"] = "Bearer secret-alice" }}

describe("a runtime that listens only on unix sockets", () => {
    GGTest.startWorker(UnixSocketRuntime)

    test("the socket has the configured mode", () => {
        expect(statSync(ORDERS_SOCKET_PATH).mode & 0o777).toBe(0o600)
    })

    test("a WebSocket duplex call", async () => {
        const client = ClientTestSocketApi.createClient({url: "ws://localhost", connectionSettings: echo, reconnect: false})
        await client.connect()
        try {
            expect(await client.outgoing.echo({message: "over unix"})).toEqual({message: "over unix", echoedBy: "server"})
        } finally {
            await client.disconnect()
        }
    })

    test("a raw WebSocket byte stream", async () => {
        const client = RawEchoApi.createClient({url: "ws://localhost", connectionSettings: echo, query: {room: "unix"}, middlewares: [BEARER_ALICE], reconnect: false})
        await client.connect()
        try {
            const got = new Promise<string>(resolve => client.onMessage(data => resolve(Buffer.from(data).toString())))
            client.send("bytes")
            expect(await got).toBe("alice@unix:bytes")
        } finally {
            client.close()
        }
    })

    test("a channel subscription gets its snapshot, then what an HTTP call changes", async () => {
        await asAlice(async () => {
            const api = OrdersApi.createClient({url: "http://localhost", connectionSettings: orders})
            await api.create({listId: 1, title: "first"})

            const channels = ChannelSocket.createClient({url: "ws://localhost", connectionSettings: orders})
            const snapshots: {orders: Order[]}[] = []
            const upserted: Order[] = []
            channels.subscribe(OrderListChannel, {listId: 1}, {
                snapshot: (data) => snapshots.push(data),
                upserted: (order) => upserted.push(order),
            })
            try {
                await vi.waitFor(() => expect(snapshots).toEqual([{orders: [{id: 1, title: "first", version: 1}]}]))
                await api.create({listId: 1, title: "second"})
                await vi.waitFor(() => expect(upserted).toMatchObject([{title: "second"}]))
            } finally {
                channels.close()
            }
        })
    })

    test("a runtime's own client reaches a unix socket through the test router, where a mock can answer it", async () => {
        await callOn(UnixOrdersCaller).create({user: "alice", title: "routed"})
            .toMatchObject({title: "routed", version: 1})
        await callOn(UnixOrdersCaller).create({user: "alice", title: "mocked"})
            .with(OrdersApi.mock.create.toMatchObject({title: "mocked"}).andReturn({id: 99, title: "mocked", version: 7}))
            .toEqual({id: 99, title: "mocked", version: 7})
    })
})
