import {useCallback, useSyncExternalStore} from "react";
import {canonicalJson} from "../channel/canonicalKey";
import type {GGChannel} from "../channel/GGChannel";
import type {GGChannelHandlers, GGChannelParams, GGChannelSubscribeArgs, GGChannelSubscription} from "../client/GGChannelClient";

/** What `use` subscribes through: a `GGChannelClient`, or a wrapper with the same `subscribe`. */
export interface GGChannelSubscriber {
    subscribe<C extends GGChannel<any, any, any, any>>(channel: C, ...args: GGChannelSubscribeArgs<C>): GGChannelSubscription;
}

/** Per event (and `snapshot`): the next state from the previous one and the event's data. */
export type GGChannelReducers<C, S> = {
    [K in keyof GGChannelHandlers<C>]?: (prev: S, data: Parameters<NonNullable<GGChannelHandlers<C>[K]>>[0]) => S
};

export interface GGChannelStateOptions<C, S> {
    /** Before the first snapshot, and while `use` has no subscriber. */
    initial: S;
    on: GGChannelReducers<C, S>;
    /** Keep the subscription and its state this long after the last component using it unmounts, so a quick switch
     *  away and back reuses them. Default 0. */
    keepAliveMs?: number;
    /** Show the last state again for this long after the subscription closed, until a new one's snapshot replaces it.
     *  Only for state that is still true while stale (a catalog), never for live readings. Default 0. */
    keepLastStateMs?: number;
}

type ParamsArgs<C> = [GGChannelParams<C>] extends [undefined] ? [] : [params: GGChannelParams<C>];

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
        for (const listener of this.listeners) listener();
    }
}

/**
 * A channel's state for React components: every component that uses the same subscriber and params shares one
 * subscription and one state, folded from the snapshot and events by `on`.
 *
 * ```ts
 * const orders = new GGChannelState(OrderListChannel, {
 *     initial: [] as Order[],
 *     on: {snapshot: (_, {orders}) => orders, upserted: (prev, order) => upsert(prev, order)},
 * })
 * const list = orders.use(client, {listId})      // `undefined` instead of a client: not subscribed, `initial`
 * ```
 */
export class GGChannelState<C extends GGChannel<any, any, any, any>, S> {

    private readonly live = new Map<GGChannelSubscriber, Map<string, Entry<S>>>();
    private readonly kept = new Map<GGChannelSubscriber, Map<string, {state: S, timer: ReturnType<typeof setTimeout>}>>();
    private readonly hasParams: boolean;
    private readonly channel: C;
    private readonly options: GGChannelStateOptions<C, S>;

    constructor(channel: C, options: GGChannelStateOptions<C, S>) {
        this.channel = channel;
        this.options = options;
        this.hasParams = channel.params !== undefined;
    }

    /** The current state for `subscriber` and `params`, subscribed while a component uses it. */
    public use(subscriber: GGChannelSubscriber | undefined, ...params: ParamsArgs<C>): S {
        const key = this.keyOf(params[0]);
        const subscribe = useCallback(
            (listener: () => void) => subscriber ? this.watch(subscriber, params[0], listener) : () => undefined,
            // `key` stands for params: a new object with the same fields must not resubscribe.
            // eslint-disable-next-line react-hooks/exhaustive-deps
            [subscriber, key],
        );
        return useSyncExternalStore(subscribe, () => subscriber ? this.get(subscriber, params[0]) : this.options.initial);
    }

    /** The state as `use` reads it, outside React. */
    public get(subscriber: GGChannelSubscriber, params?: GGChannelParams<C>): S {
        const key = this.keyOf(params);
        const entry = this.live.get(subscriber)?.get(key);
        if (entry) return entry.state;
        return this.kept.get(subscriber)?.get(key)?.state ?? this.options.initial;
    }

    /** A local change to the state while it is subscribed, e.g. dismissing an item; the next snapshot replaces it. */
    public update(subscriber: GGChannelSubscriber, params: GGChannelParams<C> | undefined, updater: (prev: S) => S): void {
        const entry = this.live.get(subscriber)?.get(this.keyOf(params));
        if (entry) entry.set(updater(entry.state));
    }

    /** Drops every kept last state and closes subscriptions no component uses (kept alive), e.g. on sign-out. */
    public clear(): void {
        for (const [subscriber, entries] of this.live) {
            for (const [key, entry] of entries) {
                if (entry.listeners.size === 0) this.close(subscriber, key, entry);
            }
        }
        for (const kept of this.kept.values()) {
            for (const {timer} of kept.values()) clearTimeout(timer);
        }
        this.kept.clear();
    }

    private keyOf(params: unknown): string {
        return this.hasParams ? canonicalJson(params ?? null) : "";
    }

    /** What `use` does outside React: subscribed while any `listener` watches; the returned function stops this one. */
    public watch(subscriber: GGChannelSubscriber, params: GGChannelParams<C> | undefined, listener: () => void): () => void {
        const key = this.keyOf(params);
        let entries = this.live.get(subscriber);
        if (!entries) this.live.set(subscriber, entries = new Map());
        let entry = entries.get(key);
        if (!entry) {
            entry = new Entry(this.takeKept(subscriber, key));
            entries.set(key, entry);
        }
        // A subscription that ended for good (refused, the socket gave up) is tried again by the next component.
        if (!entry.subscription || entry.subscription.state === "closed") this.subscribe(subscriber, entry, params);
        clearTimeout(entry.closeTimer);
        entry.closeTimer = undefined;
        entry.listeners.add(listener);
        const held = entry;
        return () => {
            held.listeners.delete(listener);
            if (held.listeners.size > 0) return;
            const keepAliveMs = this.options.keepAliveMs ?? 0;
            if (keepAliveMs > 0) held.closeTimer = setTimeout(() => this.close(subscriber, key, held), keepAliveMs);
            else this.close(subscriber, key, held);
        };
    }

    private takeKept(subscriber: GGChannelSubscriber, key: string): S {
        const kept = this.kept.get(subscriber);
        const hit = kept?.get(key);
        if (!kept || !hit) return this.options.initial;
        clearTimeout(hit.timer);
        kept.delete(key);
        if (kept.size === 0) this.kept.delete(subscriber);
        return hit.state;
    }

    private subscribe(subscriber: GGChannelSubscriber, entry: Entry<S>, params: unknown): void {
        const handlers: Record<string, (data: unknown) => void> = {};
        for (const [name, reduce] of Object.entries(this.options.on) as [string, (prev: S, data: unknown) => S][]) {
            handlers[name] = data => entry.set(reduce(entry.state, data));
        }
        const args: unknown[] = this.hasParams ? [params, handlers] : [handlers];
        entry.subscription = subscriber.subscribe(this.channel, ...args as GGChannelSubscribeArgs<C>);
    }

    private close(subscriber: GGChannelSubscriber, key: string, entry: Entry<S>): void {
        clearTimeout(entry.closeTimer);
        entry.subscription?.close();
        const entries = this.live.get(subscriber);
        if (entries?.get(key) !== entry) return;
        entries.delete(key);
        if (entries.size === 0) this.live.delete(subscriber);
        const keepLastStateMs = this.options.keepLastStateMs ?? 0;
        if (keepLastStateMs <= 0 || entry.state === this.options.initial) return;
        let kept = this.kept.get(subscriber);
        if (!kept) this.kept.set(subscriber, kept = new Map());
        const held = kept;
        const timer = setTimeout(() => {
            held.delete(key);
            if (held.size === 0 && this.kept.get(subscriber) === held) this.kept.delete(subscriber);
        }, keepLastStateMs);
        held.set(key, {state: entry.state, timer});
    }
}
