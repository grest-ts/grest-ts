# grest-ts failure modes

Framework behaviours that work in dev and tests but break at scale or with more than one instance. Each entry: what to flag in app code → the framework-provided fix, or what the app has to do itself. DynamoDB semantics (paging, consistency, guard items, versions) are in `dynamodb.md`; this file maps them to grest-ts APIs.

## @grest-ts/db-dynamodb
- **`query()` / `scan()` with no `limit` load every page and throw past 10,000 rows** (`MAX_AUTO_PAGED_ITEMS`; `GGDynamoDbTable.scan()` takes no limit at all). Per the package README: anything that renders a list → `queryPage(index, keyCond, values, {limit, descending, cursor})` / `scanPage({limit, cursor})`, returning `{items, cursor?}` (opaque cursor; map `GGDynamoDbCursorError` to 400). Totals, uniqueness checks and sweeps use `query` deliberately, and the cap is a tripwire — flag them when the partition can plausibly pass 10k on a path that matters; the fix is the access pattern (rollup, narrower key), not paging.
- **`get()`, `queryPage` and `scanPage` never set `ConsistentRead`.** When one is needed, use `getRawClient()` on `GGDynamoDb` (reached via the protected `db` in a table subclass; it builds a new client per call, so hoist it).
- **`queryOne` is `query(..., {limit: 1})[0]`** — no uniqueness check. Guard items → `putConditional(item, "attribute_not_exists(pk)")`.
- **`put()` and `delete()` are unconditional.** Versioned writes → `putConditional(item, cond, values, attrNames)` (returns `false` on conflict; `version` is a reserved word, so pass `attributeNames`). `updateFields(current, fields)` writes only the given fields while the row exists, but is still last-writer-wins per field.
- **No batch or transaction helpers.** N single calls in a loop is the default trap. → the raw client's `BatchGet`/`BatchWrite`/`TransactWrite` (marshalling is the app's job; retry `UnprocessedKeys`/`UnprocessedItems`).

## @grest-ts/db-mysql, @grest-ts/db-postgre
- **Pools default to 20 connections per instance, with no acquire timeout on either.** N instances × 20 can exhaust `max_connections`. MySQL rejects waiters beyond `queueLimit` (2 × pool) with "Queue limit reached", and the waiters inside that limit wait without bound, as do Postgres callers. → size `connectionLimit` in the `GGResource` config as `db_max / instances`.
- **Postgres: a failed connect at start-up is swallowed, and the pool has no `'error'` listener.** The instance reports started and then every query throws; an idle client error (DB restart, failover) crashes the process. Flag deployments without readiness checks that run a real query.
- **The select builder allows `exec()` with no limit, and `execOne` doesn't add `LIMIT 1`.** → `.limit(n)` / `.limit1()`. `.limit([offset, n])` is offset paging; prefer keyset (`where id > :last`) for large tables. Use `.forUpdate()` inside `runInTransaction` for read-modify-write.

## @grest-ts/lock, @grest-ts/job
- **`GGInstanceLock` and `GGLocatorScopeLock` are process-local.** With N replicas every instance "holds" the lock, so a `GGJob` runs N times. → `GGDynamoDbLock` (`@grest-ts/lock-dynamodb`) or another shared-store `GGLock`.
- **No fencing token.** A holder paused past its TTL keeps working until its next renew (`withLock` aborts the work's signal then, up to `ttl / 3` later). Work under a lock should be idempotent or written conditionally. Flag work under `withLock` that ignores its `signal`.
- **A `GGJob` runs on one instance at a time, so its throughput is one instance's.** Flag jobs whose data sets come back full every run or whose runs take most of their interval (the runner warns on both). → keep the job as a collector that publishes items to a queue (`@grest-ts/events`), and process them in consumers.
- **`runOn: "everyInstance"` runs the job N times.** Flag it on anything but per-instance work (local caches, own config).
- **Periodic work on `setInterval` in a multi-instance service runs once per instance.** → a `GGJob` on the runtime's `GGJobRunner`.

## @grest-ts/events (+ events-aws/azure/gcp)
- **With no production `GG_DISCOVERY` registered, the runtime starts local discovery, and events silently use an in-memory, in-process broker.** Nothing errors; events just never leave the process. → register production discovery explicitly in `compose()`.
- **Publishing on an unconfigured adapter returns OK and drops the event.**
- **With `batching`, `publish` resolves once the event is buffered in memory.** A failed flush drops the batch; when the flush was triggered by the timer, the rethrown error is an unhandled rejection that crashes the process. A crash also loses the buffer. → non-batched publish (it retries and surfaces `SERVER_ERROR`) for anything that must not be lost.
- **There is no outbox.** Flag "write the DB row, then publish" where both must happen.
- **SQS subscriber: visibility timeout 30 s by default, messages processed in sequential chunks of `concurrency ?? 1`, visibility never extended.** A slow batch is redelivered to another instance and processed twice. Messages that fail validation are never deleted, so they loop forever. → tune `concurrency`/`batchSize`/`visibilityTimeout`, dedupe in handlers by message id, and set up a DLQ in infra.

## @grest-ts/discovery-kubernetes
- **`discoverApi` fetches the ConfigMap from the k8s API on every call, with no cache and no timeout, and URL-less `createClient()` resolves on every request.** That means API-server rate limits, extra latency, and a hang that the client timeout doesn't cover (discovery runs before the timer starts).
- **Registration PUTs the whole ConfigMap with only this service's entries and no `resourceVersion`, and one replica's shutdown deletes the API's entry.** Every registration wipes the other services, and scale-down makes the API undiscoverable. → don't use it with more than one replica, or with more than one service: `createClient({url: GGKubernetesServiceDiscovery.discoverApiViaDns("svc", {port})})`, or `GGStaticServiceDiscovery`. Neither registers itself; register discovery explicitly.

## @grest-ts/websocket
- **No backpressure (`ws.send` never checks `bufferedAmount`).** Slow clients grow server memory. Incoming frames are capped (a method's `maxBodyBytes`, 1 MiB by default; a raw socket's `maxFrameBytes`): flag a raw socket raised far past what its clients send. App code that pushes streams should check `bufferedAmount` and drop or close (`@grest-ts/channels` does: it stops, resyncs, then closes).
- **A socket's `serverToClient` push reaches one connection in one process.** "Push to user X" or "update everyone watching list Y" across instances belongs in `@grest-ts/channels` (keyed, snapshot then updates, resync on loss). Flag hand-built topic maps, per-app pub/sub fan-out, init/snapshot broadcasts to every subscriber of a key, and periodic re-init timers that paper over lost events.
- **Reconnect storms on deploy.** Client reconnect backs off exponentially with jitter (500 ms ×2, 30 s cap), but the server closes every socket at once on teardown unless `teardownSpreadMs` is set (`GGChannelServer` option / socket server config). Flag apps that replay every subscription or init on reconnect without a bound on the load it puts on the backend (`@grest-ts/channels` caps it with `hookConcurrency`).

## @grest-ts/http client and runtime
- **The default client timeout (15 s) is cleared before the response body is parsed, and doesn't cover discovery.** A slow body or discovery call hangs. There are no retries, so a peer's deploy surfaces as 503s. → `createClient({timeout})`; app-level retry only for idempotent calls.
- **The HTTP client's `GGPromise` turns failures into error values, so an un-awaited call doesn't crash, but its failure disappears.** Use `.asResult()`/`.orDefault()` where failure is expected. This doesn't hold for every `GGPromise`: an un-awaited events `publish` can still reject and crash.
- **`GGRuntime` registers no `unhandledRejection` handler,** so Node's default applies: one stray rejection kills the instance. If the app adds one, it must log *and exit*.
- **On SIGTERM the HTTP server answers new requests with 503 while it drains (3 s by default).** A load balancer that hasn't deregistered the instance yet sends some of those. → a `preStop` sleep / LB deregistration delay so traffic stops before SIGTERM, and `shutdownTimeoutMs`/`drainTimeoutMs` that fit the platform's stop grace period.

## @grest-ts/config, config-aws
- **`GGConfigStoreAwsSecretsManager` fetches once at start and never refreshes.** Rotating a secret needs a restart, and during a rolling restart instances run with different credentials. → keep old and new credentials both valid during rotation. `key.watch()` only works for file stores.
- **`.get()` at module scope, or cached in a constructor, pins the value** (also a convention rule), so hot-reloaded config reaches only some code paths.

## @grest-ts/testkit: why tests pass anyway
- DynamoDB tests run on dynamodb-local, which doesn't reproduce eventual consistency, so GSI and read-after-write races pass. With `GG_COVERAGE_MODE=1`, `startWorker` silently runs inline.
- → For multi-instance behaviour, use `GGTest.startWorker([MyRuntime, MyRuntime])` (separate workers) or `GGTest.startIsolated` (separate processes). Test conditional-write conflicts and idempotency explicitly, e.g. run the same claim twice and assert exactly one wins.

## Already handled (don't flag)
- `putConditional` maps `ConditionalCheckFailedException` to `false`; `updateFields` is existence-conditioned; writes are schema-validated.
- HTTP request bodies are capped at 1 MiB by default (`maxBodyBytes` per contract → `PAYLOAD_TOO_LARGE`).
- WebSocket heartbeats on both ends close dead peers; handshakes time out; client reconnect has a capped exponential backoff.
- `runInTransaction` handles commit, rollback and release.
