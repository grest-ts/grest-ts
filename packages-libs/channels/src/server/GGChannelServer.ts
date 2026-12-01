import type {GGTransportMiddleware} from "@grest-ts/context";
import type {GGHttpServer} from "@grest-ts/http";
import {GGLocator, GGLocatorScope} from "@grest-ts/locator";
import {GGLog} from "@grest-ts/logger";
import {GG_METRICS} from "@grest-ts/metrics";
import {ERROR, FORBIDDEN, NOT_AUTHORIZED, NOT_FOUND, SERVER_ERROR, VALIDATION_ERROR} from "@grest-ts/schema";
import {GG_WS_SOCKET, Message, startWebSocketServer, type GGSocket} from "@grest-ts/websocket/internal";
import type {GGChannelBus, GGChannelBusMessage, GGChannelBusSubscription} from "../bus/GGChannelBus";
import type {GGChannelFrame, GGChannelKey, GGChannelSnapshot} from "../channel/frames";
import type {GGChannelSchema} from "../schema/GGChannelSchema";
import {registerBoundServer} from "./boundServers";
import {GGChannelMetrics} from "./GGChannelMetrics";

export interface GGChannelResolved {
    key: GGChannelKey
    /** What `revoke` can filter this subscription on, e.g. `{userId}`. */
    tags?: Record<string, string>
}

/** The app's policy hook per connection. */
export interface GGChannelConnection {
    close(): void
    /** Close at this epoch ms, e.g. when the session's token expires. */
    closeAt(epochMs: number): void
}

export interface GGChannelServerLimits {
    maxSubscriptionsPerConnection: number
    maxPendingPerConnection: number
    /** Concurrent resolve/snapshot hook calls per instance; the rest queue. */
    hookConcurrency: number
    hookQueueSize: number
    hookQueueTimeoutMs: number
    /** Events queued per subscription while it waits for its snapshot. */
    maxQueuedBytes: number
    /** A connection whose send buffer passes this stops getting events and resyncs once below `lowWaterBytes`. */
    highWaterBytes: number
    lowWaterBytes: number
    /** A connection still above high water after this long is closed. */
    slowCloseMs: number
    /** After a bus gap, resyncs are spread over this window. */
    resyncSpreadMs: number
    clientResyncsPerSecond: number
    syncAttempts: number
}

export const DEFAULT_CHANNEL_LIMITS: GGChannelServerLimits = {
    maxSubscriptionsPerConnection: 256,
    maxPendingPerConnection: 32,
    hookConcurrency: 64,
    hookQueueSize: 10_000,
    hookQueueTimeoutMs: 30_000,
    maxQueuedBytes: 1024 * 1024,
    highWaterBytes: 1024 * 1024,
    lowWaterBytes: 256 * 1024,
    slowCloseMs: 30_000,
    resyncSpreadMs: 5_000,
    clientResyncsPerSecond: 10,
    syncAttempts: 3,
};

export interface GGChannelServerConfig {
    bus: GGChannelBus
    /**
     * The key a subscriber gets for what it asked: check access and map params to the canonical key. Runs in the
     * connection's context, so it reads the session the handshake's wires set. Called again on every resync the client
     * asks for. Throw NOT_FOUND / FORBIDDEN to refuse.
     */
    resolve(channel: string, params: unknown): GGChannelResolved | GGChannelKey | Promise<GGChannelResolved | GGChannelKey>
    /** The current state for a key, read strongly consistent with what publishers commit. */
    snapshot(channel: string, key: GGChannelKey): GGChannelSnapshot | Promise<GGChannelSnapshot>
    onConnection?(connection: GGChannelConnection): void
    /** Bus subjects are `{prefix}:v1:{channel}:{key}`; apps sharing a bus need distinct prefixes. Default "gg-channels". */
    subjectPrefix?: string
    /** On teardown, spread socket closes over this window so clients don't all reconnect at once. Default 0. */
    teardownSpreadMs?: number
    limits?: Partial<GGChannelServerLimits>
}

const PERMANENT_ERRORS: ReadonlySet<string> = new Set([NOT_FOUND.TYPE, FORBIDDEN.TYPE, NOT_AUTHORIZED.TYPE, VALIDATION_ERROR.TYPE]);
const DRAIN_POLL_MS = 250;
const CONTROL = "gg-c";

type MemberState = "syncing" | "live" | "stale";

class Member {
    public readonly conn: Connection;
    public readonly id: number;
    public readonly subject: Subject;
    public readonly params: unknown;
    public tags: Record<string, string> | undefined;
    public state: MemberState = "stale";
    public queue: string[] = [];
    public queueBytes = 0;
    public overflow = false;
    public syncAgain = false;
    /** The next snapshot replaces every listener's state, not only a newly added listener's: events may have been lost. */
    public forAll = false;
    public syncToken = 0;

    constructor(conn: Connection, id: number, subject: Subject, params: unknown, tags: Record<string, string> | undefined) {
        this.conn = conn;
        this.id = id;
        this.subject = subject;
        this.params = params;
        this.tags = tags;
    }
}

class Subject {
    public readonly members = new Set<Member>();
    public epoch = 0;
    public read?: {started: boolean, promise: Promise<GGChannelSnapshot>};
    public sub!: GGChannelBusSubscription;
    public readonly prefix: string;
    public readonly name: string;
    public readonly channel: string;
    public readonly key: GGChannelKey;

    constructor(name: string, channel: string, key: GGChannelKey) {
        this.name = name;
        this.channel = channel;
        this.key = key;
        this.prefix = '"t":' + JSON.stringify(channel) + ',"k":' + JSON.stringify(key);
    }
}

class Connection {
    public readonly members = new Map<number, Member>();
    public readonly pending = new Map<number, {cancelled: boolean}>();
    public maxId = 0;
    public closed = false;
    public slowSince?: number;
    public resyncWindow = {start: 0, count: 0};
    public readonly timers = new Set<ReturnType<typeof setTimeout>>();
    public readonly socket: GGSocket;

    constructor(socket: GGSocket) {
        this.socket = socket;
    }
}

/**
 * The socket side of channels: keyed fan-out over a bus, a snapshot before any event, and resync when anything may
 * have been lost. It never parses an event: frames are validated where they are produced and where they are consumed.
 * Bind it with `new GGHttp(server).channels(schema, channelServer)`.
 */
export class GGChannelServer {

    private readonly config: GGChannelServerConfig;
    private readonly limits: GGChannelServerLimits;
    private readonly prefix: string;
    private readonly subjects = new Map<string, Subject>();
    private readonly hooks: HookLimiter;
    private scope?: GGLocatorScope;

    constructor(config: GGChannelServerConfig) {
        this.config = config;
        this.limits = {...DEFAULT_CHANNEL_LIMITS, ...config.limits};
        this.prefix = config.subjectPrefix ?? "gg-channels";
        this.hooks = new HookLimiter(this.limits);
    }

    /**
     * Put frames on the bus in order. A frame for a key is accepted only after the one before it, so send one key's
     * frames in one call or one after another. Stops at the first failure: SERVER_ERROR says how many were accepted.
     */
    public async publish(frames: readonly GGChannelFrame[]): Promise<void> {
        for (let i = 0; i < frames.length; i++) {
            const frame = frames[i];
            if (frame.m === undefined && frame.c === undefined) {
                throw new VALIDATION_ERROR([], {displayMessage: `Frame ${i} has neither an event nor a control`});
            }
            const meta: Record<string, string> = {...frame.h};
            if (frame.c) meta[CONTROL] = frame.c;
            try {
                await this.config.bus.publish(this.subjectName(frame.t, frame.k), {data: frame.m ?? "", meta});
                if (GG_METRICS.has()) GGChannelMetrics.published.inc(1, {channel: frame.t, result: "OK"});
            } catch (error) {
                if (GG_METRICS.has()) GGChannelMetrics.published.inc(1, {channel: frame.t, result: "ERROR"});
                throw new SERVER_ERROR({
                    displayMessage: `Channel publish failed after ${i} of ${frames.length} frames`,
                    debugData: {accepted: i, error: error instanceof Error ? error.message : String(error)},
                });
            }
        }
    }

    /** End the subscriptions of a key whose resolve tags match `tags` (all when omitted), on every instance. */
    public async revoke(channel: string, key: GGChannelKey, tags?: Record<string, string>): Promise<void> {
        await this.publish([{v: 1, t: channel, k: key, c: "revoke", h: tags} as GGChannelFrame]);
    }

    /** @internal Called by `GGHttp.channels()`. */
    public bind(schema: GGChannelSchema, http: GGHttpServer, middlewares: GGTransportMiddleware[]): void {
        if (this.scope) throw new Error("A GGChannelServer is bound to one socket schema");
        this.scope = GGLocator.getScope();
        registerBoundServer(this.scope, http);
        startWebSocketServer(schema.ws, (incoming: any, outgoing: any) => this.onConnection(incoming, outgoing), {
            http,
            middlewares,
            teardownSpreadMs: this.config.teardownSpreadMs,
        });
    }

    private subjectName(channel: string, key: string): string {
        return `${this.prefix}:v1:${channel}:${key}`;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Connections
    // ------------------------------------------------------------------------------------------------------------

    private onConnection(incoming: any, outgoing: any): void {
        const conn = new Connection(outgoing[GG_WS_SOCKET]);
        outgoing.onClose(() => this.closeConnection(conn));
        incoming.on({
            subscribe: (input: {id: number, channel: string, params: unknown}) => this.subscribe(conn, input),
            unsubscribe: async ({id}: {id: number}) => this.unsubscribe(conn, id),
            resync: async ({id}: {id: number}) => this.clientResync(conn, id),
            flush: async () => ({}),
        });
        this.config.onConnection?.({
            close: () => conn.socket.close(),
            closeAt: (epochMs: number) => {
                const timer = GGLocator.setTimeout(() => conn.socket.close(), Math.max(0, epochMs - Date.now()));
                conn.timers.add(timer);
            },
        });
    }

    private closeConnection(conn: Connection): void {
        conn.closed = true;
        for (const token of conn.pending.values()) token.cancelled = true;
        conn.pending.clear();
        for (const member of [...conn.members.values()]) this.removeMember(member);
        for (const timer of conn.timers) clearTimeout(timer);
        conn.timers.clear();
    }

    private async subscribe(conn: Connection, {id, channel, params}: {id: number, channel: string, params: unknown}): Promise<{key: GGChannelKey}> {
        if (!Number.isInteger(id) || id <= conn.maxId) {
            throw new VALIDATION_ERROR([], {displayMessage: "Subscription ids must be increasing integers"});
        }
        conn.maxId = id;
        if (conn.members.size + conn.pending.size >= this.limits.maxSubscriptionsPerConnection) {
            throw new SERVER_ERROR({displayMessage: `More than ${this.limits.maxSubscriptionsPerConnection} subscriptions on one connection`});
        }
        if (conn.pending.size >= this.limits.maxPendingPerConnection) {
            throw new SERVER_ERROR({displayMessage: `More than ${this.limits.maxPendingPerConnection} subscribes in flight`});
        }
        const token = {cancelled: false};
        conn.pending.set(id, token);
        let resolved: GGChannelResolved;
        try {
            resolved = await this.resolve(channel, params);
        } catch (error) {
            const err = asError(error);
            if (GG_METRICS.has()) GGChannelMetrics.subscribes.inc(1, {channel, result: err.type});
            throw err;
        } finally {
            conn.pending.delete(id);
        }
        if (GG_METRICS.has()) GGChannelMetrics.subscribes.inc(1, {channel, result: "OK"});
        if (token.cancelled || conn.closed) return {key: resolved.key};

        const subject = this.subjectFor(channel, resolved.key);
        const member = new Member(conn, id, subject, params, resolved.tags);
        subject.members.add(member);
        conn.members.set(id, member);
        if (GG_METRICS.has()) GGChannelMetrics.subscriptionsActive.inc(1, {channel});
        void this.sync(member, "subscribe");
        return {key: resolved.key};
    }

    private unsubscribe(conn: Connection, id: number): void {
        const token = conn.pending.get(id);
        if (token) token.cancelled = true;
        const member = conn.members.get(id);
        if (member) this.removeMember(member);
    }

    private async clientResync(conn: Connection, id: number): Promise<void> {
        const member = conn.members.get(id);
        if (!member) {
            this.sendError(conn, id, new NOT_FOUND({displayMessage: "No such subscription"}), true);
            return;
        }
        const now = Date.now();
        if (now - conn.resyncWindow.start >= 1000) conn.resyncWindow = {start: now, count: 0};
        if (++conn.resyncWindow.count > this.limits.clientResyncsPerSecond) {
            this.sendError(conn, id, new SERVER_ERROR({displayMessage: "Too many resyncs"}), false);
            return;
        }
        let resolved: GGChannelResolved;
        try {
            resolved = await this.resolve(member.subject.channel, member.params);
        } catch (error) {
            const err = asError(error);
            if (conn.members.get(id) !== member) return;
            const permanent = PERMANENT_ERRORS.has(err.type);
            if (permanent) this.removeMember(member);
            this.sendError(conn, id, err, permanent);
            return;
        }
        if (conn.members.get(id) !== member) return;
        if (resolved.key !== member.subject.key) {
            this.removeMember(member);
            this.sendError(conn, id, new NOT_FOUND({displayMessage: "The subscription's key changed; subscribe again"}), true);
            return;
        }
        member.tags = resolved.tags;
        await this.sync(member, "client");
    }

    private async resolve(channel: string, params: unknown): Promise<GGChannelResolved> {
        const result = await this.hooks.run("resolve", () => this.config.resolve(channel, params));
        return typeof result === "string" ? {key: result} : result;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Subjects and the bus
    // ------------------------------------------------------------------------------------------------------------

    private subjectFor(channel: string, key: GGChannelKey): Subject {
        const name = this.subjectName(channel, key);
        let subject = this.subjects.get(name);
        if (subject) return subject;
        const created = new Subject(name, channel, key);
        created.sub = this.config.bus.subscribe(name, {
            message: message => this.onBusMessage(created, message),
            gap: () => this.onBusGap(created),
        });
        this.subjects.set(name, created);
        if (GG_METRICS.has()) GGChannelMetrics.subjectsActive.inc(1);
        return created;
    }

    private removeMember(member: Member): void {
        const {conn, subject} = member;
        if (conn.members.get(member.id) === member) conn.members.delete(member.id);
        if (!subject.members.delete(member)) return;
        if (GG_METRICS.has()) GGChannelMetrics.subscriptionsActive.dec(1, {channel: subject.channel});
        if (subject.members.size > 0) return;
        subject.sub.close();
        this.subjects.delete(subject.name);
        if (GG_METRICS.has()) GGChannelMetrics.subjectsActive.dec(1);
    }

    private onBusMessage(subject: Subject, message: GGChannelBusMessage): void {
        const control = message.meta?.[CONTROL];
        if (control === "resync") {
            for (const member of subject.members) this.requestSync(member, "publisher");
            return;
        }
        if (control === "revoke") {
            this.revokeMembers(subject, message.meta);
            return;
        }
        let part = '"m":' + message.data;
        const headers = headersOf(message.meta);
        if (headers) part += ',"h":' + JSON.stringify(headers);
        let eventFrame: string | undefined;
        const sent = new Set<Connection>();
        for (const member of subject.members) {
            if (member.state === "live") {
                if (sent.has(member.conn)) continue;
                eventFrame ??= Message.createEncoded("GGChannels.e", "{" + subject.prefix + "," + part + "}");
                this.send(member.conn, eventFrame);
                sent.add(member.conn);
            } else if (member.state === "syncing") {
                if (member.overflow) continue;
                member.queueBytes += part.length;
                if (member.queueBytes > this.limits.maxQueuedBytes) {
                    member.overflow = true;
                    member.queue = [];
                } else {
                    member.queue.push(part);
                }
            } else if (GG_METRICS.has()) {
                GGChannelMetrics.framesDropped.inc(1, {reason: "stale"});
            }
        }
    }

    private revokeMembers(subject: Subject, meta: Record<string, string> | undefined): void {
        const filter = headersOf(meta) ?? {};
        for (const member of [...subject.members]) {
            if (!Object.entries(filter).every(([k, v]) => member.tags?.[k] === v)) continue;
            this.removeMember(member);
            this.sendError(member.conn, member.id, new FORBIDDEN({displayMessage: "Access to this channel was revoked"}), true);
            if (GG_METRICS.has()) GGChannelMetrics.revokes.inc(1, {channel: subject.channel});
        }
    }

    private onBusGap(subject: Subject): void {
        subject.epoch++;
        if (GG_METRICS.has()) GGChannelMetrics.busGaps.inc(1);
        for (const member of subject.members) {
            if (member.state !== "live") continue;
            const delay = Math.random() * this.limits.resyncSpreadMs;
            const timer = this.timeout(() => {
                member.conn.timers.delete(timer);
                this.requestSync(member, "gap");
            }, delay);
            member.conn.timers.add(timer);
        }
    }

    // ------------------------------------------------------------------------------------------------------------
    // Sync: a snapshot, then every event since the subscription is live (docs/design/channels.md §5)
    // ------------------------------------------------------------------------------------------------------------

    /**
     * A resync the server decides on (a gap, a publisher's resync, a slow connection): its snapshot goes to every
     * listener. One for a member already syncing runs once more after it, so a snapshot taken too early is replaced.
     */
    private requestSync(member: Member, reason: string): void {
        member.forAll = true;
        if (member.state === "syncing") {
            member.syncAgain = true;
            return;
        }
        void this.sync(member, reason);
    }

    private async sync(member: Member, reason: string): Promise<void> {
        if (member.state === "syncing") return;
        const {conn, subject} = member;
        member.state = "syncing";
        const token = ++member.syncToken;
        const alive = () => !conn.closed && conn.members.get(member.id) === member && member.syncToken === token;
        if (GG_METRICS.has()) GGChannelMetrics.resyncs.inc(1, {reason});

        for (let attempt = 0; attempt < this.limits.syncAttempts; attempt++) {
            if (attempt > 0) await delay(100 * 2 ** attempt);
            if (!alive()) return;
            // Everything delivered from here on is queued; the subscription goes live below before the snapshot is read.
            member.queue = [];
            member.queueBytes = 0;
            member.overflow = false;
            member.syncAgain = false;
            let snapshot: GGChannelSnapshot;
            let epoch: number;
            try {
                await subject.sub.whenLive();
                if (!alive()) return;
                epoch = subject.epoch;
                snapshot = await this.readSnapshot(subject);
            } catch (error) {
                if (!alive()) return;
                member.state = "stale";
                this.sendError(conn, member.id, asError(error), false);
                return;
            }
            if (!alive()) return;
            // A gap during the read, an overflowing queue, or a publisher's resync make this read unusable.
            if (subject.epoch !== epoch || member.overflow || member.syncAgain) continue;

            const body = '{"i":' + member.id + ',"k":' + JSON.stringify(subject.key) + (member.forAll ? ',"a":1' : "") + (snapshot.d === undefined ? "" : ',"d":' + snapshot.d) + "}";
            member.forAll = false;
            if (!await this.drained(conn, body.length) || !alive()) return;
            this.send(conn, Message.createEncoded("GGChannels.s", body));
            for (const part of member.queue) this.send(conn, Message.createEncoded("GGChannels.q", '{"i":' + member.id + "," + part + "}"));
            member.queue = [];
            member.queueBytes = 0;
            member.state = conn.slowSince === undefined ? "live" : "stale";
            return;
        }
        member.state = "stale";
        this.sendError(conn, member.id, new SERVER_ERROR({displayMessage: "Could not sync the subscription; retry"}), false);
    }

    /** One read serves every member that started syncing before it was requested; a later one waits for the next. */
    private readSnapshot(subject: Subject): Promise<GGChannelSnapshot> {
        if (subject.read && !subject.read.started) return subject.read.promise;
        const read = {started: false, promise: undefined as unknown as Promise<GGChannelSnapshot>};
        // Started a moment later, so the members that start syncing in the same tick share it.
        read.promise = delay(0).then(() => this.hooks.run("snapshot", async () => {
            read.started = true;
            const start = performance.now();
            try {
                return await this.config.snapshot(subject.channel, subject.key);
            } finally {
                if (GG_METRICS.has()) GGChannelMetrics.snapshotDuration.observe(performance.now() - start);
            }
        }));
        subject.read = read;
        return read.promise;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Sending and slow consumers
    // ------------------------------------------------------------------------------------------------------------

    private send(conn: Connection, frame: string): void {
        if (!conn.socket.sendFrame(frame)) return;
        if (conn.slowSince === undefined && conn.socket.bufferedAmount() > this.limits.highWaterBytes) this.markSlow(conn);
    }

    /** Stop sending events to a connection that can't keep up; resync its subscriptions one by one once it drains. */
    private markSlow(conn: Connection): void {
        conn.slowSince = Date.now();
        for (const member of conn.members.values()) if (member.state === "live") member.state = "stale";
        if (GG_METRICS.has()) GGChannelMetrics.framesDropped.inc(1, {reason: "slow_consumer"});
        void (async () => {
            if (!await this.drained(conn, 0, this.limits.lowWaterBytes)) return;
            conn.slowSince = undefined;
            for (const member of [...conn.members.values()]) {
                if (member.state !== "stale" || conn.members.get(member.id) !== member) continue;
                member.forAll = true;
                await this.sync(member, "slow_consumer");
            }
        })();
    }

    /** Waits until `bytes` more fit under the limit; closes the connection and returns false if that takes too long. */
    private async drained(conn: Connection, bytes: number, limit = this.limits.highWaterBytes): Promise<boolean> {
        const start = Date.now();
        while (conn.socket.bufferedAmount() + bytes > limit && conn.socket.bufferedAmount() > 0) {
            if (conn.closed) return false;
            if (Date.now() - start > this.limits.slowCloseMs) {
                GGLog.warn(this, "Closing a channel connection that stopped reading");
                conn.socket.close();
                return false;
            }
            await delay(DRAIN_POLL_MS);
        }
        return !conn.closed;
    }

    private sendError(conn: Connection, id: number, error: ERROR<any, any>, permanent: boolean): void {
        this.send(conn, Message.createEncoded("GGChannels.x", JSON.stringify({i: id, error: error.toJSON(), permanent})));
    }

    private timeout(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
        return this.scope ? this.scope.setTimeout(fn, ms) : setTimeout(fn, ms);
    }
}

/** Concurrency for resolve/snapshot hooks, with a bounded queue whose waiters give up after a deadline. */
class HookLimiter {
    private running = 0;
    private readonly queue: Array<{start(): void, timer: ReturnType<typeof setTimeout>}> = [];
    private readonly limits: GGChannelServerLimits;

    constructor(limits: GGChannelServerLimits) {
        this.limits = limits;
    }

    public async run<T>(hook: string, fn: () => T | Promise<T>): Promise<Awaited<T>> {
        if (this.running >= this.limits.hookConcurrency) {
            if (this.queue.length >= this.limits.hookQueueSize) throw this.busy(hook);
            await new Promise<void>((resolve, reject) => {
                const entry = {
                    start: resolve,
                    timer: setTimeout(() => {
                        this.queue.splice(this.queue.indexOf(entry), 1);
                        reject(this.busy(hook));
                    }, this.limits.hookQueueTimeoutMs),
                };
                this.queue.push(entry);
            });
        }
        this.running++;
        try {
            const result = await fn();
            if (GG_METRICS.has()) GGChannelMetrics.hookCalls.inc(1, {hook, result: "OK"});
            return result;
        } catch (error) {
            if (GG_METRICS.has()) GGChannelMetrics.hookCalls.inc(1, {hook, result: asError(error).type});
            throw error;
        } finally {
            this.running--;
            const next = this.queue.shift();
            if (next) {
                clearTimeout(next.timer);
                next.start();
            }
        }
    }

    private busy(hook: string): ERROR<any, any> {
        if (GG_METRICS.has()) GGChannelMetrics.hookCalls.inc(1, {hook, result: "BUSY"});
        return new SERVER_ERROR({displayMessage: "The channel server is busy; retry"});
    }
}

function asError(error: unknown): ERROR<any, any> {
    if (error instanceof ERROR) return error;
    GGLog.error("GGChannelServer", "Channel hook failed", error instanceof Error ? error : new Error(String(error)));
    return new SERVER_ERROR({displayMessage: "Channel hook failed"});
}

function headersOf(meta: Record<string, string> | undefined): Record<string, string> | undefined {
    if (!meta) return undefined;
    let headers: Record<string, string> | undefined;
    for (const [k, v] of Object.entries(meta)) {
        if (k === CONTROL) continue;
        (headers ??= {})[k] = v;
    }
    return headers;
}

function delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}
