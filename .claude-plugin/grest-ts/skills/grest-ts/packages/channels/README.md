<!-- GREST-TS-BANNER-START -->
> Part of the [grest-ts](https://github.com/grest-ts/grest-ts) framework.
> [Documentation](https://github.com/grest-ts/grest-ts#readme) | [All packages](https://github.com/grest-ts/grest-ts#package-reference)
<!-- GREST-TS-BANNER-END -->

# Channels (@grest-ts/channels)

Typed, keyed push from your services to browsers. A browser subscribes to a channel key, for example one order list
or one user's notifications. It gets the current state first, then every change, from whichever server instance holds
its socket.

- **Typed at both ends.** Events are validated where they are published and again in the browser.
- **Nothing lost between the state and the first change.** Lost messages trigger a fresh snapshot (§ Ordering).
- **Access is checked in your code**, and can be revoked on every instance.

## 1. One service: the whole app

```ts
// api (shared with the browser)
import {GGChannel, GGChannelSchema} from "@grest-ts/channels"
import {GGContractClass, IsArray, IsNumber, IsObject, IsString} from "@grest-ts/schema"

export const IsOrder = IsObject({id: IsNumber, title: IsString, version: IsNumber})

export const OrderListChannel = new GGChannel("orders.list", {
    events: new GGContractClass("OrderListEvents", {        // an ordinary contract; methods have `input` only
        upserted: {input: IsOrder},
        removed: {input: IsObject({id: IsNumber})},
    }),
    params: IsObject({listId: IsNumber}),                     // what the browser names
    key: IsObject({tenant: IsString, listId: IsNumber}),      // what publishers address
    snapshot: IsObject({orders: IsArray(IsOrder)}),           // the state a subscriber gets first (optional)
})

export const ChannelSocket = new GGChannelSchema({path: "/channels", use: [USER_TOKEN_WIRE]})
```

```ts
// server: compose()
const channels = new GGChannelServer({
    bus: new GGChannelMemoryBus(),
    principal: () => UserContext.assert(),                    // the session the socket's wires set
    channels: [
        OrderListChannel.handle<User>({
            resolve: ({listId}, user) => {
                if (!lists.canRead(user, listId)) throw new NOT_FOUND()
                return {key: {tenant: user.tenant, listId}, tags: {user: user.id}}
            },
            snapshot: async ({tenant, listId}) => ({orders: await orders.list(tenant, listId)}),
        }),
    ],
})
new GGHttp(server)
    .channels(ChannelSocket, channels)
    .http(OrdersApi, new OrdersApiImpl(orders, frames => channels.publish(frames)))

// publishing, in OrdersApiImpl: commit first, then publish
await orders.put(order)
await publish([OrderListChannel.frame({tenant, listId}, {version: {id: order.id, v: order.version}}).upserted(order)])
```

```ts
// browser
const client = ChannelSocket.createClient({url: ""})
const sub = client.subscribe(OrderListChannel, {listId}, {
    snapshot: ({orders}) => store.replaceAll(orders),
    upserted: (order) => store.upsert(order),
    removed: ({id}) => store.remove(id),
}, {onError: err => toast(err)})
```

How each piece behaves:
- **`handle()` is the channel's server side, typed:**
  - `resolve(params, principal)` checks access and returns the key. **Take whatever the session decides (tenant,
    user) from the principal, never from `params`.** Throw `NOT_FOUND` / `FORBIDDEN` to refuse.
  - `snapshot(key)` returns the state. It gets no principal: everything published to a key reaches every subscriber
    of it, so per-user views need per-user keys.
  - Params are validated before `resolve` runs. A refused or unknown channel creates no bus subscription.
- **`frame(key).event(data)`** validates and encodes where the data is produced; `publish(frames)` sends them.
- **A channel without `key`** has one audience: `Channel.frame().changed()`, `client.subscribe(Channel, handlers)`.
- **A channel without `snapshot`** is a "ping" channel. Its `snapshot()` handler fires with no data at every sync
  point (subscribe, reconnect, gap), which is where the browser refetches over HTTP. Use one for large state too.
- **Channel names** match `^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$`. `snapshot`, `resync` and `revoke` are reserved event
  names.
- **`params` defaults to `key`.** For a key that includes something the session decides, declare `params` separately,
  so the browser can't name it.

## 2. The browser client

```ts
sub.state                                             // "subscribing" | "live" | "stale" | "closed"
sub.onState(s => showStaleBanner(s === "stale"))
sub.close()

client.onConnection(state => ...)                     // "connected" | "disconnected" | "closed"
client.reconnect()                                    // e.g. after switching account: every subscription resubscribes
client.close()
```

- **One subscription on the wire** per channel + params, however many listeners. Closing one never deafens another.
  A listener that comes right back (a React remount) reuses it.
- **A listener added later** gets its own snapshot; the others carry on with no gap.
- **Reconnects** (with jittered backoff) resubscribe everything, and each subscription gets a fresh snapshot before
  any event.
- **`onError` gets permanent failures:** `NOT_FOUND`, `FORBIDDEN`, a revoke, `CHANNEL_INCOMPATIBLE` (the page is older
  or newer than the server), or the socket giving up for good. They end the subscription.
- **Versions:** with `{version: {id, v}}` on a frame, the client drops an event for `id` older than the last one it
  applied for that `id`. Two writers then can't regress an entity.
- **An event that fails validation** is dropped, and the subscription resyncs (at most every 10 s).

**Handlers must be idempotent:**
- An event published between the subscription going live and the snapshot read arrives even though the snapshot
  already contains it.
- Replace or upsert; never increment.

## 3. Several instances, or sockets in their own service

Several instances of the service that holds the sockets need a shared bus.
[`@grest-ts/channels-redis`](../channels-redis/README.md) connects them over Redis/Valkey:

```ts
// config: channelsRedis: new GGChannelRedisConfig("channels-redis")   // a resource {url, cluster?, sharded?}
const channels = new GGChannelServer({bus: AppConfig.channelsRedis.newBus(), ...})
```

`GGChannelMemoryBus` serves one instance only: a publish never reaches subscribers on another one.

When the sockets live in their own service and the data elsewhere, wire the two legs with your own internal contracts.
Make both internal only, because anyone who can call them can push to or read for every subscriber:

```ts
// socket service: knows no channel schemas, never parses an event
const channels = new GGChannelServer({
    bus,
    resolve: (channel, params) => backchannel.resolve({channel, params, user: UserContext.assert()}),
    snapshot: async (channel, key) => (await backchannel.snapshot({channel, key})).snapshot,
})
new GGHttp(server)
    .channels(ChannelSocket, channels)
    .http(NotifyApi, {publish: async ({frames}) => channels.publish(frames)})   // NotifyApi: use [GGInternalOnly, a secret wire]

// the service that owns the data: the same handle() bindings, behind a router
const router = new GGChannelRouter<User>([OrderListChannel.handle({...}), ...])
new GGHttp(server).http(BackchannelApi, {
    resolve: ({channel, params, user}) => router.resolve(channel, params, user),
    snapshot: async ({channel, key}) => ({snapshot: await router.snapshot(channel, key)}),
})
await notify.publish({frames: [OrderListChannel.frame(key).upserted(order)]})
```

`IsChannelFrame`, `IsChannelKey` and `IsChannelSnapshot` are the schemas for those contracts. `examples/grest-test`
has the complete setup: `src/channels`, `src/api/ChannelsExampleApi.ts`.

The socket service checks the frame envelope and that each event is one JSON object. Event data is checked where
it is published and in the browser.

## 4. Publishing that fails, and revoking access

- **Unknown outcome.** A publish that failed or timed out may or may not have happened. Don't retry it blindly: two
  copies can arrive out of order. Send `Channel.frame(key).resync()` instead, and every subscriber of the key gets a
  fresh snapshot.
- **One key in order.** Send a key's frames one after another (each after the previous was accepted) or in one
  `publish` call.
- **Failed batches.** `publish` checks every frame before sending any. It stops at the first bus failure, and its
  `SERVER_ERROR` says how many frames were accepted.
- **Revoking.** `Channel.frame(key).revoke({user})` ends that key's subscriptions whose `resolve` tags match, on every
  instance, ordered after the events published before it. Subscribers get `FORBIDDEN`. A subscribe whose `resolve`
  is still running when the revoke arrives is refused too.
- **When access is checked.** `resolve` runs at subscribe, after every reconnect, and on every resync the client asks
  for. To bound a connection's life, close it when the token expires:
  `onConnection: conn => conn.closeAt(token.exp * 1000)`.
- **Must-deliver updates.** Channels are a dual write: commit, then publish. A crash between the two loses that event
  until the key's next resync. Updates that must arrive publish from a durable `@grest-ts/events` subscriber (an
  outbox).
- **Strongly consistent snapshots.** Read the snapshot strongly consistent with what publishers commit: no replica,
  cache, or eventually consistent read. Otherwise a change can fall between the snapshot and the first event. State
  that can only be read eventually consistent (a secondary index) belongs in a ping channel.

## Ordering: why nothing is lost

On subscribe, the socket server:
1. subscribes the key on the bus and waits until it is live;
2. starts queueing the key's events for the subscriber;
3. reads the snapshot.

Then it sends the snapshot, then the queue. Any change committed after the read is published after the
subscription was live, so it is queued or delivered.
- A bus gap, an overflowing queue, or a resync request during the read throws that read away and reads again.
- One read serves every subscriber that started waiting before it was requested.

## Failures and limits

| What happens | What the server does |
|---|---|
| The bus subscription doesn't go live in `liveTimeoutMs` (10 s) | the subscription is told to retry; the client retries with backoff |
| A resolve/snapshot hook doesn't answer in `hookTimeoutMs` (30 s) | same: a transient failure the client retries |
| A bus gap (lost messages) | every subscriber of the key resyncs, spread over `resyncSpreadMs` (5 s) |
| Send buffer above `highWaterBytes` (4 MiB) | stop sending events to that connection. Below `lowWaterBytes` (1 MiB), resync its subscriptions one by one. Still slow after `slowCloseMs` (30 s): close it |
| Queue during a snapshot above `maxQueuedBytes` (1 MiB) | read again (3 tries), then tell the client to retry |
| More than `maxSubscriptionsPerConnection` (256) / `maxPendingPerConnection` (32) | refuse with `SERVER_ERROR` |
| resolve/snapshot calls | at most `hookConcurrency` (64) at once; the queue is capped (`hookQueueSize`) with a deadline (`hookQueueTimeoutMs`) |

**Options:**
- **`subjectPrefix`:** default `gg-channels`. Apps sharing a bus need distinct ones.
- **`teardownSpreadMs`:** on shutdown, close sockets spread over this window so clients don't all reconnect at once.
  Default 0; set a few seconds in production.
- **`limits`:** the table above.

**Metrics (`/channels/`):**
- `subscriptions_active`, `subjects_active`;
- `subscribe_total{channel,result}`, `resyncs_total{reason}`, `frames_dropped_total{reason}`, `bus_gaps_total`;
- `hook_calls_total{hook,result}`, `snapshot_duration_ms`;
- `published_total{channel,result}`, `revokes_total{channel}`.

Labels are channel names and outcomes, never key values. A failed push on any typed socket is counted in
`GGWebSocketMetrics.pushFailures`.

The channel protocol is the framework's own. Its socket methods need no `permission` and don't switch on a server's
permission strict mode: access is `resolve`'s job.

## Bus

`GGChannelBus` is how instances of the socket service share what is published:
- fan-out, not a queue;
- FIFO per subject from one publisher connection;
- at most once, with loss reported through `gap()`;
- `whenLive()` confirms a subscription.

`GGChannelMemoryBus` serves one instance; `@grest-ts/channels-redis` serves many.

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

- **Subscribing like a browser:** `ctx.callOn(schema).subscribe(channel, params)` opens a real client with the
  context's wires. It resolves after the snapshot and rejects with a refusal; `.on(t.socket[i])` picks an instance.
- **A feed has:**
  - `snapshot`, `snapshots`, `received`, `error`;
  - `expect.<event>`, for `.with()` / `.waitFor()`;
  - `reconnect()`, which drops the socket like a network blip;
  - `settle()`: it waits until everything published (and awaited) has been delivered, then does a round trip on the
    feed's socket. Use it before asserting that nothing arrived.

  Feeds are closed after each test.
- **`GGChannelsTest.publish(frames)`** publishes from the test through a channel server of the test;
  **`GGChannelsTest.gap()`** simulates lost messages.
- **The shared memory bus:** under GGTest, every runtime's `GGChannelMemoryBus` is one bus brokered by the runner, so
  several socket instances need no Redis in tests. Production does: see § 3.
- **Asserting what the service published, and mocking:** use your notify contract's HTTP spy
  (`NotifyApi.spy.publish`). Snapshots are mocked like any HTTP call (`BackchannelApi.mock.snapshot`) or with
  `@mockable`.
