import {randomUUID} from "node:crypto";
import type {GGChannelBusHandlers, GGChannelBusMessage} from "@grest-ts/channels";
import {GGChannelOptionalRedisBus} from "./GGChannelOptionalRedisBus";
import {GGChannelRedisBus} from "./GGChannelRedisBus";

const REDIS_URL = process.env.GG_TEST_REDIS_URL ?? "redis://localhost:6379";

function recorder() {
    const messages: GGChannelBusMessage[] = [];
    const handlers: GGChannelBusHandlers = {message: m => messages.push(m), gap: () => undefined};
    return {messages, handlers};
}

describe("GGChannelOptionalRedisBus", () => {

    test("without Redis config it is a memory bus, and subscriptions made before start move to it", async () => {
        const bus = new GGChannelOptionalRedisBus(() => undefined);
        const early = recorder();
        const closedEarly = recorder();
        const sub = bus.subscribe("s", early.handlers);
        bus.subscribe("s", closedEarly.handlers).close();
        await expect(bus.publish("s", {data: "too soon"})).rejects.toThrow(/not started/);

        const live = sub.whenLive();
        await bus.start();
        await live;
        await bus.publish("s", {data: "1"});
        expect(early.messages).toEqual([{data: "1"}]);
        expect(closedEarly.messages).toEqual([]);
        sub.close();
        await bus.publish("s", {data: "2"});
        expect(early.messages).toEqual([{data: "1"}]);
    });

    test("with Redis config it is a Redis bus, and subscriptions made before start go live on it", async () => {
        const name = `gg-test:channels-redis:${randomUUID()}`;
        const bus = new GGChannelOptionalRedisBus(() => ({url: REDIS_URL}));
        const other = new GGChannelRedisBus({url: REDIS_URL});
        try {
            const early = recorder();
            const sub = bus.subscribe(name, early.handlers);
            await bus.start();
            await other.start();
            await sub.whenLive();
            await other.publish(name, {data: "from another instance"});
            await vi.waitFor(() => expect(early.messages).toEqual([{data: "from another instance"}]));
        } finally {
            await bus.close();
            await other.close();
        }
    });
});
