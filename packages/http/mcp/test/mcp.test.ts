import {GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {GG_NO_PERMISSIONS, GGContractClass, IsObject, IsString, SERVER_ERROR} from "@grest-ts/schema"
import {Client} from "@modelcontextprotocol/sdk/client/index.js"
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import {afterEach} from "vitest"
import {GGMcpSchema} from "../src/index-node"
import {FillAndDefaultRuntime, MissingImplementationRuntime, NoAuthorityRuntime} from "./MissingImplementationRuntime"
import {CALLS_SEEN, McpTestRuntime, NotesApi, NotesApiContract, NotesMcp} from "./McpTestRuntime"

const mcpUrl = (path = "mcp") => `${GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(NotesApi.name)}/${path}`

const clients: Client[] = []

async function connect(user: string, path?: string): Promise<Client> {
    const client = new Client({name: "test", version: "0"})
    await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(path)), {requestInit: {headers: {authorization: `Bearer ${user}`}}}))
    clients.push(client)
    return client
}

const text = (result: Awaited<ReturnType<Client["callTool"]>>) => (result.content as {type: string, text: string}[])[0]?.text

describe("MCP over HTTP", () => {
    GGTest.startInline(McpTestRuntime)

    afterEach(async () => {
        await Promise.all(clients.splice(0).map(c => c.close()))
        CALLS_SEEN.splice(0)
    })

    test("initialize reports the schema's name and the version", async () => {
        const client = await connect("alice")
        expect(client.getServerVersion()).toMatchObject({name: "notes", version: "1.2.3"})
    })

    test("lists the tagged methods of the listed contracts, by namespace and snake case", async () => {
        const {tools} = await (await connect("alice")).listTools()
        expect(tools.map(t => t.name)).toEqual(["notes_list", "notes_get", "notes_create", "notes_by_owner", "notes_remove", "notes_stats", "clock_now", "search"])
    })

    test("a tool's schemas come from its contract, docs included", async () => {
        const {tools} = await (await connect("alice")).listTools()
        const get = tools.find(t => t.name === "notes_get")
        expect(get).toMatchObject({
            description: "One note.",
            inputSchema: {type: "object", properties: {id: {type: "string", description: "The note's id, or first"}}, required: ["id"]},
            outputSchema: {type: "object", properties: {id: {type: "string"}, ownerId: {type: "string"}, text: {type: "string"}}},
            annotations: {readOnlyHint: true},
        })
        expect(tools.find(t => t.name === "notes_remove")).toMatchObject({annotations: {destructiveHint: true}})
        expect(tools.find(t => t.name === "notes_remove")?.outputSchema).toBeUndefined()
        // Not an object: wrapped, as MCP's structured output is one.
        expect(tools.find(t => t.name === "notes_list")?.outputSchema).toMatchObject({type: "object", properties: {result: {type: "array"}}, required: ["result"]})
    })

    test("a call returns the success as structured content and JSON text", async () => {
        const result = await (await connect("alice")).callTool({name: "notes_get", arguments: {id: "n1"}})
        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toEqual({id: "n1", ownerId: "u-alice", text: "hello"})
        expect(JSON.parse(text(result) ?? "")).toEqual({id: "n1", ownerId: "u-alice", text: "hello"})
        expect(CALLS_SEEN).toEqual(["alice notes_get ran"])
    })

    test("a non-object success is {result}; format overrides the text", async () => {
        const client = await connect("alice")
        const list = await client.callTool({name: "notes_list", arguments: {}})
        expect(list.structuredContent).toMatchObject({result: [{id: "n1"}]})
        const now = await client.callTool({name: "clock_now", arguments: {}})
        expect(now.structuredContent).toEqual({result: "12:00"})
        expect(text(now)).toBe("It is 12:00")
    })

    test("a contract error is isError with its type, message and data", async () => {
        const client = await connect("alice")
        const missing = await client.callTool({name: "notes_get", arguments: {id: "nope"}})
        expect(missing.isError).toBe(true)
        expect(JSON.parse(text(missing) ?? "")).toEqual({error: "NOT_FOUND", message: "No note nope"})
        const long = await client.callTool({name: "notes_create", arguments: {text: "far too long to be a note"}})
        expect(JSON.parse(text(long) ?? "")).toMatchObject({error: "TOO_LONG", data: {max: 20}})
        expect(CALLS_SEEN).toEqual(["alice notes_get failed", "alice notes_create failed"])
    })

    test("a success the contract doesn't allow is a SERVER_ERROR result", async () => {
        const result = await (await connect("alice")).callTool({name: "clock_broken", arguments: {}})
        expect(result.isError).toBe(true)
        expect(JSON.parse(text(result) ?? "")).toMatchObject({error: "SERVER_ERROR"})
        expect(CALLS_SEEN).toEqual(["alice clock_broken failed"])
    })

    test("input is validated by the contract", async () => {
        const result = await (await connect("alice")).callTool({name: "notes_get", arguments: {}})
        expect(JSON.parse(text(result) ?? "")).toMatchObject({error: "VALIDATION_ERROR", data: [{path: "id"}]})
    })

    test("the authority decides: refused is isError FORBIDDEN", async () => {
        const bob = await connect("bob")
        const refused = await bob.callTool({name: "notes_remove", arguments: {id: "n1"}})
        expect(refused.isError).toBe(true)
        expect(JSON.parse(text(refused) ?? "")).toEqual({error: "FORBIDDEN", message: "Not yours: n1"})
    })

    test("no wire credential is a 401 at the transport", async () => {
        const res = await fetch(mcpUrl(), {
            method: "POST",
            headers: {"content-type": "application/json", accept: "application/json, text/event-stream"},
            body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "tools/list"}),
        })
        expect(res.status).toBe(401)
        expect(await res.json()).toEqual({error: "NOT_AUTHORIZED", message: "Sign in first."})
        await expect(connect("mallory")).rejects.toThrow(/NOT_AUTHORIZED/)
    })

    test("fill: hidden from the schema, taken from context, refused from the caller", async () => {
        const client = await connect("bob")
        const {tools} = await client.listTools()
        expect(tools.find(t => t.name === "notes_create")?.inputSchema).toEqual({
            type: "object",
            properties: {text: {type: "string", minLength: 1, description: "What the note says"}},
            required: ["text"],
            additionalProperties: false,
        })
        const created = await client.callTool({name: "notes_create", arguments: {text: "hi"}})
        expect(created.structuredContent).toMatchObject({ownerId: "u-bob", text: "hi"})
        const forged = await client.callTool({name: "notes_create", arguments: {text: "hi", ownerId: "u-alice"}})
        expect(JSON.parse(text(forged) ?? "")).toMatchObject({error: "VALIDATION_ERROR", data: [{path: "ownerId"}]})
    })

    test("defaults: optional in the schema, the caller's value kept, context fills a left-out one", async () => {
        const bob = await connect("bob")
        const {tools} = await bob.listTools()
        expect(tools.find(t => t.name === "notes_by_owner")?.inputSchema).toEqual({
            type: "object",
            properties: {owner: {type: "string", description: "Whose notes. Defaults from the caller's context when left out."}},
            additionalProperties: false,
        })
        const own = await bob.callTool({name: "notes_by_owner", arguments: {}})
        expect((own.structuredContent as {result: {ownerId: string}[]}).result.every(n => n.ownerId === "u-bob")).toBe(true)
        const alices = await bob.callTool({name: "notes_by_owner", arguments: {owner: "u-alice"}})
        expect(alices.structuredContent).toMatchObject({result: [{id: "n1", ownerId: "u-alice"}]})
    })

    test("visible: a hidden tool is neither listed nor callable", async () => {
        const bob = await connect("bob")
        expect((await bob.listTools()).tools.map(t => t.name)).not.toContain("notes_stats")
        await expect(bob.callTool({name: "notes_stats", arguments: {}})).rejects.toThrow(/Unknown tool: notes_stats/)
        const alice = await connect("alice")
        expect((await alice.callTool({name: "notes_stats", arguments: {}})).structuredContent).toEqual({result: expect.any(Number)})
    })

    test("listed: a tool left out of the list is still callable and found by extra tools", async () => {
        const alice = await connect("alice")
        expect((await alice.listTools()).tools.map(t => t.name)).not.toContain("clock_broken")
        expect(text(await alice.callTool({name: "search", arguments: {query: "clock_"}}))).toBe("clock_now,clock_broken")
        expect(JSON.parse(text(await alice.callTool({name: "clock_broken", arguments: {}})) ?? "")).toMatchObject({error: "SERVER_ERROR"})
    })

    test("inputSchema and input: a tool's arguments mapped to the contract's input", async () => {
        const client = await connect("bob")
        expect((await client.callTool({name: "notes_get", arguments: {id: "first"}})).structuredContent).toMatchObject({id: "n1"})
        const refused = await client.callTool({name: "notes_get", arguments: {id: "firstly"}})
        expect(refused.isError).toBe(true)
        expect(JSON.parse(text(refused) ?? "")).toMatchObject({error: "VALIDATION_ERROR", data: [{path: "id", message: "Only first"}]})
        // The contract's own route is untouched.
        expect((await client.callTool({name: "notes_get", arguments: {id: "n1"}})).structuredContent).toMatchObject({id: "n1"})
    })

    test("outputSchema: false lists no outputSchema; output shapes what a call answers", async () => {
        const lean = await connect("alice", "mcp-lean")
        const {tools} = await lean.listTools()
        expect(tools.find(t => t.name === "notes_get")).toMatchObject({inputSchema: {properties: {id: {description: "The note's id"}}}})
        expect(tools.filter(t => t.outputSchema)).toEqual([])
        const got = await lean.callTool({name: "notes_get", arguments: {id: "n1"}})
        expect(got.structuredContent).toEqual({id: "n1", text: "hello"})
        expect(JSON.parse(text(got) ?? "")).toEqual({id: "n1", text: "hello"})
    })

    test("subPaths: served under its path too, and only there", async () => {
        const labelled = await connect("alice", "mcp-lean/my-label")
        expect((await labelled.listTools()).tools.map(t => t.name)).toContain("notes_get")
        await expect(connect("alice", "mcp/my-label")).rejects.toThrow()
    })

    test("an extra tool's listed hook decides only its listing", async () => {
        const alice = await connect("alice")
        expect((await alice.listTools()).tools.map(t => t.name)).not.toContain("secret_helper")
        expect(text(await alice.callTool({name: "secret_helper", arguments: {}}))).toBe("helped")
    })

    test("an untagged method is no tool", async () => {
        await expect((await connect("alice")).callTool({name: "notes_reset", arguments: {}})).rejects.toThrow(/Unknown tool: notes_reset/)
    })

    test("an extra tool sees the caller's tools", async () => {
        const bob = await connect("bob")
        expect(text(await bob.callTool({name: "search", arguments: {query: "notes_"}}))).toBe("notes_list,notes_get,notes_create,notes_by_owner,notes_remove")
    })
})

describe("GGMcpSchema construction", () => {
    const method = {success: IsString, errors: [SERVER_ERROR], permission: GG_NO_PERMISSIONS, description: "x", tags: ["mcp"] as const}

    test("derives tool names from namespace and method", () => {
        expect(NotesMcp.tools.map(t => t.name)).toContain("notes_list")
        const schema = new GGMcpSchema({name: "s", path: "mcp", tags: ["mcp"], contracts: {files: new GGContractClass("A", {listFiles: method, getHTTPStatus: method})}})
        expect(schema.tools.map(t => t.name)).toEqual(["files_list_files", "files_get_http_status"])
        expect({...NotesMcp.contracts, more: NotesApiContract}).toMatchObject({notes: NotesApiContract})
    })

    test("a contract with no tagged method throws", () => {
        expect(() => new GGMcpSchema({name: "s", path: "mcp", tags: ["mcp-admin"], contracts: {a: new GGContractClass("A", {m: method})}}))
            .toThrow(/A \(a\) has no method tagged mcp-admin/)
    })

    test("a served method without a description throws", () => {
        expect(() => new GGMcpSchema({name: "s", path: "mcp", tags: ["mcp"], contracts: {a: new GGContractClass("A", {m: {...method, description: undefined}})}}))
            .toThrow(/A\.m needs a description/)
    })

    test("an invalid, too long or duplicate name throws", () => {
        expect(() => new GGMcpSchema({name: "s", path: "mcp", tags: ["mcp"], contracts: {"a.b": new GGContractClass("A", {m: method})}}))
            .toThrow(/may use only letters/)
        expect(() => new GGMcpSchema({name: "s", path: "mcp", tags: ["mcp"], maxNameLength: 5, contracts: {a: new GGContractClass("A", {method})}}))
            .toThrow(/a_method .* is longer than 5/)
        expect(() => new GGMcpSchema({name: "s", path: "mcp", tags: ["mcp"], contracts: {a: new GGContractClass("A", {fooBar: method, foo_bar: method})}}))
            .toThrow(/A\.fooBar and A\.foo_bar|A\.foo_bar and A\.fooBar/)
    })

    test("a non-object input throws", () => {
        expect(() => new GGMcpSchema({name: "s", path: "mcp", tags: ["mcp"], contracts: {a: new GGContractClass("A", {m: {...method, input: IsString}})}}))
            .toThrow(/A\.m takes no object/)
        expect(() => new GGMcpSchema({name: "s", path: "mcp", tags: ["mcp"], contracts: {a: new GGContractClass("A", {m: {...method, input: IsObject({x: IsString}).orNull}})}}))
            .toThrow(/A\.m takes no object/)
        expect(() => new GGMcpSchema({name: "s", path: "mcp", tags: ["mcp"], contracts: {a: new GGContractClass("A", {m: {...method, input: IsObject({x: IsString})}})}}))
            .not.toThrow()
    })
})

describe("mounting", () => {
    test("a contract with no implementation throws at mount, naming it", async () => {
        let caught: unknown
        try {
            await GGTest.startInline(MissingImplementationRuntime)
        } catch (e) {
            caught = e
        }
        expect((caught as Error)?.message ?? String(caught)).toMatch(/NotesApi\.list has no implementation/)
    })

    test("a tool's requirements need the MCP schema's authority, checked at start", async () => {
        let caught: unknown
        try {
            await GGTest.startInline(NoAuthorityRuntime)
        } catch (e) {
            caught = e
        }
        expect((caught as Error)?.message ?? String(caught)).toMatch(/bare\/notes: remove declare requirements/)
    })

    test("a field both filled and defaulted throws at mount", async () => {
        let caught: unknown
        try {
            await GGTest.startInline(FillAndDefaultRuntime)
        } catch (e) {
            caught = e
        }
        expect((caught as Error)?.message ?? String(caught)).toMatch(/NotesApi\.create both fills and defaults ownerId/)
    })
})
