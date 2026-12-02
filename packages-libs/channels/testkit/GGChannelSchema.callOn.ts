import {GGLog} from "@grest-ts/logger";
import type {GGContext} from "@grest-ts/context";
import {ERROR, type GGErrorData} from "@grest-ts/schema";
import {
    CALL_ON_FACTORY,
    GG_TEST_RUNNER,
    GGCallInterceptor,
    GGCallInterceptorConfig,
    GGCallOnFactory,
    GGMockWith,
    GGTestAction,
    GGTestError,
    GGTestRunner,
    GGTestRuntime,
    checkError,
    singleRuntime,
    type IGGTestInterceptor,
    type IGGTestWith,
    type tActionRawData,
} from "@grest-ts/testkit";
import type {GGChannel, GGChannelEventData} from "../src/channel/GGChannel";
import {type ConstructorOf, withTimeout} from "@grest-ts/common";
import {GGChannelClient, GGChannelParams, type GGChannelConnectionState} from "../src/client/GGChannelClient";
import {GGChannelSchema} from "../src/schema/GGChannelSchema";
import {GGChannelsIPC} from "./GGChannelsIPC";
import {GGChannelsTestBus} from "./GGChannelsTestBus";
import {GGWsLogMode} from "@grest-ts/websocket";

const SUBSCRIBE_TIMEOUT_MS = 5_000;
// A reconnect waits out the client's backoff first.
const NEXT_SNAPSHOT_TIMEOUT_MS = 10_000;

type Events<C> = C extends GGChannel<infer E, any, any, any> ? E : never;
type Snapshot<C> = C extends GGChannel<any, any, any, infer S> ? S : never;

/** One received event, typed by its name: `if (e.event === "changed") e.data.briefs`. */
export type GGChannelFeedEvent<C extends GGChannel<any, any, any, any> = GGChannel<any, any, any, any>> = {
    [K in keyof Events<C> & string]: {event: K, data: GGChannelEventData<Events<C>[K]>}
}[keyof Events<C> & string];

/** A real channel subscription a test holds, as a browser would. */
export interface GGChannelFeed<C extends GGChannel<any, any, any, any>> {
    /** The last snapshot received. */
    readonly snapshot: Snapshot<C>
    /** Every snapshot received: the first, and one per resync. */
    readonly snapshots: Snapshot<C>[]
    /** Why the subscription ended (a revoke, a refusal on resync), if it did. */
    readonly error?: ERROR<any, any>
    /** Every event received since the subscription, in order. */
    readonly received: GGChannelFeedEvent<C>[]
    /** The socket's connection states, in order: "connected", "disconnected" (a drop, then a reconnect), "closed". */
    readonly connections: GGChannelConnectionState[]
    /**
     * One expectation per event, for `.with()` / `.waitFor()` / `GGTest.waitFor()`: `feed.expect.added.toMatchObject({...})`.
     * Events that don't match are skipped; the first that matches meets it (`.times(n)`: n that match).
     */
    readonly expect: {[K in keyof Events<C>]: GGMockWith<GGChannelEventData<Events<C>[K]>, void, never>}
    /**
     * Resolves once everything published so far (and awaited by whoever published it) has reached this feed, so
     * "nothing arrived" can be asserted.
     */
    settle(): Promise<void>
    /**
     * The first snapshot after this call (a reconnect, a resync, the server closing the socket), as a test action:
     * `await feed.nextSnapshot().toMatchObject({...})`. One that arrives before the await still counts. Rejects with
     * the error if the subscription ends instead (`.toBeError(NOT_AUTHORIZED)`).
     */
    nextSnapshot(): GGChannelNextSnapshotAction<C>
    /**
     * Drop the socket and connect again, as a network blip would, right away even if not awaited. Returns the
     * resubscribe's snapshot: `await feed.reconnect().toMatchObject({...})`.
     */
    reconnect(): GGChannelNextSnapshotAction<C>
    close(): void
}

export interface GGChannelCallOn {
    /**
     * Subscribe like a browser, with this test context's wires. Resolves after the snapshot; rejects with a refusal.
     * Mocks attached with `.with()` stay until the feed closes, so they also answer its later resyncs: give those
     * `.atLeastOnce()`, as a mock expects one call by default.
     */
    subscribe<C extends GGChannel<any, any, any, any>>(channel: C, ...params: GGChannelParams<C> extends undefined ? [] : [GGChannelParams<C>]): GGChannelSubscribeAction<C>
    /** Connect to this socket-server instance instead of the one discovery picks. */
    on(runtime: {readonly runtimes: GGTestRuntime[]}): GGChannelCallOn
}

declare module "../src/schema/GGChannelSchema" {
    interface GGChannelSchema extends GGCallOnFactory {
        [CALL_ON_FACTORY](ctx: GGContext): GGChannelCallOn
    }
}

GGChannelSchema.prototype[CALL_ON_FACTORY] = function (this: GGChannelSchema, ctx: GGContext): GGChannelCallOn {
    return callOn(this, ctx, undefined);
};

function callOn(schema: GGChannelSchema, ctx: GGContext, target: GGTestRuntime | undefined): GGChannelCallOn {
    return {
        subscribe: (channel: GGChannel<any, any, any, any>, ...rest: unknown[]) => new GGChannelSubscribeAction(schema, ctx, target, channel, rest[0]) as any,
        on: (runtime) => callOn(schema, ctx, singleRuntime(runtime)),
    };
}

/** A channel action expected to fail with an error: resolves to the error. */
export interface GGChannelRefusal<E extends ERROR<any, any>> extends GGTestAction<E> {
    /** Matched like `toMatchObject` against the error's context, e.g. `{displayMessage: expect.stringContaining("…")}`. */
    withContext(context: Partial<GGErrorData>): this
}

/** A channel test action whose failure can be the expected outcome (`.toBeError(NOT_FOUND)`). */
abstract class GGChannelAction<T> extends GGTestAction<T> {
    private expectError?: ConstructorOf<ERROR<any, any>>;
    private expectContext?: Partial<GGErrorData>;

    /** The action fails with this error, e.g. `.toBeError(NOT_FOUND)`; it resolves to the error. */
    public toBeError<E extends ConstructorOf<ERROR<any, any>>>(type: E): GGChannelRefusal<InstanceType<E>> {
        this.expectError = type;
        return this as unknown as GGChannelRefusal<InstanceType<E>>;
    }

    /** After `.toBeError()`: matched like `toMatchObject` against the error's context. */
    public withContext(context: Partial<GGErrorData>): this {
        if (!this.expectError) throw new Error(".withContext() checks the error's context: call .toBeError() first.");
        this.expectContext = context;
        return this;
    }

    /** What the action yields, and what the test log shows of it. */
    protected abstract run(): Promise<{value: T, log: object}>;

    protected async onFailure(): Promise<void> {
    }

    protected onUnexpectedSuccess(_value: T): void {
    }

    protected async executeAction(): Promise<tActionRawData> {
        try {
            const {value, log} = await this.run();
            return Object.defineProperty({...log}, "value", {value, enumerable: false}) as tActionRawData;
        } catch (error) {
            await this.onFailure();
            if (this.expectError && error instanceof ERROR) return {error} as tActionRawData;
            throw error;
        }
    }

    protected override async processRawResponse(result: tActionRawData): Promise<T> {
        if (result.error) {
            checkError(result.error, this.expectError, this.expectContext);
            return result.error;
        }
        if (this.expectError) {
            this.onUnexpectedSuccess(result.value);
            throw new Error(`Expected '${this.expectError.name}', but the action succeeded`);
        }
        return result.value;
    }
}

export class GGChannelSubscribeAction<C extends GGChannel<any, any, any, any>> extends GGChannelAction<GGChannelFeed<C>> {
    private readonly schema: GGChannelSchema;
    private readonly target: GGTestRuntime | undefined;
    private readonly channel: C;
    private readonly params: unknown;
    /** `.with()` mocks: released when the feed closes, not when the subscribe returns. */
    private readonly held: IGGTestInterceptor[] = [];

    constructor(schema: GGChannelSchema, ctx: GGContext, target: GGTestRuntime | undefined, channel: C, params: unknown) {
        super(ctx, {noResponse: false, logData: {message: `[subscribe ${channel.name}]`, request: params}});
        this.schema = schema;
        this.target = target;
        this.channel = channel;
        this.params = params;
    }

    public override with(...expectations: IGGTestWith[]): this {
        for (const expectation of expectations) {
            const interceptor = expectation.createInterceptor();
            this.held.push(interceptor);
            this.interceptors.push({
                register: () => interceptor.register(),
                unregister: () => undefined,
                validate: () => interceptor.validate(),
                getMockValidationError: () => interceptor.getMockValidationError(),
                isCalled: () => interceptor.isCalled(),
            });
        }
        return this;
    }

    protected async run(): Promise<{value: GGChannelFeed<C>, log: object}> {
        const feed = await openFeed(this.schema, this.ctx, this.target, this.channel, this.params);
        feed.onClose(() => this.release());
        return {value: feed as unknown as GGChannelFeed<C>, log: {snapshot: feed.snapshot}};
    }

    protected override onFailure(): Promise<void> {
        return this.release();
    }

    protected override onUnexpectedSuccess(feed: GGChannelFeed<C>): void {
        feed.close();
    }

    private async release(): Promise<void> {
        for (const interceptor of this.held.splice(0)) {
            try {
                await interceptor.unregister();
            } catch (error) {
                GGLog.warn(this, "A feed's mock could not be released", error instanceof Error ? error : new Error(String(error)));
            }
        }
    }
}

/** `feed.nextSnapshot()` / `feed.reconnect()`: the first snapshot after the call. */
export class GGChannelNextSnapshotAction<C extends GGChannel<any, any, any, any>> extends GGChannelAction<Snapshot<C>> {
    private readonly feed: Feed;
    private readonly after: number;

    constructor(feed: Feed, ctx: GGContext, label: string) {
        super(ctx, {noResponse: false, logData: {message: `[${label}]`}});
        this.feed = feed;
        // Counted from the call, not the await: a snapshot that lands in between still counts.
        this.after = feed.snapshots.length;
    }

    protected async run(): Promise<{value: Snapshot<C>, log: object}> {
        const snapshot = await withTimeout(this.feed.snapshotAfter(this.after), NEXT_SNAPSHOT_TIMEOUT_MS, `No new snapshot within ${NEXT_SNAPSHOT_TIMEOUT_MS} ms`);
        return {value: snapshot as Snapshot<C>, log: {snapshot}};
    }
}

async function openFeed(schema: GGChannelSchema, ctx: GGContext, target: GGTestRuntime | undefined, channel: GGChannel<any, any, any, any>, params: unknown): Promise<Feed> {
    const runner = GG_TEST_RUNNER.get();
    let url: string;
    if (target) {
        const [address] = await target.sendCommand(GGChannelsIPC.worker.address, undefined);
        if (!address) throw new Error(`${target.label} serves no channels`);
        url = `http://${address.host === "0.0.0.0" || address.host === "::" ? "localhost" : address.host}:${address.port}`;
    } else {
        url = runner.discoveryServer.getRoutingUrl(schema.ws.name);
    }
    const client = new GGChannelClient(schema, {url, logMode: GGWsLogMode.OFF});
    const feed = new Feed(runner, client, channel, ctx);
    runner.getExtensionInstance(GGChannelsTestBus).track(feed);
    const subscribed = ctx.run(() => new Promise<void>((resolve, reject) => {
        const handlers: Record<string, (data: unknown) => void> = {
            snapshot: (data) => {
                feed.onSnapshot(data);
                resolve();
            },
        };
        for (const event of Object.keys(channel.events.methods)) handlers[event] = (data) => feed.onEvent(event, data);
        const options = {
            onError: (error: ERROR<any, any>) => {
                feed.onError(error);
                reject(error);
            },
        };
        const args = channel.params ? [params, handlers, options] : [handlers, options];
        (client.subscribe as (channel: unknown, ...args: unknown[]) => unknown)(channel, ...args);
    }));
    await withTimeout(subscribed, SUBSCRIBE_TIMEOUT_MS, `No snapshot for channel ${channel.name} within ${SUBSCRIBE_TIMEOUT_MS} ms`).catch(error => {
        client.close();
        throw error;
    });
    return feed;
}

class Feed {
    public readonly snapshots: unknown[] = [];
    public error?: ERROR<any, any>;
    public readonly received: Array<{event: string, data: unknown}> = [];
    public readonly connections: GGChannelConnectionState[] = [];
    public readonly expect: Record<string, GGMockWith>;
    public readonly interceptors = new Set<FeedEventInterceptor>();
    private readonly runner: GGTestRunner;
    private readonly client: GGChannelClient;
    private readonly channel: GGChannel<any, any, any, any>;
    private readonly ctx: GGContext;
    private readonly closeCallbacks: Array<() => Promise<void>> = [];
    private readonly waiters = new Set<{after: number, resolve(snapshot: unknown): void, reject(error: ERROR<any, any>): void}>();

    public get snapshot(): unknown {
        return this.snapshots[this.snapshots.length - 1];
    }

    constructor(runner: GGTestRunner, client: GGChannelClient, channel: GGChannel<any, any, any, any>, ctx: GGContext) {
        this.runner = runner;
        this.client = client;
        this.channel = channel;
        this.ctx = ctx;
        this.expect = {};
        for (const event of Object.keys(channel.events.methods)) {
            Object.defineProperty(this.expect, event, {
                get: () => new GGMockWith(FeedEventInterceptor, {feed: this, event, label: `${channel.name}.${event}`}),
                enumerable: true,
            });
        }
        client.onConnection(state => this.connections.push(state));
    }

    public onSnapshot(data: unknown): void {
        this.snapshots.push(data);
        for (const waiter of this.waiters) {
            if (this.snapshots.length > waiter.after) {
                this.waiters.delete(waiter);
                waiter.resolve(this.snapshots[waiter.after]);
            }
        }
    }

    public onError(error: ERROR<any, any>): void {
        this.error = error;
        for (const waiter of this.waiters) waiter.reject(error);
        this.waiters.clear();
    }

    public onEvent(event: string, data: unknown): void {
        this.received.push({event, data});
        for (const interceptor of this.interceptors) {
            if (interceptor.event === event) void interceptor.onRequest(data);
        }
    }

    /** The first snapshot after the `after`-th; rejects if the subscription ends first. */
    public snapshotAfter(after: number): Promise<unknown> {
        if (this.snapshots.length > after) return Promise.resolve(this.snapshots[after]);
        const error = this.error;
        if (error) return Promise.reject(error);
        return new Promise((resolve, reject) => this.waiters.add({after, resolve, reject}));
    }

    public nextSnapshot(): GGChannelNextSnapshotAction<any> {
        return new GGChannelNextSnapshotAction(this, this.ctx, `nextSnapshot ${this.channel.name}`);
    }

    public reconnect(): GGChannelNextSnapshotAction<any> {
        const next = new GGChannelNextSnapshotAction(this, this.ctx, `reconnect ${this.channel.name}`);
        this.client.reconnect();
        return next;
    }

    public async settle(): Promise<void> {
        await this.runner.getExtensionInstance(GGChannelsTestBus).settle();
        await this.client.flush();
    }

    public onClose(callback: () => Promise<void>): void {
        this.closeCallbacks.push(callback);
    }

    public close(): void {
        this.client.close();
        for (const callback of this.closeCallbacks.splice(0)) void callback();
    }
}

interface FeedInterceptorConfig extends GGCallInterceptorConfig {
    feed: Feed
    event: string
    label: string
}

class FeedEventInterceptor extends GGCallInterceptor {
    public readonly event: string;
    private readonly feed: Feed;
    private readonly label: string;
    private readonly skipped: unknown[] = [];

    constructor(test: GGTestRunner, config: FeedInterceptorConfig) {
        if (config.passThrough) throw new Error("A channel feed can only expect events, not spy on them");
        super(test, config);
        this.feed = config.feed;
        this.event = config.event;
        this.label = config.label;
    }

    public getKey(): string {
        return this.label;
    }

    protected doRegister(): void {
        this.feed.interceptors.add(this);
    }

    protected doUnregister(): void {
        this.feed.interceptors.delete(this);
    }

    /** A stream carries other states too: an event that doesn't match is skipped, not a failure. */
    public override async onRequest(body: unknown): Promise<unknown> {
        if (!this.matches(body)) {
            this.skipped.push(body);
            return undefined;
        }
        return super.onRequest(body);
    }

    public override validate(): void {
        try {
            super.validate();
        } catch (error) {
            if (this.skipped.length === 0) throw error;
            throw new GGTestError({
                context: this.label,
                test: "No event matched",
                expected: error instanceof Error ? error.message : String(error),
                received: this.skipped,
            });
        }
    }

    protected parseResponseData(result: unknown): unknown {
        return result;
    }

    private matches(body: unknown): boolean {
        try {
            this.inputExpectations?.check(body);
            return true;
        } catch {
            return false; // The expectation's own mismatch; the event is skipped and listed if nothing matches.
        }
    }
}
