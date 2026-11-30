import {callOn, GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {GGContext} from "@grest-ts/context"
import {FORBIDDEN, type GGContractMethod, NOT_FOUND, VALIDATION_ERROR} from "@grest-ts/schema"
import {afterEach} from "vitest"
import {RequirementDocsApi, RequirementDocsApiContract, RequirementDocsLiveApi} from "../src/api/RequirementApi"
import {USER_TOKEN_WIRE} from "../src/api/WireAuthApi"
import {RequirementRuntime} from "../src/RequirementRuntime"
import {AUTHORITY_SEEN} from "../src/RequirementService"
import {RequirementMissingAuthorityRuntime} from "../src/RequirementMissingAuthorityRuntime"
import {RequirementWsMissingAuthorityRuntime} from "../src/RequirementWsMissingAuthorityRuntime"
import {openRawSocket} from "./rawSocket"

function as(user: string): GGContext {
    const scope = new GGContext("requirement-test")
    scope.set(USER_TOKEN_WIRE, user)
    return scope
}

describe("requirements — HTTP end-to-end", () => {

    GGTest.startInline(RequirementRuntime)

    let scope: GGContext | undefined
    afterEach(async () => {
        scope?.reset()
        scope = undefined
        AUTHORITY_SEEN.splice(0)
    })

    test("the authority allows: the handler runs", async () => {
        scope = as("alice")
        expect(await callOn(RequirementDocsApi, scope).read({docId: "d1"})).toBe("read:d1")
    })

    test("the authority refuses a hidden resource as NOT_FOUND", async () => {
        scope = as("alice")
        await callOn(RequirementDocsApi, scope).read({docId: "d2"}).toBeError(NOT_FOUND)
    })

    test("the authority sees the validated input, and invalid input never reaches it", async () => {
        scope = as("alice")
        await callOn(RequirementDocsApi, scope).publish({docId: "d1", text: ""}).toBeError(VALIDATION_ERROR)
        expect(AUTHORITY_SEEN.splice(0)).toEqual([])
        expect(await callOn(RequirementDocsApi, scope).publish({docId: "d1", text: "hi"})).toBe("published:d1")
        expect(AUTHORITY_SEEN.splice(0)).toEqual([`docs:Write {"docId":"d1","text":"hi"}`])
    })

    test("allOf: the wire's permission is checked first, before the input is read", async () => {
        scope = as("bob") // may write d1, but lacks WIRE_ADMIN
        await callOn(RequirementDocsApi, scope).publish({docId: "d1", text: "hi"}).toBeError(FORBIDDEN)
        expect(AUTHORITY_SEEN.splice(0)).toEqual([])
    })

    test("upsert: an id checks the resource, no id checks the parent", async () => {
        scope = as("alice")
        expect(await callOn(RequirementDocsApi, scope).save({docId: "d1", folderId: "f9"})).toBe("updated:d1")
        expect(await callOn(RequirementDocsApi, scope).save({folderId: "f1"})).toBe("created-in:f1")
        await callOn(RequirementDocsApi, scope).save({folderId: "f9"}).toBeError(FORBIDDEN)
    })

    test("in: decided on the parent the input names", async () => {
        scope = as("alice")
        expect(await callOn(RequirementDocsApi, scope).file({docId: "d1", place: {type: "docs:folder", id: "f1"}})).toBe("filed:d1:docs:folder")
        expect(AUTHORITY_SEEN.splice(0).map(s => s.split(" ")[0])).toEqual(["docs:Write", "docs:Write"])
        await callOn(RequirementDocsApi, scope).file({docId: "d1", place: {type: "docs:folder", id: "f9"}}).toBeError(FORBIDDEN)
        expect(await callOn(RequirementDocsApi, scope).file({docId: "d1", place: {type: "docs:desk", id: "alice"}})).toBe("filed:d1:docs:desk")
        await callOn(RequirementDocsApi, scope).file({docId: "d1", place: {type: "docs:desk", id: "bob"}}).toBeError(FORBIDDEN)
        AUTHORITY_SEEN.splice(0)
    })

    test("the authority refusing a public method answers NOT_AUTHORIZED, unlisted, not SERVER_ERROR", async () => {
        scope = as("alice")
        expect(await callOn(RequirementDocsApi, scope).refused().result()).toMatchObject({type: "NOT_AUTHORIZED"})
    })

    test("list: the authority is asked, with no resource", async () => {
        scope = as("bob")
        expect(await callOn(RequirementDocsApi, scope).list()).toEqual(["d1"])
        expect(AUTHORITY_SEEN.splice(0)).toEqual(["docs:Read null"])
    })

    test("the requirement's errors are on the contract", () => {
        const read: GGContractMethod = RequirementDocsApiContract.methods.read
        expect(read.errors?.map(e => e.TYPE)).toEqual(["SERVER_ERROR", "VALIDATION_ERROR", "NOT_AUTHORIZED", "FORBIDDEN", "NOT_FOUND"])
    })
})

describe("requirements — WebSocket end-to-end", () => {

    GGTest.startInline(RequirementRuntime)

    afterEach(() => {
        AUTHORITY_SEEN.splice(0)
    })

    async function connectedAs<R>(user: string, fn: (live: ReturnType<typeof RequirementDocsLiveApi.createClient>["outgoing"]) => Promise<R>): Promise<R> {
        const scope = as(user)
        return await scope.run(async () => {
            const client = RequirementDocsLiveApi.createClient({url: GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("RequirementDocsLiveApi")})
            await client.connect()
            try {
                return await fn(client.outgoing)
            } finally {
                await client.disconnect()
            }
        }).finally(() => scope.reset())
    }

    test("each call goes to the authority with its own input: allowed, then hidden as NOT_FOUND", async () => {
        await connectedAs("alice", async live => {
            expect(await live.read({docId: "d1"})).toBe("read:d1")
            await expect(live.read({docId: "d2"})).rejects.toMatchObject({type: "NOT_FOUND"})
        })
        expect(AUTHORITY_SEEN.splice(0)).toEqual([`docs:Read {"docId":"d1"}`, `docs:Read {"docId":"d2"}`])
    })

    test("invalid input never reaches the authority", async () => {
        // Raw frames: the typed client would refuse the invalid input before sending it.
        const url = GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("RequirementDocsLiveApi") + "/ws/requirement-docs"
        const raw = await openRawSocket(url, "RequirementDocsLiveApi", {authorization: "Bearer alice"})
        try {
            expect(await raw.call("publish", {docId: "d1", text: ""})).toMatchObject({success: false, type: "VALIDATION_ERROR"})
            expect(AUTHORITY_SEEN.splice(0)).toEqual([])
            expect(await raw.call("publish", {docId: "d1", text: "hi"})).toMatchObject({success: true, data: "published:d1"})
        } finally {
            raw.close()
        }
        expect(AUTHORITY_SEEN.splice(0)).toEqual([`docs:Write {"docId":"d1","text":"hi"}`])
    })

    test("allOf: the scopes granted at connect are checked first, before the authority", async () => {
        await connectedAs("bob", async live => {
            await expect(live.publish({docId: "d1", text: "hi"})).rejects.toMatchObject({type: "FORBIDDEN"})
        })
        expect(AUTHORITY_SEEN.splice(0)).toEqual([])
    })

    test("the authority refusing a public method reaches the typed client as NOT_AUTHORIZED", async () => {
        await connectedAs("alice", async live => {
            await expect(live.refused()).rejects.toMatchObject({type: "NOT_AUTHORIZED"})
        })
    })

    test("the handler's own FORBIDDEN, unlisted, answers SERVER_ERROR: only a refusal before the method passes", async () => {
        await connectedAs("alice", async live => {
            await expect(live.denied()).rejects.toMatchObject({type: "SERVER_ERROR"})
        })
    })

    test("a GG_NO_PERMISSIONS method runs for any connected caller", async () => {
        await connectedAs("bob", async live => {
            expect(await live.ping()).toBe("pong")
        })
    })

    test("a handler that returns an error answers with it", async () => {
        await connectedAs("bob", async live => {
            await expect(live.gone()).rejects.toMatchObject({type: "NOT_FOUND"})
        })
    })

    test("an error the method doesn't list answers as SERVER_ERROR, as on HTTP and MCP", async () => {
        // Raw frames: the typed client would turn the unlisted error into SERVER_ERROR itself.
        const url = GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("RequirementDocsLiveApi") + "/ws/requirement-docs"
        const raw = await openRawSocket(url, "RequirementDocsLiveApi", {authorization: "Bearer bob"})
        try {
            expect(await raw.call("oops", undefined)).toMatchObject({success: false, type: "SERVER_ERROR"})
        } finally {
            raw.close()
        }
    })
})

describe("requirements — startup enforcement", () => {

    test("a .use()d authority with no .create() refuses to start", async () => {
        let caught: unknown
        try {
            await GGTest.startInline(RequirementMissingAuthorityRuntime)
        } catch (e) {
            caught = e
        }
        expect((caught as Error)?.message ?? String(caught)).toMatch(/authority "docs" is not created/)
    })

    test("a socket method with a requirement and no authority in its schema refuses to start", async () => {
        let caught: unknown
        try {
            await GGTest.startInline(RequirementWsMissingAuthorityRuntime)
        } catch (e) {
            caught = e
        }
        expect((caught as Error)?.message ?? String(caught)).toMatch(/RequirementNoAuthorityLiveApi: read declare requirements, but the schema \.use\(\)s 0 authorities/)
    })
})
