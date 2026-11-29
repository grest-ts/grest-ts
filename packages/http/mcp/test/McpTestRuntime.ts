import {GGAuthority, GGCall, GGHeader, GGHttp, GGHttpSchema, GGHttpServer, GGRpc} from "@grest-ts/http"
import {GGContextKey} from "@grest-ts/context"
import {GGRuntime} from "@grest-ts/runtime"
import {
    ERROR,
    FORBIDDEN,
    GG_NO_PERMISSIONS,
    GGContractClass,
    type GGRequirement,
    IsArray,
    IsNumber,
    IsObject,
    IsString,
    NOT_AUTHORIZED,
    NOT_FOUND,
    requirementField,
    SERVER_ERROR,
    VALIDATION_ERROR,
} from "@grest-ts/schema"
import {GGMcpSchema} from "../src/index-node"

export const USER_WIRE = new GGHeader("authorization", {scheme: "bearer"})
export const OTHER_WIRE = new GGHeader("x-other", {key: "mcpTestOther"})
export const USER = new GGContextKey("mcpTestUser", IsObject({id: IsString, name: IsString}))
export const NOTES_AUTHORITY = new GGAuthority("notes")

const REQ_ERRORS = [NOT_AUTHORIZED, FORBIDDEN] as const
const may = (action: string): GGRequirement<string, typeof REQ_ERRORS[number]> =>
    Object.freeze({__permission: "requirement", action, resource: {type: "notes:note", id: {field: "id"}}, errors: REQ_ERRORS})

export const TOO_LONG = ERROR.badRequest("TOO_LONG", IsObject({max: IsNumber}))

export const IsNote = IsObject({
    id: IsString,
    text: IsString,
})
export type Note = typeof IsNote.infer

export const NotesApiContract = new GGContractClass("NotesApi", {
    list: {
        success: IsArray(IsNote),
        errors: [SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "Every note.",
    },
    get: {
        input: IsObject({id: IsString.docs({description: "The note's id"})}),
        success: IsNote,
        errors: [NOT_FOUND, VALIDATION_ERROR, SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "One note.",
    },
    create: {
        input: IsObject({text: IsString.nonEmpty}),
        success: IsNote,
        errors: [TOO_LONG, VALIDATION_ERROR, SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
    },
    remove: {
        input: IsObject({id: IsString}),
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: may("notes:Delete"),
        description: "Deletes a note.",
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
        remove: GGRpc.POST("remove"),
        reset: GGRpc.POST("reset"),
    },
})

const NOTES_MCP = {
    contract: NotesApiContract,
    path: "mcp",
    namespace: "notes",
    tools: {
        list: {readOnly: true},
        get: {readOnly: true, title: "Read a note"},
        create: {description: "Writes a note, at most 20 characters."},
        remove: {destructive: true, idempotent: true, openWorld: false},
        reset: false,
    },
} as const

export const NotesMcp = new GGMcpSchema({...NOTES_MCP, use: [USER_WIRE, NOTES_AUTHORITY]})

/** A second module on the same path: its own contract, no authority. */
export const ClockApiContract = new GGContractClass("ClockApi", {
    now: {
        success: IsString,
        errors: [SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "The server's clock.",
    },
    broken: {
        success: IsObject({at: IsString}),
        errors: [SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "Answers what its contract doesn't allow.",
    },
    count: {
        input: IsObject({to: IsNumber}),
        success: IsNumber,
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "Counts to `to`, reporting progress.",
    },
    wait: {
        success: IsString,
        errors: [SERVER_ERROR],
        permission: GG_NO_PERMISSIONS,
        description: "Waits until the caller goes away, or the test releases it.",
    },
})

export const ClockApi = new GGHttpSchema({
    contract: ClockApiContract,
    pathPrefix: "api/clock",
    use: [USER_WIRE],
    routes: {
        now: GGRpc.GET("now"),
        broken: GGRpc.GET("broken"),
        count: GGRpc.GET("count"),
        wait: GGRpc.GET("wait"),
    },
})

const CLOCK_MCP = {contract: ClockApiContract, namespace: "clock", use: [USER_WIRE]}

export const ClockMcp = new GGMcpSchema({...CLOCK_MCP, path: "mcp", tools: {now: {}, broken: {}, count: {}, wait: {}}})

const USERS: Record<string, {id: string, name: string}> = {
    alice: {id: "u-alice", name: "alice"},
    bob: {id: "u-bob", name: "bob"},
    carol: {id: "u-carol", name: "carol"},
}

export const USER_WIRE_HANDLER = USER_WIRE.define(() => ({
    process: async () => {
        const user = USERS[USER_WIRE.get() ?? ""]
        if (!user) throw new NOT_AUTHORIZED({displayMessage: "Sign in first."})
        USER.set(user)
    },
    challenge: sent => `Bearer realm="notes"${sent ? `, error="invalid_token"` : ""}`,
}))

/** alice deletes any note, carol only her own (`c…`), bob none: his listing leaves notes_remove out. */
export const NOTES_AUTHORITY_HANDLER = NOTES_AUTHORITY.define(() => ({
    authorize: async (_call: unknown, requirements: readonly GGRequirement[], input: unknown) => {
        const user = USER.assert().name
        const id = String(requirementField(input, "id"))
        if (requirements.length && user !== "alice" && !(user === "carol" && id.startsWith("c"))) {
            throw new FORBIDDEN({displayMessage: `Not yours: ${id}`})
        }
    },
    canList: async (_call: unknown, requirements: readonly GGRequirement[]) => !requirements.length || USER.assert().name !== "bob",
}))

export class NotesService {
    private notes: Note[] = [{id: "n1", text: "hello"}]

    public list = async (): Promise<Note[]> => this.notes
    public get = async ({id}: {id: string}): Promise<Note> => {
        const note = this.notes.find(n => n.id === id)
        if (!note) throw new NOT_FOUND({displayMessage: `No note ${id}`})
        return note
    }
    public create = async ({text}: {text: string}): Promise<Note> => {
        if (text.length > 20) throw new TOO_LONG({max: 20})
        const note = {id: `n${this.notes.length + 1}`, text}
        this.notes.push(note)
        return note
    }
    public remove = async ({id}: {id: string}): Promise<void> => {
        this.notes = this.notes.filter(n => n.id !== id)
    }
    public reset = async (): Promise<void> => {
        this.notes = []
    }
}

/** What `wait` saw, for the test to await: the runtime runs inline in tests. */
function deferred(): {promise: Promise<void>, resolve: () => void} {
    let resolve = () => {}
    const promise = new Promise<void>(r => resolve = r)
    return {promise, resolve}
}

export const WAITING = {
    started: deferred(),
    stopped: deferred(),
    released: deferred(),
    /** Progress `wait` reports when it starts, if any. */
    progress: undefined as {progress: number, total: number} | undefined,
    reset() {
        this.started = deferred()
        this.stopped = deferred()
        this.released = deferred()
        this.progress = undefined
    },
}

export class ClockService {
    public now = async (): Promise<string> => "12:00"
    public broken = async (): Promise<{at: string}> => ({} as {at: string})
    public count = async ({to}: {to: number}): Promise<number> => {
        for (let i = 1; i <= to; i++) GGCall.progress(i, to)
        return to
    }
    public wait = async (): Promise<string> => {
        const signal = GGCall.signal
        if (WAITING.progress) GGCall.progress(WAITING.progress.progress, WAITING.progress.total)
        WAITING.started.resolve()
        await Promise.race([new Promise(resolve => signal.addEventListener("abort", resolve)), WAITING.released.promise])
        WAITING.stopped.resolve()
        return "stopped"
    }
}

/** McpTestRuntime's server, for a request that skips the test router. */
export const TEST_SERVER = {port: 0}

export class McpTestRuntime extends GGRuntime {
    public static readonly NAME = "mcp-test"

    protected compose(): void {
        const server = new GGHttpServer()
        server.onStart(() => {
            TEST_SERVER.port = server.port ?? 0
        })
        USER_WIRE_HANDLER.create(undefined)
        NOTES_AUTHORITY_HANDLER.create(undefined)
        const notes = new NotesService()
        const clock = new ClockService()
        new GGHttp(server)
            .http(NotesApi, notes)
            .mcp(NotesMcp, notes)
        new GGHttp(server)
            .http(ClockApi, clock)
            .mcp(ClockMcp, clock)
            .mcp(new GGMcpSchema({...CLOCK_MCP, path: "clock*", tools: {now: {}, broken: false, count: false, wait: false}}), clock)
    }
}

McpTestRuntime.cli(import.meta.url).then()

/** Two schemas of one path that both name a tool `clock_now`. */
export class NameClashRuntime extends GGRuntime {
    public static readonly NAME = "mcp-name-clash"

    protected compose(): void {
        USER_WIRE_HANDLER.create(undefined)
        const other = new GGContractClass("OtherClockApi", {now: ClockApiContract.methods.now})
        new GGHttp(new GGHttpServer())
            .mcp(ClockMcp, new ClockService())
            .mcp(new GGMcpSchema({contract: other, path: "mcp", namespace: "clock", use: [USER_WIRE], tools: {now: {}}}), {now: async () => "13:00"})
    }
}

NameClashRuntime.cli(import.meta.url).then()

/** A schema joining /mcp with a wire the first one doesn't have. */
export class WireMismatchRuntime extends GGRuntime {
    public static readonly NAME = "mcp-wire-mismatch"

    protected compose(): void {
        USER_WIRE_HANDLER.create(undefined)
        new GGHttp(new GGHttpServer())
            .mcp(ClockMcp, new ClockService())
            .mcp(new GGMcpSchema({...NOTES_MCP, use: [USER_WIRE, OTHER_WIRE, NOTES_AUTHORITY]}), new NotesService())
    }
}

WireMismatchRuntime.cli(import.meta.url).then()

/** notes_remove has a requirement, and this schema has no authority to decide it. */
export class NoAuthorityRuntime extends GGRuntime {
    public static readonly NAME = "mcp-no-authority"

    protected compose(): void {
        USER_WIRE_HANDLER.create(undefined)
        new GGHttp(new GGHttpServer()).mcp(new GGMcpSchema({...NOTES_MCP, use: [USER_WIRE]}), new NotesService())
    }
}

NoAuthorityRuntime.cli(import.meta.url).then()
