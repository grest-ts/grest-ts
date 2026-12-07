# Channels (`@grest-ts/channels`): keyed, cross-instance, typed push to browsers

The package README (`packages-libs/channels/README.md`) is the user documentation; this document explains the design
behind it and the guarantees it rests on. Where the two disagree with the code, the code wins.

**Terms**:
- **channel**: the typed definition, a name plus key, events and an optional snapshot (`GGChannel`). The word other
  frameworks use for the same thing (Phoenix, Pusher, Ably, Laravel, ActionCable). `@grest-ts/events` already uses
  "topic" for durable topics.
- **key**: which audience of a channel, for example one list or one user.
- **subject**: the bus-level string for one channel + key, `{prefix}:v1:{channel}:{key}`. Internal to the socket server.
- **wire subscription**: one subscription id on the socket, shared by every listener of the same channel + params in
  one client.

## 1. What it solves

`@grest-ts/websocket` is a typed connection between one browser and one server process: handshake, wires, typed calls
both ways, heartbeat, reconnect. It has no "subscribe to X", no keys or audiences, nothing across instances, and no
"current state first". An app that needs "push to user X / resource Y across instances" otherwise builds that layer
itself: a subscribe protocol, key naming, a pub/sub fan-out between instances, and a browser client with refcounts,
replay and resync. Hand-built versions tend to share the same problems:
- events typed as unknown and parsed by hand on each side;
- a fresh state broadcast to every subscriber when one joins (N² refetches across one user's tabs);
- silent loss, patched over with a periodic re-fetch;
- race handling between "load the state" and "apply the changes" written again in each app.

`@grest-ts/channels` standardizes that layer **on top of** the websocket package: it reuses its socket server,
handshake, wires, heartbeat and reconnecting client.

grest-ts ships **building blocks, not a channels service**: the channel definition, opaque frames, the socket side
(`GGChannelServer` + `.channels()`), the browser client, the bus interface with an in-memory bus, a Redis/Valkey bus
(`@grest-ts/channels-redis`), and the testkit. The app wires its own HTTP legs and decides which runtime holds the
sockets.

## 2. Shape

```
service X ──(app's HTTP: publish {frames})──────> socket service ──(socket)──> browser
    │  encodes + validates with the channel         │  opaque: never parses event data       validates again
    │                                               │  N instances: a shared bus (Redis) between them
    └──(app's HTTP: backchannel resolve/snapshot)<──┘  1 instance: in memory
```

In a single-runtime app both HTTP legs disappear: `GGChannelServer({channels, principal})` calls each channel's typed
handler in-process, and services publish through the server directly (README § 1). Handlers can also be added after
construction (`server.handle(...)`), for modules that compose later; a subscribe before that is
`CHANNEL_INCOMPATIBLE`, as for an unknown channel. README § 3 shows the split shape.

| Piece | Owner | Knows the event schemas? |
|---|---|---|
| `GGChannel`: name, key, params, optional snapshot, typed events; encodes frames | grest-ts (shared, browser-safe) | it *is* the schema |
| `Channel.handle({resolve, snapshot, watch?})`, `GGChannelRouter` | grest-ts; the app writes the handler | yes |
| Publish transport to the socket service | **app**: its own HTTP contract carrying `IsChannelFrame[]`; `GGChannelRemotePublisher` wraps the call | no (opaque envelope) |
| Backchannel for `resolve`/`snapshot` | **app**: its own HTTP contract; a `GGChannelRouter` answers it | the answering side does |
| `GGChannelServer`: keyed fan-out, bus subscription per key, snapshot-then-events ordering, resync, slow consumers, revokes | grest-ts | **no** |
| `GGChannelBus`: memory, or Redis/Valkey in `@grest-ts/channels-redis` | grest-ts, private to the socket service | no |
| `GGChannelClient`: wire subscriptions, reconnect, resubscribe, versions, validation | grest-ts (browser) | yes |

What grest-ts does **not** do: define a service, a publish endpoint, a backchannel contract or a principal type.

### Compared with other frameworks

| Concept here | Phoenix Channels | Socket.IO | Laravel Broadcasting | Centrifugo |
|---|---|---|---|---|
| Channel + key | topic `"room:42"` | room | channel `orders.{id}` | channel |
| `resolve` (authorize) | `join/3` | middleware | channel auth callback | subscribe proxy |
| HTTP publish to the socket service | `Endpoint.broadcast` (in-process) | emitter | Pusher/Reverb HTTP API | HTTP publish API |
| Bus between socket instances | PubSub + Redis adapter | redis-adapter | Redis | Redis/NATS engine |
| Snapshot on subscribe | join reply | app-built | app-built | history recovery |

What grest-ts adds: channels typed and validated where the data is produced and where it is consumed, and a stated
ordering guarantee between the snapshot and the events (§ 5), which most of these leave to the app.

The acceptance test for generality is the example app in `examples/grest-test` (orders per tenant, notices per user),
run in both shapes: one runtime, and a separate socket service with two instances.

## 3. The channel and its frames

The API is in README § 1. Design points:
- `events` is an ordinary `GGContractClass` whose methods have `input` only, so existing event contracts are reused
  and validated by the contract executor. `snapshot`, `resync` and `revoke` are reserved event names.
- `params` (what the browser names) and `key` (what publishers address) are separate so that a key can contain what
  only the session decides (a tenant, a user); `resolve` maps one to the other.
- `extend(name, {events})` gives another module typed events on a channel it doesn't own. It shares the channel's
  key, params, `resolve` and wire subscription; its events travel as `{name}:{event}`, and its listeners' `snapshot`
  handler fires without data on every (re)sync (README § Events from another module).
- `watch(key)` on a handler runs when a key's subject opens on this instance and its result when the subject closes:
  per instance and best effort (README § 1).

**Canonical key.** A publisher and a resolver that serialize a key differently lose events silently, so the format is
exact (`canonicalKey.ts`, frozen by golden vectors in `GGChannel.test.ts`):
- parse with the key schema first, which strips extra fields (`keyOf(order)` with a whole order gives the resolver's key);
- JSON with object keys sorted by UTF-16 code unit after NFC normalization, no whitespace;
- strings in NFC, `-0` as `0`, `undefined` fields left out; non-finite numbers are rejected;
- at most 512 UTF-8 bytes, because the key becomes part of a bus subject.

The socket server treats the key as an opaque string.

**Frame envelope** (`IsChannelFrame`), produced only by `Channel.frame(...)` and branded, so code can't hand-assemble
one that skips encode-time validation without a cast:

```
{v: 1, t: channel, k: key, m?: event, c?: "resync" | "revoke", h?: {string: string}, r?: {string: string}}
```

- `m` is the encoded event `{"e": event, "d"?: data, "ver"?: {id, v}}`, at most 256 Ki chars.
- `c` is a control instead of an event: `resync` (every subscriber of the key gets a fresh snapshot) or `revoke`
  (end the key's subscriptions whose `resolve` tags match `r`).
- `h` is headers the socket server carries onto the bus and into the browser frame untouched (e.g. `traceparent`).
  Header and tag names starting with `gg-` are reserved for the framework's own bus metadata.
- The schema strips unknown fields, so new optional data goes into `h`; a format change bumps `v`.

## 4. Validation: where each check happens

| Check | Where | Failure |
|---|---|---|
| Event data and key against the channel schema | **publisher**, in `Channel.frame(key).event(data)` | throws at the call site |
| Envelope: channel name, key size, event size, headers | **socket service**: the app's publish contract (`IsChannelFrame`) | `VALIDATION_ERROR` to the publisher |
| The event is one JSON object with `e` that can't override the frame's fields; a frame has an event or a control | **socket service**, `publish()`, for every frame before sending any | `VALIDATION_ERROR`, nothing sent |
| Event data again | **browser** | dropped and logged; one resync, at most every 10 s. An unknown event name (a newer server) is ignored |
| Snapshot data | **owner** in `Channel.snapshotOf` (≤ 1 Mi chars); the socket server checks it is JSON; the browser against the schema | throws / transient failure / `onError(CHANNEL_INCOMPATIBLE)` |

The socket server never parses event data: events are spliced into outgoing frames as strings, one concatenation per
bus message, which is why `publish()` checks their shape once up front.

## 5. Ordering: snapshot, then events, nothing lost

### 5.1 The bus contract

`GGChannelBus` (`bus/GGChannelBus.ts`):
- **fan-out, not a queue**: every current subscription of a subject gets every message; nothing is stored or retried;
- **FIFO per subject** for messages from one publisher connection;
- **at most once, with loss reported**: `gap()` when messages may have been lost (a dropped or silent connection, a
  server-side unsubscribe, a moved slot); the bus resubscribes by itself;
- `whenLive()` resolves once every publish the bus accepts from then on reaches the subscription, until the next gap.

One subscription per subject per process is enough: the server refcounts above it. Not built on `@grest-ts/events`,
whose queues deliver each message once to one consumer and keep it; here every socket instance must see every message
for the keys it holds, and nothing is kept. `@grest-ts/channels-redis` documents how it meets this contract on
Redis/Valkey, including why a cluster needs sharded pub/sub (its README § What it guarantees, § Cluster).

### 5.2 Sync of one subscription

A subscription is a member of its subject, per (connection, subscription id), in state `syncing`, `live` or `stale`.

1. `resolve(channel, params)` → key K and tags. The socket server first waits until its revoke subscription is live
   (§ 6.2), and refuses an id that isn't higher than the connection's last one.
2. Open K's subject on this instance if it isn't open (bus subscribe, `watch`), add the member, and answer `{key}`.
3. Sync: the member enters `syncing`, so every message for K from now on is queued for it. Await `whenLive()`
   (moment L); this holds even for a subject already open, as it may be in a gap.
4. Read the snapshot (moment R > L). The owner reads its state at T ≥ R.
5. Wait until the snapshot plus the queue fit in the connection's send buffer; then, unless something invalidated the
   read meanwhile, send the snapshot (`s`), then the queue (`q`), and mark the member `live`.

A bus gap, a queue overflow, or a resync request bumps the member's generation; a read taken under an older
generation is thrown away and step 3 runs again, at most `syncAttempts` times before a transient failure. After every
await the server re-checks that the connection is open and the member still exists; the last member leaving closes
the subject.

### 5.3 Why nothing is lost

Take a state change W whose event D is published after W commits.
- W committed before T: the snapshot contains W. D may arrive too, so the subscriber sees it twice.
- W committed after T: D is published after T ≥ R > L, so the bus delivers it to this instance, where the member
  already queues or receives it, after the snapshot.

`resolve` and `snapshot` must be separate calls: a combined call would read the state before the subscription is live.

The argument rests on three rules, which the README states:
1. **The state change commits before the publish.**
2. **Snapshot reads are strongly consistent** with the commit store. A replica, a cache or an eventually consistent
   read can return state from before R, and an event published before L is then in neither the snapshot nor the queue.
3. **The bus is FIFO per publisher connection**, and a key's frames are sent one after another (each after the previous
   was accepted) or in one batch. Two parallel HTTP requests can overtake each other.

### 5.4 What handlers must tolerate

- **Duplicates**: events published between the subscription going live and the snapshot read.
- **No order across publishers**, or across concurrent requests in one service: two requests that commit W1 then W2
  can publish D2 before D1. `frame(key, {version: {id, v}})` lets the client drop an event older than the newest it
  saw for that entity; `snapshotVersions` makes the snapshot's versions count too. The client keeps at most 10,000 ids
  per wire subscription, least recently changed forgotten first.
- So: replace or upsert, never increment (README § 2).

### 5.5 Resync and coalescing

- **Server-side triggers** (a bus gap, a publisher's `resync` frame, a queue overflow, a slow connection recovering):
  re-sync without calling `resolve`. The snapshot is sent with `a`, so it replaces every listener's state.
- **Client-side triggers** (`sub.resync()`, `resyncEveryMs`, a listener added, an invalid event, a transient
  failure): **re-run `resolve` first**, so a user who lost access gets `FORBIDDEN`. A resolved key that differs from
  the subscription's ends it with `NOT_FOUND`: the client subscribes again. Client resyncs are limited per connection
  (`clientResyncsPerSecond`).
- One sync runs per member at a time; a request meanwhile invalidates the read in flight, so it reads again instead
  of two syncs clearing each other's queue.
- One snapshot read serves every member of the key that asked before the read started; a later one waits for the
  next. The read starts a tick after it is requested, so members syncing in the same tick share it.
- After a gap, live members resync in batches spread over `resyncSpreadMs`. Snapshot and resolve calls go through a
  limiter (`hookConcurrency`, a capped queue with a deadline), so recovery after a large gap takes roughly
  subscriptions ÷ (`hookConcurrency` × snapshot reads per second per slot).
- `snapshot` takes no principal: everything published to K reaches every member of K, so per-user views use per-user
  keys.

**Listeners on the client.** The client has one wire subscription per channel + canonical params. A listener added to
a synced wire waits for its own snapshot: the client sends `resync`, and the snapshot (without `a`) goes only to
listeners waiting for one, while the others keep receiving events. A listener of a channel without snapshot data (a
ping channel, or an extension) joins a synced wire locally, with no request. An event the connection already received
as an `e` frame (another of its subscriptions has the same key) is marked `r` when it is also queued, and the client
gives it only to the listeners that snapshot set.

## 6. Failures

README § Failures and limits lists what the server does for each limit (timeouts, gaps, slow connections, queue
overflow, per-connection caps) and its defaults; README § 4 covers publishing that fails. This section adds the why.

### 6.1 Loss and its repair

| Failure | What happens |
|---|---|
| Publish fails or its outcome is unknown | Don't retry the frame: a late original and a retry can arrive out of order. Publish `resync()` for the key instead; `publish(frames).orResync()` does that and never fails the operation that committed. |
| The publisher crashes between commit and publish | The event is never sent; the next resync of the key repairs it. Channels are a dual write: updates that must arrive publish from a durable `@grest-ts/events` subscriber (an outbox). `resyncEveryMs` bounds how long such staleness lasts. |
| Bus connection drops or goes silent | `gap()` → resync of the subject's members, spread over `resyncSpreadMs`. |
| Gap while a member syncs | Its read is thrown away and taken again after the new `whenLive()`. |
| Bus not live in time, or a hook too slow | Transient failure: the client retries with jittered backoff (1 s → 30 s). |
| Queue past `maxQueuedBytes` during a sync | The queue is dropped and the snapshot read again, with backoff; then a transient failure. |
| Slow connection (send buffer past `highWaterBytes`) | Events to it stop and its subscriptions go stale; below `lowWaterBytes` they resync one at a time; still slow after `slowCloseMs`, it is closed. `highWaterBytes` must hold a full snapshot plus a full queue, so a subscription's own sync can't mark its connection slow. |
| Snapshot larger than the free send buffer | Checked before sending: the sync waits for the buffer to drain, so a large snapshot can't loop between stale and resync. |
| Old page against a new server | Invalid event → dropped, one rate-limited resync; invalid snapshot, or a channel the server no longer has → `onError(CHANNEL_INCOMPATIBLE)`, kept apart from `NOT_FOUND` (the subject is gone) so an app can ask for a reload only then. |
| Socket instance shuts down | Clients reconnect with jitter and resubscribe; `teardownSpreadMs` spreads the closes. |
| The client's socket gives up for good | Every subscription ends with `onError` (the handshake's own error, e.g. `NOT_AUTHORIZED`); the next `subscribe` opens a new socket. |
| The handshake's credentials expired | With `onCredentialsRejected`, the socket's reconnect loop waits for the refresh, then retries under its usual backoff. It lives in `@grest-ts/websocket`, not the channel client, because only that loop can hold the next attempt until the refresh settles. An attempt refused again right after a refresh is final: another refresh won't fix credentials the server refuses fresh, and the default `maxAttempts` (unbounded) would otherwise refresh forever. An attempt failing for another reason in between (the network) allows a new refresh. A refresh that fails is final, like `NOT_AUTHORIZED` without the option. |

No periodic re-fetch is built in: a lost message is either detected (gap, dead connection, slow consumer, a
publisher's `resync`) or was never sent (the dual write above).

### 6.2 Revocation

Three layers:
1. `resolve` runs at subscribe, after every reconnect, and on every client resync.
2. `Channel.frame(key).revoke(tags)` ends the key's subscriptions whose `resolve` tags match, on every instance, with a
   permanent `FORBIDDEN`. It is published on the key's subject, so it is ordered after the key's earlier events, and on
   a shared revoke subject every instance subscribes to, so it also reaches subscribes still in `resolve` and
   instances that don't hold the key.
3. `onConnection(conn => conn.closeAt(tokenExpiry))` bounds a connection's life.

Races and loss:
- A subscribe (or client resync) whose `resolve` was running when a matching revoke arrived fails transiently and
  retries, so `resolve` decides again with the new access; a revoke followed by a re-grant can't refuse it for good.
  The server keeps a log of the last 1,000 revokes for this check; when the log no longer reaches back, it retries too.
- A gap on the revoke subject means revokes may have been lost: subscribes in flight retry, and every subscription
  stops and is told to resync. Only the client's resync, which re-runs `resolve`, makes it live again; server-side
  resyncs don't. These re-checks don't count against `clientResyncsPerSecond`.

### 6.3 Bounds

- A subject exists only for a resolved key with at least one local member, and closes with its last member. A
  refused or unknown channel never opens one.
- Per connection: `maxSubscriptionsPerConnection` and `maxPendingPerConnection`. Per instance: `hookConcurrency` with a
  capped, deadlined queue, which caps the load a reconnect storm puts on the backchannel.
- Queues are bounded in bytes, not frames. Snapshots are at most 1 Mi chars; large state belongs in a ping channel
  plus a paged HTTP fetch.
- No per-message I/O beyond the sends: one event frame is built per bus message and sent once per connection that
  has a live subscription to the key.
- Metric labels are channel names and outcomes, never key values.

## 7. Scale (rough estimates, not benchmarks)

| Dimension | Rough limit | Note |
|---|---|---|
| Connections per socket instance | 10–50k | `ws` memory, heartbeats |
| Subscriptions per instance | ~10⁶ | a few hundred bytes each |
| Fan-out | 200–500k frames/s per core | one shared string, one send per connection |
| Hot key | M local members × r msg/s sends | coalesce at the publisher |
| HTTP publish | thousands of frames/s per publisher | batching amortizes the hop |
| Redis | 0.5–1M publishes/s per shard | sharded pub/sub scales with shards |

## 8. Wire protocol (channel socket)

The contract is `GGChannelsContract` (`schema/GGChannelSchema.ts`). The client sends `lv` (channel protocol version,
`1`) in the connect query; the server doesn't check it yet.

| Dir | Method | Payload |
|---|---|---|
| c→s | `subscribe` | `{id, channel, params}` → `{key}`, answered once the member exists, before its snapshot |
| c→s | `unsubscribe` | `{id}`; also cancels a subscribe still resolving |
| c→s | `resync` | `{id}`; re-runs `resolve` (§ 5.5) |
| c→s | `flush` | → `{}`: a round trip; every frame sent before the answer has arrived (the testkit's `settle()` uses it) |
| s→c | `e` | `{t, k, m, h?}`: an event, sent once per connection with a live subscription to the key |
| s→c | `s` | `{i, k, a?, d?}`: a snapshot for subscription `i`; `a` when it replaces every listener's state |
| s→c | `q` | `{i, r?, m, h?}`: an event queued while `i` synced, sent right after its snapshot; `r` when the connection also got it as `e` |
| s→c | `x` | `{i, error, permanent}`: permanent ends the subscription; otherwise the client resyncs with backoff |

The client routes `e` frames by `(t, k)` to its synced wire subscriptions and `s`/`q`/`x` by `i`, and ignores `e` for
a subscription until its snapshot after each (re)subscribe or resync.

Compatibility rules:
- Clients ignore frame types and fields they don't know; the server answers an unknown request method with a typed
  error (`ROUTE_NOT_FOUND`), never by closing the socket.
- An unknown control on the bus (a newer publisher during a rolling deploy) is ignored, not delivered as an event.
- The publish envelope carries `v: 1` and the subject format `v1`; the socket frames carry no version, so a breaking
  change to them needs a new `lv`.
- The protocol is framework-owned: its methods need no `permission` and don't switch on the server's strict
  permission mode. Access is `resolve`'s job.

## 9. Testkit

Usage is in README § Testing. How it works:
- **One runtime doing everything** needs nothing new: its memory bus is in-process.
- **A separate socket runtime**: the publish leg and the backchannel are the app's own HTTP contracts, so the testkit's
  spies and mocks (`NotifyApi.spy.publish`, `BackchannelApi.mock.resolve`) apply as to any HTTP call.
- **Several socket instances**: memory buses in different workers can't see each other, so under GGTest every
  runtime's `GGChannelMemoryBus` publishes through the runner (`GGChannelsTestBus`), which relays each message to the
  runtimes subscribed to its subject, one after another, before answering, so a publisher's next message can't
  overtake it. The runner also signals gaps (`t.channels.gap()`) and publishes from the test (`t.channels.publish()`).
- **Feeds**: `ctx.callOn(schema).subscribe(...)` wraps the real browser client with the test context's wires, so tests
  run the code browsers run. `feed.settle()` waits until the runner's bus has handed out everything published so far,
  then does a `flush` round trip on the feed's socket, so "nothing arrived" can be asserted without sleeping.
- **Unit tests** cover what is hard to provoke end to end: the server's sync state machine with fake sockets, the
  client's wires, resync and backoff, and `simulation.test.ts`, which drives two servers and three clients through
  random subscribes, out-of-order publishes, lost messages, outages, revokes and slow connections, then checks that
  every listener holds the stored state or was closed for lack of access (`GG_CHANNELS_SIM_SEEDS` runs more seeds).
  `@grest-ts/channels-redis` tests against a real Redis/Valkey, and a cluster with fault injection (its README §
  Testing).

## 10. Not built

None of these needs a breaking change to add:
- **Resume from a per-key position** (Centrifugo/Ably style): a client resubscribes with its position and gets no
  snapshot when nothing changed, at the cost of a counter per publish. It would add a position to `e`/`s` frames and to
  `subscribe`.
- **Signed subscription tokens**, checked by the socket service without a backchannel call on reconnect; an
  alternative to `resolve`.
- **Presence**, layered on the server's per-key local membership.
- **Conflation** of repeated ping events per member, opt-in per channel.
- **Binary encodings**; the frame version leaves room for an encoding marker.
- A per-instance cap on subjects, a snapshot throttle for expensive snapshots, revoking one user on every key.

**Non-goals**: durable history, per-subscriber filtering of one key's events, client→server messages on the channel
socket (use HTTP), and a grest-ts-defined publish or backchannel contract.
