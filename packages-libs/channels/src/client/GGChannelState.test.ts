import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {GGContext, GGContextKey} from "@grest-ts/context";
import {GGContractClass, IsNumber, IsObject, IsString} from "@grest-ts/schema";
import {GGChannel} from "../channel/GGChannel";
import type {GGChannelSubscription, GGChannelSubscriptionState} from "./GGChannelClient";
import {GGChannelState, type GGChannelSubscriber} from "./GGChannelState";

const Counter = new GGChannel("counter", {
    events: new GGContractClass("CounterEvents", {added: {input: IsObject({by: IsNumber})}}),
    key: IsObject({name: IsString}),
    snapshot: IsObject({count: IsNumber}),
});

/** A subscriber the test drives: each subscribe is recorded with its handlers, and can be ended or delivered to. */
function fakeSubscriber() {
    const subs: {
        params: unknown
        handlers: Record<string, (data: unknown) => void>
        state: GGChannelSubscriptionState
        setState: (state: GGChannelSubscriptionState) => void
        end: () => void
    }[] = [];
    const subscriber: GGChannelSubscriber = {
        subscribe: (_channel: unknown, params: unknown, handlers: Record<string, (data: unknown) => void>) => {
            const stateCallbacks = new Set<(state: GGChannelSubscriptionState) => void>();
            const setState = (state: GGChannelSubscriptionState) => {
                sub.state = state;
                for (const callback of stateCallbacks) callback(state);
            };
            const sub = {
                params,
                handlers,
                state: "live" as GGChannelSubscriptionState,
                setState,
                end: () => setState("closed"),
            };
            subs.push(sub);
            const subscription: GGChannelSubscription = {
                get state() { return sub.state; },
                onState: callback => {
                    stateCallbacks.add(callback);
                    return () => { stateCallbacks.delete(callback); };
                },
                resync: () => undefined,
                close: () => setState("closed"),
            };
            return subscription;
        },
    } as GGChannelSubscriber;
    return {subscriber, subs, open: () => subs.filter(s => s.state !== "closed")};
}

const counter = (options: {keepAliveMs?: number, keepLastStateMs?: number} = {}) => new GGChannelState(Counter, {
    initial: 0,
    on: {snapshot: (_, {count}) => count, added: (prev, {by}) => prev + by},
    ...options,
});

describe("GGChannelState", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    test("watchers of one subscriber and params share one subscription and one state, closed with the last", () => {
        const f = fakeSubscriber();
        const state = counter();
        const a = vi.fn();
        const b = vi.fn();
        const stopA = state.watch(f.subscriber, a, {name: "x"});
        const stopB = state.watch(f.subscriber, b, {name: "x"});
        expect(f.subs).toHaveLength(1);
        f.subs[0].handlers.snapshot({count: 2});
        f.subs[0].handlers.added({by: 3});
        expect(state.get(f.subscriber, {name: "x"})).toBe(5);
        expect(a).toHaveBeenCalledTimes(2);
        expect(b).toHaveBeenCalledTimes(2);
        stopA();
        expect(f.open()).toHaveLength(1);
        stopB();
        expect(f.open()).toHaveLength(0);
        expect(state.get(f.subscriber, {name: "x"})).toBe(0);
    });

    test("the same listener watched twice is two watches; a stop called again does nothing", () => {
        const f = fakeSubscriber();
        const state = counter({keepAliveMs: 1_000});
        const listener = vi.fn();
        const first = state.watch(f.subscriber, listener, {name: "x"});
        const second = state.watch(f.subscriber, listener, {name: "x"});
        first();
        f.subs[0].handlers.snapshot({count: 1});
        expect(listener).toHaveBeenCalledTimes(1);
        first();
        second();
        second();
        const third = state.watch(f.subscriber, () => undefined, {name: "x"});
        vi.advanceTimersByTime(1_000);
        expect(f.open()).toHaveLength(1);
        third();
    });

    test("other params, or another subscriber, are separate", () => {
        const f = fakeSubscriber();
        const g = fakeSubscriber();
        const state = counter();
        state.watch(f.subscriber, () => undefined, {name: "x"});
        state.watch(f.subscriber, () => undefined, {name: "y"});
        state.watch(g.subscriber, () => undefined, {name: "x"});
        f.subs[0].handlers.snapshot({count: 1});
        expect(f.subs).toHaveLength(2);
        expect(g.subs).toHaveLength(1);
        expect(state.get(f.subscriber, {name: "y"})).toBe(0);
        expect(state.get(g.subscriber, {name: "x"})).toBe(0);
    });

    test("keepAliveMs keeps the subscription for a watcher that comes back in time", () => {
        const f = fakeSubscriber();
        const state = counter({keepAliveMs: 1_000});
        state.watch(f.subscriber, () => undefined, {name: "x"})();
        vi.advanceTimersByTime(500);
        const stop = state.watch(f.subscriber, () => undefined, {name: "x"});
        expect(f.subs).toHaveLength(1);
        stop();
        vi.advanceTimersByTime(1_000);
        expect(f.open()).toHaveLength(0);
    });

    test("keepLastStateMs shows the last state after the subscription closed, until it expires", () => {
        const f = fakeSubscriber();
        const state = counter({keepLastStateMs: 1_000});
        const stop = state.watch(f.subscriber, () => undefined, {name: "x"});
        f.subs[0].handlers.snapshot({count: 7});
        stop();
        expect(state.get(f.subscriber, {name: "x"})).toBe(7);
        state.watch(f.subscriber, () => undefined, {name: "x"})();
        expect(f.subs).toHaveLength(2);
        expect(state.get(f.subscriber, {name: "x"})).toBe(7);
        vi.advanceTimersByTime(1_000);
        expect(state.get(f.subscriber, {name: "x"})).toBe(0);
    });

    test("a subscription that ended for good is subscribed again by the next watcher", () => {
        const f = fakeSubscriber();
        const state = counter();
        state.watch(f.subscriber, () => undefined, {name: "x"});
        f.subs[0].end();
        state.watch(f.subscriber, () => undefined, {name: "x"});
        expect(f.subs).toHaveLength(2);
    });

    test("a kept last state is dropped when the new subscription ends for good, rather than passing for live", () => {
        const f = fakeSubscriber();
        const state = counter({keepLastStateMs: 1_000});
        const first = state.watch(f.subscriber, () => undefined, {name: "x"});
        f.subs[0].handlers.snapshot({count: 7});
        first();
        const stop = state.watch(f.subscriber, () => undefined, {name: "x"});
        expect(f.subs).toHaveLength(2);
        expect(state.get(f.subscriber, {name: "x"})).toBe(7);
        f.subs.at(-1)?.end();
        expect(state.get(f.subscriber, {name: "x"})).toBe(0);
        stop();
    });

    test("update changes the subscribed state locally; clear closes what only keep-alive held and drops kept states", () => {
        const f = fakeSubscriber();
        const state = counter({keepAliveMs: 1_000, keepLastStateMs: 1_000});
        const listener = vi.fn();
        const stop = state.watch(f.subscriber, listener, {name: "x"});
        f.subs[0].handlers.snapshot({count: 1});
        state.update(f.subscriber, prev => prev + 10, {name: "x"});
        expect(state.get(f.subscriber, {name: "x"})).toBe(11);
        expect(listener).toHaveBeenCalledTimes(2);
        stop();
        state.clear();
        expect(f.open()).toHaveLength(0);
        expect(state.get(f.subscriber, {name: "x"})).toBe(0);
    });

    test("status is the subscription's state, and a change of it calls the watchers", () => {
        const f = fakeSubscriber();
        const state = counter();
        const listener = vi.fn();
        expect(state.status(f.subscriber, {name: "x"})).toBeUndefined();
        const stop = state.watch(f.subscriber, listener, {name: "x"});
        expect(state.status(f.subscriber, {name: "x"})).toBe("live");
        f.subs[0].setState("stale");
        expect(state.status(f.subscriber, {name: "x"})).toBe("stale");
        f.subs[0].end();
        expect(state.status(f.subscriber, {name: "x"})).toBe("closed");
        expect(listener).toHaveBeenCalledTimes(2);
        state.watch(f.subscriber, () => undefined, {name: "x"});
        expect(listener).toHaveBeenCalledTimes(3);
        stop();
    });

    test("a watcher that throws is logged, and the others are still called", () => {
        const f = fakeSubscriber();
        const state = counter();
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const after = vi.fn();
        state.watch(f.subscriber, () => { throw new Error("boom"); }, {name: "x"});
        state.watch(f.subscriber, after, {name: "x"});
        f.subs[0].handlers.snapshot({count: 1});
        expect(after).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledTimes(1);
        error.mockRestore();
    });

    test("the subscription runs in a context of its own, not the first watcher's", () => {
        const f = fakeSubscriber();
        const state = counter();
        const WATCHER = new GGContextKey<string>("watcher", IsString);
        let seen: string | undefined = "not subscribed";
        const subscriber: GGChannelSubscriber = {
            subscribe: (channel, ...args) => {
                seen = WATCHER.get();
                return f.subscriber.subscribe(channel, ...args);
            },
        };
        new GGContext("request").run(() => {
            WATCHER.set("alice");
            state.watch(subscriber, () => undefined, {name: "x"});
        });
        expect(seen).toBeUndefined();
    });
});
