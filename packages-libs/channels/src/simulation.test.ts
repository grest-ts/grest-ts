import {ERROR, GGContractClass, IsArray, IsBoolean, IsNumber, IsObject, IsString, NOT_FOUND} from "@grest-ts/schema";
import {GG_WS_SOCKET, Message} from "@grest-ts/websocket/internal";
import type {GGChannelBus, GGChannelBusHandlers, GGChannelBusMessage} from "./bus/GGChannelBus";
import {GGChannel} from "./channel/GGChannel";
import type {GGChannelKey} from "./channel/frames";
import {GGChannelClient, type GGChannelSubscription} from "./client/GGChannelClient";
import type {GGChannelSchema} from "./schema/GGChannelSchema";
import {GGChannelServer} from "./server/GGChannelServer";

/*
 * Random interleavings of subscribes, publishes, lost bus messages, revokes, resyncs, slow and dropped connections
 * between real GGChannelServers and GGChannelClients. Once everything settled:
 * - every open listener whose user may read its key is live and holds exactly the stored state;
 * - every listener whose user may not is closed;
 * - closing everything leaves no subscription behind.
 */

const IsRow = IsObject({id: IsNumber, v: IsNumber, gone: IsBoolean});
type Row = typeof IsRow.infer;

const Rows = new GGChannel("rows", {
    events: new GGContractClass("RowEvents", {set: {input: IsRow}}),
    // `view` changes nothing on the server: two views of one list are two wire subscriptions on one key.
    params: IsObject({list: IsString, user: IsString, view: IsString.orUndefined}),
    key: IsObject({list: IsString}),
    snapshot: IsObject({rows: IsArray(IsRow)}),
    snapshotVersions: ({rows}) => rows.map(r => ({id: r.id, v: r.v})),
});
const Notes = Rows.extend("notes", {events: new GGContractClass("NoteEvents", {noted: {input: IsObject({n: IsNumber})}})});

const LISTS = ["a", "b", "c"];
const USERS = ["u1", "u2"];

/** Mulberry32: a small seeded PRNG, so a failing seed replays exactly. */
function prng(seed: number) {
    let a = seed >>> 0;
    const next = () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
        next,
        int: (n: number) => Math.floor(next() * n),
        pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
        chance: (p: number) => next() < p,
    };
}
type Rng = ReturnType<typeof prng>;

/** Delivers each subject's messages in order after a random delay; can lose messages and report the gap. */
class SimBus implements GGChannelBus {
    private readonly subs = new Map<string, Set<{handlers: GGChannelBusHandlers, live: Promise<void>, closed: boolean}>>();
    private readonly lossy = new Set<string>();
    private readonly rng: Rng;

    constructor(rng: Rng) {
        this.rng = rng;
    }

    public async publish(subject: string, message: GGChannelBusMessage): Promise<void> {
        for (const sub of this.subs.get(subject) ?? []) {
            if (sub.closed) continue;
            if (this.lossy.has(subject)) continue;
            // One timer per message but delays only grow per subject, so a subject's messages stay in order.
            setTimeout(() => { if (!sub.closed) sub.handlers.message(message); }, 0);
        }
    }

    public subscribe(subject: string, handlers: GGChannelBusHandlers) {
        const entry = {handlers, live: delay(this.rng.int(5)), closed: false};
        let set = this.subs.get(subject);
        if (!set) {
            set = new Set();
            this.subs.set(subject, set);
        }
        set.add(entry);
        return {
            whenLive: () => entry.live,
            close: () => {
                entry.closed = true;
                set.delete(entry);
            },
        };
    }

    /** Messages to `subject` (every subject when omitted: an outage) are lost until `heal`, which reports the gap. */
    public lose(subject?: string): void {
        for (const s of subject === undefined ? this.subjects() : [subject]) this.lossy.add(s);
    }

    public heal(): void {
        for (const subject of [...this.lossy]) {
            this.lossy.delete(subject);
            for (const sub of this.subs.get(subject) ?? []) {
                sub.live = delay(this.rng.int(5));
                sub.handlers.gap();
            }
        }
    }

    public subjects(): string[] {
        return [...this.subs].filter(([, set]) => set.size > 0).map(([subject]) => subject);
    }
}

function delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/** One browser: a GGChannelClient whose socket is an in-memory pipe to one of the servers. */
class SimBrowser {
    public readonly client: GGChannelClient;
    public readonly user: string;
    public buffered = 0;
    private readonly servers: GGChannelServer[];
    private readonly rng: Rng;
    private closeServerSide?: () => void;
    private onDisconnect: () => void = () => undefined;
    private setup?: (tools: any) => void;
    private chain: Promise<void> = Promise.resolve();

    constructor(servers: GGChannelServer[], user: string, rng: Rng) {
        this.servers = servers;
        this.user = user;
        this.rng = rng;
        const socket = {
            connect: async (setup: (tools: any) => void) => {
                this.setup = setup;
                this.open();
            },
            onDisconnect: (cb: () => void) => { this.onDisconnect = cb; },
            onClose: () => undefined,
            forceReconnect: () => this.drop(),
            close: () => this.closeServerSide?.(),
        };
        const schema = {ws: {createClient: () => socket}} as unknown as GGChannelSchema;
        this.client = new GGChannelClient(schema);
    }

    /** The connection drops; the client reconnects a little later, to any server. */
    public drop(): void {
        if (!this.closeServerSide) return;
        this.closeServerSide();
        this.onDisconnect();
        setTimeout(() => this.open(), 1 + this.rng.int(20));
    }

    private open(): void {
        const server = this.rng.pick(this.servers);
        let handlers: any;
        const closeCallbacks: Array<() => void> = [];
        let open = true;
        const socket = {
            sendFrame: (frame: string) => {
                if (!open) return false;
                const msg = Message.parse(frame);
                if (!msg) throw new Error("unparsable frame");
                const type = msg.path.split(".")[1];
                this.chain = this.chain.then(async () => { if (open) await incoming[type]?.(msg.data); });
                return true;
            },
            bufferedAmount: () => this.buffered,
            // The server closing the socket is a drop for the client: it reconnects.
            close: () => this.drop(),
        };
        (server as any).onConnection({on: (h: any) => { handlers = h; }}, {[GG_WS_SOCKET]: socket, onClose: (cb: () => void) => closeCallbacks.push(cb)});
        this.closeServerSide = () => {
            if (!open) return;
            open = false;
            this.closeServerSide = undefined;
            closeCallbacks.forEach(cb => cb());
        };
        let incoming: Record<string, (data: unknown) => Promise<void>> = {};
        // Calls reach the server in the order sent, after a random delay; their answers come back as they finish.
        let sent: Promise<void> = Promise.resolve();
        const call = <T>(fn: () => Promise<T>) => new Promise<T>((resolve, reject) => {
            sent = sent.then(() => delay(this.rng.int(3))).then(() => {
                (open ? fn() : Promise.reject(new Error("closed"))).then(resolve, reject);
            });
        });
        const outgoing = {
            subscribe: (data: unknown) => ({
                asResult: () => call(() => handlers.subscribe(data)).then(
                    (value: unknown) => ({success: true, data: value}),
                    (error: unknown) => error instanceof ERROR ? error : {success: false, type: "SERVER_ERROR"},
                ),
            }),
            unsubscribe: (data: unknown) => call(() => handlers.unsubscribe(data)).catch(() => undefined),
            resync: (data: unknown) => call(() => handlers.resync(data)).catch(() => undefined),
            flush: () => this.chain,
        };
        this.setup?.({incoming: {on: (h: any) => { incoming = h; }}, outgoing});
    }
}

interface SimListener {
    browser: SimBrowser
    list: string
    extension: boolean
    viewParam: string | undefined
    sub: GGChannelSubscription
    view: Map<number, Row>
    error?: ERROR<any, any>
    closedByTest: boolean
    eventsAfterClose: number
}

async function simulate(seed: number, steps: number): Promise<void> {
    const rng = prng(seed);
    // The server's resync batches and the client's backoff jitter draw from it too, so a seed replays exactly.
    vi.spyOn(Math, "random").mockImplementation(rng.next);
    const bus = new SimBus(rng);
    const store = new Map<string, Map<number, Row>>(LISTS.map(l => [l, new Map()]));
    const access = new Set<string>(USERS.flatMap(u => LISTS.map(l => u + "/" + l)));
    let nextId = 1;

    const servers = [0, 1].map(() => new GGChannelServer({
        bus,
        resolve: async (_channel, params) => {
            const {list, user} = Rows.params?.parse(params) ?? {list: "", user: ""};
            await delay(rng.int(4));
            if (!access.has(user + "/" + list)) throw new NOT_FOUND();
            return {key: Rows.keyOf({list}), tags: {user}};
        },
        snapshot: async (_channel, key: GGChannelKey) => {
            await delay(rng.int(4));
            const {list} = Rows.parseKey(key);
            return Rows.snapshotOf({rows: [...store.get(list)?.values() ?? []]});
        },
        limits: {resyncSpreadMs: 20, clientResyncsPerSecond: 1000},
    }));
    const browsers = [0, 1, 2].map(i => new SimBrowser(servers, USERS[i % USERS.length], rng));
    const listeners: SimListener[] = [];
    const publishing: Promise<unknown>[] = [];
    // Publishers take a random while to publish, so a key's events can reach the bus out of order.
    const publish = (frames: Parameters<GGChannelServer["publish"]>[0]) => {
        const server = rng.pick(servers);
        publishing.push(delay(rng.int(15)).then(() => server.publish(frames)).catch(() => undefined));
    };

    const subscribe = (browser: SimBrowser, list: string, extension: boolean, view = rng.chance(0.3) ? "compact" : undefined) => {
        const listener: SimListener = {browser, list, extension, viewParam: view, view: new Map(), closedByTest: false, eventsAfterClose: 0} as SimListener;
        const params = {list, user: browser.user, view};
        const onError = (error: ERROR<any, any>) => { listener.error = error; };
        const applied = (row: Row) => {
            if (listener.sub?.state === "closed") listener.eventsAfterClose++;
            listener.view.set(row.id, row);
        };
        listener.sub = extension
            ? browser.client.subscribe(Notes, params, {snapshot: () => undefined}, {onError})
            : browser.client.subscribe(Rows, params, {
                snapshot: ({rows}) => { listener.view = new Map(rows.map(r => [r.id, r])); },
                set: applied,
            }, {onError});
        listeners.push(listener);
    };

    for (let step = 0; step < steps; step++) {
        const op = rng.int(100);
        const list = rng.pick(LISTS);
        const browser = rng.pick(browsers);
        if (op < 18) {
            subscribe(browser, list, rng.chance(0.15));
        } else if (op < 26) {
            const open = listeners.filter(l => !l.closedByTest && l.sub.state !== "closed");
            if (open.length > 0) {
                const listener = rng.pick(open);
                listener.closedByTest = true;
                listener.sub.close();
            }
        } else if (op < 52) {
            // Commit, then publish; publishes run concurrently, so a key's events can reach the bus out of order.
            const rows = store.get(list) ?? new Map<number, Row>();
            const existing = [...rows.values()];
            const prev = existing.length > 0 && rng.chance(0.6) ? rng.pick(existing) : undefined;
            const row = {id: prev?.id ?? nextId++, v: (prev?.v ?? 0) + 1, gone: rng.chance(0.15)};
            rows.set(row.id, row);
            publish([Rows.frame({list}, {version: {id: row.id, v: row.v}}).set(row)]);
            if (rng.chance(0.1)) publish([Notes.frame({list}).noted({n: step})]);
        } else if (op < 56) {
            publish([Rows.frame({list}).resync()]);
        } else if (op < 62) {
            const user = rng.pick(USERS);
            access.delete(user + "/" + list);
            publish([Rows.frame({list}).revoke({user})]);
        } else if (op < 68) {
            access.add(rng.pick(USERS) + "/" + list);
        } else if (op < 74) {
            const kind = rng.int(3);
            bus.lose(kind === 0 ? "gg-channels:v1:~revoke" : kind === 1 ? `gg-channels:v1:rows:${Rows.keyOf({list})}` : undefined);
        } else if (op < 80) {
            bus.heal();
        } else if (op < 85) {
            browser.drop();
        } else if (op < 89) {
            const open = listeners.filter(l => l.browser === browser && l.sub.state === "live");
            if (open.length > 0) rng.pick(open).sub.resync();
        } else if (op < 93) {
            browser.buffered = rng.chance(0.5) ? 64 * 1024 * 1024 : 0;
        } else if (op < 96) {
            // A listener joins a live subscription, and messages are lost while its snapshot is read.
            const live = listeners.filter(l => l.sub.state === "live" && !l.extension);
            if (live.length > 0) {
                const other = rng.pick(live);
                subscribe(other.browser, other.list, false, other.viewParam);
                await vi.advanceTimersByTimeAsync(rng.int(4));
                bus.lose(`gg-channels:v1:rows:${Rows.keyOf({list: other.list})}`);
                const rows = store.get(other.list) ?? new Map<number, Row>();
                const row = {id: nextId++, v: 1, gone: false};
                rows.set(row.id, row);
                publish([Rows.frame({list: other.list}, {version: {id: row.id, v: 1}}).set(row)]);
                await vi.advanceTimersByTimeAsync(rng.int(20));
                bus.heal();
            }
        } else {
            await vi.advanceTimersByTimeAsync(rng.int(50));
        }
        if (rng.chance(0.3)) await vi.advanceTimersByTimeAsync(rng.int(10));
    }

    // Settle: no more faults; let retries (up to 30 s backoff), resyncs and slow-consumer recovery run out.
    bus.heal();
    for (const browser of browsers) browser.buffered = 0;
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all(publishing);

    const describeListener = (l: SimListener) =>
        `seed ${seed}: ${l.browser.user} on ${l.list}${l.extension ? " (extension)" : ""}: state ${l.sub.state}, error ${l.error?.type}`;
    for (const listener of listeners) {
        expect(listener.eventsAfterClose, describeListener(listener)).toBe(0);
        if (listener.closedByTest) continue;
        const allowed = access.has(listener.browser.user + "/" + listener.list);
        if (!allowed) {
            expect(listener.sub.state, describeListener(listener)).toBe("closed");
            continue;
        }
        if (listener.sub.state === "closed") {
            // Ended by a revoke that applied at the time; access granted again later doesn't revive it.
            expect(["FORBIDDEN", "NOT_FOUND"], describeListener(listener)).toContain(listener.error?.type);
            continue;
        }
        expect(listener.sub.state, describeListener(listener)).toBe("live");
        if (!listener.extension) {
            const expected = [...store.get(listener.list)?.values() ?? []].sort((x, y) => x.id - y.id);
            const actual = [...listener.view.values()].sort((x, y) => x.id - y.id);
            expect(actual, describeListener(listener)).toEqual(expected);
        }
    }

    for (const browser of browsers) browser.client.close();
    await vi.advanceTimersByTimeAsync(1_000);
    for (const server of servers) expect((server as any).subjects.size, `seed ${seed}: subjects left`).toBe(0);
    expect(bus.subjects().filter(s => !s.endsWith("~revoke")), `seed ${seed}: bus subscriptions left`).toEqual([]);
}

describe("channels under random interleavings", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const seeds = Number(process.env.GG_CHANNELS_SIM_SEEDS ?? 200);
    const first = Number(process.env.GG_CHANNELS_SIM_FIRST_SEED ?? 1);
    for (let seed = first; seed < first + seeds; seed++) {
        test(`seed ${seed}`, () => simulate(seed, 120), 60_000);
    }
});
