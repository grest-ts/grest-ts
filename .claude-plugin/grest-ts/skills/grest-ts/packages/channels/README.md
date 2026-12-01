<!-- GREST-TS-BANNER-START -->
> Part of the [grest-ts](https://github.com/grest-ts/grest-ts) framework.
> [Documentation](https://github.com/grest-ts/grest-ts#readme) | [All packages](https://github.com/grest-ts/grest-ts#package-reference)
<!-- GREST-TS-BANNER-END -->

# Channels (@grest-ts/channels)

Typed, keyed push from your services to browsers. A browser subscribes to a channel key (one order list, one user's
notifications). It gets the current state first, then every change, from whichever server instance holds its socket.
Publishing needs no socket and no knowledge of where subscribers are.

```
service X ──(your HTTP: publish frames)──> socket service ──(socket)──> browser
  validates + encodes with the channel schema   never parses an event            validates again
  answers resolve/snapshot <──(your HTTP)───┘   N instances: a shared bus between them
```

grest-ts ships these building blocks:
- the channel definition;
- frames;
- the socket side (`GGChannelServer`);
- the browser client;
- the bus.

You wire the two HTTP legs with your own contracts, or call everything in-process when one runtime does it all.

## 1. Define a channel (shared, browser-safe)

```ts
import {GGChannel, GGChannelSchema} from "@grest-ts/channels"
import {GGContractClass, IsArray, IsNumber, IsObject, IsString} from "@grest-ts/schema"

export const OrderListEvents = new GGContractClass("OrderListEvents", {
    upserted: {input: IsOrder},
    removed: {input: IsObject({id: IsNumber})},
})

export const IsOrderListParams = IsObject({listId: IsNumber})

export const OrderListChannel = new GGChannel("orders.list", {
    events: OrderListEvents,                                  // an ordinary contract; methods have `input` only
    params: IsOrderListParams,                                // what the browser names (defaults to `key`)
    key: IsObject({tenant: IsString, listId: IsNumber}),      // what publishers address
    snapshot: IsObject({orders: IsArray(IsOrder)}),           // optional: the state a subscriber gets first
})

// No snapshot schema: subscribers refetch over HTTP in `snapshot()`, which fires with no data at every sync point.
export const MyNoticesChannel = new GGChannel("notices.mine", {
    events: new GGContractClass("MyNoticesEvents", {changed: {}}),
    params: IsObject({}),                                     // the key comes from the session only
    key: IsObject({user: IsString}),
})

export const ChannelSocket = new GGChannelSchema({path: "/channels", use: [USER_TOKEN_WIRE]})
```

- Channel names match `^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$`. `snapshot`, `resync` and `revoke` are reserved event names.
- A channel without `key` has a single audience (its key is `""`).
- `Channel.keyOf(key)` is the canonical key: JSON with sorted fields, strings in NFC, extra fields stripped, at most
  512 UTF-8 bytes. Publishers and resolvers both derive it from the definition, so they always agree.

## 2. Publish (from any service)

```ts
await db.orders.put(order)                                    // commit first
await notify.publish({frames: [OrderListChannel.frame({tenant, listId}, {version: order.version}).upserted(order)]})
```

- `frame(key).event(data)` validates and encodes here. Bad data throws at the call site.
- `notify` is your own internal HTTP contract carrying `IsChannelFrame[]`; the socket service passes it to
  `channelServer.publish(frames)`.
- Frames of one key must be sent one after another (each after the previous was accepted) or in one batch: two
  parallel requests can overtake each other.
- A publish that failed or timed out may or may not have happened. Don't retry it blindly. Send
  `OrderListChannel.frame(key).resync()` instead, and every subscriber of that key gets a fresh snapshot.
- `frame(key).revoke({user})` ends the subscriptions of that key whose `resolve` tags match, on every instance.
  Subscribers get a permanent `FORBIDDEN`.
- `headers` in the frame options pass through untouched to the browser (e.g. `traceparent`).

## 3. Answer the socket service (in the service that owns the data)

```ts
const hooks = {
    resolve: async (channel: string, params: unknown, user: User): Promise<GGChannelResolved> => {
        switch (channel) {
            case OrderListChannel.name: {
                const {listId} = IsOrderListParams.parse(params)   // the channel's params schema
                if (!await lists.canRead(user, listId)) throw new NOT_FOUND()
                return {key: OrderListChannel.keyOf({tenant: user.tenant, listId}), tags: {user: user.id}}
            }
            case MyNoticesChannel.name:
                return {key: MyNoticesChannel.keyOf({user: user.id})}
            default:
                throw new NOT_FOUND()
        }
    },
    snapshot: async (channel: string, key: GGChannelKey): Promise<GGChannelSnapshot> => {
        if (channel === OrderListChannel.name) {
            const {tenant, listId} = OrderListChannel.parseKey(key)
            return OrderListChannel.snapshotOf({orders: await orders.list(tenant, listId)})
        }
        if (channel === MyNoticesChannel.name) return GGChannelSnapshot.none
        throw new NOT_FOUND()
    },
}
```

Serve these through your own backchannel contract (`IsChannelKey`, `IsChannelSnapshot` are the schemas for it), or
pass them straight to the server when it runs in the same runtime.

- **Whatever the session must decide (tenant, user) comes from the session, never from `params`.**
- `snapshot` gets no principal: everything published to a key reaches every subscriber of it, so its state must not
  depend on who asks. Per-user views use per-user keys.
- **Snapshot reads must be strongly consistent** with what publishers commit (no replica, cache, or eventually
  consistent read), or a change can fall between the snapshot and the first event.

## 4. The socket service

```ts
const channels = new GGChannelServer({
    bus: new GGChannelMemoryBus(),                    // one instance; several need a shared bus (see "Bus")
    resolve: (channel, params) => backchannel.resolve({channel, params, user: UserContext.assert()}),
    snapshot: async (channel, key) => (await backchannel.snapshot({channel, key})).snapshot,
    onConnection: conn => conn.closeAt(UserContext.assert().exp * 1000),   // optional
})
new GGHttp(server)
    .channels(ChannelSocket, channels)
    .http(NotifyApi, {publish: async ({frames}) => channels.publish(frames)})
```

- `resolve` runs in the connection's context (the handshake's wires set it), at subscribe and on every resync the
  client asks for, so removed access is noticed there too. Throw `NOT_FOUND`/`FORBIDDEN` to refuse. No bus
  subscription is made for a refused or unknown channel.
- Options: `subjectPrefix` (default `gg-channels`; apps sharing a bus need distinct ones), `teardownSpreadMs` (spread
  socket closes on shutdown so clients don't all reconnect at once; default 0), and `limits` (below).

## 5. The browser

```ts
const client = ChannelSocket.createClient({url: ""})  // the usual socket client options; connects on first subscribe

const sub = client.subscribe(OrderListChannel, {listId}, {
    snapshot: ({orders}) => store.replaceAll(orders),
    upserted: (order) => store.upsert(order),
    removed: ({id}) => store.remove(id),
}, {onError: err => toast(err)})                      // NOT_FOUND / FORBIDDEN / a revoke / CHANNEL_INCOMPATIBLE

sub.state                                             // "subscribing" | "live" | "stale" | "closed"
sub.onState(s => showStaleBanner(s === "stale"))
sub.close()
```

- One subscription on the wire per channel + params, however many listeners. Closing one never deafens another.
- A listener added later gets its own snapshot; the others carry on with no gap.
- Reconnects (jittered backoff) resubscribe everything, and each subscription gets a fresh snapshot.
- When frames carry a `version`, an older event than the last applied one is dropped.
- An event that fails validation is dropped and triggers one resync (at most every 10 s). A snapshot that fails
  validation ends the subscription with `CHANNEL_INCOMPATIBLE`: the page is older or newer than the server.

**Handlers must be idempotent and order-tolerant:**
- Events published between the subscription going live and the snapshot read arrive although the snapshot already
  has them.
- Replace or upsert; never increment.
- Two processes publishing to one key have no order between them: carry a `version`.

## Ordering: why nothing is lost

On subscribe, the socket service:
1. subscribes the key on the bus and waits until it is live;
2. starts queueing the key's events for the subscriber;
3. reads the snapshot.

Then it sends the snapshot, then the queue. Any change committed after the read is published after the subscription
was live, so it is queued or delivered. A bus gap during the read throws the read away and reads again. One read
serves every subscriber that started waiting before it was requested. docs/design/channels.md §5 has the argument.

Channels are a dual write (commit, then publish). A crash between the two loses that event until the key's next
resync. Updates that must arrive publish from a durable `@grest-ts/events` subscriber (an outbox).

## Failures and limits

| What happens | What the server does |
|---|---|
| Bus subscription can't go live | subscribe fails with `SERVER_ERROR`; the client retries with backoff |
| Bus gap (lost messages) | every subscriber of the key resyncs, spread over `resyncSpreadMs` (5 s) |
| Send buffer > `highWaterBytes` (1 MiB) | stop sending events to that connection; below `lowWaterBytes` (256 KiB) resync its subscriptions one by one; still slow after `slowCloseMs` (30 s): close it |
| Queue during a snapshot > `maxQueuedBytes` (1 MiB) | throw the read away and read again (3 tries), then tell the client to retry |
| More than `maxSubscriptionsPerConnection` (256) / `maxPendingPerConnection` (32) | refuse with `SERVER_ERROR` |
| resolve/snapshot calls | at most `hookConcurrency` (64) at once; the queue is capped (`hookQueueSize`) and has a deadline (`hookQueueTimeoutMs`) |

Metrics (`/channels/`):
- `subscriptions_active`, `subjects_active`;
- `subscribe_total{channel,result}`, `resyncs_total{reason}`, `frames_dropped_total{reason}`, `bus_gaps_total`;
- `hook_calls_total{hook,result}`, `snapshot_duration_ms`;
- `published_total{channel,result}`, `revokes_total{channel}`.

Labels are channel names and outcomes, never key values.

## Bus

`GGChannelBus` is how socket-service instances share what is published. Its contract:
- fan-out, not a queue;
- FIFO per subject from one publisher connection;
- at most once, with loss reported through `gap()`;
- `whenLive()` confirms a subscription.

`GGChannelMemoryBus` serves one instance. A shared bus for several instances (Redis/Valkey) implements the same
interface. It must:
- use sharded pub/sub in a cluster;
- ping its subscriber connection;
- report a gap on every disconnect;
- prefix subjects per app.

The interface is public, so a service *could* publish straight to a shared bus. Prefer HTTP to the socket service:
it keeps the bus private to that service.

## Testing

```ts
import {GGChannelsTest} from "@grest-ts/channels/testkit"

const t = GGTest.startWorker({app: AppRuntime, socket: [SocketRuntime, SocketRuntime]})
const alice = new GGTestContext("alice").apis({orders: OrdersApi})

test("an order reaches subscribers on both instances", async () => {
    const a = await alice.callOn(ChannelSocket).on(t.socket[0]).subscribe(OrderListChannel, {listId: 1})
    const b = await alice.callOn(ChannelSocket).on(t.socket[1]).subscribe(OrderListChannel, {listId: 1})
    expect(a.snapshot).toEqual({orders: []})
    await alice.orders.create({listId: 1, title: "x"})
        .waitFor(a.expect.upserted.toMatchObject({title: "x"}))
        .waitFor(b.expect.upserted.toMatchObject({title: "x"}))
})

test("nothing reaches another tenant", async () => {
    const feed = await bob.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 1})
    await alice.orders.create({listId: 1, title: "x"})
    await feed.settle()
    expect(feed.received).toEqual([])
})
```

- `ctx.callOn(schema).subscribe(channel, params)` opens a real client with the context's wires. It resolves after
  the snapshot and rejects with a refusal (`NOT_FOUND`, …). `.on(t.socket[i])` picks an instance.
- A feed has `snapshot`, `snapshots`, `received`, `error`, `expect.<event>` (for `.with()`/`.waitFor()`) and
  `settle()`. Use `settle()` before asserting that nothing arrived: it waits until everything published has been
  delivered, then does a round trip on the feed's socket.
- Under GGTest every runtime's `GGChannelMemoryBus` is one bus brokered by the runner, so several socket instances
  need no Redis. `GGChannelsTest.gap()` simulates lost messages, and every subscriber should resync.
- "Did the service publish?" uses your notify contract's HTTP spy (`NotifyApi.spy.publish`). Snapshots are mocked
  like any HTTP call (`Backchannel.mock.snapshot`) or with `@mockable`.

Example: `examples/grest-test/src/channels` and `examples/grest-test/test/channels.test.ts`.
