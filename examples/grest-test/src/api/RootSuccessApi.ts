import {GGRpc, GGHttpSchema} from "@grest-ts/http"
import {GGContractClass, IsBoolean, IsNumber, IsString} from "@grest-ts/schema"

/** Methods whose whole success is a falsy value: the response must still carry it. */
export const RootSuccessContract = new GGContractClass("RootSuccess", {
    zero: {success: IsNumber},
    no: {success: IsBoolean},
    empty: {success: IsString},
    nothing: {success: IsString.orNull},
})

export const RootSuccessApi = new GGHttpSchema({
    contract: RootSuccessContract,
    pathPrefix: "api/root-success",
    routes: {
        zero: GGRpc.GET("zero"),
        no: GGRpc.GET("no"),
        empty: GGRpc.GET("empty"),
        nothing: GGRpc.GET("nothing"),
    },
})
