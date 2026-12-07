import type {GGTransportMiddleware} from "@grest-ts/context";
import type {GGHttpServer} from "@grest-ts/http";
import {GGLocator, GGLocatorScope} from "@grest-ts/locator";
import {GGLog} from "@grest-ts/logger";
import {GG_METRICS} from "@grest-ts/metrics";
import {sleep} from "@grest-ts/common";
import {ERROR, FORBIDDEN, GGIssueInvalid, IsNumber, IsObject, NOT_FOUND, SERVER_ERROR, VALIDATION_ERROR} from "@grest-ts/schema";
import {GG_WS_SOCKET, Message, startWebSocketServer, type GGSocket} from "@grest-ts/websocket/internal";
import type {GGChannelBus, GGChannelBusMessage, GGChannelBusSubscription} from "../bus/GGChannelBus";
import type {GGChannelHandled} from "../channel/GGChannel";
import {GGChannelRouter} from "../channel/GGChannel";
import {MAX_SNAPSHOT_CHARS, type GGChannelFrame, type GGChannelKey, type GGChannelSnapshot} from "../channel/frames";
import {PERMANENT_CHANNEL_ERRORS, type GGChannelSchema} from "../schema/GGChannelSchema";
import {registerBoundServer} from "./boundServers";
import {GGChannelMetrics} from "./GGChannelMetrics";
import {GGChannelPublishPromise, type GGChannelPublisher} from "./GGChannelPublisher";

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

const count = (min: number) => IsNumber.min(min).multipleOf(1).orUndefined;

/** `GGChannelServer` limits, every field optional (the default applies): an object, or a `GGSetting` followed live. */
export const IsGGChannelServerLimits = IsObject({
    /** Subscriptions one connection may hold; more are refused with SERVER_ERROR. */
    maxSubscriptionsPerConnection: count(1),
    /** Subscribes one connection may have in flight (resolving, not yet answered). */
    maxPendingPerConnection: count(1),
    /** Concurrent resolve/snapshot hook calls per instance; the rest queue. */
    hookConcurrency: count(1),
    /** Hook calls that may wait for a slot; beyond it a call fails transiently. */
    hookQueueSize: count(0),
    /** A queued hook call still waiting after this long fails transiently. */
    hookQueueTimeoutMs: count(0),
    /** Events queued per subscription while it waits for its snapshot. */
    maxQueuedBytes: count(0),
    /** A connection whose send buffer passes this stops getting events and resyncs once below `lowWaterBytes`. */
    highWaterBytes: count(0),
    /** A slow connection's subscriptions resync once its send buffer is below this. */
    lowWaterBytes: count(0),
    /** A connection still above high water after this long is closed. */
    slowCloseMs: count(0),
    /** A resolve or snapshot hook that hasn't answered by then fails transiently (the client retries). */
    hookTimeoutMs: count(1),
    /** How long a bus subscription may take to go live before a sync fails transiently. */
    liveTimeoutMs: count(1),
    /** After a bus gap, resyncs are spread over this window. */
    resyncSpreadMs: count(0),
    /** Resyncs a connection may ask for per second; beyond it they fail transiently. */
    clientResyncsPerSecond: count(1),
    /** Snapshot reads a sync makes after its queue overflowed before it fails transiently. */
    syncAttempts: count(1),
}).refine(fitsSnapshot, new GGIssueInvalid("channels.highWaterBytes", "highWaterBytes must hold a full snapshot plus maxQueuedBytes"));
/** What `limits` overrides: every field optional, the default applies. */
export type GGChannelServerLimits = typeof IsGGChannelServerLimits.infer;
type Limits = {[K in keyof GGChannelServerLimits]-?: Exclude<GGChannelServerLimits[K], undefined>};

const DEFAULT_CHANNEL_LIMITS: Limits = {
    maxSubscriptionsPerConnection: 256,
    maxPendingPerConnection: 32,
    hookConcurrency: 64,
    hookQueueSize: 10_000,
    hookQueueTimeoutMs: 30_000,
    maxQueuedBytes: 1024 * 1024,
    // Above a full snapshot plus a full queue, so a subscription's own sync can't mark its connection slow.
    highWaterBytes: 4 * 1024 * 1024,
    lowWaterBytes: 1024 * 1024,
    slowCloseMs: 30_000,
    hookTimeoutMs: 30_000,
    liveTimeoutMs: 10_000,
    resyncSpreadMs: 5_000,
    clientResyncsPerSecond: 10,
    syncAttempts: 3,
};

interface GGChannelServerBaseConfig {
    /** How socket-server instances share publishes: `GGChannelMemoryBus` for one, `@grest-ts/channels-redis` for several. */
    bus: GGChannelBus
    /** Called for each new connection, in its context (the handshake's session), to apply policy such as `closeAt`. */
    onConnection?(connection: GGChannelConnection): void
    /** Bus subjects are `{prefix}:v1:{channel}:{key}`; apps sharing a bus need distinct prefixes. Default "gg-channels". */
    subjectPrefix?: string
    /** On teardown, spread socket closes over this window so clients don't all reconnect at once. Default 0. */
    teardownSpreadMs?: number
    /** Overrides of the defaults: an object, or a `GGSetting` with `IsGGChannelServerLimits`, followed live. */
    limits?: GGChannelServerLimits | {get(): GGChannelServerLimits, watch(listener: (value: GGChannelServerLimits) => void): () => void}
}

/** The socket server runs where the data is: each channel's typed handler answers directly. */
export interface GGChannelServerLocalConfig<TPrincipal> extends GGChannelServerBaseConfig {
    /** The handlers known at construction; `server.handle(...)` adds more later. */
    channels?: readonly GGChannelHandled<TPrincipal>[]
    /** Who the connection belongs to, read from the session the handshake's wires set (e.g. `() => UserContext.assert()`). */
    principal(): TPrincipal
}

/** Another service owns the data: these hooks ask it, typically through your own backchannel contract and a GGChannelRouter there. */
export interface GGChannelServerRemoteConfig extends GGChannelServerBaseConfig {
    /**
     * The key a subscriber gets for what it asked: check access and map params to the canonical key. Runs in the
     * connection's context, so it reads the session the handshake's wires set. Called again on every resync the client
     * asks for. Throw NOT_FOUND / FORBIDDEN to refuse.
     */
    resolve(channel: string, params: unknown): GGChannelResolved | GGChannelKey | Promise<GGChannelResolved | GGChannelKey>
    /** The current state for a key, read strongly consistent with what publishers commit. */
    snapshot(channel: string, key: GGChannelKey): GGChannelSnapshot | Promise<GGChannelSnapshot>
    /** As a channel handler's `watch`: the key got its first subscriber on this instance; the function returned runs when the last leaves. */
    watch?(channel: string, key: GGChannelKey): (() => void) | void
}

export type GGChannelServerConfig<TPrincipal = unknown> = GGChannelServerLocalConfig<TPrincipal> | GGChannelServerRemoteConfig;

const DRAIN_POLL_MS = 250;
/** Bus meta keys starting with this are the framework's own; frames may not carry such headers. */
const RESERVED_META = "gg-";
const CONTROL = "gg-c";
const REVOKED_SUBJECT = "gg-s";
/** Revokes seen recently, to check subscribes whose resolve was running while one arrived. */
const REVOKE_LOG_SIZE = 1000;
/** A gap's resyncs run in this many batches across `resyncSpreadMs`: one timer per batch, not per subscription. */
const GAP_RESYNC_BATCHES = 20;
/** The longest a Node timer can wait; a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** A revoke-log entry for revokes that may have been lost: no subscribe in flight can be checked against them. */
const LOST_REVOKES = "*";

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
    /** The queue outgrew its limit and stopped taking events. */
    public overflow = false;
    /** Bumped by whatever makes a snapshot read in flight unusable: a bus gap, an overflow, a resync request. */
    public invalidated = 0;
    /** The next snapshot replaces every listener's state, not only a newly added listener's: events may have been lost. */
    public forAll = false;
    /** A sync is in flight: one runs at a time, and a request meanwhile makes it read again. */
    public running = false;
    /** Revokes may have been lost: only a client resync, which re-runs resolve, may make it live again. */
    public recheck = false;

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
    /** The snapshot read members can still join: cleared the moment it is requested. */
    public read?: Promise<GGChannelSnapshot>;
    public readonly sub: GGChannelBusSubscription;
    /** `"t":…,"k":…`, the start of every event frame of this subject. */
    public readonly eventHead: string;
    public readonly keyJson: string;
    public readonly name: string;
    public readonly channel: string;
    public readonly key: GGChannelKey;
    /** A member's queue holds at least this much: one of its largest events; 0 when the server doesn't handle the channel. */
    public readonly minQueueChars: number;
    public unwatch?: () => void;

    constructor(name: string, channel: string, key: GGChannelKey, minQueueChars: number, subscribe: (subject: Subject) => GGChannelBusSubscription) {
        this.name = name;
        this.channel = channel;
        this.key = key;
        this.minQueueChars = minQueueChars;
        this.sub = subscribe(this);
        this.keyJson = JSON.stringify(key);
        this.eventHead = '"t":' + JSON.stringify(channel) + ',"k":' + this.keyJson;
    }
}

class Connection {
    public readonly members = new Map<number, Member>();
    public readonly pending = new Map<number, {cancelled: boolean}>();
    public closeTimer?: ReturnType<typeof setTimeout>;
    public maxId = 0;
    /** The bus message last sent to this connection, so one sent for several of its subscriptions goes once. */
    public lastMessage = 0;
    public closed = false;
    public slowSince?: number;
    public resyncWindow = {start: 0, count: 0};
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
export class GGChannelServer<TPrincipal = unknown> implements GGChannelPublisher {

    private readonly config: GGChannelServerConfig<TPrincipal>;
    private readonly resolveHook: (channel: string, params: unknown) => Promise<GGChannelResolved | GGChannelKey> | GGChannelResolved | GGChannelKey;
    private readonly snapshotHook: (channel: string, key: GGChannelKey) => Promise<GGChannelSnapshot> | GGChannelSnapshot;
    private readonly watchHook?: (channel: string, key: GGChannelKey) => (() => void) | void;
    private readonly revokeSub: GGChannelBusSubscription;
    private readonly readLimits: () => Limits;
    private current?: Limits;
    private unwatchLimits?: () => void;
    private readonly prefix: string;
    private readonly subjects = new Map<string, Subject>();
    private readonly hooks: HookLimiter;
    private readonly revokeLog: Array<{seq: number, subject: string, filter: Record<string, string>}> = [];
    private revokeSeq = 0;
    private messageSeq = 0;
    private scope?: GGLocatorScope;
    private readonly router?: GGChannelRouter<TPrincipal>;

    constructor(config: GGChannelServerConfig<TPrincipal>) {
        this.config = config;
        const limits = config.limits;
        if (limits && "get" in limits) {
            // A setting can't be read before the config store starts (after compose), nor outside the runtime's scope.
            const scope = GGLocator.tryGetScope();
            const follow = (): Limits => {
                const first = fitLimits(limits.get(), DEFAULT_CHANNEL_LIMITS);
                this.unwatchLimits ??= limits.watch(value => { this.current = fitLimits(value, this.current ?? first); });
                return first;
            };
            this.readLimits = () => {
                const runIn = scope ?? this.scope;
                return runIn ? runIn.run(follow) : follow();
            };
        } else {
            const fixed = {...DEFAULT_CHANNEL_LIMITS, ...IsGGChannelServerLimits.parse(limits ?? {})};
            this.readLimits = () => fixed;
        }
        this.prefix = config.subjectPrefix ?? "gg-channels";
        this.hooks = new HookLimiter(() => this.limits, this.timeout);
        if (!("resolve" in config)) {
            const router = new GGChannelRouter(config.channels);
            this.router = router;
            this.resolveHook = (channel, params) => router.resolve(channel, params, config.principal());
            this.snapshotHook = (channel, key) => router.snapshot(channel, key);
            this.watchHook = (channel, key) => router.watch(channel, key);
        } else {
            this.resolveHook = config.resolve;
            this.snapshotHook = config.snapshot;
            this.watchHook = config.watch;
        }
        // Revokes go to every instance, not only those holding the key: a subscribe still in `resolve` must see them.
        this.revokeSub = config.bus.subscribe(this.revokeSubject(), {
            message: message => this.onRevoke(message),
            gap: () => this.onRevokeGap(),
        });
    }

    /**
     * Add channel handlers after construction, e.g. from modules that compose later. Until a channel is handled, a
     * subscribe to it is CHANNEL_INCOMPATIBLE. Throws for a channel already handled, and on a server built with remote hooks.
     */
    public handle(...handled: GGChannelHandled<TPrincipal>[]): void {
        if (!this.router) throw new Error("GGChannelServer.handle(): this server asks remote hooks; handle the channels where the data is");
        this.router.add(handled);
    }

    private get limits(): Limits {
        this.current ??= this.readLimits();
        return this.current;
    }

    /**
     * Put frames on the bus in order. A frame for a key is accepted only after the one before it, so send one key's
     * frames in one call or one after another. Stops at the first failure: SERVER_ERROR says how many were accepted.
     */
    public publish(frames: readonly GGChannelFrame[]): GGChannelPublishPromise {
        return new GGChannelPublishPromise(frames, batch => this.sendFrames(batch));
    }

    private async sendFrames(frames: readonly GGChannelFrame[]): Promise<void> {
        frames.forEach(assertFrame);
        for (let i = 0; i < frames.length; i++) {
            const frame = frames[i];
            const subject = this.subjectName(frame.t, frame.k);
            try {
                if (frame.c === "revoke") {
                    const meta = {...frame.r, [CONTROL]: "revoke", [REVOKED_SUBJECT]: subject};
                    // On the key's subject it is ordered with the key's events; on the shared one it reaches pending subscribes.
                    await this.config.bus.publish(subject, {data: "", meta});
                    await this.config.bus.publish(this.revokeSubject(), {data: "", meta});
                } else {
                    const meta: Record<string, string> = {...frame.h};
                    if (frame.c) meta[CONTROL] = frame.c;
                    await this.config.bus.publish(subject, {data: frame.m ?? "", meta});
                }
                if (GG_METRICS.has()) GGChannelMetrics.published.inc(1, {channel: frame.t, result: "OK"});
            } catch (error) {
                if (GG_METRICS.has()) GGChannelMetrics.published.inc(1, {channel: frame.t, result: "ERROR"});
                throw new SERVER_ERROR({
                    displayMessage: `Channel publish failed after ${i} of ${frames.length} frames`,
                    debugData: {accepted: i},
                    originalError: error,
                });
            }
        }
    }

    /** @internal Called by `GGHttp.channels()`. */
    public bind(schema: GGChannelSchema, http: GGHttpServer, middlewares: GGTransportMiddleware[]): void {
        if (this.scope) throw new Error("A GGChannelServer is bound to one socket schema");
        this.scope = GGLocator.getScope();
        registerBoundServer(this.scope, {
            http,
            publish: frames => this.sendFrames(frames),
            subjects: (channel, key) => name => {
                if (channel === undefined && name === this.revokeSubject()) return true;
                const subject = this.subjects.get(name);
                return subject !== undefined && (channel === undefined || subject.channel === channel) && (key === undefined || subject.key === key);
            },
        });
        http.onTeardown(() => {
            this.revokeSub.close();
            this.unwatchLimits?.();
            this.unwatchLimits = () => undefined; // A read after teardown must not watch again.
        });
        startWebSocketServer(schema.ws, (incoming: any, outgoing: any) => this.onConnection(incoming, outgoing), {
            http,
            middlewares,
            teardownSpreadMs: this.config.teardownSpreadMs,
        });
    }

    private subjectName(channel: string, key: string): string {
        return `${this.prefix}:v1:${channel}:${key}`;
    }

    /** Channel names can't start with "~", so this never collides with a channel's subject. */
    private revokeSubject(): string {
        return `${this.prefix}:v1:~revoke`;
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
            closeAt: (epochMs: number) => this.closeAt(conn, epochMs),
        });
    }

    private closeConnection(conn: Connection): void {
        conn.closed = true;
        for (const token of conn.pending.values()) token.cancelled = true;
        conn.pending.clear();
        for (const member of [...conn.members.values()]) this.removeMember(member);
        clearTimeout(conn.closeTimer);
    }

    /** One deadline per connection, replaced on each call; re-armed in steps, as a timer can't wait past ~24.8 days. */
    private closeAt(conn: Connection, epochMs: number): void {
        clearTimeout(conn.closeTimer);
        if (conn.closed) return;
        const wait = epochMs - Date.now();
        if (wait <= 0) {
            conn.socket.close();
            return;
        }
        conn.closeTimer = GGLocator.setTimeout(() => this.closeAt(conn, epochMs), Math.min(wait, MAX_TIMER_MS));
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
        let revokesBefore: number;
        try {
            // Revokes are only seen once their subscription is live; a resolve before that could miss one.
            await this.whenLive(this.revokeSub);
            revokesBefore = this.revokeSeq;
            resolved = await this.resolve(channel, params);
        } catch (error) {
            const err = asError(error);
            if (GG_METRICS.has()) GGChannelMetrics.subscribes.inc(1, {channel, result: err.type});
            throw err;
        } finally {
            conn.pending.delete(id);
        }
        // A revoke that arrived while resolve ran may have been decided on the access resolve read before it: retry,
        // and resolve decides again.
        if (this.accessChangedSince(revokesBefore, this.subjectName(channel, resolved.key), resolved.tags)) {
            if (GG_METRICS.has()) GGChannelMetrics.subscribes.inc(1, {channel, result: "SERVER_ERROR"});
            throw accessChanged();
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
        // A re-check the server asked for (after revokes may have been lost) isn't the client's to ration.
        if (!member.recheck && ++conn.resyncWindow.count > this.limits.clientResyncsPerSecond) {
            this.sendError(conn, id, new SERVER_ERROR({displayMessage: "Too many resyncs"}), false);
            return;
        }
        let resolved: GGChannelResolved;
        let revokesBefore: number;
        try {
            await this.whenLive(this.revokeSub);
            revokesBefore = this.revokeSeq;
            resolved = await this.resolve(member.subject.channel, member.params);
        } catch (error) {
            if (conn.members.get(id) === member) this.fail(member, asError(error));
            return;
        }
        if (conn.members.get(id) !== member) return;
        if (resolved.key !== member.subject.key) {
            this.fail(member, new NOT_FOUND({displayMessage: "The subscription's key changed; subscribe again"}));
            return;
        }
        if (this.accessChangedSince(revokesBefore, member.subject.name, resolved.tags)) {
            this.fail(member, accessChanged());
            return;
        }
        member.tags = resolved.tags;
        member.recheck = false;
        await this.sync(member, "client");
    }

    private async resolve(channel: string, params: unknown): Promise<GGChannelResolved> {
        const result = await this.hooks.run("resolve", () => this.resolveHook(channel, params));
        return typeof result === "string" ? {key: result} : result;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Subjects and the bus
    // ------------------------------------------------------------------------------------------------------------

    private subjectFor(channel: string, key: GGChannelKey): Subject {
        const name = this.subjectName(channel, key);
        let subject = this.subjects.get(name);
        if (subject) return subject;
        const created = new Subject(name, channel, key, queueRoomFor(this.router?.maxMessageCharsOf(channel) ?? 0), subject => this.config.bus.subscribe(name, {
            message: message => this.onBusMessage(subject, message),
            gap: () => this.onBusGap(subject),
        }));
        this.subjects.set(name, created);
        if (GG_METRICS.has()) GGChannelMetrics.subjectsActive.inc(1);
        if (this.watchHook) {
            const watch = this.watchHook;
            const unwatch = guarded(`watch of ${channel}`, () => watch(channel, key));
            if (typeof unwatch === "function") created.unwatch = unwatch;
        }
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
        const unwatch = subject.unwatch;
        if (unwatch) guarded(`unwatch of ${subject.channel}`, unwatch);
    }

    private onBusMessage(subject: Subject, message: GGChannelBusMessage): void {
        const control = message.meta?.[CONTROL];
        if (control === "resync") {
            for (const member of subject.members) this.requestSync(member, "publisher");
            return;
        }
        if (control === "revoke") {
            this.revokeMembers(subject, headersOf(message.meta) ?? {});
            return;
        }
        // A control this version doesn't know (a newer server during a rolling deploy) is no event.
        if (control !== undefined) return;
        let part = '"m":' + message.data;
        const headers = headersOf(message.meta);
        if (headers) part += ',"h":' + JSON.stringify(headers);
        let eventFrame: string | undefined;
        const seq = ++this.messageSeq;
        for (const member of subject.members) {
            if (member.state !== "live" || member.conn.lastMessage === seq) continue;
            member.conn.lastMessage = seq;
            eventFrame ??= Message.createEncoded("GGChannels.e", "{" + subject.eventHead + "," + part + "}");
            this.send(member.conn, eventFrame);
        }
        for (const member of subject.members) {
            if (member.state === "syncing") {
                if (member.overflow) continue;
                // The connection got it as an event already (another of its subscriptions has the key): the client
                // gives it only to listeners whose state the coming snapshot sets.
                const queued = member.conn.lastMessage === seq ? '"r":1,' + part : part;
                member.queueBytes += queued.length;
                if (member.queueBytes > Math.max(this.limits.maxQueuedBytes, subject.minQueueChars)) {
                    member.overflow = true;
                    member.invalidated++;
                    member.forAll = true;
                    member.queue = [];
                } else {
                    member.queue.push(queued);
                }
            } else if (member.state === "stale" && GG_METRICS.has()) {
                GGChannelMetrics.framesDropped.inc(1, {reason: "stale"});
            }
        }
    }

    private onRevoke(message: GGChannelBusMessage): void {
        const name = message.meta?.[REVOKED_SUBJECT];
        if (!name) return;
        const filter = headersOf(message.meta) ?? {};
        this.revokeLog.push({seq: ++this.revokeSeq, subject: name, filter});
        if (this.revokeLog.length > REVOKE_LOG_SIZE) this.revokeLog.shift();
        const subject = this.subjects.get(name);
        if (subject) this.revokeMembers(subject, filter);
    }

    private revokeMembers(subject: Subject, filter: Record<string, string>): void {
        for (const member of [...subject.members]) {
            if (!matches(filter, member.tags)) continue;
            this.fail(member, new FORBIDDEN({displayMessage: "Access to this channel was revoked"}));
            if (GG_METRICS.has()) GGChannelMetrics.revokes.inc(1, {channel: subject.channel});
        }
    }

    /**
     * Revokes may have been lost: a subscribe in flight can't be checked, so it retries, and every subscription is told
     * to resync, which re-runs resolve where the session is.
     */
    private onRevokeGap(): void {
        GGLog.warn(this, "Channel revokes may have been lost; every subscription re-checks its access");
        this.revokeLog.push({seq: ++this.revokeSeq, subject: LOST_REVOKES, filter: {}});
        if (this.revokeLog.length > REVOKE_LOG_SIZE) this.revokeLog.shift();
        for (const subject of this.subjects.values()) {
            for (const member of subject.members) {
                member.recheck = true;
                member.invalidated++;
                member.state = "stale";
                this.sendError(member.conn, member.id, new SERVER_ERROR({displayMessage: "Access must be checked again; resync"}), false);
            }
        }
    }

    /** Whether a revoke since `seq` may apply to this subscription; true when the log no longer reaches back. */
    private accessChangedSince(seq: number, subject: string, tags: Record<string, string> | undefined): boolean {
        if (this.revokeSeq === seq) return false;
        if (this.revokeLog.length === 0 || this.revokeLog[0].seq > seq + 1) return true;
        return this.revokeLog.some(r => r.seq > seq && (r.subject === LOST_REVOKES || (r.subject === subject && matches(r.filter, tags))));
    }

    private onBusGap(subject: Subject): void {
        if (GG_METRICS.has()) GGChannelMetrics.busGaps.inc(1);
        const batches = new Map<number, Member[]>();
        for (const member of subject.members) {
            member.invalidated++;
            // Events may be lost for every listener, not only the one a sync in flight is for.
            member.forAll = true;
            if (member.state !== "live") continue;
            const batch = Math.floor(Math.random() * GAP_RESYNC_BATCHES);
            batches.set(batch, [...batches.get(batch) ?? [], member]);
        }
        for (const [batch, members] of batches) {
            this.timeout(() => {
                for (const member of members) if (member.conn.members.get(member.id) === member) this.requestSync(member, "gap");
            }, batch * this.limits.resyncSpreadMs / GAP_RESYNC_BATCHES);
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
        void this.sync(member, reason);
    }

    private async sync(member: Member, reason: string): Promise<void> {
        if (member.running) {
            member.invalidated++;
            return;
        }
        member.running = true;
        try {
            await this.runSync(member, reason);
        } finally {
            member.running = false;
        }
    }

    private async runSync(member: Member, reason: string): Promise<void> {
        const {conn, subject} = member;
        const alive = () => !conn.closed && conn.members.get(member.id) === member;
        if (GG_METRICS.has()) GGChannelMetrics.resyncs.inc(1, {reason});

        for (let attempt = 0; attempt < this.limits.syncAttempts; attempt++) {
            if (attempt > 0) await sleep(100 * 2 ** attempt);
            if (!alive()) return;
            if (member.recheck) {
                member.state = "stale";
                return;
            }
            // Everything delivered from here on is queued; the subscription goes live below before the snapshot is read.
            member.state = "syncing";
            member.queue = [];
            member.queueBytes = 0;
            member.overflow = false;
            let snapshot: GGChannelSnapshot;
            let generation: number;
            try {
                await this.whenLive(subject.sub);
                if (!alive()) return;
                generation = member.invalidated;
                snapshot = await this.readSnapshot(subject);
            } catch (error) {
                if (alive()) this.fail(member, asError(error));
                return;
            }
            if (!alive()) return;
            if (member.invalidated !== generation) continue;

            const body = '{"i":' + member.id + ',"k":' + subject.keyJson + (member.forAll ? ',"a":1' : "") + (snapshot.d === undefined ? "" : ',"d":' + snapshot.d) + "}";
            if (!await this.drained(conn, body.length + member.queueBytes) || !alive()) return;
            // Waiting for the buffer to drain takes time: a gap or a resync request meanwhile makes this read stale too.
            if (member.invalidated !== generation) continue;
            member.forAll = false;
            // The sync's own frames fit under high water (drained above), so they don't mark the connection slow.
            conn.socket.sendFrame(Message.createEncoded("GGChannels.s", body));
            for (const part of member.queue) conn.socket.sendFrame(Message.createEncoded("GGChannels.q", '{"i":' + member.id + "," + part + "}"));
            member.queue = [];
            member.queueBytes = 0;
            member.state = conn.slowSince === undefined ? "live" : "stale";
            return;
        }
        this.fail(member, new SERVER_ERROR({displayMessage: "Could not sync the subscription; retry"}));
    }

    /** A permanent error ends the subscription; a transient one leaves it stale for the client to resync. */
    private fail(member: Member, error: ERROR<any, any>): void {
        const permanent = PERMANENT_CHANNEL_ERRORS.has(error.type);
        if (permanent) {
            this.removeMember(member);
        } else {
            member.state = "stale";
            // A sync in flight lost events meanwhile.
            member.invalidated++;
        }
        this.sendError(member.conn, member.id, error, permanent);
    }

    /** One read serves every member that started syncing before it was requested; a later one waits for the next. */
    private readSnapshot(subject: Subject): Promise<GGChannelSnapshot> {
        if (subject.read) return subject.read;
        // Started a moment later, so the members that start syncing in the same tick share it.
        const read: Promise<GGChannelSnapshot> = sleep(0).then(() => this.hooks.run("snapshot", async () => {
            if (subject.read === read) subject.read = undefined;
            const start = performance.now();
            try {
                return assertSnapshot(await this.snapshotHook(subject.channel, subject.key), subject.channel);
            } finally {
                if (GG_METRICS.has()) GGChannelMetrics.snapshotDuration.observe(performance.now() - start);
            }
        }));
        subject.read = read;
        // A read refused before it started (the hook queue is full) must not be handed to later syncs.
        const settled = () => { if (subject.read === read) subject.read = undefined; };
        read.then(settled, settled);
        return read;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Sending and slow consumers
    // ------------------------------------------------------------------------------------------------------------

    private send(conn: Connection, frame: string): void {
        if (!conn.socket.sendFrame(frame)) return;
        if (conn.slowSince === undefined && conn.socket.bufferedAmount() > this.highWaterBytes()) this.markSlow(conn);
    }

    /** Above the largest handled snapshot plus a full queue, so a raised channel's own sync can't mark its connection slow. */
    private highWaterBytes(): number {
        const {highWaterBytes, maxQueuedBytes} = this.limits;
        if (!this.router) return highWaterBytes;
        const syncRoom = this.router.maxSnapshotChars + FRAME_ENVELOPE_CHARS + Math.max(maxQueuedBytes, queueRoomFor(this.router.maxMessageChars));
        return Math.max(highWaterBytes, syncRoom);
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
    private async drained(conn: Connection, bytes: number, limit = this.highWaterBytes()): Promise<boolean> {
        const start = Date.now();
        while (conn.socket.bufferedAmount() + bytes > limit && conn.socket.bufferedAmount() > 0) {
            if (conn.closed) return false;
            if (Date.now() - start > this.limits.slowCloseMs) {
                GGLog.warn(this, "Closing a channel connection that stopped reading");
                conn.socket.close();
                return false;
            }
            await sleep(DRAIN_POLL_MS);
        }
        return !conn.closed;
    }

    private sendError(conn: Connection, id: number, error: ERROR<any, any>, permanent: boolean): void {
        this.send(conn, Message.createEncoded("GGChannels.x", JSON.stringify({i: id, error: error.toJSON(), permanent})));
    }

    private whenLive(sub: GGChannelBusSubscription): Promise<void> {
        return withDeadline(sub.whenLive(), this.limits.liveTimeoutMs, "The channel bus is not live", this.timeout);
    }

    private readonly timeout: Timeout = (fn, ms) => {
        return this.scope ? this.scope.setTimeout(fn, ms) : GGLocator.setTimeout(fn, ms);
    };
}

type Timeout = (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;

/** Concurrency for resolve/snapshot hooks, with a bounded queue whose waiters give up after a deadline. */
class HookLimiter {
    private running = 0;
    private readonly queue: Array<{start(): void, timer: ReturnType<typeof setTimeout>}> = [];
    private readonly limits: () => Limits;
    private readonly timeout: Timeout;

    constructor(limits: () => Limits, timeout: Timeout) {
        this.limits = limits;
        this.timeout = timeout;
    }

    public async run<T>(hook: string, fn: () => T | Promise<T>): Promise<Awaited<T>> {
        if (this.running >= this.limits().hookConcurrency) {
            if (this.queue.length >= this.limits().hookQueueSize) throw this.busy(hook);
            // A queued call is handed the finishing call's slot: `running` stays as it is, so nothing can take it first.
            await new Promise<void>((resolve, reject) => {
                const entry = {
                    start: resolve,
                    timer: this.timeout(() => {
                        this.queue.splice(this.queue.indexOf(entry), 1);
                        reject(this.busy(hook));
                    }, this.limits().hookQueueTimeoutMs),
                };
                this.queue.push(entry);
            });
        } else {
            this.running++;
        }
        try {
            const result = await withDeadline(Promise.resolve(fn()), this.limits().hookTimeoutMs, `The ${hook} hook didn't answer in time`, this.timeout);
            if (GG_METRICS.has()) GGChannelMetrics.hookCalls.inc(1, {hook, result: "OK"});
            return result;
        } catch (error) {
            if (GG_METRICS.has()) GGChannelMetrics.hookCalls.inc(1, {hook, result: asError(error).type});
            throw error;
        } finally {
            const next = this.queue.shift();
            if (next) {
                clearTimeout(next.timer);
                next.start();
            } else {
                this.running--;
            }
        }
    }

    private busy(hook: string): ERROR<any, any> {
        if (GG_METRICS.has()) GGChannelMetrics.hookCalls.inc(1, {hook, result: "BUSY"});
        return new SERVER_ERROR({displayMessage: "The channel server is busy; retry"});
    }
}

/** Runs an app hook whose failure must not break the subscription that triggered it: logged, undefined. */
function guarded<T>(what: string, fn: () => T): T | undefined {
    try {
        return fn();
    } catch (error) {
        GGLog.error("GGChannelServer", `The channel ${what} threw`, error instanceof Error ? error : new Error(String(error)));
        return undefined;
    }
}

function accessChanged(): ERROR<any, any> {
    return new SERVER_ERROR({displayMessage: "Access changed while subscribing; retry"});
}

function asError(error: unknown): ERROR<any, any> {
    if (error instanceof ERROR) return error;
    GGLog.error("GGChannelServer", "Channel hook failed", error instanceof Error ? error : new Error(String(error)));
    return ERROR.fromUnknown(error);
}

function headersOf(meta: Record<string, string> | undefined): Record<string, string> | undefined {
    if (!meta) return undefined;
    let headers: Record<string, string> | undefined;
    for (const [k, v] of Object.entries(meta)) {
        if (k.startsWith(RESERVED_META)) continue;
        (headers ??= {})[k] = v;
    }
    return headers;
}

function matches(filter: Record<string, string>, tags: Record<string, string> | undefined): boolean {
    return Object.entries(filter).every(([k, v]) => tags?.[k] === v);
}

/**
 * What IsChannelFrame can't say. The event is spliced into frames as is, so it must be one JSON object whose fields
 * can't override the frame's own (one parse per publish, not per subscriber). Headers and revoke tags aren't ours.
 */
function assertFrame(frame: GGChannelFrame, i: number): void {
    const invalid = (why: string) => new VALIDATION_ERROR([], {displayMessage: `Frame ${i}: ${why}`});
    if (frame.m === undefined && frame.c === undefined) throw invalid("it has neither an event nor a control");
    if (frame.m !== undefined && !isEncodedObject(frame.m, ["e"])) throw invalid("the event is not an encoded event object");
    for (const names of [frame.h, frame.r]) {
        if (names && Object.keys(names).some(k => k.startsWith(RESERVED_META))) throw invalid(`names starting with "${RESERVED_META}" are reserved`);
    }
}

/** Snapshot data is spliced into frames too: it must be one JSON value (checked once per read). */
function assertSnapshot(snapshot: GGChannelSnapshot, channel: string): GGChannelSnapshot {
    if (snapshot.d === undefined) return snapshot;
    try {
        JSON.parse(snapshot.d);
    } catch (error) {
        throw new SERVER_ERROR({displayMessage: `Channel ${channel}: the snapshot is not encoded JSON`, originalError: error});
    }
    return snapshot;
}

function isEncodedObject(json: string, required: string[]): boolean {
    try {
        const value: unknown = JSON.parse(json);
        return typeof value === "object" && value !== null && !Array.isArray(value) && required.every(k => k in value);
    } catch {
        return false; // Not JSON: the caller refuses the frame with a VALIDATION_ERROR.
    }
}

/** Rejects with a transient SERVER_ERROR if `promise` hasn't settled by then. */
function withDeadline<T>(promise: Promise<T>, ms: number, message: string, timeout: Timeout): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = timeout(() => reject(new SERVER_ERROR({displayMessage: message})), ms);
    });
    return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/** A queued event is its data plus `"m":`, a replay flag and headers (a traceparent): room for one of the largest. */
function queueRoomFor(maxMessageChars: number): number {
    return maxMessageChars === 0 ? 0 : maxMessageChars + FRAME_ENVELOPE_CHARS;
}

/** Room for what wraps a frame's data: its subscription id, key, flags and headers. */
const FRAME_ENVELOPE_CHARS = 4096;

function fitsSnapshot(settings: {highWaterBytes?: number, maxQueuedBytes?: number}): boolean {
    const {highWaterBytes, maxQueuedBytes} = {...DEFAULT_CHANNEL_LIMITS, ...settings};
    return highWaterBytes >= MAX_SNAPSHOT_CHARS + maxQueuedBytes;
}

/** A setting's value, checked: one that doesn't fit the schema is logged and the previous limits stay. */
function fitLimits(value: unknown, previous: Limits): Limits {
    try {
        return {...DEFAULT_CHANNEL_LIMITS, ...IsGGChannelServerLimits.parse(value)};
    } catch (error) {
        GGLog.error("GGChannelServer", "Ignoring channel limits that don't fit IsGGChannelServerLimits", error instanceof Error ? error : new Error(String(error)));
        return previous;
    }
}
