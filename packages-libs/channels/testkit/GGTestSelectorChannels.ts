import {GGContext} from "@grest-ts/context";
import type {IPCClientRequest} from "@grest-ts/ipc";
import {GGTestActionWithoutResponse, GGTestSelector, GGTestSelectorExtension, type GGTestRuntime, type RuntimeConstructor, type tActionRawData} from "@grest-ts/testkit";
import type {GGChannel} from "../src/channel/GGChannel";
import type {GGChannelFrame, GGChannelKey} from "../src/channel/frames";
import {GGChannelsIPC} from "./GGChannelsIPC";

/** `t.channels` / `t.socket[1].channels`: channel controls for the selected runtimes. */
export class GGTestSelectorChannels extends GGTestSelectorExtension {

    public static readonly PROPERTY_NAME = "channels";

    /** Publish from the test through a channel server of the selected runtimes, as a service would. */
    public publish(frames: GGChannelFrame[]): GGChannelsTestAction {
        return new GGChannelsTestAction("[Channels publish]", frames, async () => {
            for (const runtime of this.runtimes) {
                if (await this.send(runtime, GGChannelsIPC.worker.publish, {frames})) return;
            }
            throw new Error("t.channels.publish: no selected runtime serves channels");
        });
    }

    /**
     * As if the bus lost messages on the selected runtimes: their subscriptions resync. All of them; one channel's
     * (`gap(OrderListChannel)`); or one key's (`gap(OrderListChannel, {tenant, listId})`). Fails if none was reached.
     */
    public gap<C extends GGChannel<any, any, any, any>>(channel?: C, ...key: [] | Parameters<C["keyOf"]>): GGChannelsTestAction {
        const target = channel && {
            channel: channel.name,
            key: key.length || channel.key === undefined ? (channel.keyOf as (...args: unknown[]) => GGChannelKey).apply(channel, key) : undefined,
        };
        return new GGChannelsTestAction("[Channels gap]", target, async () => {
            const signalled = await Promise.all(this.runtimes.map(runtime => this.send(runtime, GGChannelsIPC.worker.gap, target ?? {})));
            if (signalled.every(count => count === 0)) {
                throw new Error(`t.channels.gap: no subscription${channel ? ` of ${channel.name}` : ""} on the selected runtimes`);
            }
        });
    }

    private send<P, R>(runtime: GGTestRuntime, request: IPCClientRequest<P, R>, payload: P): Promise<R> {
        return this.runner.ipcServer.sendFrameworkMessage(runtime.runtimeId, request, payload);
    }
}

/** A test action of `t.channels` and channel feeds: runs when awaited, and takes `.waitFor()` / `.with()`. */
export class GGChannelsTestAction extends GGTestActionWithoutResponse {

    private readonly run: () => Promise<void>;

    constructor(message: string, request: unknown, run: () => Promise<void>, ctx = new GGContext("GGTestChannels")) {
        super(ctx, {message, request});
        this.run = run;
    }

    protected async executeAction(): Promise<tActionRawData> {
        await this.run();
        return undefined;
    }
}

declare module "@grest-ts/testkit" {
    interface SelectorExtensions<T extends RuntimeConstructor[]> {
        channels: GGTestSelectorChannels
    }
}

GGTestSelector.addExtension(GGTestSelectorChannels);
