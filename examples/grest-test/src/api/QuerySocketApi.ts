import {GGWebSocketSchema} from "@grest-ts/websocket"
import {GGDuplexContract, IsNumber, IsObject, IsString, GG_NO_PERMISSIONS} from "@grest-ts/schema"

export const IsQueryArgs = IsObject({
    room: IsString.nonEmpty,
    version: IsNumber,
})
export type QueryArgs = typeof IsQueryArgs.infer

/**
 * Demonstrates `connect.input` — both sides validate query params. Bad query on the
 * client throws before opening the socket; bad query that somehow reaches the server
 * causes a close with code 4000.
 */
export const QuerySocketApiContract = new GGDuplexContract("QuerySocketApi", {
    connect: {
        input: IsQueryArgs,
    },
    clientToServer: {
        echoRoom: {
            success: IsString,
            permission: GG_NO_PERMISSIONS
        },
    },
    serverToClient: {},
})

export const QuerySocketApi = new GGWebSocketSchema({
    contract: QuerySocketApiContract,
    path: "ws/query-test",
})
