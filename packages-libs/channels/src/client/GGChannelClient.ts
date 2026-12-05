import {ERROR, GGContractApiDefinition, GGContractExecutor, SERVER_ERROR} from "@grest-ts/schema";
import type {GGReconnectConfig, GGWebSocketClient, GGWebSocketClientConfig} from "@grest-ts/websocket";
import type {GGChannel, GGChannelDecoded, GGChannelEventData} from "../channel/GGChannel";
import type {ChannelMessage} from "../channel/frames";
import {canonicalJson} from "../channel/canonicalKey";
import {CHANNEL_PROTOCOL_VERSION, GGChannelSchema, PERMANENT_CHANNEL_ERRORS} from "../schema/GGChannelSchema";

/** A snapshot that doesn't match the channel's schema: the page runs an older or newer build than the server. */
export const CHANNEL_INCOMPATIBLE = ERROR.define("CHANNEL_INCOMPATIBLE", 409);

export type GGChannelHandlers<C> = C extends GGChannel<infer E extends GGContractApiDefinition, any, any, infer S>
    ? {snapshot?: (data: S) => void} & {[K in keyof E]?: (data: GGChannelEventData<E[K]>) => void}
    : never;

export type GGChannelParams<C> = C extends GGChannel<any, any, infer P, any> ? P : never;

/** `params, handlers, options?`, without `params` for a channel that has none. */
export type GGChannelSubscribeArgs<C> = [GGChannelParams<C>] extends [undefined]
    ? [handlers: GGChannelHandlers<C>, options?: GGChannelSubscribeOptions]
    : [params: GGChannelParams<C>, handlers: GGChannelHandlers<C>, options?: GGChannelSubscribeOptions];

/**
 * "connected" when the socket is up, "disconnected" while it reconnects, "idle" when `closeWhenIdleMs` closed it (the
 * next subscribe reopens it), "closed" once it gave up for good.
 */
export type GGChannelConnectionState = "connected" | "disconnected" | "idle" | "closed";

/** "subscribing" until the first snapshot, "live" while events flow, "stale" while it may have missed some and waits for a fresh snapshot, "closed" for good. */
export type GGChannelSubscriptionState = "subscribing" | "live" | "stale" | "closed";

export interface GGChannelSubscribeOptions {
    /** A permanent refusal (NOT_FOUND, FORBIDDEN, NOT_AUTHORIZED, a revoke) or an incompatible snapshot. Ends the subscription. */
    onError?: (error: ERROR<any, any>) => void
    /**
     * Ask for a fresh snapshot this often while live, e.g. to bound how stale the state can get when a publisher
     * crashed between its commit and its publish. Each one re-runs the server's `resolve` and `snapshot`.
     */
    resyncEveryMs?: number
}

/** One listener's handle on a subscription. */
export interface GGChannelSubscription {
    readonly state: GGChannelSubscriptionState
    /** Called on every state change; returns the unsubscribe function. */
    onState(callback: (state: GGChannelSubscriptionState) => void): () => void
    /** Ask for a fresh snapshot now; every listener of the subscription gets it. */
    resync(): void
    /** Remove this listener; the wire subscription ends when its last listener closes. */
    close(): void
}

export type GGChannelClientConfig = Omit<GGWebSocketClientConfig<any>, "query"> & {
    /** Close the socket once no subscription has been open for this long; the next subscribe reopens it. Default: never. */
    closeWhenIdleMs?: number
    /** Every subscription that ended for good, once per channel + params, before its listeners' `onError`: e.g. to
     *  tell the user the page is out of date, whichever view subscribed. */
    onSubscriptionEnded?: (channel: GGChannel<any, any, any, any>, error: ERROR<any, any>) => void
};

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const VALIDATION_RESYNC_EVERY_MS = 10_000;
/** Entity versions a wire remembers; the least recently changed are forgotten first. */
const MAX_VERSIONS = 10_000;

class Listener {
    public awaitingSnapshot = true;
    public state: GGChannelSubscriptionState = "subscribing";
    public readonly stateCallbacks = new Set<(state: GGChannelSubscriptionState) => void>();
    public readonly channel: GGChannel<any, any, any, any>;
    public readonly handlers: Record<string, ((data: any) => void) | undefined>;
    public readonly onError?: (error: ERROR<any, any>) => void;
    public resyncTimer?: ReturnType<typeof setTimeout>;

    constructor(channel: GGChannel<any, any, any, any>, handlers: Record<string, ((data: any) => void) | undefined>, onError: ((error: ERROR<any, any>) => void) | undefined) {
        this.channel = channel;
        this.handlers = handlers;
        this.onError = onError;
    }

    public setState(state: GGChannelSubscriptionState): void {
        if (this.state === state || this.state === "closed") return;
        this.state = state;
        if (state === "closed") clearTimeout(this.resyncTimer);
        for (const callback of this.stateCallbacks) callback(state);
    }
}

/** One subscription on the wire, shared by every listener of the same channel (its extensions included) and params. */
class Wire {
    public id = 0;
    /** The connection the current id was subscribed on: an id from an older connection needs no unsubscribe. */
    public idConnection = 0;
    public key?: string;
    public synced = false;
    /** The newest version seen per entity id, from events and snapshots. */
    public readonly versions = new Map<string | number, number>();
    /** The listeners the last snapshot set: a queued event the connection already got as an event goes only to them. */
    public fresh = new Set<Listener>();
    public retryAttempt = 0;
    public retryTimer?: ReturnType<typeof setTimeout>;
    public lastValidationResync = 0;
    public lastSnapshotAt = 0;
    public listenerResyncPending = false;
    public readonly listeners = new Set<Listener>();
    public readonly wireKey: string;
    public readonly channel: GGChannel<any, any, any, any>;
    public readonly params: unknown;

    constructor(wireKey: string, channel: GGChannel<any, any, any, any>, params: unknown) {
        this.wireKey = wireKey;
        this.channel = channel;
        this.params = params;
    }
}

/**
 * Subscribes to channels over one socket. Each channel + params is one subscription on the wire however many
 * listeners it has; a listener added later gets its own snapshot. Reconnects resubscribe everything, and every
 * subscription gets a fresh snapshot before any event.
 */
export class GGChannelClient {

    private readonly createSocket: () => GGWebSocketClient<any, any>;
    /** Undefined until the first subscribe, and again once a socket gave up for good: the next subscribe opens a new one. */
    private socket?: GGWebSocketClient<any, any>;
    private readonly wires = new Map<string, Wire>();
    private readonly byId = new Map<number, Wire>();
    /** Synced wires by channel and key: every wire an event frame of that key goes to. */
    private readonly byKey = new Map<string, Set<Wire>>();
    private readonly retries: boolean;
    private readonly closeWhenIdleMs?: number;
    private readonly onSubscriptionEnded?: (channel: GGChannel<any, any, any, any>, error: ERROR<any, any>) => void;
    private idleTimer?: ReturnType<typeof setTimeout>;
    private outgoing?: any;
    private connection = 0;
    private nextId = 0;
    private readonly connectionCallbacks = new Set<(state: GGChannelConnectionState) => void>();

    constructor(schema: GGChannelSchema, {closeWhenIdleMs, onSubscriptionEnded, ...config}: GGChannelClientConfig = {}) {
        this.closeWhenIdleMs = closeWhenIdleMs;
        this.onSubscriptionEnded = onSubscriptionEnded;
        const reconnect: GGReconnectConfig | false = config.reconnect === false
            ? false
            : {retryInitialConnect: true, ...(typeof config.reconnect === "object" ? config.reconnect : {})};
        const query = {lv: CHANNEL_PROTOCOL_VERSION};
        const beforeConnect = "beforeConnect" in config ? config.beforeConnect : undefined;
        const source = beforeConnect
            ? {beforeConnect: async () => ({...await beforeConnect(), query})}
            : {...config, query};
        this.retries = reconnect !== false;
        this.createSocket = () => schema.ws.createClient({...source, timeout: config.timeout, logMode: config.logMode, reconnect} as GGWebSocketClientConfig<any>);
    }

    /**
     * `client.subscribe(Channel, params, handlers, options?)`; a channel without params takes no params argument:
     * `client.subscribe(Channel, handlers, options?)`.
     */
    public subscribe<C extends GGChannel<any, any, any, any>>(
        channel: C,
        ...args: GGChannelSubscribeArgs<C>
    ): GGChannelSubscription {
        const hasParams = channel.params !== undefined;
        const params = hasParams ? args[0] : undefined;
        const handlers = (hasParams ? args[1] : args[0]) as GGChannelHandlers<C>;
        const options = ((hasParams ? args[2] : args[1]) ?? {}) as GGChannelSubscribeOptions;
        const wireKey = channel.name + "\u0000" + canonicalJson(params ?? null);
        let wire = this.wires.get(wireKey);
        const listener = new Listener(channel, handlers as Record<string, any>, options.onError);
        if (!wire) {
            if (channel.params && params !== undefined) channel.params.parse(params);
            clearTimeout(this.idleTimer);
            wire = new Wire(wireKey, channel.base, params);
            this.wires.set(wireKey, wire);
            wire.listeners.add(listener);
            if (this.outgoing) this.sendSubscribe(wire);
            else this.ensureConnected();
        } else {
            wire.listeners.add(listener);
            if (wire.synced && channel.snapshot === undefined) {
                // Its snapshot carries no data: it is synced from the next event on, with no round trip. Deferred, so
                // its snapshot handler doesn't run inside subscribe().
                const live = wire;
                queueMicrotask(() => {
                    if (!live.synced || listener.state === "closed" || !listener.awaitingSnapshot) return;
                    listener.awaitingSnapshot = false;
                    call(live, listener, "snapshot", undefined);
                    listener.setState("live");
                });
            } else if (wire.synced && !wire.listenerResyncPending && this.outgoing) {
                // The new listener waits for its own snapshot; the others keep getting events meanwhile. One request
                // serves every listener added before its snapshot arrives.
                wire.listenerResyncPending = true;
                void this.outgoing.resync({id: wire.id});
            }
        }
        const target = wire;
        if (options.resyncEveryMs !== undefined) this.scheduleResync(target, listener, options.resyncEveryMs);
        return {
            get state() { return listener.state; },
            onState: (callback) => {
                listener.stateCallbacks.add(callback);
                return () => listener.stateCallbacks.delete(callback);
            },
            resync: () => {
                if (listener.state !== "closed" && target.synced) this.resync(target);
            },
            close: () => this.closeListener(target, listener),
        };
    }

    /** Resolves once every frame the server sent before now has been handled. */
    public async flush(): Promise<void> {
        if (!this.outgoing) throw new Error("GGChannelClient.flush(): not connected");
        await this.outgoing.flush();
    }

    /**
     * Drop the socket and connect again, e.g. after the session changed: every subscription resubscribes. After the
     * socket gave up for good, subscribe again instead: those subscriptions ended with `onError`.
     */
    public reconnect(): void {
        this.socket?.forceReconnect();
    }

    /** Called on every socket state change; returns the unsubscribe function. */
    public onConnection(callback: (state: GGChannelConnectionState) => void): () => void {
        this.connectionCallbacks.add(callback);
        return () => this.connectionCallbacks.delete(callback);
    }

    /** Close the socket and every subscription. */
    public close(): void {
        for (const wire of [...this.wires.values()]) {
            for (const listener of wire.listeners) listener.setState("closed");
            this.dropWire(wire);
        }
        clearTimeout(this.idleTimer);
        const socket = this.socket;
        this.socket = undefined;
        this.outgoing = undefined;
        socket?.close();
        this.emitConnection("closed");
    }

    private ensureConnected(): void {
        if (this.socket) return;
        const socket = this.createSocket();
        this.socket = socket;
        socket.onDisconnect(() => {
            if (this.socket !== socket) return;
            this.outgoing = undefined;
            for (const wire of this.wires.values()) {
                wire.synced = false;
                for (const listener of wire.listeners) listener.setState("stale");
            }
            this.emitConnection("disconnected");
        });
        // The socket gave up (retries exhausted, refused for good): its subscriptions end; a later subscribe opens a new one.
        socket.onClose((reason, error) => {
            if (this.socket === socket) this.gaveUp(error);
        });
        socket.connect(({incoming, outgoing}) => {
            incoming.on({
                e: async (frame: {t: string, k: string, m: ChannelMessage}) => this.onEvent(frame),
                s: async (frame: {i: number, k: string, a?: number, d?: unknown}) => this.onSnapshot(frame),
                q: async (frame: {i: number, r?: number, m: ChannelMessage}) => {
                    const wire = this.byId.get(frame.i);
                    if (wire) this.dispatch(wire, frame.m, frame.r === undefined ? undefined : wire.fresh);
                },
                x: async (frame: {i: number, error: any, permanent: boolean}) => this.onFailure(frame),
            });
            this.outgoing = outgoing;
            this.connection++;
            for (const wire of this.wires.values()) {
                for (const listener of wire.listeners) listener.awaitingSnapshot = true;
                this.sendSubscribe(wire);
            }
            this.emitConnection("connected");
        }).catch(error => {
            // retryInitialConnect keeps trying; the setup above subscribes everything once it lands.
            if (this.retries) console.warn("[GGChannelClient] connect failed, retrying", error);
            else if (this.socket === socket) this.gaveUp(error);
        });
    }

    private gaveUp(error: unknown): void {
        this.socket = undefined;
        this.outgoing = undefined;
        const ended = error instanceof ERROR
            ? error
            : new SERVER_ERROR({displayMessage: "The channel connection closed for good", originalError: error});
        for (const wire of [...this.wires.values()]) this.failWire(wire, ended);
        this.emitConnection("closed");
    }

    private sendSubscribe(wire: Wire): void {
        const outgoing = this.outgoing;
        if (!outgoing) return;
        clearTimeout(wire.retryTimer);
        if (wire.id) {
            this.byId.delete(wire.id);
            // A retried subscribe may still land on the server: the old id must not stay subscribed there.
            if (wire.idConnection === this.connection) void outgoing.unsubscribe({id: wire.id});
        }
        const id = ++this.nextId;
        wire.id = id;
        wire.idConnection = this.connection;
        wire.synced = false;
        wire.listenerResyncPending = false;
        this.unindex(wire);
        this.byId.set(id, wire);
        outgoing.subscribe({id, channel: wire.channel.name, params: wire.params}).asResult().then((result: any) => {
            if (wire.id !== id || this.wires.get(wire.wireKey) !== wire) return;
            // Success needs nothing: the snapshot frame that follows carries the key.
            if (result.success) return;
            if (PERMANENT_CHANNEL_ERRORS.has(result.type)) {
                this.failWire(wire, result);
            } else {
                this.retry(wire, () => this.sendSubscribe(wire));
            }
        });
    }

    /** A snapshot the server sent on its own (`a`) replaces every listener's state; one a new listener asked for, only its. */
    private onSnapshot(frame: {i: number, k: string, a?: number, d?: unknown}): void {
        const wire = this.byId.get(frame.i);
        if (!wire) return;
        let data: unknown;
        try {
            data = wire.channel.parseSnapshot(frame.d);
        } catch (error) {
            console.error(`[GGChannelClient] ${wire.channel.name}: snapshot doesn't match the channel's schema`, error);
            this.failWire(wire, new CHANNEL_INCOMPATIBLE({displayMessage: "This page is out of date; reload it"}));
            return;
        }
        this.unindex(wire);
        wire.key = frame.k;
        const indexKey = wire.channel.name + "\u0000" + frame.k;
        let set = this.byKey.get(indexKey);
        if (!set) {
            set = new Set();
            this.byKey.set(indexKey, set);
        }
        set.add(wire);
        wire.synced = true;
        wire.listenerResyncPending = false;
        wire.retryAttempt = 0;
        wire.lastSnapshotAt = Date.now();
        const forAll = frame.a !== undefined || [...wire.listeners].every(listener => listener.awaitingSnapshot);
        for (const version of wire.channel.snapshotVersions?.(data) ?? []) noteVersion(wire, version.id, version.v);
        wire.fresh = new Set();
        for (const listener of [...wire.listeners]) {
            if (!listener.awaitingSnapshot && !forAll) continue;
            listener.awaitingSnapshot = false;
            wire.fresh.add(listener);
            call(wire, listener, "snapshot", listener.channel === wire.channel ? data : undefined);
            listener.setState("live");
        }
    }

    private onEvent(frame: {t: string, k: string, m: ChannelMessage}): void {
        const wires = this.byKey.get(frame.t + "\u0000" + frame.k);
        if (!wires) return;
        // Decoded once per channel for every wire of the key.
        const decoded: Decoded = new Map();
        for (const wire of wires) if (wire.synced) this.dispatch(wire, frame.m, undefined, decoded);
    }

    private dispatch(wire: Wire, message: ChannelMessage, only?: Set<Listener>, decoded: Decoded = new Map()): void {
        const targets: Array<[Listener, GGChannelDecoded]> = [];
        let invalid = false;
        for (const listener of wire.listeners) {
            if (listener.awaitingSnapshot || (only && !only.has(listener))) continue;
            if (!decoded.has(listener.channel)) decoded.set(listener.channel, decode(listener.channel, message));
            const result = decoded.get(listener.channel);
            if (result === undefined) invalid = true;
            else if (result !== null) targets.push([listener, result]);
        }
        if (invalid) this.invalidEvent(wire);
        if (targets.length === 0) return;
        const version = targets[0][1].version;
        if (version !== undefined && !noteVersion(wire, version.id, version.v)) return;
        for (const [listener, result] of targets) call(wire, listener, result.event, result.data);
    }

    /** A dropped event leaves the state wrong: a fresh snapshot repairs it, at most this often. */
    private invalidEvent(wire: Wire): void {
        const now = Date.now();
        if (this.outgoing && now - wire.lastValidationResync > VALIDATION_RESYNC_EVERY_MS) {
            wire.lastValidationResync = now;
            this.resync(wire);
        }
    }

    private onFailure(frame: {i: number, error: any, permanent: boolean}): void {
        const wire = this.byId.get(frame.i);
        if (!wire) return;
        if (frame.permanent) {
            this.failWire(wire, GGContractExecutor.createErrorObj(frame.error));
            return;
        }
        // Events may be lost meanwhile: whichever snapshot comes next replaces every listener's state.
        wire.synced = false;
        for (const listener of wire.listeners) {
            listener.awaitingSnapshot = true;
            listener.setState("stale");
        }
        this.retry(wire, () => this.resync(wire));
    }

    private resync(wire: Wire): void {
        if (!this.outgoing) return;
        wire.synced = false;
        for (const listener of wire.listeners) listener.awaitingSnapshot = true;
        void this.outgoing.resync({id: wire.id});
    }

    /** Jittered, so subscriptions opened together don't resync together. */
    private scheduleResync(wire: Wire, listener: Listener, everyMs: number): void {
        listener.resyncTimer = setTimeout(() => {
            if (listener.state === "closed") return;
            // Another listener's timer, or any other resync, may have refreshed the subscription already.
            const recent = Date.now() - wire.lastSnapshotAt < everyMs / 2;
            if (!recent && wire.synced && this.wires.get(wire.wireKey) === wire) this.resync(wire);
            this.scheduleResync(wire, listener, everyMs);
        }, everyMs * (0.9 + Math.random() * 0.2));
    }

    private retry(wire: Wire, action: () => void): void {
        clearTimeout(wire.retryTimer);
        const delay = Math.min(RETRY_MIN_MS * 2 ** wire.retryAttempt++, RETRY_MAX_MS) * (0.5 + Math.random() * 0.5);
        wire.retryTimer = setTimeout(() => {
            if (this.wires.get(wire.wireKey) === wire && this.outgoing) action();
        }, delay);
    }

    private failWire(wire: Wire, error: ERROR<any, any>): void {
        this.dropWire(wire);
        try {
            this.onSubscriptionEnded?.(wire.channel, error);
        } catch (hookError) {
            console.error(`[GGChannelClient] ${wire.channel.name}: onSubscriptionEnded threw`, hookError);
        }
        for (const listener of wire.listeners) {
            listener.setState("closed");
            if (listener.onError) listener.onError(error);
            else console.warn(`[GGChannelClient] ${wire.channel.name}: subscription ended`, error);
        }
    }

    /** The wire goes a microtask later, so a listener that comes right back (a React remount) reuses it. */
    private closeListener(wire: Wire, listener: Listener): void {
        listener.setState("closed");
        wire.listeners.delete(listener);
        queueMicrotask(() => {
            if (wire.listeners.size === 0 && this.wires.get(wire.wireKey) === wire) this.dropWire(wire);
        });
    }

    private emitConnection(state: GGChannelConnectionState): void {
        for (const callback of this.connectionCallbacks) callback(state);
    }

    private unindex(wire: Wire): void {
        if (wire.key === undefined) return;
        const indexKey = wire.channel.name + "\u0000" + wire.key;
        const set = this.byKey.get(indexKey);
        set?.delete(wire);
        if (set?.size === 0) this.byKey.delete(indexKey);
        wire.key = undefined;
    }

    private dropWire(wire: Wire): void {
        clearTimeout(wire.retryTimer);
        this.unindex(wire);
        this.wires.delete(wire.wireKey);
        this.byId.delete(wire.id);
        if (this.outgoing && wire.id) void this.outgoing.unsubscribe({id: wire.id});
        if (this.wires.size === 0 && this.socket && this.closeWhenIdleMs !== undefined) {
            clearTimeout(this.idleTimer);
            this.idleTimer = setTimeout(() => this.closeIdle(), this.closeWhenIdleMs);
        }
    }

    private closeIdle(): void {
        const socket = this.socket;
        if (!socket) return;
        // Cleared first: the socket's close handlers ignore a socket that is no longer current.
        this.socket = undefined;
        this.outgoing = undefined;
        socket.close();
        this.emitConnection("idle");
    }
}

/** Records `v` for `id`; false when it is older than one already seen. */
function noteVersion(wire: Wire, id: string | number, v: number): boolean {
    const last = wire.versions.get(id);
    if (last !== undefined && v < last) return false;
    wire.versions.delete(id);
    wire.versions.set(id, Math.max(v, last ?? v));
    if (wire.versions.size > MAX_VERSIONS) {
        const oldest = wire.versions.keys().next();
        if (!oldest.done) wire.versions.delete(oldest.value);
    }
    return true;
}

/** A message decoded per listener channel: null when not that channel's event (another extension's, or a newer server's), undefined when invalid. */
type Decoded = Map<GGChannel<any, any, any, any>, GGChannelDecoded | null | undefined>;

function decode(channel: GGChannel<any, any, any, any>, message: ChannelMessage): GGChannelDecoded | null | undefined {
    if (typeof message?.e !== "string" || channel.eventOf(message.e) === undefined) return null;
    try {
        return channel.decode(message);
    } catch (error) {
        console.error(`[GGChannelClient] ${channel.name}: dropped an event that doesn't match the channel's schema`, error);
        return undefined;
    }
}

function call(wire: Wire, listener: Listener, event: string, data: unknown): void {
    try {
        listener.handlers[event]?.(data);
    } catch (error) {
        console.error(`[GGChannelClient] ${wire.channel.name}.${event} handler threw`, error);
    }
}

declare module "../schema/GGChannelSchema" {
    interface GGChannelSchema {
        /** A client that connects on its first subscribe. Takes the same options as a socket schema's client. */
        createClient(config?: GGChannelClientConfig): GGChannelClient
    }
}

GGChannelSchema.prototype.createClient = function (this: GGChannelSchema, config?: GGChannelClientConfig): GGChannelClient {
    return new GGChannelClient(this, config);
}
