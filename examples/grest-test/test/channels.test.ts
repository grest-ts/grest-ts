import {CHANNEL_INCOMPATIBLE, GGChannel} from "@grest-ts/channels"
import {GGChannelFeed} from "@grest-ts/channels/testkit"
import {GG_TEST_RUNNER, GGTest, GGTestContext} from "@grest-ts/testkit"
import {FORBIDDEN, GGContractClass, NOT_FOUND} from "@grest-ts/schema"
import {ChannelsAppRuntime} from "../src/channels/ChannelsAppRuntime"
import {ChannelsSocketRuntime} from "../src/channels/ChannelsSocketRuntime"
import {ChannelsSingleRuntime} from "../src/channels/ChannelsSingleRuntime"
import {AnnouncementsChannel, CHANNEL_CLIENT_TOKEN, ChannelBackchannelApi, ChannelSocket, MyNoticesChannel, Order, OrderListChannel, OrderNotesChannel, OrdersApi} from "../src/api/ChannelsExampleApi"

function user(name: string) {
    const ctx = new GGTestContext(name).apis({orders: OrdersApi})
    ctx.set(CHANNEL_CLIENT_TOKEN, name)
    return ctx
}

const titles = (events: {data: unknown}[]) => events.map(e => (e.data as Order).title)

const RenamedChannel = new GGChannel("orders.renamed", {events: new GGContractClass("RenamedEvents", {})})

describe("channels: a separate socket service, two instances", () => {
    const t = GGTest.startWorker({app: ChannelsAppRuntime, socket: [ChannelsSocketRuntime, ChannelsSocketRuntime]})
    const alice = user("alice")
    const anna = user("anna")
    const bob = user("bob")

    test("a subscriber gets the list's state, then what changes, on either instance", async () => {
        await alice.orders.create({listId: 1, title: "first"})
        const a = await alice.callOn(ChannelSocket).on(t.socket[0]).subscribe(OrderListChannel, {listId: 1})
        const b = await anna.callOn(ChannelSocket).on(t.socket[1]).subscribe(OrderListChannel, {listId: 1})
        expect(a.snapshot).toEqual({orders: [{id: 1, title: "first", version: 1}]})
        expect(b.snapshot).toEqual(a.snapshot)

        await alice.orders.create({listId: 1, title: "second"})
            .waitFor(a.expect.upserted.toMatchObject({title: "second"}))
            .waitFor(b.expect.upserted.toMatchObject({title: "second"}))
    })

    test("another tenant's list with the same id gets nothing", async () => {
        const bobs = await bob.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 1})
        expect(bobs.snapshot).toEqual({orders: []})
        await alice.orders.create({listId: 1, title: "private"})
        await bobs.settle()
        expect(bobs.received).toEqual([])
    })

    test("a list the user may not read is NOT_FOUND", async () => {
        await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 99}).toBeError(NOT_FOUND)
    })

    test("a channel the server doesn't have is CHANNEL_INCOMPATIBLE, through the backchannel", async () => {
        await alice.callOn(ChannelSocket).subscribe(RenamedChannel).toBeError(CHANNEL_INCOMPATIBLE)
    })

    test("toBeError checks the refusal's type and context, and fails a subscribe that succeeds", async () => {
        await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 99})
            .with(ChannelBackchannelApi.mock.resolve.andReturn(new FORBIDDEN({displayMessage: "Not your list"})))
            .toBeError(FORBIDDEN)
            .withContext({displayMessage: "Not your list"})
        await expect(alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 99}).toBeError(FORBIDDEN))
            .rejects.toThrow(/Expected error 'FORBIDDEN', but got 'NOT_FOUND'/)
        await expect(alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 1}).toBeError(NOT_FOUND))
            .rejects.toThrow(/succeeded/)
    })

    test("revoked access ends the user's subscriptions on every instance, and nobody else's", async () => {
        const a0 = await alice.callOn(ChannelSocket).on(t.socket[0]).subscribe(OrderListChannel, {listId: 3})
        const a1 = await alice.callOn(ChannelSocket).on(t.socket[1]).subscribe(OrderListChannel, {listId: 3})
        const other = await anna.callOn(ChannelSocket).on(t.socket[0]).subscribe(OrderListChannel, {listId: 3})
        await anna.orders.revokeAccess({listId: 3, user: "alice"}).toBeError(FORBIDDEN)
        await alice.orders.revokeAccess({listId: 3, user: "alice"})
        await vi.waitFor(() => {
            expect(a0.error).toBeInstanceOf(FORBIDDEN)
            expect(a1.error).toBeInstanceOf(FORBIDDEN)
        })
        await alice.orders.create({listId: 3, title: "after"})
            .waitFor(other.expect.upserted.toMatchObject({title: "after"}))
        expect(other.error).toBeUndefined()
        await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 3}).toBeError(NOT_FOUND)
    })

    test("a subscribe takes mocks, and they answer its later resyncs too", async () => {
        const key = OrderListChannel.keyOf({tenant: "t1", listId: 99})
        const a = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 99})
            .with(ChannelBackchannelApi.mock.resolve.andReturn({key, tags: {user: "alice"}}).atLeastOnce())
        expect(a.snapshot).toEqual({orders: []})
        await a.reconnect().waitFor(a.expect.snapshot.toEqual({orders: []}))
        expect(a.error).toBeUndefined()
    })

    test("after a bus gap every subscriber gets a fresh snapshot", async () => {
        const a = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 4})
        await alice.orders.create({listId: 4, title: "x"}).waitFor(a.expect.upserted)
        // The revoke subject's gap too: the subscription waits for the client's resync, which retries with backoff.
        await t.socket.channels.gap().waitFor(a.expect.snapshot.toMatchObject({orders: [{title: "x"}]}))
        await t.socket.channels.gap(OrderListChannel).waitFor(a.expect.snapshot)
        await t.socket.channels.gap(OrderListChannel, {tenant: "t1", listId: 4}).waitFor(a.expect.snapshot)
        await expect(t.socket.channels.gap(OrderListChannel, {tenant: "t9", listId: 4})).rejects.toThrow(/no subscription of orders.list/)
    })

    test("after a reconnect the subscriber resubscribes and gets the state it missed", async () => {
        const a = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 5})
        // No single action causes the resubscribe: register the wait first, then cause it.
        const back = GGTest.waitFor(a.expect.snapshot)
        await a.reconnect()
        await alice.orders.create({listId: 5, title: "while away"})
        await back
        const seen = [...(a.snapshot as {orders: Order[]}).orders.map(o => o.title), ...titles(a.received)]
        expect(seen).toContain("while away")
        await alice.orders.create({listId: 5, title: "after"}).waitFor(a.expect.upserted.toMatchObject({title: "after"}))
    })

    test("versions are per entity: an older version of one order is dropped, other orders still arrive", async () => {
        const a = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 6})
        const order = (id: number, v: number) => OrderListChannel.frame({tenant: "t1", listId: 6}, {version: {id, v}}).upserted({id, title: `${id}v${v}`, version: v})
        await t.socket.channels.publish([order(60, 3), order(60, 2), order(61, 1), order(60, 4)])
        await a.settle()
        expect(titles(a.received)).toEqual(["60v3", "61v1", "60v4"])
    })

    test("a test publishes through a channel server of the runtime it picks", async () => {
        const n = await alice.callOn(ChannelSocket).subscribe(MyNoticesChannel, {})
        expect(n.snapshot).toBeUndefined()
        await expect(t.app.channels.publish([MyNoticesChannel.frame({user: "alice"}).changed()])).rejects.toThrow(/no selected runtime serves channels/)
        await t.socket[1].channels.publish([MyNoticesChannel.frame({user: "alice"}).changed()])
        await n.settle()
        expect(n.received).toEqual([{event: "changed", data: undefined}])
    })

    test("a channel without key or params, through the socket service and the app's backchannel", async () => {
        const feed = await alice.callOn(ChannelSocket).on(t.socket[1]).subscribe(AnnouncementsChannel)
        await t.socket.channels.publish([AnnouncementsChannel.frame().posted({text: "hello"})])
        await feed.settle()
        expect(feed.received).toEqual([{event: "posted", data: {text: "hello"}}])
    })

    test("a ping channel: snapshot() with no data, then only the user's own changes", async () => {
        const n = await alice.callOn(ChannelSocket).subscribe(MyNoticesChannel, {})
        await alice.orders.notice({user: "alice"}).waitFor(n.expect.changed)
        await alice.orders.notice({user: "anna"})
        await n.settle()
        expect(n.received).toHaveLength(1)
    })

    test("each handshake reads the test context again: a token changed on it applies at the next reconnect", async () => {
        const someone = user("anna")
        const feed = await someone.callOn(ChannelSocket).subscribe(MyNoticesChannel, {})
        someone.set(CHANNEL_CLIENT_TOKEN, "bob")
        await feed.reconnect().waitFor(feed.expect.snapshot)
        expect(feed.connections).toEqual(["connected", "disconnected", "connected"])
        await t.socket.channels.publish([MyNoticesChannel.frame({user: "bob"}).changed()])
            .waitFor(feed.expect.changed)
    })

    test("an expectation skips events that don't match: GGTest.waitFor waits for one published by nobody in the test", async () => {
        const feed = await alice.callOn(ChannelSocket).subscribe(AnnouncementsChannel)
        const waiting = GGTest.waitFor(feed.expect.posted.toMatchObject({text: "second"}))
        const never = GGTest.waitFor(feed.expect.posted.toMatchObject({text: "never"}), 500)
        await t.socket.channels.publish([AnnouncementsChannel.frame().posted({text: "first"}), AnnouncementsChannel.frame().posted({text: "second"})])
        await waiting
        await expect(never).rejects.toThrow(/0 of 1 expected matched[\s\S]*first/)
        // Exactly these, in this order: settle, then the received list.
        await feed.settle()
        expect(feed.received).toEqual([{event: "posted", data: {text: "first"}}, {event: "posted", data: {text: "second"}}])
        const last = feed.received.at(-1)
        if (last?.event === "posted") expect(last.data.text).toBe("second")
    })

    test("an action without a response refuses response assertions instead of passing them", async () => {
        const feed = await alice.callOn(ChannelSocket).subscribe(AnnouncementsChannel)
        // @ts-expect-error reconnect() has no response to assert on
        expect(() => feed.reconnect().toEqual({orders: []})).toThrow(/has no response/)
        expect(() => feed.reconnect().toBeUndefined()).toThrow(/has no response, so .toBeUndefined\(\) would assert nothing/)
        // @ts-expect-error neither has publish()
        expect(() => t.socket.channels.publish([]).toMatchObject({})).toThrow(/has no response/)
    })

    test("a met expectation ignores later matches, and .times(n) waits for n", async () => {
        const feed = await alice.callOn(ChannelSocket).subscribe(AnnouncementsChannel)
        const post = (text: string) => AnnouncementsChannel.frame().posted({text})
        const one = GGTest.waitFor(feed.expect.posted)
        const two = GGTest.waitFor(feed.expect.posted.times(2))
        const three = GGTest.waitFor(feed.expect.posted.times(3), 500)
        await t.socket.channels.publish([post("a"), post("b")])
        await one
        await two
        await expect(three).rejects.toThrow(/2 of 3 expected matched/)
    })
})

describe("channels: one runtime does everything", () => {
    const t = GGTest.startWorker(ChannelsSingleRuntime)
    const alice = user("alice")

    test("snapshot, then upserts and removals", async () => {
        const feed = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 1})
        expect(feed.snapshot).toEqual({orders: []})
        const order = await alice.orders.create({listId: 1, title: "a"})
            .waitFor(feed.expect.upserted.toMatchObject({title: "a"}))
        await alice.orders.remove({listId: 1, id: order.id})
            .waitFor(feed.expect.removed.toEqual({id: order.id}))
    })

    test("subscribing while orders are created converges: each order is in the snapshot or an event", async () => {
        const creates = Promise.all([1, 2, 3, 4, 5].map(i => alice.orders.create({listId: 2, title: "c" + i})))
        const feed = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 2})
        await creates
        await feed.settle()
        const seen = new Set([...(feed.snapshot as {orders: Order[]}).orders.map(o => o.title), ...titles(feed.received)])
        expect([...seen].sort()).toEqual(["c1", "c2", "c3", "c4", "c5"])
    })

    test("an extension's events reach its subscribers through the list's access check, not the list's subscribers", async () => {
        const list = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 9})
        const notes = await alice.callOn(ChannelSocket).subscribe(OrderNotesChannel, {listId: 9})
        await t.channels.publish([OrderNotesChannel.frame({tenant: "t1", listId: 9}).noted({text: "hi"})])
        await notes.settle()
        await list.settle()
        expect(notes.received).toEqual([{event: "noted", data: {text: "hi"}}])
        expect(list.received).toEqual([])
        await alice.callOn(ChannelSocket).subscribe(OrderNotesChannel, {listId: 99}).toBeError(NOT_FOUND)
    })

    test("a browser client subscribes to a channel without key or params with handlers only", async () => {
        const client = ChannelSocket.createClient({url: GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(ChannelSocket.ws.name)})
        const posts: string[] = []
        await alice.run(async () => {
            const sub = client.subscribe(AnnouncementsChannel, {posted: ({text}) => posts.push(text)}, {onError: e => posts.push("error " + e.type)})
            await vi.waitFor(() => expect(sub.state).toBe("live"))
            await t.channels.publish([AnnouncementsChannel.frame().posted({text: "hi"})])
            await vi.waitFor(() => expect(posts).toEqual(["hi"]))
        })
        client.close()
    })

    function refreshingClient(onCredentialsRejected: (setUser: (user: string) => void) => Promise<boolean>) {
        let user = "nobody"
        return ChannelSocket.createClient({
            beforeConnect: () => ({
                url: GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(ChannelSocket.ws.name),
                middlewares: [{update: (outbound) => { outbound.headers["x-channel-user"] = user }}],
            }),
            reconnect: {initialDelayMs: 10, onCredentialsRejected: () => onCredentialsRejected(next => { user = next })},
        })
    }

    test("credentials refreshed after a refused handshake: the subscription goes live", async () => {
        const client = refreshingClient(async (setUser) => { setUser("alice"); return true })
        const sub = client.subscribe(OrderListChannel, {listId: 11}, {})
        await vi.waitFor(() => expect(sub.state).toBe("live"))
        client.close()
    })

    test("a refresh that fails ends every subscription with NOT_AUTHORIZED and closes the connection", async () => {
        const client = refreshingClient(async () => false)
        const states: string[] = []
        client.onConnection(state => states.push(state))
        const errors: string[] = []
        const sub = client.subscribe(OrderListChannel, {listId: 11}, {}, {onError: e => errors.push(e.type)})
        await vi.waitFor(() => expect(errors).toEqual(["NOT_AUTHORIZED"]))
        expect(sub.state).toBe("closed")
        expect(states).toEqual(["closed"])
    })

    test("one wire subscription, many listeners: a later listener gets its own snapshot, closing one keeps the other", async () => {
        const client = ChannelSocket.createClient({url: GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(ChannelSocket.ws.name)})
        const first: string[] = []
        const second: string[] = []
        await alice.run(async () => {
            const sub1 = client.subscribe(OrderListChannel, {listId: 7}, {
                snapshot: ({orders}) => first.push("snapshot:" + orders.length),
                upserted: (o) => first.push(o.title),
            })
            await vi.waitFor(() => expect(sub1.state).toBe("live"))
            await alice.orders.create({listId: 7, title: "one"})
            await vi.waitFor(() => expect(first).toEqual(["snapshot:0", "one"]))

            const sub2 = client.subscribe(OrderListChannel, {listId: 7}, {
                snapshot: ({orders}) => second.push("snapshot:" + orders.length),
                upserted: (o) => second.push(o.title),
            })
            await vi.waitFor(() => expect(sub2.state).toBe("live"))
            expect(second).toEqual(["snapshot:1"])
            expect(first).toEqual(["snapshot:0", "one"])

            sub1.close()
            await alice.orders.create({listId: 7, title: "two"})
            await vi.waitFor(() => expect(second).toEqual(["snapshot:1", "two"]))
            expect(first).toEqual(["snapshot:0", "one"])
        })
        client.close()
    })
})

describe("channels: a feed opened before the tests", () => {
    GGTest.startWorker(ChannelsSingleRuntime)
    const alice = user("alice")
    let feed: GGChannelFeed<typeof OrderListChannel>

    beforeAll(async () => {
        feed = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 8})
    })

    test("gets events in the first test", async () => {
        await alice.orders.create({listId: 8, title: "first"}).waitFor(feed.expect.upserted.toMatchObject({title: "first"}))
    })

    test("and still in the next", async () => {
        await alice.orders.create({listId: 8, title: "second"}).waitFor(feed.expect.upserted.toMatchObject({title: "second"}))
    })
})

describe("channels: the socket service alone, its backchannel mocked", () => {
    GGTest.startWorker(ChannelsSocketRuntime)
    const alice = user("alice")

    test("a subscribe succeeds with the backchannel's resolve and snapshot mocked, for every resync", async () => {
        const key = OrderListChannel.keyOf({tenant: "t1", listId: 1})
        const feed = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 1})
            .with(
                ChannelBackchannelApi.mock.resolve.andReturn({key, tags: {user: "alice"}}).atLeastOnce(),
                ChannelBackchannelApi.mock.snapshot.andReturn({snapshot: OrderListChannel.snapshotOf({orders: []})}).atLeastOnce(),
            )
        expect(feed.snapshot).toEqual({orders: []})
        await feed.reconnect().waitFor(feed.expect.snapshot.toEqual({orders: []}))
    })
})
