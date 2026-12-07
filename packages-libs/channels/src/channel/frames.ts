import {ERROR, IsLiteral, IsObject, IsRecord, IsString} from "@grest-ts/schema";
import {MAX_KEY_BYTES} from "./canonicalKey";

/** The page runs an older or newer build than the server: a channel the server doesn't handle, or a snapshot that doesn't
 *  match the page's schema. Reloading the page fixes it. */
export const CHANNEL_INCOMPATIBLE = ERROR.define("CHANNEL_INCOMPATIBLE", 409);

export const CHANNEL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/;

/** Largest encoded event message a frame may carry. */
export const MAX_MESSAGE_CHARS = 256 * 1024;

/** Largest encoded snapshot. Large state belongs in a channel without a snapshot plus a paged HTTP fetch. */
export const MAX_SNAPSHOT_CHARS = 1024 * 1024;

/** A channel's canonical key, as `GGChannel.keyOf` produces it. Opaque everywhere else. */
export const IsChannelKey = IsString.maxLength(MAX_KEY_BYTES).brand("GGChannelKey");
export type GGChannelKey = typeof IsChannelKey.infer;

/**
 * One publish, as `GGChannel.frame(key)` produces it: validated and encoded where the data is produced, then carried
 * opaquely by the app's own HTTP contract and the socket service. `m` is the encoded event; `c` a control instead of
 * one (`resync` every subscriber of the key, or `revoke` the subscriptions whose resolve tags match `r`); `h` headers
 * passed through untouched to the browser (e.g. `traceparent`). New fields go into `h`.
 */
export const IsChannelFrame = IsObject({
    v: IsLiteral(1),
    t: IsString.regex(CHANNEL_NAME_PATTERN),
    k: IsChannelKey,
    m: IsString.maxLength(MAX_MESSAGE_CHARS).orUndefined,
    c: IsLiteral("resync", "revoke").orUndefined,
    h: IsRecord(IsString.maxLength(128), IsString.maxLength(1024)).orUndefined,
    r: IsRecord(IsString.maxLength(128), IsString.maxLength(1024)).orUndefined,
}).brand("GGChannelFrame");
export type GGChannelFrame = typeof IsChannelFrame.infer;

/** @internal Build a frame; only the fields given are set. */
export function channelFrame(
    t: string,
    k: GGChannelKey,
    fields: {
        m?: string
        c?: "resync" | "revoke"
        h?: Record<string, string>
        r?: Record<string, string>
    },
): GGChannelFrame {
    const frame = {v: 1, t, k} as GGChannelFrame;
    if (fields.m !== undefined) frame.m = fields.m;
    if (fields.c !== undefined) frame.c = fields.c;
    if (fields.h !== undefined) frame.h = fields.h;
    if (fields.r !== undefined) frame.r = fields.r;
    return frame;
}

/** A channel's state for one key, encoded by `GGChannel.snapshotOf`. `d` is absent for a channel without a snapshot. */
export const IsChannelSnapshot = IsObject({
    d: IsString.maxLength(MAX_SNAPSHOT_CHARS).orUndefined,
}).brand("GGChannelSnapshot");
export type GGChannelSnapshot = typeof IsChannelSnapshot.infer;

export const GGChannelSnapshot = {
    /** The snapshot of a channel that has none: the subscriber's `snapshot()` handler fires without data. */
    none: {} as GGChannelSnapshot,
};

/** The encoded event inside a frame's `m`. */
export interface ChannelMessage {
    e: string
    d?: unknown
    ver?: {id: string | number, v: number}
}
