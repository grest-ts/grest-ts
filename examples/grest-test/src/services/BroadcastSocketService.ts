import {BroadcastSocketApi} from "../api/BroadcastSocketApi"

/** Answers requestSnapshot after `delayMs`, so a test can wait for a message that arrives after its action ended; pushInvalid makes a push fail unawaited. */
export class BroadcastSocketService {

    private readonly values: number[] = []

    public handleConnection = (incoming: typeof BroadcastSocketApi.clientToServer, outgoing: typeof BroadcastSocketApi.serverToClient): void => {
        incoming.on({
            requestSnapshot: async ({delayMs, fail}) => {
                const values = [...this.values]
                await new Promise(resolve => setTimeout(resolve, delayMs ?? 0))
                if (fail) throw new Error("snapshot failed")
                await outgoing.onSnapshot({values})
            },
            publish: async ({value}) => {
                this.values.push(value)
                await outgoing.onValue({value})
            },
            pushInvalid: async () => {
                void outgoing.onValue({value: "not a number" as unknown as number})
            },
        })
    }
}
