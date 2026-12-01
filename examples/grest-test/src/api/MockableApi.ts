import {GGRpc, GGHttpSchema} from "@grest-ts/http"
import {GGContractClass, IsNumber, IsObject, IsString} from "@grest-ts/schema"

export const MockableContract = new GGContractClass("MockableApi", {
    lookup: {
        input: IsObject({id: IsString}),
        success: IsString,
    },
    tagged: {
        input: IsObject({id: IsString, tag: IsString}),
        success: IsString,
    },
    pair: {
        input: IsObject({id: IsString, count: IsNumber}),
        success: IsString,
    },
    optional: {
        input: IsObject({id: IsString, tag: IsString.orUndefined}),
        success: IsString,
    },
    named: {
        input: IsObject({id: IsString}),
        success: IsString,
    },
    field: {
        input: IsObject({id: IsString, count: IsNumber}),
        success: IsString,
    },
    refuse: {
        input: IsObject({reason: IsString}),
        success: IsString,
    },
})

export const MockableApi = new GGHttpSchema({
    contract: MockableContract,
    pathPrefix: "api/mockable",
    routes: {
        lookup: GGRpc.POST("lookup"),
        tagged: GGRpc.POST("tagged"),
        pair: GGRpc.POST("pair"),
        optional: GGRpc.POST("optional"),
        named: GGRpc.POST("named"),
        field: GGRpc.POST("field"),
        refuse: GGRpc.POST("refuse"),
    },
})
