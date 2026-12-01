/** One message on the bus. The bus never parses `data`. */
export interface GGChannelBusMessage {
    data: string
    meta?: Record<string, string>
}

export interface GGChannelBusHandlers {
    message(message: GGChannelBusMessage): void
    /**
     * Messages for this subject may have been lost: the connection dropped or went silent, the server unsubscribed it,
     * its slot moved. The bus resubscribes by itself; `whenLive()` then confirms the new subscription.
     */
    gap(): void
}

export interface GGChannelBusSubscription {
    /**
     * Resolves once every publish the bus accepts from now on reaches `message`, until the next `gap`. Rejects if that
     * can't be confirmed in time; the caller retries.
     */
    whenLive(): Promise<void>
    close(): void
}

/**
 * How socket-server instances share what is published. The contract the ordering guarantee rests on:
 * - fan-out, not a queue: every current subscription of a subject gets every message, and nothing is stored or retried;
 * - FIFO per subject for messages from one publisher connection;
 * - at most once, with loss signalled through `gap()`.
 *
 * One subscription per subject per process is enough: the channel server refcounts above it.
 */
export interface GGChannelBus {
    /** Fan out to every current subscription of `subject`. Resolves once the bus accepted it; rejects if it couldn't. */
    publish(subject: string, message: GGChannelBusMessage): Promise<void>
    subscribe(subject: string, handlers: GGChannelBusHandlers): GGChannelBusSubscription
}
