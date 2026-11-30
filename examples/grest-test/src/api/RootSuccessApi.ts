import {GGRpc, GGHttpSchema} from "@grest-ts/http"
import {GGContractClass, IsBoolean, IsNumber, IsString, SERVER_ERROR} from "@grest-ts/schema"

/** Methods whose whole success is a falsy value: the response must still carry it. */
export const RootSuccessContract = new GGContractClass("RootSuccess", {
    zero: {success: IsNumber, errors: [SERVER_ERROR]},
    no: {success: IsBoolean, errors: [SERVER_ERROR]},
    empty: {success: IsString, errors: [SERVER_ERROR]},
    nothing: {success: IsString.orNull, errors: [SERVER_ERROR]},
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
