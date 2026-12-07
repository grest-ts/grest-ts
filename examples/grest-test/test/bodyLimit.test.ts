import http from "node:http"
import {GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {GGContractClass, IsObject, IsString} from "@grest-ts/schema"
import {LogLevel} from "@grest-ts/logger"
import {BodyLimitRuntime} from "../src/BodyLimitRuntime"

function urlFor(apiName: string): string {
    return GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(apiName)
}

// Build a JSON body `{"data":"x…x"}` whose total byte length is ~`bytes`.
function jsonOfSize(bytes: number): string {
    const overhead = `{"data":""}`.length
    return `{"data":"${"x".repeat(Math.max(0, bytes - overhead))}"}`
}

async function postString(path: string, body: string, contentType = "application/json"): Promise<Response> {
    return fetch(`${urlFor("BodyLimit")}/${path}`, {
        method: "POST",
        headers: {"Content-Type": contentType},
        body,
    })
}

describe("HTTP request body size limit", () => {
    const t = GGTest.startInline(BodyLimitRuntime)

    test("under-limit body is accepted", async () => {
        const res = await postString("api/body-limit/echo-default", jsonOfSize(1000))
        expect(res.status).toBe(200)
        expect(((await res.json()) as any).success).toBe(true)
    })

    test("over-default-limit body (declared Content-Length) → 413 PAYLOAD_TOO_LARGE, not logged as an error", async () => {
        const cursor = await t.logs.cursor()
        const res = await postString("api/body-limit/echo-default", jsonOfSize(1024 * 1024 + 5000))
        expect(res.status).toBe(413)
        expect(await res.json()).toMatchObject({
            type: "PAYLOAD_TOO_LARGE",
            context: {displayMessage: `Request body exceeds the limit of ${1024 * 1024} bytes`},
        })
        expect(await cursor.retrieve({minLevel: LogLevel.ERROR})).toEqual([])
    })

    test("chunked body with no Content-Length is still capped by the streaming counter", async () => {
        // Transfer-Encoding: chunked, so there's no Content-Length to pre-check;
        // echoSmall caps at 1 KiB. Send a complete request over the cap and read
        // the 413 — req.end() avoids leaving an incomplete request that a loaded
        // server could reset before the client reads the response.
        const base = new URL(urlFor("BodyLimit"))
        const status = await new Promise<number>((resolve, reject) => {
            let settled = false
            const finish = <T>(cb: (v: T) => void, v: T) => { if (!settled) { settled = true; cb(v) } }
            const req = http.request({
                hostname: base.hostname,
                port: Number(base.port),
                path: "/api/body-limit/echo-small",
                method: "POST",
                headers: {"Content-Type": "application/json", "Transfer-Encoding": "chunked"},
            }, (res) => {
                res.resume()
                finish(resolve, res.statusCode!)
            })
            req.on("error", (e) => finish(reject, e))
            req.end("x".repeat(4096))
        })
        expect(status).toBe(413)
    })

    test("per-route maxBodyBytes raises the cap above the default", async () => {
        const body = jsonOfSize(1024 * 1024 + 50_000) // over default (1 MiB), under echoBig (4 MiB)
        expect((await postString("api/body-limit/echo-default", body)).status).toBe(413)
        expect((await postString("api/body-limit/echo-big", body)).status).toBe(200)
    })

    test("invalid maxBodyBytes is rejected at contract-definition time", () => {
        expect(() => new GGContractClass("BadBodyLimit", {
            x: {input: IsObject({data: IsString}), success: IsString, maxBodyBytes: -1},
        })).toThrow(/maxBodyBytes/)
    })

    test.each([
        ["malformed JSON", "{\"data\": ", "application/json", "Request body is not valid JSON"],
        ["multipart on a JSON route", "--b\r\n", "multipart/form-data; boundary=b", "This route takes a JSON body, not multipart/form-data"],
    ])("%s → 422 VALIDATION_ERROR, not logged as an error", async (_, body, contentType, displayMessage) => {
        const cursor = await t.logs.cursor()
        const res = await postString("api/body-limit/echo-default", body, contentType)
        expect(res.status).toBe(422)
        expect(await res.json()).toMatchObject({type: "VALIDATION_ERROR", context: {displayMessage}})
        expect(await cursor.retrieve({minLevel: LogLevel.ERROR})).toEqual([])
    })

    test("a client that hangs up mid-body isn't logged as an error", async () => {
        const cursor = await t.logs.cursor()
        const base = new URL(urlFor("BodyLimit"))
        const req = http.request({
            hostname: base.hostname,
            port: Number(base.port),
            path: "/api/body-limit/echo-default",
            method: "POST",
            headers: {"Content-Type": "application/json", "Transfer-Encoding": "chunked"},
        })
        req.on("error", () => {}) // the hang-up below is the point
        req.write(`{"data":"${"x".repeat(1000)}`)
        await new Promise(resolve => setTimeout(resolve, 100))
        req.destroy()
        await new Promise(resolve => setTimeout(resolve, 200))
        expect(await cursor.retrieve({minLevel: LogLevel.ERROR})).toEqual([])
    })

    test("a method without input never reads its body", async () => {
        const res = await postString("api/body-limit/ping", "not json at all " + "x".repeat(2 * 1024 * 1024))
        expect(res.status).toBe(200)
        expect(await res.json()).toMatchObject({success: true, data: "pong"})
    })

    test("a method without input answers through the router after a body bigger than the socket buffers", async () => {
        // The router asks for Connection: close, so a reply sent before the body's end closes the connection
        // while the router is still writing the body, and it answers 502.
        const res = await postString("api/body-limit/ping", "x".repeat(16 * 1024 * 1024))
        expect(res.status).toBe(200)
        expect(await res.json()).toMatchObject({success: true, data: "pong"})
    })
})
