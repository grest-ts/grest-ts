import {GG_NO_PERMISSIONS, IsObject, IsString} from "@grest-ts/schema"
import {ChatContract, ChatSocket} from "./ChatSocket"

export const Messaging = ChatContract.extend("Messaging", {
    clientToServer: {
        send: {input: IsObject({text: IsString}), success: IsObject({echoed: IsString}), permission: GG_NO_PERMISSIONS},
    },
    serverToClient: {
        message: {input: IsObject({text: IsString})},
    },
})

export const MessagingSocket = ChatSocket.extend(Messaging)
