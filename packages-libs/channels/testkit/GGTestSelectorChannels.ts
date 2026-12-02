import {GGContext} from "@grest-ts/context";
import {GGTestAction, GGTestSelector, GGTestSelectorExtension, type RuntimeConstructor, type tActionRawData} from "@grest-ts/testkit";
import type {GGChannelFrame} from "../src/channel/frames";
import {GGChannelsTestBus} from "./GGChannelsTestBus";

/** `t.channels` / `t.socket[1].channels`: channel controls for the selected runtimes. */
export class GGTestSelectorChannels extends GGTestSelectorExtension {

    public static readonly PROPERTY_NAME = "channels";

    /** Publish from the test through a channel server of the selected runtimes, as a service would. */
    public publish(frames: GGChannelFrame[]): GGChannelsTestAction {
        return new GGChannelsTestAction("[Channels publish]", frames, () => this.bus().publish(frames, this.runtimeIds()));
    }

    /** As if the bus lost messages on the selected runtimes: their subscriptions of `subject` (all when omitted) resync. */
    public gap(subject?: string): GGChannelsTestAction {
        return new GGChannelsTestAction("[Channels gap]", subject, () => this.bus().gap(subject, this.runtimeIds()));
    }

    private bus(): GGChannelsTestBus {
        return this.runner.getExtensionInstance(GGChannelsTestBus);
    }

    private runtimeIds(): Set<string> {
        return new Set(this.runtimes.map(runtime => runtime.runtimeId));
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
