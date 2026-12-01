import {GGChannelMemoryBus, GGChannelServer} from "@grest-ts/channels"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {
    CHANNEL_USER,
    ChannelBackchannelApi,
    ChannelNotifyApi,
    ChannelSocket,
} from "../api/ChannelsExampleApi"

/** Holds the browser sockets; knows no channel schemas. Run several: the bus connects them. */
export class ChannelsSocketRuntime extends GGRuntime {
    public static readonly NAME = "channelsSocket"

    protected compose(): void {
        const backchannel = ChannelBackchannelApi.createClient()
        const channels = new GGChannelServer({
            bus: new GGChannelMemoryBus(),
            resolve: (channel, params) => backchannel.resolve({channel, params, user: CHANNEL_USER.assert()}),
            snapshot: async (channel, key) => (await backchannel.snapshot({channel, key})).snapshot,
            limits: {resyncSpreadMs: 50},
        })
        new GGHttp(new GGHttpServer())
            .channels(ChannelSocket, channels)
            .http(ChannelNotifyApi, {publish: async ({frames}) => channels.publish(frames)})
    }
}

ChannelsSocketRuntime.cli(import.meta.url).then()
