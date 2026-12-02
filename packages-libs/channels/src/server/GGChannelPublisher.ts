import {GGLog} from "@grest-ts/logger";
import {channelFrame, type GGChannelFrame} from "../channel/frames";

/** What publishing code depends on: `GGChannelServer`, or `GGChannelRemotePublisher` when the sockets run elsewhere. */
export interface GGChannelPublisher {
    publish(frames: readonly GGChannelFrame[]): GGChannelPublishPromise
}

/** Publishes through the app's own internal contract to the socket service: `new GGChannelRemotePublisher(frames => notify.publish({frames}))`. */
export class GGChannelRemotePublisher implements GGChannelPublisher {

    private readonly send: (frames: GGChannelFrame[]) => PromiseLike<void>;

    constructor(send: (frames: GGChannelFrame[]) => PromiseLike<void>) {
        this.send = send;
    }

    public publish(frames: readonly GGChannelFrame[]): GGChannelPublishPromise {
        return new GGChannelPublishPromise(frames, batch => this.send([...batch]));
    }
}

/**
 * A publish, already sent. Awaiting it rejects when the publish failed; `.orResync()` never fails the operation that
 * committed the change: an unknown outcome asks each key in the batch to resync instead (and that failing is logged).
 */
export class GGChannelPublishPromise implements Promise<void> {

    public readonly [Symbol.toStringTag] = "GGChannelPublishPromise";

    private readonly frames: readonly GGChannelFrame[];
    private readonly send: (frames: readonly GGChannelFrame[]) => PromiseLike<void>;
    private readonly sent: Promise<void>;

    /** @internal `GGChannelServer.publish` and `GGChannelRemotePublisher.publish` make these. */
    constructor(frames: readonly GGChannelFrame[], send: (frames: readonly GGChannelFrame[]) => PromiseLike<void>) {
        this.frames = frames;
        this.send = send;
        this.sent = new Promise<void>(resolve => resolve(send(frames)));
    }

    public then<T1 = void, T2 = never>(
        onfulfilled?: ((value: void) => T1 | PromiseLike<T1>) | null,
        onrejected?: ((reason: any) => T2 | PromiseLike<T2>) | null,
    ): Promise<T1 | T2> {
        return this.sent.then(onfulfilled, onrejected);
    }

    public catch<T = never>(onrejected?: ((reason: any) => T | PromiseLike<T>) | null): Promise<void | T> {
        return this.sent.catch(onrejected);
    }

    public finally(onfinally?: (() => void) | null): Promise<void> {
        return this.sent.finally(onfinally);
    }

    /**
     * For events and resyncs: never fails the operation that committed the change; an unknown outcome asks each key in
     * the batch to resync instead (and that failing is logged). Throws at once for a batch with a revoke: a resync
     * doesn't end a subscription, so publish a revoke with `await channels.publish([...])` and handle its failure.
     */
    public orResync(): Promise<void> {
        if (this.frames.some(frame => frame.c === "revoke")) {
            this.sent.catch(error => GGLog.error("GGChannelPublisher", "Channel revoke publish failed", asError(error)));
            throw new Error("orResync() can't stand in for a revoke: publish it with await channels.publish([...]) and handle its failure");
        }
        return this.resyncOnFailure();
    }

    private async resyncOnFailure(): Promise<void> {
        try {
            await this.sent;
        } catch (error) {
            GGLog.warn("GGChannelPublisher", "Channel publish failed; asking its keys to resync", asError(error));
            const keys = new Map<string, GGChannelFrame>();
            for (const {t, k} of this.frames) keys.set(t + "\u0000" + k, channelFrame(t, k, {c: "resync"}));
            try {
                await this.send([...keys.values()]);
            } catch (resyncError) {
                GGLog.error("GGChannelPublisher", "Channel resync publish failed too; subscribers stay stale until their next resync", asError(resyncError));
            }
        }
    }
}

function asError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
}
