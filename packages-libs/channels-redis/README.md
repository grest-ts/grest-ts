<!-- GREST-TS-BANNER-START -->
> Part of the [grest-ts](https://github.com/grest-ts/grest-ts) framework.
> [Documentation](https://github.com/grest-ts/grest-ts#readme) | [All packages](https://github.com/grest-ts/grest-ts#package-reference)
<!-- GREST-TS-BANNER-END -->

# Channels Redis bus (@grest-ts/channels-redis)

A `GGChannelBus` on Redis/Valkey pub/sub, so several socket-service instances of
[`@grest-ts/channels`](../channels/README.md) share what is published. One instance needs no Redis: use
`GGChannelMemoryBus`.

```bash
npm install @grest-ts/channels-redis iovalkey
```

## Usage

```ts
import {GGChannelServer} from "@grest-ts/channels"
import {GGChannelRedisConfig} from "@grest-ts/channels-redis"

export const AppConfig = {
    channelsRedis: new GGChannelRedisConfig("channels-redis"),   // a resource {url, cluster?, sharded?}
}

protected compose(): void {
    const bus = AppConfig.channelsRedis.newBus()                  // connects at start, disconnects at teardown
    const channels = new GGChannelServer({
        bus,
        subjectPrefix: "myapp-prod",                              // apps or environments sharing a Redis need their own
        resolve: ...,
        snapshot: ...,
    })
    // ...
}
```

- `new GGChannelRedisConfig(name, {withUser: true})` adds a secret `{username?, password?}`. Credentials in the URL
  work too.
- `new GGChannelRedisConfig(name, {optional: true})` makes the resource optional: `newBus()` uses Redis when it is
  set and the in-process `GGChannelMemoryBus` when it isn't (one instance: development, small deployments; under
  GGTest the runner shares it between runtimes). Subscriptions made before `start()` move to whichever it chose.
  Without GGConfig: `new GGChannelOptionalRedisBus(() => configOrUndefined)`.
- `IsChannelRedisResource` and `IsChannelRedisUserData` are the config schemas, for apps that hold them elsewhere.
- Without GGConfig: `new GGChannelRedisBus({url, cluster})`, then call `start()` yourself and `close()` at the end.
  Subscriptions made before `start()` go live once it connects.
- The bus never adds a prefix of its own: subjects come from `GGChannelServer`, which prefixes them with
  `subjectPrefix`.

## Config

| Field | Default | |
|---|---|---|
| `url` | | `redis://` or `rediss://` (TLS). In cluster mode, any node or the configuration endpoint. |
| `cluster` | `false` | Cluster mode enabled. |
| `sharded` | `cluster` | `SPUBLISH`/`SSUBSCRIBE` instead of `PUBLISH`/`SUBSCRIBE`. |
| `username`, `password` | from the URL | |
| `connectionName` | `gg-channels` | Shown in `CLIENT LIST` as `<name>:pub` and `<name>:sub`. |
| `liveTimeoutMs` | 5000 | `whenLive()` rejects if the `SUBSCRIBE` reply hasn't come by then. |
| `commandTimeoutMs` | 2000 | A publish that Redis hasn't accepted by then rejects. |
| `pingIntervalMs` | 10000 | How often each subscriber connection is pinged. |
| `pingTimeoutMs` | 3000 | No `PONG` by then: the connection counts as dead. |

## What it guarantees

It meets the `GGChannelBus` contract:
- **Fan-out, nothing kept.** Every instance subscribed to a subject gets each message; nothing is stored or retried.
- **FIFO per subject from one publisher.** Each instance publishes on one connection. In sharded mode a subject has
  one shard, so its messages go through one node.
- **At most once, loss reported.** When a subscriber connection closes, is killed, or goes silent (missed `PONG`),
  every subject that was live on it gets `gap()`. The bus reconnects and resubscribes by itself, and `whenLive()`
  then waits for the new `SUBSCRIBE` reply.
- **`whenLive()`** resolves once the `SUBSCRIBE`/`SSUBSCRIBE` reply for the subject arrived on the current
  connection. It rejects after `liveTimeoutMs`; the channel server retries. When Redis refuses the subscribe for a
  reason other than the cluster's topology (e.g. `NOPERM` from an ACL), it is logged once and `whenLive()` rejects
  with Redis's error while the bus keeps retrying with backoff, up to 30 s apart.
- **`publish()`** resolves when Redis accepted the message. It rejects at once when the publisher isn't connected
  (there's no offline queue), and after `commandTimeoutMs` when Redis doesn't answer. A rejection doesn't prove the
  message wasn't delivered: one that timed out may still have reached Redis, and in a cluster iovalkey resends a
  publish whose connection closed during a failover. So a message can, rarely, arrive twice; the channels tolerate
  it through versions and resync.

How:
- One publisher connection and one subscriber connection per instance. Sharded in a cluster: one subscriber
  connection per primary that owns a subscribed subject's slot.
- Several local subscriptions of one subject share one Redis subscription. The first sends `SUBSCRIBE`, the last
  close sends `UNSUBSCRIBE`. Subscribes made in one tick go out together, at most 1000 subjects per command (and
  one slot per command in a cluster).
- No offline queue, no auto-resubscribe, no resend after a reconnect: the bus resubscribes from its own state.
- On the wire a message is the JSON `{"d": data, "m": meta}`. A message that doesn't decode is logged and dropped.

## Cluster and sharded pub/sub

In a cluster, classic `PUBLISH` goes to any node and reaches the others over separate cluster links. Two publishes
from one connection can then arrive in a different order, which breaks the channels' ordering. So `cluster: true`
uses sharded pub/sub by default:
- `SPUBLISH` goes to the subject's shard;
- the bus subscribes on each primary's own connection;
- when a slot moves, the old primary drops the subscription. The bus takes that as a gap, reloads the slot map and
  resubscribes on the new owner. (iovalkey can't match a dropped subscription to a command it sent, so the bus
  reconnects that subscriber connection: a gap for every subject on that primary, not only the moved slot's.)
- when a subscriber connection drops, each reconnect attempt reloads the slot map too: after a failover the
  subjects move to the promoted replica instead of waiting for the old primary. The slot map is also reloaded every
  30 s.

`sharded: false` with `cluster: true` keeps classic pub/sub but publishes and subscribes through the one node the
URL points at. Order holds because every publish of an instance goes through that node.

**ElastiCache Serverless**: AWS's supported-commands page lists `SPUBLISH` and `SSUBSCRIBE`, and says classic
pub/sub runs on sharded pub/sub internally. This bus has not been tested against Serverless; if sharded mode gives
trouble there, `sharded: false` is the fallback described above. The TLS setup follows kratt's: the configuration
endpoint's name is used as is, because the certificate names it, not the node IPs.

## Testing

The tests need a real Redis or Valkey: `GG_TEST_REDIS_URL`, default `redis://localhost:6379`. They fail if it isn't
there. The cluster tests run only when `GG_TEST_REDIS_CLUSTER_URL` points at a cluster of three primaries, each with
a replica. They inject faults (kill connections, move a slot, fail over to a replica) and put the topology back after,
so don't point them at a shared cluster. `scripts/valkey-cluster.sh` starts one in Docker, as CI does:
`GG_TEST_REDIS_CLUSTER_URL=redis://127.0.0.1:7101`.

For several socket instances in GGTest you don't need this package: the testkit brokers every runtime's
`GGChannelMemoryBus` into one bus.
