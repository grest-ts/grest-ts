import {GGAuthority, GGHeader, GGHttp, GGHttpSchema, GGHttpServer, GGRpc} from "@grest-ts/http"
import {GGContextKey} from "@grest-ts/context"
import {GGRuntime} from "@grest-ts/runtime"
import {
    ERROR,
    FORBIDDEN,
    GG_NO_PERMISSIONS,
    GGContractClass,
    type GGRequirement,
    IsArray,
    IsObject,
    IsString,
    IsNumber,
    NOT_AUTHORIZED,
    NOT_FOUND,
    requirementField,
    SERVER_ERROR,
    VALIDATION_ERROR,
} from "@grest-ts/schema"
import {GGMcpSchema} from "../src/index-node"

declare module "@grest-ts/schema" {
    interface GGMethodTags {
        mcp: true
        "mcp-admin": true
    }
}

export const USER_WIRE = new GGHeader("authorization", {scheme: "bearer"})
export const USER = new GGContextKey("mcpTestUser", IsObject({id: IsString, name: IsString}))
export const NOTES_AUTHORITY = new GGAuthority("notes")

const REQ_ERRORS = [NOT_AUTHORIZED, FORBIDDEN] as const
const may = (action: string): GGRequirement<string, typeof REQ_ERRORS[number]> =>
    Object.freeze({__permission: "requirement", action, resource: {type: "notes:note", id: {field: "id"}}, errors: REQ_ERRORS})

export const TOO_LONG = ERROR.badRequest("TOO_LONG", IsObject({max: IsNumber}))

export const IsNote = IsObject({
    id: IsString,
    ownerId: IsString,
    text: IsString,
})
export type Note = typeof IsNote.infer

export const NotesApiContract = new GGContractClass("NotesApi", {
    list: {
        success: IsArray(IsNote),
        errors: [SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "Every note.",
        tags: ["mcp"],
    },
    get: {
        input: IsObject({id: IsString.docs({description: "The note's id"})}),
        success: IsNote,
        errors: [NOT_FOUND, VALIDATION_ERROR, SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "One note.",
        tags: ["mcp"],
    },
    create: {
        input: IsObject({ownerId: IsString, text: IsString.nonEmpty.docs({description: "What the note says"})}),
        success: IsNote,
        errors: [TOO_LONG, VALIDATION_ERROR, SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "Writes a note as the caller.",
        tags: ["mcp"],
    },
    byOwner: {
        input: IsObject({owner: IsString.docs({description: "Whose notes"})}),
        success: IsArray(IsNote),
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "The notes of one owner.",
        tags: ["mcp"],
    },
    remove: {
        input: IsObject({id: IsString}),
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: may("notes:Delete"),
        description: "Deletes a note.",
        tags: ["mcp"],
    },
    stats: {
        success: IsNumber,
        errors: [SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "How many notes there are.",
        tags: ["mcp-admin"],
    },
    reset: {
        errors: [SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
    },
})

export const NotesApi = new GGHttpSchema({
    contract: NotesApiContract,
    pathPrefix: "api/notes",
    use: [USER_WIRE, NOTES_AUTHORITY],
    routes: {
        list: GGRpc.GET("list"),
        get: GGRpc.GET("get"),
        create: GGRpc.POST("create"),
        byOwner: GGRpc.GET("by-owner"),
        remove: GGRpc.POST("remove"),
        stats: GGRpc.GET("stats"),
        reset: GGRpc.POST("reset"),
    },
})

/** Mounted on no HTTP schema: its implementation is passed to .mcp(). */
export const ClockApiContract = new GGContractClass("ClockApi", {
    now: {
        success: IsString,
        errors: [SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "The server's clock.",
        tags: ["mcp"],
    },
    broken: {
        success: IsObject({at: IsString}),
        errors: [SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "Answers what its contract doesn't allow.",
        tags: ["mcp"],
    },
})

export const NotesMcp = new GGMcpSchema({
    name: "notes",
    path: "mcp",
    use: [USER_WIRE, NOTES_AUTHORITY],
    tags: ["mcp", "mcp-admin"],
    contracts: {notes: NotesApiContract, clock: ClockApiContract},
})

/** The same tools at `mcp-lean` and every path under it, listed without outputSchema. */
export const NotesLeanMcp = new GGMcpSchema({...NotesMcp, name: "notes-lean", path: "mcp-lean", subPaths: true})

const USERS: Record<string, {id: string, name: string}> = {
    alice: {id: "u-alice", name: "alice"},
    bob: {id: "u-bob", name: "bob"},
}

export const USER_WIRE_HANDLER = USER_WIRE.define(() => ({
    process: async () => {
        const user = USERS[USER_WIRE.get() ?? ""]
        if (!user) throw new NOT_AUTHORIZED({displayMessage: "Sign in first."})
        USER.set(user)
    },
}))

/** Only alice deletes. */
export const NOTES_AUTHORITY_HANDLER = NOTES_AUTHORITY.define(() => ({
    authorize: async (_call: unknown, requirements: readonly GGRequirement[], input: unknown) => {
        if (requirements.length && USER.assert().name !== "alice") {
            throw new FORBIDDEN({displayMessage: `Not yours: ${String(requirementField(input, "id"))}`})
        }
    },
}))

export class NotesService {
    private notes: Note[] = [{id: "n1", ownerId: "u-alice", text: "hello"}]

    public list = async (): Promise<Note[]> => this.notes
    public get = async ({id}: {id: string}): Promise<Note> => {
        const note = this.notes.find(n => n.id === id)
        if (!note) throw new NOT_FOUND({displayMessage: `No note ${id}`})
        return note
    }
    public create = async ({ownerId, text}: {ownerId: string, text: string}): Promise<Note> => {
        if (text.length > 20) throw new TOO_LONG({max: 20})
        const note = {id: `n${this.notes.length + 1}`, ownerId, text}
        this.notes.push(note)
        return note
    }
    public byOwner = async ({owner}: {owner: string}): Promise<Note[]> => this.notes.filter(n => n.ownerId === owner)
    public remove = async ({id}: {id: string}): Promise<void> => {
        this.notes = this.notes.filter(n => n.id !== id)
    }
    public stats = async (): Promise<number> => this.notes.length
    public reset = async (): Promise<void> => {
        this.notes = []
    }
}

/** The calls `onCall` saw, in order. The runtime runs inline in tests, so they read it directly. */
export const CALLS_SEEN: string[] = []

export class McpTestRuntime extends GGRuntime {
    public static readonly NAME = "mcp-test"

    protected compose(): void {
        const server = new GGHttpServer()
        USER_WIRE_HANDLER.create(undefined)
        NOTES_AUTHORITY_HANDLER.create(undefined)
        new GGHttp(server)
            .http(NotesApi, new NotesService())
            .mcp(NotesMcp, {
                version: "1.2.3",
                implementations: {clock: {now: async () => "12:00", broken: async () => ({} as {at: string})}},
                fill: {ownerId: () => USER.assert().id},
                defaults: {owner: () => USER.assert().id},
                visible: tools => tools.filter(tool => tool.name !== "notes_stats" || USER.assert().name === "alice"),
                // Callable, and found by search, but not listed.
                listed: tools => tools.filter(tool => tool.name !== "clock_broken"),
                // notes_get takes `first` for the first note's id.
                inputSchema: (tool, schema) => tool.name !== "notes_get" ? schema : {
                    ...schema,
                    properties: {...schema.properties, id: {type: "string", description: "The note's id, or first"}},
                },
                input: (tool, args) => {
                    if (tool.name !== "notes_get" || typeof args.id !== "string" || !args.id.startsWith("first")) return args
                    if (args.id !== "first") throw new VALIDATION_ERROR([{path: "id", code: "label", message: "Only first"}])
                    return {...args, id: "n1"}
                },
                annotate: tool => tool.method === "remove" ? {destructiveHint: true} : {readOnlyHint: true},
                format: (tool, output) => tool.name === "clock_now" ? `It is ${String(output)}` : JSON.stringify(output),
                onCall: async (tool, _ctx, next) => {
                    const result = await next()
                    CALLS_SEEN.push(`${USER.assert().name} ${tool.name} ${result.isError ? "failed" : "ran"}`)
                    return result
                },
                extraTools: [{
                    tool: {
                        name: "search",
                        description: "Finds tools by a word in their name.",
                        inputSchema: {type: "object", properties: {query: {type: "string"}}, required: ["query"]},
                    },
                    call: async (args, _ctx, tools) => {
                        const hits = (await tools.list()).map(t => t.name).filter(name => name.includes(String(args.query)))
                        return {content: [{type: "text", text: hits.join(",")}]}
                    },
                }, {
                    tool: {name: "secret_helper", description: "Listed only when asked for.", inputSchema: {type: "object", properties: {}}},
                    listed: ctx => ctx.request.headers["x-list-helper"] === "yes",
                    call: async () => ({content: [{type: "text", text: "helped"}]}),
                }],
            })
            .mcp(NotesLeanMcp, {
                implementations: {clock: {now: async () => "12:00", broken: async () => ({} as {at: string})}},
                fill: {ownerId: () => USER.assert().id},
                defaults: {owner: () => USER.assert().id},
                outputSchema: false,
                output: (tool, output) => {
                    if (tool.name !== "notes_get") return output
                    const {ownerId: _hidden, ...shown} = output as Note
                    return shown
                },
            })
    }
}

McpTestRuntime.cli(import.meta.url).then()
