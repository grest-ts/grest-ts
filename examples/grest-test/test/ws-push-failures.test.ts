import {callOn, GGTest} from "@grest-ts/testkit"
import {GGWebSocketMetrics} from "@grest-ts/websocket"
import "@grest-ts/websocket/testkit"
import {MainRuntime} from "../src/main"
import {BroadcastSocketApi} from "../src/api/BroadcastSocketApi"

describe("a server push that fails", () => {

    const t = GGTest.startWorker(MainRuntime)

    const socket = callOn(BroadcastSocketApi)
    beforeAll(() => socket.connect())
    afterAll(() => socket.disconnect())

    test("is counted even when nobody awaits it", async () => {
        await socket.pushInvalid()
            .waitFor(t.metrics.expect(GGWebSocketMetrics.pushFailures).inc({api: "BroadcastSocketApi", method: "onValue", reason: "VALIDATION_ERROR"}))
    })
})
