import {sleep} from "@grest-ts/common";
import {GGContractClass, IsArray, IsNumber, IsObject, IsString, NOT_AUTHORIZED} from "@grest-ts/schema";
import {GGChannel} from "../channel/GGChannel";
import {CHANNEL_INCOMPATIBLE} from "../channel/frames";
import type {GGChannelSchema} from "../schema/GGChannelSchema";
import {GGChannelClient, type GGChannelClientConfig, type GGChannelConnectionState} from "./GGChannelClient";

const Items = new GGChannel("items", {
    events: new GGContractClass("ItemEvents", {added: {input: IsObject({id: IsNumber, title: IsString})}}),
    key: IsObject({list: IsString}),
    snapshot: IsObject({count: IsNumber}),
});
const KEY = Items.keyOf({list: "a"});
const added = (id: number, title: string, v?: number) => v === undefined ? {e: "added", d: {id, title}} : {e: "added", d: {id, title}, ver: {id, v}};

/** A socket client the test drives: it records what the channel client sends and delivers frames on demand. */
function fakeSocket(config: GGChannelClientConfig = {}) {
    const sent: {method: string, data: any}[] = [];
    let frames: Record<string, (frame: any) => Promise<void>> = {};
    let setup: ((tools: any) => void) | undefined;
    let disconnect: (reason: string) => void = () => undefined;
    let close: (reason: string, error?: Error) => void = () => undefined;
    const subscribeAnswers: Array<{success: true, data: {key: string}} | {success: false, type: string}> = [];
    const outgoing = {
        subscribe: (data: any) => {
            sent.push({method: "subscribe", data});
            const answer = subscribeAnswers.shift() ?? {success: true, data: {key: KEY}};
            return {asResult: () => Promise.resolve(answer)};
        },
        unsubscribe: async (data: any) => { sent.push({method: "unsubscribe", data}); },
        resync: async (data: any) => { sent.push({method: "resync", data}); },
        flush: async () => ({}),
    };
    const socket = {
        connect: async (s: (tools: any) => void) => {
            setup = s;
            s({incoming: {on: (h: any) => { frames = h; }}, outgoing});
        },
        onDisconnect: (cb: (reason: string) => void) => { disconnect = cb; },
        onClose: (cb: (reason: string, error?: Error) => void) => { close = cb; },
        forceReconnect: () => {
            disconnect("drop");
            setup?.({incoming: {on: (h: any) => { frames = h; }}, outgoing});
        },
        close: () => { closes++; close("manual"); },
    };
    let closes = 0;
    let sockets = 0;
    const schema = {ws: {createClient: () => { sockets++; return socket; }}} as unknown as GGChannelSchema;
    return {
        client: new GGChannelClient(schema, config),
        sent,
        subscribeAnswers,
        frame: (type: string, data: unknown) => frames[type](data),
        lastId: () => [...sent].reverse().find(s => s.method === "subscribe")?.data.id,
        giveUp: (error: Error) => close("retries-exhausted", error),
        drop: () => socket.forceReconnect(),
        sockets: () => sockets,
        closes: () => closes,
    };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("GGChannelClient", () => {

    test("listeners of one channel + params share one subscription; the last close unsubscribes", async () => {
        const f = fakeSocket();
        const a = f.client.subscribe(Items, {list: "a"}, {});
        const b = f.client.subscribe(Items, {list: "a"}, {});
        await flush();
        expect(f.sent.filter(s => s.method === "subscribe")).toHaveLength(1);
        a.close();
        await flush();
        expect(f.sent.some(s => s.method === "unsubscribe")).toBe(false);
        b.close();
        await flush();
        expect(f.sent.at(-1)).toEqual({method: "unsubscribe", data: {id: f.lastId()}});
    });

    test("params are matched whatever their field order", async () => {
        const Pairs = new GGChannel("pairs", {events: new GGContractClass("PairEvents", {}), key: IsObject({a: IsNumber, b: IsNumber})});
        const f = fakeSocket();
        f.client.subscribe(Pairs, {a: 1, b: 2}, {});
        f.client.subscribe(Pairs, {b: 2, a: 1}, {});
        await flush();
        expect(f.sent.filter(s => s.method === "subscribe")).toHaveLength(1);
    });

    test("a listener that comes right back (a remount) reuses the subscription", async () => {
        const f = fakeSocket();
        f.client.subscribe(Items, {list: "a"}, {}).close();
        f.client.subscribe(Items, {list: "a"}, {});
        await flush();
        expect(f.sent.map(s => s.method)).toEqual(["subscribe"]);
    });

    test("events come after the snapshot; a later listener gets its own snapshot while the first keeps its events", async () => {
        const f = fakeSocket();
        const first: unknown[] = [];
        const second: unknown[] = [];
        f.client.subscribe(Items, {list: "a"}, {snapshot: s => first.push(s), added: e => first.push(e.title)});
        await flush();
        await f.frame("e", {t: "items", k: KEY, m: added(1, "early")});
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        await f.frame("e", {t: "items", k: KEY, m: added(2, "two")});
        f.client.subscribe(Items, {list: "a"}, {snapshot: s => second.push(s), added: e => second.push(e.title)});
        expect(f.sent.at(-1)).toEqual({method: "resync", data: {id: f.lastId()}});
        await f.frame("e", {t: "items", k: KEY, m: added(3, "three")});
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 3}});
        await f.frame("q", {i: f.lastId(), m: added(4, "four")});
        expect(first).toEqual([{count: 0}, "two", "three", "four"]);
        expect(second).toEqual([{count: 3}, "four"]);
    });

    test("a snapshot the server sent on its own replaces every listener's state", async () => {
        const f = fakeSocket();
        const seen: unknown[] = [];
        f.client.subscribe(Items, {list: "a"}, {snapshot: s => seen.push(s)});
        await flush();
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 1}});
        await f.frame("s", {i: f.lastId(), k: KEY, a: 1, d: {count: 2}});
        expect(seen).toEqual([{count: 1}, {count: 2}]);
    });

    test("versions are per entity, and a new listener's snapshot doesn't reset them for the others", async () => {
        const f = fakeSocket();
        const seen: string[] = [];
        f.client.subscribe(Items, {list: "a"}, {added: e => seen.push(e.title)});
        await flush();
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        await f.frame("e", {t: "items", k: KEY, m: added(1, "1v3", 3)});
        await f.frame("e", {t: "items", k: KEY, m: added(1, "1v2", 2)});
        await f.frame("e", {t: "items", k: KEY, m: added(2, "2v1", 1)});
        f.client.subscribe(Items, {list: "a"}, {});
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 2}});
        await f.frame("q", {i: f.lastId(), m: added(1, "1v2-late", 2)});
        expect(seen).toEqual(["1v3", "2v1"]);
    });

    test("a reconnect resubscribes with a new id and holds events until the new snapshot", async () => {
        const f = fakeSocket();
        const seen: unknown[] = [];
        const sub = f.client.subscribe(Items, {list: "a"}, {snapshot: s => seen.push(s), added: e => seen.push(e.title)});
        await flush();
        const firstId = f.lastId();
        await f.frame("s", {i: firstId, k: KEY, d: {count: 0}});
        f.drop();
        expect(sub.state).toBe("stale");
        await flush();
        expect(f.lastId()).toBeGreaterThan(firstId);
        await f.frame("e", {t: "items", k: KEY, m: added(1, "before snapshot")});
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 1}});
        expect(sub.state).toBe("live");
        expect(seen).toEqual([{count: 0}, {count: 1}]);
    });

    test("a retried subscribe unsubscribes the id it replaces", async () => {
        vi.useFakeTimers();
        try {
            const f = fakeSocket();
            f.subscribeAnswers.push({success: false, type: "SERVER_ERROR"});
            f.client.subscribe(Items, {list: "a"}, {});
            await vi.advanceTimersByTimeAsync(0);
            const firstId = f.lastId();
            await vi.advanceTimersByTimeAsync(1_000);
            expect(f.sent.map(s => s.method)).toEqual(["subscribe", "unsubscribe", "subscribe"]);
            expect(f.sent[1].data).toEqual({id: firstId});
        } finally {
            vi.useRealTimers();
        }
    });

    test("after a transient failure the next snapshot replaces every listener's state", async () => {
        const f = fakeSocket();
        const first: unknown[] = [];
        const second: unknown[] = [];
        f.client.subscribe(Items, {list: "a"}, {snapshot: s => first.push(s)});
        await flush();
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        f.client.subscribe(Items, {list: "a"}, {snapshot: s => second.push(s)});
        await f.frame("x", {i: f.lastId(), error: {type: "SERVER_ERROR"}, permanent: false});
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 5}});
        expect(first).toEqual([{count: 0}, {count: 5}]);
        expect(second).toEqual([{count: 5}]);
    });

    test("a permanent refusal ends the subscription with onError", async () => {
        const f = fakeSocket();
        f.subscribeAnswers.push({success: false, type: "NOT_FOUND"});
        const onError = vi.fn();
        const sub = f.client.subscribe(Items, {list: "a"}, {}, {onError});
        await flush();
        expect(onError).toHaveBeenCalledWith(expect.objectContaining({type: "NOT_FOUND"}));
        expect(sub.state).toBe("closed");
    });

    test("a failure frame keeps CHANNEL_INCOMPATIBLE's type and ends the subscription", async () => {
        const f = fakeSocket();
        const onError = vi.fn();
        const sub = f.client.subscribe(Items, {list: "a"}, {}, {onError});
        await flush();
        await f.frame("x", {i: f.lastId(), error: {type: "CHANNEL_INCOMPATIBLE", success: false}, permanent: true});
        expect(onError.mock.calls[0][0]).toBeInstanceOf(CHANNEL_INCOMPATIBLE);
        expect(sub.state).toBe("closed");
    });

    test("onSubscriptionEnded hears each ended subscription once, before its listeners", async () => {
        const order: string[] = [];
        const f = fakeSocket({onSubscriptionEnded: (channel, error) => order.push(`client ${channel.name} ${error.type}`)});
        f.subscribeAnswers.push({success: false, type: "NOT_FOUND"});
        f.client.subscribe(Items, {list: "a"}, {}, {onError: () => order.push("first")});
        f.client.subscribe(Items, {list: "a"}, {}, {onError: () => order.push("second")});
        await flush();
        expect(order).toEqual(["client items NOT_FOUND", "first", "second"]);
    });

    test("a throwing onSubscriptionEnded doesn't keep the listeners from hearing the end", async () => {
        const f = fakeSocket({onSubscriptionEnded: () => { throw new Error("hook failed"); }});
        const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
        f.subscribeAnswers.push({success: false, type: "NOT_FOUND"});
        const onError = vi.fn();
        f.client.subscribe(Items, {list: "a"}, {}, {onError});
        await flush();
        expect(onError).toHaveBeenCalledOnce();
        errorLog.mockRestore();
    });

    test("when the socket gives up for good every subscription ends with onError", async () => {
        const f = fakeSocket();
        const onError = vi.fn();
        f.client.subscribe(Items, {list: "a"}, {}, {onError});
        await flush();
        f.giveUp(new Error("refused"));
        expect(onError).toHaveBeenCalledWith(expect.objectContaining({type: "SERVER_ERROR"}));
    });

    test("a snapshot's versions drop a late older event", async () => {
        const Rows = new GGChannel("rows", {
            events: new GGContractClass("RowEvents", {set: {input: IsObject({id: IsNumber, v: IsNumber})}}),
            snapshot: IsObject({rows: IsArray(IsObject({id: IsNumber, v: IsNumber}))}),
            snapshotVersions: ({rows}) => rows.map(r => ({id: r.id, v: r.v})),
        });
        const f = fakeSocket();
        const seen: number[] = [];
        f.client.subscribe(Rows, {set: r => seen.push(r.v)});
        await flush();
        await f.frame("s", {i: f.lastId(), k: "", d: {rows: [{id: 1, v: 6}]}});
        const set = (v: number) => ({e: "set", d: {id: 1, v}, ver: {id: 1, v}});
        await f.frame("e", {t: "rows", k: "", m: set(5)});
        await f.frame("e", {t: "rows", k: "", m: set(7)});
        expect(seen).toEqual([7]);
    });

    test("a queued event the connection already got goes only to the listeners the snapshot set", async () => {
        const f = fakeSocket();
        const first: string[] = [];
        const second: string[] = [];
        f.client.subscribe(Items, {list: "a"}, {added: e => first.push(e.title)});
        await flush();
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        f.client.subscribe(Items, {list: "a"}, {added: e => second.push(e.title)});
        await f.frame("e", {t: "items", k: KEY, m: added(1, "one")});
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        await f.frame("q", {i: f.lastId(), r: 1, m: added(1, "one")});
        await f.frame("q", {i: f.lastId(), m: added(2, "two")});
        expect(first).toEqual(["one", "two"]);
        expect(second).toEqual(["one", "two"]);
    });

    test("after the socket gave up, its error reaches onError and a new subscribe opens a new socket", async () => {
        const f = fakeSocket();
        const onError = vi.fn();
        f.client.subscribe(Items, {list: "a"}, {}, {onError});
        await flush();
        f.giveUp(new NOT_AUTHORIZED());
        expect(onError).toHaveBeenCalledWith(expect.any(NOT_AUTHORIZED));
        const sub = f.client.subscribe(Items, {list: "a"}, {});
        await flush();
        expect(f.sockets()).toBe(2);
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        expect(sub.state).toBe("live");
    });

    test("an event this page doesn't know is ignored without a resync", async () => {
        const f = fakeSocket();
        f.client.subscribe(Items, {list: "a"}, {});
        await flush();
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        await f.frame("e", {t: "items", k: KEY, m: {e: "renamed", d: {}}});
        expect(f.sent.map(s => s.method)).toEqual(["subscribe"]);
    });

    test("an extension's listeners share the channel's subscription and get only their own events", async () => {
        const Notes = Items.extend("notes", {events: new GGContractClass("NoteEvents", {noted: {input: IsObject({text: IsString})}})});
        const f = fakeSocket();
        const items: unknown[] = [];
        const notes: unknown[] = [];
        f.client.subscribe(Items, {list: "a"}, {snapshot: s => items.push(s), added: e => items.push(e.title)});
        f.client.subscribe(Notes, {list: "a"}, {snapshot: s => notes.push(s ?? "synced"), noted: e => notes.push(e.text)});
        await flush();
        expect(f.sent.filter(s => s.method === "subscribe")).toHaveLength(1);
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        await f.frame("e", {t: "items", k: KEY, m: added(1, "one")});
        await f.frame("e", {t: "items", k: KEY, m: {e: "notes:noted", d: {text: "hi"}}});
        expect(items).toEqual([{count: 0}, "one"]);
        expect(notes).toEqual(["synced", "hi"]);
    });

    test("a listener without snapshot data joining a live subscription is synced locally, with no resync", async () => {
        const Notes = Items.extend("notes", {events: new GGContractClass("NoteEvents", {noted: {input: IsObject({text: IsString})}})});
        const f = fakeSocket();
        f.client.subscribe(Items, {list: "a"}, {});
        await flush();
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        const notes: unknown[] = [];
        const sub = f.client.subscribe(Notes, {list: "a"}, {snapshot: s => notes.push(s ?? "synced"), noted: e => notes.push(e.text)});
        expect(notes).toEqual([]);
        await flush();
        expect(sub.state).toBe("live");
        await f.frame("e", {t: "items", k: KEY, m: {e: "notes:noted", d: {text: "hi"}}});
        expect(notes).toEqual(["synced", "hi"]);
        expect(f.sent.map(s => s.method)).toEqual(["subscribe"]);

        // A listener that needs snapshot data still asks for its own.
        f.client.subscribe(Items, {list: "a"}, {});
        expect(f.sent.at(-1)).toEqual({method: "resync", data: {id: f.lastId()}});
    });

    test("resync() asks for a fresh snapshot; resyncEveryMs does so on a timer", async () => {
        vi.useFakeTimers();
        try {
            const f = fakeSocket();
            const sub = f.client.subscribe(Items, {list: "a"}, {}, {resyncEveryMs: 60_000});
            await vi.advanceTimersByTimeAsync(0);
            await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
            sub.resync();
            expect(f.sent.at(-1)).toEqual({method: "resync", data: {id: f.lastId()}});
            await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
            await vi.advanceTimersByTimeAsync(66_000);
            expect(f.sent.filter(s => s.method === "resync")).toHaveLength(2);
            sub.close();
            await vi.advanceTimersByTimeAsync(200_000);
            expect(f.sent.filter(s => s.method === "resync")).toHaveLength(2);
        } finally {
            vi.useRealTimers();
        }
    });

    test("an event that fails validation is dropped and asks for a resync", async () => {
        const f = fakeSocket();
        const seen: unknown[] = [];
        f.client.subscribe(Items, {list: "a"}, {added: e => seen.push(e)});
        await flush();
        await f.frame("s", {i: f.lastId(), k: KEY, d: {count: 0}});
        await f.frame("e", {t: "items", k: KEY, m: {e: "added", d: {id: "x"}}});
        expect(seen).toEqual([]);
        expect(f.sent.at(-1)).toEqual({method: "resync", data: {id: f.lastId()}});
    });

    test("a channel without params is subscribed with handlers only", async () => {
        const Global = new GGChannel("global", {events: new GGContractClass("GlobalEvents", {changed: {}})});
        const f = fakeSocket();
        let changes = 0;
        f.client.subscribe(Global, {changed: () => changes++});
        await flush();
        await f.frame("s", {i: f.lastId(), k: ""});
        await f.frame("e", {t: "global", k: "", m: {e: "changed"}});
        expect(changes).toBe(1);
    });

    describe("closeWhenIdleMs", () => {

        test("the socket closes once no subscription was open for that long, and the next subscribe reopens it", async () => {
            const f = fakeSocket({closeWhenIdleMs: 20});
            const states: GGChannelConnectionState[] = [];
            f.client.onConnection(state => states.push(state));
            const sub = f.client.subscribe(Items, {list: "a"}, {});
            await flush();
            sub.close();
            await vi.waitFor(() => expect(f.closes()).toBe(1));
            expect(states).toEqual(["connected", "idle"]);
            expect(sub.state).toBe("closed");

            const next = f.client.subscribe(Items, {list: "a"}, {});
            await flush();
            expect(f.sockets()).toBe(2);
            expect(next.state).toBe("subscribing");
            expect(states).toEqual(["connected", "idle", "connected"]);
        });

        test("a subscribe within the window keeps the socket", async () => {
            const f = fakeSocket({closeWhenIdleMs: 20});
            f.client.subscribe(Items, {list: "a"}, {}).close();
            await flush();
            f.client.subscribe(Items, {list: "b"}, {});
            await sleep(40);
            expect(f.closes()).toBe(0);
            expect(f.sockets()).toBe(1);
        });
    });
});
