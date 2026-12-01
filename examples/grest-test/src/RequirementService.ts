import {FORBIDDEN, type GGRequirement, NOT_FOUND, requirementField} from "@grest-ts/schema"
import {DOCS_AUTHORITY, type DocsRequirement} from "./api/RequirementApi"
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
    authorize: async (_call: unknown, requirements: readonly GGRequirement[], input: unknown) => {
        for (const {action, target} of requirements as readonly DocsRequirement[]) {
            seen.push(`${action} ${JSON.stringify(input ?? null)}`)
            if ("list" in target) continue
            const parent = "parent" in target ? requirementField(input, target.parent) as {type: string, id: string} : undefined
            const resource = parent ? `${parent.type}/${parent.id}` : "type" in target ? `${target.type}/${String(requirementField(input, target.field))}` : ""
            if (ALLOWED.has(`${USER_DATA.get()!.username} ${action} ${resource}`)) continue
            throw "hidden" in target && target.hidden ? new NOT_FOUND() : new FORBIDDEN()
        }
    },
}))

export class RequirementDocsService {
    public read = async ({docId}: {docId: string}): Promise<string> => `read:${docId}`
    public publish = async ({docId}: {docId: string, text: string}): Promise<string> => `published:${docId}`
    public create = async ({folderId}: {folderId: string}): Promise<string> => `created-in:${folderId}`
    public update = async ({docId}: {docId: string}): Promise<string> => `updated:${docId}`
    public file = async ({docId, place}: {docId: string, place: {type: string}}): Promise<string> => `filed:${docId}:${place.type}`
    public list = async (): Promise<string[]> => ["d1"]
}
