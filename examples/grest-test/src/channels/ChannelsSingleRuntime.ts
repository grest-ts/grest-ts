import {GGChannelMemoryBus, GGChannelServer} from "@grest-ts/channels"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {CHANNEL_USER, ChannelSocket, OrdersApi} from "../api/ChannelsExampleApi"
import {orderChannels, OrdersApiImpl, OrderStore} from "./OrdersService"

/** Everything in one process: each channel's typed handler answers in-process, and the service publishes directly. */
export class ChannelsSingleRuntime extends GGRuntime {
    public static readonly NAME = "channelsSingle"

    protected compose(): void {
        const store = new OrderStore()
        const channels = new GGChannelServer({
            bus: new GGChannelMemoryBus(),
            channels: orderChannels(store),
            principal: () => CHANNEL_USER.assert(),
        })
        new GGHttp(new GGHttpServer())
            .channels(ChannelSocket, channels)
            .http(OrdersApi, new OrdersApiImpl(store, frames => channels.publish(frames)))
    }
}

ChannelsSingleRuntime.cli(import.meta.url).then()
