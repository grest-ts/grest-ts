import {GGContractClass, IsArray, IsNumber, IsObject, IsString, VALIDATION_ERROR} from "@grest-ts/schema";
import {canonicalJson} from "./canonicalKey";
import {GGChannel, GGChannelRouter} from "./GGChannel";
import {CHANNEL_INCOMPATIBLE, GGChannelSnapshot, MAX_MESSAGE_CHARS, MAX_SNAPSHOT_CHARS} from "./frames";

const IsItem = IsObject({id: IsNumber, title: IsString});

const ListChannel = new GGChannel("orders.list", {
    events: new GGContractClass("ListEvents", {
        upserted: {input: IsItem},
        cleared: {},
    }),
    params: IsObject({listId: IsNumber}),
    key: IsObject({tenant: IsString, listId: IsNumber}),
    snapshot: IsObject({items: IsArray(IsItem)}),
});

describe("canonical key", () => {
    // Golden vectors: a publisher and a resolver on different versions must produce these exact strings.
    test.each([
        [{b: 1, a: 2}, '{"a":2,"b":1}'],
        [{a: {d: true, c: null}}, '{"a":{"c":null,"d":true}}'],
        [{a: undefined, b: "x"}, '{"b":"x"}'],
        [{n: -0}, '{"n":0}'],
        [{n: 1.0}, '{"n":1}'],
        [{n: 1e21}, '{"n":1e+21}'],
        [{s: "é"}, '{"s":"é"}'],
        [{s: "quote\" and \\"}, '{"s":"quote\\" and \\\\"}'],
        [{Z: 1, a: 1, "ä": 1}, '{"Z":1,"a":1,"ä":1}'],
        [[3, {b: 1, a: 1}], '[3,{"a":1,"b":1}]'],
        ["plain", '"plain"'],
    ])("%j → %s", (value, expected) => {
        expect(canonicalJson(value)).toBe(expected);
    });

    test("field names are normalized before they are sorted", () => {
        expect(canonicalJson({"e\u0301": 1, f: 2})).toBe(canonicalJson({"\u00e9": 1, f: 2}));
        expect(canonicalJson({"\u00e9": 1, f: 2})).toBe('{"f":2,"é":1}');
    });

    test("NaN and Infinity have no key form", () => {
        expect(() => canonicalJson({n: NaN})).toThrow();
        expect(() => canonicalJson({n: Infinity})).toThrow();
    });

    test("keyOf strips fields the key schema doesn't have", () => {
        expect(ListChannel.keyOf({tenant: "t1", listId: 7, title: "extra"} as any)).toBe('{"listId":7,"tenant":"t1"}');
    });

    test("parseKey round-trips", () => {
        expect(ListChannel.parseKey(ListChannel.keyOf({tenant: "t1", listId: 7}))).toEqual({tenant: "t1", listId: 7});
    });

    test("a key over 512 UTF-8 bytes is refused", () => {
        expect(() => ListChannel.keyOf({tenant: "€".repeat(200), listId: 1})).toThrow(/UTF-8 bytes/);
    });

    test("a channel without a key has the empty key", () => {
        const Global = new GGChannel("global", {events: new GGContractClass("GlobalEvents", {changed: {}})});
        expect(Global.keyOf()).toBe("");
        expect(Global.frame().changed()).toEqual({v: 1, t: "global", k: "", m: '{"e":"changed"}'});
    });
});

describe("frames", () => {
    test("an event frame carries the validated, encoded event", () => {
        const frame = ListChannel.frame({tenant: "t1", listId: 7}).upserted({id: 1, title: "a"});
        expect(frame).toEqual({v: 1, t: "orders.list", k: '{"listId":7,"tenant":"t1"}', m: '{"e":"upserted","d":{"id":1,"title":"a"}}'});
        expect(ListChannel.decode(frame.m!)).toEqual({event: "upserted", data: {id: 1, title: "a"}, version: undefined});
    });

    test("invalid event data throws at the call site", () => {
        expect(() => ListChannel.frame({tenant: "t1", listId: 7}).upserted({id: "x"} as any)).toThrow(VALIDATION_ERROR);
    });

    test("version and headers ride along", () => {
        const frame = ListChannel.frame({tenant: "t1", listId: 7}, {version: {id: 5, v: 3}, headers: {traceparent: "00-a"}}).cleared();
        expect(frame).toMatchObject({m: '{"e":"cleared","ver":{"id":5,"v":3}}', h: {traceparent: "00-a"}});
    });

    test("control frames", () => {
        const builder = ListChannel.frame({tenant: "t1", listId: 7});
        expect(builder.resync()).toEqual({v: 1, t: "orders.list", k: '{"listId":7,"tenant":"t1"}', c: "resync"});
        expect(builder.revoke({userId: "u1"})).toMatchObject({c: "revoke", r: {userId: "u1"}});
    });

    test("snapshots are validated and encoded", () => {
        expect(ListChannel.snapshotOf({items: [{id: 1, title: "a"}]})).toEqual({d: '{"items":[{"id":1,"title":"a"}]}'});
        expect(() => ListChannel.snapshotOf({items: [{id: "x"}]} as any)).toThrow();
    });

    test("size caps: the defaults, or a channel's own limits, which its extensions share", () => {
        const Events = new GGContractClass("BlobEvents", {blob: {input: IsObject({s: IsString})}});
        const Snapshot = IsObject({s: IsString});
        const big = "x".repeat(MAX_SNAPSHOT_CHARS);
        const Default = new GGChannel("blob.default", {events: Events, snapshot: Snapshot});
        expect(() => Default.frame().blob({s: big.slice(0, MAX_MESSAGE_CHARS)})).toThrow(/more than 262144/);
        expect(() => Default.snapshotOf({s: big})).toThrow(/more than 1048576/);

        const limits = {maxMessageChars: 2 * MAX_SNAPSHOT_CHARS, maxSnapshotChars: 2 * MAX_SNAPSHOT_CHARS};
        const Raised = new GGChannel("blob.raised", {events: Events, snapshot: Snapshot, limits});
        expect(Raised.frame().blob({s: big}).m).toHaveLength(big.length + '{"e":"blob","d":{"s":""}}'.length);
        expect(Raised.snapshotOf({s: big}).d).toHaveLength(big.length + '{"s":""}'.length);
        expect(() => Raised.snapshotOf({s: big + big})).toThrow(/more than 2097152/);
        const Extension = Raised.extend("more", {events: Events});
        expect(Extension.frame().blob({s: big}).m).toHaveLength(big.length + '{"e":"more:blob","d":{"s":""}}'.length);
    });

    test("a channel without a snapshot schema has none", () => {
        const Ping = new GGChannel("ping", {events: new GGContractClass("PingEvents", {changed: {}}), key: IsString});
        expect(Ping.snapshotOf(undefined)).toBe(GGChannelSnapshot.none);
    });

    test("handle(): params are parsed, the key and snapshot encoded", async () => {
        const handled = ListChannel.handle<{tenant: string}>({
            resolve: ({listId}, user) => ({key: {tenant: user.tenant, listId}, tags: {tenant: user.tenant}}),
            snapshot: ({listId}) => ({items: [{id: listId, title: "x"}]}),
        });
        expect(await handled.resolve({listId: 7}, {tenant: "t1"})).toEqual({key: '{"listId":7,"tenant":"t1"}', tags: {tenant: "t1"}});
        // A VALIDATION_ERROR is permanent: a page with outdated params is refused, not retried.
        await expect(handled.resolve({listId: "x"}, {tenant: "t1"})).rejects.toBeInstanceOf(VALIDATION_ERROR);
        expect(await handled.snapshot(ListChannel.keyOf({tenant: "t1", listId: 7}))).toEqual({d: '{"items":[{"id":7,"title":"x"}]}'});
        expect(() => ListChannel.handle({resolve: () => ({key: {tenant: "t", listId: 1}})})).toThrow(/needs snapshot/);
    });

    test("handle(): watch gets the typed key, through a router too", () => {
        const watched: unknown[] = [];
        const router = new GGChannelRouter([ListChannel.handle<{tenant: string}>({
            resolve: ({listId}, {tenant}) => ({key: {tenant, listId}}),
            snapshot: () => ({items: []}),
            watch: (key) => {
                watched.push(key);
                return () => watched.push("stop");
            },
        })]);
        const stop = router.watch("orders.list", ListChannel.keyOf({tenant: "t1", listId: 7}));
        expect(watched).toEqual([{tenant: "t1", listId: 7}]);
        if (typeof stop === "function") stop();
        expect(watched).toEqual([{tenant: "t1", listId: 7}, "stop"]);
        expect(router.watch("unknown", "" as never)).toBeUndefined();
    });

    test("a router sends each channel to its handler; an unknown one is CHANNEL_INCOMPATIBLE", async () => {
        const router = new GGChannelRouter([ListChannel.handle<{tenant: string}>({
            resolve: ({listId}, user) => ({key: {tenant: user.tenant, listId}}),
            snapshot: () => ({items: []}),
        })]);
        expect((await router.resolve("orders.list", {listId: 1}, {tenant: "t"})).key).toBe('{"listId":1,"tenant":"t"}');
        await expect(router.resolve("nope", {}, {tenant: "t"})).rejects.toBeInstanceOf(CHANNEL_INCOMPATIBLE);
        await expect(router.snapshot("nope", "" as never)).rejects.toBeInstanceOf(CHANNEL_INCOMPATIBLE);
    });

    test("extend(): events of another contract on the same channel, key and params", () => {
        const Notes = ListChannel.extend("notes", {events: new GGContractClass("NoteEvents", {noted: {input: IsObject({text: IsString})}})});
        const frame = Notes.frame({tenant: "t1", listId: 7}).noted({text: "hi"});
        expect(frame).toMatchObject({t: "orders.list", k: ListChannel.keyOf({tenant: "t1", listId: 7}), m: '{"e":"notes:noted","d":{"text":"hi"}}'});
        expect(Notes.base).toBe(ListChannel);
        expect(Notes.decode(frame.m ?? "")).toEqual({event: "noted", data: {text: "hi"}, version: undefined});
        expect(Notes.eventOf("upserted")).toBeUndefined();
        expect(ListChannel.eventOf("notes:noted")).toBeUndefined();
        expect(() => Notes.handle({resolve: () => ({key: {tenant: "t", listId: 1}})})).toThrow(/served by its channel/);
        expect(() => Notes.extend("more", {events: new GGContractClass("More", {})})).toThrow();
        expect(() => ListChannel.extend("bad:name", {events: new GGContractClass("Bad", {})})).toThrow();
    });

    test("reserved event names and non-event methods are refused", () => {
        expect(() => new GGChannel("bad", {events: new GGContractClass("E1", {snapshot: {}})})).toThrow(/reserved/);
        expect(() => new GGChannel("bad", {events: new GGContractClass("E2", {x: {success: IsString}})})).toThrow(/only `input`/);
        expect(() => new GGChannel("bad name", {events: new GGContractClass("E3", {})})).toThrow(/must match/);
    });
});
