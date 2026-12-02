# Channels (`@grest-ts/channels`): keyed, cross-instance, typed push to browsers

Status: **implemented** (revision 5, approved). The package README (`packages-libs/channels/README.md`) is the user
documentation; where this text and the code disagree, the code wins. kratt was the reference consumer: its needs had
to be expressible, but nothing kratt-specific is in the API. Revision 6 (§15) records what changed after an intent
review of the built code.

**Terms**:
- **channel**: the typed definition, a name plus key, events and an optional snapshot (`GGChannel`). The industry
  word for this: Phoenix, Pusher, Ably, Laravel, ActionCable.
- **key**: which audience of a channel, for example one list or one user.
- **subject**: the bus-level string for one channel + key. It is internal to the socket service.

The package was called "live topics" before revision 5, and `@grest-ts/events` already uses "topic" for durable
SNS-style topics, hence the rename.

Since revision 2 (owner's review), grest-ts ships **building blocks, not a channels service**:
- the channel definition (the schema, defined once);
- opaque frames;
- the socket side (`.channels()`);
- the browser client;
- the bus interface and an in-memory bus.

The app wires the HTTP legs itself. Publishing goes over HTTP to the socket service by default. v1 has an in-memory
bus (one socket instance); a Redis bus for several instances can be added later behind the same interface.

## Why build this (what it solves)

grest-ts websocket today is a typed connection between one browser and one server process: handshake, wires,
typed calls both ways, heartbeat, reconnect. It has no "subscribe to X", no keys or audience, nothing across
instances, and no "current state first". Every app that needs "push to user X / resource Y across instances" builds
that layer itself. kratt did, on top of `.ws()`:
- the subscribe/unsubscribe/requestInit protocol;
- key naming;
- Valkey fan-out and `whenSubscribed`;
- a 286-line browser `SocketClient` with refcounts, replay, generation counters and a 5-minute heartbeat.

`@grest-ts/channels` standardizes that layer **on top of** the existing websocket code. It reuses `GGSocketServer`, the
handshake, wires, heartbeat and the reconnecting client.

Adding one live-update feature, taking a planned kratt feature (push "claimable builds
changed" to one user):

| Today, hand-built | With channels |
|---|---|
| A new kind in `IsSubscribeInput`, a new `serverToClient` method with `event: IsUnknown`, a `TopicPayload` member | `new GGChannel("builds.claimableMine", {key, events: ClaimableEvents})` in the plugin's shared api |
| A new `NotifyApi` method and two new backchannel methods | One `case` in the app's `resolve` (the key from the session) |
| socket-server guards, `assertAuthorized`, `topicKey`, `dispatch` | — (the socket service is generic) |
| hub registry, a `notifyUser` helper that validates by hand | `notify.publish({frames: [Channel.frame(key).changed()]})` |
| `SocketClient` `isInitable`, reseed rule, dispatch, bucket key, heartbeat exclusion; a validating SDK helper | `client.subscribe(Channel, {snapshot: load, changed: load})` |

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
    │  encodes + validates with the channel schema              │  opaque: never parses or validates data        validates again
    │                                                         │  N instances: Redis between them
    └──(app's HTTP: backchannel resolve/snapshot)<────────────┘  1 instance: in memory
```

| Piece | Owner | Knows the event schemas? |
|---|---|---|
| `GGChannel`: name, key, params, optional snapshot, typed events. Encodes frames. | grest-ts (shared, browser-safe) | it *is* the schema |
| Publish transport (service X → socket service) | **app**: its own HTTP contract carrying `IsChannelFrame[]` | no (opaque envelope) |
| Key resolution, authorization, snapshot | **app**: hooks on `.channels()`, in-process or over its own backchannel | the side that answers does |
| `.channels()`: keyed fan-out, bus subscription on first join, snapshot-then-delta ordering, gap and slow-consumer resync | grest-ts | **no** |
| Bus between socket instances: memory in v1 (a Redis bus can be added later) | grest-ts, private to the socket service | no |
| `client.subscribe(Channel, params, handlers)`: refcount, reconnect, resubscribe, validation | grest-ts (browser) | yes |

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
- typed channels, validated where the data is produced and where it is consumed;
- a stated ordering guarantee between the snapshot and deltas (§5), which most of them leave to the app.

**Acceptance test for generality**: a non-kratt `examples/` app (orders per tenant, notifications per user). It
runs in both deployment shapes: one runtime, and a separate socket service with two instances. The API is done when
that example reads naturally. kratt is the second consumer, and any kratt need the example doesn't have is raised as
a question, not added quietly.

## 2. Walkthrough

### 2.1 Shared api (browser-safe): the schema, once

```ts
import {GGChannel, GGChannelSchema} from "@grest-ts/channels"

// The events are an ordinary grest-ts contract: an existing GGContractClass can be reused as is.
export const OrderListEvents = new GGContractClass("OrderListEvents", {
    upserted: {input: IsOrder},
    removed:  {input: IsObject({orderId: IsOrderId})},
})

export const OrderListChannel = new GGChannel("orders.list", {
    events: OrderListEvents,
    params: IsObject({listId: IsListId}),                       // what the browser names; defaults to `key`
    key: IsObject({tenantId: IsTenantId, listId: IsListId}),    // what publishers address
    snapshot: IsObject({orders: IsArray(IsOrder)}),             // optional
})

// A "ping" channel: no snapshot schema. The client's `snapshot()` fires with no data at every sync point
// (subscribe, reconnect, gap), which is where it refetches over HTTP.
export const MyApprovalsChannel = new GGChannel("approvals.mine", {
    events: new GGContractClass("MyApprovalsEvents", {changed: {}}),
    params: IsObject({}),                                       // the key comes only from the session
    key: IsObject({userId: IsUserId}),
})

export const ChannelSocket = new GGChannelSchema({path: "/channels", use: [USER_TOKEN_WIRE]})
```

Channel rules:
- Constructed like every grest-ts contract: `new GGChannel(name, def)`.
- The name matches `^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$`. `snapshot` is a reserved event name.
- `events` is a `GGContractClass` whose methods have `input` only (no `success`, `errors` or per-event
  `permission`). The client validates through `implement`.
- What the channel adds to the contract is small: the key schema, its canonical subject string (one shared place, so
  publisher and resolver agree), the params and snapshot schemas, and frame encoding. These are channel-only fields,
  so they don't belong on `GGContractClass` itself.
- No `key` means a single-audience channel, with the key `""`.
- **Canonical key**, specified exactly because a publisher and a resolver that disagree lose events silently:
  - parse with the key schema, which strips extra fields (`keyOf(order)` with a whole order gives the same key as
    the resolver);
  - serialize as JSON with object keys sorted by UTF-16 code unit, no whitespace;
  - normalize strings to NFC, and write `-0` as `0`;
  - format numbers with `JSON.stringify`, and serialize branded values as their base type;
  - at most 512 **UTF-8 bytes**.

  Golden test vectors in the unit tests freeze the format. The socket service treats the key as an opaque string.

Channel helpers. Each returns a branded type, so it can only be produced by the channel:
- `Channel.frame(key).<event>(data)` → `GGChannelFrame`.
- `Channel.frame(key, {version}).<event>(data)`: the optional per-key version (§5.3).
- `Channel.frame(key).resync()`: a control frame that makes every subscriber of that key resync. Publishers send it
  when a publish failed or its outcome is unknown (§6).
- `Channel.keyOf(key)` → `GGChannelKey`, and `Channel.parseKey(GGChannelKey)` → the typed key.
- `Channel.snapshotOf(data)` → `GGChannelSnapshot`. A ping channel uses `GGChannelSnapshot.none`.
- `Channel.decode(frame)` → `{event, data}`, validated, for Node consumers.
- `IsChannelFrame`, `IsChannelKey` and `IsChannelSnapshot` are schemas for the app's own HTTP contracts. They check structure
  and size only.

**Frame envelope** (versioned, with room for extra fields; §8 has the rules):

```
{v: 1, t: channel, k: key, m: message, h?: {string: string}}
```

- `m` is the encoded message `{"e": event, "d": data, "ver"?: number}`.
- `h` is a headers map the socket service copies onto the bus and into the browser frame untouched, for example
  `traceparent`.
- `IsChannelFrame` keeps unknown fields rather than stripping them, so a newer publisher's additions survive an older
  socket service.

### 2.2 The app's internal contracts (app-defined, as kratt has today)

```ts
export const NotifyApi = new GGHttpSchema({
    contract: new GGContractClass("NotifyApi", {
        publish: {input: IsObject({frames: IsArray(IsChannelFrame).maxLength(500)})},
    }),
    pathPrefix: "internal/notify",
    use: [GGInternalOnly, INTERNAL_TOKEN],
    routes: {publish: GGRpc.POST("publish")},
})

export const ChannelBackchannelApi = new GGHttpSchema({
    contract: new GGContractClass("ChannelBackchannel", {
        resolve: {
            input: IsObject({channel: IsString, params: IsUnknown.orUndefined, tenantId: IsTenantId, userId: IsUserId}),
            success: IsObject({key: IsChannelKey}),
            errors: [NOT_FOUND],
        },
        snapshot: {
            input: IsObject({channel: IsString, key: IsChannelKey}),
            success: IsObject({snapshot: IsChannelSnapshot}),
            errors: [NOT_FOUND],
        },
    }),
    pathPrefix: "internal/channels",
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
const key = {tenantId, listId}
await notify.publish({frames: [OrderListChannel.frame(key, {version: order.version}).upserted(order)]})
    .asResult()
    .then(r => r.success || notify.publish({frames: [OrderListChannel.frame(key).resync()]}))   // outcome unknown → resync

// answering the socket service
const backchannel: typeof ChannelBackchannelApi.contract.infer = {
    resolve: async ({channel, params, tenantId, userId}) => {
        switch (channel) {
            case OrderListChannel.name: {
                const {listId} = OrderListChannel.params.parse(params)
                if (!await lists.canRead(userId, listId)) throw new NOT_FOUND()
                return {key: OrderListChannel.keyOf({tenantId, listId})}
            }
            case MyApprovalsChannel.name:
                return {key: MyApprovalsChannel.keyOf({userId})}
            default:
                throw new NOT_FOUND()
        }
    },
    snapshot: async ({channel, key}) => {
        if (channel === OrderListChannel.name) {
            const {listId} = OrderListChannel.parseKey(key)
            return {snapshot: OrderListChannel.snapshotOf({orders: await orders.list(listId)})}
        }
        if (channel === MyApprovalsChannel.name) return {snapshot: GGChannelSnapshot.none}
        throw new NOT_FOUND()
    },
}
new GGHttp(server).http(ChannelBackchannelApi, backchannel)
```

The channel dispatch is plain app code. An app with plugins builds a registry from its own extension points, as kratt
does with `GGPoint`. grest-ts offers no registry (Q3).

### 2.4 Socket service

```ts
// Same shape as `.http(Api, impl)`: build the server object, bind it, keep it to publish.
const channels = new GGChannelServer({
    bus: new GGChannelMemoryBus(),            // one instance; a Redis bus (not in v1) would go here for N instances
    // Runs in the connection's context (its wires ran at the handshake), so it reads the session itself.
    resolve: (channel, params) => backchannel.resolve({
        channel,
        params,
        tenantId: TenantContext.assert().id,
        userId: UserContext.assert().id,
    }).then(r => ({key: r.key, tags: {userId: UserContext.assert().id}})),   // tags: what channels.revoke can filter on
    snapshot: (channel, key) => backchannel.snapshot({channel, key}).then(r => r.snapshot),
    onConnection: conn => conn.closeAt(UserContext.assert().exp * 1000),    // optional app policy;
                                                                              // conn is a small GGChannelConnection, not the socket class
})
new GGHttp(server)
    .channels(ChannelSocket, channels)                                                   // returns `this`, like .ws()/.http()
    .http(NotifyApi, {publish: async ({frames}) => channels.publish(frames)})
```

`channels.publish(frames)` puts each frame on the bus in order. The memory bus delivers in-process. A shared bus (not in v1)
would reach every socket instance, including this one. It resolves once the bus accepted the frames. A batch stops at the first
failure and rejects with how many frames were accepted, so the app knows which keys to send `resync()` for.

`channels.revoke(channel, key, filter?)` ends matching subscriptions on every socket instance: it travels over the bus as
a control message. The client gets a permanent `FORBIDDEN` for each one. Use it when access is removed, for example a
user leaving a list. `filter` can match a principal-derived subscription property (§6, revocation).

In a single-runtime app, `resolve` and `snapshot` are local functions, and service X calls `channels.publish(...)`
directly with no HTTP.

### 2.5 Browser

```ts
const client = ChannelSocket.createClient({url: ""})     // same options as GGWebSocketSchema clients; lazy connect

const sub = client.subscribe(OrderListChannel, {listId}, {
    snapshot: ({orders}) => store.replaceAll(orders),
    upserted: (order) => store.upsert(order),
    removed:  ({orderId}) => store.remove(orderId),
}, {onError: err => toast(err)})                    // permanent refusal: NOT_FOUND / FORBIDDEN / NOT_AUTHORIZED
sub.state                 // "subscribing" | "live" | "stale" | "closed"
sub.onState(s => banner(s === "stale"))
sub.close()

client.subscribe(MyApprovalsChannel, {}, {snapshot: () => reload(), changed: () => reload()})
```

- One signature, `subscribe(channel, params, handlers, opts?)`, with no positional overloads, so it can be extended
  later without a breaking change.
- One wire subscription per `(channel, stable JSON of params)`, however many listeners. The last `close()`
  unsubscribes, and closing one listener never deafens another.
- **A listener added to an existing wire subscription gets the snapshot alone.** The client sends `resync`. The
  server pauses deltas for that subscription id until the snapshot goes out, then flushes them. The client hands the
  `s` frame only to listeners waiting for one; the others continue with the flushed deltas and lose nothing. N
  components mounting on a ping channel cause N fetches, not N².
- Reconnect (the existing jittered backoff) resubscribes everything, and each subscription gets a snapshot. Reserved
  protocol fields allow resume-from-position later (§8).
- A transient failure retries with jittered backoff (1 s → 30 s). A permanent one (`NOT_FOUND`, `FORBIDDEN`,
  `NOT_AUTHORIZED`, a revoke) calls `onError` once, closes the subscription and stops.
- **Versions**: when frames carry `ver`, the client drops an event whose version is lower than the last one it applied
  for that key, so out-of-order publishes don't regress state.
- **Validation failure**: an event that fails validation triggers one rate-limited resync; a dropped event would
  otherwise leave state wrong forever. A snapshot that fails validation calls `onError` with `CHANNEL_INCOMPATIBLE`, so
  the app can ask the user to reload.
- Handlers must be idempotent and order-tolerant (§5.3).

## 3. Validation: where each check happens

| Check | Where | Failure |
|---|---|---|
| Event data and key against the channel schema | **service X**, in `Channel.frame(key).event(data)`, before sending | throws in-process at the call site (stack trace, fails the test) |
| Envelope: channel name, key string ≤ 512 chars (UTF-8 bytes checked by `keyOf`), message ≤ 256 Ki chars and one JSON object with `e`, batch size (the app's contract) | **socket service**, by the app's `NotifyApi` schema (`IsChannelFrame`) and `publish()` | `VALIDATION_ERROR` to service X, before any frame is sent |
| Event data again | **browser**, through `implement` | logged, dropped, one rate-limited resync |
| Snapshot data | service X in `Channel.snapshotOf` (≤ 1 Mi chars); the socket server checks it is JSON; the browser again | throws / transient retry / `onError(CHANNEL_INCOMPATIBLE)` |

The socket service never parses a message: that would be work it doesn't need. `GGChannelFrame` is a branded type, so
code can't hand-assemble a frame that skips the encode-time check without a cast.

## 4. Bus (private to the socket service)

```ts
export interface GGChannelBusMessage {
    data: string                        // the encoded frame body; never parsed by the bus
    meta?: Record<string, string>       // headers and, later, a bus-assigned position
}

export interface GGChannelBus {
    /** Fan out to every current subscription of `subject` in every socket instance. Ephemeral. Resolves once accepted. */
    publish(subject: string, message: GGChannelBusMessage): Promise<void>
    subscribe(subject: string, handlers: {
        message(message: GGChannelBusMessage): void
        /** Messages may have been lost (connection dropped or dead, server-side unsubscribe, slot migration). The bus
         *  resubscribes by itself; `whenLive()` confirms the new subscription. */
        gap(): void
    }): {whenLive(): Promise<void>; close(): void}
}
```

- **Fan-out, not queue**: nothing is stored or retried.
- **FIFO per subject from one publisher connection.**
- **At most once, with gap detection.** `whenLive()` resolves once every publish accepted from then on is delivered,
  and rejects after 5 s.
- Messages are objects, not bare strings, so a third-party bus doesn't break when metadata or positions are added.
- **Subject format**: `{prefix}:v1:{channel}:{key}`. A shared bus must require a `prefix`, so apps or environments
  sharing one Valkey can't receive each other's frames; kratt uses `kratt:ws:` today. `v1` lets a
  rolling deploy change the format deliberately rather than by accident.
- `GGChannelMemoryBus`: one process. **v1 ships only this adapter** (owner's decision): one socket instance needs
  nothing more, and tests with several instances use the runner-brokered bus (§9).
- **A Redis/Valkey bus is not in v1.** `GGChannelBus` is public, so it can be added later, as a grest-ts package or as
  app code, without any other change. Whoever builds it must meet these requirements, learned from kratt's
  `ValkeyPubSub` and the reviews:
  - one publisher connection and one subscriber connection per instance, or **one subscriber connection per shard**
    in sharded mode;
  - `whenLive` = the `SUBSCRIBE`/`SSUBSCRIBE` reply;
  - on connection close, a gap for every subject on it, then a resubscribe on `ready`;
  - **the bus pings its subscriber connections** every 10 s, and a missed `PONG` (3 s) counts as a close and a gap.
    A connection that only receives has no traffic of its own, so a half-dead TCP link would otherwise lose events
    silently for hours;
  - kratt's hard-won settings (no offline queue, no auto-resubscribe, bounded command timeouts);
  - subscribe batches of ≤ 1000 subjects.
  - **cluster mode needs sharded pub/sub** (`SPUBLISH`/`SSUBSCRIBE`). Classic `PUBLISH` in a cluster goes to any node
    and is relayed to the others over separate links. That breaks per-publisher FIFO, and with it the ordering
    argument in §5. A server-pushed `sunsubscribe` (the slot moved) is a gap. Without sharded pub/sub (verify
    ElastiCache Serverless), pin every publish to one node. Single-node Redis uses classic pub/sub as is.
- The interface being public also means an app *could* give every service its own bus and publish directly. That is
  not the default, and the docs don't recommend it: it makes every service depend on a shared Redis.

Not built on `@grest-ts/events`: that package has queue semantics (each queue gets each message once, kept and
retried), but here every socket instance must see every message for the keys it holds, with nothing kept.

## 5. Ordering: snapshot, then deltas, nothing lost

### 5.1 Join of connection C to key K at socket instance G

Each subject on G has an **epoch** that increments on every gap. Membership is per **(connection, subscription id)**,
not per connection.

1. `resolve(channel, params)` → K.
2. Subscribe K on the bus if G has no subscription yet, then **always** await the current epoch's `whenLive()`
   (moment L). This holds even when the subject already exists, because its connection may be in a gap right now.
3. Add (C, id) to K's members in state **seeding**, with an empty queue Q, tagged with the epoch. Messages for K go to
   Q. Respond `{key: K}` to C; the client ignores `e` frames for this id until its first `s` frame.
4. Call `snapshot(channel, K)` (moment R > L, after step 3). The answering service reads its state at T ≥ R.
5. If the epoch is still the same, send the snapshot frame, flush Q in order, and mark the member **live**. If a gap
   came in between, discard this read and repeat from step 2.

After every `await` (`resolve`, `whenLive`, `snapshot`), G re-checks that the connection is open and the id is still
wanted. If not, it stops, and closes the bus subscription when no members are left. Ids increase per connection, and
a reused id is rejected.

### 5.2 Why nothing is lost

Take a state change W whose delta D is published after W commits.
- If W committed before T, the snapshot contains W's effect. D may also arrive, so C sees it twice. Handlers
  tolerate that.
- If W committed after T, D is published after T ≥ R > L, so the bus delivers it to G. C is already a member, so D
  goes to Q or is delivered live, after the snapshot.

`resolve` and `snapshot` must be separate calls: a combined call would read state before the subscription is live.

The argument rests on three assumptions, which the README states as rules:
1. **The state change commits before the publish.**
2. **Snapshot reads are strongly consistent** with the commit store. A read from a replica, a cache, or DynamoDB's
   default eventually consistent read can return state from before R, and then a delta published before L is missing
   from both the snapshot and the queue. kratt runs on DynamoDB, so its snapshot reads must use `ConsistentRead`.
3. **The bus delivers in per-publisher FIFO order**: single-node Redis, or sharded pub/sub in a cluster (§4).

**The HTTP publish leg doesn't weaken this**: "published" means accepted onto G's bus, and the app sends it after
the commit. **Rule for the app** (README): frames for one key are sent one after another, each after the previous
one was accepted, or in one batch. Two parallel HTTP requests can overtake each other.

### 5.3 What handlers must tolerate (README)

- **Duplicates**: deltas published between the join and the snapshot read.
- **A transient regression during the flush**: the state converges because Q holds every delta in order. Use
  replace or upsert, never increment.
- **No order across publishers, or across concurrent requests in one service.** Two requests that commit W1 then W2
  can publish D2 before D1, and this is the common case, not an edge case. The answer is `Channel.frame(key, {version})`:
  the client drops an event older than the last one it applied for that key. Use the entity's version or `updatedAt`.
  A single serialized writer per key is the alternative.

### 5.4 Resync and coalescing

- **Resync** = steps 2–5 for an existing member. Triggers:
  - server-side: a bus gap, a slow consumer recovering, a queue overflow, or a publisher's `resync()` frame;
  - client-side: a listener added, or a validation failure.

  **A client-initiated resync re-runs `resolve` first**, so a user whose access was removed gets `FORBIDDEN` instead
  of a fresh snapshot. Server-side resyncs don't call `resolve`.
- **Rules that keep resyncs safe and bounded:**
  - a resync on a member that is already seeding is a no-op, which keeps its queue intact;
  - at most one resync is in flight per member;
  - client resyncs are rate-limited per connection (default 10/s);
  - repeated queue overflow backs off and, after 3 tries, ends in an `x` frame with a transient error.
- One snapshot read serves every member of K in the same epoch that entered *seeding* before the read was requested.
  A member that started seeding later waits for the next read.
- After a gap, resyncs are spread over `resyncSpreadMs` (5 s). The hook queue has a cap and a deadline, so real
  recovery time is roughly subscriptions ÷ (`hookConcurrency` × snapshots per second). The README states this
  honestly; for example 250k subscriptions at 64 × 50/s ≈ 80 s.
- `snapshot` takes no principal. Everything published to K reaches every member of K, so K's state must not depend
  on who asks: per-user views use per-user keys.

## 6. Failure modes

| Failure | What happens | Visible as |
|---|---|---|
| Publish fails or times out (outcome unknown) | Don't retry the frame blindly: a late original plus a retry can arrive out of order. Send `Channel.frame(key).resync()` once the socket service is reachable, so every subscriber re-fetches. | app log, HTTP client metrics |
| Socket service down when service X publishes | As above; subscribers also resync when they reconnect | app log |
| Service X crashes between commit and publish | Delta never sent; repaired at the next resync of K. Channels are a dual write: must-deliver updates publish from a `@grest-ts/events` outbox (one example channel does) | — |
| (Future Redis bus) subscriber connection half-open | Ping times out → gap → resubscribe → resync | `channel_bus_gaps_total{reason="ping"}` |
| Gap while a member is seeding | Epoch changed → discard that read, wait for the new `whenLive`, read again | `channel_resyncs_total{reason="gap"}` |
| Bus down at subscribe | `whenLive` rejects → `SERVER_ERROR` → client retries with backoff | `channel_subscribe_total{result}` |
| Bus connection drops | gap → resubscribe → spread resync of each subject's members | `channel_bus_gaps_total`, `channel_resyncs_total{reason}` |
| `resolve`/`snapshot` backchannel down | subscribe `SERVER_ERROR`, or an `x` frame → client retries | `channel_hook_calls_total{hook,result}` |
| Slow snapshot, queue grows past `maxQueuedBytes` (default 1 MiB per member) | drop queue, discard that read, re-request with backoff; after 3 tries an `x` frame | `channel_resyncs_total{reason="overflow"}` |
| Slow consumer (`bufferedAmount` > 1 MiB) | stop sending, mark stale; below 256 KiB resync its subscriptions **one at a time**; still above after 30 s close | `channel_frames_dropped_total{reason}` |
| Snapshot larger than the free send buffer | checked **before** sending: wait for drain, so a large snapshot can't loop between stale and resync | — |
| Access removed while subscribed | `channels.revoke(channel, key, filter?)` ends it on every instance; otherwise the next client resync or reconnect re-runs `resolve` | `channel_revokes_total` |
| Old browser bundle | event failure → one rate-limited resync; snapshot failure → `onError(CHANNEL_INCOMPATIBLE)` | client log |
| Socket instance crash or deploy | clients reconnect (jitter) and resubscribe; server closes spread over `teardownSpreadMs` | `connections_total` |
| Unknown channel or refused key | `NOT_FOUND`; **no bus subject created** | `channel_subscribe_total{result="NOT_FOUND"}` |
| Typed `.ws()` push fails (any socket) | logged once and counted, awaited or not | `GGWebSocketMetrics.pushFailures` |

No periodic re-init is built in. A lost message is detected and resynced (bus gap, dead connection, slow consumer,
or a publisher's `resync()`), or it was never sent (the dual-write case above).

Bounds:
- A bus subject exists only for a resolved key with at least one local member, and is dropped on the last leave.
  A late `SUBSCRIBE` reply for a subject that has no members left closes it.
- `maxSubscriptionsPerConnection` 256 and `maxPendingPerConnection` 32.
- `hookConcurrency` 64 per socket instance, with a capped queue that has a deadline. This caps the reconnect storm's
  load on the backchannel.
- Queues are bounded in bytes, not frames (1000 × 256 KiB would be 256 MiB). `maxSnapshotBytes` defaults to 1 MiB;
  large state belongs in a ping channel plus a paged HTTP fetch.
- No per-message DB work: a delta is one string concatenation plus one `ws.send` per local member.

**Revocation** has three layers:
1. `resolve` at subscribe, after every reconnect, and on every client-initiated resync.
2. `Channel.frame(key).revoke(tags)` ends matching subscriptions on every instance, ordered after the key's earlier
   events, and refuses subscribes whose resolve was still running when it arrived.
3. `onConnection(conn => conn.closeAt(tokenExpiry))` to bound a connection's lifetime.

`filter` matches a value the app attaches in `resolve` (for example `{userId}`), so "remove user U from list 42"
doesn't cut off everyone else on list 42.

## 7. Scale limits (estimates; phase 2 benchmarks them)

| Dimension | Rough limit | Note |
|---|---|---|
| Connections per socket instance | 10–50k | `ws` memory, heartbeats |
| Subscriptions per instance | ~10⁶ | ~200–300 B each |
| Fan-out | 200–500k frames/s per core | one shared string, `ws.send` per member |
| Hot key | M local members × r msg/s sends | coalesce at the publisher |
| HTTP publish | thousands of frames/s per publisher | batching amortizes the hop |
| Redis (future bus) | 0.5–1M publishes/s per shard | sharded pub/sub scales with shards |

**Not in v1, and none of them needs a breaking change to add later:**
- **Resume from a per-key position** (Centrifugo/Ably style). The client would resubscribe with its position and get
  no snapshot when nothing changed. It cuts reconnect cost to actual churn, and costs a Redis `INCR` per publish. The
  protocol reserves the fields (§8), so it is added when reconnect load hurts.
- **Signed subscription tokens** (Pusher/Centrifugo style). The socket service would check them locally, so
  reconnects make no backchannel call. This would be an alternative to `resolve`, added as an option.
- **Presence**. The server exposes local member join/leave per key, so presence can be layered on later.
- **Conflation** of repeated ping frames per member, as an opt-in per channel.
- **Binary encodings** (msgpack). Frames carry a version, so an encoding marker can be added.

**Non-goals**: durable history, per-subscriber filtering of one key's events, client→server messages on the channel
socket (use HTTP), and a grest-ts-defined publish or backchannel contract.

## 8. Wire protocol (channel socket, framework-owned)

The handshake sends `lv` (channel protocol version, `1`) in the connect query; v1 servers don't check it yet.

| Dir | Method | Payload |
|---|---|---|
| c→s | `subscribe` | `{id, channel, params}` → `{key}` (sent after the member is added, before its snapshot) |
| c→s | `unsubscribe` | `{id}` (also cancels a pending subscribe) |
| c→s | `resync` | `{id}` (re-runs `resolve`) |
| c→s | `flush` | `{}` → `{}`: a round trip; every frame sent before the answer has arrived (the testkit's `settle()` uses it) |
| s→c | `e` | `{t, k, m, h?}`: one string per bus message per instance, sent **once per connection** while any of its ids on K is live |
| s→c | `s` | `{i, k, a?, d?}`: the snapshot, only to the asking connection. `a` when the server resynced on its own (gap, publisher resync, slow consumer): it replaces every listener's state, not only a newly added listener's |
| s→c | `q` | `{i, m, h?}`: an event queued while subscription `i` waited for its snapshot, sent right after it |
| s→c | `x` | `{i, error, permanent}`: permanent (`NOT_FOUND`, `FORBIDDEN`, revoke) ends the subscription and calls `onError`; transient → the client retries `resync` with backoff |

**Reserved now, unused in v1**: the field names `p` (position) and `ep` (epoch) in `e` and `s` frames, and `since`
in `subscribe`, for resume.

**Forward-compatibility rules**, tested and documented as a stable spec so mobile and other-language clients can
implement it:
- Clients ignore unknown frame types and fields.
- The server answers an unknown request method or field with a typed error, never by closing the socket.
- The publish envelope (`IsChannelFrame`) carries a version (`v: 1`) and the bus subject a format version (`v1`); the
  socket frames `e`/`s`/`q`/`x` don't, so a breaking change to them needs a new protocol version (`lv`). Headers
  (`h`) pass through untouched.

Frames go out through a new internal `GGSocket.sendFrame(frame)` in `@grest-ts/websocket/internal`. The client routes
`e` frames by `(t, k)` to its ids, and `s`/`x` frames by `i`. It ignores `e` for an id until that id's first `s` after
each (re)subscribe or resync.

## 9. Testkit (part of this work, not a follow-up)

**What works with the existing testkit, no new code:**
- **One runtime doing everything**: its in-memory bus is in-process, so publish → socket → test client just works.
- **Separate socket runtime + app runtime** (kratt's shape). The publish leg (`NotifyApi`) and the backchannel are the
  app's own HTTP contracts, so the testkit router already handles them:
  - `NotifyApi.spy.publish` asserts that service X published;
  - `ChannelBackchannelApi.mock.resolve` / `.mock.snapshot` choose answers without the real service;
  - `@mockable` + `mockOf` reach what the hooks call.

  The socket runtime's bus is in-memory, so this shape needs neither a broker nor Redis.
- **Time**: `closeAt` and any business timers use `GGLocator.setTimeout`, so `GGTest.clock.advance()` drives them.
  Transport timers (resync spread, drain polling) stay on real time, per the clock rules.
- **Auth**: the test client connects with the test context's wires, as `callOn(SocketApi)` does today.

**What is built:**
1. **A feed**: `ctx.callOn(ChannelSocket).subscribe(channel, params?)` wraps the real browser client, so tests run the
   same code browsers do. It resolves after the snapshot and rejects with the typed error (`NOT_FOUND` etc.).
2. **`feed.settle()`**: a barrier for "nothing arrived" assertions, which the security tests need. It waits until
   the bus has delivered everything published so far, then does one round trip on the feed's socket (which is FIFO).
   Absence tests then neither sleep nor pass for the wrong reason.
3. **A test broker bus**, only for tests with several socket instances (`{socket: [SocketRuntime, SocketRuntime]}`).
   In-memory buses in two workers can't see each other, so the runner acts as the bus, like `GGEventsServer` does
   for `@grest-ts/events`. It also lets a test cause a bus gap (`t.channels.gap()`) to check that subscribers
   resync.

**What is unit-tested instead**: the server's state machine (seeding/live/stale, coalescing, queue overflow, slow
consumer) with fake sockets, and the client's refcount/resync/backoff. Those cases are hard to provoke end to end,
and this follows the testkit rule: unit tests for logic with many cases.

```ts
const t = GGTest.startWorker({app: AppRuntime, socket: [SocketRuntime, SocketRuntime]})

test("an upsert reaches a subscriber on the other socket instance, after the snapshot", async () => {
    const feed = await alice.callOn(ChannelSocket).on(t.socket[1]).subscribe(OrderListChannel, {listId: 1})
    expect(feed.snapshot).toEqual({orders: []})
    await alice.orders.create({listId: 1, title: "a"})
        .waitFor(feed.expect.upserted.toMatchObject({title: "a"}))
})

test("nothing reaches another list", async () => {
    const feed = await alice.callOn(ChannelSocket).subscribe(OrderListChannel, {listId: 2})
    await alice.orders.create({listId: 1, title: "a"})
    await feed.settle()
    expect(feed.received).toEqual([])
})
```

- The feed has `.snapshot`, `.received` (events in order), `.expect.<event>` (an `IGGTestWith` for `.waitFor`, with
  `toMatchObject`/`times`) and `.settle()`.
- Ordering test: a mocked snapshot that publishes a delta before returning. The subscriber must get it after the
  snapshot.
- Gap test: `t.channels.gap()` while a member is seeding. It must still get every delta.
- Revocation test: `channels.revoke(...)` makes `feed` reject with `FORBIDDEN`, and nothing arrives after it (`settle()`).
- Out-of-order test: two versioned frames published in reverse; the feed applies only the newer one.
- Canonical-key golden vectors (unicode, numbers, extra fields), shared by the publisher and resolver tests.
- kratt's socket comp tests move from `callOn(SocketApi)` plus hand-checked `onOrgTopic` payloads to feed assertions
  with typed events.

## 10. Package layout

```
packages-libs/channels/            @grest-ts/channels
  src/channel/      GGChannel, frames/keys/snapshots, IsChannelFrame/IsChannelKey/IsChannelSnapshot     (browser)
  src/client/     GGChannelClient                                                                   (browser)
  src/schema/     GGChannelSchema (path + use), the fixed GGChannels duplex contract                    (browser)
  src/server/     GGHttp.channels augmentation, gateway (subjects, members, seeding/live/stale), connection policy
  src/bus/        GGChannelBus, GGChannelMemoryBus
  src/GGChannelMetrics.ts
  testkit/        broker bus, callOn(ChannelSocket) feed
  README.md
packages/http/websocket/            sendFrame/bufferedAmount (internal), push-failure log + metric, teardown spread;
                                    GGSocketBroadcast + README-broadcast.md deleted, migration recipe in the README
examples/grest-test/src/channels/       the acceptance app: single-runtime + separate socket service ×2;
                                    tests in examples/grest-test/test/channels.test.ts
.claude-plugin/grest-ts/skills/     channels package docs, websocket sync, SKILL.md table, scalability-review line
```

It is a new package because publishers and services must be able to use channels without pulling in `ws` or a socket
server, and because "push to an audience" is a different concept from "one duplex connection". The layout follows
`events` + `events-aws`.

The scalability-review line (`references/grest-ts.md:37-38`) is stale on both counts. There is a broadcast API, and
the client backoff has jitter (`reconnectConnector.ts:327`). The new line points at `@grest-ts/channels` for
cross-instance push.

## 11. Existing pieces

- **`GGSocketBroadcast`: deleted in this PR** (owner's decision): one way to push to an audience. Its use case is a
  channel without a key, an in-process `GGChannelServer` with the memory bus, and local hooks. The websocket README gets a
  migration recipe, and `examples/grest-test`'s `BroadcastSocketService` is migrated. kratt's ~10 VM-relay plugins
  migrate when kratt bumps grest-ts: one keyless channel per plugin and one `.channels()` per relay, which also means one
  socket per relay instead of one per plugin.
- **Extendable contracts: unchanged.** A standalone socket service no longer needs to forward typed frames it has no
  contract for, because audience push goes through channels. The "relay pre-validated frames" idea is not built.
- **Typed duplex `serverToClient`: unchanged**, for per-connection messages in the process holding the connection.
- **`@grest-ts/events`: unchanged**, and is the outbox for must-deliver updates.

## 12. kratt mapping (kratt's own PR, after grest-ts ships)

| kratt today | Becomes |
|---|---|
| socket-server `SocketApiHandler`, `topics.ts`, `pubsub/*` | `.channels(KrattChannels, {bus, resolve, snapshot, onConnection})`. Pending maps, `whenSubscribed` and `dispatch` are deleted. |
| `NotifyApi` with 4 typed-per-kind methods | Same service, one method: `publish({frames: IsChannelFrame[]})`. hub, cron and hub-vm-compose encode with the channel and call it. |
| `SocketBackchannelApi.{authorizeWorkspace, authorizeOrgTopic, requestInit, requestOrgTopicInit}` | `resolve` + `snapshot` on the same backchannel. Hub dispatches to the plugin channels registered through its `GGPoint`. `orgMember` stays as it is. |
| `orgTopic {plugin, key, event: IsUnknown}` + per-plugin hand-parsing | Typed channels per plugin (`flows.run`, `approvals.mine`, …). The envelope disappears. |
| Init broadcast to every subscriber (N² across a user's tabs) | Snapshot to the asking connection only |
| `SocketClient.ts`: refcount, replay, generations, re-seed, 5-min heartbeat | `KrattChannels.createClient(...)` + `client.subscribe(...)`. Ping channels' `snapshot()` replaces `onReconnect`. |
| `ValkeyPubSub` | The memory bus (kratt runs one socket-server instance). Running N instances again needs a Redis `GGChannelBus` (§4 lists its requirements): a later grest-ts package, or kratt porting `ValkeyPubSub` to the interface. |
| VM-relay plugins' `GGSocketBroadcast` sockets + `onRequestSnapshot` | Keyless channels on one in-process `.channels()` per relay (required: `GGSocketBroadcast` is deleted) |

**Deployment: unchanged.**
- socket-server is still its own environment: 1 instance with an in-memory bus.
- **Until a Redis bus exists, socket-server must stay at 1 instance** (`eb_scaling.ws.max = 1`). Today's code can
  run N instances through Valkey; this temporarily removes that option.
- hub and cron still talk only HTTP to socket-server, with the same internal token and hosts.
- No new secrets, tables or infra. The one-time cost: socket-server, hub and the UI ship together, and open tabs
  reload once.

## 13. Decisions

Revision 4 applies three independent reviews (industry comparison, future lock-in, correctness adversary) and the
owner's answers:

| Question | Decision |
|---|---|
| Resume from a per-key position | Reserve the protocol fields now (§8); build it later when reconnect load hurts |
| Revocation | A client resync re-runs `resolve`, plus `channels.revoke(channel, key, filter?)` |
| Publish failures and ordering | `Channel.frame(key).resync()` plus an optional per-key `version` that the client compares |
| Signed subscription tokens | Later, as an option; the forward-compatibility rules keep the door open |

Applied from the reviews without needing a decision:
- per-subject epochs, so a join or resync during a gap can't lose events;
- requirements for a future Redis bus (pinging, prefix, sharded pub/sub, per-shard connections);
- membership per subscription id;
- re-checking after every await;
- defined error paths;
- byte-bounded queues and a snapshot pre-check;
- an exact canonical-key spec with golden vectors;
- a versioned subject format;
- versioned frames with pass-through headers;
- forward-compatibility rules;
- a per-listener snapshot on listener add;
- subscription state;
- the strong-consistency and dual-write rules.

Owner's decisions on the remaining questions:

| Question | Decision |
|---|---|
| `GGSocketBroadcast` | Deleted in this PR, with a migration recipe |
| Static `permission` on channels | Dropped; access is checked in `resolve` |
| Channel registry or dispatch helper | None at first; reversed in revision 6: `Channel.handle()` + `GGChannelRouter` (§15) |
| Tests with several socket instances | The test runner acts as the bus |
| Redis/Valkey adapter | Not in v1 at first; reversed in revision 6: `@grest-ts/channels-redis` ships (§15) |
| Package name | `@grest-ts/channels` (`GGChannel`, `GGChannelServer`, `GGChannelSchema`, `.channels()`) |

## 14. Phase 2 work list

1. websocket: `sendFrame`/`bufferedAmount` (internal), push-failure log + metric, teardown spread.
2. `@grest-ts/channels`: channel + frames, client, schema, server, memory bus, metrics, README.
3. Delete `GGSocketBroadcast`; migrate `examples/grest-test`'s `BroadcastSocketService`; add a README migration
   recipe.
4. Testkit: broker bus, `callOn(ChannelSocket)` feed.
5. Unit tests: canonical keys and frames, the server state machine (seeding/live/stale, coalescing, overflow, slow
   consumer), client refcount/resync/backoff.
6. `examples/grest-test` (channels): both deployment shapes; ordering, authorization, revoke, versioned out-of-order, cross-instance,
   gap-during-seeding and slow-consumer tests; one channel published through a `@grest-ts/events` outbox.
7. Skill docs under `.claude-plugin/` and the scalability-review line.


## 15. Revision 6: after the intent review

Five independent reviews checked the built code against the intent (requirements audit, kratt as consumer, a new
user's first app, the guarantees above, the tests). Owner's decisions and what changed:

| Topic | Decision / change |
|---|---|
| Several socket instances | `@grest-ts/channels-redis` ships (iovalkey; sharded pub/sub in clusters, gaps on disconnect, ping, `whenLive` from the subscribe reply). Without it a publish never reaches another instance's subscribers; tests share the memory bus through the runner only. |
| `GGSocketBroadcast` | Stays deleted. |
| Server side per channel | Typed: `Channel.handle({resolve(params, principal), snapshot(key)})`. `GGChannelServer({channels, principal})` in-process; `GGChannelRouter` behind an app's backchannel when the socket server is separate. String hooks stay for the socket side of a split. |
| Versions | Per entity: `frame(key, {version: {id, v}})`; the client keeps the last version per id, reset only by a snapshot that replaces every listener's state. |
| Keyless / param-less channels | `frame()`, `keyOf()`, `subscribe(Channel, handlers)` take no placeholder argument. |
| Client | `reconnect()`, `onConnection(state)`; a socket that gives up ends subscriptions with `onError`; params matched canonically; a wire is dropped a microtask later (remounts reuse it); a retried subscribe unsubscribes the id it replaces. |
| Trust boundary | `publish` checks every frame before sending any; an event must be one JSON object with `e`; `gg-` names are reserved in headers and revoke tags (`r`); unknown controls are ignored; snapshot data must be JSON. |
| Revocation | Revokes go on the key's subject (ordered with its events) and on the shared revoke subject (for subscribes still in resolve and instances without the key). A gap on the revoke subject makes in-flight subscribes retry and every subscription resync, which re-runs resolve. A subscribe waits until the revoke subscription is live. |
| Deadlines | Hooks (`hookTimeoutMs`) and going live (`liveTimeoutMs`) fail transiently instead of hanging a subscription. |
| Slow consumers | `highWaterBytes` (4 MiB) must hold a full snapshot plus a full queue; a subscription's own sync frames don't mark its connection slow. |
| `closeAt` | One deadline per connection, re-armed in steps past Node's ~24.8-day timer limit. |
| Strict permission mode | The channel protocol is framework-owned: its socket methods need no `permission` and don't switch strict mode on. |
| Testkit | `t.channels.publish` / `gap` (selector extension, test actions), `feed.reconnect()`, feeds closed after each test, a runtime that stopped no longer blocks the test bus. |
| Not done | An `@grest-ts/events` outbox example; a per-instance cap on subjects; extendable event contracts per plugin (kratt keeps one channel per plugin, or an `IsUnknown` escape hatch); a snapshot throttle for expensive snapshots. |

## 16. Revision 7: review round 3

A bug review of revision 6, an adversarial review of `channels-redis` against a real Valkey cluster, and a trial
migration of kratt's push paths. What changed:

| Topic | Change |
|---|---|
| One sync per subscription | A sync in flight is never joined by a second: a request meanwhile makes it read again. Two syncs on one subscription could clear each other's queue. |
| Lost revokes | After a gap on the revoke subject a subscription stays stopped until the client's resync re-runs `resolve`; a publisher's resync, a bus gap or a drained slow connection no longer revive it. A client resync is checked against the revoke log like a subscribe. |
| A revoke during `resolve` | The subscribe (or resync) retries instead of failing with `FORBIDDEN`, so a revoke followed by a re-grant can't refuse it for good. |
| Two subscriptions of one connection on one key | An event queued for one that the connection already got as an event for the other is marked (`r`) in `q`; the client gives it only to the listeners the snapshot set. |
| Versions | Never reset by a snapshot. `snapshotVersions` on the channel reads the versions a snapshot holds, so a late event older than the snapshot is dropped. At most 10,000 ids per subscription, least recently changed forgotten first. |
| Params | Params `resolve` can't parse are `VALIDATION_ERROR` (permanent), not a retried `SERVER_ERROR`. |
| Client after the socket gave up | `onError` gets the handshake's own error (e.g. `NOT_AUTHORIZED`); the next `subscribe` opens a new socket. |
| Unknown event names | Ignored by the client (a newer server), not a validation failure. |
| Testkit | Feeds opened outside a test (`beforeAll`) live until the suite ends; only a test's own feeds close after it. |

Owner's decisions on the gaps the kratt migration found, built in this revision:

| Gap | Change |
|---|---|
| Mocks around a subscribe in tests | `callOn(schema).subscribe(...)` is a test action: `.with(mockOf(...))` answers its `resolve` and `snapshot`, and stays until the feed closes, so later resyncs and resubscribes see it too. |
| Plugins adding events to a channel | `Channel.extend(name, {events})`: a typed sibling sharing the channel's key, params, `resolve` and wire subscription; its events travel as `{name}:{event}`; its `snapshot` handler fires without data on every (re)sync. |
| Bounding staleness | `sub.resync()`, and `resyncEveryMs` on subscribe (jittered). |
| Publish, or resync on an unknown outcome | `publish(frames).orResync()` on `GGChannelServer` or `GGChannelRemotePublisher` (both `GGChannelPublisher`): never fails the operation that committed; a batch with a revoke fails as is. |

Still not done: an `@grest-ts/events` outbox example; a per-instance cap on subjects; a snapshot throttle for
expensive snapshots; revoking one user on every key; a React hook (react-kit).

Round 4 (a review of the above, a randomized test, Redis fault injection in CI):

| Topic | Change |
|---|---|
| A gap or queue overflow during a listener-only resync | The next snapshot replaces every listener's state (`a`), not only the new listener's. |
| Recovery after a gap on the revoke subject | The re-checks the server asks for don't count against `clientResyncsPerSecond`. |
| A transient failure on the client | Every listener waits for the next snapshot, so whichever comes first repairs all of them. |
| `resyncEveryMs` with several listeners | A listener skips its timed resync when the subscription had a snapshot within half the period. |
| `channels-redis` `close()` then `start()` | Subjects still subscribed get a gap on close and are subscribed again on start. |
| Randomized test | `simulation.test.ts` drives two servers and three clients through random subscribes, publishes (out of order), lost messages and outages, revokes, resyncs, slow and dropped connections; once settled every listener holds the stored state or is closed for lack of access, and nothing leaks. 200 seeds, about 3 s; `GG_CHANNELS_SIM_SEEDS` runs more. |
| Redis fault injection | CI starts a 6-node Valkey cluster (`scripts/valkey-cluster.sh`). Cluster tests kill a subscriber or publisher connection, move a slot and fail over, and check a gap followed by recovery. |
| Known limits | A mock held by a test subscribe expects one call by default: `.atLeastOnce()` for feeds that resync. Feeds opened in a nested describe's `beforeAll` close when the top-level suite ends. |

From kratt's migration cleanup (kratt#2484):

| Gap | Change |
|---|---|
| Redis only where scaled out | `GGChannelRedisConfig(name, {optional: true})`: the host resource is optional; `newBus()` returns a `GGChannelOptionalRedisBus` that picks Redis or the memory bus at `start()` and moves earlier subscriptions to it. The resource schemas are exported. |
| A producer per watched key | `watch(key)` on a channel handler (and `watch(channel, key)` on the remote config, `router.watch`): called when the server opens a key's subject on this instance, its result when the subject closes. Per instance, best effort, errors logged. |
| Late listeners without snapshot data | A listener of an extension, or of a channel without a snapshot, that joins a live subscription is synced locally: its `snapshot` handler fires without data and no resync goes to the server. |
