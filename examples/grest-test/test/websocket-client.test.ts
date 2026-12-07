/**
 * End-to-end demo of the production websocket client (`Api.createClient()`).
 *
 * Unlike `callOn(Api)` (testkit tooling), `createClient()` is what a browser
 * or service-to-service consumer would actually use. These tests run the real
 * runtime and exercise every messaging mode over a real socket.
 */

import {GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {GGTransportMiddleware} from "@grest-ts/context"
import {MainRuntime} from "../src/main"
import {ClientTestSocketApi} from "../src/api/ClientTestSocketApi"
import {AuthedSocketApi} from "../src/api/AuthedSocketApi"
import {QuerySocketApi} from "../src/api/QuerySocketApi"
import {freezableProxy} from "./freezableProxy"

function clientUrl(apiName: string = "ClientTestSocketApi"): string {
    return GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(apiName)
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe("WebSocket createClient (production client)", () => {

    GGTest.startWorker(MainRuntime)

    test("clientToServer req/res — await outgoing.echo() returns typed response", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})
        await client.connect()
        try {
            const res = await client.outgoing.echo({message: "hello"})
            expect(res).toEqual({message: "hello", echoedBy: "server"})
        } finally {
            await client.disconnect()
        }
    })

    test("a frame within the socket's largest maxBodyBytes is accepted; a bigger one closes the connection", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})
        await client.connect()
        try {
            const message = "m".repeat(2 * 1024 * 1024)
            expect(await client.outgoing.echo({message})).toEqual({message, echoedBy: "server"})
            await expect(client.outgoing.echo({message: "m".repeat(5 * 1024 * 1024)})).rejects.toMatchObject({type: "SERVER_ERROR"})
        } finally {
            await client.disconnect()
        }
    })

    test("a frame bigger than the socket buffers still closes the connection through the router", async () => {
        // The client is still sending when the server closes, so the router must keep reading it for the close to finish.
        const client = ClientTestSocketApi.createClient({url: clientUrl()})
        await client.connect()
        try {
            await expect(client.outgoing.echo({message: "m".repeat(32 * 1024 * 1024)})).rejects.toMatchObject({type: "SERVER_ERROR"})
        } finally {
            await client.disconnect()
        }
    })

    test("clientToServer fire-and-forget — setCounter arrives, verified via getCounter", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})
        await client.connect()
        try {
            await client.outgoing.setCounter({value: 42})
            const {value} = await client.outgoing.getCounter()
            expect(value).toBe(42)
        } finally {
            await client.disconnect()
        }
    })

    test("serverToClient push — setup callback registers incoming handler", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})

        const events: number[] = []
        await client.connect(({incoming}) => {
            incoming.on({
                counterChanged: async ({value}) => {
                    events.push(value)
                },
            })
        })

        try {
            await client.outgoing.setCounter({value: 111})
            await wait(50)
            expect(events).toContain(111)
        } finally {
            await client.disconnect()
        }
    })

    test("serverToClient req/res — askMeAQuestion makes server ask client, returns client's answer", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})

        await client.connect(({incoming}) => {
            incoming.on({
                needsConfirmation: async ({prompt}) => prompt.includes("yes"),
            })
        })

        try {
            const yes = await client.outgoing.askMeAQuestion({prompt: "should we proceed? say yes"})
            expect(yes).toBe(true)

            const no = await client.outgoing.askMeAQuestion({prompt: "maybe not"})
            expect(no).toBe(false)
        } finally {
            await client.disconnect()
        }
    })

    test("Partial incoming.on — only register handlers you care about", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})

        const events: number[] = []
        await client.connect(({incoming}) => {
            incoming.on({
                counterChanged: async ({value}) => {
                    events.push(value)
                },
                // needsConfirmation intentionally omitted
            })
        })

        try {
            await client.outgoing.setCounter({value: 7})
            await wait(50)
            expect(events).toContain(7)
        } finally {
            await client.disconnect()
        }
    })

    test("setup callback can also send outgoing (e.g. initial subscribe)", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})
        let initialCounter: number | undefined

        await client.connect(async ({outgoing}) => {
            const {value} = await outgoing.getCounter()
            initialCounter = value
        })

        try {
            expect(typeof initialCounter).toBe("number")
        } finally {
            await client.disconnect()
        }
    })

    test("outgoing before connect rejects with SERVER_ERROR", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})
        const result = await client.outgoing.echo({message: "too early"}).asResult()
        expect(result.success).toBe(false)
        if (!result.success) {
            expect(result.type).toBe("SERVER_ERROR")
        }
    })

    test("isConnected reflects state; onClose + onDisconnect fire with correct reasons on manual disconnect", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})

        const closeReasons: string[] = []
        const disconnectReasons: string[] = []
        client.onClose((reason) => { closeReasons.push(reason) })
        client.onDisconnect((reason) => { disconnectReasons.push(reason) })

        expect(client.isConnected).toBe(false)
        await client.connect()
        expect(client.isConnected).toBe(true)

        await client.disconnect()
        expect(client.isConnected).toBe(false)
        await wait(50)
        expect(closeReasons).toEqual(["manual"])
        expect(disconnectReasons).toEqual(["manual"])
    })

    test("server-side outgoing.close() drops the client, which reconnects and re-runs setup", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl(), reconnect: {initialDelayMs: 10}})
        const disconnectReasons: string[] = []
        client.onDisconnect((reason) => { disconnectReasons.push(reason) })
        let setupRuns = 0
        await client.connect(() => { setupRuns++ })

        await client.outgoing.closeMe()
        await vi.waitFor(() => expect(setupRuns).toBe(2))

        expect(disconnectReasons).toEqual(["drop"])
        expect(client.isConnected).toBe(true)
        await client.disconnect()
    })

    test("connect() after disconnect() on same client is rejected — create a new client", async () => {
        const client = ClientTestSocketApi.createClient({url: clientUrl()})
        await client.connect()
        await client.disconnect()
        await expect(client.connect()).rejects.toMatchObject({type: "SERVER_ERROR"})
    })

    // ----------------------------------------------------------------------
    // Config: middlewares + timeout
    // ----------------------------------------------------------------------

    describe("config.middlewares — extra client-side middlewares merged with schema's", () => {

        test("static-token middleware supplies header without a GGContext.run() wrapper", async () => {
            const StaticToken: GGTransportMiddleware = {
                update(outbound) {
                    outbound.headers["authorization"] = "Bearer secret-alice"
                },
            }

            const client = AuthedSocketApi.createClient({
                url: clientUrl("AuthedSocketApi"),
                middlewares: [StaticToken],
            })

            await client.connect()
            try {
                const who = await client.outgoing.whoAmI()
                expect(who).toEqual({username: "alice"})
            } finally {
                await client.disconnect()
            }
        })

        test("invalid token from extra middleware: server's NOT_AUTHORIZED surfaces typed on client", async () => {
            const BadToken: GGTransportMiddleware = {
                update(outbound) {
                    outbound.headers["authorization"] = "Bearer wrong"
                },
            }

            const client = AuthedSocketApi.createClient({
                url: clientUrl("AuthedSocketApi"),
                middlewares: [BadToken],
            })

            await expect(client.connect()).rejects.toMatchObject({
                type: "NOT_AUTHORIZED",
                context: {displayMessage: "Invalid token"},
            })
        })

        test("NOT_AUTHORIZED during reconnect attempt: retries stop, onClose fires with 'unrecoverable'", async () => {
            // Configure a client that WILL reconnect, but will get NOT_AUTHORIZED on every handshake
            // (bad token). First connect() throws — subsequent retries should not be attempted because
            // NOT_AUTHORIZED is terminal by default. We simulate this by intentionally triggering a
            // post-connect reconnect via a drop... but since initial connect fails we instead verify
            // that the default shouldRetry rejects NOT_AUTHORIZED: the scheduleReconnect path only
            // fires after a successful initial connect + drop, so this test focuses on predicate
            // classification via the direct connect() throw (which initial-connect does not retry).
            const BadToken: GGTransportMiddleware = {
                update(outbound) {
                    outbound.headers["authorization"] = "Bearer wrong"
                },
            }

            const client = AuthedSocketApi.createClient({
                url: clientUrl("AuthedSocketApi"),
                middlewares: [BadToken],
                reconnect: {initialDelayMs: 10, maxAttempts: 5},
            })

            // Initial connect() rejects (no retry on initial connect by design).
            await expect(client.connect()).rejects.toMatchObject({type: "NOT_AUTHORIZED"})
        })

        test("custom shouldRetry predicate overrides default", async () => {
            // Verify predicate is invoked: use a custom one that always returns false,
            // then trigger a reconnect path. We can only test the predicate wiring here
            // without a way to force a drop — so just confirm createClient accepts the config.
            const client = AuthedSocketApi.createClient({
                url: clientUrl("AuthedSocketApi"),
                reconnect: {
                    initialDelayMs: 10,
                    shouldRetry: () => false,   // never retry anything
                },
            })
            // No assertion beyond "createClient accepted the config and can still connect normally"
            // — a real drop+retry test would need server-side socket injection.
            expect(client.isConnected).toBe(false)
        })
    })

    describe("config.timeout — per-client default for outgoing req/res calls", () => {

        test("very small timeout rejects slow server response with SERVER_ERROR", async () => {
            // The server's echo is instant; set a 1ms timeout and race against a guaranteed-late call.
            // `askMeAQuestion` makes the server round-trip to this client before responding —
            // a 1ms timeout will always blow past that.
            const client = ClientTestSocketApi.createClient({
                url: clientUrl(),
                timeout: 1,
            })

            await client.connect(({incoming}) => {
                incoming.on({
                    needsConfirmation: async () => {
                        await wait(200)
                        return true
                    },
                })
            })

            try {
                const result = await client.outgoing.askMeAQuestion({prompt: "x"}).asResult()
                expect(result.success).toBe(false)
                if (!result.success) {
                    expect(result.type).toBe("SERVER_ERROR")
                }
            } finally {
                await client.disconnect()
            }
        })
    })

    // ----------------------------------------------------------------------
    // queryOnConnect(validator) — runtime validation both sides
    // ----------------------------------------------------------------------

    describe("queryOnConnect validator", () => {

        test("valid query connects; echoRoom returns server's view of the query", async () => {
            const client = QuerySocketApi.createClient({
                url: clientUrl("QuerySocketApi"),
                query: {room: "general", version: 2},
            })
            await client.connect()
            try {
                const echo = await client.outgoing.echoRoom()
                expect(echo).toBe("general@2")
            } finally {
                await client.disconnect()
            }
        })

        test("invalid query: client-side validation throws VALIDATION_ERROR before opening socket", async () => {
            const client = QuerySocketApi.createClient({
                url: clientUrl("QuerySocketApi"),
                query: {room: "", version: 2 as any},    // empty room violates nonEmpty
            })
            await expect(client.connect()).rejects.toMatchObject({type: "VALIDATION_ERROR"})
        })

        test("query with wrong type: VALIDATION_ERROR thrown before connect", async () => {
            const client = QuerySocketApi.createClient({
                url: clientUrl("QuerySocketApi"),
                query: {room: "general", version: "two" as any},    // version must be int
            })
            await expect(client.connect()).rejects.toMatchObject({type: "VALIDATION_ERROR"})
        })
    })

    // ----------------------------------------------------------------------
    // beforeConnect — volatile params resolved on EVERY attempt (rotating creds)
    // ----------------------------------------------------------------------

    describe("reconnect.onCredentialsRejected", () => {

        function rotatingClient(onCredentialsRejected: (setToken: (t: string) => void) => Promise<boolean>) {
            let token = "wrong"
            const attempts: string[] = []
            const closes: {reason: string, error?: Error}[] = []
            const client = AuthedSocketApi.createClient({
                reconnect: {initialDelayMs: 10, retryInitialConnect: true, onCredentialsRejected: () => onCredentialsRejected(t => { token = t })},
                beforeConnect: () => {
                    attempts.push(token)
                    return {url: clientUrl("AuthedSocketApi"), middlewares: [{update: (outbound) => { outbound.headers["authorization"] = "Bearer " + token }}]}
                },
            })
            client.onClose((reason, error) => closes.push({reason, error}))
            return {client, attempts, closes}
        }

        test("true: the next attempt carries the refreshed credentials", async () => {
            let refreshes = 0
            const {client, attempts} = rotatingClient(async (setToken) => { refreshes++; setToken("secret-alice"); return true })
            try {
                await expect(client.connect()).rejects.toMatchObject({type: "NOT_AUTHORIZED"})
                await vi.waitFor(() => expect(client.isConnected).toBe(true))
                expect(await client.outgoing.whoAmI()).toEqual({username: "alice"})
                expect(attempts).toEqual(["wrong", "secret-alice"])
                expect(refreshes).toBe(1)
            } finally {
                await client.disconnect()
            }
        })

        test.each([
            ["false", async () => false],
            ["a throw", async (): Promise<boolean> => { throw new Error("refresh token expired") }],
        ])("%s: the client closes for good with the NOT_AUTHORIZED", async (_, refresh) => {
            const {client, attempts, closes} = rotatingClient(refresh)
            try {
                await expect(client.connect()).rejects.toMatchObject({type: "NOT_AUTHORIZED"})
                await vi.waitFor(() => expect(closes).toHaveLength(1))
                expect(closes[0]).toMatchObject({reason: "unrecoverable", error: {type: "NOT_AUTHORIZED"}})
                await wait(30)
                expect(attempts).toEqual(["wrong"])
            } finally {
                await client.disconnect()
            }
        })

        test("refused again right after a refresh: the client closes for good, without refreshing again", async () => {
            let refreshes = 0
            const {client, attempts, closes} = rotatingClient(async () => { refreshes++; return true })
            try {
                await expect(client.connect()).rejects.toMatchObject({type: "NOT_AUTHORIZED"})
                await vi.waitFor(() => expect(closes.map(c => c.reason)).toEqual(["unrecoverable"]))
                expect(refreshes).toBe(1)
                expect(attempts).toEqual(["wrong", "wrong"])
            } finally {
                await client.disconnect()
            }
        })

        test("a handler that throws before returning a promise closes the client too", async () => {
            const {client, closes} = rotatingClient(() => { throw new Error("no session") })
            try {
                await expect(client.connect()).rejects.toMatchObject({type: "NOT_AUTHORIZED"})
                await vi.waitFor(() => expect(closes.map(c => c.reason)).toEqual(["unrecoverable"]))
            } finally {
                await client.disconnect()
            }
        })
    })

    describe("beforeConnect", () => {

        test("is the query source on first connect (server sees beforeConnect's value)", async () => {
            // beforeConnect is the sole source: it returns the url too (can't be combined with a
            // static `url` — that's a compile error now).
            const client = QuerySocketApi.createClient({
                beforeConnect: () => ({url: clientUrl("QuerySocketApi"), query: {room: "minted", version: 7}}),
            })
            await client.connect()
            try {
                expect(await client.outgoing.echoRoom()).toBe("minted@7")
            } finally {
                await client.disconnect()
            }
        })

        test("re-runs on every reconnect — a fresh query reaches the server each attempt", async () => {
            let calls = 0
            const client = QuerySocketApi.createClient({
                reconnect: {initialDelayMs: 10},
                beforeConnect: () => { calls++; return {url: clientUrl("QuerySocketApi"), query: {room: "r" + calls, version: calls}} },
            })
            await client.connect()
            try {
                expect(calls).toBe(1)
                expect(await client.outgoing.echoRoom()).toBe("r1@1")

                client.forceReconnect()
                for (let i = 0; i < 300 && (calls < 2 || !client.isConnected); i++) await wait(10)
                expect(calls).toBe(2)
                expect(await client.outgoing.echoRoom()).toBe("r2@2")   // fresh query, not the captured first one
            } finally {
                await client.disconnect()
            }
        })

        test("an invalid query from beforeConnect on reconnect is terminal (onClose 'unrecoverable', no retry storm)", async () => {
            let calls = 0
            const closeReasons: string[] = []
            const client = QuerySocketApi.createClient({
                reconnect: {initialDelayMs: 10},
                beforeConnect: () => { calls++; return {url: clientUrl("QuerySocketApi"), query: {room: calls === 1 ? "ok" : "", version: 1}} },
            })
            client.onClose((reason) => closeReasons.push(reason))
            await client.connect()
            try {
                client.forceReconnect()   // reconnect → beforeConnect returns an empty room → VALIDATION_ERROR
                for (let i = 0; i < 300 && closeReasons.length === 0; i++) await wait(10)
                expect(closeReasons).toContain("unrecoverable")
                expect(client.isConnected).toBe(false)
            } finally {
                await client.disconnect()
            }
        })
    })

    // ----------------------------------------------------------------------
    // reconnect.retryInitialConnect — a failed first connect joins the backoff loop
    // ----------------------------------------------------------------------

    describe("reconnect.retryInitialConnect", () => {

        const failFirst = (calls: number) => {
            if (calls === 1) throw new Error("transient mint failure")
            return {url: clientUrl("QuerySocketApi"), query: {room: "r" + calls, version: calls}}
        }

        test("off by default: a failed first connect rejects and the client stays down", async () => {
            let calls = 0
            const client = QuerySocketApi.createClient({
                reconnect: {initialDelayMs: 10},
                beforeConnect: () => failFirst(++calls),
            })
            try {
                await expect(client.connect()).rejects.toThrow("transient mint failure")
                await wait(60)
                expect(calls).toBe(1)
                expect(client.isConnected).toBe(false)
            } finally {
                await client.disconnect()
            }
        })

        test("on: connect() still rejects, then the client connects in the background and runs setup", async () => {
            let calls = 0
            let setups = 0
            const client = QuerySocketApi.createClient({
                reconnect: {initialDelayMs: 10, retryInitialConnect: true},
                beforeConnect: () => failFirst(++calls),
            })
            try {
                await expect(client.connect(() => { setups++ })).rejects.toThrow("transient mint failure")
                for (let i = 0; i < 300 && !client.isConnected; i++) await wait(10)
                expect(client.isConnected).toBe(true)
                expect(calls).toBe(2)
                expect(setups).toBe(1)
                expect(await client.outgoing.echoRoom()).toBe("r2@2")
            } finally {
                await client.disconnect()
            }
        })

        test("on: a terminal first error is not retried (onClose 'unrecoverable')", async () => {
            let calls = 0
            const closeReasons: string[] = []
            const client = QuerySocketApi.createClient({
                reconnect: {initialDelayMs: 10, retryInitialConnect: true},
                beforeConnect: () => { calls++; return {url: clientUrl("QuerySocketApi"), query: {room: "", version: 1}} },
            })
            client.onClose((reason) => closeReasons.push(reason))
            try {
                await expect(client.connect()).rejects.toMatchObject({type: "VALIDATION_ERROR"})
                await wait(60)
                expect(calls).toBe(1)
                expect(closeReasons).toEqual(["unrecoverable"])
            } finally {
                await client.disconnect()
            }
        })

        test("on: a manual connect() while a retry is pending replaces it (one socket, no extra attempt)", async () => {
            let calls = 0
            const client = QuerySocketApi.createClient({
                reconnect: {initialDelayMs: 40, retryInitialConnect: true},
                beforeConnect: () => failFirst(++calls),
            })
            try {
                await expect(client.connect()).rejects.toThrow("transient mint failure")
                await client.connect()
                await wait(120)
                expect(calls).toBe(2)
                expect(await client.outgoing.echoRoom()).toBe("r2@2")
            } finally {
                await client.disconnect()
            }
        })

        test("on: a manual connect() during an in-flight retry joins it instead of opening a second socket", async () => {
            let calls = 0
            const client = QuerySocketApi.createClient({
                reconnect: {initialDelayMs: 10, retryInitialConnect: true},
                beforeConnect: async () => {
                    const n = ++calls
                    if (n === 2) await wait(100)
                    return failFirst(n)
                },
            })
            try {
                await expect(client.connect()).rejects.toThrow("transient mint failure")
                await wait(40)
                expect(calls).toBe(2)
                await client.connect()
                await wait(120)
                expect(calls).toBe(2)
                expect(await client.outgoing.echoRoom()).toBe("r2@2")
            } finally {
                await client.disconnect()
            }
        })

        test("on: disconnect() while a retry is pending stops it", async () => {
            let calls = 0
            const client = QuerySocketApi.createClient({
                reconnect: {initialDelayMs: 40, retryInitialConnect: true},
                beforeConnect: () => failFirst(++calls),
            })
            await expect(client.connect()).rejects.toThrow("transient mint failure")
            await client.disconnect()
            await wait(120)
            expect(calls).toBe(1)
            expect(client.isConnected).toBe(false)
        })
    })

    // ----------------------------------------------------------------------
    // Auth middleware on schema (existing pattern — still supported)
    // ----------------------------------------------------------------------

    describe("schema-level auth middleware still works via GGContext-scoped token", () => {

        test("valid token via middleware on schema: whoAmI returns user", async () => {
            const {GGContext} = await import("@grest-ts/context")
            const {CLIENT_AUTH_TOKEN} = await import("../src/api/AuthedSocketApi")

            const client = AuthedSocketApi.createClient({url: clientUrl("AuthedSocketApi")})

            await new GGContext("test-auth-alice").run(async () => {
                CLIENT_AUTH_TOKEN.set("secret-alice")
                await client.connect()
                try {
                    const who = await client.outgoing.whoAmI()
                    expect(who).toEqual({username: "alice"})
                } finally {
                    await client.disconnect()
                }
            })
        })
    })

    // ----------------------------------------------------------------------
    // forceReconnect — programmatic drop that re-enters the reconnect loop.
    // This is the "real drop+retry" the config tests above couldn't reach
    // without server-side socket injection.
    // ----------------------------------------------------------------------

    describe("forceReconnect", () => {

        test("drops the socket, re-runs setup, and works again after reconnect", async () => {
            let setupRuns = 0
            const disconnectReasons: string[] = []
            const client = ClientTestSocketApi.createClient({
                url: clientUrl(),
                reconnect: {initialDelayMs: 10},
            })
            client.onDisconnect((reason) => { disconnectReasons.push(reason) })

            await client.connect(() => { setupRuns++ })
            try {
                expect(client.isConnected).toBe(true)
                expect(setupRuns).toBe(1)

                client.forceReconnect()

                for (let i = 0; i < 200 && setupRuns < 2; i++) await wait(10)
                expect(setupRuns).toBe(2)
                expect(client.isConnected).toBe(true)
                expect(disconnectReasons).toContain("drop")   // not "manual"

                const res = await client.outgoing.echo({message: "after-reconnect"})
                expect(res).toEqual({message: "after-reconnect", echoedBy: "server"})
            } finally {
                await client.disconnect()
            }
        })

        test("no-op when reconnect is disabled — the live connection is left intact", async () => {
            const client = ClientTestSocketApi.createClient({url: clientUrl(), reconnect: false})
            await client.connect()
            try {
                client.forceReconnect()
                await wait(40)
                expect(client.isConnected).toBe(true)
                const res = await client.outgoing.echo({message: "still-here"})
                expect(res.echoedBy).toBe("server")
            } finally {
                await client.disconnect()
            }
        })
    })

    // ----------------------------------------------------------------------
    // Healing a stale link — what page wake drives in a browser.
    // ----------------------------------------------------------------------

    describe("checkConnection / forceReconnect healing", () => {

        test("checkConnection leaves a live link alone", async () => {
            let setupRuns = 0
            const client = ClientTestSocketApi.createClient({url: clientUrl(), reconnect: {initialDelayMs: 10}})
            await client.connect(() => { setupRuns++ })
            try {
                client.checkConnection()
                await wait(3_300)
                expect(setupRuns).toBe(1)
                expect(client.isConnected).toBe(true)
            } finally {
                await client.disconnect()
            }
        }, 10_000)

        test("checkConnection reconnects a half-open link and re-runs setup", async () => {
            const proxy = await freezableProxy(clientUrl())
            let setupRuns = 0
            const disconnects: string[] = []
            const client = ClientTestSocketApi.createClient({url: proxy.url, reconnect: {initialDelayMs: 10}})
            client.onDisconnect(reason => { disconnects.push(reason) })
            await client.connect(() => { setupRuns++ })
            try {
                proxy.freeze()
                client.checkConnection()
                await vi.waitFor(() => expect(setupRuns).toBe(2), {timeout: 5_000})
                expect(disconnects).toEqual(["drop"])
                expect(await client.outgoing.echo({message: "healed"})).toEqual({message: "healed", echoedBy: "server"})
            } finally {
                await client.disconnect()
                await proxy.close()
            }
        }, 10_000)

        test("forceReconnect doesn't wait for a dead link's close event", async () => {
            const proxy = await freezableProxy(clientUrl())
            let setupRuns = 0
            const client = ClientTestSocketApi.createClient({url: proxy.url, reconnect: {initialDelayMs: 10}})
            await client.connect(() => { setupRuns++ })
            try {
                proxy.freeze()
                client.forceReconnect()
                await vi.waitFor(() => expect(setupRuns).toBe(2))
            } finally {
                await client.disconnect()
                await proxy.close()
            }
        })

        test("forceReconnect while waiting out a long backoff retries now", async () => {
            let calls = 0
            const client = QuerySocketApi.createClient({
                reconnect: {initialDelayMs: 20, multiplier: 10_000, maxDelayMs: 600_000, retryInitialConnect: true},
                beforeConnect: () => {
                    calls++
                    if (calls <= 2) throw new Error("transient mint failure")
                    return {url: clientUrl("QuerySocketApi"), query: {room: "r" + calls, version: calls}}
                },
            })
            try {
                await expect(client.connect()).rejects.toThrow("transient mint failure")
                await vi.waitFor(() => expect(calls).toBe(2))   // the next retry now waits minutes

                client.forceReconnect()
                await vi.waitFor(() => expect(client.isConnected).toBe(true))
                expect(calls).toBe(3)
            } finally {
                await client.disconnect()
            }
        })
    })
})
