import calculateSlot from "cluster-key-slot";
import {Cluster, Redis, ReplyError, type RedisOptions} from "iovalkey";
import {withTimeout} from "@grest-ts/common";
import {GGLog} from "@grest-ts/logger";
import type {GGChannelBus, GGChannelBusHandlers, GGChannelBusMessage, GGChannelBusSubscription} from "@grest-ts/channels";

export interface GGChannelRedisBusConfig {
    /** `redis://` or `rediss://` (TLS); credentials in the URL work too. In cluster mode, any node or the configuration endpoint. */
    url: string
    /** Cluster mode enabled. Default false. */
    cluster?: boolean
    /** SPUBLISH/SSUBSCRIBE instead of PUBLISH/SUBSCRIBE. Default: `cluster`. */
    sharded?: boolean
    username?: string
    password?: string
    /** Shown in CLIENT LIST as `<name>:pub` and `<name>:sub`. Default "gg-channels". */
    connectionName?: string
    /** How long `whenLive()` waits for the SUBSCRIBE reply. Default 5000. */
    liveTimeoutMs?: number
    /** A publish that Redis hasn't accepted by then rejects. Default 2000. */
    commandTimeoutMs?: number
    /** Ping each subscriber connection this often. Default 10000. */
    pingIntervalMs?: number
    /** A PONG later than this counts as a dead connection: reconnect, gap for every subject on it. Default 3000. */
    pingTimeoutMs?: number
}

// ElastiCache Serverless caps a command at 3999 arguments.
const SUBSCRIBE_BATCH = 1000;
const RETRY_SUBSCRIBE_MS = 1000;

interface Deferred {
    promise: Promise<void>
    resolve(): void
}

function deferred(): Deferred {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>(r => { resolve = r; });
    return {promise, resolve};
}

class Subject {

    public readonly name: string;
    public readonly slot: number;
    public readonly handlers = new Set<{handlers: GGChannelBusHandlers}>();
    public conn: SubscriberConnection | undefined = undefined;
    public confirmed = false;
    private live = deferred();

    constructor(name: string) {
        this.name = name;
        this.slot = calculateSlot(name);
    }

    public confirm(): void {
        if (this.confirmed) return;
        this.confirmed = true;
        this.live.resolve();
    }

    /** The subscription is gone; if it had been confirmed, messages may have been lost. */
    public lose(): void {
        if (!this.confirmed) return;
        this.confirmed = false;
        this.live = deferred();
        for (const {handlers} of [...this.handlers]) {
            try {
                handlers.gap();
            } catch (error) {
                GGLog.error(this, "Channel bus gap handler threw", asError(error), {subject: this.name});
            }
        }
    }

    public whenLive(timeoutMs: number): Promise<void> {
        if (this.confirmed) return Promise.resolve();
        return withTimeout(this.live.promise, timeoutMs, `Redis subscription of "${this.name}" not confirmed within ${timeoutMs} ms`);
    }
}

/** One subscriber connection: the only one in classic mode, one per primary in sharded cluster mode. */
class SubscriberConnection {

    public readonly key: string;
    public readonly redis: Redis;
    public readonly subjects = new Set<Subject>();
    private readonly bus: GGChannelRedisBus;
    private readonly toSubscribe = new Set<Subject>();
    private readonly toUnsubscribe = new Set<string>();
    private flushQueued = false;
    /** Bumped on every close: a reply sent on an earlier connection confirms nothing. */
    private epoch = 0;
    private pinging = false;
    private closed = false;
    private readonly pingTimer: NodeJS.Timeout;

    constructor(bus: GGChannelRedisBus, key: string, redis: Redis) {
        this.bus = bus;
        this.key = key;
        this.redis = redis;
        redis.on("ready", () => {
            GGLog.info(this, "Redis channel subscriber connected", {node: key, subjects: this.subjects.size});
            for (const subject of this.subjects) this.toSubscribe.add(subject);
            this.flush();
        });
        redis.on("close", () => {
            this.epoch++;
            this.pinging = false;
            this.toSubscribe.clear();
            this.toUnsubscribe.clear();
            if (bus.closing || this.closed) return;
            GGLog.warn(this, "Redis channel subscriber disconnected", {node: key, subjects: this.subjects.size});
            for (const subject of this.subjects) subject.lose();
        });
        // iovalkey reports a server-pushed SUNSUBSCRIBE (the slot moved) only as a reply it can't match to a command.
        // After that its command queue is out of step with the server, so start over on a fresh connection.
        redis.on("error", (error: Error) => {
            GGLog.warn(this, "Redis channel subscriber error", error, {node: key});
            if (redis.status === "ready") this.restart("error");
        });
        redis.on("message", (channel: string, raw: string) => bus.deliver(channel, raw));
        redis.on("smessage", (channel: string, raw: string) => bus.deliver(channel, raw));
        this.pingTimer = setInterval(() => this.ping(), bus.settings.pingIntervalMs);
        this.pingTimer.unref();
    }

    public add(subject: Subject): void {
        this.subjects.add(subject);
        this.toUnsubscribe.delete(subject.name);
        this.toSubscribe.add(subject);
        this.scheduleFlush();
    }

    public remove(subject: Subject): void {
        this.subjects.delete(subject);
        this.toSubscribe.delete(subject);
        subject.lose();
        this.toUnsubscribe.add(subject.name);
        this.scheduleFlush();
    }

    /** Resend SUBSCRIBE for subjects of this connection that still aren't confirmed. */
    public retry(subjects: Subject[]): void {
        for (const subject of subjects) if (this.subjects.has(subject) && !subject.confirmed) this.toSubscribe.add(subject);
        this.scheduleFlush();
    }

    public restart(reason: string): void {
        GGLog.warn(this, "Reconnecting the Redis channel subscriber", {node: this.key, reason});
        this.redis.disconnect(true);
    }

    public async close(): Promise<void> {
        this.closed = true;
        clearInterval(this.pingTimer);
        await closeClient(this.redis);
    }

    private scheduleFlush(): void {
        if (this.flushQueued) return;
        this.flushQueued = true;
        queueMicrotask(() => {
            this.flushQueued = false;
            this.flush();
        });
    }

    private flush(): void {
        // Not ready: nothing is subscribed on the server, and `ready` subscribes every subject of the connection.
        if (this.closed || this.redis.status !== "ready") return;
        const sharded = this.bus.settings.sharded;
        const unsubscribe = [...this.toUnsubscribe];
        this.toUnsubscribe.clear();
        for (const batch of chunks(unsubscribe)) {
            const sent = sharded ? this.redis.sunsubscribe(...batch) : this.redis.unsubscribe(...batch);
            sent.catch(error => GGLog.warn(this, "Redis channel unsubscribe failed; its messages are dropped on arrival", asError(error), {count: batch.length}));
        }
        const subscribe = [...this.toSubscribe];
        this.toSubscribe.clear();
        // In a cluster one SSUBSCRIBE may only name channels of one slot.
        const groups = sharded && this.bus.settings.cluster ? groupBySlot(subscribe) : [subscribe];
        for (const group of groups) for (const batch of chunks(group)) this.subscribe(batch);
    }

    private subscribe(batch: Subject[]): void {
        const epoch = this.epoch;
        const names = batch.map(s => s.name);
        const sent = this.bus.settings.sharded ? this.redis.ssubscribe(...names) : this.redis.subscribe(...names);
        sent.then(
            () => {
                if (epoch !== this.epoch) return;
                for (const subject of batch) if (this.subjects.has(subject)) subject.confirm();
            },
            error => {
                if (epoch !== this.epoch) return;
                if (error instanceof ReplyError) {
                    GGLog.warn(this, "Redis refused a channel subscribe; retrying", asError(error), {node: this.key, count: batch.length});
                    this.bus.subscribeRefused(this, batch);
                } else {
                    this.restart(`subscribe failed: ${asError(error).message}`);
                }
            },
        );
    }

    private ping(): void {
        if (this.redis.status !== "ready" || this.pinging) return;
        this.pinging = true;
        const epoch = this.epoch;
        const timeoutMs = this.bus.settings.pingTimeoutMs;
        withTimeout(this.redis.ping(), timeoutMs, `no PONG within ${timeoutMs} ms`).then(
            reply => {
                if (epoch !== this.epoch) return;
                this.pinging = false;
                if (!isPong(reply)) this.restart(`unexpected reply to PING: ${JSON.stringify(reply)}`);
            },
            error => {
                if (epoch !== this.epoch) return;
                this.pinging = false;
                this.restart(asError(error).message);
            },
        );
    }
}

interface Settings {
    cluster: boolean
    sharded: boolean
    liveTimeoutMs: number
    commandTimeoutMs: number
    pingIntervalMs: number
    pingTimeoutMs: number
}

/**
 * A `GGChannelBus` on Redis/Valkey pub/sub, for several socket-server instances. One publisher connection, and one
 * subscriber connection (one per primary in sharded cluster mode). Call `start()` before use and `close()` at the end,
 * or create it with `GGChannelRedisConfig.newBus()` inside `compose()` so the runtime does both.
 */
export class GGChannelRedisBus implements GGChannelBus {

    /** @internal */
    public settings: Settings = settingsOf(undefined);
    /** @internal */
    public closing = false;
    private readonly config: GGChannelRedisBusConfig | (() => GGChannelRedisBusConfig);
    private readonly subjects = new Map<string, Subject>();
    private readonly shards = new Map<string, SubscriberConnection>();
    private connection?: {
        publisher: Redis | Cluster
        /** Unless sharded in a cluster: the only subscriber connection. */
        subscriber?: SubscriberConnection
        subscriberOptions: RedisOptions
    };

    /** The config, or a function returning it (read at `start()`). */
    constructor(config: GGChannelRedisBusConfig | (() => GGChannelRedisBusConfig)) {
        this.config = config;
    }

    public async start(): Promise<void> {
        if (this.connection) return;
        const config = typeof this.config === "function" ? this.config() : this.config;
        this.settings = settingsOf(config);
        const {cluster, sharded} = this.settings;
        const url = new URL(config.url);
        const name = config.connectionName ?? "gg-channels";
        const options: RedisOptions = {
            username: config.username ?? (url.username ? decodeURIComponent(url.username) : undefined),
            password: config.password ?? (url.password ? decodeURIComponent(url.password) : undefined),
            tls: url.protocol === "rediss:" ? {} : undefined,
            // Nothing is queued or resent across a reconnect: each `ready` resubscribes from our own state.
            enableOfflineQueue: false,
            autoResendUnfulfilledCommands: false,
            autoResubscribe: false,
        };
        const subscriberOptions: RedisOptions = {...options, connectionName: `${name}:sub`, commandTimeout: this.settings.liveTimeoutMs};

        let publisher: Redis | Cluster;
        let subscriber: SubscriberConnection | undefined;
        if (cluster && sharded) {
            publisher = new Cluster([{host: url.hostname, port: Number(url.port || 6379)}], {
                enableOfflineQueue: false,
                // ElastiCache's TLS certificate names the configuration endpoint, not the node IPs it resolves to.
                dnsLookup: (address, callback) => callback(null, address),
                redisOptions: {...options, connectionName: `${name}:pub`, commandTimeout: this.settings.commandTimeoutMs},
            });
            // A slot that moved belongs to another primary now: move its subjects to that primary's connection.
            publisher.on("refresh", () => this.reassign());
        } else {
            // Without sharded pub/sub, everything goes through one node, so one publisher connection keeps its order.
            publisher = new Redis({
                ...hostOf(url),
                ...options,
                connectionName: `${name}:pub`,
                commandTimeout: this.settings.commandTimeoutMs,
            });
            subscriber = new SubscriberConnection(this, "main", new Redis({...hostOf(url), ...subscriberOptions}));
        }
        publisher.on("error", (error: Error) => GGLog.warn(this, "Redis channel publisher error", error));
        this.connection = {publisher, subscriber, subscriberOptions};

        if (cluster && sharded) this.reassign();
        else for (const subject of this.subjects.values()) this.assign(subject);

        const ready = [whenReady(publisher), ...(subscriber ? [whenReady(subscriber.redis)] : [])];
        await withTimeout(Promise.all(ready), this.settings.liveTimeoutMs, "Redis not ready").catch(error => {
            GGLog.warn(this, "Redis channel bus is not connected yet; it keeps retrying", asError(error), {url: url.host});
        });
    }

    public async close(): Promise<void> {
        const connection = this.connection;
        if (!connection) return;
        this.closing = true;
        this.connection = undefined;
        const subscribers = [...this.shards.values(), ...(connection.subscriber ? [connection.subscriber] : [])];
        this.shards.clear();
        await Promise.all([
            ...subscribers.map(s => s.close()),
            closeClient(connection.publisher),
        ]);
    }

    public async publish(subject: string, message: GGChannelBusMessage): Promise<void> {
        const connection = this.connection;
        if (!connection) throw new Error("GGChannelRedisBus is not started");
        const payload = encode(message);
        if (this.settings.sharded) await connection.publisher.spublish(subject, payload);
        else await connection.publisher.publish(subject, payload);
    }

    public subscribe(subject: string, handlers: GGChannelBusHandlers): GGChannelBusSubscription {
        let state = this.subjects.get(subject);
        if (!state) {
            state = new Subject(subject);
            this.subjects.set(subject, state);
            this.assign(state);
        }
        const entry = {handlers};
        state.handlers.add(entry);
        const owner = state;
        let closed = false;
        return {
            whenLive: () => closed
                ? Promise.reject(new Error(`Subscription of "${subject}" is closed`))
                : owner.whenLive(this.settings.liveTimeoutMs),
            close: () => {
                if (closed) return;
                closed = true;
                owner.handlers.delete(entry);
                if (owner.handlers.size > 0 || this.subjects.get(subject) !== owner) return;
                this.subjects.delete(subject);
                owner.conn?.remove(owner);
                owner.conn = undefined;
            },
        };
    }

    /** @internal */
    public deliver(channel: string, raw: string): void {
        const subject = this.subjects.get(channel);
        if (!subject) return;
        const message = decode(raw);
        if (!message) {
            GGLog.warn(this, "Dropped a Redis channel message that isn't a bus message", {subject: channel, bytes: raw.length});
            return;
        }
        for (const {handlers} of [...subject.handlers]) {
            try {
                handlers.message(message);
            } catch (error) {
                GGLog.error(this, "Channel bus subscriber threw", asError(error), {subject: channel});
            }
        }
    }

    /** @internal A refused SUBSCRIBE (in a cluster usually MOVED: our slot map is stale) is retried after a pause. */
    public subscribeRefused(conn: SubscriberConnection, batch: Subject[]): void {
        const publisher = this.connection?.publisher;
        setTimeout(() => {
            if (this.closing) return;
            if (publisher instanceof Cluster) {
                publisher.refreshSlotsCache(error => {
                    if (error) GGLog.warn(this, "Redis cluster slot refresh failed", asError(error));
                    // A successful refresh reassigns through the `refresh` event first.
                    conn.retry(batch);
                });
            } else {
                conn.retry(batch);
            }
        }, RETRY_SUBSCRIBE_MS).unref();
    }

    private assign(subject: Subject): void {
        const conn = this.connectionFor(subject);
        if (!conn) return;
        subject.conn = conn;
        conn.add(subject);
    }

    private reassign(): void {
        if (this.closing) return;
        for (const subject of this.subjects.values()) {
            const target = this.connectionFor(subject);
            if (target === subject.conn) continue;
            subject.conn?.remove(subject);
            subject.conn = target;
            target?.add(subject);
        }
        for (const [key, conn] of this.shards) {
            if (conn.subjects.size > 0) continue;
            this.shards.delete(key);
            conn.close().catch(error => GGLog.warn(this, "Closing an idle Redis subscriber failed", asError(error), {node: key}));
        }
    }

    private connectionFor(subject: Subject): SubscriberConnection | undefined {
        const connection = this.connection;
        if (!connection) return undefined;
        if (connection.subscriber) return connection.subscriber;
        const cluster = connection.publisher as Cluster;
        const key = cluster.slots[subject.slot]?.[0];
        if (key === undefined) return undefined;
        let conn = this.shards.get(key);
        if (conn) return conn;
        const node = cluster.nodes("master").find(n => `${n.options.host}:${n.options.port}` === key);
        if (!node) return undefined;
        // The cluster's own node connections don't reconnect (retryStrategy null); ours must.
        conn = new SubscriberConnection(this, key, node.duplicate({
            ...connection.subscriberOptions,
            lazyConnect: false,
            retryStrategy: times => Math.min(times * 100, 2000),
        }));
        this.shards.set(key, conn);
        return conn;
    }
}

function settingsOf(config: GGChannelRedisBusConfig | undefined): Settings {
    const cluster = config?.cluster ?? false;
    return {
        cluster,
        sharded: config?.sharded ?? cluster,
        liveTimeoutMs: config?.liveTimeoutMs ?? 5000,
        commandTimeoutMs: config?.commandTimeoutMs ?? 2000,
        pingIntervalMs: config?.pingIntervalMs ?? 10_000,
        pingTimeoutMs: config?.pingTimeoutMs ?? 3000,
    };
}

function hostOf(url: URL): RedisOptions {
    const db = url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined;
    return {host: url.hostname, port: Number(url.port || 6379), db};
}

function encode(message: GGChannelBusMessage): string {
    return JSON.stringify(message.meta ? {d: message.data, m: message.meta} : {d: message.data});
}

function decode(raw: string): GGChannelBusMessage | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return undefined; // the caller logs and drops it
    }
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const {d, m} = parsed as {d?: unknown, m?: unknown};
    if (typeof d !== "string") return undefined;
    if (m === undefined) return {data: d};
    if (typeof m !== "object" || m === null || Array.isArray(m)) return undefined;
    for (const value of Object.values(m)) if (typeof value !== "string") return undefined;
    return {data: d, meta: m as Record<string, string>};
}

function isPong(reply: unknown): boolean {
    // Outside subscriber mode PING replies "PONG"; inside it (RESP2), ["pong", ""].
    return reply === "PONG" || (Array.isArray(reply) && String(reply[0]).toLowerCase() === "pong");
}

function whenReady(client: Redis | Cluster): Promise<void> {
    if (client.status === "ready") return Promise.resolve();
    return new Promise(resolve => client.once("ready", () => resolve()));
}

async function closeClient(client: Redis | Cluster): Promise<void> {
    if (client.status === "end") return;
    let timer: NodeJS.Timeout | undefined;
    // A client between reconnect attempts has no socket to close, so it never emits "end".
    const ended = Promise.race([
        new Promise<void>(resolve => client.once("end", () => resolve())),
        new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); }),
    ]);
    client.disconnect();
    await ended;
    clearTimeout(timer);
}

function chunks<T>(items: T[]): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += SUBSCRIBE_BATCH) out.push(items.slice(i, i + SUBSCRIBE_BATCH));
    return out;
}

function groupBySlot(subjects: Subject[]): Subject[][] {
    const bySlot = new Map<number, Subject[]>();
    for (const subject of subjects) {
        const group = bySlot.get(subject.slot);
        if (group) group.push(subject);
        else bySlot.set(subject.slot, [subject]);
    }
    return [...bySlot.values()];
}

function asError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
}
