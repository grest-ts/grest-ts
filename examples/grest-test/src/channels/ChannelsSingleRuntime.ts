import {GGChannelMemoryBus, GGChannelServer} from "@grest-ts/channels"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {
    CHANNEL_USER,
    ChannelSocket,
    OrdersApi,
} from "../api/ChannelsExampleApi"
import {OrderChannelHooks, OrdersApiImpl, OrderStore} from "./OrdersService"

/** Everything in one process: in-process hooks, publishing straight to the channel server. */
export class ChannelsSingleRuntime extends GGRuntime {
    public static readonly NAME = "channelsSingle"

    protected compose(): void {
        const store = new OrderStore()
        const hooks = new OrderChannelHooks(store)
        const channels = new GGChannelServer({
            bus: new GGChannelMemoryBus(),
            resolve: (channel, params) => hooks.resolve(channel, params, CHANNEL_USER.assert()),
            snapshot: hooks.snapshot,
        })
        new GGHttp(new GGHttpServer())
            .channels(ChannelSocket, channels)
            .http(OrdersApi, new OrdersApiImpl(store, frames => channels.publish(frames)))
    }
}

ChannelsSingleRuntime.cli(import.meta.url).then()
