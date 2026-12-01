import {GGRpc, GGHttpSchema} from "@grest-ts/http"
import {GGContractClass, IsBoolean, IsObject, GG_NO_PERMISSIONS } from "@grest-ts/schema";

// ---------------------------------------------------------
// Type Schemas
// ---------------------------------------------------------

export const IsStatusResponse = IsObject({
    status: IsBoolean
})

// ---------------------------------------------------------
// Contract
// ---------------------------------------------------------

export const PurePublicApiContract = new GGContractClass("PurePublicApi", {
    status: {
        success: IsStatusResponse,
        permission: GG_NO_PERMISSIONS
    }
})

export const StatusApi = new GGHttpSchema({
    contract: PurePublicApiContract,
    pathPrefix: "status",
    routes: {
        status: GGRpc.GET("status")
    }
})
