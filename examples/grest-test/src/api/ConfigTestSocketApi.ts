import {GGWebSocketSchema} from "@grest-ts/websocket"
import {GGDuplexContract, GG_NO_PERMISSIONS} from "@grest-ts/schema";
import {IsConfigTestResponse} from "./ConfigTestApi";

// ---------------------------------------------------------
// Contract
// ---------------------------------------------------------

export const ConfigTestSocketApiContract = new GGDuplexContract("ConfigTestSocketApi", {
    connect: {},
    clientToServer: {
        getWatchedValue: {
            success: IsConfigTestResponse,
            permission: GG_NO_PERMISSIONS
        }
    },
    serverToClient: {
        configChanged: {
            input: IsConfigTestResponse,
            permission: GG_NO_PERMISSIONS
        }
    }
})

export const ConfigTestSocketApi = new GGWebSocketSchema({
    contract: ConfigTestSocketApiContract,
    path: "ws/config-test",
})
