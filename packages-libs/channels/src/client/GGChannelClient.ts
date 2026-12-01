import {ERROR, GGContractApiDefinition, GGContractExecutor, SERVER_ERROR} from "@grest-ts/schema";
import type {GGReconnectConfig, GGWebSocketClient, GGWebSocketClientConfig} from "@grest-ts/websocket";
import type {GGChannel, GGChannelDecoded, GGChannelEventData} from "../channel/GGChannel";
import type {ChannelMessage} from "../channel/frames";
import {canonicalJson} from "../channel/canonicalKey";
import {CHANNEL_PROTOCOL_VERSION, GGChannelSchema, PERMANENT_CHANNEL_ERRORS} from "../schema/GGChannelSchema";

/** A snapshot that doesn't match the channel's schema: the page runs an older or newer build than the server. */
export const CHANNEL_INCOMPATIBLE = ERROR.define("CHANNEL_INCOMPATIBLE", 500);

export type GGChannelHandlers<C> = C extends GGChannel<infer E extends GGContractApiDefinition, any, any, infer S>
    ? {snapshot?: (data: S) => void} & {[K in keyof E]?: (data: GGChannelEventData<E[K]>) => void}
    : never;

export type GGChannelParams<C> = C extends GGChannel<any, any, infer P, any> ? P : never;

/** `params, handlers, options?`, without `params` for a channel that has none. */
export type GGChannelSubscribeArgs<C> = [GGChannelParams<C>] extends [undefined]
    ? [handlers: GGChannelHandlers<C>, options?: GGChannelSubscribeOptions]
    : [params: GGChannelParams<C>, handlers: GGChannelHandlers<C>, options?: GGChannelSubscribeOptions];

/** "connected" when the socket is up, "disconnected" while it reconnects, "closed" once it gave up for good. */
export type GGChannelConnectionState = "connected" | "disconnected" | "closed";

export type GGChannelSubscriptionState = "subscribing" | "live" | "stale" | "closed";

export interface GGChannelSubscribeOptions {
    /** A permanent refusal (NOT_FOUND, FORBIDDEN, NOT_AUTHORIZED, a revoke) or an incompatible snapshot. Ends the subscription. */
    onError?: (error: ERROR<any, any>) => void
}

export interface GGChannelSubscription {
    readonly state: GGChannelSubscriptionState
    onState(callback: (state: GGChannelSubscriptionState) => void): () => void
    close(): void
}

export type GGChannelClientConfig = Omit<GGWebSocketClientConfig<any>, "query">;

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const VALIDATION_RESYNC_EVERY_MS = 10_000;

class Listener {
    public awaitingSnapshot = true;
    public state: GGChannelSubscriptionState = "subscribing";
    public readonly stateCallbacks = new Set<(state: GGChannelSubscriptionState) => void>();
    public readonly handlers: Record<string, ((data: any) => void) | undefined>;
    public readonly onError?: (error: ERROR<any, any>) => void;

    constructor(handlers: Record<string, ((data: any) => void) | undefined>, onError: ((error: ERROR<any, any>) => void) | undefined) {
        this.handlers = handlers;
        this.onError = onError;
    }

    public setState(state: GGChannelSubscriptionState): void {
        if (this.state === state || this.state === "closed") return;
        this.state = state;
        for (const callback of this.stateCallbacks) callback(state);
    }
}

/** One subscription on the wire, shared by every listener of the same channel and params. */
class Wire {
    public id = 0;
    /** The connection the current id was subscribed on: an id from an older connection needs no unsubscribe. */
    public idConnection = 0;
    public key?: string;
    public synced = false;
    /** The last version applied per entity id, reset by every snapshot that replaces all listeners' state. */
    public readonly versions = new Map<string | number, number>();
    public retryAttempt = 0;
    public retryTimer?: ReturnType<typeof setTimeout>;
    public lastValidationResync = 0;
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

    private readonly socket: GGWebSocketClient<any, any>;
    private readonly wires = new Map<string, Wire>();
    private readonly byId = new Map<number, Wire>();
    /** Synced wires by channel and key: every wire an event frame of that key goes to. */
    private readonly byKey = new Map<string, Set<Wire>>();
    private outgoing?: any;
    private connectStarted = false;
    private connection = 0;
    private nextId = 0;
    private readonly connectionCallbacks = new Set<(state: GGChannelConnectionState) => void>();

    constructor(schema: GGChannelSchema, config: GGChannelClientConfig = {}) {
        const reconnect: GGReconnectConfig | false = config.reconnect === false
            ? false
            : {retryInitialConnect: true, ...(typeof config.reconnect === "object" ? config.reconnect : {})};
        const query = {lv: CHANNEL_PROTOCOL_VERSION};
        const beforeConnect = "beforeConnect" in config ? config.beforeConnect : undefined;
        const source = beforeConnect
            ? {beforeConnect: async () => ({...await beforeConnect(), query})}
            : {...config, query};
        this.socket = schema.ws.createClient({...source, timeout: config.timeout, logMode: config.logMode, reconnect} as GGWebSocketClientConfig<any>);
        this.socket.onDisconnect(() => {
            this.outgoing = undefined;
            for (const wire of this.wires.values()) {
                wire.synced = false;
                for (const listener of wire.listeners) listener.setState("stale");
            }
            this.emitConnection("disconnected");
        });
        // The socket gave up (retries exhausted, refused for good): no subscription will be served again.
        this.socket.onClose((reason, error) => {
            this.outgoing = undefined;
            if (reason !== "manual") {
                const ended = new SERVER_ERROR({displayMessage: "The channel connection closed for good", originalError: error});
                for (const wire of [...this.wires.values()]) this.failWire(wire, ended);
            }
            this.emitConnection("closed");
        });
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
        const listener = new Listener(handlers as Record<string, any>, options.onError);
        if (!wire) {
            if (channel.params && params !== undefined) channel.params.parse(params);
            wire = new Wire(wireKey, channel, params);
            this.wires.set(wireKey, wire);
            wire.listeners.add(listener);
            if (this.outgoing) this.sendSubscribe(wire);
            else this.ensureConnected();
        } else {
            wire.listeners.add(listener);
            // The new listener waits for its own snapshot; the others keep getting events meanwhile. One request
            // serves every listener added before its snapshot arrives.
            if (wire.synced && !wire.listenerResyncPending && this.outgoing) {
                wire.listenerResyncPending = true;
                void this.outgoing.resync({id: wire.id});
            }
        }
        const target = wire;
        return {
            get state() { return listener.state; },
            onState: (callback) => {
                listener.stateCallbacks.add(callback);
                return () => listener.stateCallbacks.delete(callback);
            },
            close: () => this.closeListener(target, listener),
        };
    }

    /** Resolves once every frame the server sent before now has been handled. */
    public async flush(): Promise<void> {
        if (!this.outgoing) throw new Error("GGChannelClient.flush(): not connected");
        await this.outgoing.flush();
    }

    /** Drop the socket and connect again now, e.g. after the session changed: every subscription resubscribes. */
    public reconnect(): void {
        this.socket.forceReconnect();
    }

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
        this.socket.close();
    }

    private ensureConnected(): void {
        if (this.connectStarted) return;
        this.connectStarted = true;
        this.socket.connect(({incoming, outgoing}) => {
            incoming.on({
                e: async (frame: {t: string, k: string, m: ChannelMessage}) => this.onEvent(frame),
                s: async (frame: {i: number, k: string, a?: number, d?: unknown}) => this.onSnapshot(frame),
                q: async (frame: {i: number, m: ChannelMessage}) => {
                    const wire = this.byId.get(frame.i);
                    if (wire) this.dispatch(wire, frame.m);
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
            console.warn("[GGChannelClient] connect failed, retrying", error);
        });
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
        const forAll = frame.a !== undefined || [...wire.listeners].every(listener => listener.awaitingSnapshot);
        // Versions applied before a snapshot only stand for listeners that keep their state.
        if (forAll) wire.versions.clear();
        for (const listener of [...wire.listeners]) {
            if (!listener.awaitingSnapshot && !forAll) continue;
            listener.awaitingSnapshot = false;
            call(wire, listener, "snapshot", data);
            listener.setState("live");
        }
    }

    private onEvent(frame: {t: string, k: string, m: ChannelMessage}): void {
        const wires = this.byKey.get(frame.t + "\u0000" + frame.k);
        if (!wires) return;
        const synced = [...wires].filter(wire => wire.synced);
        if (synced.length === 0) return;
        // Decoded once for every wire of the key.
        const decoded = decode(synced[0], frame.m);
        for (const wire of synced) {
            if (decoded) this.deliver(wire, decoded);
            else this.invalidEvent(wire);
        }
    }

    private dispatch(wire: Wire, message: ChannelMessage): void {
        const decoded = decode(wire, message);
        if (decoded) this.deliver(wire, decoded);
        else this.invalidEvent(wire);
    }

    /** A dropped event leaves the state wrong: a fresh snapshot repairs it, at most this often. */
    private invalidEvent(wire: Wire): void {
        const now = Date.now();
        if (this.outgoing && now - wire.lastValidationResync > VALIDATION_RESYNC_EVERY_MS) {
            wire.lastValidationResync = now;
            this.resync(wire);
        }
    }

    private deliver(wire: Wire, decoded: GGChannelDecoded): void {
        const version = decoded.version;
        if (version !== undefined) {
            const last = wire.versions.get(version.id);
            if (last !== undefined && version.v < last) return;
            wire.versions.set(version.id, version.v);
        }
        for (const listener of wire.listeners) {
            if (!listener.awaitingSnapshot) call(wire, listener, decoded.event, decoded.data);
        }
    }

    private onFailure(frame: {i: number, error: any, permanent: boolean}): void {
        const wire = this.byId.get(frame.i);
        if (!wire) return;
        if (frame.permanent) {
            this.failWire(wire, GGContractExecutor.createErrorObj(frame.error));
            return;
        }
        wire.synced = false;
        for (const listener of wire.listeners) listener.setState("stale");
        this.retry(wire, () => this.resync(wire));
    }

    private resync(wire: Wire): void {
        if (!this.outgoing) return;
        wire.synced = false;
        for (const listener of wire.listeners) listener.awaitingSnapshot = true;
        void this.outgoing.resync({id: wire.id});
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
    }
}

/** Undefined for an event that fails validation. */
function decode(wire: Wire, message: ChannelMessage): GGChannelDecoded | undefined {
    try {
        return wire.channel.decode(message);
    } catch (error) {
        console.error(`[GGChannelClient] ${wire.channel.name}: dropped an event that doesn't match the channel's schema`, error);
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
