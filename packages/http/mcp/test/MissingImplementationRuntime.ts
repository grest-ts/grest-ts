import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {GGMcpSchema} from "../src/index-node"
import {NOTES_AUTHORITY_HANDLER, NotesApi, NotesApiContract, NotesMcp, NotesService, USER_WIRE, USER_WIRE_HANDLER} from "./McpTestRuntime"

/** Mounts NotesMcp with no NotesApi on the server and no implementation for it. */
export class MissingImplementationRuntime extends GGRuntime {
    public static readonly NAME = "mcp-missing-impl"

    protected compose(): void {
        new GGHttp(new GGHttpServer()).mcp(NotesMcp)
    }
}

MissingImplementationRuntime.cli(import.meta.url).then()

/** Serves notes_remove, which has a requirement, from an MCP schema with no authority to decide it. */
export class NoAuthorityRuntime extends GGRuntime {
    public static readonly NAME = "mcp-no-authority"

    protected compose(): void {
        USER_WIRE_HANDLER.create(undefined)
        NOTES_AUTHORITY_HANDLER.create(undefined)
        const mcp = new GGMcpSchema({name: "bare", path: "bare-mcp", use: [USER_WIRE], tags: ["mcp"], contracts: {notes: NotesApiContract}})
        new GGHttp(new GGHttpServer()).http(NotesApi, new NotesService()).mcp(mcp)
    }
}

NoAuthorityRuntime.cli(import.meta.url).then()

/** Fills and defaults the same field of NotesApi.create. */
export class FillAndDefaultRuntime extends GGRuntime {
    public static readonly NAME = "mcp-fill-and-default"

    protected compose(): void {
        new GGHttp(new GGHttpServer())
            .http(NotesApi, new NotesService())
            .mcp(NotesMcp, {
                implementations: {clock: {now: async () => "12:00", broken: async () => ({at: "12:00"})}},
                fill: {ownerId: () => "u-x"},
                defaults: tool => tool.method === "create" ? {ownerId: () => "u-x"} : undefined,
            })
    }
}

FillAndDefaultRuntime.cli(import.meta.url).then()
