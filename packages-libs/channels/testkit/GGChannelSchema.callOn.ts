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
    GGTestActionWithoutResponse,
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
     * One expectation per event, and `snapshot` for the next snapshot (a reconnect, a resync, the server closing the
     * socket), for `.with()` / `.waitFor()` / `GGTest.waitFor()`: `feed.expect.added.toMatchObject({...})`. What
     * doesn't match is skipped; it is met once `.times(n)` (default 1) matched, and later matches are ignored.
     * `.times(0)` fails on any match.
     */
    readonly expect: {[K in keyof Events<C>]: GGMockWith<GGChannelEventData<Events<C>[K]>, void, never>} & {snapshot: GGMockWith<Snapshot<C>, void, never>}
    /**
     * Resolves once everything published so far (and awaited by whoever published it) has reached this feed, so
     * "nothing arrived" can be asserted.
     */
    settle(): Promise<void>
    /**
     * A test action: drop the socket and connect again, as a network blip would. The feed resubscribes:
     * `await feed.reconnect().waitFor(feed.expect.snapshot.toMatchObject({...}))`.
     */
    reconnect(): GGChannelReconnectAction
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

/** A subscribe expected to be refused: resolves to the error. */
export interface GGChannelRefusal<E extends ERROR<any, any>> extends GGTestAction<E> {
    /** Matched like `toMatchObject` against the error's context, e.g. `{displayMessage: expect.stringContaining("…")}`. */
    withContext(context: Partial<GGErrorData>): this
}

export class GGChannelSubscribeAction<C extends GGChannel<any, any, any, any>> extends GGTestAction<GGChannelFeed<C>> {
    private readonly schema: GGChannelSchema;
    private readonly target: GGTestRuntime | undefined;
    private readonly channel: C;
    private readonly params: unknown;
    /** `.with()` mocks: released when the feed closes, not when the subscribe returns. */
    private readonly held: IGGTestInterceptor[] = [];
    private expectError?: ConstructorOf<ERROR<any, any>>;
    private expectContext?: Partial<GGErrorData>;

    constructor(schema: GGChannelSchema, ctx: GGContext, target: GGTestRuntime | undefined, channel: C, params: unknown) {
        super(ctx, {noResponse: false, logData: {message: `[subscribe ${channel.name}]`, request: params}});
        this.schema = schema;
        this.target = target;
        this.channel = channel;
        this.params = params;
    }

    /** The subscribe is refused with this error, e.g. `.toBeError(NOT_FOUND)`; the action resolves to it. */
    public toBeError<T extends ConstructorOf<ERROR<any, any>>>(type: T): GGChannelRefusal<InstanceType<T>> {
        this.expectError = type;
        return this as unknown as GGChannelRefusal<InstanceType<T>>;
    }

    /** After `.toBeError()`: matched like `toMatchObject` against the error's context. */
    public withContext(context: Partial<GGErrorData>): this {
        if (!this.expectError) throw new Error(".withContext() checks the error's context: call .toBeError() first.");
        this.expectContext = context;
        return this;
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

    protected async executeAction(): Promise<tActionRawData> {
        const release = async () => {
            for (const interceptor of this.held.splice(0)) {
                try {
                    await interceptor.unregister();
                } catch (error) {
                    GGLog.warn(this, "A feed's mock could not be released", error instanceof Error ? error : new Error(String(error)));
                }
            }
        };
        try {
            const feed = await openFeed(this.schema, this.ctx, this.target, this.channel, this.params);
            feed.onClose(release);
            // The test log shows the snapshot; the feed itself rides along unlisted.
            return Object.defineProperty({snapshot: feed.snapshot}, "feed", {value: feed, enumerable: false}) as tActionRawData;
        } catch (error) {
            await release();
            if (this.expectError && error instanceof ERROR) return {error} as tActionRawData;
            throw error;
        }
    }

    protected override async processRawResponse(result: tActionRawData): Promise<GGChannelFeed<C>> {
        if (result.error) {
            checkError(result.error, this.expectError, this.expectContext);
            return result.error;
        }
        if (this.expectError) {
            result.feed.close();
            throw new Error(`Expected the subscribe to be refused with '${this.expectError.name}', but it succeeded`);
        }
        return result.feed;
    }
}

/** `feed.reconnect()`: drops the feed's socket when run; pair it with `.waitFor(feed.expect.snapshot)`. */
export class GGChannelReconnectAction extends GGTestActionWithoutResponse {
    private readonly reconnect: () => void;

    constructor(ctx: GGContext, label: string, reconnect: () => void) {
        super(ctx, {message: `[reconnect ${label}]`});
        this.reconnect = reconnect;
    }

    protected async executeAction(): Promise<tActionRawData> {
        this.reconnect();
        return undefined as tActionRawData;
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

    public get snapshot(): unknown {
        return this.snapshots[this.snapshots.length - 1];
    }

    constructor(runner: GGTestRunner, client: GGChannelClient, channel: GGChannel<any, any, any, any>, ctx: GGContext) {
        this.runner = runner;
        this.client = client;
        this.channel = channel;
        this.ctx = ctx;
        this.expect = {};
        for (const event of ["snapshot", ...Object.keys(channel.events.methods)]) {
            Object.defineProperty(this.expect, event, {
                get: () => new GGMockWith(FeedEventInterceptor, {feed: this, event, label: `${channel.name}.${event}`}),
                enumerable: true,
            });
        }
        client.onConnection(state => this.connections.push(state));
    }

    public onSnapshot(data: unknown): void {
        this.snapshots.push(data);
        this.notify("snapshot", data);
    }

    public onError(error: ERROR<any, any>): void {
        this.error = error;
    }

    public onEvent(event: string, data: unknown): void {
        this.received.push({event, data});
        this.notify(event, data);
    }

    public reconnect(): GGChannelReconnectAction {
        return new GGChannelReconnectAction(this.ctx, this.channel.name, () => this.client.reconnect());
    }

    private notify(event: string, data: unknown): void {
        for (const interceptor of this.interceptors) {
            if (interceptor.event !== event) continue;
            interceptor.onRequest(data).catch(() => {
                // Kept on the interceptor (.times(0) matched): its action or GGTest.waitFor reports it.
            });
        }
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
    private matched = 0;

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

    /**
     * A stream carries other states too: what doesn't match is skipped, not a failure. Once met, later matches are
     * ignored, so a wait doesn't fail on one arriving before it is released.
     */
    public override async onRequest(body: unknown): Promise<unknown> {
        if (!this.matches(body)) {
            this.skipped.push(body);
            return undefined;
        }
        if (this.times.min > 0 && this.matched >= this.times.min) return undefined;
        this.matched++;
        return super.onRequest(body);
    }

    public override validate(): void {
        try {
            super.validate();
        } catch (error) {
            if (this.matched >= this.times.min) throw error;
            throw new GGTestError({
                context: this.label,
                test: `${this.matched} of ${this.times.min} expected matched`,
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
