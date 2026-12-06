import {GGRpc, GGHttpSchema} from "@grest-ts/http"
import {GGContractClass, IsNumber, IsObject, IsString} from "@grest-ts/schema"

// Fixture for the request body-size-limit transport feature:
// - echoDefault uses the transport default cap (DEFAULT_MAX_BODY_BYTES)
// - echoSmall tightens it via per-route maxBodyBytes
// - echoBig raises it via per-route maxBodyBytes
// - ping takes no input, so its body is never read
export const BodyLimitContract = new GGContractClass("BodyLimit", {
    echoDefault: {
        input: IsObject({data: IsString}),
        success: IsNumber,
    },
    echoSmall: {
        input: IsObject({data: IsString}),
        success: IsNumber,
        maxBodyBytes: 1024,
    },
    echoBig: {
        input: IsObject({data: IsString}),
        success: IsNumber,
        maxBodyBytes: 4 * 1024 * 1024,
    },
    ping: {
        success: IsString,
    },
})

export const BodyLimitApi = new GGHttpSchema({
    contract: BodyLimitContract,
    pathPrefix: "api/body-limit",
    routes: {
        echoDefault: GGRpc.POST("echo-default"),
        echoSmall: GGRpc.POST("echo-small"),
        echoBig: GGRpc.POST("echo-big"),
        ping: GGRpc.POST("ping"),
    },
})
