import {randomUUID} from "node:crypto";
import net from "node:net";
import {Redis} from "iovalkey";
import {GGContractClass, IsNumber, IsObject, IsString} from "@grest-ts/schema";
import {GG_WS_SOCKET, Message} from "@grest-ts/websocket/internal";
import {GGChannel, GGChannelServer, type GGChannelBusHandlers, type GGChannelBusMessage} from "@grest-ts/channels";
import {GGChannelRedisBus, type GGChannelRedisBusConfig} from "./GGChannelRedisBus";

const REDIS_URL = process.env.GG_TEST_REDIS_URL ?? "redis://localhost:6379";
const CLOSED_PORT_URL = "redis://127.0.0.1:1";

let admin: Redis;
const buses: GGChannelRedisBus[] = [];

beforeAll(async () => {
    admin = new Redis(REDIS_URL, {lazyConnect: true, retryStrategy: () => null, connectTimeout: 2000});
    admin.on("error", () => undefined); // connect() rejects with the same error, reported below
    try {
        await admin.connect();
    } catch (error) {
        throw new Error(`These tests need Redis/Valkey at ${REDIS_URL} (set GG_TEST_REDIS_URL): ${String(error)}`);
    }
});

afterEach(async () => {
    await Promise.all(buses.splice(0).map(b => b.close()));
});

afterAll(() => admin.disconnect());

async function bus(config: Partial<GGChannelRedisBusConfig> = {}): Promise<GGChannelRedisBus> {
    const b = new GGChannelRedisBus({url: REDIS_URL, connectionName: `gg-test-${randomUUID()}`, ...config});
    buses.push(b);
    await b.start();
    return b;
}

/** Unique per test, so parallel runs on one Redis don't see each other. */
function subject(name = "s"): string {
    return `gg-test:channels-redis:${randomUUID()}:${name}`;
}

function recorder() {
    const messages: GGChannelBusMessage[] = [];
    const state = {gaps: 0};
    const handlers: GGChannelBusHandlers = {
        message: m => { messages.push(m); },
        gap: () => { state.gaps++; },
    };
    return {handlers, messages, state};
}

function subscriberOf(b: GGChannelRedisBus): Redis {
    return (b as any).connection.subscriber.redis;
}

async function numsub(name: string, sharded = false): Promise<number> {
    const [, n] = await admin.call("PUBSUB", sharded ? "SHARDNUMSUB" : "NUMSUB", name) as [string, number];
    return Number(n);
}

/** Kill the bus's subscriber connection on the server side, as a failover or a network cut would. */
async function killSubscriber(b: GGChannelRedisBus): Promise<void> {
    await killClient(subscriberOf(b));
}

async function killClient(client: Redis): Promise<void> {
    const name = `${client.options.connectionName}`;
    const list = await admin.client("LIST") as string;
    const id = list.split("\n").find(line => line.includes(` name=${name} `))?.match(/^id=(\d+)/)?.[1];
    if (id === undefined) throw new Error(`No Redis client named ${name}`);
    await admin.client("KILL", "ID", id);
}

/** A TCP proxy to Redis whose open links can go silent: still connected, nothing passes, like a half-dead link. */
async function silentableProxy() {
    const target = new URL(REDIS_URL);
    const links = new Set<{client: net.Socket, upstream: net.Socket, silent: boolean}>();
    const server = net.createServer(client => {
        const link = {client, upstream: net.connect(Number(target.port || 6379), target.hostname), silent: false};
        links.add(link);
        client.on("data", d => { if (!link.silent) link.upstream.write(d); });
        link.upstream.on("data", d => { if (!link.silent) client.write(d); });
        const end = () => { client.destroy(); link.upstream.destroy(); links.delete(link); };
        for (const s of [client, link.upstream]) {
            s.on("close", end);
            s.on("error", end);
        }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    return {
        url: `redis://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
        silence: () => { for (const link of links) link.silent = true; },
        close: async () => {
            for (const link of links) link.client.destroy();
            await new Promise<void>(resolve => server.close(() => resolve()));
        },
    };
}

describe("GGChannelRedisBus", () => {

    test("a publish on one instance reaches subscribers on both once live", async () => {
        const a = await bus(), b = await bus();
        const name = subject();
        const onA = recorder(), onB = recorder();
        const subA = a.subscribe(name, onA.handlers);
        const subB = b.subscribe(name, onB.handlers);
        await Promise.all([subA.whenLive(), subB.whenLive()]);

        await a.publish(name, {data: "hello", meta: {h: "1"}});

        await vi.waitFor(() => {
            expect(onA.messages).toEqual([{data: "hello", meta: {h: "1"}}]);
            expect(onB.messages).toEqual([{data: "hello", meta: {h: "1"}}]);
        });
        await a.publish(name, {data: "no meta"});
        await vi.waitFor(() => expect(onB.messages[1]).toEqual({data: "no meta"}));
    });

    test("a burst from one publisher arrives in order", async () => {
        const a = await bus(), b = await bus();
        const name = subject();
        const onB = recorder();
        await b.subscribe(name, onB.handlers).whenLive();

        const count = 500;
        await Promise.all(Array.from({length: count}, (_, i) => a.publish(name, {data: String(i)})));

        await vi.waitFor(() => expect(onB.messages).toHaveLength(count));
        expect(onB.messages.map(m => Number(m.data))).toEqual(Array.from({length: count}, (_, i) => i));
    });

    test("several handlers share one subscription; the last close unsubscribes", async () => {
        const a = await bus(), b = await bus();
        const name = subject();
        const first = recorder(), second = recorder();
        const sub1 = b.subscribe(name, first.handlers);
        const sub2 = b.subscribe(name, second.handlers);
        await Promise.all([sub1.whenLive(), sub2.whenLive()]);
        expect(await numsub(name)).toBe(1);

        sub1.close();
        await a.publish(name, {data: "1"});
        await vi.waitFor(() => expect(second.messages).toHaveLength(1));
        expect(first.messages).toEqual([]);

        sub2.close();
        await vi.waitFor(async () => expect(await numsub(name)).toBe(0));
        await a.publish(name, {data: "2"});
        await b.subscribe(subject("probe"), recorder().handlers).whenLive(); // a round trip on b's subscriber connection
        expect(second.messages).toHaveLength(1);
        await expect(sub2.whenLive()).rejects.toThrow("closed");
    });

    test("subscribing again right after the last close stays subscribed", async () => {
        const a = await bus(), b = await bus();
        const name = subject();
        await b.subscribe(name, recorder().handlers).whenLive();
        b.subscribe(name, recorder().handlers).close();
        const again = recorder();
        const sub = b.subscribe(name, again.handlers);
        await sub.whenLive();
        await a.publish(name, {data: "x"});
        await vi.waitFor(() => expect(again.messages).toEqual([{data: "x"}]));
    });

    test("a killed subscriber connection is a gap; after whenLive delivery resumes", async () => {
        const a = await bus(), b = await bus();
        const name = subject();
        const onB = recorder();
        const sub = b.subscribe(name, onB.handlers);
        await sub.whenLive();

        await killSubscriber(b);

        await vi.waitFor(() => expect(onB.state.gaps).toBe(1));
        await sub.whenLive();
        await a.publish(name, {data: "after"});
        await vi.waitFor(() => expect(onB.messages).toEqual([{data: "after"}]));
    });

    test("a killed publisher connection: publish settles, never hangs, and later publishes arrive", async () => {
        const a = await bus(), b = await bus();
        const name = subject();
        const onB = recorder();
        await b.subscribe(name, onB.handlers).whenLive();

        await killClient((a as any).connection.publisher);

        let timer: NodeJS.Timeout | undefined;
        const hung = new Promise<string>(resolve => { timer = setTimeout(() => resolve("hung"), 5000); });
        const outcome = await Promise.race([a.publish(name, {data: "x"}).then(() => "accepted", () => "rejected"), hung]);
        clearTimeout(timer);
        expect(outcome).not.toBe("hung");
        await vi.waitFor(async () => {
            await a.publish(name, {data: "after"});
            expect(onB.messages).toContainEqual({data: "after"});
        }, {timeout: 10_000, interval: 200});
    });

    test("a subscriber link that goes silent is noticed by the ping: gap, reconnect, live again", async () => {
        const proxy = await silentableProxy();
        try {
            const a = await bus();
            const b = await bus({url: proxy.url, pingIntervalMs: 100, pingTimeoutMs: 200});
            const name = subject();
            const onB = recorder();
            const sub = b.subscribe(name, onB.handlers);
            await sub.whenLive();

            proxy.silence();

            await vi.waitFor(() => expect(onB.state.gaps).toBe(1), {timeout: 3000});
            await sub.whenLive();
            await a.publish(name, {data: "after"});
            await vi.waitFor(() => expect(onB.messages).toEqual([{data: "after"}]));
        } finally {
            await Promise.all(buses.splice(0).map(b => b.close()));
            await proxy.close();
        }
    });

    test("pings don't disturb a healthy connection", async () => {
        const a = await bus();
        const b = await bus({pingIntervalMs: 20, pingTimeoutMs: 500});
        const name = subject();
        const onB = recorder();
        await b.subscribe(name, onB.handlers).whenLive();
        await new Promise(resolve => setTimeout(resolve, 300));
        await a.publish(name, {data: "x"});
        await vi.waitFor(() => expect(onB.messages).toEqual([{data: "x"}]));
        expect(onB.state.gaps).toBe(0);
    });

    test("whenLive rejects when Redis is unreachable", async () => {
        const b = await bus({url: CLOSED_PORT_URL, liveTimeoutMs: 300});
        const sub = b.subscribe(subject(), recorder().handlers);
        await expect(sub.whenLive()).rejects.toThrow("not confirmed within 300 ms");
    });

    test("publish rejects when the publisher can't reach Redis", async () => {
        const b = await bus({url: CLOSED_PORT_URL, liveTimeoutMs: 100});
        await expect(b.publish(subject(), {data: "x"})).rejects.toThrow();
    });

    test("a message that isn't a bus message is dropped, and later ones still arrive", async () => {
        const a = await bus(), b = await bus();
        const name = subject();
        const onB = recorder();
        await b.subscribe(name, onB.handlers).whenLive();

        await admin.publish(name, "not json");
        await admin.publish(name, JSON.stringify({d: 1}));
        await admin.publish(name, JSON.stringify({d: "x", m: {n: 1}}));
        await a.publish(name, {data: "good"});

        await vi.waitFor(() => expect(onB.messages).toEqual([{data: "good"}]));
    });

    test("a handler that throws doesn't stop the others", async () => {
        const a = await bus(), b = await bus();
        const name = subject();
        const ok = recorder();
        await b.subscribe(name, {message: () => { throw new Error("boom"); }, gap: () => undefined}).whenLive();
        await b.subscribe(name, ok.handlers).whenLive();
        await a.publish(name, {data: "x"});
        await vi.waitFor(() => expect(ok.messages).toEqual([{data: "x"}]));
    });

    test("subscriptions made before start go live once it connects", async () => {
        const b = new GGChannelRedisBus({url: REDIS_URL});
        buses.push(b);
        const name = subject();
        const onB = recorder();
        const sub = b.subscribe(name, onB.handlers);
        await b.start();
        await sub.whenLive();
        const a = await bus();
        await a.publish(name, {data: "x"});
        await vi.waitFor(() => expect(onB.messages).toEqual([{data: "x"}]));
    });

    test("more subjects than one SUBSCRIBE batch all go live", async () => {
        const a = await bus(), b = await bus();
        const names = Array.from({length: 2500}, (_, i) => subject(String(i)));
        const onB = recorder();
        const subs = names.map(n => b.subscribe(n, onB.handlers));
        await Promise.all(subs.map(s => s.whenLive()));
        await a.publish(names[2499], {data: "last"});
        await vi.waitFor(() => expect(onB.messages).toEqual([{data: "last"}]));
    });

    test("a bus started again after close still reports a killed subscriber as a gap", async () => {
        const b = await bus();
        await b.close();
        await b.start();
        const name = subject();
        const onB = recorder();
        const sub = b.subscribe(name, onB.handlers);
        await sub.whenLive();

        await killSubscriber(b);

        await vi.waitFor(() => expect(onB.state.gaps).toBe(1));
        await sub.whenLive();
    });

    test("a subject subscribed across close and start reports a gap and is subscribed again", async () => {
        const a = await bus(), b = await bus();
        const name = subject();
        const onB = recorder();
        const sub = b.subscribe(name, onB.handlers);
        await sub.whenLive();

        await b.close();
        expect(onB.state.gaps).toBe(1);
        await b.start();
        await sub.whenLive();
        expect(await numsub(name)).toBe(1);
        await a.publish(name, {data: "after"});
        await vi.waitFor(() => expect(onB.messages).toEqual([{data: "after"}]));
    });

    test("a subscribe Redis refuses (NOPERM) rejects whenLive with Redis's error, and goes live once allowed", async () => {
        const user = `gg-test-${randomUUID()}`;
        const allowed = subject("allowed");
        const denied = subject("denied");
        await admin.call("ACL", "SETUSER", user, "reset", "on", ">secret", "~*", "+@all", "resetchannels", `&${allowed}`);
        try {
            const url = new URL(REDIS_URL);
            url.username = user;
            url.password = "secret";
            const b = await bus({url: url.toString()});
            await b.subscribe(allowed, recorder().handlers).whenLive();
            const sub = b.subscribe(denied, recorder().handlers);
            await expect(sub.whenLive()).rejects.toThrow(/NOPERM/);
            await expect(sub.whenLive()).rejects.toThrow(/NOPERM/);

            await admin.call("ACL", "SETUSER", user, `&${denied}`);
            await vi.waitFor(() => sub.whenLive(), {timeout: 5000, interval: 200});
        } finally {
            await admin.call("ACL", "DELUSER", user);
        }
    });

    test("sharded mode (SPUBLISH/SSUBSCRIBE) delivers and resubscribes after a gap", async () => {
        const a = await bus({sharded: true}), b = await bus({sharded: true});
        const name = subject();
        const onB = recorder();
        const sub = b.subscribe(name, onB.handlers);
        await sub.whenLive();
        expect(await numsub(name, true)).toBe(1);

        await a.publish(name, {data: "1"});
        await vi.waitFor(() => expect(onB.messages).toEqual([{data: "1"}]));

        await killSubscriber(b);
        await vi.waitFor(() => expect(onB.state.gaps).toBe(1));
        await sub.whenLive();
        await a.publish(name, {data: "2"});
        await vi.waitFor(() => expect(onB.messages).toEqual([{data: "1"}, {data: "2"}]));
    });
});

describe("GGChannelServer on two GGChannelRedisBus instances", () => {

    const Items = new GGChannel("items", {
        events: new GGContractClass("ItemEvents", {added: {input: IsObject({id: IsNumber})}}),
        key: IsObject({list: IsString}),
        snapshot: IsObject({count: IsNumber}),
    });

    function server(b: GGChannelRedisBus, subjectPrefix: string) {
        return new GGChannelServer({
            bus: b,
            subjectPrefix,
            resolve: async (_channel, params) => ({key: Items.keyOf(params as {list: string})}),
            snapshot: async () => Items.snapshotOf({count: 0}),
            limits: {resyncSpreadMs: 0},
        });
    }

    /** A fake socket connection, driven the way GGChannelServer.test.ts does. */
    function connect(s: GGChannelServer) {
        const frames: {type: string, data: any}[] = [];
        let handlers: any;
        const socket = {
            sendFrame: (frame: string) => {
                const msg = Message.parse(frame);
                if (msg) frames.push({type: msg.path.split(".")[1], data: msg.data});
                return true;
            },
            bufferedAmount: () => 0,
            close: () => undefined,
        };
        (s as any).onConnection({on: (h: any) => { handlers = h; }}, {[GG_WS_SOCKET]: socket, onClose: () => undefined});
        return {
            frames,
            subscribe: (id: number, list: string) => handlers.subscribe({id, channel: "items", params: {list}}),
        };
    }

    test("an event published through one server reaches a subscriber of the other", async () => {
        const prefix = `gg-test:channels-redis:${randomUUID()}`;
        const one = server(await bus(), prefix);
        const two = server(await bus(), prefix);
        const c = connect(two);

        await c.subscribe(1, "a");
        await vi.waitFor(() => expect(c.frames.map(f => f.type)).toEqual(["s"]));

        await one.publish([Items.frame({list: "a"}).added({id: 5}), Items.frame({list: "a"}).added({id: 6})]);

        await vi.waitFor(() => expect(c.frames.map(f => [f.type, f.data.m?.d?.id])).toEqual([["s", undefined], ["e", 5], ["e", 6]]));
    });

    test("a revoke through one server ends the matching subscription on the other", async () => {
        const prefix = `gg-test:channels-redis:${randomUUID()}`;
        const one = server(await bus(), prefix);
        const two = server(await bus(), prefix);
        const c = connect(two);
        await c.subscribe(1, "a");
        await vi.waitFor(() => expect(c.frames.map(f => f.type)).toEqual(["s"]));

        // The revoke subject is subscribed when the server is made; nothing waits for it, so the test does.
        await vi.waitFor(async () => expect(await numsub(`${prefix}:v1:~revoke`)).toBe(2));
        await one.publish([Items.frame({list: "a"}).revoke()]);

        await vi.waitFor(() => expect(c.frames.map(f => f.type)).toEqual(["s", "x"]));
    });
});
