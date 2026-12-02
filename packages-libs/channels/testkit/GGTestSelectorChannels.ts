import {GGContext} from "@grest-ts/context";
import type {IPCClientRequest} from "@grest-ts/ipc";
import {GGTestAction, GGTestSelector, GGTestSelectorExtension, type GGTestRuntime, type RuntimeConstructor, type tActionRawData} from "@grest-ts/testkit";
import type {GGChannelFrame} from "../src/channel/frames";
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

    /** As if the bus lost messages on the selected runtimes: their subscriptions of `subject` (all when omitted) resync. */
    public gap(subject?: string): GGChannelsTestAction {
        return new GGChannelsTestAction("[Channels gap]", subject, async () => {
            await Promise.all(this.runtimes.map(runtime => this.send(runtime, GGChannelsIPC.worker.gap, {subject})));
        });
    }

    private send<P, R>(runtime: GGTestRuntime, request: IPCClientRequest<P, R>, payload: P): Promise<R> {
        return this.runner.ipcServer.sendFrameworkMessage(runtime.runtimeId, request, payload);
    }
}

export class GGChannelsTestAction extends GGTestAction<void> {

    private readonly run: () => Promise<void>;

    constructor(message: string, request: unknown, run: () => Promise<void>) {
        super(new GGContext("GGTestChannels"), {noResponse: true, logData: {message, request}});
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
