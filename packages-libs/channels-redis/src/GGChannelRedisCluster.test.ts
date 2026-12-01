import {randomUUID} from "node:crypto";
import calculateSlot from "cluster-key-slot";
import {Redis} from "iovalkey";
import type {GGChannelBusHandlers, GGChannelBusMessage} from "@grest-ts/channels";
import {GGChannelRedisBus} from "./GGChannelRedisBus";

// Opt-in: CI runs a single Valkey. Against a local 3-primary cluster, e.g. on ports 7101-7103:
// GG_TEST_REDIS_CLUSTER_URL=redis://127.0.0.1:7101
const CLUSTER_URL = process.env.GG_TEST_REDIS_CLUSTER_URL;
// describe.skipIf would lose the test names (the testkit's test wrapper needs a scope), so each test is skipped instead.
const clusterTest = CLUSTER_URL ? test : test.skip;

describe("GGChannelRedisBus in a sharded cluster", () => {

    const url = CLUSTER_URL ?? "";
    const buses: GGChannelRedisBus[] = [];

    afterEach(async () => {
        await Promise.all(buses.splice(0).map(b => b.close()));
    });

    async function bus(): Promise<GGChannelRedisBus> {
        const b = new GGChannelRedisBus({url, cluster: true, connectionName: `gg-test-${randomUUID()}`});
        buses.push(b);
        await b.start();
        return b;
    }

    function recorder() {
        const messages: GGChannelBusMessage[] = [];
        const state = {gaps: 0};
        const handlers: GGChannelBusHandlers = {message: m => { messages.push(m); }, gap: () => { state.gaps++; }};
        return {handlers, messages, state};
    }

    async function primaries(): Promise<{id: string, host: string, port: number, slots: [number, number][]}[]> {
        const node = new Redis(url);
        try {
            const raw = await node.call("CLUSTER", "SLOTS") as [number, number, [string, number, string]][];
            const byId = new Map<string, {id: string, host: string, port: number, slots: [number, number][]}>();
            for (const [from, to, [host, port, id]] of raw) {
                const entry = byId.get(id) ?? {id, host, port, slots: []};
                entry.slots.push([from, to]);
                byId.set(id, entry);
            }
            return [...byId.values()];
        } finally {
            node.disconnect();
        }
    }

    clusterTest("subjects on every shard go live and receive, one subscriber connection per primary", async () => {
        const a = await bus(), b = await bus();
        const prefix = `gg-test:channels-redis:${randomUUID()}`;
        const names = Array.from({length: 200}, (_, i) => `${prefix}:${i}`);
        const onB = recorder();
        await Promise.all(names.map(n => b.subscribe(n, onB.handlers).whenLive()));
        expect((b as any).shards.size).toBe((await primaries()).length);

        for (const n of names) await a.publish(n, {data: n});

        await vi.waitFor(() => expect(onB.messages).toHaveLength(names.length));
        expect(new Set(onB.messages.map(m => m.data))).toEqual(new Set(names));
    });

    clusterTest("a slot that moves to another primary is a gap, and the subject follows it", async () => {
        const a = await bus(), b = await bus();
        const name = `gg-test:channels-redis:${randomUUID()}`;
        const slot = calculateSlot(name);
        const onB = recorder();
        const sub = b.subscribe(name, onB.handlers);
        await sub.whenLive();

        const nodes = await primaries();
        const source = nodes.find(n => n.slots.some(([from, to]) => slot >= from && slot <= to));
        const target = nodes.find(n => n !== source);
        if (!source || !target) throw new Error("The cluster needs at least two primaries");
        const src = new Redis({host: source.host, port: source.port});
        const dst = new Redis({host: target.host, port: target.port});
        try {
            await dst.call("CLUSTER", "SETSLOT", slot, "IMPORTING", source.id);
            await src.call("CLUSTER", "SETSLOT", slot, "MIGRATING", target.id);
            await dst.call("CLUSTER", "SETSLOT", slot, "NODE", target.id);
            await src.call("CLUSTER", "SETSLOT", slot, "NODE", target.id);

            await vi.waitFor(() => expect(onB.state.gaps).toBeGreaterThanOrEqual(1), {timeout: 10_000});
            await vi.waitFor(() => sub.whenLive(), {timeout: 10_000});
            await vi.waitFor(async () => {
                await a.publish(name, {data: "after"});
                expect(onB.messages.at(-1)).toEqual({data: "after"});
            }, {timeout: 10_000});
        } finally {
            src.disconnect();
            dst.disconnect();
        }
    }, 30_000);

    clusterTest("closing subjects of several slots on one primary unsubscribes them all", async () => {
        const b = await bus();
        const [owner] = await primaries();
        const owns = (name: string) => owner.slots.some(([from, to]) => calculateSlot(name) >= from && calculateSlot(name) <= to);
        const names: string[] = [];
        while (names.length < 3) {
            const name = `gg-test:channels-redis:${randomUUID()}`;
            if (owns(name) && !names.some(n => calculateSlot(n) === calculateSlot(name))) names.push(name);
        }
        const subs = names.map(n => b.subscribe(n, recorder().handlers));
        await Promise.all(subs.map(s => s.whenLive()));
        // Closed in one tick: one flush, so one SUNSUBSCRIBE would name all three slots.
        for (const sub of subs) sub.close();

        const node = new Redis({host: owner.host, port: owner.port});
        try {
            await vi.waitFor(async () => {
                const reply = await node.call("PUBSUB", "SHARDNUMSUB", ...names) as (string | number)[];
                expect(reply.filter((_, i) => i % 2 === 1).map(Number)).toEqual(names.map(() => 0));
            });
        } finally {
            node.disconnect();
        }
    });
});
