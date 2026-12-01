import {GGContractApiDefinition, GGContractClass, GGContractExecutor, GGSchema} from "@grest-ts/schema";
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
    /** Monotonic per key: a subscriber drops an event older than the last one it applied. */
    version?: number
    /** Passed through untouched to the browser, e.g. `traceparent`. */
    headers?: Record<string, string>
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
    version?: number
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
    declare readonly inferKey: TKey
    declare readonly inferParams: TParams
    declare readonly inferSnapshot: TSnapshot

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
    public keyOf(key: TKey): GGChannelKey {
        if (!this.key) return "" as GGChannelKey;
        const canonical = canonicalJson(this.key.parse(key));
        assertKeySize(canonical, this.name);
        return canonical as GGChannelKey;
    }

    public parseKey(key: GGChannelKey): TKey {
        if (!this.key) return undefined as TKey;
        return this.key.parse(JSON.parse(key));
    }

    /** Frames addressed to one key: `Channel.frame(key).someEvent(data)`, validated and encoded here. */
    public frame(key: TKey, options: GGChannelFrameOptions = {}): GGChannelFrameBuilder<TEvents> {
        const k = this.keyOf(key);
        const builder: Record<string, (data?: unknown) => GGChannelFrame> = {
            resync: () => this.envelope(k, undefined, options.headers, "resync"),
            revoke: (tags?: unknown) => this.envelope(k, undefined, tags as Record<string, string> | undefined, "revoke"),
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
                return this.envelope(k, m, options.headers, undefined);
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

    private envelope(k: GGChannelKey, m: string | undefined, h: Record<string, string> | undefined, c: "resync" | "revoke" | undefined): GGChannelFrame {
        const frame: Record<string, unknown> = {v: 1, t: this.name, k};
        if (m !== undefined) frame.m = m;
        if (c) frame.c = c;
        if (h) frame.h = h;
        return frame as GGChannelFrame;
    }
}
