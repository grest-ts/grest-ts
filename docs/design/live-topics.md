# Live topics: keyed, cross-instance, typed push to browsers

Status: **design proposal**, waiting for the owner's approval. Nothing here is built. Brief:
`/workspace/.plans/grest-ts-live-topics-intent.md`. kratt is the reference consumer: its needs must be expressible,
but nothing kratt-specific is in the API.

## 0. Summary

A **topic** is a shared, browser-safe definition: a name, a key schema, an optional snapshot schema and a typed event
map. Four roles use it, and each may run in a different process:

| Role | What it does | Knows the topic's schemas? |
|---|---|---|
| **Publisher** (any process) | `live.to(Topic, key).event(data)`: validates, encodes once, publishes on the bus | yes |
| **Bus** (memory, Redis/Valkey, test) | Ephemeral fan-out of opaque strings per channel, with a "subscription is live" signal and a "gap" signal | no |
| **Source** (the process that owns the data) | Per topic: `key(params, principal)`, `authorize(key, principal)`, `snapshot(key)` | yes |
| **Gateway** (the process that holds browser sockets) | Subscribes bus channels on first join and drops them on last leave, orders snapshot before deltas, forwards opaque frames | **no**, only topic names |
| **Client** (browser or Node) | `live.subscribe(Topic, params, handlers)`: refcounted, validated with `implement`, resubscribes and resnapshots on reconnect | yes |

A source is either in the gateway's process (a plain object) or another service, reached over one generic internal
HTTP contract (`GGLiveSourceApi`). The snapshot goes only to the connection that asked, and the ordering argument
(§5) shows that no delta is lost between the bus subscription and the snapshot. A bus gap or a slow consumer triggers
a targeted resync, so clients don't need a periodic re-init.

New packages: `@grest-ts/live` and `@grest-ts/live-redis`. `GGSocketBroadcast` is superseded and deleted (Q1).

## 1. Requirements → where they are met

| # | Requirement | Section |
|---|---|---|
| 1 | Shared, browser-safe topic definition, validated at publish and on the client | §2.1 |
| 2 | Publish from any process, without a socket and without knowing which instance holds the subscriber | §2.2 |
| 3 | Gateway serves any topic without importing event schemas | §2.4, §4 |
| 4 | Keys chosen by the app: from the session, or named by the client and authorized (possibly async, remotely). No unbounded channels | §2.3, §6.3 |
| 5 | Snapshot on subscribe and reconnect, ordered, targeted to the asking connection | §5 |
| 6 | Client: typed, refcounted, listener-add gets state, resubscribe and resnapshot with jitter | §2.5 |
| 7 | Bus abstraction: memory and Redis/Valkey; fan-out, ephemeral, "live" confirmation | §3 |
| 8 | Failed pushes logged and counted; bounded slow consumers | §6, §7 |
| 9 | Static `permission` on a topic plus dynamic hook | §2.1, §2.3 |
| 10 | Testkit: publish in a test, assert what a client receives, in-memory bus | §8 |

## 2. API

The example app is a generic one: a tenant has order lists; a user has their own notifications. Principal =
`{tenantId, userId}`, read from the session by the gateway.

### 2.1 Topic definition (shared `api` package, browser-safe)

```ts
// api/src/live/topics.ts
import {GGLiveTopic} from "@grest-ts/live"
import {IsArray, IsObject, IsUint} from "@grest-ts/schema"

export const OrderListTopic = GGLiveTopic.define("orders.list", {
    // What the client names. Defaults to `key` when omitted.
    params: IsObject({listId: IsListId}),
    // What publishers address. The canonical channel is derived from it.
    key: IsObject({tenantId: IsTenantId, listId: IsListId}),
    // Optional. A topic without it is a "ping" topic, see below.
    snapshot: IsObject({orders: IsArray(IsOrder)}),
    events: {
        upserted: {input: IsOrder},
        removed:  {input: IsObject({orderId: IsOrderId})},
    },
    // Optional static permission, checked against the connection's scopes at subscribe time.
    permission: "orders:read",
})

// Key comes only from the session: the client names nothing.
export const MyNotificationsTopic = GGLiveTopic.define("notifications.mine", {
    params: IsObject({}),
    key: IsObject({userId: IsUserId}),
    snapshot: IsObject({unread: IsArray(IsNotification)}),
    events: {added: {input: IsNotification}, read: {input: IsObject({id: IsNotificationId})}},
})

// A ping topic: no snapshot. The client's `snapshot()` handler fires with no data at every sync point
// (subscribe, reconnect, gap), which is where it refetches over HTTP.
export const MyApprovalsTopic = GGLiveTopic.define("approvals.mine", {
    params: IsObject({}),
    key: IsObject({userId: IsUserId}),
    events: {changed: {}},
})
```

Rules:
- `name` matches `^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$`. `snapshot` is a reserved event name.
- `events` is a method map like `GGContractClass` (`input` only, no `success`, no `errors`, no per-event
  `permission`). Internally it *is* a `GGContractClass`, so the client validates through `implement`.
- `key` omitted means a single-audience topic: the key is the constant `""`. This replaces `GGSocketBroadcast`.
- `permission` must be serializable (strings, `GG_NO_PERMISSIONS`, `GG_ANY_PERMISSION`, `allOf`/`anyOf` of those),
  because a remote source hands it to the gateway (§2.4). A `GGRequirement` is rejected at `define`; dynamic checks
  go in `authorize`.
- Canonical key: the key after schema validation, serialized as JSON with sorted object keys. The publisher and the
  source both compute it from the same definition, so they always agree. The gateway treats it as an opaque string.
  The channel is `<busPrefix><topicName>:<canonicalKey>`, at most 512 bytes; longer keys are rejected at
  publish/resolve.
- Version skew: event schemas evolve additively (`docs/API_EVOLUTION.md`). A browser with an old bundle drops a frame
  it can't validate, and logs it.

### 2.2 Publisher (any process)

```ts
// compose()
const bus = AppConfig.live.newBus()               // GGLiveRedisBus, or new GGLiveMemoryBus() for one process
const live = new GGLivePublisher(bus)
const orders = new OrderService(db, live)

// OrderService
await this.db.orders.put(order)                   // write first...
void this.live.to(OrderListTopic, {tenantId, listId}).upserted(order)   // ...then publish
```

- `to(topic, key)` validates the key. `.<event>(data)` validates `data` with the event's `input` schema, encodes the
  bus message once (`{"m":"upserted","d":{…}}`) and publishes it.
- A validation failure is a programming error: it throws synchronously, so the request fails in tests.
- A transport failure never rejects: it is logged (`GGLog.warn`, with topic and event, never the key's values) and
  counted (`live_published_total{topic,result="error"}`). The returned promise resolves when the bus accepted or
  refused the message. Awaiting it only orders the code; it can't fail the caller (Q4).
- **Publish after the state write is committed.** The ordering proof (§5) depends on it.
- No subscriber anywhere means the message is dropped by the bus, at the cost of one `PUBLISH`.

### 2.3 Source (the process that owns the data and the authority)

```ts
// The principal schema is shared by the gateway and the source.
export const IsLivePrincipal = IsObject({tenantId: IsTenantId, userId: IsUserId})

const source = new GGLiveSource(IsLivePrincipal)
    .topic(OrderListTopic, {
        key: ({listId}, p) => ({tenantId: p.tenantId, listId}),
        authorize: (key, p) => lists.canRead(p.userId, key.listId),   // async is fine
        snapshot: async ({listId}) => ({orders: await orders.list(listId)}),
    })
    .topic(MyNotificationsTopic, {
        key: (_params, p) => ({userId: p.userId}),
        snapshot: async ({userId}) => ({unread: await notifications.unread(userId)}),
    })
    .topic(MyApprovalsTopic, {key: (_p, p) => ({userId: p.userId})})
```

- `key(params, principal)` maps what the client asked for to the canonical key. It defaults to identity, which is
  only valid when `params` and `key` are the same schema. Whatever the session must decide (tenant, user) comes from
  the principal, never from `params`.
- `authorize(key, principal)` is **required whenever `params` is non-empty**, because the client then chooses part of
  the key. `.topic()` throws at compose time if it's missing. Returning `false` answers `NOT_FOUND`, which doesn't
  reveal that the key exists. Throwing `FORBIDDEN` is also allowed. A thrown non-`ERROR` refuses (fail closed) and is
  logged. A public topic writes `authorize: () => true`.
- `snapshot(key)` is required iff the topic has a `snapshot` schema. It gets **only the key, no principal**: everything
  published to a key reaches every subscriber of that key, so its state must not depend on who is asking. Per-user
  views need per-user keys. This rule also lets a gateway reuse one snapshot read for several connections (§5.4).
- Registration can come from several modules during compose (a plugin registry, for example). A duplicate topic
  name throws.

### 2.4 Gateway (the process that holds the sockets)

The live socket is its own schema with a framework-owned contract. The app chooses only path and wires:

```ts
// api/src/live/LiveSocket.ts (shared, browser-safe)
export const LiveSocket = new GGLiveSchema({path: "/live", use: [USER_TOKEN_WIRE]})
// or, to share one physical socket with the app's duplex extensions (bound in the same process):
export const LiveSocket = new GGLiveSchema({group: AppSocket})     // AppSocket: GGWebSocketExtendableSchema
```

**In-process** (one service owns data and sockets):
```ts
new GGHttp(server).live(LiveSocket, {
    bus,
    source,                                                     // the GGLiveSource above
    principal: () => ({tenantId: TenantContext.assert().id, userId: UserContext.assert().id}),
})
```

**Standalone gateway** (sockets in their own process, data elsewhere). The source service serves one generic
internal contract, and the gateway calls it:
```ts
// internal-api/src/LiveSourceApi.ts (shared between gateway and source service)
export const LiveSourceApi = GGLiveSourceApi.define({
    principal: IsLivePrincipal,
    pathPrefix: "internal/live",
    use: [GGInternalOnly, INTERNAL_SECRET_WIRE],
})

// source service compose()
new GGHttp(server).http(LiveSourceApi, source)

// gateway compose(): no topic definitions are imported
new GGHttp(server).live(LiveSocket, {
    bus: GatewayConfig.live.newBus(),
    source: LiveSourceApi.createClient(),
    principal: () => ({tenantId: TenantContext.assert().id, userId: UserContext.assert().id}),
    onConnection: (conn) => { /* e.g. conn.closeAt(tokenExpiry) */ },
})
```

`GGLiveSourceApi` has two methods. They carry only strings and the principal, so the gateway needs no topic schemas:

| Method | Input | Success | Errors |
|---|---|---|---|
| `resolve` | `{topic, params: unknown, principal: P}` | `{key: string, permission?: GGPermission, snapshot: boolean}` | `NOT_FOUND` (unknown topic, or refused), `FORBIDDEN`, `VALIDATION_ERROR`, `SERVER_ERROR` |
| `snapshot` | `{topic, key: string}` | `{data?: string}` (JSON, encoded and validated by the source) | `NOT_FOUND`, `VALIDATION_ERROR`, `SERVER_ERROR` |

Both a local `GGLiveSource` and the HTTP client satisfy the same `GGLiveSourceLike` interface, so moving a topic from
in-process to standalone changes only compose. Several services may own topics: `source` also accepts a prefix map,
`{"orders.": ordersSourceClient, "notifications.": notificationsSourceClient}`, routed by topic name.

The gateway checks a returned `permission` against the connection's scopes with the socket schema's wires
(`GGHttpPermissionsChecker.assertGrants`, as `.ws()` does per method). So a static permission is enforced where the
scopes are known, even though the topic is defined elsewhere.

`onConnection(conn)` gets `{close(), closeAt(epochMs)}` for app connection policy, such as kratt's
close-at-token-expiry. It is the only per-connection hook.

### 2.5 Client (browser or Node)

```ts
const live = LiveSocket.createClient({url: ""})     // GGLiveClient; same options as GGWebSocketSchema clients
                                                    // (reconnect, beforeConnect, shouldRetry, ...); lazy connect

const sub = live.subscribe(OrderListTopic, {listId}, {
    snapshot: ({orders}) => store.replaceAll(orders),
    upserted: (order) => store.upsert(order),
    removed:  ({orderId}) => store.remove(orderId),
}, {
    onError: (err) => toast(err),     // permanent refusal: NOT_FOUND / FORBIDDEN / NOT_AUTHORIZED
})
sub.close()

// Empty params can be left out.
live.subscribe(MyApprovalsTopic, {snapshot: () => reloadApprovals(), changed: () => reloadApprovals()})
```

Behaviour:
- **One wire subscription per `(topic, stable JSON of params)`**, however many listeners. The last `close()` sends
  `unsubscribe`. Closing one listener never deafens another.
- **A listener added to an existing wire subscription gets the state**: the client sends `resync`, and the new
  snapshot goes to every listener of that wire subscription on this connection (Q3). Snapshots replace state, so
  existing listeners seeing it again is harmless.
- **Reconnect**: every wire subscription is sent again on the new connection, then each gets a snapshot. The socket
  client's reconnect already has exponential backoff with jitter (`reconnectConnector.ts:327`).
- **Transient failures** (`SERVER_ERROR`, timeout, a failed snapshot) retry with jittered backoff (1 s → 30 s) until the
  listener closes. **Permanent ones** (`NOT_FOUND`, `FORBIDDEN`, `NOT_AUTHORIZED`, `VALIDATION_ERROR`) call
  `onError` once and stop.
- Handlers are validated through `topic.events.implement(handlers)` (partial handlers allowed). An invalid frame is
  logged and dropped. Frames are dispatched in arrival order.
- Handlers must be **idempotent and order-tolerant** (§5.3): replace or upsert, never increment; carry a version when
  several processes write the same entity.

No React hook here. `react-kit` can wrap `subscribe` in a `useLive(topic, params, handlers)` later.

## 3. The bus contract

```ts
export interface GGLiveBus {
    /** Fan out to every current subscription of `channel` in every process. Ephemeral: no subscriber means it's gone.
     *  Resolves once the bus accepted it (not delivered); rejects if it couldn't. */
    publish(channel: string, message: string): Promise<void>

    /** One per channel per process is enough: the gateway refcounts above this. */
    subscribe(channel: string, handlers: {
        message(message: string): void
        /** Messages for this channel may have been lost (connection dropped, server-side unsubscribe, slot migration,
         *  output buffer killed). The bus resubscribes by itself; `whenLive()` then confirms the new subscription. */
        gap(): void
    }): GGLiveBusSubscription
}

export interface GGLiveBusSubscription {
    /** Resolves once every publish the bus accepts from now on reaches `message`, until the next `gap`.
     *  Rejects after `liveTimeoutMs` (default 5 s) if that can't be confirmed. */
    whenLive(): Promise<void>
    close(): void
}
```

Semantics, written into the interface docs:
- **Fan-out, not queue.** Every subscription gets every message. Nothing is stored, acknowledged or retried.
- **Per-channel FIFO from one publisher connection.** No order between publishers.
- **At most once, with gap detection.** A lost message is either signalled by `gap()` or is a publisher-side failure,
  which the publisher logs.
- Messages are opaque strings. The bus never parses them.

Adapters:
- `GGLiveMemoryBus`: one process. `whenLive` resolves at once, and there are no gaps. Under `GGTest` it is brokered
  through the test runner, so all runtimes of a test share it (§8, Q6).
- `GGLiveRedisBus` (`@grest-ts/live-redis`): one publisher connection and one subscriber connection per process.
  Built from a `GGLiveRedisConfig` like `GGPostgresConfig` (a `GGResource` `{url, cluster, sharded?}` plus a password
  `GGSecret`).
  - `whenLive` = the `SUBSCRIBE`/`SSUBSCRIBE` reply. Subscribes are batched (≤ 1000 channels per command, for
    ElastiCache's argument cap).
  - On subscriber `close`, `gap()` for every channel. On `ready`, resubscribe everything still wanted. The settings
    kratt learned the hard way: `enableOfflineQueue: false`, `autoResubscribe: false`,
    `autoResendUnfulfilledCommands: false`, and bounded `commandTimeout`s.
  - Cluster: **sharded pub/sub** (`SPUBLISH`/`SSUBSCRIBE`, Redis/Valkey ≥ 7) by default. Classic `PUBLISH` in a
    cluster is broadcast to every node and doesn't scale. An `sunsubscribe` pushed by the server (slot migrated) is a
    gap. Q2 covers the client library and an ElastiCache Serverless check.
- Not built on `@grest-ts/events`: its queues give each subscriber queue each message once, with retries and storage.
  Live push needs every gateway to see every message for the keys it holds, with nothing kept. A per-gateway queue
  can't be subscribed per key either.

## 4. Wire protocol (live socket)

`GGLiveSchema` builds a fixed `GGDuplexContract` named `GGLive` (or `group.contract.extend("GGLive", …)`):

| Direction | Method | Payload | Notes |
|---|---|---|---|
| c→s | `subscribe` | `{id: uint, topic: string, params: unknown}` → `{key: string}` | `id` is per connection, chosen by the client. The response is sent **before** the snapshot frame. |
| c→s | `unsubscribe` | `{id}` | fire-and-forget. Cancels a pending subscribe too. |
| c→s | `resync` | `{id}` | fire-and-forget. Answered with an `s` or `x` frame. |
| s→c | `e` (event) | `{t, k, e: <bus message>}` | **One string per bus message per gateway**, sent unchanged to every member |
| s→c | `s` (snapshot) | `{i, d?}` | Only to the asking connection. `d` absent for a ping topic. |
| s→c | `x` (sync failed) | `{i, error}` | The client retries `resync` with backoff. |

The gateway builds an `e` frame by string concatenation, `'m:GGLive.e::{"t":…,"k":…,"e":' + busMessage + '}'`, once
per bus message. It never parses or validates event data. Frames go out through a new internal
`GGSocket.sendFrame(frame)` (`@grest-ts/websocket/internal`), which also reads `bufferedAmount` (§6.2). The client
routes `e` frames by `(t, k)` and `s`/`x` frames by `i`.

## 5. Ordering: snapshot, then deltas, nothing lost

### 5.1 The join sequence for connection C and key K at gateway G

1. `resolve(topic, params, principal)` → canonical K (source). Check the permission. Respond `{key: K}` to C.
2. If G has no bus subscription for K: `bus.subscribe(K)`. Either way, await `whenLive()`. Call the moment it
   resolves L.
3. Add C to K's members in state **seeding**, with an empty queue Q. Bus messages for K go to Q, not to C.
4. Request `snapshot(K)` at time R (R > L, and R is after step 3).
5. The source reads its state at some T ≥ R and returns it. G sends the `s` frame to C, then flushes Q in order, then
   marks C **live**: further messages go straight to C.

### 5.2 Why no delta is lost

Take any state change W whose delta D is published after W commits (§2.2's rule).
- If W committed before the snapshot read T, the snapshot contains W's effect. D may also arrive (via Q or live), so
  C sees it twice. That is the overlap the docs require handlers to tolerate.
- If W committed after T: D is published after W > T ≥ R > L. Since L, every publish the bus accepts reaches G
  (`whenLive` contract). C has been a member since step 3, before R, so D lands in Q or is delivered live, after the
  snapshot.

No D falls in between. The proof holds for a remote source too, because the snapshot request leaves G only after
step 3. That is why `resolve` and `snapshot` are two calls: one combined call would read state before the bus
subscription is live.

### 5.3 What handlers must tolerate (goes in the README)

- **Duplicates**: deltas published between C's join and the snapshot read are both in the snapshot and in Q.
- **Transient regressions during the flush**: Q holds every delta since the join in bus order, so after the flush the
  state equals the latest value. Replace/upsert handlers converge; increment handlers don't.
- **Cross-publisher order**: two processes publishing to one key have no global order. Give an entity a single writer,
  or carry a version/`updatedAt` that the client compares.

### 5.4 Coalescing and resync

- **Resync** = steps 3–5 again for an existing member, with no new `resolve`. It is triggered by a listener added on
  the client, a bus `gap()` (after `whenLive()` resolves again), a slow consumer recovering (§6.2), or queue overflow.
  Resync does not re-authorize (§7, revocation).
- **One snapshot read may serve several members of K on G**, provided every one of them entered *seeding* before the
  read was requested. A member whose queue starts after the request has a hole between the read and its join, so it
  waits for the next read. G batches the members that start seeding in the same tick (and all members after a gap)
  into one `snapshot(K)` call. This is the reason `snapshot` takes no principal.
- After a gap, resyncs are spread uniformly over `resyncSpreadMs` (default 5 s) so a bus blip doesn't stampede the
  source.

## 6. Failure modes

### 6.1 Table

| Failure | What happens | Who sees it |
|---|---|---|
| Bus down at subscribe | `whenLive` rejects after 5 s → `subscribe` answers `SERVER_ERROR` → client retries with backoff | client `retrying` state; `live_subscribe_total{result}` |
| Bus subscriber connection drops | `gap()` on every channel → bus resubscribes on `ready` → members of each channel resync, spread | `live_bus_gaps_total`, `live_resyncs_total{reason="gap"}` |
| Publisher can't reach the bus, or crashes between write and publish | Delta lost. Subscribers are not told. Repaired at the next resync of that key | publisher log + `live_published_total{result="error"}` |
| Source down or slow at `resolve` | `SERVER_ERROR` → client retries | `live_source_calls_total{method,result}` |
| Snapshot fails | Member's queue dropped, state *stale* (nothing delivered), `x` frame → client retries `resync` | `live_snapshot_failures_total` |
| Snapshot slow, queue grows | Queue capped at `maxQueuedFrames` (1000): drop queue, discard the in-flight read for this member, re-request | `live_resyncs_total{reason="overflow"}` |
| Slow consumer (§6.2) | Stop sending, mark stale, resync when drained, close if it doesn't drain | `live_frames_dropped_total{reason="slow_consumer"}` |
| Gateway crash | Clients reconnect (jitter) elsewhere, resubscribe, get snapshots | `connections_total` |
| Deploy | Server closes spread over `teardownSpreadMs` (§6.4) plus client jitter | — |
| Old browser bundle | Frame fails validation → logged and dropped | client log |
| Unknown topic or refused key | `NOT_FOUND`, **no bus channel created** | `live_subscribe_total{result="NOT_FOUND"}` |
| Typed `.ws()` push fails (any socket, not only live) | Logged once and counted, awaited or not | `GGWebSocketMetrics.pushFailures` |

The one gap that stays: a publish lost at the publisher (bus unreachable, crash after commit). Its subscribers stay
stale until something resyncs that key. Apps that must deliver publish from a durable `@grest-ts/events` subscriber
(outbox), which retries until the bus accepts. No periodic re-init is built in. Kratt's 5-minute heartbeat existed
for the HTTP notify hop and for undetected Valkey gaps, and both are gone.

### 6.2 Slow consumer policy (requirement 8)

Per connection, checked on every `sendFrame` through `bufferedAmount`:
- Above `highWaterBytes` (default 1 MiB): stop sending live frames to C and mark all of C's members stale. Each
  dropped frame is counted, not logged.
- While stale, poll `bufferedAmount` every 250 ms (raw timer: IO plumbing). Below `lowWaterBytes` (256 KiB): resync
  every member of C (§5.4).
- Still above high water after `slowCloseMs` (30 s): close C. The client reconnects with jitter and resubscribes.
- Snapshot frames count toward the buffer as well. A single snapshot over `maxSnapshotBytes` (default 4 MiB) is a
  source bug: `x` frame plus an error log.

### 6.3 Bounded channels and work

- A bus channel exists only for a key that `resolve` accepted and that has at least one local member. It is dropped
  on the last leave, after `lingerMs` (default 0; raise it to absorb unsubscribe/subscribe churn).
- `maxSubscriptionsPerConnection` (default 256): more answers `SERVER_ERROR` with a clear displayMessage.
  `maxPendingPerConnection` (default 32) caps subscribes in flight.
- `sourceConcurrency` (default 64 per gateway): source calls beyond it queue. This bounds the reconnect storm's load
  on the source to what the source can take.
- No per-message DB work anywhere: a delta costs one bus publish, plus on each gateway one string concatenation and
  one `ws.send` per local member.

### 6.4 Websocket package changes (benefit every socket, not only live)

- **Failed pushes**: the outgoing impl built in `startWebSocketServer` logs a failed fire-and-forget push
  (validation, closed socket) and counts it in `GGWebSocketMetrics.pushFailures{api, method, reason}`, whether the
  caller awaits it or not.
- **Teardown spread**: `GGSocketServer` closes its sockets spread over `teardownSpreadMs` instead of all at once.
  Default 0 under `GGTest`, 5 s otherwise (bounded by the runtime's teardown budget).
- `GGSocket.sendFrame(frame)` and `bufferedAmount()`, in `@grest-ts/websocket/internal` only.

## 7. Scale limits (estimates, to be checked by a benchmark in phase 2)

| Dimension | Limit | Reason |
|---|---|---|
| Connections per gateway | ~10–50k | Node `ws` memory (~10–50 KB per socket) and per-socket heartbeat |
| Subscriptions per gateway | ~10⁶ | ~200–300 B each (member entry + refcount) |
| Bus channels per gateway | = distinct keys held locally | One `SSUBSCRIBE` each. Redis handles millions per cluster |
| Fan-out | ~200–500k frames/s per core | One shared string; the cost is `ws.send` per member |
| Hot key | a key with M local members and r msg/s costs M·r sends/s per gateway | The app must coalesce at the publisher (for example one "changed" per 100 ms) |
| Redis | ~500k–1M publishes/s per shard | Sharded pub/sub scales with shards. Classic pub/sub in a cluster doesn't |
| Reconnect storm | sourceConcurrency × gateways concurrent snapshot reads | Plus client jitter and teardown spread |

**Revocation.** `authorize` runs at subscribe time: at the first subscribe and after every reconnect, but not on
resync. A subscription outlives a revoked permission until the connection closes. Apps bound this with
`onConnection(conn => conn.closeAt(tokenExpiry))` (kratt does this today), and publish to a key only what every
current subscriber may see.

Non-goals: durable history or resume-from-cursor (a stream per key costs memory per key, and new subscribers still
need a snapshot), presence, per-subscriber filtering of one key's events, client→server messages over the live
socket (use HTTP, or a duplex extension in the same group), and an HTTP publish relay for processes that can't reach
the bus (Q5).

## 8. Testkit

```ts
describe("orders live", () => {
    const t = GGTest.startWorker({app: AppRuntime, gw: [GatewayRuntime, GatewayRuntime]})
    const alice = new TestContext("alice").apis({orders: OrderApi}).beforeAll(() => alice.login(ALICE))

    test("an upsert reaches a subscriber on another gateway, after the snapshot", async () => {
        const feed = await alice.callOn(LiveSocket).on(t.gw[1]).subscribe(OrderListTopic, {listId: 1})
        expect(feed.snapshot).toEqual({orders: []})
        await alice.orders.create({listId: 1, title: "a"})
            .waitFor(feed.expect.upserted.toMatchObject({title: "a"}))
    })

    test("another tenant's list is NOT_FOUND", async () => {
        await expect(bob.callOn(LiveSocket).subscribe(OrderListTopic, {listId: 1})).rejects.toBeError(NOT_FOUND)
    })

    test("nothing reaches a different list", async () => {
        const feed = await alice.callOn(LiveSocket).subscribe(OrderListTopic, {listId: 2})
        await alice.orders.create({listId: 1, title: "a"})
        await feed.settle()
        expect(feed.received).toEqual([])
    })

    test("publish from the test", async () => {
        const feed = await alice.callOn(LiveSocket).subscribe(MyApprovalsTopic)
        await GGTest.live.publish(MyApprovalsTopic, {userId: ALICE.id}).changed()
            .waitFor(feed.expect.changed)
    })

    test("the service publishes", async () => {
        await alice.orders.create({listId: 1, title: "a"})
            .with(OrderListTopic.spy.upserted.toMatchObject({title: "a"}))
    })
})
```

- `ctx.callOn(LiveSocket).subscribe(topic, params?)` opens a real live client with the context's wires and resolves
  after the snapshot. `.on(t.gw[i])` picks a gateway instance.
- `feed.snapshot`, `feed.received` (events in order), `feed.expect.<event>` (an `IGGTestWith` for `.waitFor`, with
  the usual `toMatchObject`/`times`), and `feed.settle()`. `settle()` waits until the test bus has handed every
  published message to every gateway, then does a round trip on the feed's socket. The socket is FIFO, so every frame
  sent before the round trip has arrived. That makes "nothing arrived" assertions sound. Test bus only.
- `GGTest.live.publish(topic, key).<event>(data)` publishes through the test bus.
- `Topic.spy.<event>`: an interceptor that asserts a runtime published it during the action. It is implemented in
  `GGLivePublisher` under a test scope (reports over IPC, like `@mockable`), so it works with any bus.
- Snapshots in tests: `@mockable` on whatever the `snapshot` hook calls, or `LiveSourceApi.mock.snapshot` for a
  remote source, through the existing HTTP mocks. The ordering test: a mocked snapshot that publishes a delta before
  returning, which the subscriber must receive after the snapshot.
- The memory bus spans all runtimes of a test through a `GGTestComponent` broker in the runner (like
  `GGEventsServer`), so a two-gateway test needs no Redis. The Redis bus runs real in its own adapter tests (CI gets a
  `valkey` service).

## 9. Package layout

```
packages-libs/live/live/                     @grest-ts/live
  src/topic/GGLiveTopic.ts                   define(), canonical key, channel name           (browser)
  src/client/GGLiveClient.ts                 refcount, routing, resync/backoff               (browser)
  src/schema/GGLiveSchema.ts                 path/use or group; the fixed GGLive contract    (browser)
  src/publisher/GGLivePublisher.ts
  src/source/GGLiveSource.ts                 local source; GGLiveSourceLike
  src/source/GGLiveSourceApi.ts              define({principal, pathPrefix, use}) → GGHttpSchema
  src/gateway/GGHttp.live.ts                 .live() augmentation
  src/gateway/LiveGateway.ts                 channels, members, seeding/live/stale, coalescing
  src/gateway/LiveConnection.ts              per-connection subs, slow-consumer policy
  src/bus/GGLiveBus.ts                       the interface + docs of its semantics
  src/bus/GGLiveMemoryBus.ts
  src/GGLiveMetrics.ts                       GGMetrics.define("/live/", …)
  src/index-browser.ts, index-node.ts
  testkit/                                   callOn(LiveSocket), feed, GGTest.live, Topic.spy, broker bus
  README.md
packages-libs/live/live-redis/               @grest-ts/live-redis
  src/GGLiveRedisBus.ts, GGLiveRedisConfig.ts
  README.md
packages/http/websocket/                     sendFrame/bufferedAmount (internal), push-failure logging + metric,
                                             teardown spread; GGSocketBroadcast + README-broadcast.md deleted
.claude-plugin/grest-ts/skills/grest-ts/     packages/live/*, websocket README sync, SKILL.md package table
.claude-plugin/.../scalability-review/references/grest-ts.md   stale socket line rewritten (see below)
examples/grest-test/                         live example: app runtime (source + publisher), 2 gateway runtimes,
                                             integration tests incl. the ordering test; BroadcastSocketService migrated
```

Metric labels are `topic` (a static set) and `result`/`reason`, never key values.

The stale scalability line (`references/grest-ts.md:37-38`) is wrong twice: there is a broadcast API, and the client
backoff has jitter. Its replacement points at `@grest-ts/live` for cross-instance push, and flags app-built
replay-on-reconnect and periodic re-init.

## 10. What happens to existing pieces

- **`GGSocketBroadcast`: superseded, deleted (Q1).** Each of its use cases is a live topic without `key`, served by an
  in-process gateway with `GGLiveMemoryBus` and a local source. The seed-then-delta queue moves into the gateway's
  seeding state, generalized to keys, several instances and remote sources. Keeping both would leave two ways to do
  one thing, and the old one has no keys or bus. Migration recipe in the websocket README.
- **Extendable contracts: unchanged, and composable with live.** `GGLiveSchema({group})` joins a pooled socket, so an
  app with duplex APIs and live topics bound in the same process keeps one connection. A standalone gateway no longer
  needs to forward typed frames it has no contract for, because push goes through topics as opaque frames. The
  "relay pre-validated frames" idea (`contract.encode.m(data)` + a relay server) is therefore not built.
- **Typed duplex `serverToClient`: unchanged.** It is for messages to one connection in the process that holds it
  (replies, per-session streams). Push to an audience is a topic.
- **`@grest-ts/events`: unchanged.** Durable service-to-service events. It is the outbox for must-deliver live
  updates.

## 11. kratt mapping (reference consumer; the migration is kratt's own PR)

| kratt today | Becomes |
|---|---|
| `hub-socket-server`: `SocketApiHandler.ts`, `topics.ts`, `pubsub/{PubSub,InMemoryPubSub,ValkeyPubSub}.ts` | `new GGHttp(server).live(KrattLive, {bus: valkeyBus, source: HubLiveSourceApi.createClient(), principal: () => ({orgId, userId}), onConnection: c => c.closeAt(exp)})`. The handwritten pending/subscription maps, `whenSubscribed` and `dispatch` are deleted. |
| `NotifyApi` + `NotifyApiImpl` (HTTP hop hub → socket-server → Valkey) | Deleted. hub, cron and hub-vm-compose publish to Valkey directly through `GGLivePublisher` (they need the Valkey resource and network access; Q5). |
| `SocketBackchannelApi.{authorizeWorkspace, authorizeOrgTopic, requestInit, requestOrgTopicInit}` | Hub serves `HubLiveSourceApi = GGLiveSourceApi.define({principal: IsObject({orgId, userId}), …, use: [GGInternalOnly, GG_INTERNAL_TOKEN]})`. `orgMember` stays: it's the handshake's org wire, not topics. |
| `IsSubscribeInput` kinds `workspaceLifecycle`, `workspaceProgress`, `userWorkspaces` | Topics `workspace.lifecycle` (params/key `{workspaceId}`, snapshot = today's `init` event, events `workspace`), `workspace.progress`, `user.workspaces` (key `{userId}` from the session; params `{}`). `authorize` = today's ownership check. |
| `orgTopic {plugin, key, event: IsUnknown}` + `OrgTopicPoint {init, allowed}` | Each plugin defines typed topics in its shared-api (`flows.run`, `flows.myRuns`, `approvals.mine`, …) with key `{orgId, …}`, and registers `source.topic(T, {key, authorize, snapshot})` through its hub point. The envelope and every client's hand-parsing disappear. |
| Init broadcast to every subscriber of the key (N² across a user's tabs) | Snapshot to the asking connection only, coalesced per gateway. |
| `SocketClient.ts` (refcount, replay with retry, generation counters, re-seed on listener add, 5-min heartbeat, `onReconnect`) | `KrattLive.createClient({url, reconnect: {…shouldRetry with token refresh…}})` + `live.subscribe(Topic, params, handlers)`. Everything else in the file is deleted; ping topics' `snapshot()` replaces `onReconnect`. |
| VM-relay plugins' `GGSocketBroadcast` sockets (~10, one socket each) + `onRequestSnapshot` | Keyless topics on one in-process gateway per relay with a memory bus. One socket for all plugins instead of one per plugin. |
| `/workspace/.plans/user-events-topic.md` | Its per-user, per-feature topic is `GGLiveTopic.define("<feature>.mine", {params: {}, key: {orgId, userId}, events})`. Its four "grest-ts issues" are covered here: relay frames by §10, keyed broadcast by §5, silent pushes by §6.4, the stale doc by §9. |

Deploy (kratt): socket-server, hub and the UI change together. Old tabs reload, as the user-events plan already
assumes.

## 12. Questions for the owner (recommendation first)

1. **Delete `GGSocketBroadcast` in this PR?** *Recommended: yes*, with a migration recipe. grest-ts is 0.0.x, house
   style deletes the replaced path, and kratt migrates its ~10 relay plugins when it bumps (mechanical: one topic per
   plugin, one `.live()` per relay). Alternative: keep it deprecated for one release.
2. **Redis client for `@grest-ts/live-redis`:** *recommended: `iovalkey` as a peer dependency* (kratt already uses it;
   the API is ioredis-compatible). This is a new dependency, which CONTRIBUTING.md says needs discussion. Sharded
   pub/sub is the cluster default. Phase 2 verifies `SSUBSCRIBE` against ElastiCache Serverless, and falls back to a
   `sharded: false` option documented as "small clusters only".
3. **A listener added to an existing subscription: resnapshot every listener of it on that connection, or only the
   new one?** *Recommended: every listener* (one code path, snapshots replace state). Only-the-new-one needs per-listener
   queues on the client.
4. **Publish failure: never reject (log + metric), or reject?** *Recommended: never reject.* The intent's gap is
   unawaited failures going silent, and a rejecting fire-and-forget becomes an unhandled rejection. Validation errors
   still throw synchronously.
5. **No HTTP publish relay** (`GGLiveHttpBus` → any gateway → bus) for processes without bus access. *Recommended:
   leave it out.* Every kratt publisher can reach Valkey, and a relay brings back the hop whose silent drops the
   heartbeat existed for. It can be added later as just another `GGLiveBus`.
6. **Memory bus spans all runtimes under `GGTest`.** *Recommended: yes*, so multi-instance tests need no Redis. The
   risk is a test passing with a production config that wrongly uses the memory bus across processes. The gateway
   logs a startup warning when it runs with `GGLiveMemoryBus` and discovery shows more than one instance of its
   runtime.
7. **`params` defaults to `key`.** *Recommended: yes* (the common client-named resource needs one schema). A
   session-keyed topic says `params: IsObject({})`, which makes "the client names nothing" visible in the definition.

## 13. Phase 2 work list

1. websocket: `sendFrame`/`bufferedAmount` (internal), push-failure logging + metric, teardown spread, delete
   `GGSocketBroadcast` (pending Q1).
2. `@grest-ts/live`: topic, publisher, source, source API, gateway, client, memory bus, metrics, README.
3. `@grest-ts/live-redis` + CI `valkey` service + adapter tests (gap, resubscribe, `whenLive`, sharded).
4. Testkit: broker bus, `callOn(LiveSocket)`, feed, `GGTest.live.publish`, `Topic.spy`.
5. Unit tests: canonical key, gateway state machine (seeding/live/stale, coalescing, overflow, slow consumer),
   client refcount/resync/backoff.
6. `examples/grest-test`: app + two gateways over the memory bus; ordering, authorization, cross-gateway, gap and
   slow-consumer tests; `BroadcastSocketService` migrated.
7. Skill docs under `.claude-plugin/` (live package, websocket sync, SKILL.md table) and the scalability-review line.
