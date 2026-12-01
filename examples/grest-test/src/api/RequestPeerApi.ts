import {GGRpc, GGHttpSchema} from "@grest-ts/http"
import {GGContractClass, IsObject, IsString} from "@grest-ts/schema"

export const RequestPeerContract = new GGContractClass("RequestPeer", {
    whoAmI: {
        success: IsObject({peerAddress: IsString.orUndefined, userAgent: IsString.orUndefined, forwardedFor: IsString.orUndefined}),
    },
})

export const RequestPeerApi = new GGHttpSchema({
    contract: RequestPeerContract,
    pathPrefix: "api/request-peer",
    routes: {
        whoAmI: GGRpc.GET("who-am-i"),
    },
})
