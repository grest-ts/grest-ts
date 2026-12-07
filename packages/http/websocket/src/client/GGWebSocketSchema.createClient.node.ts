/**
 * Node half of websocket clients: resolve the base URL of URL-less clients through
 * @grest-ts/discovery, and dial unix sockets. Node-only — keeps the (node-only) discovery
 * package and `net` out of the browser bundle. The discovery import stays dynamic so it
 * remains an optional integration, not a hard dependency of @grest-ts/websocket.
 */
import {connect} from "node:net"
import {_registerWsDiscoveryUrlResolver} from "./wsDiscovery"
import {_registerUnixConnect} from "../adapter/NodeSocketAdapter"

_registerUnixConnect(socketPath => connect(socketPath))

_registerWsDiscoveryUrlResolver(async (apiName: string): Promise<string> => {
    const {GG_DISCOVERY} = await import("@grest-ts/discovery")
    return GG_DISCOVERY.get().discoverApi(apiName)
})
