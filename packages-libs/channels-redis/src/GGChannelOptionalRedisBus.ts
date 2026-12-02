import {
    GGChannelMemoryBus,
    type GGChannelBus,
    type GGChannelBusHandlers,
    type GGChannelBusMessage,
    type GGChannelBusSubscription,
} from "@grest-ts/channels";
import {GGLocator, GGLocatorServiceType} from "@grest-ts/locator";
import {GGChannelRedisBus, type GGChannelRedisBusConfig} from "./GGChannelRedisBus";
import type {GGChannelRedisConfig} from "./GGChannelRedisConfig";

/**
 * Redis when it is configured, otherwise the in-process memory bus: chosen at `start()`, when config has loaded.
 * Subscriptions made before that (a channel server built in `compose()`) move to the chosen bus.
 */
export class GGChannelOptionalRedisBus implements GGChannelBus {

    private readonly config: () => GGChannelRedisBusConfig | undefined;
    private bus?: GGChannelBus;
    private readonly pending = new Set<PendingSubscription>();
    private readonly ready: Promise<void>;
    private readonly chosen: () => void;

    /** A `GGChannelRedisConfig` (the runtime starts and closes the bus), or a function read at `start()`; undefined means no Redis. */
    constructor(config: GGChannelRedisConfig | (() => GGChannelRedisBusConfig | undefined)) {
        if (typeof config === "function") {
            this.config = config;
        } else {
            this.config = () => config.connection();
            GGLocator.getScope().setWithLifecycle(config.token, this, {
                type: GGLocatorServiceType.DATABASE,
                start: () => this.start(),
                teardown: () => this.close(),
            });
        }
        let chosen = () => undefined as void;
        this.ready = new Promise<void>(resolve => { chosen = resolve; });
        this.chosen = chosen;
    }

    public async start(): Promise<void> {
        if (this.bus) return;
        const config = this.config();
        const bus = config ? new GGChannelRedisBus(config) : new GGChannelMemoryBus();
        this.bus = bus;
        for (const pending of this.pending) pending.attach(bus);
        this.pending.clear();
        this.chosen();
        if (bus instanceof GGChannelRedisBus) await bus.start();
    }

    public async close(): Promise<void> {
        if (this.bus instanceof GGChannelRedisBus) await this.bus.close();
    }

    public async publish(subject: string, message: GGChannelBusMessage): Promise<void> {
        if (!this.bus) throw new Error("GGChannelOptionalRedisBus is not started");
        await this.bus.publish(subject, message);
    }

    public subscribe(subject: string, handlers: GGChannelBusHandlers): GGChannelBusSubscription {
        if (this.bus) return this.bus.subscribe(subject, handlers);
        const pending = new PendingSubscription(subject, handlers, () => this.pending.delete(pending));
        this.pending.add(pending);
        return {
            whenLive: () => this.ready.then(() => pending.whenLive()),
            close: () => pending.close(),
        };
    }
}

class PendingSubscription {
    private inner?: GGChannelBusSubscription;
    private closed = false;
    private readonly subject: string;
    private readonly handlers: GGChannelBusHandlers;
    private readonly forget: () => void;

    constructor(subject: string, handlers: GGChannelBusHandlers, forget: () => void) {
        this.subject = subject;
        this.handlers = handlers;
        this.forget = forget;
    }

    public attach(bus: GGChannelBus): void {
        if (!this.closed) this.inner = bus.subscribe(this.subject, this.handlers);
    }

    public whenLive(): Promise<void> {
        if (!this.inner) return Promise.reject(new Error(`Channel bus subscription of "${this.subject}" was closed`));
        return this.inner.whenLive();
    }

    public close(): void {
        this.closed = true;
        this.forget();
        this.inner?.close();
    }
}
