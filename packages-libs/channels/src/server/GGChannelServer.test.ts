import {FORBIDDEN, GGContractClass, IsNumber, IsObject, IsString, SERVER_ERROR} from "@grest-ts/schema";
import {GG_WS_SOCKET, Message} from "@grest-ts/websocket/internal";
import type {GGChannelBus, GGChannelBusHandlers, GGChannelBusMessage} from "../bus/GGChannelBus";
import {GGChannel} from "../channel/GGChannel";
import {CHANNEL_INCOMPATIBLE, GGChannelSnapshot} from "../channel/frames";
import {GGChannelServer, GGChannelServerConfig, IsGGChannelServerLimits, type GGChannelServerLimits} from "./GGChannelServer";

const Items = new GGChannel("items", {
    events: new GGContractClass("ItemEvents", {added: {input: IsObject({id: IsNumber})}}),
    key: IsObject({list: IsString}),
    snapshot: IsObject({ids: IsNumber.orUndefined}),
});
const KEY = Items.keyOf({list: "a"});

/** A bus whose subscriptions go live and lose messages when the test says so. */
class TestBus implements GGChannelBus {
    public readonly subs = new Map<string, {handlers: GGChannelBusHandlers, live: Deferred<void>, closed: boolean}>();
    public autoLive = true;
    public failPublishAt?: number;
    private published = 0;

    public async publish(subject: string, message: GGChannelBusMessage): Promise<void> {
        if (this.failPublishAt === this.published++) throw new Error("bus down");
        const sub = this.subs.get(subject);
        if (sub && !sub.closed) sub.handlers.message(message);
    }

    public subscribe(subject: string, handlers: GGChannelBusHandlers) {
        const entry = {handlers, live: deferred<void>(), closed: false};
        if (this.autoLive) entry.live.resolve();
        this.subs.set(subject, entry);
        return {whenLive: () => entry.live.promise, close: () => { entry.closed = true; }};
    }

    public gap(subject: string): void {
        const sub = this.subs.get(subject)!;
        sub.live = deferred<void>();
        sub.handlers.gap();
    }
}

interface Deferred<T> {promise: Promise<T>, resolve(v: T): void, reject(e: unknown): void}

function deferred<T>(): Deferred<T> {
    let resolve!: (v: T) => void, reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return {promise, resolve, reject};
}

function connect(server: GGChannelServer) {
    const frames: {type: string, data: any}[] = [];
    let handlers: any;
    const closeCallbacks: Array<() => void> = [];
    const state = {buffered: 0, closed: false};
    const socket = {
        sendFrame: (frame: string) => {
            if (state.closed) return false;
            const msg = Message.parse(frame)!;
            frames.push({type: msg.path.split(".")[1], data: msg.data});
            return true;
        },
        bufferedAmount: () => state.buffered,
        close: () => { state.closed = true; closeCallbacks.forEach(cb => cb()); },
    };
    (server as any).onConnection({on: (h: any) => { handlers = h; }}, {[GG_WS_SOCKET]: socket, onClose: (cb: () => void) => closeCallbacks.push(cb)});
    return {
        frames,
        state,
        subscribe: (id: number, list = "a") => handlers.subscribe({id, channel: "items", params: {list}}),
        unsubscribe: (id: number) => handlers.unsubscribe({id}),
        resync: (id: number) => handlers.resync({id}),
        close: () => socket.close(),
        types: () => frames.map(f => f.type),
    };
}

/** Lets the server's microtask chains and its one-tick snapshot batching run. */
const tick = async () => {
    for (let i = 0; i < 3; i++) await new Promise(resolve => setTimeout(resolve, 0));
};
const subjectOf = (bus: TestBus) => [...bus.subs.keys()].find(k => !k.endsWith("~revoke")) as string;

function server(bus: TestBus, overrides: Partial<GGChannelServerConfig> = {}) {
    let state = 0;
    const snapshot = vi.fn(async () => Items.snapshotOf({ids: state}));
    const resolve = vi.fn(async (_channel: string, params: any) => ({key: Items.keyOf(params), tags: {user: "u1"}}));
    const s = new GGChannelServer({bus, resolve, snapshot, limits: {resyncSpreadMs: 0}, ...overrides});
    return {server: s, snapshot, resolve, setState: (v: number) => { state = v; }};
}

const added = (id: number) => Items.frame({list: "a"}).added({id});

describe("GGChannelServer", () => {

    test("a subscriber gets the snapshot, then events", async () => {
        const bus = new TestBus();
        const {server: s} = server(bus);
        const c = connect(s);
        expect(await c.subscribe(1)).toEqual({key: KEY});
        await tick();
        await s.publish([added(5)]);
        expect(c.frames).toEqual([
            {type: "s", data: {i: 1, k: KEY, d: {ids: 0}}},
            {type: "e", data: {t: "items", k: KEY, m: {e: "added", d: {id: 5}}}},
        ]);
    });

    test("events published while the snapshot is read come after it, none lost", async () => {
        const bus = new TestBus();
        const read = deferred<GGChannelSnapshot>();
        const {server: s} = server(bus, {snapshot: () => read.promise});
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        await s.publish([added(1), added(2)]);
        expect(c.frames).toEqual([]);
        read.resolve(Items.snapshotOf({ids: 1}));
        await tick();
        expect(c.frames.map(f => [f.type, f.data.m?.d?.id])).toEqual([["s", undefined], ["q", 1], ["q", 2]]);
    });

    test("the snapshot isn't read before the bus subscription is live", async () => {
        const bus = new TestBus();
        bus.autoLive = false;
        const {server: s, snapshot} = server(bus);
        [...bus.subs.entries()].find(([k]) => k.endsWith("~revoke"))?.[1].live.resolve();
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        expect(snapshot).not.toHaveBeenCalled();
        bus.subs.get(subjectOf(bus))!.live.resolve();
        await tick();
        await tick();
        expect(snapshot).toHaveBeenCalledTimes(1);
        expect(c.types()).toEqual(["s"]);
    });

    test("a gap during the read discards it and reads again once the bus is live", async () => {
        const bus = new TestBus();
        const reads: Deferred<GGChannelSnapshot>[] = [];
        const {server: s} = server(bus, {snapshot: () => { const d = deferred<GGChannelSnapshot>(); reads.push(d); return d.promise; }});
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        const subject = subjectOf(bus);
        bus.gap(subject);
        reads[0].resolve(Items.snapshotOf({ids: 1}));
        await tick();
        expect(reads).toHaveLength(1);
        bus.subs.get(subject)!.live.resolve();
        await new Promise(r => setTimeout(r, 300));
        expect(reads).toHaveLength(2);
        reads[1].resolve(Items.snapshotOf({ids: 2}));
        await tick();
        expect(c.frames).toEqual([{type: "s", data: {i: 1, k: KEY, a: 1, d: {ids: 2}}}]);
    });

    test("subscribers joining in the same tick share one snapshot read", async () => {
        const bus = new TestBus();
        const {server: s, snapshot} = server(bus);
        const a = connect(s), b = connect(s);
        await Promise.all([a.subscribe(1), b.subscribe(1)]);
        await tick();
        expect(snapshot).toHaveBeenCalledTimes(1);
        expect(a.types()).toEqual(["s"]);
        expect(b.types()).toEqual(["s"]);
    });

    test("two subscriptions of one connection to one key get each event once", async () => {
        const bus = new TestBus();
        const {server: s} = server(bus);
        const c = connect(s);
        await c.subscribe(1);
        await c.subscribe(2);
        await tick();
        await s.publish([added(1)]);
        expect(c.types()).toEqual(["s", "s", "e"]);
        c.unsubscribe(1);
        await s.publish([added(2)]);
        expect(c.types()).toEqual(["s", "s", "e", "e"]);
    });

    test("the last unsubscribe closes the bus subscription", async () => {
        const bus = new TestBus();
        const {server: s} = server(bus);
        const a = connect(s), b = connect(s);
        await a.subscribe(1);
        await b.subscribe(1);
        const sub = bus.subs.get(subjectOf(bus))!;
        a.unsubscribe(1);
        expect(sub.closed).toBe(false);
        b.close();
        expect(sub.closed).toBe(true);
    });

    test("an unknown channel or refused key creates no bus subscription", async () => {
        const bus = new TestBus();
        const {server: s} = server(bus, {resolve: async () => { throw new FORBIDDEN(); }});
        await expect(connect(s).subscribe(1)).rejects.toBeInstanceOf(FORBIDDEN);
        expect(subjectOf(bus)).toBeUndefined();
    });

    test("ids must increase", async () => {
        const {server: s} = server(new TestBus());
        const c = connect(s);
        await c.subscribe(2);
        await expect(c.subscribe(2)).rejects.toThrow();
        await expect(c.subscribe(1)).rejects.toThrow();
    });

    test("revoke ends only the subscriptions whose tags match", async () => {
        const bus = new TestBus();
        let user = "u1";
        const {server: s} = server(bus, {resolve: async (_c, params: any) => ({key: Items.keyOf(params), tags: {user}})});
        const a = connect(s);
        await a.subscribe(1);
        user = "u2";
        const b = connect(s);
        await b.subscribe(1);
        await tick();
        await s.publish([Items.frame({list: "a"}).revoke({user: "u1"})]);
        expect(a.frames.at(-1)).toMatchObject({type: "x", data: {i: 1, permanent: true, error: {type: "FORBIDDEN"}}});
        await s.publish([added(1)]);
        expect(a.types()).toEqual(["s", "x"]);
        expect(b.types()).toEqual(["s", "e"]);
    });

    test("a revoke that arrives while resolve runs makes the subscribe retry", async () => {
        const bus = new TestBus();
        const resolving = deferred<void>();
        const {server: s} = server(bus, {
            resolve: async (_c, params: any) => {
                await resolving.promise;
                return {key: Items.keyOf(params), tags: {user: "u1"}};
            },
        });
        const pending = connect(s).subscribe(1).catch((e: unknown) => e);
        await tick();
        await s.publish([Items.frame({list: "a"}).revoke({user: "u1"})]);
        resolving.resolve();
        expect(await pending).toBeInstanceOf(SERVER_ERROR);
        expect([...bus.subs.keys()].filter(k => !k.endsWith("~revoke"))).toEqual([]);
    });

    test("after revokes may have been lost, only a client resync, which re-runs resolve, makes a subscription live again", async () => {
        const bus = new TestBus();
        const {server: s, resolve} = server(bus);
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        bus.gap("gg-channels:v1:~revoke");
        bus.subs.get("gg-channels:v1:~revoke")?.live.resolve();
        expect(c.frames.at(-1)).toMatchObject({type: "x", data: {i: 1, permanent: false}});
        await s.publish([Items.frame({list: "a"}).resync(), added(1)]);
        await tick();
        expect(c.types()).toEqual(["s", "x"]);
        await c.resync(1);
        await tick();
        await s.publish([added(2)]);
        expect(c.types()).toEqual(["s", "x", "s", "e"]);
        expect(resolve).toHaveBeenCalledTimes(2);
    });

    test("the re-checks a revoke gap asks for don't count against the client's resync limit", async () => {
        const bus = new TestBus();
        const {server: s} = server(bus, {limits: {clientResyncsPerSecond: 1, resyncSpreadMs: 0}});
        const c = connect(s);
        await c.subscribe(1);
        await c.subscribe(2, "b");
        await tick();
        bus.gap("gg-channels:v1:~revoke");
        bus.subs.get("gg-channels:v1:~revoke")?.live.resolve();
        await c.resync(1);
        await c.resync(2);
        await tick();
        expect(c.frames.filter(f => f.type === "s").map(f => f.data.i)).toEqual([1, 2, 1, 2]);
    });

    test("one sync runs at a time: a resync asked for meanwhile makes it read again", async () => {
        const bus = new TestBus();
        const reads: Deferred<GGChannelSnapshot>[] = [];
        const {server: s} = server(bus, {
            snapshot: () => {
                reads.push(deferred<GGChannelSnapshot>());
                return reads[reads.length - 1].promise;
            },
        });
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        await c.resync(1);
        await s.publish([added(1)]);
        reads[0].resolve(Items.snapshotOf({ids: 0}));
        await tick();
        await s.publish([added(2)]);
        await vi.waitFor(() => expect(reads).toHaveLength(2));
        reads[1].resolve(Items.snapshotOf({ids: 1}));
        await tick();
        // The second read started after both events, so they are in it.
        expect(c.frames).toEqual([{type: "s", data: {i: 1, k: KEY, d: {ids: 1}}}]);
    });

    test("an event the connection already got for another of its subscriptions is queued marked as such", async () => {
        const bus = new TestBus();
        let gate: Deferred<void> | undefined;
        const {server: s} = server(bus, {
            snapshot: async () => {
                await gate?.promise;
                return Items.snapshotOf({ids: 0});
            },
        });
        const c = connect(s);
        await c.subscribe(1);
        await c.subscribe(2);
        await tick();
        gate = deferred<void>();
        const resyncing = c.resync(2);
        await tick();
        await s.publish([added(7)]);
        gate.resolve();
        await resyncing;
        expect(c.frames.slice(2)).toEqual([
            {type: "e", data: {t: "items", k: KEY, m: {e: "added", d: {id: 7}}}},
            {type: "s", data: {i: 2, k: KEY, d: {ids: 0}}},
            {type: "q", data: {i: 2, r: 1, m: {e: "added", d: {id: 7}}}},
        ]);
    });

    test("limits from a setting are read on first use and followed live; a value that doesn't fit is ignored", async () => {
        const bus = new TestBus();
        let value: GGChannelServerLimits = {maxSubscriptionsPerConnection: 1, resyncSpreadMs: 0};
        const listeners: Array<(value: GGChannelServerLimits) => void> = [];
        const get = vi.fn(() => value);
        const {server: s} = server(bus, {limits: {get, watch: listener => { listeners.push(listener); return () => undefined; }}});
        expect(get).not.toHaveBeenCalled();
        const c = connect(s);
        await c.subscribe(1, "a");
        await expect(c.subscribe(2, "b")).rejects.toBeInstanceOf(SERVER_ERROR);
        value = {maxSubscriptionsPerConnection: 2, resyncSpreadMs: 0};
        listeners.forEach(listener => listener(value));
        await expect(c.subscribe(3, "b")).resolves.toBeDefined();
        listeners.forEach(listener => listener({maxSubscriptionsPerConnection: 3, maxQueuedBytes: 8 * 1024 * 1024}));
        await expect(c.subscribe(4, "c")).rejects.toBeInstanceOf(SERVER_ERROR);
        expect(get).toHaveBeenCalledTimes(1);
        expect(listeners).toHaveLength(1);
    });

    test("limits that don't fit are refused by the schema", () => {
        expect(() => server(new TestBus(), {limits: {maxQueuedBytes: 8 * 1024 * 1024}})).toThrow(/highWaterBytes/);
        expect(IsGGChannelServerLimits.safeParse({maxQueuedBytes: 8 * 1024 * 1024}).success).toBe(false);
        expect(IsGGChannelServerLimits.safeParse({hookConcurrency: 0}).success).toBe(false);
        expect(IsGGChannelServerLimits.safeParse({hookConcurrency: 4}).success).toBe(true);
    });

    test("a snapshot read refused as busy doesn't stick to the key", async () => {
        const bus = new TestBus();
        const {server: s} = server(bus, {limits: {hookConcurrency: 1, hookQueueSize: 0, resyncSpreadMs: 0}});
        const blocker = deferred<void>();
        const c = connect(s);
        await c.subscribe(1);
        // The read starts a tick later; take the only hook slot before it does, so it is refused as busy.
        void (s as any).hooks.run("block", () => blocker.promise);
        await tick();
        await tick();
        expect(c.frames.at(-1)).toMatchObject({type: "x", data: {permanent: false}});
        blocker.resolve();
        await tick();
        await c.resync(1);
        await tick();
        await tick();
        expect(c.frames.at(-1)).toMatchObject({type: "s"});
    });

    test("a client resync re-runs resolve, so removed access ends the subscription", async () => {
        const bus = new TestBus();
        let allowed = true;
        const {server: s} = server(bus, {
            resolve: async (_c, params: any) => {
                if (!allowed) throw new FORBIDDEN();
                return Items.keyOf(params);
            },
        });
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        allowed = false;
        await c.resync(1);
        expect(c.frames.at(-1)).toMatchObject({type: "x", data: {i: 1, permanent: true}});
        expect(bus.subs.get(subjectOf(bus))!.closed).toBe(true);
    });

    test("a publisher's resync sends every subscriber a fresh snapshot", async () => {
        const bus = new TestBus();
        const {server: s, setState} = server(bus);
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        setState(9);
        await s.publish([Items.frame({list: "a"}).resync()]);
        await tick();
        expect(c.frames.at(-1)).toEqual({type: "s", data: {i: 1, k: KEY, a: 1, d: {ids: 9}}});
    });

    test("a gap resyncs live subscribers once the bus is live again", async () => {
        const bus = new TestBus();
        const {server: s, setState} = server(bus);
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        const subject = subjectOf(bus);
        setState(4);
        bus.gap(subject);
        await tick();
        expect(c.types()).toEqual(["s"]);
        bus.subs.get(subject)!.live.resolve();
        // Under load the gap can land during the first sync, which then retries with backoff.
        await vi.waitFor(() => expect(c.frames.at(-1)).toEqual({
            type: "s",
            data: {
                i: 1,
                k: KEY,
                a: 1,
                d: {ids: 4},
            },
        }), {timeout: 5_000});
    });

    test("a slow connection stops getting events and resyncs once it drains", async () => {
        const bus = new TestBus();
        const {server: s, setState} = server(bus);
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        c.state.buffered = 5 * 1024 * 1024;
        await s.publish([added(1)]);
        await s.publish([added(2)]);
        expect(c.types()).toEqual(["s", "e"]);
        setState(2);
        c.state.buffered = 0;
        await new Promise(r => setTimeout(r, 300));
        expect(c.frames.at(-1)).toEqual({type: "s", data: {i: 1, k: KEY, a: 1, d: {ids: 2}}});
    });

    test("a queue past its byte limit discards the read and syncs again", async () => {
        const bus = new TestBus();
        const reads: Deferred<GGChannelSnapshot>[] = [];
        const {server: s} = server(bus, {
            snapshot: () => { const d = deferred<GGChannelSnapshot>(); reads.push(d); return d.promise; },
            limits: {maxQueuedBytes: 40, resyncSpreadMs: 0},
        });
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        await s.publish([added(1), added(2), added(3)]);
        reads[0].resolve(Items.snapshotOf({ids: 1}));
        await new Promise(r => setTimeout(r, 300));
        expect(reads).toHaveLength(2);
        reads[1].resolve(Items.snapshotOf({ids: 3}));
        await tick();
        expect(c.frames).toEqual([{type: "s", data: {i: 1, k: KEY, a: 1, d: {ids: 3}}}]);
    });

    test("publish stops at the first failure and says how many were accepted", async () => {
        const bus = new TestBus();
        bus.failPublishAt = 1;
        const {server: s} = server(bus);
        const error = await s.publish([added(1), added(2), added(3)]).catch(e => e);
        expect(error).toBeInstanceOf(SERVER_ERROR);
        expect(error.context.displayMessage).toContain("after 1 of 3");
        expect(error.getDebugContext().debugData).toMatchObject({accepted: 1});
    });

    test("watch: the first subscriber of a key starts it, the last to leave stops it, and a throwing hook breaks nothing", async () => {
        const bus = new TestBus();
        const calls: string[] = [];
        const {server: s} = server(bus, {
            watch: (_channel, key) => {
                calls.push("watch " + key);
                if (key === Items.keyOf({list: "boom"})) throw new Error("producer failed");
                return () => calls.push("unwatch " + key);
            },
        });
        const a = connect(s), b = connect(s);
        await a.subscribe(1);
        await b.subscribe(1);
        await a.subscribe(2, "boom");
        await tick();
        expect(calls).toEqual(["watch " + KEY, "watch " + Items.keyOf({list: "boom"})]);
        expect(a.types()).toEqual(["s", "s"]);
        a.unsubscribe(1);
        expect(calls).toHaveLength(2);
        b.close();
        a.close();
        expect(calls).toEqual(["watch " + KEY, "watch " + Items.keyOf({list: "boom"}), "unwatch " + KEY]);
    });

    test("a closed connection leaves nothing behind", async () => {
        const bus = new TestBus();
        const read = deferred<GGChannelSnapshot>();
        const {server: s} = server(bus, {snapshot: () => read.promise});
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        c.close();
        read.resolve(Items.snapshotOf({ids: 1}));
        await tick();
        expect(c.frames).toEqual([]);
        expect(bus.subs.get(subjectOf(bus))!.closed).toBe(true);
    });
});

describe("GGChannelServer.handle", () => {

    const handled = () => Items.handle({resolve: (params: {list: string}) => ({key: params}), snapshot: () => ({ids: 1})});

    test("a channel handled after construction is CHANNEL_INCOMPATIBLE until then, then served", async () => {
        const s = new GGChannelServer({bus: new TestBus(), principal: () => undefined});
        await expect(connect(s).subscribe(1)).rejects.toBeInstanceOf(CHANNEL_INCOMPATIBLE);
        s.handle(handled());
        const c = connect(s);
        expect(await c.subscribe(1)).toEqual({key: KEY});
        await tick();
        expect(c.frames).toEqual([{type: "s", data: {i: 1, k: KEY, d: {ids: 1}}}]);
    });

    test("a channel handled twice throws, as at construction, and none of the call's handlers is added", async () => {
        const s = new GGChannelServer({bus: new TestBus(), principal: () => undefined});
        expect(() => s.handle(handled(), handled())).toThrow(/handled twice/);
        await expect(connect(s).subscribe(1)).rejects.toBeInstanceOf(CHANNEL_INCOMPATIBLE);
        s.handle(handled());
        expect(() => s.handle(handled())).toThrow(/handled twice/);
    });

    test("a channel with raised caps: its queue holds its events, and a full send buffer below its snapshot's room neither delays the sync nor marks it slow", async () => {
        const Big = new GGChannel("items", {
            events: Items.events,
            key: Items.key,
            snapshot: Items.snapshot,
            limits: {maxMessageChars: 2048, maxSnapshotChars: 8 * 1024 * 1024},
        });
        const reads: Deferred<{ids: number}>[] = [];
        const s = new GGChannelServer({
            bus: new TestBus(),
            principal: () => undefined,
            limits: {maxQueuedBytes: 40, resyncSpreadMs: 0},
            channels: [Big.handle({
                resolve: (params: {list: string}) => ({key: params}),
                snapshot: () => { const d = deferred<{ids: number}>(); reads.push(d); return d.promise; },
            })],
        });
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        await s.publish([Big.frame({list: "a"}).added({id: 1}), Big.frame({list: "a"}).added({id: 2})]);
        c.state.buffered = 6 * 1024 * 1024;
        reads[0].resolve({ids: 2});
        await tick();
        expect(reads).toHaveLength(1);
        expect(c.types()).toEqual(["s", "q", "q"]);

        await s.publish([Big.frame({list: "a"}).added({id: 3})]);
        expect(c.types()).toEqual(["s", "q", "q", "e"]);
        await s.publish([Big.frame({list: "a"}).added({id: 4})]);
        expect(c.types()).toEqual(["s", "q", "q", "e", "e"]);
    });

    test("a raised channel's queue holds an event at its cap, with the envelope a queued event adds", async () => {
        const Padded = new GGChannel("items", {
            events: new GGContractClass("PaddedEvents", {added: {input: IsObject({id: IsNumber, pad: IsString})}}),
            key: Items.key,
            snapshot: Items.snapshot,
            limits: {maxMessageChars: 2048},
        });
        const reads: Deferred<{ids: number}>[] = [];
        const s = new GGChannelServer({
            bus: new TestBus(),
            principal: () => undefined,
            limits: {maxQueuedBytes: 40, resyncSpreadMs: 0},
            channels: [Padded.handle({
                resolve: (params: {list: string}) => ({key: params}),
                snapshot: () => { const d = deferred<{ids: number}>(); reads.push(d); return d.promise; },
            })],
        });
        const c = connect(s);
        await c.subscribe(1);
        await tick();
        const pad = "x".repeat(2048 - JSON.stringify({e: "added", d: {id: 1, pad: ""}}).length);
        const full = Padded.frame({list: "a"}).added({id: 1, pad});
        expect(full.m?.length).toBe(2048);
        await s.publish([full]);
        reads[0].resolve({ids: 1});
        await tick();
        expect(reads).toHaveLength(1);
        expect(c.types()).toEqual(["s", "q"]);
    });

    test("a server with remote hooks refuses handlers", () => {
        expect(() => server(new TestBus()).server.handle(handled())).toThrow(/remote hooks/);
    });
});
