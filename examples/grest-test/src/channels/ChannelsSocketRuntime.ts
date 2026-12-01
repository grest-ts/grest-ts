import {GGChannelServer} from "@grest-ts/channels"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {CHANNEL_USER, ChannelBackchannelApi, ChannelNotifyApi, ChannelSocket} from "../api/ChannelsExampleApi"
import {ChannelsConfig, presentChannelsSecret, useChannelsConfig} from "./ChannelsConfig"

/**
 * Holds the browser sockets and knows no channel schemas. Several instances need Redis configured for the bus; without
 * it the bus is in memory (under GGTest, shared by the test runner).
 */
export class ChannelsSocketRuntime extends GGRuntime {
    public static readonly NAME = "channelsSocket"

    protected compose(): void {
        useChannelsConfig()
        const backchannel = ChannelBackchannelApi.createClient({wires: [presentChannelsSecret()]})
        const channels = new GGChannelServer({
            bus: ChannelsConfig.bus.newBus(),
            resolve: (channel, params) => backchannel.resolve({channel, params, user: CHANNEL_USER.assert()}),
            snapshot: async (channel, key) => (await backchannel.snapshot({channel, key})).snapshot,
            teardownSpreadMs: 200,
            limits: {resyncSpreadMs: 50},
        })
        new GGHttp(new GGHttpServer())
            .channels(ChannelSocket, channels)
            .http(ChannelNotifyApi, {publish: async ({frames}) => channels.publish(frames)})
    }
}

ChannelsSocketRuntime.cli(import.meta.url).then()
