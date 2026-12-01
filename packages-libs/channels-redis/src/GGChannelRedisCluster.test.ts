import {randomUUID} from "node:crypto";
import calculateSlot from "cluster-key-slot";
import {Redis} from "iovalkey";
import type {GGChannelBusHandlers, GGChannelBusMessage} from "@grest-ts/channels";
import {GGChannelRedisBus} from "./GGChannelRedisBus";

// Opt-in: needs a cluster with three primaries, each with a replica. scripts/valkey-cluster.sh starts one (CI does):
// GG_TEST_REDIS_CLUSTER_URL=redis://127.0.0.1:7101
// The tests change the topology (move slots, fail over) and put it back after; don't point them at a shared cluster.
const CLUSTER_URL = process.env.GG_TEST_REDIS_CLUSTER_URL;
// describe.skipIf would lose the test names (the testkit's test wrapper needs a scope), so each test is skipped instead.
const clusterTest = CLUSTER_URL ? test : test.skip;

interface ClusterNode {
    id: string
    host: string
    port: number
    /** The primary's id, for a replica. */
    replicaOf: string | undefined
    slots: [number, number][]
}

describe("GGChannelRedisBus in a sharded cluster", () => {

    const url = CLUSTER_URL ?? "";
    const buses: GGChannelRedisBus[] = [];
    const connectionNames = new Map<GGChannelRedisBus, string>();

    afterEach(async () => {
        await Promise.all(buses.splice(0).map(b => b.close()));
        connectionNames.clear();
    });

    async function bus(): Promise<GGChannelRedisBus> {
        const connectionName = `gg-test-${randomUUID()}`;
        const b = new GGChannelRedisBus({url, cluster: true, connectionName});
        buses.push(b);
        connectionNames.set(b, connectionName);
        await b.start();
        return b;
    }

    function recorder() {
        const messages: GGChannelBusMessage[] = [];
        const state = {gaps: 0};
        const handlers: GGChannelBusHandlers = {message: m => { messages.push(m); }, gap: () => { state.gaps++; }};
        return {handlers, messages, state};
    }

    async function on<T>(node: {host: string, port: number}, fn: (redis: Redis) => Promise<T>): Promise<T> {
        const redis = new Redis({host: node.host, port: node.port});
        try {
            return await fn(redis);
        } finally {
            redis.disconnect();
        }
    }

    /** The cluster as the node at `url` sees it; failed nodes left out. */
    async function clusterNodes(): Promise<ClusterNode[]> {
        const seed = new URL(url);
        const raw = await on({host: seed.hostname, port: Number(seed.port || 6379)}, r => r.call("CLUSTER", "NODES") as Promise<string>);
        return raw.trim().split("\n").map(line => line.split(" ")).filter(f => !f[2].includes("fail")).map(f => {
            const [host, port] = f[1].split("@")[0].split(":");
            const slots = f.slice(8).filter(s => !s.startsWith("[")).map(s => {
                const [from, to] = s.split("-").map(Number);
                return [from, to ?? from] as [number, number];
            });
            return {id: f[0], host, port: Number(port), replicaOf: f[3] === "-" ? undefined : f[3], slots};
        });
    }

    async function primaries(): Promise<ClusterNode[]> {
        return (await clusterNodes()).filter(n => n.replicaOf === undefined);
    }

    async function ownerOf(slot: number): Promise<ClusterNode> {
        const owner = (await primaries()).find(n => n.slots.some(([from, to]) => slot >= from && slot <= to));
        if (!owner) throw new Error(`No primary owns slot ${slot}`);
        return owner;
    }

    /** The resharding dance for a slot without keys; returns once every primary agrees on the new owner. */
    async function moveSlot(slot: number, from: ClusterNode, to: ClusterNode): Promise<void> {
        await on(to, r => r.call("CLUSTER", "SETSLOT", slot, "IMPORTING", from.id));
        await on(from, r => r.call("CLUSTER", "SETSLOT", slot, "MIGRATING", to.id));
        await on(to, r => r.call("CLUSTER", "SETSLOT", slot, "NODE", to.id));
        await on(from, r => r.call("CLUSTER", "SETSLOT", slot, "NODE", to.id));
        await vi.waitFor(async () => {
            for (const node of await primaries()) {
                const raw = await on(node, r => r.call("CLUSTER", "SLOTS") as Promise<[number, number, [string, number, string]][]>);
                expect(raw.find(([a, b]) => slot >= a && slot <= b)?.[2][2]).toBe(to.id);
            }
        }, {timeout: 10_000, interval: 100});
    }

    /** CLUSTER FAILOVER on the replica of `slot`'s primary; returns once the roles swapped and the new replica is in sync. */
    async function failover(slot: number): Promise<void> {
        const primary = await ownerOf(slot);
        const replica = (await clusterNodes()).find(n => n.replicaOf === primary.id);
        if (!replica) throw new Error(`Primary ${primary.host}:${primary.port} has no replica`);
        await on(replica, r => r.call("CLUSTER", "FAILOVER"));
        await vi.waitFor(async () => {
            expect((await on(replica, r => r.call("ROLE") as Promise<unknown[]>))[0]).toBe("master");
            const role = await on(primary, r => r.call("ROLE") as Promise<unknown[]>);
            expect([role[0], role[3]]).toEqual(["slave", "connected"]);
            expect((await ownerOf(slot)).id).toBe(replica.id);
        }, {timeout: 15_000, interval: 100});
    }

    /** Kill, on every node, the connections the bus named `<connectionName>:<role>`. */
    async function killClients(b: GGChannelRedisBus, role: "sub" | "pub"): Promise<number> {
        const name = `${connectionNames.get(b)}:${role}`;
        let killed = 0;
        for (const node of await clusterNodes()) {
            await on(node, async r => {
                const list = await r.client("LIST") as string;
                for (const line of list.split("\n").filter(l => l.includes(` name=${name} `))) {
                    const id = line.match(/^id=(\d+)/)?.[1];
                    if (id !== undefined) killed += Number(await r.client("KILL", "ID", id));
                }
            });
        }
        return killed;
    }

    /** Publishes until one arrives: the bus is live again end to end. */
    async function expectFlow(publisher: GGChannelRedisBus, name: string, rec: ReturnType<typeof recorder>): Promise<void> {
        const data = randomUUID();
        await vi.waitFor(async () => {
            await publisher.publish(name, {data});
            expect(rec.messages.some(m => m.data === data)).toBe(true);
        }, {timeout: 10_000, interval: 200});
    }

    function subjectName(): string {
        return `gg-test:channels-redis:${randomUUID()}`;
    }

    clusterTest("subjects on every shard go live and receive, one subscriber connection per primary", async () => {
        const a = await bus(), b = await bus();
        const prefix = subjectName();
        const names = Array.from({length: 200}, (_, i) => `${prefix}:${i}`);
        const onB = recorder();
        await Promise.all(names.map(n => b.subscribe(n, onB.handlers).whenLive()));
        expect((b as any).shards.size).toBe((await primaries()).length);

        for (const n of names) await a.publish(n, {data: n});

        await vi.waitFor(() => expect(onB.messages).toHaveLength(names.length));
        expect(new Set(onB.messages.map(m => m.data))).toEqual(new Set(names));
    });

    clusterTest("closing subjects of several slots on one primary unsubscribes them all", async () => {
        const b = await bus();
        const [owner] = await primaries();
        const owns = (name: string) => owner.slots.some(([from, to]) => calculateSlot(name) >= from && calculateSlot(name) <= to);
        const names: string[] = [];
        while (names.length < 3) {
            const name = subjectName();
            if (owns(name) && !names.some(n => calculateSlot(n) === calculateSlot(name))) names.push(name);
        }
        const subscribers = () => on(owner, async r => {
            const reply = await r.call("PUBSUB", "SHARDNUMSUB", ...names) as unknown[];
            return reply.filter((_, i) => i % 2 === 1).map(Number);
        });
        const subs = names.map(n => b.subscribe(n, recorder().handlers));
        await Promise.all(subs.map(s => s.whenLive()));
        expect(await subscribers()).toEqual([1, 1, 1]);
        // Closed in one tick: one flush, so one SUNSUBSCRIBE would name all three slots.
        for (const sub of subs) sub.close();

        await vi.waitFor(async () => expect(await subscribers()).toEqual([0, 0, 0]));
    });

    describe("faults", () => {

        clusterTest("a subscriber connection the server kills is a gap; the bus resubscribes and messages flow", async () => {
            const a = await bus(), b = await bus();
            const name = subjectName();
            const onB = recorder();
            const sub = b.subscribe(name, onB.handlers);
            await sub.whenLive();
            await expectFlow(a, name, onB);

            expect(await killClients(b, "sub")).toBeGreaterThan(0);

            await vi.waitFor(() => expect(onB.state.gaps).toBe(1));
            await vi.waitFor(() => sub.whenLive(), {timeout: 10_000});
            await expectFlow(a, name, onB);
        });

        clusterTest("a slot that moves to another primary is a gap; the subject follows it and leaves the old node", async () => {
            const a = await bus(), b = await bus();
            const name = subjectName();
            const slot = calculateSlot(name);
            const onB = recorder();
            const sub = b.subscribe(name, onB.handlers);
            await sub.whenLive();

            const source = await ownerOf(slot);
            const target = (await primaries()).find(n => n.id !== source.id);
            if (!target) throw new Error("The cluster needs at least two primaries");
            await moveSlot(slot, source, target);
            try {
                await vi.waitFor(() => expect(onB.state.gaps).toBeGreaterThanOrEqual(1), {timeout: 10_000});
                await vi.waitFor(() => sub.whenLive(), {timeout: 10_000});
                await expectFlow(a, name, onB);
                const subscribers = async (node: ClusterNode) => Number((await on(node, r => r.call("PUBSUB", "SHARDNUMSUB", name) as Promise<unknown[]>))[1]);
                expect(await subscribers(source)).toBe(0);
                expect(await subscribers(target)).toBe(1);
            } finally {
                await moveSlot(slot, target, source);
            }
        }, 40_000);

        clusterTest("a publisher connection the server kills: publish settles, never hangs, and later ones arrive", async () => {
            const a = await bus(), b = await bus();
            const name = subjectName();
            const onB = recorder();
            await b.subscribe(name, onB.handlers).whenLive();
            await expectFlow(a, name, onB);

            expect(await killClients(a, "pub")).toBeGreaterThan(0);

            let timer: NodeJS.Timeout | undefined;
            const hung = new Promise<string>(resolve => { timer = setTimeout(() => resolve("hung"), 5000); });
            const outcome = await Promise.race([a.publish(name, {data: "x"}).then(() => "accepted", () => "rejected"), hung]);
            clearTimeout(timer);
            expect(outcome).not.toBe("hung");
            await expectFlow(a, name, onB);
        });

        clusterTest("a failover to the replica: the subject follows the new primary and messages flow", async () => {
            const a = await bus(), b = await bus();
            const name = subjectName();
            const onB = recorder();
            const sub = b.subscribe(name, onB.handlers);
            await sub.whenLive();
            await expectFlow(a, name, onB);

            await failover(calculateSlot(name));
            try {
                await vi.waitFor(() => expect(onB.state.gaps).toBeGreaterThanOrEqual(1), {timeout: 10_000});
                await vi.waitFor(() => sub.whenLive(), {timeout: 10_000});
                await expectFlow(a, name, onB);
            } finally {
                await failover(calculateSlot(name));
            }
        }, 60_000);
    });
});
