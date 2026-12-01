import {GGContractClass, IsObject, IsString} from "@grest-ts/schema";
import {GGChannel} from "../channel/GGChannel";
import type {GGChannelFrame} from "../channel/frames";
import {publishOrResync} from "./publishOrResync";

const Items = new GGChannel("items", {
    events: new GGContractClass("ItemEvents", {added: {}}),
    key: IsObject({list: IsString}),
});

describe("publishOrResync", () => {

    test("a failed publish asks each of its keys to resync once", async () => {
        const sent: GGChannelFrame[][] = [];
        const publish = async (frames: GGChannelFrame[]) => {
            sent.push(frames);
            if (sent.length === 1) throw new Error("bus down");
        };
        const a = Items.frame({list: "a"});
        await publishOrResync(publish, [a.added(), a.added(), Items.frame({list: "b"}).added()]);
        expect(sent[1]).toEqual([a.resync(), Items.frame({list: "b"}).resync()]);
    });

    test("never throws for events, even when the resync fails too", async () => {
        await expect(publishOrResync(async () => { throw new Error("down"); }, [Items.frame({list: "a"}).added()])).resolves.toBeUndefined();
    });

    test("refuses revokes", async () => {
        await expect(publishOrResync(async () => undefined, [Items.frame({list: "a"}).revoke()])).rejects.toThrow(/revokes/);
    });
});
