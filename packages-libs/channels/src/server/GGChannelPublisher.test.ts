import {GGContractClass, IsObject, IsString} from "@grest-ts/schema";
import {GGChannel} from "../channel/GGChannel";
import type {GGChannelFrame} from "../channel/frames";
import {GGChannelRemotePublisher} from "./GGChannelPublisher";

const Items = new GGChannel("items", {
    events: new GGContractClass("ItemEvents", {added: {}}),
    key: IsObject({list: IsString}),
});

describe("GGChannelPublisher", () => {

    test("publish sends at once and rejects when sending failed", async () => {
        const sent: GGChannelFrame[][] = [];
        const publisher = new GGChannelRemotePublisher(async frames => {
            sent.push(frames);
            throw new Error("down");
        });
        const publishing = publisher.publish([Items.frame({list: "a"}).added()]);
        expect(sent).toHaveLength(1);
        await expect(publishing).rejects.toThrow("down");
    });

    test("orResync asks each key of a failed publish to resync once", async () => {
        const sent: GGChannelFrame[][] = [];
        const publisher = new GGChannelRemotePublisher(async frames => {
            sent.push(frames);
            if (sent.length === 1) throw new Error("bus down");
        });
        const a = Items.frame({list: "a"});
        await publisher.publish([a.added(), a.added(), Items.frame({list: "b"}).added()]).orResync();
        expect(sent[1]).toEqual([a.resync(), Items.frame({list: "b"}).resync()]);
    });

    test("orResync never throws for events, even when the resync fails too", async () => {
        const publisher = new GGChannelRemotePublisher(async () => { throw new Error("down"); });
        await expect(publisher.publish([Items.frame({list: "a"}).added()]).orResync()).resolves.toBeUndefined();
    });

    test("orResync refuses a batch with a revoke at the call: a resync doesn't end a subscription", async () => {
        const sent: GGChannelFrame[][] = [];
        const publisher = new GGChannelRemotePublisher(async frames => {
            sent.push(frames);
            throw new Error("down");
        });
        const publishing = publisher.publish([Items.frame({list: "a"}).revoke()]);
        expect(() => publishing.orResync()).toThrow(/revoke/);
        await expect(publishing).rejects.toThrow("down");
        expect(sent).toHaveLength(1);
    });
});
