import {GGConfig, GGConfigLocator, GGConfigStoreLocal, GGResource, GGSecret, createLocalConfig} from "@grest-ts/config"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {GG_SERVICE_CALLER, GGFakeSts, GGServiceIdentity, GGServiceIdentityConfig} from "@grest-ts/service-auth-aws"
import {ServiceIdentityAdminApi, ServiceIdentityApi, ServiceIdentityCallerApi, TARGET_ADMIN_WIRE, TARGET_WIRE} from "./api/ServiceIdentityApi"

const ServiceIdentityTestConfig = GGConfig.define("/service_identity_test/", () => ({
    target: new GGServiceIdentityConfig("target"),
    hub: new GGServiceIdentityConfig("hub"),
    admin: new GGServiceIdentityConfig("admin"),
    stranger: new GGServiceIdentityConfig("stranger"),
    unknown: new GGServiceIdentityConfig("unknown"),
}))

export class ServiceIdentityRuntime extends GGRuntime {
    public static readonly NAME = "service-identity"

    protected compose(): void {
        const local = GGFakeSts.local
        const config = ServiceIdentityTestConfig
        new GGConfigLocator(config)
            .add([GGSecret, GGResource], new GGConfigStoreLocal(config, createLocalConfig(config, {
                target: {...local("target-role", {"hub-role": "hub", "admin-role": "admin"}), credentials: undefined},
                hub: local("hub-role"),
                admin: local("admin-role"),
                stranger: local("stranger-role"),
                unknown: {...local("nobody"), credentials: {accessKeyId: "AKIANOBODY", secretAccessKey: "nobody"}},
            })))

        const target = new GGServiceIdentity(config.target)
        target.verify(TARGET_WIRE)
        target.verify(TARGET_ADMIN_WIRE, ["admin"])
        const hub = new GGServiceIdentity(config.hub)
        const admin = new GGServiceIdentity(config.admin)
        const client = (identity: GGServiceIdentity) => ServiceIdentityApi.createClient({wires: [identity.attach(TARGET_WIRE)]})
        const adminClient = (identity: GGServiceIdentity) => ServiceIdentityAdminApi.createClient({wires: [identity.attach(TARGET_ADMIN_WIRE)]})

        const whoAmI = async () => GG_SERVICE_CALLER.assert()
        new GGHttp(new GGHttpServer())
            .http(ServiceIdentityApi, {whoAmI})
            .http(ServiceIdentityAdminApi, {whoAmI})
            .http(ServiceIdentityCallerApi, {
                asHub: async () => await client(hub).whoAmI(),
                asHubToAdmin: async () => await adminClient(hub).whoAmI(),
                asAdminToAdmin: async () => await adminClient(admin).whoAmI(),
                asStranger: async () => await client(new GGServiceIdentity(config.stranger)).whoAmI(),
                asUnknownCredentials: async () => await client(new GGServiceIdentity(config.unknown)).whoAmI(),
                hubHeader: async () => await hub.sign(TARGET_WIRE.audience),
                hubHeaderForOther: async () => await hub.sign("other"),
            })
    }
}

ServiceIdentityRuntime.cli(import.meta.url)
