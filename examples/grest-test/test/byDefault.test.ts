import {GGTest, GGTestContext} from "@grest-ts/testkit"
import {TargetingGatewayRuntime} from "../src/TargetingGatewayRuntime"
import {TargetingStoreRuntime} from "../src/TargetingStoreRuntime"
import {TargetingGatewayApi, TargetingStoreApi} from "../src/api/TargetingApi"

describe("a schema method's default answer (.byDefault())", () => {
    GGTest.startWorker({gateway: TargetingGatewayRuntime, store: TargetingStoreRuntime})
    const alice = new GGTestContext("Alice").apis({gateway: TargetingGatewayApi})

    describe("in a block that sets one", () => {
        TargetingStoreApi.mock.save.byDefault(({text}: {text: string}) => ({text, by: "default"}))

        test("answers every call of the method, though a service serves it", async () => {
            await alice.gateway.save({text: "a", times: 2}).toEqual(["default", "default"])
        })

        test("the method only: another of the API reaches the service", async () => {
            await alice.gateway.saveAndStamp({text: "a"}).toEqual("default|real")
        })

        test("a test's own mock answers instead while it is active", async () => {
            await alice.gateway.save({text: "a", times: 2})
                .with(TargetingStoreApi.mock.save.times(2).andReturn({text: "a", by: "mock"}))
                .toEqual(["mock", "mock"])
            await alice.gateway.save({text: "a", times: 1}).toEqual(["default"])
        })

        describe("an inner block's", () => {
            TargetingStoreApi.mock.save.byDefault({text: "a", by: "inner"})

            test("wins in that block", async () => {
                await alice.gateway.save({text: "a", times: 1}).toEqual(["inner"])
            })
        })

        test("the outer one is back after the inner block", async () => {
            await alice.gateway.save({text: "a", times: 1}).toEqual(["default"])
        })
    })

    test("outside the block, the service answers", async () => {
        await alice.gateway.save({text: "a", times: 1}).toEqual(["real"])
    })
})
