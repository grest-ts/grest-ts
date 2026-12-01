import {GGRpc, GGHttpSchema} from "@grest-ts/http"
import {GGContractClass, IsObject, IsString, IsNumber} from "@grest-ts/schema"

export const IsHealthResponse = IsObject({
    status: IsString,
    version: IsString,
    activeSessions: IsNumber,
    uptime: IsNumber,
    idleSeconds: IsNumber,
})

export type HealthResponse = typeof IsHealthResponse.infer

export const HealthApiContract = new GGContractClass("HealthApi", {
    health: {
        success: IsHealthResponse,
    }
})

export const HealthApi = new GGHttpSchema({
    contract: HealthApiContract,
    pathPrefix: "api",
    routes: {
        health: GGRpc.GET("health"),
    },
})
