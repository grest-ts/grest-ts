import {GGContractApiDefinition, GGContractClass, GGContractExecutor, GGSchema, NOT_FOUND} from "@grest-ts/schema";
import {assertKeySize, canonicalJson} from "./canonicalKey";
import {
    CHANNEL_NAME_PATTERN,
    ChannelMessage,
    GGChannelFrame,
    GGChannelKey,
    GGChannelSnapshot,
    MAX_MESSAGE_CHARS,
    MAX_SNAPSHOT_CHARS,
} from "./frames";

const RESERVED_EVENTS = ["snapshot", "resync", "revoke"];

export interface GGChannelDef<TEvents extends GGContractApiDefinition, TKey, TParams, TSnapshot> {
    /** The events published to a key: an ordinary contract whose methods have `input` only. */
    events: GGContractClass<TEvents>
    /** What publishers address. Omit for a single-audience channel. */
    key?: GGSchema<TKey>
    /** What the browser names when it subscribes. Defaults to `key`. */
    params?: GGSchema<TParams>
    /** The state a subscriber gets first. Omit for a channel whose subscribers refetch over HTTP. */
    snapshot?: GGSchema<TSnapshot>
}

export interface GGChannelFrameOptions {
    /**
     * The changed entity's version (e.g. a row's version or updatedAt): a subscriber drops an event for `id` older than
     * the last one it applied for that `id`, so two writers' events can't regress it.
     */
    version?: {id: string | number, v: number}
    /** Passed through untouched to the browser, e.g. `traceparent`. */
    headers?: Record<string, string>
}

/** The arguments that name a key: none for a channel without one. */
export type GGChannelKeyArgs<TKey> = [TKey] extends [undefined] ? [] : [key: TKey];

/** What `resolve` grants a subscriber: the key, and tags a revoke can match. */
export interface GGChannelGrant<TKey> {
    key: TKey
    tags?: Record<string, string>
}

/** One channel's server side, typed: who may subscribe to what, and the state they get first. */
export interface GGChannelHandler<TKey, TParams, TSnapshot, TPrincipal> {
    /** Check access and map what the browser asked for to the key. `principal` comes from the session. Throw NOT_FOUND / FORBIDDEN to refuse. */
    resolve(params: TParams, principal: TPrincipal): GGChannelGrant<TKey> | Promise<GGChannelGrant<TKey>>
    /** The key's current state, read strongly consistent with what publishers commit. Required when the channel has a snapshot schema. */
    snapshot?(key: TKey): TSnapshot | Promise<TSnapshot>
}

/** A channel bound to its handler, untyped at the edges the socket server and backchannels see. */
export interface GGChannelHandled<TPrincipal> {
    readonly name: string
    resolve(params: unknown, principal: TPrincipal): Promise<{key: GGChannelKey, tags?: Record<string, string>}>
    snapshot(key: GGChannelKey): Promise<GGChannelSnapshot>
}

export type GGChannelEventData<M> = M extends {input: {infer: infer I}} ? I : void;

export type GGChannelFrameBuilder<TEvents extends GGContractApiDefinition> = {
    [K in keyof TEvents]: GGChannelEventData<TEvents[K]> extends void
        ? () => GGChannelFrame
        : (data: GGChannelEventData<TEvents[K]>) => GGChannelFrame
} & {
    /** A control frame: every subscriber of the key gets a fresh snapshot. For a publish that failed or timed out. */
    resync(): GGChannelFrame
    /**
     * A control frame: end the key's subscriptions whose `resolve` tags match every entry of `tags` (all of them when
     * omitted), on every socket-server instance. Their subscribers get a permanent FORBIDDEN.
     */
    revoke(tags?: Record<string, string>): GGChannelFrame
};

export interface GGChannelDecoded {
    event: string
    data: unknown
    version?: {id: string | number, v: number}
}

/**
 * A typed, keyed audience the server pushes to. Shared between the services that publish, the service that answers
 * the socket server's questions, and the browser. Its schemas validate where the data is produced and again where
 * it is consumed; the socket server in between never parses a frame.
 */
export class GGChannel<
    TEvents extends GGContractApiDefinition,
    TKey = undefined,
    TParams = TKey,
    TSnapshot = void,
> {

    public readonly name: string
    public readonly events: GGContractClass<TEvents>
    public readonly key?: GGSchema<TKey>
    public readonly params?: GGSchema<TParams>
    public readonly snapshot?: GGSchema<TSnapshot>

    constructor(name: string, def: GGChannelDef<TEvents, TKey, TParams, TSnapshot>) {
        if (!CHANNEL_NAME_PATTERN.test(name)) {
            throw new Error(`Channel name "${name}" must match ${CHANNEL_NAME_PATTERN}`);
        }
        for (const event of Object.keys(def.events.methods)) {
            if (RESERVED_EVENTS.includes(event)) throw new Error(`Channel ${name}: "${event}" is a reserved event name`);
            const method = def.events.methods[event];
            if (method.success || method.permission) {
                throw new Error(`Channel ${name}.${event}: an event has only \`input\` (no \`success\` or \`permission\`)`);
            }
        }
        this.name = name;
        this.events = def.events;
        this.key = def.key;
        this.params = def.params ?? (def.key as GGSchema<unknown> | undefined as GGSchema<TParams> | undefined);
        this.snapshot = def.snapshot;
        Object.freeze(this);
    }

    /** The canonical key publishers and resolvers agree on. Extra fields are stripped by the key schema first. */
    public keyOf(...args: GGChannelKeyArgs<TKey>): GGChannelKey {
        return this.canonicalKey(args[0] as TKey);
    }

    private canonicalKey(key: TKey): GGChannelKey {
        if (!this.key) return "" as GGChannelKey;
        const canonical = canonicalJson(this.key.parse(key));
        assertKeySize(canonical, this.name);
        return canonical as GGChannelKey;
    }

    public parseKey(key: GGChannelKey): TKey {
        if (!this.key) return undefined as TKey;
        return this.key.parse(JSON.parse(key));
    }

    /** Frames addressed to one key: `Channel.frame(key).someEvent(data)` (`Channel.frame()` without a key), validated and encoded here. */
    public frame(...args: [...GGChannelKeyArgs<TKey>, GGChannelFrameOptions?]): GGChannelFrameBuilder<TEvents> {
        const key = (this.key ? args[0] : undefined) as TKey;
        const options = ((this.key ? args[1] : args[0]) ?? {}) as GGChannelFrameOptions;
        const k = this.canonicalKey(key);
        const builder: Record<string, (data?: unknown) => GGChannelFrame> = {
            resync: () => this.envelope(k, undefined, options.headers, "resync", undefined),
            revoke: (tags?: unknown) => this.envelope(k, undefined, undefined, "revoke", tags as Record<string, string> | undefined),
        };
        for (const event of Object.keys(this.events.methods)) {
            builder[event] = (data?: unknown) => {
                const input = this.events.methods[event].input;
                const message: ChannelMessage = {e: event};
                if (input) message.d = GGContractExecutor.parseInput(input, data);
                if (options.version !== undefined) message.ver = options.version;
                const m = JSON.stringify(message);
                if (m.length > MAX_MESSAGE_CHARS) {
                    throw new Error(`Channel ${this.name}.${event}: encoded event is ${m.length} chars, more than ${MAX_MESSAGE_CHARS}`);
                }
                return this.envelope(k, m, options.headers, undefined, undefined);
            };
        }
        return builder as GGChannelFrameBuilder<TEvents>;
    }

    /** The encoded state for one key, validated here. A channel without a snapshot schema returns `GGChannelSnapshot.none`. */
    public snapshotOf(data: TSnapshot): GGChannelSnapshot {
        if (!this.snapshot) return GGChannelSnapshot.none;
        const d = JSON.stringify(this.snapshot.parse(data));
        if (d.length > MAX_SNAPSHOT_CHARS) {
            throw new Error(`Channel ${this.name}: snapshot is ${d.length} chars, more than ${MAX_SNAPSHOT_CHARS}`);
        }
        return {d} as GGChannelSnapshot;
    }

    /** Validate an encoded event (a frame's `m`, or what a client received). Throws VALIDATION_ERROR. */
    public decode(message: string | ChannelMessage): GGChannelDecoded {
        const m: ChannelMessage = typeof message === "string" ? JSON.parse(message) : message;
        const method = this.events.methods[m.e];
        if (!method) throw new Error(`Channel ${this.name}: unknown event "${m.e}"`);
        const data = method.input ? GGContractExecutor.parseInput(method.input, m.d) : undefined;
        return {event: m.e, data, version: m.ver};
    }

    public parseSnapshot(d: unknown): TSnapshot {
        return this.snapshot ? this.snapshot.parse(d) : undefined as TSnapshot;
    }

    /**
     * Bind this channel's server side. Pass the result to `GGChannelServer({channels})` when the socket server runs in
     * the process that owns the data, or to a `GGChannelRouter` behind your own backchannel when it doesn't.
     */
    public handle<TPrincipal>(handler: GGChannelHandler<TKey, TParams, TSnapshot, TPrincipal>): GGChannelHandled<TPrincipal> {
        if (this.snapshot && !handler.snapshot) throw new Error(`Channel ${this.name} has a snapshot schema: its handler needs snapshot()`);
        return {
            name: this.name,
            resolve: async (params, principal) => {
                const parsed = (this.params ? this.params.parse(params) : undefined) as TParams;
                const grant = await handler.resolve(parsed, principal);
                return {key: this.canonicalKey(grant.key), tags: grant.tags};
            },
            snapshot: async (key) => {
                if (!handler.snapshot) return GGChannelSnapshot.none;
                return this.snapshotOf(await handler.snapshot(this.parseKey(key)));
            },
        };
    }

    private envelope(
        k: GGChannelKey,
        m: string | undefined,
        h: Record<string, string> | undefined,
        c: "resync" | "revoke" | undefined,
        r: Record<string, string> | undefined,
    ): GGChannelFrame {
        const frame: Record<string, unknown> = {v: 1, t: this.name, k};
        if (m !== undefined) frame.m = m;
        if (c) frame.c = c;
        if (h) frame.h = h;
        if (r) frame.r = r;
        return frame as GGChannelFrame;
    }
}

/**
 * Routes untyped `(channel, params)` to the handled channels: the service that owns the data serves its backchannel
 * with it when the socket server is a separate service. Unknown channels are NOT_FOUND.
 */
export class GGChannelRouter<TPrincipal> {

    private readonly byName = new Map<string, GGChannelHandled<TPrincipal>>();

    constructor(channels: readonly GGChannelHandled<TPrincipal>[]) {
        for (const channel of channels) {
            if (this.byName.has(channel.name)) throw new Error(`Channel ${channel.name} is handled twice`);
            this.byName.set(channel.name, channel);
        }
    }

    public async resolve(channel: string, params: unknown, principal: TPrincipal): Promise<{key: GGChannelKey, tags?: Record<string, string>}> {
        return this.get(channel).resolve(params, principal);
    }

    public async snapshot(channel: string, key: GGChannelKey): Promise<GGChannelSnapshot> {
        return this.get(channel).snapshot(key);
    }

    private get(channel: string): GGChannelHandled<TPrincipal> {
        const handled = this.byName.get(channel);
        if (!handled) throw new NOT_FOUND({displayMessage: `No channel ${channel}`});
        return handled;
    }
}
