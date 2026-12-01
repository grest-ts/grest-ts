import {GGHeader, GGRpc, GGHttpSchema} from "@grest-ts/http"
import {GGWebSocketSchema} from "@grest-ts/websocket"
import {GGContractClass, GGDuplexContract, IsString} from "@grest-ts/schema"

// --- #2 duplicate route: two schemas resolve to the same method + path -------------------------
const DupRouteContractA = new GGContractClass("DupRouteA", {
    thing: {success: IsString},
})
const DupRouteContractB = new GGContractClass("DupRouteB", {
    other: {success: IsString},
})
export const DupRouteApiA = new GGHttpSchema({
    contract: DupRouteContractA,
    pathPrefix: "api/dup",
    routes: {thing: GGRpc.GET("same")},
})
export const DupRouteApiB = new GGHttpSchema({
    contract: DupRouteContractB,
    pathPrefix: "api/dup",
    routes: {other: GGRpc.GET("same")},
})

// --- #1 unsatisfiable: a route needs a real permission but the schema .use()s no wire ----------
const UnsatisfiableContract = new GGContractClass("Unsatisfiable", {
    needsScope: {
        success: IsString,
        permission: "needs:scope",
    },
})
export const UnsatisfiableApi = new GGHttpSchema({
    contract: UnsatisfiableContract,
    pathPrefix: "api/unsatisfiable",
    routes: {needsScope: GGRpc.GET("read")},
})

// --- #3/#4 wire conflict: two wires on one schema read the same header ------------------------
const WireConflictContract = new GGContractClass("WireConflict", {
    hello: {success: IsString},
})
export const WireConflictApi = new GGHttpSchema({
    contract: WireConflictContract,
    pathPrefix: "api/wire-conflict",
    use: [new GGHeader("x-token"), new GGHeader("x-token", {key: "wireConflict.secondToken"})],
    routes: {hello: GGRpc.GET("hello")},
})

// --- #5 dead serverToClient permission: gate can't enforce server-pushed messages -------------
const WsDeadPushContract = new GGDuplexContract("WsDeadPush", {
    connect: {},
    clientToServer: {
        ping: {success: IsString},
    },
    serverToClient: {
        push: {input: IsString, permission: "push:scope"},
    },
})
export const WsDeadPushApi = new GGWebSocketSchema({
    contract: WsDeadPushContract,
    path: "ws/dead-push",
})
