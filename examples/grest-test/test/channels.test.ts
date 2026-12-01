import {GGChannelsTest} from "@grest-ts/channels/testkit"
import {GG_TEST_RUNNER, GGTest, GGTestContext} from "@grest-ts/testkit"
import {FORBIDDEN, NOT_FOUND} from "@grest-ts/schema"
import {ChannelsAppRuntime} from "../src/channels/ChannelsAppRuntime"
import {ChannelsSocketRuntime} from "../src/channels/ChannelsSocketRuntime"
import {ChannelsSingleRuntime} from "../src/channels/ChannelsSingleRuntime"
import {
    CHANNEL_CLIENT_TOKEN,
    ChannelNotifyApi,
    ChannelSocket,
    MyNoticesChannel,
    OrderListChannel,
    OrdersApi,
} from "../src/api/ChannelsExampleApi"

function user(name: string) {
    const ctx = new GGTestContext(name).apis({orders: OrdersApi, notify: ChannelNotifyApi})
    ctx.set(CHANNEL_CLIENT_TOKEN, name)
    return ctx
}

describe("channels: a separate socket service, two instances", () => {
    const t = GGTest.startWorker({app: ChannelsAppRuntime, socket: [ChannelsSocketRuntime, ChannelsSocketRuntime]})
    const alice = user("alice")
    const anna = user("anna")
    const bob = user("bob")

    test("a subscriber gets the list's state, then what changes, on either instance", async () => {
        await alice.orders.create({tenant: "t1", listId: 1, title: "first"})
        const a = await alice.callOn(ChannelSocket).on(t.socket[0]).subscribe(OrderListChannel, {listId: 1})
        const b = await anna.callOn(ChannelSocket).on(t.socket[1]).subscribe(OrderListChannel, {listId: 1})
        expect(a.snapshot).toEqual({orders: [{id: 1, title: "first", version: 1}]})
        expect(b.snapshot).toEqual(a.snapshot)

        await alice.orders.create({tenant: "t1", listId: 1, title: "second"})
            .waitFor(a.expect.upserted.toMatchObject({title: "second"}))
            .waitFor(b.expect.upserted.toMatchObject({title: "second"}))
        a.close()
        b.close()
    })

    test("another tenant's list with the same id gets nothing", async () => {
        const bobs = await bob.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 1})
        expect(bobs.snapshot).toEqual({orders: []})
        await alice.orders.create({tenant: "t1", listId: 1, title: "private"})
        await bobs.settle()
        expect(bobs.received).toEqual([])
        bobs.close()
    })

    test("a list the user may not read is NOT_FOUND, and creates no subscription", async () => {
        await expect(alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 99})).rejects.toBeInstanceOf(NOT_FOUND)
    })

    test("revoked access ends the subscription on every instance", async () => {
        const a = await alice.callOn(ChannelSocket).on(t.socket[1]).subscribe(OrderListChannel, {listId: 3})
        const b = await anna.callOn(ChannelSocket).on(t.socket[0]).subscribe(OrderListChannel, {listId: 3})
        await alice.orders.revokeAccess({tenant: "t1", listId: 3, user: "alice"})
        await vi.waitFor(() => expect(a.error).toBeInstanceOf(FORBIDDEN))
        await alice.orders.create({tenant: "t1", listId: 3, title: "after"})
            .waitFor(b.expect.upserted.toMatchObject({title: "after"}))
        await a.settle().catch(() => undefined)
        expect(a.received).toEqual([])
        await expect(alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 3})).rejects.toBeInstanceOf(NOT_FOUND)
        b.close()
    })

    test("after a bus gap every subscriber gets a fresh snapshot", async () => {
        const a = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 4})
        await alice.orders.create({tenant: "t1", listId: 4, title: "x"}).waitFor(a.expect.upserted)
        await GGChannelsTest.gap()
        await vi.waitFor(() => expect(a.snapshots).toHaveLength(2))
        expect(a.snapshot).toEqual({orders: [expect.objectContaining({title: "x"})]})
        a.close()
    })

    test("an older version published after a newer one is dropped", async () => {
        const a = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 5})
        const frame = (version: number) => OrderListChannel.frame({tenant: "t1", listId: 5}, {version}).upserted({id: 50, title: "v" + version, version})
        await alice.notify.publish({frames: [frame(2), frame(1), frame(3)]})
        await a.settle()
        expect(a.received.map(e => (e.data as {title: string}).title)).toEqual(["v2", "v3"])
        a.close()
    })

    test("a ping channel: snapshot() with no data, then changed", async () => {
        const n = await alice.callOn(ChannelSocket).subscribe(MyNoticesChannel, {})
        expect(n.snapshot).toBeUndefined()
        await alice.orders.notice({user: "alice"}).waitFor(n.expect.changed)
        await alice.orders.notice({user: "anna"})
        await n.settle()
        expect(n.received).toHaveLength(1)
        n.close()
    })

    test("the service publishes through its own notify contract", async () => {
        await alice.orders.create({tenant: "t1", listId: 6, title: "spied"})
            .with(ChannelNotifyApi.spy.publish.toMatchObject({frames: [{t: "orders.list", k: OrderListChannel.keyOf({tenant: "t1", listId: 6})}]}))
    })
})

describe("channels: one runtime does everything", () => {
    GGTest.startWorker(ChannelsSingleRuntime)
    const alice = user("alice")

    test("snapshot, then upserts and removals", async () => {
        const feed = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 1})
        expect(feed.snapshot).toEqual({orders: []})
        const order = await alice.orders.create({tenant: "t1", listId: 1, title: "a"})
            .waitFor(feed.expect.upserted.toMatchObject({title: "a"}))
        await alice.orders.remove({tenant: "t1", listId: 1, id: order.id})
            .waitFor(feed.expect.removed.toEqual({id: order.id}))
        feed.close()
    })

    test("subscribing while orders are created converges: each order is in the snapshot or an event", async () => {
        const creates = Promise.all([1, 2, 3, 4, 5].map(i => alice.orders.create({tenant: "t1", listId: 2, title: "c" + i})))
        const feed = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 2})
        await creates
        await feed.settle()
        const seen = new Set([
            ...(feed.snapshot as {orders: {title: string}[]}).orders.map(o => o.title),
            ...feed.received.map(e => (e.data as {title: string}).title),
        ])
        expect([...seen].sort()).toEqual(["c1", "c2", "c3", "c4", "c5"])
        feed.close()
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
            await alice.orders.create({tenant: "t1", listId: 7, title: "one"})
            await vi.waitFor(() => expect(first).toEqual(["snapshot:0", "one"]))

            const sub2 = client.subscribe(OrderListChannel, {listId: 7}, {
                snapshot: ({orders}) => second.push("snapshot:" + orders.length),
                upserted: (o) => second.push(o.title),
            })
            await vi.waitFor(() => expect(sub2.state).toBe("live"))
            expect(second).toEqual(["snapshot:1"])
            expect(first).toEqual(["snapshot:0", "one"])

            sub1.close()
            await alice.orders.create({tenant: "t1", listId: 7, title: "two"})
            await vi.waitFor(() => expect(second).toEqual(["snapshot:1", "two"]))
            expect(first).toEqual(["snapshot:0", "one"])
        })
        client.close()
    })
})
