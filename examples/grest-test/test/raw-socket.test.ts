/**
 * Raw byte-stream WebSocket sockets (GGRawWebSocketSchema).
 *
 * The critical guarantee under test: a raw socket runs the EXACT same handshake auth
 * as a schema socket. A real `ws` connection is opened by hand (like the cookie test),
 * the bearer token is smuggled through the in-band handshake, and only after
 * HANDSHAKE_OK does the connection stream raw bytes.
 */
import WebSocket from "ws"
import {GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {GGRawWebSocketSchema} from "@grest-ts/websocket"
import {GGRawSocketContract} from "@grest-ts/schema"
import {MainRuntime} from "../src/main"
import {RawEchoApi} from "../src/api/RawEchoApi"
import {AuthedSocketMiddleware, CLIENT_AUTH_TOKEN} from "../src/api/AuthedSocketApi"
import {WS_SESSION} from "../src/api/WsCookieApi"
import {GGContext} from "@grest-ts/context"
import {NOT_AUTHORIZED} from "@grest-ts/schema"

// Wire protocol control frames (see @grest-ts/websocket "Message Protocol"): type:path:id:jsonData
const DELIM = ":"
const HANDSHAKE = "h", HANDSHAKE_OK = "k", HANDSHAKE_ERR = "x", REQ = "r", RES = "s"
const frame = (type: string, path: string, id: string, data: unknown): string =>
    `${type}${DELIM}${path}${DELIM}${id}${DELIM}${data !== undefined ? JSON.stringify(data) : ""}`

describe("raw socket (GGRawWebSocketSchema)", () => {

    GGTest.startWorker(MainRuntime)

    const rawUrl = (room?: string): string => {
        const base = GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("RawEchoApi") + "/ws/raw-echo"
        return room === undefined ? base : `${base}?room=${encodeURIComponent(room)}`
    }

    interface RawConn {
        send(data: string): void
        next(): Promise<string>
        close(): void
        closeCode: Promise<number>
    }

    /**
     * Open a raw socket: send the handshake with an optional bearer token, resolve once
     * HANDSHAKE_OK arrives, then deliver every subsequent frame as raw bytes. Rejects with
     * the typed error payload on HANDSHAKE_ERR (auth failure).
     */
    const openRaw = (
        token: string | undefined,
        room: string | null = "room1",
        opts: {preHandshakeSend?: string} = {}
    ): Promise<RawConn> =>
        new Promise<RawConn>((resolve, reject) => {
            const ws = new WebSocket(rawUrl(room === null ? undefined : room))
            const closeCode = new Promise<number>(res => ws.on("close", (code: number) => res(code)))
            let open = false
            let settled = false
            const inbox: string[] = []
            let waiter: ((v: string) => void) | undefined

            const deliver = (s: string) => {
                if (waiter) { const w = waiter; waiter = undefined; w(s) }
                else inbox.push(s)
            }

            ws.on("open", () => {
                const headers = token ? {authorization: "Bearer " + token} : {}
                ws.send(frame(HANDSHAKE, "", "", headers))
                // Stream a frame BEFORE waiting for HANDSHAKE_OK — to prove it's dropped, not processed.
                if (opts.preHandshakeSend !== undefined) ws.send(opts.preHandshakeSend)
            })
            ws.on("message", (raw: Buffer) => {
                const text = raw.toString()
                if (!open) {
                    if (text.startsWith(HANDSHAKE_OK + DELIM)) {
                        open = true; settled = true
                        resolve({
                            send: (data) => ws.send(data),
                            next: () => new Promise<string>((res) => {
                                const buffered = inbox.shift()
                                if (buffered !== undefined) res(buffered)
                                else waiter = res
                            }),
                            close: () => ws.close(),
                            closeCode,
                        })
                    } else if (text.startsWith(HANDSHAKE_ERR + DELIM)) {
                        settled = true
                        ws.close()
                        const dataStr = text.split(DELIM).slice(3).join(DELIM)
                        reject(dataStr ? JSON.parse(dataStr) : {type: "UNKNOWN"})
                    }
                    return
                }
                deliver(text)
            })
            ws.on("error", (err) => { if (!settled) { settled = true; reject(err) } })
            ws.on("close", () => { if (!settled) { settled = true; reject(new Error("closed before handshake")) } })
        })

    test("authenticated connection streams bytes; echo carries the authed user + query", async () => {
        const conn = await openRaw("secret-alice", "lobby")
        try {
            conn.send("hello")
            expect(await conn.next()).toBe("alice@lobby:hello")
            conn.send("again")
            expect(await conn.next()).toBe("alice@lobby:again")
        } finally {
            conn.close()
        }
    })

    test("a frame past the contract's maxFrameBytes (1 MiB default) closes the connection with 1009", async () => {
        const conn = await openRaw("secret-alice")
        conn.send("x".repeat(1024 * 1024))
        expect(await conn.next()).toBe(`alice@room1:${"x".repeat(1024 * 1024)}`)
        conn.send("x".repeat(1024 * 1024 + 1))
        expect(await conn.closeCode).toBe(1009)
    })

    test("a different valid token authenticates as that user", async () => {
        const conn = await openRaw("secret-bob")
        try {
            conn.send("hi")
            expect(await conn.next()).toBe("bob@room1:hi")
        } finally {
            conn.close()
        }
    })

    test("missing bearer token is rejected at the handshake (NOT_AUTHORIZED) — no stream opens", async () => {
        await expect(openRaw(undefined)).rejects.toMatchObject({type: "NOT_AUTHORIZED"})
    })

    test("invalid bearer token is rejected at the handshake (NOT_AUTHORIZED)", async () => {
        await expect(openRaw("not-a-real-token")).rejects.toMatchObject({type: "NOT_AUTHORIZED"})
    })

    test("invalid query is rejected before the handshake even runs", async () => {
        // room is required; omitting it fails the queryOnConnect validator at connect.
        await expect(openRaw("secret-alice", null)).rejects.toBeDefined()
    })

    test("raw and schema sockets coexist on the same http server", async () => {
        // Raw byte stream...
        const raw = await openRaw("secret-alice", "shared")
        // ...and a typed schema socket (AuthedSocketApi) on the same server, by hand.
        const typedUrl = GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("AuthedSocketApi") + "/ws/authed-test"
        const typed = new WebSocket(typedUrl)
        const whoAmI = new Promise<any>((resolve, reject) => {
            typed.on("open", () => typed.send(frame(HANDSHAKE, "", "", {authorization: "Bearer secret-bob"})))
            typed.on("message", (buf: Buffer) => {
                const t = buf.toString()
                if (t.startsWith(HANDSHAKE_OK + DELIM)) {
                    typed.send(frame(REQ, "AuthedSocketApi.whoAmI", "1", undefined))
                } else if (t.startsWith(RES + DELIM)) {
                    resolve(JSON.parse(t.split(DELIM).slice(3).join(DELIM)))
                } else if (t.startsWith(HANDSHAKE_ERR + DELIM)) {
                    reject(new Error("typed handshake failed"))
                }
            })
            typed.on("error", reject)
        })
        try {
            raw.send("ping")
            expect(await raw.next()).toBe("alice@shared:ping")
            expect(await whoAmI).toMatchObject({success: true, data: {username: "bob"}})
        } finally {
            raw.close()
            typed.close()
        }
    })

    test("bytes streamed before HANDSHAKE_OK are dropped, not processed pre-auth", async () => {
        // Send "early" immediately after the handshake frame, before HANDSHAKE_OK arrives.
        // WebSocket preserves order, so if "early" had been delivered the server would echo it
        // FIRST. We assert the first echo is "late" — proving "early" hit the listener gap and
        // was dropped, never reaching the app.
        const conn = await openRaw("secret-alice", "room1", {preHandshakeSend: "early"})
        try {
            conn.send("late")
            expect(await conn.next()).toBe("alice@room1:late")
        } finally {
            conn.close()
        }
    })
})

describe("raw socket connectPermission gate (RawAdminApi)", () => {

    GGTest.startWorker(MainRuntime)

    const adminUrl = (): string =>
        GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("RawAdminApi") + "/ws/raw-admin"

    // Open with a real upgrade Cookie; resolve on HANDSHAKE_OK, reject the typed error on ERR.
    const openWithCookie = (cookie?: string): Promise<WebSocket> =>
        new Promise<WebSocket>((resolve, reject) => {
            const ws = new WebSocket(adminUrl(), cookie ? {headers: {cookie}} : undefined)
            let settled = false
            ws.on("open", () => ws.send(frame(HANDSHAKE, "", "", {})))
            ws.on("message", (buf: Buffer) => {
                const t = buf.toString()
                if (t.startsWith("k" + DELIM)) { settled = true; resolve(ws) }
                else if (t.startsWith("x" + DELIM)) {
                    settled = true; ws.close()
                    const d = t.split(DELIM).slice(3).join(DELIM)
                    reject(d ? JSON.parse(d) : {type: "UNKNOWN"})
                }
            })
            ws.on("error", (e) => { if (!settled) { settled = true; reject(e) } })
            ws.on("close", () => { if (!settled) { settled = true; reject(new Error("closed before handshake")) } })
        })

    test("an admin session passes the connect permission and the stream opens", async () => {
        const ws = await openWithCookie("session=session-for-admin")
        const echo = new Promise<string>((res) => ws.on("message", (b: Buffer) => res(b.toString())))
        try {
            ws.send("ping")
            expect(await echo).toBe("ping")
        } finally {
            ws.close()
        }
    })

    test("a non-admin session is rejected at the handshake (FORBIDDEN) — no stream", async () => {
        await expect(openWithCookie("session=session-for-bob")).rejects.toMatchObject({type: "FORBIDDEN"})
    })

    test("no session cookie is rejected (NOT_AUTHORIZED)", async () => {
        await expect(openWithCookie()).rejects.toMatchObject({type: "NOT_AUTHORIZED"})
    })
})

describe("createClient (real client, end-to-end)", () => {

    GGTest.startWorker(MainRuntime)

    const inTokenContext = <T>(token: string, fn: () => Promise<T>): Promise<T> =>
        new GGContext("raw-client-test").run(async () => {
            CLIENT_AUTH_TOKEN.set(token)
            return fn()
        })

    test("connects through the auth handshake and round-trips bytes", async () => {
        await inTokenContext("secret-alice", async () => {
            const client = RawEchoApi.createClient({
                url: GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("RawEchoApi"),
                query: {room: "lobby"},
                reconnect: false,
            })
            await client.connect()
            try {
                const got = new Promise<string>((res) =>
                    client.onMessage((data) => res(Buffer.from(data).toString())))
                client.send("hello")
                expect(await got).toBe("alice@lobby:hello")
            } finally {
                client.close()
            }
        })
    })

    test("pause holds inbound frames until resume (backpressure for piped streams)", async () => {
        await inTokenContext("secret-alice", async () => {
            const client = RawEchoApi.createClient({
                url: GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("RawEchoApi"),
                query: {room: "flow"},
                reconnect: false,
            })
            await client.connect()
            try {
                const got: string[] = []
                client.onMessage((data) => got.push(Buffer.from(data).toString()))
                client.pause()
                client.send("one")
                client.send("two")
                await new Promise((r) => setTimeout(r, 300))
                expect(got).toEqual([])
                expect(client.bufferedAmount).toBeGreaterThanOrEqual(0)
                client.resume()
                await vi.waitFor(() => expect(got).toEqual(["alice@flow:one", "alice@flow:two"]))
            } finally {
                client.close()
            }
        })
    })

    test("a bad token rejects connect() with the typed handshake error", async () => {
        await inTokenContext("not-a-real-token", async () => {
            const client = RawEchoApi.createClient({
                url: GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("RawEchoApi"),
                query: {room: "lobby"},
                reconnect: false,
            })
            await expect(client.connect()).rejects.toBeInstanceOf(NOT_AUTHORIZED)
        })
    })

    // A customClient "/cc-proxy/*" schema must catch upgrades at dynamic subpaths (exact-match
    // would miss them); the handler must see the concrete pathname, the frame type (text vs
    // binary), and the peer address via the upgrade — the foundation for proxying code-server
    // (dynamic path) and gating a loopback-only console.
    test("customClient prefix: matches a subpath; handler gets upgrade path, isBinary, remoteAddress", async () => {
        const host = GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("CustomClientProxyApi")
        const subpath = "/cc-proxy/abc/deep/path"
        const ws = new WebSocket(host + subpath)
        const inbox: string[] = []
        let waiter: ((s: string) => void) | undefined
        const next = () => new Promise<string>((res) => { const s = inbox.shift(); if (s !== undefined) res(s); else waiter = res })
        ws.on("message", (d) => { const s = d.toString(); if (waiter) { const w = waiter; waiter = undefined; w(s) } else inbox.push(s) })
        try {
            await new Promise<void>((res, rej) => { ws.on("open", () => res()); ws.on("error", rej) })

            ws.send("hello")                       // text frame
            const [kind1, path1, addr1] = (await next()).split(" ")
            expect(kind1).toBe("txt")
            expect(path1).toBe(subpath)            // prefix matched; concrete subpath exposed
            expect(["::1", "127.0.0.1", "::ffff:127.0.0.1"]).toContain(addr1)   // loopback peer

            ws.send(Buffer.from([1, 2, 3]))        // binary frame
            expect((await next()).split(" ")[0]).toBe("bin")
        } finally {
            ws.close()
        }
    })
})

describe("customClient upgrade auth (cookie)", () => {

    GGTest.startWorker(MainRuntime)

    // Resolves "echo:<frame>" once the stream round-trips a frame, otherwise the close code.
    const open = (cookie?: string): Promise<string | number> => new Promise((resolve) => {
        const url = GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("CustomClientCookieApi").replace(/^http/, "ws") + "/cc-cookie"
        const ws = new WebSocket(url, cookie ? {headers: {cookie}} : undefined)
        ws.on("open", () => ws.send("ping"))
        ws.on("message", (d) => { resolve(`echo:${d.toString()}`); ws.close() })
        ws.on("close", (code) => resolve(code))
        ws.on("error", () => resolve(-1))
    })

    test("a rejected upgrade closes 4001 and doesn't stall the next connection", async () => {
        expect(await open()).toBe(4001)
        expect(await open("session=session-for-bob")).toBe("echo:ping")
    }, 10_000)
})

describe("customClient auth guard", () => {

    // The danger a custom client introduces: a credential that's delivered via the grest-ts
    // handshake (a middleware with update(), e.g. GGHeader) can never arrive from a foreign
    // client, so the socket would open unauthenticated. Registration must fail loudly instead.
    test("rejects an update()-based (handshake-delivered) credential at build time", () => {
        expect(() => new GGRawWebSocketSchema({
            contract: new GGRawSocketContract("CustomClientBad", {connect: {}, customClient: true}),
            path: "ws/cc-bad",
            use: [AuthedSocketMiddleware],   // has update() — the "fake header" path
        })).toThrow(/customClient/i)
    })

    test("a parse-only credential (cookie wire) does not trip the guard", () => {
        // WS_SESSION reads the upgrade cookie — valid with a custom client.
        expect(() => new GGRawWebSocketSchema({
            contract: new GGRawSocketContract("CustomClientOk", {connect: {}, customClient: true}),
            path: "ws/cc-ok",
            use: [WS_SESSION],
        })).not.toThrow()
    })
})
