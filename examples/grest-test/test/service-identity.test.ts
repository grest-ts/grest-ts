import {callOn, GGTest} from "@grest-ts/testkit"
import {GGContext} from "@grest-ts/context"
import {NOT_AUTHORIZED} from "@grest-ts/schema"
import {GGFakeSts} from "@grest-ts/service-auth-aws"
import {ServiceIdentityRuntime} from "../src/ServiceIdentityRuntime"
import {ServiceIdentityApi, ServiceIdentityCallerApi, TARGET_WIRE} from "../src/api/ServiceIdentityApi"

function presenting(header: string): GGContext {
    const scope = new GGContext("service-identity-test")
    scope.set(TARGET_WIRE, header)
    return scope
}

// Before the runtime composes: its config names this endpoint.
const sts = await GGFakeSts.start()
process.env[GGFakeSts.ENDPOINT_ENV] = sts.endpoint

describe("GGServiceIdentity", () => {

    afterAll(async () => {
        await sts.close()
    })

    GGTest.startInline(ServiceIdentityRuntime)

    test("a caller in `callers` reaches a wire with no allow list, by its name", async () => {
        await callOn(ServiceIdentityCallerApi).asHub().toEqual("hub")
    })

    test("a role STS knows but `callers` doesn't is refused", async () => {
        await callOn(ServiceIdentityCallerApi).asStranger().toBeError(NOT_AUTHORIZED)
    })

    test("credentials STS doesn't know are refused", async () => {
        await callOn(ServiceIdentityCallerApi).asUnknownCredentials().toBeError(NOT_AUTHORIZED)
    })

    test("a wire allows only its own callers", async () => {
        await callOn(ServiceIdentityCallerApi).asAdminToAdmin().toEqual("admin")
        await callOn(ServiceIdentityCallerApi).asHubToAdmin().toBeError(NOT_AUTHORIZED)
    })

    test("a call without the header is refused", async () => {
        await callOn(ServiceIdentityApi).whoAmI().toBeError(NOT_AUTHORIZED)
    })

    test("a malformed header is refused", async () => {
        await callOn(ServiceIdentityApi, presenting("not-a-signature")).whoAmI().toBeError(NOT_AUTHORIZED)
    })

    test("a signature for another audience is refused", async () => {
        // The receiver rebuilds the request with its own audience, so STS finds the signature doesn't match.
        const header = await callOn(ServiceIdentityCallerApi).hubHeaderForOther()
        await callOn(ServiceIdentityApi, presenting(header)).whoAmI().toBeError(NOT_AUTHORIZED)
    })

    test("a verified signature is answered from cache, not STS again", async () => {
        const header = await signedByHub()
        await callOn(ServiceIdentityApi, presenting(header)).whoAmI().toEqual("hub")
        const before = sts.requests
        await callOn(ServiceIdentityApi, presenting(header)).whoAmI().toEqual("hub")
        expect(sts.requests).toBe(before)
    })

    test("a refused signature is answered from cache, not STS again", async () => {
        const header = await callOn(ServiceIdentityCallerApi).hubHeaderForOther()
        await callOn(ServiceIdentityApi, presenting(header)).whoAmI().toBeError(NOT_AUTHORIZED)
        const before = sts.requests
        await callOn(ServiceIdentityApi, presenting(header)).whoAmI().toBeError(NOT_AUTHORIZED)
        expect(sts.requests).toBe(before)
    })

    test("a signature older than STS accepts is refused without asking STS", async () => {
        const header = await signedByHub()
        await GGTest.clock.advance(15 * 60_000)
        const before = sts.requests
        await callOn(ServiceIdentityApi, presenting(header)).whoAmI().toBeError(NOT_AUTHORIZED)
        expect(sts.requests).toBe(before)
        await callOn(ServiceIdentityCallerApi).asHub().toEqual("hub")
    })
})

async function signedByHub(): Promise<string> {
    return await callOn(ServiceIdentityCallerApi).hubHeader()
}
