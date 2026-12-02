import {GGChannelRemotePublisher, GGChannelRouter} from "@grest-ts/channels"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {ChannelBackchannelApi, ChannelNotifyApi, ChannelUser, OrdersApi} from "../api/ChannelsExampleApi"
import {presentChannelsSecret, useChannelsConfig} from "./ChannelsConfig"
import {orderChannels, OrdersApiImpl, OrderStore} from "./OrdersService"

/** Owns the orders: serves the app API, publishes over HTTP to the socket service, answers its backchannel. */
export class ChannelsAppRuntime extends GGRuntime {
    public static readonly NAME = "channelsApp"

    protected compose(): void {
        useChannelsConfig()
        const store = new OrderStore()
        const router = new GGChannelRouter<ChannelUser>(orderChannels(store))
        const notify = ChannelNotifyApi.createClient({wires: [presentChannelsSecret()]})
        new GGHttp(new GGHttpServer())
            .http(OrdersApi, new OrdersApiImpl(store, new GGChannelRemotePublisher(frames => notify.publish({frames}))))
            .http(ChannelBackchannelApi, {
                resolve: ({channel, params, user}) => router.resolve(channel, params, user),
                snapshot: async ({channel, key}) => ({snapshot: await router.snapshot(channel, key)}),
            })
    }
}

ChannelsAppRuntime.cli(import.meta.url).then()
