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
    snapshotVersions: ({orders}) => orders.map(o => ({id: o.id, v: o.version})),  // see Versions below (optional)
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
    .http(OrdersApi, new OrdersApiImpl(orders, channels))      // OrdersApiImpl takes a GGChannelPublisher

// publishing, in OrdersApiImpl: commit first, then publish (a failed publish asks the key to resync, see § 4)
await orders.put(order)
await this.channels.publish([OrderListChannel.frame({tenant, listId}, {version: {id: order.id, v: order.version}}).upserted(order)]).orResync()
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
  - `watch(key)` (optional) runs when a key gets its first subscriber on this socket-server instance, e.g. to start a
    producer that only runs while someone listens; the function it returns runs when the last subscriber there
    leaves. Per instance and best effort: errors are logged, and a process that dies never calls the stop function.
    With the socket server in its own service, the remote config takes `watch(channel, key)`; it runs there, on the
    socket service. Forwarding it to the service that owns the data would need start/stop leases across processes,
    so periodic work there (a health probe) belongs in a `GGJob`.
- **Handlers added later:** `channels.handle(OrderNotesChannel.handle({...}))` adds them after construction, e.g.
  from modules that compose after the server is built; `channels` may then be left out of the config. Until a channel
  is handled, a subscribe to it is `NOT_FOUND`, as for an unknown one, which ends the subscription: handle every
  channel before the server takes connections. A channel handled twice throws.
- **`frame(key).event(data)`** validates and encodes where the data is produced; `publish(frames)` sends them.
  Publishing code depends on `GGChannelPublisher`: the `GGChannelServer`, or a `GGChannelRemotePublisher` when the
  sockets run in another service (§ 3).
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
sub.resync()                                          // a fresh snapshot now, for every listener of the subscription
sub.close()
client.subscribe(OrderListChannel, {listId}, handlers, {resyncEveryMs: 5 * 60_000})  // bound staleness: resync on a timer

client.onConnection(state => ...)                     // "connected" | "disconnected" | "idle" | "closed"
client.reconnect()                                    // e.g. after switching account: every subscription resubscribes
client.close()
```

- **One subscription on the wire** per channel + params, however many listeners. Closing one never deafens another.
  A listener that comes right back (a React remount) reuses it.
- **A listener added later** gets its own snapshot; the others carry on with no gap.
- **Reconnects** (with jittered backoff) resubscribe everything, and each subscription gets a fresh snapshot before
  any event.
- **`onError` gets permanent failures:** `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_ERROR` (params the server no longer
  accepts), a revoke, `CHANNEL_INCOMPATIBLE` (the page is older or newer than the server: a snapshot it can't parse,
  or a channel the server doesn't have, e.g. one renamed in a deploy), or the socket giving up for
  good (with the handshake's error, e.g. `NOT_AUTHORIZED`). They end the subscription. After the socket gave up, the
  next `subscribe` opens a new one.
- **`onSubscriptionEnded(channel, error)`** in the client's config hears every such end once per channel + params,
  before the listeners' `onError`: one place to tell the user the page is out of date, whichever view subscribed.
- **Expiring credentials:** pass `beforeConnect` (it runs before every connect) and
  `reconnect: {onCredentialsRejected}`. When a handshake is refused with `NOT_AUTHORIZED`, the client calls it:
  refresh what `beforeConnect` returns, then resolve `true` to retry under the normal backoff. `false`, a throw, or
  the next attempt refused again gives up for good, so every subscription ends with `NOT_AUTHORIZED` and
  `onConnection` gets `"closed"`: send the user to sign in there. Without it, `NOT_AUTHORIZED` is final.

  ```ts
  const client = ChannelSocket.createClient({
      beforeConnect: async () => ({url: "", middlewares: [bearer(await session.accessToken())]}),
      reconnect: {onCredentialsRejected: () => session.refresh().then(() => true)},   // a failed refresh throws
  })
  client.onConnection(state => { if (state === "closed") goToSignIn() })
  ```
- **`closeWhenIdleMs`** closes the socket once no subscription has been open for that long (`onConnection` gets
  `"idle"`); the next `subscribe` reopens it. For a client per tenant or workspace that may sit unused.
- **Versions:** with `{version: {id, v}}` on a frame, the client drops an event for `id` older than the newest version
  it has seen for that `id`. With `snapshotVersions` on the channel, the snapshot's versions count too, so an event
  older than the snapshot is dropped as well. Two writers then can't regress an entity.
- **An event that fails validation** is dropped, and the subscription resyncs (at most every 10 s). An event name the
  page doesn't know (a newer server) is ignored.

**Handlers must be idempotent:**
- An event published between the subscription going live and the snapshot read arrives even though the snapshot
  already contains it.
- Replace or upsert; never increment.

### Shared state: `GGChannelState`

`GGChannelState` folds a channel into state that its watchers share: every watcher of the same client and params gets
one subscription and one state. It runs in the browser and on a server (a service that watches another's channels).

```ts
const orders = new GGChannelState(OrderListChannel, {
    initial: [] as Order[],
    on: {
        snapshot: (_, {orders}) => orders,
        upserted: (prev, order) => [...prev.filter(o => o.id !== order.id), order],
        removed: (prev, {id}) => prev.filter(o => o.id !== id),
    },
    keepAliveMs: 30_000,        // keep subscribed this long after the last watcher left (default 0)
    keepLastStateMs: 600_000,   // show the last state again on return, until a new snapshot (default 0)
})

const stop = orders.watch(client, () => render(orders.get(client, {listId})), {listId})
orders.status(client, {listId})                 // the subscription's state ("live", "stale", ...); undefined unwatched
orders.update(client, prev => prev.filter(o => !o.archived), {listId})   // a local change; the next snapshot wins
orders.clear()                                  // e.g. on sign-out: drop kept states, close kept-alive subscriptions
```

In React, `useChannelState` from `@grest-ts/channels/react` reads it, subscribed while the component is mounted:

```tsx
function OrderList({listId}: {listId: number}) {
    const list = useChannelState(orders, client, {listId})   // `undefined` for the client: unsubscribed, `initial`
    ...
}
```

- **Reducers return the next state** from the previous one and the event; returning the same reference notifies no one.
- **Watchers are called on every change** of the state or of the subscription's `status`. One that throws is logged;
  the others are still called.
- **The subscription and its timers run in a context of their own**, not the first watcher's: on a server they outlive
  the request that started them.
- **A subscription that ended for good** (refused, the socket gave up) is subscribed again by the next watcher.
- **Keep `keepLastStateMs` for state that is still true while stale** (a catalog), never for live readings.

## 3. Several instances, or sockets in their own service

Several instances of the service that holds the sockets need a shared bus.
[`@grest-ts/channels-redis`](../channels-redis/README.md) connects them over Redis/Valkey:

```ts
// config: channelsRedis: new GGChannelRedisConfig("channels-redis")   // a resource {url, cluster?, sharded?}
const channels = new GGChannelServer({bus: AppConfig.channelsRedis.newBus(), ...})
```

`GGChannelMemoryBus` serves one instance only: a publish never reaches subscribers on another one. To configure Redis
only where you scale out, use `new GGChannelRedisConfig("channels-redis", {optional: true})`: `newBus()` is Redis when
the resource is set and the memory bus when it isn't (development, a single instance).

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
const publisher = new GGChannelRemotePublisher(frames => notify.publish({frames}))   // what OrdersApiImpl gets
await publisher.publish([OrderListChannel.frame(key).upserted(order)]).orResync()
```

`IsChannelFrame`, `IsChannelKey` and `IsChannelSnapshot` are the schemas for those contracts. List
`CHANNEL_INCOMPATIBLE` in the errors of `resolve` and `snapshot`: unlisted, a channel the data service doesn't have
reaches the browser as a `SERVER_ERROR`, which it retries instead of ending. `examples/grest-test` has the complete
setup: `src/channels`, `src/api/ChannelsExampleApi.ts`.

The socket service checks the frame envelope and that each event is one JSON object. Event data is checked where
it is published and in the browser.

## 4. Publishing that fails, and revoking access

- **Unknown outcome.** A publish that failed or timed out may or may not have happened. Don't retry it blindly: two
  copies can arrive out of order. Send `Channel.frame(key).resync()` instead, and every subscriber of the key gets a
  fresh snapshot. `publish(frames).orResync()` does that, and never fails the operation that committed the
  change. It throws at the call for a batch with a revoke: a resync doesn't end a subscription.
- **When it runs.** `publish(frames)` is sent at once, like any client call; awaiting it (or `.orResync()`) only
  waits. In tests it is the other way round: a test action (`ctx.api.x()`, `t.socket.channels.publish()`,
  `feed.reconnect()`) runs when awaited.
- **One key in order.** Send a key's frames one after another (each after the previous was accepted) or in one
  `publish` call.
- **Failed batches.** `publish` checks every frame before sending any. It stops at the first bus failure, and its
  `SERVER_ERROR` says how many frames were accepted.
- **Revoking.** `await channels.publish([Channel.frame(key).revoke({user})])` ends that key's subscriptions whose
  `resolve` tags match, on every instance, ordered after the events published before it. Subscribers get `FORBIDDEN`.
  A subscribe or resync whose `resolve` is still running when the revoke arrives retries, so `resolve` decides again.
  Await it and handle its failure (no `.orResync()`): a revoke that didn't go out leaves access in place.
- **Errors from your hooks.** `NOT_FOUND`, `FORBIDDEN`, `NOT_AUTHORIZED` and `VALIDATION_ERROR` from `resolve` or
  `snapshot` end the subscription; anything else is retried. A check that failed (a third party down) is not a "no":
  throw `SERVER_ERROR` for it.
- **When access is checked.** `resolve` runs at subscribe, after every reconnect, and on every resync the client asks
  for. To bound a connection's life, close it when the token expires:
  `onConnection: conn => conn.closeAt(token.exp * 1000)`.
- **Must-deliver updates.** Channels are a dual write: commit, then publish. A crash between the two loses that event
  until the key's next resync. Updates that must arrive publish from a durable `@grest-ts/events` subscriber (an
  outbox).
- **Strongly consistent snapshots.** Read the snapshot strongly consistent with what publishers commit: no replica,
  cache, or eventually consistent read. Otherwise a change can fall between the snapshot and the first event. State
  that can only be read eventually consistent (a secondary index) belongs in a ping channel.

## Events from another module: `extend()`

A module (a plugin) adds its own typed events to a channel it doesn't own:

```ts
export const OrderNotesChannel = OrderListChannel.extend("notes", {
    events: new GGContractClass("OrderNoteEvents", {noted: {input: IsObject({text: IsString})}}),
})

await channels.publish([OrderNotesChannel.frame({tenant, listId}).noted({text})]).orResync()
client.subscribe(OrderNotesChannel, {listId}, {snapshot: () => refetchNotes(), noted: n => addNote(n)})
```

- It shares the channel's key, params, `resolve` and wire subscription: no handler of its own, and no extra
  subscription per key.
- Its `snapshot` handler fires without data whenever the subscription (re)synced: refetch there what may be stale. A
  listener that joins a live subscription is synced on the spot, with no request to the server; so is a later
  listener of any channel without a snapshot.
- The channel's listeners never see its events, nor it theirs. Extension names must be unique per channel.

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
| A gap on the revoke subject (revokes may be lost) | every subscription stops and is told to resync; only the client's resync, which re-runs `resolve`, makes it live again |
| Send buffer above `highWaterBytes` (4 MiB) | stop sending events to that connection. Below `lowWaterBytes` (1 MiB), resync its subscriptions one by one. Still slow after `slowCloseMs` (30 s): close it |
| Queue during a snapshot above `maxQueuedBytes` (1 MiB) | read again (3 tries), then tell the client to retry |
| More than `maxSubscriptionsPerConnection` (256) / `maxPendingPerConnection` (32) | refuse with `SERVER_ERROR` |
| resolve/snapshot calls | at most `hookConcurrency` (64) at once; the queue is capped (`hookQueueSize`) with a deadline (`hookQueueTimeoutMs`) |

**Options:**
- **`subjectPrefix`:** default `gg-channels`. Apps sharing a bus need distinct ones.
- **`teardownSpreadMs`:** on shutdown, close sockets spread over this window so clients don't all reconnect at once.
  Default 0; set a few seconds in production.
- **`limits`:** the table above. An object, or a `GGSetting` with `IsGGChannelServerLimits` (every field optional)
  to change them without a deploy: the server reads it on first use and follows its changes. The schema refuses
  `highWaterBytes` below a full snapshot plus `maxQueuedBytes`.
- **A channel's own size caps:** an encoded event is capped at `MAX_MESSAGE_CHARS` (256 KiB) and a snapshot at
  `MAX_SNAPSHOT_CHARS` (1 MiB). `new GGChannel(name, {..., limits: {maxMessageChars, maxSnapshotChars}})` raises them for
  that channel and its extensions. A server handling it sizes itself to fit: that channel's queue holds at least one
  of its events, and `highWaterBytes` rises to the largest snapshot plus a full queue. `IsChannelFrame` / `IsChannelSnapshot` keep the
  default caps, so such a channel can't travel through a socket service in another process (§ 3). Prefer a ping
  channel plus a paged HTTP fetch for state that grows.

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
- **Asserting a refusal:** `await ctx.callOn(schema).subscribe(channel, params).toBeError(NOT_FOUND)`, as on any
  test action, with `.withContext({displayMessage: ...})` to check the error's context. A subscribe that succeeds
  fails the test.
- **Mocks around a subscribe:** it is a test action, so `.with(mockOf(GitHubApi).canRead.andReturn(true))` or
  `.with(BackchannelApi.mock.resolve.andReturn(...))` answers its `resolve` and `snapshot`. Those mocks stay until the
  feed closes, so they answer its later resyncs and resubscribes too. A mock expects one call by default: add
  `.atLeastOnce()` when the test resyncs, reconnects or gaps the feed, or the second call fails.
- **The socket service alone:** with only the socket runtime started (no service behind its backchannel), mock the
  backchannel and the subscribe succeeds, for its resubscribes too:
  ```ts
  const feed = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 1}).with(
      BackchannelApi.mock.resolve.andReturn({key, tags: {user: "alice"}}).atLeastOnce(),
      BackchannelApi.mock.snapshot.andReturn({snapshot: OrderListChannel.snapshotOf({orders: []})}).atLeastOnce(),
  )
  ```
- **A feed has:**
  - `snapshot`, `snapshots`, `error`;
  - `received`: every event, typed by name (`if (e.event === "upserted") e.data.title`);
  - `connections`: the socket's states in order, `"connected"`, `"disconnected"`, `"closed"`;
  - `expect.<event>` and `expect.snapshot` (a resync, a reconnect, the server closing the socket), for `.with()` /
    `.waitFor()` / `GGTest.waitFor()`;
  - `reconnect()`: a test action that drops the socket like a network blip:
    `await feed.reconnect().waitFor(feed.expect.snapshot.toEqual({orders: []}))`;
  - `settle()`: it waits until everything published (and awaited) has been delivered, then does a round trip on the
    feed's socket.

  A test's feeds are closed after it; feeds opened in `beforeAll` live until the suite ends.
- **Waiting for an event or a snapshot:** an expectation skips what doesn't match and is met once `.times(n)`
  (default 1) matched; later matches are ignored, and `.times(0)` fails on any. If it times out, the error says how
  many matched and lists what was skipped. After a test action:
  `.waitFor(feed.expect.upserted.toMatchObject({title: "x"}))`. For an event nothing in the test caused (a file
  watcher, a timer), register before the cause: `const seen = GGTest.waitFor(feed.expect.changed.toMatchObject({...}))`,
  then `await seen`. To assert exactly these events, in this order, or that nothing arrived: `await feed.settle()`,
  then `expect(feed.received).toEqual([...])`.
- **Token refresh:** each handshake reads the test context's wires again, so `ctx.set(TOKEN, fresh)` applies at the
  next reconnect. A server closing the socket at expiry shows as `"disconnected"` in `feed.connections`; wait for the
  resubscribe with `const back = GGTest.waitFor(feed.expect.snapshot)` before moving the clock, then `await back`.
- **`t.socket.channels.publish(frames)`** publishes from the test through a channel server of the selected runtimes
  (`t.socket[1].channels...` for one instance). **`t.socket.channels.gap()`** simulates lost messages there: on every
  subscription, one channel's (`gap(OrderListChannel)`) or one key's (`gap(OrderListChannel, {tenant, listId})`); it
  fails if it reached none. Both are test actions: `await t.socket.channels.gap().waitFor(feed.expect.snapshot)`.
- **The shared memory bus:** under GGTest, every runtime's `GGChannelMemoryBus` is one bus brokered by the runner, so
  several socket instances need no Redis in tests. Production does: see § 3.
- **Asserting what the service published, and mocking:** use your notify contract's HTTP spy
  (`NotifyApi.spy.publish`). Snapshots are mocked like any HTTP call (`BackchannelApi.mock.snapshot`) or with
  `@mockable`.
