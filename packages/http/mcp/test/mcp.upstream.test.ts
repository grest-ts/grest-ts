import {request} from "node:http"
import {callOn, GGTest, GGTestContext} from "@grest-ts/testkit"
import {FORBIDDEN, NOT_AUTHORIZED, SERVER_ERROR} from "@grest-ts/schema"
import {callMcpTool, discoverMcp, listMcpTools, MCP_CANCELLED, MCP_UNKNOWN_TOOL} from "../src/client/GGMcpSchema.createClient"
import {MCP_PROTOCOL_VERSION} from "../src/index-node"
import {ClockMcp, ClockSubPathsMcp, MCP_ENDPOINT, McpTestRuntime, NotesMcp, USER_WIRE, WAITING} from "./McpTestRuntime"
import {CLOCK_GATEWAY_ENDPOINT, GATEWAY_ENDPOINT, GATEWAY_SERVER, GATEWAY_WIRE, LateUpstreamRuntime, McpGatewayRuntime} from "./McpGatewayRuntime"

describe("an MCP endpoint in front of an upstream", () => {
    GGTest.startInline({upstream: McpTestRuntime, gateway: McpGatewayRuntime})
    const gateway = () => `http://127.0.0.1:${GATEWAY_SERVER.port}`
    const as = (user: string) => ({url: gateway(), wires: [{wire: GATEWAY_WIRE, value: () => user}]})

    test("tools/list: its own listed tools, then the upstream's; discovery finds the upstream at the path, not it", async () => {
        const upstream = await listMcpTools(MCP_ENDPOINT, {wires: [{wire: USER_WIRE, value: () => "alice"}]})
        expect(upstream.map(tool => tool.name)).not.toContain("gateway_hello")
        const listed = await listMcpTools(GATEWAY_ENDPOINT, as("alice"))
        expect(listed.map(tool => tool.name)).toEqual(["gateway_hello", ...upstream.map(tool => tool.name)])
        expect(listed.find(tool => tool.name === "notes_get")).toEqual(upstream.find(tool => tool.name === "notes_get"))
    })

    test("server/discover is its own", async () => {
        expect((await discoverMcp(GATEWAY_ENDPOINT, as("alice"))).instructions).toBe("The gateway.")
    })

    test("a tool it doesn't serve is called on the upstream as sent: success, error and unknown tool come back", async () => {
        const notes = NotesMcp.createClient({url: gateway(), wires: [{wire: USER_WIRE, value: () => "carol"}]})
        expect(await notes.get({id: "n1"})).toEqual({id: "n1", text: "hello"})
        expect(await notes.remove({id: "n1"}).asResult()).toBeInstanceOf(FORBIDDEN)
        expect(await callMcpTool(GATEWAY_ENDPOINT, "notes_nothing", {}, undefined, as("alice"))).toBeInstanceOf(MCP_UNKNOWN_TOOL)
    })

    test("an unlisted tool is called by its name", async () => {
        expect(await callMcpTool(GATEWAY_ENDPOINT, "gateway_hidden", {}, undefined, as("alice"))).toMatchObject({success: true, data: "found"})
    })

    test("its own wire refuses first; a caller it lets through gets the upstream's refusal", async () => {
        const unsigned = await listMcpTools(GATEWAY_ENDPOINT, {url: gateway()}).catch((error: unknown) => error)
        expect(unsigned).toBeInstanceOf(NOT_AUTHORIZED)
        expect(unsigned).toMatchObject({context: {displayMessage: "Sign in at the gateway."}})
        const listed = await listMcpTools(GATEWAY_ENDPOINT, as("nobody")).catch((error: unknown) => error)
        expect(listed).toMatchObject({context: {displayMessage: "Sign in first."}})
        const called = await NotesMcp.createClient({url: gateway(), wires: [{wire: USER_WIRE, value: () => "nobody"}]}).list().asResult()
        expect(called).toBeInstanceOf(NOT_AUTHORIZED)
    })

    test("progress streams through, and closing the stream cancels the upstream's call", async () => {
        const seen: [number, number | undefined][] = []
        const counted = await callMcpTool(GATEWAY_ENDPOINT, "clock_count", {to: 3}, undefined, {...as("alice"), onProgress: (progress, total) => seen.push([progress, total])})
        expect(counted).toMatchObject({success: true, data: 3})
        expect(seen).toEqual([[1, 3], [2, 3], [3, 3]])

        WAITING.reset()
        const controller = new AbortController()
        const pending = callMcpTool(GATEWAY_ENDPOINT, "clock_wait", undefined, undefined, {...as("alice"), onProgress: () => {}, signal: controller.signal})
        await WAITING.started.promise
        controller.abort()
        expect(await pending).toBeInstanceOf(MCP_CANCELLED)
        await WAITING.stopped.promise
    })

    test("at an upstream URL with sub paths: lists and calls go to the same path there", async () => {
        const listed = await listMcpTools(CLOCK_GATEWAY_ENDPOINT, {...as("alice"), subPath: "work"})
        expect(listed.map(tool => tool.name)).toEqual(["clock_now"])
        const clock = ClockSubPathsMcp.createClient({url: gateway(), subPath: "work", wires: [{wire: USER_WIRE, value: () => "alice"}]})
        expect(await clock.now()).toBe("12:00")
    })

    test("a path that `..` takes out of the endpoint isn't sent to the upstream", async () => {
        const body = JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {name: "notes_list", arguments: {}, _meta: {"io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION}},
        })
        const answer = await new Promise<{status: number, text: string}>((resolve, reject) => {
            const req = request({
                host: "127.0.0.1",
                port: GATEWAY_SERVER.port,
                path: "/clock/../mcp",
                method: "POST",
                headers: {
                    authorization: "Bearer alice",
                    "content-type": "application/json",
                    accept: "application/json, text/event-stream",
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION,
                    "mcp-method": "tools/call",
                    "mcp-name": "notes_list",
                },
            }, res => {
                let text = ""
                res.on("data", (chunk: Buffer) => text += chunk.toString())
                res.on("end", () => resolve({status: res.statusCode ?? 0, text}))
            })
            req.on("error", reject)
            req.end(body)
        })
        expect(answer.status).toBe(400)
        expect(JSON.parse(answer.text)).toMatchObject({error: {message: "Path outside the endpoint"}})
    })

    test("the testkit reaches it with .url, and .timeout ends a call that holds longer", async () => {
        const alice = new GGTestContext("Alice")
        alice.set(USER_WIRE, "alice")
        await callOn(ClockSubPathsMcp, alice).now().url(gateway()).at("work").toEqual("12:00")
        WAITING.reset()
        await callOn(ClockMcp, alice).wait().url(gateway()).timeout(100).toBeError(SERVER_ERROR)
        await WAITING.stopped.promise
    })
})

describe("an MCP upstream at compose", () => {
    test("set after a schema of its endpoint fails", async () => {
        const failed = await Promise.resolve(GGTest.startInline(LateUpstreamRuntime)).then(() => "started", (error: Error) => error.message)
        expect(failed).toMatch(/MCP \/mcp: its upstream is set once, before its schemas are mounted/)
    })
})
