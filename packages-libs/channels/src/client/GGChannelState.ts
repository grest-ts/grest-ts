import {GGContext} from "@grest-ts/context";
import {canonicalJson} from "../channel/canonicalKey";
import type {GGChannel} from "../channel/GGChannel";
import type {GGChannelHandlers, GGChannelParams, GGChannelSubscribeArgs, GGChannelSubscription, GGChannelSubscriptionState} from "./GGChannelClient";

/** What a `GGChannelState` subscribes through: a `GGChannelClient`, or a wrapper with the same `subscribe`. */
export interface GGChannelSubscriber {
    subscribe<C extends GGChannel<any, any, any, any>>(channel: C, ...args: GGChannelSubscribeArgs<C>): GGChannelSubscription;
}

/** Per event (and `snapshot`): the next state from the previous one and the event's data. */
export type GGChannelReducers<C, S> = {
    [K in keyof GGChannelHandlers<C>]?: (prev: S, data: Parameters<NonNullable<GGChannelHandlers<C>[K]>>[0]) => S
};

export interface GGChannelStateOptions<C, S> {
    /** Before the first snapshot, and while there is no subscriber. */
    initial: S;
    on: GGChannelReducers<C, S>;
    /** Keep the subscription and its state this long after the last watcher left, so a quick switch away and back
     *  reuses them. Default 0. */
    keepAliveMs?: number;
    /** Show the last state again for this long after the subscription closed, until a new one's snapshot replaces it.
     *  Only for state that is still true while stale (a catalog), never for live readings. Default 0. */
    keepLastStateMs?: number;
}

/** A channel's params as trailing arguments: none for a channel without params. */
export type GGChannelStateParams<C> = [GGChannelParams<C>] extends [undefined] ? [] : [params: GGChannelParams<C>];

class Entry<S> {
    public readonly listeners = new Set<() => void>();
    public subscription?: GGChannelSubscription;
    public closeTimer?: ReturnType<typeof setTimeout>;
    public state: S;

    constructor(state: S) {
        this.state = state;
    }

    public set(next: S): void {
        if (next === this.state) return;
        this.state = next;
        this.notify();
    }

    public notify(): void {
        for (const listener of this.listeners) {
            try {
                listener();
            } catch (error) {
                console.error("[GGChannelState] a watcher threw", error);
            }
        }
    }
}

/**
 * A channel's state, folded from the snapshot and events by `on`: every watcher of the same subscriber and params
 * shares one subscription and one state. Works in the browser and on a server; React reads it with `useChannelState`
 * from `@grest-ts/channels/react`.
 */
export class GGChannelState<C extends GGChannel<any, any, any, any>, S> {

    /** Subscribed entries, those kept alive after their last watcher, and closed ones still showing their last state. */
    private readonly entries = new Map<GGChannelSubscriber, Map<string, Entry<S>>>();
    private readonly hasParams: boolean;
    private readonly channel: C;
    private readonly options: GGChannelStateOptions<C, S>;

    constructor(channel: C, options: GGChannelStateOptions<C, S>) {
        this.channel = channel;
        this.options = options;
        this.hasParams = channel.params !== undefined;
    }

    /** The current state for `subscriber` and `params`: `initial` without a subscriber, or until the first snapshot. */
    public get(subscriber: GGChannelSubscriber | undefined, ...params: GGChannelStateParams<C>): S {
        return subscriber ? this.stateOf(subscriber, this.keyOf(params[0])) : this.options.initial;
    }

    /** The subscription's state for `subscriber` and `params`, which watchers are called on too; undefined while no one
     *  watches (or keeps it alive). */
    public status(subscriber: GGChannelSubscriber, ...params: GGChannelStateParams<C>): GGChannelSubscriptionState | undefined {
        return this.entries.get(subscriber)?.get(this.keyOf(params[0]))?.subscription?.state;
    }

    /** A local change to the state while it is subscribed, e.g. dismissing an item; the next snapshot replaces it. */
    public update(subscriber: GGChannelSubscriber, updater: (prev: S) => S, ...params: GGChannelStateParams<C>): void {
        const entry = this.entries.get(subscriber)?.get(this.keyOf(params[0]));
        if (entry?.subscription && entry.subscription.state !== "closed") entry.set(updater(entry.state));
    }

    /** Drops every kept last state and closes subscriptions no watcher uses (kept alive), e.g. on sign-out. */
    public clear(): void {
        for (const [subscriber, entries] of this.entries) {
            for (const [key, entry] of entries) {
                if (entry.listeners.size > 0) continue;
                clearTimeout(entry.closeTimer);
                const subscription = entry.subscription;
                entry.subscription = undefined;
                subscription?.close();
                this.drop(subscriber, key, entry);
            }
        }
    }

    /** Subscribed while any `listener` watches, which is called on every change of the state or the subscription's
     *  `status`; the returned function stops this watch (the same listener may watch twice), once. The subscription and
     *  its timers run in a context of their own: they outlive the watcher that started them. */
    public watch(subscriber: GGChannelSubscriber, listener: () => void, ...params: GGChannelStateParams<C>): () => void {
        const key = this.keyOf(params[0]);
        const entries = this.entries.get(subscriber) ?? new Map<string, Entry<S>>();
        const entry = entries.get(key) ?? new Entry(this.options.initial);
        // A subscription that ended for good (refused, the socket gave up) is tried again by the next watcher.
        if (!entry.subscription || entry.subscription.state === "closed") this.subscribe(subscriber, entry, params[0]);
        clearTimeout(entry.closeTimer);
        entry.closeTimer = undefined;
        entries.set(key, entry);
        this.entries.set(subscriber, entries);
        const registration = (): void => listener();
        entry.listeners.add(registration);
        let watching = true;
        return () => {
            if (!watching) return;
            watching = false;
            entry.listeners.delete(registration);
            if (entry.listeners.size > 0) return;
            const keepAliveMs = this.options.keepAliveMs ?? 0;
            if (keepAliveMs > 0) entry.closeTimer = detached(() => setTimeout(() => this.close(subscriber, key, entry), keepAliveMs));
            else this.close(subscriber, key, entry);
        };
    }

    private keyOf(params: unknown): string {
        return this.hasParams ? canonicalJson(params ?? null) : "";
    }

    private stateOf(subscriber: GGChannelSubscriber, key: string): S {
        return this.entries.get(subscriber)?.get(key)?.state ?? this.options.initial;
    }

    private subscribe(subscriber: GGChannelSubscriber, entry: Entry<S>, params: unknown): void {
        const handlers: Record<string, (data: unknown) => void> = {};
        for (const [name, reduce] of Object.entries(this.options.on) as [string, (prev: S, data: unknown) => S][]) {
            handlers[name] = data => entry.set(reduce(entry.state, data));
        }
        const args: unknown[] = this.hasParams ? [params, handlers] : [handlers];
        const subscription = detached(() => subscriber.subscribe(this.channel, ...args as GGChannelSubscribeArgs<C>));
        entry.subscription = subscription;
        entry.notify();
        subscription.onState(state => {
            if (entry.subscription !== subscription) return;
            // Ended for good (refused, the socket gave up): a state kept from before must not pass for live.
            if (state === "closed" && entry.state !== this.options.initial) entry.set(this.options.initial);
            else entry.notify();
        });
    }

    /** The subscription ends; its state stays for `keepLastStateMs` unless it is still the initial one. */
    private close(subscriber: GGChannelSubscriber, key: string, entry: Entry<S>): void {
        clearTimeout(entry.closeTimer);
        const subscription = entry.subscription;
        entry.subscription = undefined;
        subscription?.close();
        const keepLastStateMs = this.options.keepLastStateMs ?? 0;
        if (keepLastStateMs > 0 && entry.state !== this.options.initial) {
            entry.closeTimer = detached(() => setTimeout(() => this.drop(subscriber, key, entry), keepLastStateMs));
        } else {
            this.drop(subscriber, key, entry);
        }
    }

    private drop(subscriber: GGChannelSubscriber, key: string, entry: Entry<S>): void {
        const entries = this.entries.get(subscriber);
        if (entries?.get(key) !== entry) return;
        entries.delete(key);
        if (entries.size === 0) this.entries.delete(subscriber);
    }
}

function detached<T>(fn: () => T): T {
    return new GGContext("GGChannelState").run(fn);
}
