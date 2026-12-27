/**
 * A WebSocket client that sends an invalid frame loses its own connection and nothing else, whatever the kind of
 * socket and however far the login got. Plain TCP, because a WebSocket client can't send an invalid frame.
 */

import * as net from "node:net"
import {GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {GG_WS_PROTOCOL} from "@grest-ts/websocket"
import {SocketProtocolRuntime} from "../src/SocketProtocolRuntime"
import {BEARER_WIRE, ProtocolSocketApi} from "../src/api/SocketProtocolApi"

/** A masked text frame's header alone, announcing 2^40 bytes. */
const OVERSIZED = Buffer.from([0x81, 0xff, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0])
/** A client must mask its frames. */
const UNMASKED = Buffer.from([0x81, 0x02, 0x68, 0x69])

const urlFor = (api: string) => new URL(GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(api))

function textFrame(text: string): Buffer {
    const payload = Buffer.from(text)
    return Buffer.concat([Buffer.from([0x81, 0x80 | payload.length, 0, 0, 0, 0]), payload])
}

/** Upgrades, sends `handshake` and waits for the reply holding `reply` when given, then sends `frame`. Resolves once the server closes. */
function sendFrame(api: string, path: string, token: string, frame: Buffer, handshake?: {reply: string}): Promise<void> {
    const url = urlFor(api)
    return new Promise((resolve, reject) => {
        const socket = net.connect(Number(url.port), url.hostname)
        let received = ""
        let step: "upgrade" | "handshake" | "sent" = "upgrade"
        socket.on("connect", () => socket.write([
            `GET ${path} HTTP/1.1`,
            `Host: ${url.host}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            "Sec-WebSocket-Version: 13",
            `Sec-WebSocket-Key: ${Buffer.alloc(16).toString("base64")}`,
            `Sec-WebSocket-Protocol: ${GG_WS_PROTOCOL}, ${BEARER_WIRE.entry(token)}`,
            "", "",
        ].join("\r\n")))
        socket.on("data", data => {
            received += data.toString("latin1")
            if (step === "upgrade" && received.includes("\r\n\r\n")) {
                if (!received.startsWith("HTTP/1.1 101")) return reject(new Error(received))
                step = handshake ? "handshake" : "sent"
                socket.write(handshake ? textFrame("h:::{}") : frame)
            }
            if (step === "handshake" && handshake && received.includes(handshake.reply)) {
                step = "sent"
                socket.write(frame)
            }
        })
        socket.on("error", reject)
        socket.on("close", () => step === "sent" ? resolve() : reject(new Error(`Closed during the ${step}: ${received}`)))
    })
}

describe.each([
    {name: "typed, no login, oversized frame", api: "ProtocolSocketApi", path: "/ws/protocol-typed", frame: OVERSIZED},
    {name: "typed, no login, unmasked frame", api: "ProtocolSocketApi", path: "/ws/protocol-typed", frame: UNMASKED},
    {name: "typed, login refused", api: "ProtocolSocketApi", path: "/ws/protocol-typed", frame: OVERSIZED, token: "mallory-token", handshake: {reply: "x:::"}},
    {name: "raw, no login", api: "ProtocolRawApi", path: "/ws/protocol-raw", frame: OVERSIZED},
    {name: "raw, logged in, no onError", api: "ProtocolRawApi", path: "/ws/protocol-raw", frame: OVERSIZED, handshake: {reply: "k:::"}},
    {name: "customClient, login refused", api: "ProtocolCustomClientApi", path: "/ws/protocol-custom", frame: OVERSIZED, token: "mallory-token"},
    {name: "customClient, logged in, no onError", api: "ProtocolCustomClientApi", path: "/ws/protocol-custom", frame: OVERSIZED},
    {name: "channels, no login", api: "GGChannels", path: "/ws/protocol-channels", frame: OVERSIZED},
])("invalid frame: $name", ({api, path, frame, token = "alice-token", handshake}) => {

    GGTest.startIsolated(SocketProtocolRuntime)

    test("closes that connection and the server keeps serving", async () => {
        await sendFrame(api, path, token, frame, handshake)
        const client = ProtocolSocketApi.createClient({
            url: urlFor("ProtocolSocketApi").origin,
            middlewares: [{update: outbound => outbound.protocols?.push(BEARER_WIRE.entry("alice-token"))}],
            reconnect: false,
        })
        await client.connect()
        expect(await client.outgoing.whoami()).toBe("alice")
        await client.disconnect()
    })
})
