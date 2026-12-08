/**
 * A credential carried on the WebSocket upgrade as an offered subprotocol (GGSocketProtocol): the
 * client offers `grest, <prefix><base64url(token)>`, the server authenticates from the upgrade and
 * selects only `grest`. Covers typed, channel, raw and customClient sockets, the close codes before
 * the handshake (4001 refused, 4003 forbidden, 4008 no handshake, 1011 server error), refresh on
 * reconnect, the pool key, and upgrade vs frame headers.
 */

import * as http from "node:http"
import WebSocket, {WebSocketServer} from "ws"
import {GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {GGContext} from "@grest-ts/context"
import {GG_WS_PROTOCOL} from "@grest-ts/websocket"
import {GGSocketPool} from "@grest-ts/websocket/internal"
import {FORBIDDEN, NOT_AUTHORIZED, SERVER_ERROR} from "@grest-ts/schema"
import {SocketProtocolRuntime} from "../src/SocketProtocolRuntime"
import {BEARER_WIRE, ProtocolChannelSchema, ProtocolCustomClientApi, ProtocolRawApi, ProtocolSocketApi, WhoamiChannel} from "../src/api/SocketProtocolApi"

const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url")
const bearer = (token: string) => "test.bearer." + b64url(token)

const urlFor = (api: string) => GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(api)

function asToken<R>(token: string, fn: () => Promise<R>): Promise<R> {
    const scope = new GGContext("socket-protocol-test")
    scope.set(BEARER_WIRE, token)
    return scope.run(fn)
}

/** A plain `ws` client: what a browser or a foreign client would send. */
function openWs(url: string, protocols: string[], headers?: Record<string, string>): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url, protocols, {headers})
        ws.once("open", () => resolve(ws))
        ws.once("error", reject)
    })
}

const nextMessage = (ws: WebSocket): Promise<string> => new Promise(resolve => ws.once("message", (data: Buffer) => resolve(String(data))))
const closeCode = (ws: WebSocket): Promise<number> => new Promise(resolve => ws.once("close", (code: number) => resolve(code)))

describe("GGSocketProtocol: a credential on the upgrade", () => {

    GGTest.startWorker(SocketProtocolRuntime)

    test("typed: the token arrives via the upgrade and authenticates", async () => {
        await asToken("alice-token", async () => {
            const client = ProtocolSocketApi.createClient({url: urlFor("ProtocolSocketApi")})
            await client.connect()
            try {
                expect(await client.outgoing.whoami()).toBe("alice")
            } finally {
                await client.disconnect()
            }
        })
    })

    test("typed: a wrong or missing credential is NOT_AUTHORIZED", async () => {
        await asToken("mallory-token", async () => {
            await expect(ProtocolSocketApi.createClient({url: urlFor("ProtocolSocketApi")}).connect()).rejects.toBeInstanceOf(NOT_AUTHORIZED)
        })
        await expect(ProtocolSocketApi.createClient({url: urlFor("ProtocolSocketApi")}).connect()).rejects.toBeInstanceOf(NOT_AUTHORIZED)
    })

    test("the server selects the plain protocol and never the credential", async () => {
        const url = urlFor("ProtocolSocketApi") + "/ws/protocol-typed"
        expect(BEARER_WIRE.entry("alice-token")).toBe(bearer("alice-token"))
        const ws = await openWs(url, [GG_WS_PROTOCOL, BEARER_WIRE.entry("alice-token")])
        expect(ws.protocol).toBe(GG_WS_PROTOCOL)
        ws.close()
        // Offered alone, a credential is never selected: the client fails a connection with none selected.
        await expect(openWs(url, [bearer("alice-token")])).rejects.toThrow(/subprotocol/)
    })

    test("two credential entries read as absent", async () => {
        const url = urlFor("ProtocolRawApi") + "/ws/protocol-raw"
        const ws = await openWs(url, [GG_WS_PROTOCOL, bearer("alice-token"), bearer("bob-token")])
        ws.send("h:::{}")
        expect(await nextMessage(ws)).toMatch(/^x:::.*NOT_AUTHORIZED/)
        ws.close()
    })

    test("raw: the token arrives via the upgrade and authenticates", async () => {
        await asToken("bob-token", async () => {
            const client = ProtocolRawApi.createClient({url: urlFor("ProtocolRawApi")})
            const reply = new Promise<string>(resolve => client.onMessage(data => resolve(new TextDecoder().decode(data))))
            await client.connect()
            try {
                client.send("who")
                expect(JSON.parse(await reply)).toMatchObject({user: "bob"})
            } finally {
                await client.disconnect()
            }
        })
        await asToken("nobody", async () => {
            await expect(ProtocolRawApi.createClient({url: urlFor("ProtocolRawApi")}).connect()).rejects.toBeInstanceOf(NOT_AUTHORIZED)
        })
    })

    test("customClient: a foreign client authenticates with the subprotocol alone, no handshake frame", async () => {
        const url = urlFor("ProtocolCustomClientApi") + "/ws/protocol-custom"
        const ws = await openWs(url, [GG_WS_PROTOCOL, bearer("alice-token")])
        expect(ws.protocol).toBe(GG_WS_PROTOCOL)
        ws.send("who")
        expect(await nextMessage(ws)).toBe("alice")
        ws.close()

        const refused = await openWs(url, [GG_WS_PROTOCOL, bearer("mallory-token")])
        expect(await closeCode(refused)).toBe(4001)
        expect(ProtocolCustomClientApi.customClient).toBe(true)
    })

    test("customClient: only a credential refusal closes 4001; a forbidden one closes 4003, a failing check 1011", async () => {
        const url = urlFor("ProtocolCustomClientApi") + "/ws/protocol-custom"
        const codeFor = async (token: string) => closeCode(await openWs(url, [GG_WS_PROTOCOL, bearer(token)]))
        expect(await codeFor("mallory-token")).toBe(4001)
        expect(await codeFor("banned-token")).toBe(4003)
        expect(await codeFor("store-down-token")).toBe(1011)
    })

    test("typed: a check that fails on the server is SERVER_ERROR, not NOT_AUTHORIZED", async () => {
        await asToken("store-down-token", async () => {
            await expect(ProtocolSocketApi.createClient({url: urlFor("ProtocolSocketApi"), reconnect: false}).connect()).rejects.toBeInstanceOf(SERVER_ERROR)
        })
    })

    test("no HANDSHAKE frame in time closes 4008, not 4001", async () => {
        const ws = await openWs(urlFor("ProtocolSocketApi") + "/ws/protocol-typed", [GG_WS_PROTOCOL, bearer("alice-token")])
        const frame = nextMessage(ws)
        expect(await closeCode(ws)).toBe(4008)
        expect(await frame).toMatch(/^x:::/)
    }, 10_000)

    test("channels: the token arrives via the upgrade and authenticates", async () => {
        await asToken("alice-token", async () => {
            const client = ProtocolChannelSchema.createClient({url: urlFor("GGChannels")})
            const snapshot = await new Promise(resolve => client.subscribe(WhoamiChannel, {}, {snapshot: resolve}))
            expect(snapshot).toEqual({user: "alice"})
            client.close()
        })
        await asToken("mallory-token", async () => {
            const client = ProtocolChannelSchema.createClient({url: urlFor("GGChannels")})
            const error = await new Promise(resolve => client.subscribe(WhoamiChannel, {}, {}, {onError: resolve}))
            expect(error).toBeInstanceOf(NOT_AUTHORIZED)
            client.close()
        })
    })

    test("a middleware sees the upgrade's headers apart from the frame's, and a frame header can't impersonate one", async () => {
        const url = urlFor("ProtocolRawApi") + "/ws/protocol-raw"
        const seen = async (upgradeHeaders: Record<string, string>) => {
            const ws = await openWs(url, [GG_WS_PROTOCOL, bearer("alice-token")], upgradeHeaders)
            ws.send(`h:::${JSON.stringify({"x-front": "forged"})}`)
            expect(await nextMessage(ws)).toBe("k:::null")
            ws.send("who")
            const reply = JSON.parse(await nextMessage(ws))
            ws.close()
            return reply
        }
        expect(await seen({"x-front": "front"})).toEqual({user: "alice", frame: "forged", upgrade: "front"})
        expect(await seen({})).toEqual({user: "alice", frame: "forged"})
    })

    test("typed: a refused credential is refreshed and the reconnect offers the new one", async () => {
        let token = "stale-token"
        const onCredentialsRejected = vi.fn(async () => {
            token = "alice-token"
            return true
        })
        const client = ProtocolSocketApi.createClient({
            beforeConnect: () => ({url: urlFor("ProtocolSocketApi"), middlewares: [{update: o => o.protocols?.push(bearer(token))}]}),
            reconnect: {retryInitialConnect: true, initialDelayMs: 10, onCredentialsRejected},
        })
        await expect(client.connect()).rejects.toBeInstanceOf(NOT_AUTHORIZED)
        await vi.waitFor(() => expect(client.isConnected).toBe(true))
        try {
            expect(onCredentialsRejected).toHaveBeenCalledTimes(1)
            expect(await client.outgoing.whoami()).toBe("alice")
        } finally {
            await client.disconnect()
        }
    })

    test("pool: two credentials don't share a connection, one credential does", async () => {
        GGSocketPool.__clearForTesting()
        const config = {domain: urlFor("ProtocolSocketApi"), path: "/ws/protocol-typed", middlewares: [BEARER_WIRE]}
        const alice = await asToken("alice-token", () => GGSocketPool.getOrConnect(config))
        const aliceAgain = await asToken("alice-token", () => GGSocketPool.getOrConnect(config))
        const bob = await asToken("bob-token", () => GGSocketPool.getOrConnect(config))
        try {
            expect(aliceAgain).toBe(alice)
            expect(bob).not.toBe(alice)
            expect(GGSocketPool.size).toBe(2)
        } finally {
            await GGSocketPool.closeAll()
        }
    })
})

describe("a front that refuses the upgrade with 4001", () => {

    let server: http.Server
    let frontUrl: string
    const offered: string[][] = []
    let frontClose = 4001

    beforeAll(async () => {
        server = http.createServer()
        const wss = new WebSocketServer({server, handleProtocols: p => p.has(GG_WS_PROTOCOL) ? GG_WS_PROTOCOL : false})
        wss.on("connection", (ws, req) => {
            offered.push(String(req.headers["sec-websocket-protocol"]).split(/,\s*/))
            ws.close(frontClose)
        })
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
        frontUrl = `ws://127.0.0.1:${(server.address() as {port: number}).port}`
    })
    afterAll(() => new Promise<void>(resolve => server.close(() => resolve())))

    test("a 4001 close before the handshake is NOT_AUTHORIZED; onCredentialsRejected runs and the retry offers the new credential", async () => {
        offered.length = 0
        let token = "stale"
        const onCredentialsRejected = vi.fn(async () => {
            token = "fresh"
            return true
        })
        const client = ProtocolSocketApi.createClient({
            beforeConnect: () => ({url: frontUrl, middlewares: [{update: o => o.protocols?.push(bearer(token))}]}),
            reconnect: {retryInitialConnect: true, initialDelayMs: 10, onCredentialsRejected},
        })
        const closed = new Promise<[string, Error | undefined]>(resolve => client.onClose((reason, error) => resolve([reason, error])))
        await expect(client.connect()).rejects.toBeInstanceOf(NOT_AUTHORIZED)
        const [reason, error] = await closed
        expect(reason).toBe("unrecoverable")
        expect(error).toBeInstanceOf(NOT_AUTHORIZED)
        expect(onCredentialsRejected).toHaveBeenCalledTimes(1)
        expect(offered).toEqual([[GG_WS_PROTOCOL, bearer("stale")], [GG_WS_PROTOCOL, bearer("fresh")]])
    })

    test("a 1011 close before the handshake (a server error) is SERVER_ERROR and retried by default", async () => {
        offered.length = 0
        frontClose = 1011
        const onCredentialsRejected = vi.fn(async () => true)
        const client = ProtocolSocketApi.createClient({url: frontUrl, reconnect: {retryInitialConnect: true, initialDelayMs: 10, onCredentialsRejected}})
        try {
            await expect(client.connect()).rejects.toBeInstanceOf(SERVER_ERROR)
            await vi.waitFor(() => expect(offered.length).toBeGreaterThanOrEqual(2))
            expect(onCredentialsRejected).not.toHaveBeenCalled()
        } finally {
            frontClose = 4001
            await client.disconnect()
        }
    })

    test("a 4003 close before the handshake is FORBIDDEN", async () => {
        frontClose = 4003
        try {
            await expect(ProtocolRawApi.createClient({url: frontUrl, reconnect: false}).connect()).rejects.toBeInstanceOf(FORBIDDEN)
        } finally {
            frontClose = 4001
        }
    })

    test("raw client: a 4001 close before the handshake is NOT_AUTHORIZED", async () => {
        const client = ProtocolRawApi.createClient({url: frontUrl, reconnect: false})
        await expect(client.connect()).rejects.toBeInstanceOf(NOT_AUTHORIZED)
    })
})
