import {callOn, GGTest, GGTestContext, mockOf} from "@grest-ts/testkit"
import {FORBIDDEN, NOT_AUTHORIZED, NOT_FOUND, VALIDATION_ERROR} from "@grest-ts/schema"
import {callTool, discover, listTools, MCP_CANCELLED, MCP_UNKNOWN_TOOL} from "../testkit/index-testkit"
import {MCP_PROTOCOL_VERSION} from "../src/index-node"
import {ClockApi, ClockMcp, ClockSubPathsMcp, MCP_ENDPOINT, McpTestRuntime, NotesApi, NotesMcp, NotesService, TOO_LONG, USER_WIRE, WAITING} from "./McpTestRuntime"

describe("@grest-ts/mcp testkit", () => {
    GGTest.startInline(McpTestRuntime)

    const alice = new GGTestContext("Alice").beforeAll(() => {
        alice.set(USER_WIRE, "alice")
    })
    const carol = new GGTestContext("Carol").beforeAll(() => {
        carol.set(USER_WIRE, "carol")
    })

    test("a tool's success, typed as its contract method's", async () => {
        await callOn(NotesMcp, alice).get({id: "n1"}).toEqual({id: "n1", text: "hello"})
        await callOn(ClockMcp, alice).now().toEqual("12:00")
        await callOn(ClockMcp, alice).length({text: ""}).toEqual(0)
        await callOn(NotesMcp, alice).remove({id: "none"}).toBeUndefined()
    })

    test("a test context reaches a schema's tools as HTTP APIs: .apis() and ctx.callOn()", async () => {
        const bob = new GGTestContext("Bob").apis({notes: NotesMcp, notesHttp: NotesApi})
        bob.set(USER_WIRE, "alice")
        await bob.notes.get({id: "n1"}).toEqual({id: "n1", text: "hello"})
        await bob.notesHttp.get({id: "n1"}).toEqual({id: "n1", text: "hello"})
        await alice.callOn(NotesMcp).get({id: "nope"}).toBeError(NOT_FOUND)
        // @ts-expect-error - reset is false in NotesMcp: no tool
        void (() => bob.notes.reset())
    })

    test("contract errors, the authority's and validation, as their classes", async () => {
        await callOn(NotesMcp, alice).get({id: "nope"}).toBeError(NOT_FOUND).withContext({displayMessage: "No note nope"})
        await callOn(NotesMcp, alice).create({text: "far too long to be a note"}).toBeError(TOO_LONG).toEqual({max: 20})
        await callOn(NotesMcp, carol).remove({id: "n1"}).toBeError(FORBIDDEN).withContext({displayMessage: "Not yours: n1"})
        await callOn(NotesMcp, alice).create({text: ""}).toBeError(VALIDATION_ERROR).toMatchObject({text: expect.any(Array)})
    })

    test("the caller's context and mocks reach the call", async () => {
        await callOn(NotesMcp, alice).get({id: "n9"})
            .with(mockOf(NotesService).get.toEqual({id: "n9"}).andReturn({id: "n9", text: "mocked"}))
            .toEqual({id: "n9", text: "mocked"})
    })

    test("only the tools are offered (tsc)", () => {
        // @ts-expect-error - reset is false in NotesMcp: no tool
        void (() => callOn(NotesMcp, alice).reset())
    })

    test("listTools: the endpoint's tools, or one schema's", async () => {
        await listTools(NotesMcp, alice).toMatchObject([{name: "notes_list"}, {name: "notes_get"}, {name: "notes_create"}, {name: "notes_remove"}])
        const all = await listTools(MCP_ENDPOINT, alice)
        expect(all.map(tool => tool.name)).toContain("clock_now")
    })

    test("a tool the endpoint lacks is MCP_UNKNOWN_TOOL; callTool calls one by name", async () => {
        await callTool(MCP_ENDPOINT, "notes_reset", {}, alice).toBeError(MCP_UNKNOWN_TOOL)
        await callTool(MCP_ENDPOINT, "nötes_ünknown", {}, alice).toBeError(MCP_UNKNOWN_TOOL)
        await callTool(MCP_ENDPOINT, "clock_now", undefined, alice).toEqual("12:00")
        await callTool(MCP_ENDPOINT, "notes_remove", {id: "none"}, alice).toBeUndefined()
        await callTool(MCP_ENDPOINT, "notes_list", {}, new GGTestContext("Nobody")).toBeError(NOT_AUTHORIZED)
    })

    test("discover: the endpoint's version and instructions, as its caller", async () => {
        await discover(MCP_ENDPOINT, alice).toMatchObject({supportedVersions: [MCP_PROTOCOL_VERSION], instructions: "Notes and a clock."})
        await discover(MCP_ENDPOINT, new GGTestContext("Nobody")).toBeError(NOT_AUTHORIZED)
    })

    test(".at() sends to a sub path of an endpoint with subPaths, and only there", async () => {
        await callOn(ClockSubPathsMcp, alice).now().at("work").toEqual("12:00")
        await discover(ClockSubPathsMcp.endpoint, alice).at("work/deep").toMatchObject({supportedVersions: [MCP_PROTOCOL_VERSION]})
        await listTools(ClockSubPathsMcp, alice).at("work").toHaveLength(1)
        expect(() => callOn(NotesMcp, alice).list().at("work")).toThrow("MCP endpoint 'mcp' has no subPaths")
        expect(() => callOn(ClockSubPathsMcp, alice).now().at("/work")).toThrow("no leading or trailing /")
    })

    test("onProgress sees each progress notification", async () => {
        const seen: [number, number | undefined][] = []
        await callOn(ClockMcp, alice).count({to: 3}).onProgress((progress, total) => seen.push([progress, total])).toEqual(3)
        expect(seen).toEqual([[1, 3], [2, 3], [3, 3]])
    })

    test("cancelWhen closes the stream: the tool's GGCall.signal aborts, the call is MCP_CANCELLED", async () => {
        WAITING.reset()
        await callOn(ClockMcp, alice).wait().onProgress(() => {}).cancelWhen(WAITING.started.promise).toBeError(MCP_CANCELLED)
        await WAITING.stopped.promise
    })
})

describe.each([
    {transport: "HTTP", notes: NotesApi, clock: ClockApi},
    {transport: "MCP", notes: NotesMcp, clock: ClockMcp},
])("one case over $transport", ({notes, clock}) => {
    GGTest.startInline(McpTestRuntime)

    const alice = new GGTestContext("Alice").beforeAll(() => {
        alice.set(USER_WIRE, "alice")
    })

    test("an optional success left out is undefined over both", async () => {
        await callOn(clock, alice).maybe().toBeUndefined()
    })

    test("a note, and a missing one", async () => {
        await callOn(notes, alice).get({id: "n1"}).toEqual({id: "n1", text: "hello"})
        await callOn(notes, alice).get({id: "nope"}).toBeError(NOT_FOUND)
    })

    test(".result() resolves to the success or the error, without throwing", async () => {
        expect(await callOn(notes, alice).get({id: "n1"}).result()).toMatchObject({success: true, data: {id: "n1", text: "hello"}})
        const missing = await callOn(notes, alice).get({id: "nope"}).result()
        expect(missing).toBeInstanceOf(NOT_FOUND)
        expect(() => callOn(notes, alice).get({id: "nope"}).toBeError(NOT_FOUND).result()).toThrow("drop .toBeError()")
    })
})
