import {FORBIDDEN, type GGRequirement, NOT_AUTHORIZED, NOT_FOUND, requirementField} from "@grest-ts/schema"
import {DOCS_AUTHORITY, RequirementDocsLiveApi} from "./api/RequirementApi"
import {USER_DATA} from "./WireAuthService"

// `${user} ${action} ${type}/${id}` the authority allows.
const ALLOWED = new Set([
    "alice docs:Read docs:doc/d1",
    "alice docs:Write docs:doc/d1",
    "alice docs:Write docs:folder/f1",
    "alice docs:Write docs:desk/alice",
    "bob docs:Write docs:doc/d1",
])

/** What the authority was asked, in order. The runtime runs inline in tests, so they read it directly. */
export const AUTHORITY_SEEN: string[] = []

export const DOCS_AUTHORITY_HANDLER = DOCS_AUTHORITY.define((seen: string[]) => ({
    authorize: async (call: {method: string}, requirements: readonly GGRequirement[], input: unknown) => {
        // A public method the authority refuses anyway, as it would a caller it can't place.
        if (call.method === "refused") throw new NOT_AUTHORIZED()
        for (const r of requirements) {
            seen.push(`${r.action} ${JSON.stringify(input ?? null)}`)
            if (r.list) continue
            const fromInput = r.resource?.id && "field" in r.resource.id ? requirementField(input, r.resource.id.field) : undefined
            const resource = fromInput === undefined && r.createOn ? r.createOn : r.resource!
            const parent = resource.in && requirementField(input, resource.in.field) as {type: string, id: string}
            const id = resource.id && "field" in resource.id ? requirementField(input, resource.id.field) : undefined
            const target = parent ? `${parent.type}/${parent.id}` : `${resource.type}/${id}`
            if (ALLOWED.has(`${USER_DATA.get()!.username} ${r.action} ${target}`)) continue
            throw r.hidden ? new NOT_FOUND() : new FORBIDDEN()
        }
    },
}))

export class RequirementDocsService {
    public read = async ({docId}: {docId: string}): Promise<string> => `read:${docId}`
    public publish = async ({docId}: {docId: string, text: string}): Promise<string> => `published:${docId}`
    public save = async ({docId, folderId}: {docId?: string, folderId: string}): Promise<string> => docId ? `updated:${docId}` : `created-in:${folderId}`
    public file = async ({docId, place}: {docId: string, place: {type: string}}): Promise<string> => `filed:${docId}:${place.type}`
    public list = async (): Promise<string[]> => ["d1"]
    public refused = async (): Promise<string> => "never"
}

export class RequirementDocsLiveService {
    public handleConnection = (incoming: typeof RequirementDocsLiveApi.clientToServer): void => {
        const docs = new RequirementDocsService()
        incoming.on({
            read: docs.read,
            publish: docs.publish,
            ping: async () => "pong",
            refused: docs.refused,
            denied: async () => {
                throw new FORBIDDEN()
            },
            // The types say throw; an untyped handler returning the error must still answer with it.
            gone: async () => new NOT_FOUND() as never,
            oops: async () => new NOT_FOUND() as never,
        })
    }
}
