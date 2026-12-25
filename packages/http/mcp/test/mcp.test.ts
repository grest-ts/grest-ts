import {GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {GGRpcMetrics} from "@grest-ts/http"
import "@grest-ts/metrics/testkit"
import {FORBIDDEN, GG_NO_PERMISSIONS, GGContractClass, IsObject, IsString, NOT_AUTHORIZED} from "@grest-ts/schema"
import {IsFile} from "@grest-ts/schema-file"
import {GGLocator} from "@grest-ts/locator"
import {GGMcp, GGMcpEndpoint, GGMcpMetrics, GGMcpSchema, type GGMcpToolMethods, MCP_PROTOCOL_VERSION} from "../src/index-node"
import {
    MCP_ENDPOINT,
    McpTestRuntime,
    MiddlewareMismatchRuntime,
    NameClashRuntime,
    NoAuthorityRuntime,
    NotesApi,
    NotesApiContract,
    NotesMcp,
    OTHER_WIRE,
    TEST_SERVER,
    USER_WIRE,
    TwoEndpointsRuntime,
    WAITING,
} from "./McpTestRuntime"
import {LateUpstreamRuntime} from "./McpGatewayRuntime"

const VERSION = MCP_PROTOCOL_VERSION
const url = (path = "mcp") => `${GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(NotesApi.name)}/${path}`

interface Rpc {
    user?: string
    params?: Record<string, unknown>
    headers?: Record<string, string>
    path?: string
    signal?: AbortSignal
    /** To the runtime's own port, not through the test router. */
    direct?: boolean
}

function post(method: string, {user = "alice", params = {}, headers = {}, path, signal, direct}: Rpc = {}): Promise<Response> {
    return fetch(direct ? `http://127.0.0.1:${TEST_SERVER.port}/${path ?? "mcp"}` : url(path), {
        method: "POST",
        signal,
        headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${user}`,
            "mcp-protocol-version": VERSION,
            "mcp-method": method,
            ...typeof params.name === "string" ? {"mcp-name": params.name} : {},
            ...headers,
        },
        body: JSON.stringify({jsonrpc: "2.0", id: 1, method, params: {...params, _meta: {"io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientCapabilities": {}, ...params._meta as object}}}),
    })
}

const json = (res: Response): Promise<any> => res.json()
const sseEvents = async (res: Response): Promise<unknown[]> =>
    (await res.text()).split("\n\n").filter(Boolean).map(e => JSON.parse(e.replace(/^data: /, "")))

async function rpc(method: string, options?: Rpc): Promise<{result?: any, error?: any}> {
    return await json(await post(method, options))
}

const call = (name: string, args: Record<string, unknown> = {}, user?: string) => rpc("tools/call", {user, params: {name, arguments: args}})
const errorOf = async (name: string, args?: Record<string, unknown>, user?: string) => {
    const {result} = await call(name, args, user)
    expect(result.isError).toBe(true)
    return JSON.parse(result.content[0].text)
}

describe("MCP 2026-07-28 over HTTP", () => {
    const t = GGTest.startInline(McpTestRuntime)

    test("server/discover names the version, the tools capability and the server", async () => {
        expect((await rpc("server/discover")).result).toEqual({
            resultType: "complete",
            supportedVersions: [VERSION],
            instructions: "Notes and a clock.",
            capabilities: {tools: {listChanged: false}},
            _meta: {"io.modelcontextprotocol/serverInfo": {name: "mcp-test", version: expect.any(String)}},
            ttlMs: expect.any(Number),
            cacheScope: "public",
        })
    })

    test("both modules of /mcp are one list, in mount order; a method set to false is no tool", async () => {
        const {result} = await rpc("tools/list")
        expect(result.tools.map((t: {name: string}) => t.name)).toEqual(["notes_list", "notes_get", "notes_create", "notes_remove", "clock_now", "clock_broken", "clock_count", "clock_wait", "clock_echo", "clock_maybe", "clock_length"])
        expect(result).toMatchObject({resultType: "complete", ttlMs: expect.any(Number), cacheScope: "public"})
        expect(result.nextCursor).toBeUndefined()
        expect((await call("notes_reset")).error).toMatchObject({code: -32602, message: "Unknown tool: notes_reset"})
    })

    test("a tool reads from its contract and its options", async () => {
        const tools = (await rpc("tools/list")).result.tools
        expect(tools[1]).toEqual({
            name: "notes_get",
            description: "One note.",
            inputSchema: {type: "object", properties: {id: {type: "string", description: "The note's id"}}, required: ["id"], additionalProperties: false},
            outputSchema: {type: "object", properties: {id: {type: "string"}, text: {type: "string"}}, required: ["id", "text"], additionalProperties: false},
            annotations: {title: "Read a note", readOnlyHint: true},
        })
        expect(tools[2]).toMatchObject({name: "notes_create", description: "Writes a note, at most 20 characters."})
        expect(tools[2].annotations).toBeUndefined()
        expect(tools[3]).toMatchObject({annotations: {destructiveHint: true, idempotentHint: true, openWorldHint: false}})
        expect(tools[3].outputSchema).toBeUndefined()
        expect(tools[4]).toMatchObject({name: "clock_now", inputSchema: {type: "object"}})
        expect([tools[0].name, tools[0].outputSchema, tools[4].outputSchema]).toEqual(["notes_list", undefined, undefined])
    })

    test("one implementation answers both .http() and .mcp()", async () => {
        const {result} = await call("notes_get", {id: "n1"})
        expect(result).toEqual({resultType: "complete", content: [{type: "text", text: `{"id":"n1","text":"hello"}`}], structuredContent: {id: "n1", text: "hello"}})
        await call("notes_create", {text: "from mcp"})
        const viaHttp = await fetch(`${url("api/notes/list")}`, {headers: {authorization: "Bearer alice"}})
        expect(JSON.stringify(await json(viaHttp))).toContain("from mcp")
        expect((await call("clock_now")).result).toEqual({resultType: "complete", content: [{type: "text", text: `"12:00"`}]})
        expect((await call("notes_remove", {id: "n2"})).result.content).toEqual([{type: "text", text: "OK"}])
    })

    test("errors: contract errors, the authority's refusal and validation are isError results", async () => {
        expect(await errorOf("notes_get", {id: "nope"})).toEqual({error: "NOT_FOUND", message: "No note nope"})
        expect(await errorOf("notes_create", {text: "far too long to be a note"})).toEqual({error: "TOO_LONG", message: "TOO_LONG", data: {max: 20}})
        expect(await errorOf("notes_remove", {id: "n1"}, "carol")).toEqual({error: "FORBIDDEN", message: "Not yours: n1"})
        expect(await errorOf("notes_get", {})).toMatchObject({error: "VALIDATION_ERROR", message: "Invalid arguments", data: [{path: "id"}]})
        expect(await errorOf("clock_broken")).toEqual({error: "SERVER_ERROR", message: "Invalid response"})
        expect((await call("nope")).error).toEqual({code: -32602, message: "Unknown tool: nope", data: {unknownTool: "nope"}})
    })

    test("createClient calls the schema's tools as typed methods, its wires sent with every call", async () => {
        const asCarol = NotesMcp.createClient({wires: [{wire: USER_WIRE, value: () => "carol"}]})
        expect(await asCarol.get({id: "n1"})).toEqual({id: "n1", text: "hello"})
        const refused = await asCarol.remove({id: "n1"}).asResult()
        expect(refused).toBeInstanceOf(FORBIDDEN)
        const signedOut = await NotesMcp.createClient({wires: [{wire: USER_WIRE, value: () => "nobody"}]}).list().asResult()
        expect(signedOut).toBeInstanceOf(NOT_AUTHORIZED)
        expect(() => NotesMcp.createClient({wires: [{wire: OTHER_WIRE, value: () => "x"}]})).toThrow('Wire "mcpTestOther" is not used by MCP NotesApi')
    })

    test("progress: notifications on an SSE stream when the client sent a progress token, else plain JSON", async () => {
        const res = await post("tools/call", {params: {name: "clock_count", arguments: {to: 2}, _meta: {progressToken: "p1"}}})
        expect(res.headers.get("content-type")).toBe("text/event-stream")
        expect(await sseEvents(res)).toEqual([
            {jsonrpc: "2.0", method: "notifications/progress", params: {progressToken: "p1", progress: 1, total: 2}},
            {jsonrpc: "2.0", method: "notifications/progress", params: {progressToken: "p1", progress: 2, total: 2}},
            {jsonrpc: "2.0", id: 1, result: expect.objectContaining({content: [{type: "text", text: "2"}]})},
        ])
        const plain = await post("tools/call", {params: {name: "clock_count", arguments: {to: 2}}})
        expect(plain.headers.get("content-type")).toBe("application/json")
        expect((await json(plain)).result.content).toEqual([{type: "text", text: "2"}])
        const viaHttp = await fetch(`${url("api/clock/count")}?to=3`, {headers: {authorization: "Bearer alice"}})
        expect(await json(viaHttp)).toMatchObject({data: 3})
    })

    describe("progress keepalive", () => {
        /** `clock_wait` with `meta`, released after two 10 s steps of the clock. */
        const waited = async (meta: Record<string, unknown>, progress?: {progress: number, total: number}) => {
            WAITING.reset()
            WAITING.progress = progress
            const pending = post("tools/call", {params: {name: "clock_wait", _meta: meta}, direct: true})
            await WAITING.started.promise
            await GGTest.clock.advance(10_000)
            await GGTest.clock.advance(10_000)
            WAITING.released.resolve()
            return pending
        }
        const tick = (progress: number, total?: number) =>
            ({jsonrpc: "2.0", method: "notifications/progress", params: {progressToken: "k1", progress, total}})

        test("a running call with a progress token gets one every 10 s, increasing, until it settles", async () => {
            const set = vi.spyOn(GGLocator, "setInterval")
            const cleared = vi.spyOn(globalThis, "clearInterval")
            onTestFinished(() => { vi.restoreAllMocks() })
            const res = await waited({progressToken: "k1"})
            expect(await sseEvents(res)).toEqual([
                tick(0),
                tick(1e-9),
                {jsonrpc: "2.0", id: 1, result: expect.objectContaining({content: [{type: "text", text: `"stopped"`}]})},
            ])
            expect(cleared).toHaveBeenCalledWith(set.mock.results[0]?.value)
        })

        test("a tick follows the tool's own report, just above it, with its total", async () => {
            const res = await waited({progressToken: "k1"}, {progress: 3, total: 10})
            const [own, first, second] = await sseEvents(res) as ReturnType<typeof tick>[]
            expect(own).toEqual(tick(3, 10))
            expect(first?.params).toEqual({progressToken: "k1", progress: expect.closeTo(3, 6), total: 10})
            expect(second?.params.progress).toBeGreaterThan(first?.params.progress ?? Infinity)
            expect(second?.params.progress).toBeLessThan(3.001)
        })

        test("without a progress token a running call gets none", async () => {
            const res = await waited({})
            expect(res.headers.get("content-type")).toBe("application/json")
            expect((await json(res)).result.content).toEqual([{type: "text", text: `"stopped"`}])
        })
    })

    test("cancellation: a dropped MCP stream aborts GGCall.signal, counted as CANCELLED", async () => {
        WAITING.reset()
        const cancelled = t.metrics.expect(GGMcpMetrics.requests)
            .inc({endpoint: "/mcp", method: "tools/call", result: "CANCELLED"})
            .within(2000)
            .createInterceptor()
        await cancelled.register()
        const abort = new AbortController()
        const pending = post("tools/call", {params: {name: "clock_wait"}, signal: abort.signal}).catch((e: unknown) => e)
        await WAITING.started.promise
        abort.abort()
        await WAITING.stopped.promise
        expect(await pending).toBeInstanceOf(Error)
        await cancelled.validate()
    })

    test("cancellation: an HTTP client's disconnect aborts GGCall.signal too", async () => {
        WAITING.reset()
        const abort = new AbortController()
        const pending = fetch(url("api/clock/wait"), {headers: {authorization: "Bearer alice"}, signal: abort.signal}).catch((e: unknown) => e)
        await WAITING.started.promise
        abort.abort()
        await WAITING.stopped.promise
        await pending
    })

    test("tools/list pages by cursor; a bad cursor is invalid params", async () => {
        expect((await rpc("tools/list", {params: {cursor: "2"}})).result.tools[0].name).toBe("notes_create")
        expect((await rpc("tools/list", {params: {cursor: "x"}})).error).toEqual({code: -32602, message: "Invalid cursor"})
        expect((await rpc("tools/list", {params: {cursor: "99"}})).error).toMatchObject({code: -32602})
    })

    test("subPaths serves the path and every path under it, and nothing else", async () => {
        expect((await rpc("tools/list", {path: "clock/my-label"})).result.tools.map((t: {name: string}) => t.name)).toEqual(["clock_now"])
        expect((await rpc("tools/list", {path: "clock"})).result.tools.map((t: {name: string}) => t.name)).toEqual(["clock_now"])
        expect((await post("tools/list", {path: "clockwork", direct: true})).status).toBe(404)
        expect((await post("tools/list", {path: "mcp/x", direct: true})).status).toBe(404)
    })

    test("an optional input's missing arguments are undefined, as over HTTP", async () => {
        expect((await rpc("tools/call", {params: {name: "clock_echo"}})).result.content).toEqual([{type: "text", text: `"nothing"`}])
        expect((await rpc("tools/call", {params: {name: "clock_echo", arguments: null}})).result.content).toEqual([{type: "text", text: `"nothing"`}])
        expect((await call("clock_echo", {text: "hi"})).result.content).toEqual([{type: "text", text: `"hi"`}])
        const listed = (await rpc("tools/list")).result.tools.find((t: {name: string}) => t.name === "clock_echo")
        expect(listed.inputSchema).toMatchObject({type: "object", properties: {text: {type: "string"}}})
    })

    test("a tool call's body may be as large as its tool's maxBodyBytes, and no larger", async () => {
        const big = "x".repeat(1024 * 1024 + 1000)
        expect((await call("clock_echo", {text: big})).result.content[0].text).toHaveLength(big.length + 2)
        const tooBig = await post("tools/call", {params: {name: "clock_echo", arguments: {text: "x".repeat(2 * 1024 * 1024 + 70_000)}}})
        expect(tooBig.status).toBe(413)
        expect(await json(tooBig)).toEqual({error: "PAYLOAD_TOO_LARGE", message: `Request body exceeds the limit of ${2 * 1024 * 1024 + 64 * 1024} bytes`})
        expect((await call("clock_length", {text: "x".repeat(200)})).result.content).toEqual([{type: "text", text: "200"}])
        for (const [text, message] of [
            ["x".repeat(300), "clock_length's arguments exceed its limit of 256 bytes"],
            ["x".repeat(70_000), `Request body exceeds the limit of ${256 + 64 * 1024} bytes`],
        ]) {
            const overOwn = await post("tools/call", {params: {name: "clock_length", arguments: {text}}})
            expect(overOwn.status).toBe(413)
            expect(await json(overOwn)).toEqual({error: "PAYLOAD_TOO_LARGE", message})
        }
    })

    test("metrics: /mcp/ per JSON-RPC method, and a tool call in /rpc/ with transport mcp", async () => {
        const request = (method: string, result: string) => ({endpoint: "/mcp", method, result})
        const call = (method: string, transport: string, result: string) => ({api: "NotesApi", method, transport, result})
        const requests = t.metrics.expect(GGMcpMetrics.requests)
            .inc(request("tools/list", "OK"))
            .inc(request("tools/call", "OK"), 2)
            .inc(request("tools/list", "NOT_AUTHORIZED"))
            .inc(request("other", "METHOD_NOT_FOUND"))
            .createInterceptor()
        const calls = t.metrics.expect(GGRpcMetrics.calls)
            .inc(call("get", "mcp", "OK"))
            .inc(call("get", "mcp", "NOT_FOUND"))
            .inc(call("list", "http", "OK"))
            .createInterceptor()
        await requests.register()
        await calls.register()
        await rpc("tools/list")
        await rpc("tools/call", {params: {name: "notes_get", arguments: {id: "n1"}}})
        await rpc("tools/call", {params: {name: "notes_get", arguments: {id: "nope"}}})
        await post("tools/list", {user: "mallory"})
        await post("resources/list")
        await fetch(url("api/notes/list"), {headers: {authorization: "Bearer alice"}})
        await requests.validate()
        await calls.validate()
    })

    test("a refused wire answers its status, {error, message} and its challenge", async () => {
        const sent = await post("tools/list", {user: "mallory"})
        expect(sent.status).toBe(401)
        expect(sent.headers.get("www-authenticate")).toBe(`Bearer realm="notes", error="invalid_token"`)
        expect(await json(sent)).toEqual({error: "NOT_AUTHORIZED", message: "Sign in first."})
        const none = await fetch(url(), {method: "POST", body: "{}"})
        expect(none.headers.get("www-authenticate")).toBe(`Bearer realm="notes"`)
        const viaHttp = await fetch(url("api/notes/remove"), {method: "POST", headers: {authorization: "Bearer mallory"}, body: `{"id":"n1"}`})
        expect(viaHttp.status).toBe(401)
        expect(viaHttp.headers.get("www-authenticate")).toBe(`Bearer realm="notes", error="invalid_token"`)
    })

    test("an Origin other than the server's own is 403; none (not a browser) passes", async () => {
        const evil = await post("tools/list", {direct: true, headers: {origin: "http://evil.example"}})
        expect(evil.status).toBe(403)
        expect(await json(evil)).toEqual({error: "FORBIDDEN", message: "Origin not allowed"})
        expect((await post("tools/list", {direct: true, headers: {origin: `http://127.0.0.1:${TEST_SERVER.port}`}})).status).toBe(200)
        expect((await post("tools/list", {direct: true})).status).toBe(200)
    })

    describe("transport rules", () => {
        test("an unsupported or missing protocol version", async () => {
            const old = await post("tools/list", {headers: {"mcp-protocol-version": "2025-11-25"}})
            expect(old.status).toBe(400)
            expect((await json(old)).error).toEqual({code: -32022, message: "Unsupported protocol version", data: {supported: [VERSION], requested: "2025-11-25"}})
            const res = await fetch(url(), {method: "POST", headers: {authorization: "Bearer alice"}, body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "initialize", params: {}})})
            expect(res.status).toBe(400)
            expect((await json(res)).error).toMatchObject({code: -32020, message: expect.stringContaining(VERSION)})
        })

        test("headers that don't match the body are a HeaderMismatch", async () => {
            const method = await post("tools/list", {headers: {"mcp-method": "tools/call"}})
            expect(method.status).toBe(400)
            expect((await json(method)).error).toMatchObject({code: -32020})
            const name = await post("tools/call", {params: {name: "clock_now"}, headers: {"mcp-name": "notes_list"}})
            expect((await json(name)).error).toMatchObject({code: -32020})
            const meta = await post("tools/list", {params: {_meta: {"io.modelcontextprotocol/protocolVersion": "2025-11-25"}}})
            expect((await json(meta)).error).toMatchObject({code: -32020})
        })

        test("Mcp-Name in the Base64 sentinel form is decoded", async () => {
            const encoded = `=?base64?${Buffer.from("clock_now").toString("base64")}?=`
            expect((await json(await post("tools/call", {params: {name: "clock_now"}, headers: {"mcp-name": encoded}}))).result.content).toEqual([{type: "text", text: `"12:00"`}])
        })

        test("an unknown method is 404 -32601; a notification is 202; GET is 405", async () => {
            const unknown = await post("resources/list")
            expect(unknown.status).toBe(404)
            expect((await json(unknown)).error).toMatchObject({code: -32601})
            const notification = await fetch(url(), {method: "POST", headers: {authorization: "Bearer alice"}, body: JSON.stringify({jsonrpc: "2.0", method: "notifications/cancelled"})})
            expect(notification.status).toBe(202)
            expect((await fetch(url(), {headers: {authorization: "Bearer alice"}})).status).toBe(405)
        })

        test("a batch is no request: -32600", async () => {
            const batch = [{jsonrpc: "2.0", id: 1, method: "tools/list", params: {}}, {jsonrpc: "2.0", id: 2, method: "tools/list", params: {}}]
            const res = await fetch(url(), {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    authorization: "Bearer alice",
                    "mcp-protocol-version": VERSION,
                    "mcp-method": "tools/list",
                },
                body: JSON.stringify(batch),
            })
            expect(res.status).toBe(400)
            expect(await json(res)).toEqual({jsonrpc: "2.0", id: null, error: {code: -32600, message: "Not a JSON-RPC 2.0 request"}})
        })
    })
})

describe("mounting", () => {
    const startFails = async (runtime: Parameters<typeof GGTest.startInline>[0]) => {
        try {
            await GGTest.startInline(runtime)
        } catch (e) {
            return (e as Error).message ?? String(e)
        }
        return "started"
    }

    test("two schemas of one endpoint naming one tool fail, naming both contracts", async () => {
        expect(await startFails(NameClashRuntime)).toMatch(/tool clock_now is both OtherClockApi\.now and ClockApi\.now/)
    })

    test("two GGMcpEndpoints of one path fail, asking for one", async () => {
        expect(await startFails(TwoEndpointsRuntime)).toMatch(/MCP \/mcp: NotesApi's GGMcpEndpoint is another one than an earlier schema's on that path; share one GGMcpEndpoint/)
    })

    test("two schemas of one endpoint mounted through different GGHttp middleware fail, naming both", async () => {
        expect(await startFails(MiddlewareMismatchRuntime)).toMatch(/NotesApi and ClockApi are mounted through GGHttps with different \.use\(\) middleware/)
    })

    test("a tool's requirements need the MCP schema's authority, checked at start", async () => {
        expect(await startFails(NoAuthorityRuntime)).toMatch(/MCP NotesApi: remove declare requirements/)
    })

    test("an upstream set after a schema of its endpoint fails", async () => {
        expect(await startFails(LateUpstreamRuntime)).toMatch(/MCP \/mcp: its upstream is set once, before its schemas are mounted/)
    })
})

describe("GGMcpSchema", () => {
    const method = {success: IsString, permission: GG_NO_PERMISSIONS, description: "x"}
    const schema = <T extends Record<string, typeof method>>(methods: T, namespace = "a") => {
        const contract = new GGContractClass("A", methods)
        return new GGMcpSchema({
            contract,
            endpoint: MCP_ENDPOINT,
            namespace,
            // Every method a tool, built at runtime: tsc can't check a generic T's map (the typed check is its own test).
            tools: Object.fromEntries(Object.keys(methods).map(m => [m, GGMcp.tool()])) as never,
        })
    }

    test("tool names are the namespace and the method in snake case", () => {
        expect(schema({listFiles: method, getHTTPStatus: method}, "files").tools.map(t => t.name)).toEqual(["files_list_files", "files_get_http_status"])
    })

    test("a name outside [A-Za-z0-9_.-] or over 64 characters throws", () => {
        expect(() => schema({m: method}, "a b")).toThrow(/tool a b_m must be 1-64 letters/)
        expect(() => schema({m: method}, "x".repeat(63))).toThrow(/must be 1-64/)
        expect(schema({m: method}, "a.b-c").tools[0]?.name).toBe("a.b-c_m")
    })

    test("a tool without a description, in the contract or its options, throws", () => {
        expect(() => schema({m: {...method, description: undefined} as unknown as typeof method})).toThrow(/A\.m: a tool needs a description/)
        const contract = new GGContractClass("B", {m: {success: IsString, permission: GG_NO_PERMISSIONS}})
        const b = {contract, endpoint: MCP_ENDPOINT, namespace: "b"}
        expect(new GGMcpSchema({...b, tools: {m: GGMcp.tool({description: "y"})}}).tools[0]?.description).toBe("y")
        expect(new GGMcpSchema({...b, tools: {m: false}}).tools).toEqual([])
    })

    test("a non-object or nullable input throws; an optional object is arguments that may be left out", () => {
        expect(() => schema({m: {...method, input: IsString} as typeof method})).toThrow(/A\.m: a tool's arguments are an object/)
        expect(() => schema({m: {...method, input: IsObject({x: IsString}).orNull} as typeof method})).toThrow(/arguments are an object/)
        expect(() => schema({m: {...method, input: IsObject({x: IsString})} as typeof method})).not.toThrow()
        expect(() => schema({m: {...method, input: IsObject({x: IsString}).orUndefined} as typeof method})).not.toThrow()
    })

    test("a file input throws, pointing to false", () => {
        expect(() => schema({m: {...method, input: IsObject({file: IsFile})} as typeof method})).toThrow(/A\.m: a tool's arguments are JSON, and its input takes a file; set it to false/)
    })

    test("an endpoint path is static: subPaths serves the paths under it", () => {
        expect(() => new GGMcpEndpoint({path: "mcp*", use: []})).toThrow(/no wildcard or parameter; set subPaths/)
        expect(() => new GGMcpEndpoint({path: "mcp/:label", use: []})).toThrow(/no wildcard or parameter/)
        for (const path of ["/mcp", "mcp/", ""]) expect(() => new GGMcpEndpoint({path, use: []})).toThrow(/no leading or trailing \//)
    })

    test("tools must name every method, and only the contract's, each a GGMcp entry or false (tsc)", () => {
        const base = {contract: NotesApiContract, endpoint: MCP_ENDPOINT, namespace: "notes"}
        const tool = GGMcp.tool()
        // @ts-expect-error - reset has no decision
        void (() => new GGMcpSchema({...base, tools: {list: tool, get: tool, create: tool, remove: tool}}))
        // @ts-expect-error - gone isn't a method of NotesApi
        void (() => new GGMcpSchema({...base, tools: {list: tool, get: tool, create: tool, remove: tool, reset: false, gone: tool}}))
        // @ts-expect-error - a bare options object isn't an entry
        void (() => new GGMcpSchema({...base, tools: {list: {readOnly: true}, get: tool, create: tool, remove: tool, reset: false}}))
        const notes = new GGMcpSchema({...base, tools: {list: tool, get: tool, create: GGMcp.tool({description: "c"}), remove: tool, reset: false}})
        expect(notes.tools).toHaveLength(4)
        const served: GGMcpToolMethods<typeof notes.entries>[] = ["list", "get", "create", "remove"]
        // @ts-expect-error - reset is false: no tool
        served.push("reset")
    })
})
