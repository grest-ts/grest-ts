import {GGHttpSchema, GGRpc} from "@grest-ts/http"
import {GG_NO_PERMISSIONS, GGContractClass, IsString, NOT_AUTHORIZED} from "@grest-ts/schema"
import {GGServiceIdentityWire} from "@grest-ts/service-auth-aws"

export const TARGET_WIRE = new GGServiceIdentityWire("target")
export const TARGET_ADMIN_WIRE = new GGServiceIdentityWire("target", "target-admin")

const whoAmI = {success: IsString, errors: [NOT_AUTHORIZED], permission: GG_NO_PERMISSIONS}

export const ServiceIdentityApi = new GGHttpSchema({
    contract: new GGContractClass("ServiceIdentityApi", {whoAmI}),
    pathPrefix: "internal/service-identity",
    use: [TARGET_WIRE],
    routes: {whoAmI: GGRpc.GET("who")},
})

export const ServiceIdentityAdminApi = new GGHttpSchema({
    contract: new GGContractClass("ServiceIdentityAdminApi", {whoAmI}),
    pathPrefix: "internal/service-identity-admin",
    use: [TARGET_ADMIN_WIRE],
    routes: {whoAmI: GGRpc.GET("who")},
})

const call = {success: IsString, errors: [NOT_AUTHORIZED], permission: GG_NO_PERMISSIONS}

export const ServiceIdentityCallerApi = new GGHttpSchema({
    contract: new GGContractClass("ServiceIdentityCallerApi", {
        asHub: call,
        asHubToAdmin: call,
        asAdminToAdmin: call,
        asStranger: call,
        asUnknownCredentials: call,
        hubHeader: call,
        hubHeaderForOther: call,
    }),
    pathPrefix: "api/service-identity-caller",
    routes: {
        asHub: GGRpc.GET("hub"),
        asHubToAdmin: GGRpc.GET("hub-admin"),
        asAdminToAdmin: GGRpc.GET("admin-admin"),
        asStranger: GGRpc.GET("stranger"),
        asUnknownCredentials: GGRpc.GET("unknown"),
        hubHeader: GGRpc.GET("hub-header"),
        hubHeaderForOther: GGRpc.GET("hub-header-other"),
    },
})
