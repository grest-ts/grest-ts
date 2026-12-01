import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {
    ChannelBackchannelApi,
    ChannelNotifyApi,
    OrdersApi,
} from "../api/ChannelsExampleApi"
import {OrderChannelHooks, OrdersApiImpl, OrderStore} from "./OrdersService"

/** Owns the orders: serves the app API, publishes over HTTP to the socket service, answers its backchannel. */
export class ChannelsAppRuntime extends GGRuntime {
    public static readonly NAME = "channelsApp"

    protected compose(): void {
        const store = new OrderStore()
        const hooks = new OrderChannelHooks(store)
        const notify = ChannelNotifyApi.createClient()
        new GGHttp(new GGHttpServer())
            .http(OrdersApi, new OrdersApiImpl(store, async frames => { await notify.publish({frames}) }))
            .http(ChannelBackchannelApi, {
                resolve: async ({channel, params, user}) => {
                    const {key, tags} = await hooks.resolve(channel, params, user)
                    return {key, tags: tags ?? {}}
                },
                snapshot: async ({channel, key}) => ({snapshot: await hooks.snapshot(channel, key)}),
            })
    }
}

ChannelsAppRuntime.cli(import.meta.url).then()
