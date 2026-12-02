import {IPCClient, IPCServer} from "@grest-ts/ipc";
import type {GGChannelBusMessage} from "../src/bus/GGChannelBus";
import type {GGChannelFrame, GGChannelKey} from "../src/channel/frames";

export const GGChannelsIPC = {
    test: {
        subscribe: IPCServer.defineRequest<{runtimeId: string, subject: string}, void>("channels/subscribe"),
        unsubscribe: IPCServer.defineRequest<{runtimeId: string, subject: string}, void>("channels/unsubscribe"),
        publish: IPCServer.defineRequest<{subject: string, message: GGChannelBusMessage}, void>("channels/publish"),
    },
    worker: {
        deliver: IPCClient.defineRequest<{subject: string, message: GGChannelBusMessage}, void>("channels/deliver"),
        gap: IPCClient.defineRequest<{channel?: string, key?: GGChannelKey}, number>("channels/gap"),
        address: IPCClient.defineRequest<void, {host: string, port: number}[]>("channels/address"),
        publish: IPCClient.defineRequest<{frames: GGChannelFrame[]}, boolean>("channels/publish-frames"),
    },
};
