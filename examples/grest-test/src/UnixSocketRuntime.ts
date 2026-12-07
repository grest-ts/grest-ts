import {tmpdir} from "os"
import {join} from "path"
import {GGChannelMemoryBus, GGChannelServer} from "@grest-ts/channels"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGLocatorKey} from "@grest-ts/locator"
import {GGRuntime} from "@grest-ts/runtime"
import {testable} from "@grest-ts/testkit-runtime"
import {CHANNEL_CLIENT_TOKEN, CHANNEL_USER, ChannelSocket, OrdersApi, type Order} from "./api/ChannelsExampleApi"
import {ClientTestSocketApi} from "./api/ClientTestSocketApi"
import {RawEchoApi} from "./api/RawEchoApi"
import {orderChannels, OrdersApiImpl, OrderStore} from "./channels/OrdersService"
import {ClientTestSocketService} from "./services/ClientTestSocketService"
import {RawEchoService} from "./services/RawEchoService"

// The test and the runtime's worker thread share the process, so both derive the same paths.
export const ORDERS_SOCKET_PATH = join(tmpdir(), `grest-unix-${process.pid}-orders.sock`)
export const ECHO_SOCKET_PATH = join(tmpdir(), `grest-unix-${process.pid}-echo.sock`)

/** A contract, a channel server and sockets on two unix sockets, with no TCP port. */
export class UnixSocketRuntime extends GGRuntime {
    public static readonly NAME = "unixSocket"

    protected compose(): void {
        const store = new OrderStore()
        const channels = new GGChannelServer({
            bus: new GGChannelMemoryBus(),
            channels: orderChannels(store),
            principal: () => CHANNEL_USER.assert(),
        })
        new GGHttp(new GGHttpServer({socketPath: ORDERS_SOCKET_PATH, socketMode: 0o600}))
            .http(OrdersApi, new OrdersApiImpl(store, channels))
            .channels(ChannelSocket, channels)
        new GGHttp(new GGHttpServer({key: new GGLocatorKey("echo-http-server"), socketPath: ECHO_SOCKET_PATH}))
            .ws(ClientTestSocketApi, new ClientTestSocketService().handleConnection)
            .wsRaw(RawEchoApi, new RawEchoService().handleConnection)
        new UnixOrdersCaller()
    }
}

/** A runtime's own client to a unix socket, as one service calls another on the same machine. */
@testable
export class UnixOrdersCaller {
    private readonly orders = OrdersApi.createClient({url: "http://localhost", connectionSettings: {socketPath: ORDERS_SOCKET_PATH}})

    public create = async ({user, title}: {user: string, title: string}): Promise<Order> => {
        CHANNEL_CLIENT_TOKEN.set(user)
        return await this.orders.create({listId: 2, title})
    }
}

UnixSocketRuntime.cli(import.meta.url).then()
