import {GGLog} from "@grest-ts/logger";
import type {GGChannelBus, GGChannelBusHandlers, GGChannelBusMessage, GGChannelBusSubscription} from "./GGChannelBus";

const LIVE: Promise<void> = Promise.resolve();

/**
 * The bus for one socket-server instance: delivery is in-process and synchronous, so a subscription is live at once
 * and there are no gaps. Several instances need a shared bus behind the same interface.
 */
export class GGChannelMemoryBus implements GGChannelBus {

    private readonly subjects = new Map<string, Set<GGChannelBusHandlers>>();

    public async publish(subject: string, message: GGChannelBusMessage): Promise<void> {
        this.deliver(subject, message);
    }

    public subscribe(subject: string, handlers: GGChannelBusHandlers): GGChannelBusSubscription {
        let set = this.subjects.get(subject);
        if (!set) {
            set = new Set();
            this.subjects.set(subject, set);
        }
        set.add(handlers);
        return {
            whenLive: () => LIVE,
            close: () => {
                set.delete(handlers);
                if (set.size === 0 && this.subjects.get(subject) === set) this.subjects.delete(subject);
            },
        };
    }

    /** @internal Hand a message to this process's subscriptions of `subject` (the testkit's shared bus does). */
    public deliver(subject: string, message: GGChannelBusMessage): void {
        const set = this.subjects.get(subject);
        if (!set) return;
        for (const handlers of [...set]) {
            try {
                handlers.message(message);
            } catch (error) {
                GGLog.error(this, "Channel bus subscriber threw", error instanceof Error ? error : new Error(String(error)), {subject});
            }
        }
    }

    /** @internal */
    public hasSubscribers(subject: string): boolean {
        return this.subjects.has(subject);
    }

    /** @internal Signal a gap on this process's subscriptions of the subjects that match; returns how many it reached. */
    public signalGap(matches: (subject: string) => boolean): number {
        let signalled = 0;
        for (const [subject, set] of [...this.subjects]) {
            if (!matches(subject)) continue;
            for (const handlers of [...set]) {
                handlers.gap();
                signalled++;
            }
        }
        return signalled;
    }
}
