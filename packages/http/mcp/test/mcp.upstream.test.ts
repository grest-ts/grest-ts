import {GGTest} from "@grest-ts/testkit"
import {FORBIDDEN, NOT_AUTHORIZED} from "@grest-ts/schema"
import {callMcpTool, discoverMcp, listMcpTools, MCP_CANCELLED, MCP_UNKNOWN_TOOL} from "../src/index-node"
import {MCP_ENDPOINT, McpTestRuntime, NotesMcp, USER_WIRE, WAITING} from "./McpTestRuntime"
import {GATEWAY_ENDPOINT, GATEWAY_SERVER, GATEWAY_WIRE, LateUpstreamRuntime, McpGatewayRuntime} from "./McpGatewayRuntime"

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
})

describe("an MCP upstream at compose", () => {
    test("set after a schema of its endpoint fails", async () => {
        const failed = await Promise.resolve(GGTest.startInline(LateUpstreamRuntime)).then(() => "started", (error: Error) => error.message)
        expect(failed).toMatch(/MCP \/mcp: set its upstream before mounting its schemas/)
    })
})
