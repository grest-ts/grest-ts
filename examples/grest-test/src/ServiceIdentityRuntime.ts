import {GGConfig, GGConfigLocator, GGConfigStoreLocal, GGResource, GGSecret, createLocalConfig} from "@grest-ts/config"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {GG_SERVICE_CALLER, GGFakeSts, GGServiceIdentity, GGServiceIdentityConfig, type GGFakeStsIdentity} from "@grest-ts/service-auth-aws"
import {ServiceIdentityAdminApi, ServiceIdentityApi, ServiceIdentityCallerApi, TARGET_ADMIN_WIRE, TARGET_WIRE} from "./api/ServiceIdentityApi"

export const STS_REGION = "eu-test-1"
/** The fake STS the test starts; its endpoint reaches compose() through this variable. */
export const FAKE_STS_ENV = "SERVICE_IDENTITY_TEST_STS"

export const IDENTITIES = {hub: GGFakeSts.identityFor("hub-role"), admin: GGFakeSts.identityFor("admin-role"), stranger: GGFakeSts.identityFor("stranger-role")}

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
        const sts = {region: STS_REGION, endpoint: process.env[FAKE_STS_ENV]}
        const as = (i: GGFakeStsIdentity) => ({sts, credentials: {accessKeyId: i.accessKeyId, secretAccessKey: i.secretAccessKey}, callers: undefined})
        const config = ServiceIdentityTestConfig
        new GGConfigLocator(config)
            .add([GGSecret, GGResource], new GGConfigStoreLocal(config, createLocalConfig(config, {
                target: {sts, credentials: undefined, callers: {[IDENTITIES.hub.roleArn]: "hub", [IDENTITIES.admin.roleArn]: "admin"}},
                hub: as(IDENTITIES.hub),
                admin: as(IDENTITIES.admin),
                stranger: as(IDENTITIES.stranger),
                unknown: {sts, credentials: {accessKeyId: "AKIANOBODY", secretAccessKey: "nobody"}, callers: undefined},
            })))

        const target = new GGServiceIdentity(config.target)
        target.verify(TARGET_WIRE, ["hub", "admin"])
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
