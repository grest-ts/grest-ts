import {callOn, GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {RootSuccessRuntime} from "../src/RootSuccessRuntime"
import {RootSuccessApi} from "../src/api/RootSuccessApi"

describe("a falsy success as the whole response", () => {
    GGTest.startInline(RootSuccessRuntime)
    const api = callOn(RootSuccessApi)
    const body = async (path: string) => (await fetch(`${GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(RootSuccessApi.name)}/api/root-success/${path}`)).text()

    test("0, false, \"\" and null are in the body", async () => {
        expect(await body("zero")).toBe(`{"success":true,"type":"OK","data":0}`)
        expect(await body("no")).toBe(`{"success":true,"type":"OK","data":false}`)
        expect(await body("empty")).toBe(`{"success":true,"type":"OK","data":""}`)
        expect(await body("nothing")).toBe(`{"success":true,"type":"OK","data":null}`)
    })

    test("the client reads them back", async () => {
        await api.zero().toEqual(0)
        await api.no().toEqual(false)
        await api.empty().toEqual("")
        await api.nothing().toEqual(null)
    })
})
