import {GG_NO_PERMISSIONS, IsObject, IsString} from "@grest-ts/schema"
import {ChatContract, ChatSocket} from "./ChatSocket"

export const Presence = ChatContract.extend("Presence", {
    clientToServer: {
        setStatus: {input: IsObject({status: IsString}), permission: GG_NO_PERMISSIONS},
    },
    serverToClient: {
        presenceChanged: {input: IsObject({status: IsString})},
    },
})

export const PresenceSocket = ChatSocket.extend(Presence)
