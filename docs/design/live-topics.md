# Live topics: keyed, cross-instance, typed push to browsers

Status: **design proposal, revision 3**, waiting for the owner's approval. Nothing here is built. Brief:
`/workspace/.plans/grest-ts-live-topics-intent.md`. kratt is the reference consumer: its needs must be expressible,
but nothing kratt-specific is in the API.

Revision 2 follows the owner's review. grest-ts ships **building blocks, not a live service**:
- the topic definition (the schema, defined once);
- opaque frames;
- the socket side (`.live()`);
- the browser client;
- bus adapters.

The app wires the HTTP legs itself. Publishing goes over HTTP to the socket service by default; Redis is only ever
between socket instances.

## Why build this (what it solves)

grest-ts websocket today is a typed connection between one browser and one server process: handshake, wires,
typed calls both ways, heartbeat, reconnect. It has no "subscribe to X", no keys or audience, nothing across
instances, and no "current state first". Every app that needs "push to user X / resource Y across instances" builds
that layer itself. kratt did, on top of `.ws()`:
- the subscribe/unsubscribe/requestInit protocol;
- channel naming;
- Valkey fan-out and `whenSubscribed`;
- a 286-line browser `SocketClient` with refcounts, replay, generation counters and a 5-minute heartbeat.

`@grest-ts/live` standardizes that layer **on top of** the existing websocket code. It reuses `GGSocketServer`, the
handshake, wires, heartbeat and the reconnecting client.

Adding one live feature, taking kratt's own plan (`/workspace/.plans/user-events-topic.md`: push "claimable builds
changed" to one user):

| Today, hand-built | With live |
|---|---|
| A new kind in `IsSubscribeInput`, a new `serverToClient` method with `event: IsUnknown`, a `TopicPayload` member | `new GGLiveTopic("builds.claimableMine", {key, events: ClaimableEvents})` in the plugin's shared api |
| A new `NotifyApi` method and two new backchannel methods | One `case` in the app's `resolve` (the key from the session) |
| socket-server guards, `assertAuthorized`, `topicKey`, `dispatch` | — (the socket service is generic) |
| hub registry, a `notifyUser` helper that validates by hand | `notify.publish({frames: [Topic.frame(key).changed()]})` |
| `SocketClient` `isInitable`, reseed rule, dispatch, bucket key, heartbeat exclusion; a validating SDK helper | `live.subscribe(Topic, {snapshot: load, changed: load})` |

It also removes these problems:
- plugin events typed `IsUnknown` and parsed by hand (about 21 kratt files);
- an init broadcast to every subscriber (N² refetches across one user's tabs);
- silent loss patched by a periodic re-init;
- race handling written by hand in each app.

It is not a new capability: kratt already pushes across instances. The gain is per-feature cost, typing,
correctness, and a single pattern that people and agents copy correctly.

## 0. Summary

```
service X ──(app's HTTP: NotifyApi.publish {frames})──> socket service ──(socket)──> browser
    │  encodes + validates with the topic schema              │  opaque: never parses or validates data        validates again
    │                                                         │  N instances: Redis between them
    └──(app's HTTP: backchannel resolve/snapshot)<────────────┘  1 instance: in memory
```

| Piece | Owner | Knows the event schemas? |
|---|---|---|
| `GGLiveTopic`: name, key, params, optional snapshot, typed events. Encodes frames. | grest-ts (shared, browser-safe) | it *is* the schema |
| Publish transport (service X → socket service) | **app**: its own HTTP contract carrying `IsLiveFrame[]` | no (opaque envelope) |
| Key resolution, authorization, snapshot | **app**: hooks on `.live()`, in-process or over its own backchannel | the side that answers does |
| `.live()`: keyed fan-out, bus subscription on first join, snapshot-then-delta ordering, gap and slow-consumer resync | grest-ts | **no** |
| Bus between socket instances: memory, Redis/Valkey | grest-ts, private to the socket service | no |
| `live.subscribe(Topic, params, handlers)`: refcount, reconnect, resubscribe, validation | grest-ts (browser) | yes |

What grest-ts does **not** do: define a service, a publish endpoint, a backchannel contract or a principal type, or
decide which runtime holds the sockets. One runtime can do everything with in-process hooks. Or the sockets can live
in their own service, as kratt does.

## 1. Is this general? (the shape mature frameworks converged on)

| Concept here | Phoenix Channels | Socket.IO | Laravel Broadcasting | Centrifugo |
|---|---|---|---|---|
| Topic + key | topic `"room:42"` | room | channel `orders.{id}` | channel |
| `resolve` hook (authorize) | `join/3` | middleware | channel auth callback | subscribe proxy (HTTP to backend) |
| HTTP publish to the socket service | `Endpoint.broadcast` (in-process) | emitter | Pusher/Reverb HTTP API | HTTP publish API |
| Bus between socket instances | PubSub + Redis adapter | redis-adapter | Redis | Redis/NATS engine |
| Snapshot on subscribe | join reply | app-built | app-built | history recovery |

What grest-ts adds over those:
- typed topics, validated where the data is produced and where it is consumed;
- a stated ordering guarantee between the snapshot and deltas (§5), which most of them leave to the app.

**Acceptance test for generality**: a non-kratt `examples/` app (orders per tenant, notifications per user). It
runs in both deployment shapes: one runtime, and a separate socket service with two instances. The API is done when
that example reads naturally. kratt is the second consumer, and any kratt need the example doesn't have is raised as
a question, not added quietly.

## 2. Walkthrough

### 2.1 Shared api (browser-safe): the schema, once

```ts
import {GGLiveTopic, GGLiveSchema} from "@grest-ts/live"

// The events are an ordinary grest-ts contract: an existing GGContractClass can be reused as is.
export const OrderListEvents = new GGContractClass("OrderListEvents", {
    upserted: {input: IsOrder},
    removed:  {input: IsObject({orderId: IsOrderId})},
})

export const OrderListTopic = new GGLiveTopic("orders.list", {
    events: OrderListEvents,
    params: IsObject({listId: IsListId}),                       // what the browser names; defaults to `key`
    key: IsObject({tenantId: IsTenantId, listId: IsListId}),    // what publishers address
    snapshot: IsObject({orders: IsArray(IsOrder)}),             // optional
})

// A "ping" topic: no snapshot schema. The client's `snapshot()` fires with no data at every sync point
// (subscribe, reconnect, gap), which is where it refetches over HTTP.
export const MyApprovalsTopic = new GGLiveTopic("approvals.mine", {
    events: new GGContractClass("MyApprovalsEvents", {changed: {}}),
    params: IsObject({}),                                       // the key comes only from the session
    key: IsObject({userId: IsUserId}),
})

export const LiveSocket = new GGLiveSchema({path: "/live", use: [USER_TOKEN_WIRE]})
```

Topic rules:
- Constructed like every grest-ts contract: `new GGLiveTopic(name, def)`.
- The name matches `^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$`. `snapshot` is a reserved event name.
- `events` is a `GGContractClass` whose methods have `input` only (no `success`, `errors` or per-event
  `permission`). The client validates through `implement`.
- What the topic adds to the contract is small: the key schema, its canonical channel string (one shared place, so
  publisher and resolver agree), the params and snapshot schemas, and frame encoding. These are topic-only fields,
  so they don't belong on `GGContractClass` itself.
- No `key` means a single-audience topic, with the key `""`.
- **Canonical key**: the validated key as JSON with sorted object keys, at most 512 bytes. Publishers and resolvers
  compute it from the same definition, so they always agree. The socket service treats it as an opaque string.

Topic helpers. Each returns a branded string type, so it can only be produced by the topic:
- `Topic.frame(key).<event>(data)` → `GGLiveFrame`.
- `Topic.keyOf(key)` → `GGLiveKey`, and `Topic.parseKey(GGLiveKey)` → the typed key.
- `Topic.snapshotOf(data)` → `GGLiveSnapshot`. A ping topic uses `GGLiveSnapshot.none`.
- `IsLiveFrame`, `IsLiveKey` and `IsLiveSnapshot` are schemas for the app's own HTTP contracts. They check structure
  and size only.

### 2.2 The app's internal contracts (app-defined, as kratt has today)

```ts
export const NotifyApi = new GGHttpSchema({
    contract: new GGContractClass("NotifyApi", {
        publish: {input: IsObject({frames: IsArray(IsLiveFrame).maxLength(500)}), errors: [VALIDATION_ERROR, SERVER_ERROR]},
    }),
    pathPrefix: "internal/notify",
    use: [GGInternalOnly, INTERNAL_TOKEN],
    routes: {publish: GGRpc.POST("publish")},
})

export const LiveBackchannelApi = new GGHttpSchema({
    contract: new GGContractClass("LiveBackchannel", {
        resolve: {
            input: IsObject({topic: IsString, params: IsUnknown, tenantId: IsTenantId, userId: IsUserId}),
            success: IsObject({key: IsLiveKey}),
            errors: [NOT_FOUND, VALIDATION_ERROR, SERVER_ERROR],
        },
        snapshot: {
            input: IsObject({topic: IsString, key: IsLiveKey}),
            success: IsObject({snapshot: IsLiveSnapshot}),
            errors: [NOT_FOUND, SERVER_ERROR],
        },
    }),
    pathPrefix: "internal/live",
    use: [GGInternalOnly, INTERNAL_TOKEN],
    routes: {resolve: GGRpc.POST("resolve"), snapshot: GGRpc.POST("snapshot")},
})
```

Both contracts are ordinary grest-ts HTTP contracts. The app chooses their names, paths, wires, and what the
principal carries.

### 2.3 Service X (owns the data)

```ts
// publishing: validate + encode locally, then the app's own HTTP call
await db.orders.put(order)                                            // commit first (§5)
await notify.publish({frames: [OrderListTopic.frame({tenantId, listId}).upserted(order)]})

// answering the socket service
const backchannel: typeof LiveBackchannelApi.contract.infer = {
    resolve: async ({topic, params, tenantId, userId}) => {
        switch (topic) {
            case OrderListTopic.name: {
                const {listId} = OrderListTopic.params.parse(params)
                if (!await lists.canRead(userId, listId)) throw new NOT_FOUND()
                return {key: OrderListTopic.keyOf({tenantId, listId})}
            }
            case MyApprovalsTopic.name:
                return {key: MyApprovalsTopic.keyOf({userId})}
            default:
                throw new NOT_FOUND()
        }
    },
    snapshot: async ({topic, key}) => {
        if (topic === OrderListTopic.name) {
            const {listId} = OrderListTopic.parseKey(key)
            return {snapshot: OrderListTopic.snapshotOf({orders: await orders.list(listId)})}
        }
        if (topic === MyApprovalsTopic.name) return {snapshot: GGLiveSnapshot.none}
        throw new NOT_FOUND()
    },
}
new GGHttp(server).http(LiveBackchannelApi, backchannel)
```

The topic dispatch is plain app code. An app with plugins builds a registry from its own extension points, as kratt
does with `GGPoint`. grest-ts offers no registry (Q3).

### 2.4 Socket service

```ts
// Same shape as `.http(Api, impl)`: build the server object, bind it, keep it to publish.
const live = new GGLiveServer({
    bus: SocketConfig.redis.get() ? SocketConfig.live.newRedisBus() : new GGLiveMemoryBus(),
    // Runs in the connection's context (its wires ran at the handshake), so it reads the session itself.
    resolve: (topic, params) => backchannel.resolve({
        topic,
        params,
        tenantId: TenantContext.assert().id,
        userId: UserContext.assert().id,
    }).then(r => r.key),
    snapshot: (topic, key) => backchannel.snapshot({topic, key}).then(r => r.snapshot),
    onConnection: conn => conn.closeAt(UserContext.assert().exp * 1000),    // optional app policy
})
new GGHttp(server)
    .live(LiveSocket, live)                                                   // returns `this`, like .ws()/.http()
    .http(NotifyApi, {publish: async ({frames}) => live.publish(frames)})
```

`live.publish(frames)` puts each frame on the bus. The memory bus delivers in-process. The Redis bus reaches every
socket instance, including this one. It resolves once the bus accepted the frames.

In a single-runtime app, `resolve` and `snapshot` are local functions, and service X calls `live.publish(...)`
directly with no HTTP.

### 2.5 Browser

```ts
const live = LiveSocket.createClient({url: ""})     // same options as GGWebSocketSchema clients; lazy connect

const sub = live.subscribe(OrderListTopic, {listId}, {
    snapshot: ({orders}) => store.replaceAll(orders),
    upserted: (order) => store.upsert(order),
    removed:  ({orderId}) => store.remove(orderId),
}, {onError: err => toast(err)})                    // permanent refusal: NOT_FOUND / FORBIDDEN / NOT_AUTHORIZED
sub.close()

live.subscribe(MyApprovalsTopic, {snapshot: () => reload(), changed: () => reload()})   // empty params omitted
```

- One wire subscription per `(topic, stable JSON of params)`, however many listeners. The last `close()`
  unsubscribes, and closing one listener never deafens another.
- A listener added to an existing wire subscription gets the state: the client sends `resync`, and the snapshot goes
  to every listener of that wire subscription on this connection. Snapshots replace state, so seeing one again is
  harmless.
- Reconnect (the existing jittered backoff) resubscribes everything, and each subscription gets a snapshot.
- A transient failure retries with jittered backoff (1 s → 30 s). A permanent one calls `onError` once and stops.
- Handlers must be idempotent and order-tolerant (§5.3).

## 3. Validation: where each check happens

| Check | Where | Failure |
|---|---|---|
| Event data and key against the topic schema | **service X**, in `Topic.frame(key).event(data)`, before sending | throws in-process at the call site (stack trace, fails the test) |
| Envelope: topic name, key string ≤ 512 B, message string ≤ `maxFrameBytes` (default 256 KiB), batch size | **socket service**, by the app's `NotifyApi` schema (`IsLiveFrame`) | `VALIDATION_ERROR` to service X |
| Event data again | **browser**, through `implement` | logged and dropped (an old bundle, a bug) |
| Snapshot data | service X in `Topic.snapshotOf`; the browser again | throws / logged and dropped |

The socket service never parses a message: that would be work it doesn't need. `GGLiveFrame` is a branded type, so
code can't hand-assemble a frame that skips the encode-time check without a cast.

## 4. Bus (private to the socket service)

```ts
export interface GGLiveBus {
    /** Fan out to every current subscription of `channel` in every socket instance. Ephemeral. Resolves once accepted. */
    publish(channel: string, message: string): Promise<void>
    subscribe(channel: string, handlers: {
        message(message: string): void
        /** Messages may have been lost (connection dropped, server-side unsubscribe, slot migration). The bus
         *  resubscribes by itself; `whenLive()` confirms the new subscription. */
        gap(): void
    }): {whenLive(): Promise<void>; close(): void}
}
```

- **Fan-out, not queue**: nothing is stored or retried.
- **FIFO per channel from one publisher connection.**
- **At most once, with gap detection.** `whenLive()` resolves once every publish accepted from then on is delivered,
  and rejects after 5 s.
- `GGLiveMemoryBus`: one process.
- `GGLiveRedisBus` (`@grest-ts/live-redis`, `iovalkey` peer dependency):
  - one publisher connection and one subscriber connection per instance;
  - `whenLive` = the `SUBSCRIBE` reply;
  - on connection close, a gap for every channel, then a resubscribe on `ready`;
  - kratt's hard-won settings (no offline queue, no auto-resubscribe, bounded command timeouts);
  - subscribe batches of ≤ 1000 channels.
- **Sharded pub/sub** (`SSUBSCRIBE`) for clusters is preferred because classic `PUBLISH` broadcasts to every node.
  Phase 2 verifies it on ElastiCache Serverless. If it isn't supported there, the bus falls back to classic pub/sub,
  which is what kratt runs today.
- The interface is public, so an app *could* give every service its own bus and publish directly. That is not the
  default, and the docs don't recommend it: it makes every service depend on a shared Redis.

Not built on `@grest-ts/events`: that package has queue semantics (each queue gets each message once, kept and
retried), but here every socket instance must see every message for the keys it holds, with nothing kept.

## 5. Ordering: snapshot, then deltas, nothing lost

### 5.1 Join of connection C to key K at socket instance G

1. `resolve(topic, params)` → K. Respond `{key: K}` to C.
2. If G holds no bus subscription for K, subscribe. Await `whenLive()` (moment L).
3. Add C to K's members in state **seeding**, with an empty queue Q. Messages for K go to Q.
4. Call `snapshot(topic, K)` (moment R > L, after step 3). The answering service reads its state at T ≥ R.
5. Send the snapshot frame to C, flush Q in order, and mark C **live**.

### 5.2 Why nothing is lost

Take a state change W whose delta D is published after W commits.
- If W committed before T, the snapshot contains W's effect. D may also arrive, so C sees it twice. Handlers
  tolerate that.
- If W committed after T, D is published after T ≥ R > L, so the bus delivers it to G. C is already a member, so D
  goes to Q or is delivered live, after the snapshot.

`resolve` and `snapshot` must be separate calls: a combined call would read state before the subscription is live.

**The HTTP publish leg doesn't weaken this**: "published" means accepted onto G's bus, and the app sends it after
the commit. **Rule for the app** (README): frames for one key are sent one after another, each after the previous
one was accepted, or in one batch. Two parallel HTTP requests can overtake each other.

### 5.3 What handlers must tolerate (README)

- **Duplicates**: deltas published between the join and the snapshot read.
- **A transient regression during the flush**: the state converges because Q holds every delta in order. Use
  replace or upsert, never increment.
- **No order across publishers**: keep a single writer per entity, or carry a version the client compares.

### 5.4 Resync and coalescing

- **Resync** = steps 3–5 for an existing member, without re-resolving. Triggers: a listener added, a bus gap (after
  `whenLive`), a slow consumer recovering, a queue overflow.
- One snapshot read serves every member of K that entered *seeding* before the read was requested. A member that
  started seeding later waits for the next read.
- After a gap, resyncs are spread over `resyncSpreadMs` (5 s).
- `snapshot` takes no principal. Everything published to K reaches every member of K, so K's state must not depend
  on who asks: per-user views use per-user keys.

## 6. Failure modes

| Failure | What happens | Visible as |
|---|---|---|
| Socket service down when service X publishes | Its HTTP call fails, and the app decides what to do (log; it must not fail the business op). Subscribers resync when they reconnect. | app log, HTTP client metrics |
| Service X crashes between commit and publish | Delta never sent; repaired at the next resync of K | — |
| Bus down at subscribe | `whenLive` rejects → `SERVER_ERROR` → client retries with backoff | `live_subscribe_total{result}` |
| Bus connection drops | gap → resubscribe → spread resync of each channel's members | `live_bus_gaps_total`, `live_resyncs_total{reason}` |
| `resolve`/`snapshot` backchannel down | subscribe `SERVER_ERROR`, or an `x` frame → client retries | `live_hook_calls_total{hook,result}` |
| Slow snapshot, queue grows past `maxQueuedFrames` (1000) | drop queue, discard that read for C, re-request | `live_resyncs_total{reason="overflow"}` |
| Slow consumer (`bufferedAmount` > 1 MiB) | stop sending, mark stale; below 256 KiB resync; still above after 30 s close | `live_frames_dropped_total{reason}` |
| Socket instance crash or deploy | clients reconnect (jitter) and resubscribe; server closes spread over `teardownSpreadMs` | `connections_total` |
| Unknown topic or refused key | `NOT_FOUND`; **no bus channel created** | `live_subscribe_total{result="NOT_FOUND"}` |
| Typed `.ws()` push fails (any socket) | logged once and counted, awaited or not | `GGWebSocketMetrics.pushFailures` |

No periodic re-init is built in. A lost publish is either detected and resynced (bus gap, slow consumer) or visible
on the publisher's side. Apps that must deliver publish from a durable `@grest-ts/events` subscriber (outbox).

Bounds:
- A bus channel exists only for a resolved key with at least one local member, and is dropped on the last leave.
- `maxSubscriptionsPerConnection` 256 and `maxPendingPerConnection` 32.
- `hookConcurrency` 64 per socket instance, which caps the reconnect storm's load on the backchannel.
- No per-message DB work: a delta is one string concatenation plus one `ws.send` per local member.

Revocation: `resolve` runs at subscribe and after every reconnect, not on resync. Apps bound a subscription's
lifetime with `onConnection(conn => conn.closeAt(tokenExpiry))`.

## 7. Scale limits (estimates; phase 2 benchmarks them)

| Dimension | Rough limit | Note |
|---|---|---|
| Connections per socket instance | 10–50k | `ws` memory, heartbeats |
| Subscriptions per instance | ~10⁶ | ~200–300 B each |
| Fan-out | 200–500k frames/s per core | one shared string, `ws.send` per member |
| Hot key | M local members × r msg/s sends | coalesce at the publisher |
| HTTP publish | thousands of frames/s per publisher | batching amortizes the hop |
| Redis | 0.5–1M publishes/s per shard | sharded pub/sub scales with shards |

Non-goals: durable history or resume-from-cursor, presence, per-subscriber filtering of one key's events,
client→server messages on the live socket (use HTTP), and a grest-ts-defined publish or backchannel contract.

## 8. Wire protocol (live socket, framework-owned)

| Dir | Method | Payload |
|---|---|---|
| c→s | `subscribe` | `{id, topic, params}` → `{key}`. The response goes out before the snapshot frame. |
| c→s | `unsubscribe` | `{id}` (also cancels a pending subscribe) |
| c→s | `resync` | `{id}` |
| s→c | `e` | `{t, k, e: <message>}`: one string per bus message per instance, shared by every member |
| s→c | `s` | `{i, d?}`: the snapshot, only to the asking connection |
| s→c | `x` | `{i, error}`: sync failed; the client retries `resync` |

Frames go out through a new internal `GGSocket.sendFrame(frame)` in `@grest-ts/websocket/internal`. The client
routes `e` frames by `(t, k)` and `s`/`x` frames by `i`.

## 9. Testkit (part of this work, not a follow-up)

**What works with the existing testkit, no new code:**
- **One runtime doing everything**: its in-memory bus is in-process, so publish → socket → test client just works.
- **Separate socket runtime + app runtime** (kratt's shape). The publish leg (`NotifyApi`) and the backchannel are the
  app's own HTTP contracts, so the testkit router already handles them:
  - `NotifyApi.spy.publish` asserts that service X published;
  - `LiveBackchannelApi.mock.resolve` / `.mock.snapshot` choose answers without the real service;
  - `@mockable` + `mockOf` reach what the hooks call.

  The socket runtime's bus is in-memory, so this shape needs neither a broker nor Redis.
- **Time**: `closeAt` and any business timers use `GGLocator.setTimeout`, so `GGTest.clock.advance()` drives them.
  Transport timers (resync spread, drain polling) stay on real time, per the clock rules.
- **Auth**: the test client connects with the test context's wires, as `callOn(SocketApi)` does today.

**What is built:**
1. **A feed**: `ctx.callOn(LiveSocket).subscribe(topic, params?)` wraps the real browser client, so tests run the
   same code browsers do. It resolves after the snapshot and rejects with the typed error (`NOT_FOUND` etc.).
2. **`feed.settle()`**: a barrier for "nothing arrived" assertions, which the security tests need. It waits until
   the bus has delivered everything published so far, then does one round trip on the feed's socket (which is FIFO).
   Absence tests then neither sleep nor pass for the wrong reason.
3. **A test broker bus**, only for tests with several socket instances (`{socket: [SocketRuntime, SocketRuntime]}`).
   In-memory buses in two workers can't see each other, so the runner acts as the bus, like `GGEventsServer` does
   for `@grest-ts/events`. It also lets a test cause a bus gap (`GGTest.live.gap()`) to check that subscribers
   resync.

**What is unit-tested instead**: the server's state machine (seeding/live/stale, coalescing, queue overflow, slow
consumer) with fake sockets, and the client's refcount/resync/backoff. Those cases are hard to provoke end to end,
and this follows the testkit rule: unit tests for logic with many cases.

```ts
const t = GGTest.startWorker({app: AppRuntime, socket: [SocketRuntime, SocketRuntime]})

test("an upsert reaches a subscriber on the other socket instance, after the snapshot", async () => {
    const feed = await alice.callOn(LiveSocket).on(t.socket[1]).subscribe(OrderListTopic, {listId: 1})
    expect(feed.snapshot).toEqual({orders: []})
    await alice.orders.create({listId: 1, title: "a"})
        .waitFor(feed.expect.upserted.toMatchObject({title: "a"}))
})

test("nothing reaches another list", async () => {
    const feed = await alice.callOn(LiveSocket).subscribe(OrderListTopic, {listId: 2})
    await alice.orders.create({listId: 1, title: "a"})
    await feed.settle()
    expect(feed.received).toEqual([])
})
```

- The feed has `.snapshot`, `.received` (events in order), `.expect.<event>` (an `IGGTestWith` for `.waitFor`, with
  `toMatchObject`/`times`) and `.settle()`.
- The Redis adapter is tested against a real Valkey (a CI service): gap, resubscribe, `whenLive`.
- Ordering test: a mocked snapshot that publishes a delta before returning. The subscriber must get it after the
  snapshot.
- kratt's socket comp tests move from `callOn(SocketApi)` plus hand-checked `onOrgTopic` payloads to feed assertions
  with typed events.

## 10. Package layout

```
packages-libs/live/live/            @grest-ts/live
  src/topic/      GGLiveTopic, frames/keys/snapshots, IsLiveFrame/IsLiveKey/IsLiveSnapshot     (browser)
  src/client/     GGLiveClient                                                                   (browser)
  src/schema/     GGLiveSchema (path + use), the fixed GGLive duplex contract                    (browser)
  src/server/     GGHttp.live augmentation, gateway (channels, members, seeding/live/stale), connection policy
  src/bus/        GGLiveBus, GGLiveMemoryBus
  src/GGLiveMetrics.ts
  testkit/        broker bus, callOn(LiveSocket) feed
  README.md
packages-libs/live/live-redis/      @grest-ts/live-redis: GGLiveRedisBus, GGLiveRedisConfig, README
packages/http/websocket/            sendFrame/bufferedAmount (internal), push-failure log + metric, teardown spread
examples/live/                      the acceptance app: single-runtime + separate socket service ×2, tests
.claude-plugin/grest-ts/skills/     live package docs, websocket sync, SKILL.md table, scalability-review line
```

It is a new package because publishers and services must be able to use topics without pulling in `ws` or a socket
server, and because "push to an audience" is a different concept from "one duplex connection". The layout follows
`events` + `events-aws`.

The scalability-review line (`references/grest-ts.md:37-38`) is stale on both counts. There is a broadcast API, and
the client backoff has jitter (`reconnectConnector.ts:327`). The new line points at `@grest-ts/live` for
cross-instance push.

## 11. Existing pieces

- **`GGSocketBroadcast`: kept for now** (Q1). It covers the one-process, one-audience case inside an app's own duplex
  contract, and kratt's ~10 VM-relay plugins use it without problems. Its README points at `@grest-ts/live` for keys
  and multiple instances.
- **Extendable contracts: unchanged.** A standalone socket service no longer needs to forward typed frames it has no
  contract for, because audience push goes through topics. The "relay pre-validated frames" idea is not built.
- **Typed duplex `serverToClient`: unchanged**, for per-connection messages in the process holding the connection.
- **`@grest-ts/events`: unchanged**, and is the outbox for must-deliver updates.

## 12. kratt mapping (kratt's own PR, after grest-ts ships)

| kratt today | Becomes |
|---|---|
| socket-server `SocketApiHandler`, `topics.ts`, `pubsub/*` | `.live(KrattLive, {bus, resolve, snapshot, onConnection})`. Pending maps, `whenSubscribed` and `dispatch` are deleted. |
| `NotifyApi` with 4 typed-per-kind methods | Same service, one method: `publish({frames: IsLiveFrame[]})`. hub, cron and hub-vm-compose encode with the topic and call it. |
| `SocketBackchannelApi.{authorizeWorkspace, authorizeOrgTopic, requestInit, requestOrgTopicInit}` | `resolve` + `snapshot` on the same backchannel. Hub dispatches to the plugin topics registered through its `GGPoint`. `orgMember` stays as it is. |
| `orgTopic {plugin, key, event: IsUnknown}` + per-plugin hand-parsing | Typed topics per plugin (`flows.run`, `approvals.mine`, …). The envelope disappears. |
| Init broadcast to every subscriber (N² across a user's tabs) | Snapshot to the asking connection only |
| `SocketClient.ts`: refcount, replay, generations, re-seed, 5-min heartbeat | `KrattLive.createClient(...)` + `live.subscribe(...)`. Ping topics' `snapshot()` replaces `onReconnect`. |
| `ValkeyPubSub` | `GGLiveRedisBus` from the same `valkey` resource (`{url, cluster}`) |

**Deployment: unchanged.**
- socket-server is still its own environment: 1 instance with an in-memory bus by default.
- Valkey is still created only when `eb_scaling.ws.max > 1`, and only the ws instances may reach it.
- hub and cron still talk only HTTP to socket-server, with the same internal token and hosts.
- No new secrets, tables or infra. The one-time cost: socket-server, hub and the UI ship together, and open tabs
  reload once.

## 13. Questions for the owner (recommendation first)

1. **Keep `GGSocketBroadcast` for now?** *Recommended: yes*, and point its README at live. Deleting it would force
   kratt's relay plugins to migrate for little gain (one socket instead of about ten). Revisit when those plugins
   change for another reason.
2. **Static `permission` on a topic: dropped.** The socket service doesn't know topics, so the app checks access in
   `resolve`, where it has both the session and the topic. *Recommended: drop.* The alternative is passing a
   permission back from `resolve` for the socket service to check with its wires, which adds machinery for something
   `resolve` already does.
3. **No grest-ts topic registry or dispatch helper for `resolve`/`snapshot`.** *Recommended: none in v1.* The switch
   in §2.3 is short, and kratt's plugin registry is app-specific. If the example and kratt both end up writing the
   same dispatch, extract a small `GGLiveTopicSet` later.
4. **`iovalkey` as a peer dependency of `@grest-ts/live-redis`** (a new dependency; CONTRIBUTING.md asks for
   discussion). *Recommended: yes*: kratt already uses it, and its API is ioredis-compatible.
5. **Memory bus brokered across runtimes under `GGTest`.** *Recommended: yes*, so multi-instance tests need no Redis.

## 14. Phase 2 work list

1. websocket: `sendFrame`/`bufferedAmount` (internal), push-failure log + metric, teardown spread.
2. `@grest-ts/live`: topic + frames, client, schema, server, memory bus, metrics, README.
3. `@grest-ts/live-redis` + CI Valkey + adapter tests (gap, resubscribe, `whenLive`, sharded check).
4. Testkit: broker bus, `callOn(LiveSocket)` feed.
5. Unit tests: canonical keys and frames, the server state machine (seeding/live/stale, coalescing, overflow, slow
   consumer), client refcount/resync/backoff.
6. `examples/live`: both deployment shapes; ordering, authorization, cross-instance, gap and slow-consumer tests.
7. Skill docs under `.claude-plugin/` and the scalability-review line.
