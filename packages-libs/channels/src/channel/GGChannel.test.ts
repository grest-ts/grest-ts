import {GGContractClass, IsArray, IsNumber, IsObject, IsString, VALIDATION_ERROR} from "@grest-ts/schema";
import {canonicalJson} from "./canonicalKey";
import {GGChannel} from "./GGChannel";
import {GGChannelSnapshot} from "./frames";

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
        expect(Global.keyOf(undefined)).toBe("");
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
        const frame = ListChannel.frame({tenant: "t1", listId: 7}, {version: 3, headers: {traceparent: "00-a"}}).cleared();
        expect(frame).toMatchObject({m: '{"e":"cleared","ver":3}', h: {traceparent: "00-a"}});
    });

    test("control frames", () => {
        const builder = ListChannel.frame({tenant: "t1", listId: 7});
        expect(builder.resync()).toEqual({v: 1, t: "orders.list", k: '{"listId":7,"tenant":"t1"}', c: "resync"});
        expect(builder.revoke({userId: "u1"})).toMatchObject({c: "revoke", h: {userId: "u1"}});
    });

    test("snapshots are validated and encoded", () => {
        expect(ListChannel.snapshotOf({items: [{id: 1, title: "a"}]})).toEqual({d: '{"items":[{"id":1,"title":"a"}]}'});
        expect(() => ListChannel.snapshotOf({items: [{id: "x"}]} as any)).toThrow();
    });

    test("a channel without a snapshot schema has none", () => {
        const Ping = new GGChannel("ping", {events: new GGContractClass("PingEvents", {changed: {}}), key: IsString});
        expect(Ping.snapshotOf(undefined)).toBe(GGChannelSnapshot.none);
    });

    test("reserved event names and non-event methods are refused", () => {
        expect(() => new GGChannel("bad", {events: new GGContractClass("E1", {snapshot: {}})})).toThrow(/reserved/);
        expect(() => new GGChannel("bad", {events: new GGContractClass("E2", {x: {success: IsString}})})).toThrow(/only `input`/);
        expect(() => new GGChannel("bad name", {events: new GGContractClass("E3", {})})).toThrow(/must match/);
    });
});
