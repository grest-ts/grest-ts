import {GGHttpSchema, GGRpc} from "@grest-ts/http"
import {ERROR, GGContractClass, IsArray, IsNumber, IsObject, IsString} from "@grest-ts/schema"

export const STORE_REFUSED = ERROR.badRequest("STORE_REFUSED", IsObject({reason: IsString}))

export const IsStoredNote = IsObject({text: IsString, by: IsString})

export const TargetingStoreContract = new GGContractClass("TargetingStoreApi", {
    save: {
        input: IsObject({text: IsString}),
        success: IsStoredNote,
    },
    stamp: {
        success: IsString,
    },
    find: {
        input: IsObject({id: IsString, tag: IsString}),
        success: IsString,
    },
    refuse: {
        errors: [STORE_REFUSED],
    },
})

export const TargetingStoreApi = new GGHttpSchema({
    contract: TargetingStoreContract,
    pathPrefix: "api/targeting-store",
    routes: {
        save: GGRpc.POST("save"),
        stamp: GGRpc.POST("stamp"),
        find: GGRpc.GET("find/:id"),
        refuse: GGRpc.POST("refuse"),
    },
})

export const TargetingGatewayContract = new GGContractClass("TargetingGatewayApi", {
    save: {
        input: IsObject({text: IsString, times: IsNumber}),
        success: IsArray(IsString),
    },
    saveAndStamp: {
        input: IsObject({text: IsString}),
        success: IsString,
    },
    stamp: {
        input: IsObject({times: IsNumber}),
        success: IsArray(IsString),
    },
    find: {
        input: IsObject({id: IsString, tag: IsString}),
        success: IsString,
    },
    refuse: {
        success: IsString,
    },
    ack: {
        input: IsObject({text: IsString}),
    },
    acks: {
        success: IsArray(IsString),
    },
})

export const TargetingGatewayApi = new GGHttpSchema({
    contract: TargetingGatewayContract,
    pathPrefix: "api/targeting-gateway",
    routes: {
        save: GGRpc.POST("save"),
        saveAndStamp: GGRpc.POST("save-and-stamp"),
        stamp: GGRpc.POST("stamp"),
        find: GGRpc.POST("find"),
        refuse: GGRpc.POST("refuse"),
        ack: GGRpc.POST("ack"),
        acks: GGRpc.POST("acks"),
    },
})
