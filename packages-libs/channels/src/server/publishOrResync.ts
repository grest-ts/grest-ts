import {GGLog} from "@grest-ts/logger";
import type {GGChannelFrame} from "../channel/frames";

/**
 * Publish so that a failed publish never fails the operation that committed the change: when the outcome is unknown,
 * every key in `frames` is asked to resync instead (and that failing is logged). For events and resyncs; publish a
 * revoke with `publish` itself and handle its failure, as a resync doesn't end a subscription.
 */
export async function publishOrResync(publish: (frames: GGChannelFrame[]) => Promise<void>, frames: GGChannelFrame[]): Promise<void> {
    if (frames.some(frame => frame.c === "revoke")) throw new Error("publishOrResync: publish revokes with publish(), and handle their failure");
    try {
        await publish(frames);
    } catch (error) {
        GGLog.warn("publishOrResync", "Channel publish failed; asking its keys to resync", asError(error));
        const keys = new Map<string, GGChannelFrame>();
        for (const {t, k} of frames) keys.set(t + "\u0000" + k, {v: 1, t, k, c: "resync"} as GGChannelFrame);
        try {
            await publish([...keys.values()]);
        } catch (resyncError) {
            GGLog.error("publishOrResync", "Channel resync publish failed too; subscribers stay stale until their next resync", asError(resyncError));
        }
    }
}

function asError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
}
