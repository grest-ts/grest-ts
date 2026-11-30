/**
 * The permission gate must run BEFORE body/content validation, on every transport.
 * Both grest clients validate input before sending, so these use raw fetch / raw ws
 * to deliver an invalid payload from an under-scoped caller and assert the response
 * is FORBIDDEN (gate first), not VALIDATION_ERROR (would mean validation ran first).
 * The companion case — a properly-scoped caller with the same bad payload — must still
 * get VALIDATION_ERROR, proving validation still runs, just after the gate.
 */
import {GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit"
import {MainRuntime} from "../src/main"
import {AppPermission} from "../src/api/PermissionsApi"
import {openRawSocket} from "./rawSocket"

describe("permission gate runs before body validation", () => {

    GGTest.startWorker(MainRuntime)

    describe("HTTP", () => {
        const url = (): string =>
            GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("PermissionsApi") + "/api/permissions/checks-inside"

        // checksInside requires anyOf(Admin, Owner) and an {label: string} body.
        const post = async (scopes: string, body: unknown) => {
            const res = await fetch(url(), {
                method: "POST",
                headers: {"Content-Type": "application/json", "x-test-scopes": scopes},
                body: JSON.stringify(body),
            })
            return await res.json() as {success: boolean; type?: string}
        }

        // Bad body: missing the required `label` — uncoercible, so it fails validation when reached.
        test("under-scoped caller + invalid body → FORBIDDEN (not VALIDATION_ERROR)", async () => {
            const body = await post(AppPermission.Read, {})
            expect(body).toMatchObject({success: false, type: "FORBIDDEN"})
        })

        test("scoped caller + invalid body → VALIDATION_ERROR (validation still runs, after the gate)", async () => {
            const body = await post(AppPermission.Admin, {})
            expect(body).toMatchObject({success: false, type: "VALIDATION_ERROR"})
        })
    })

    describe("WebSocket", () => {
        const openRaw = (scopes: string) => openRawSocket(
            GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("WsPermissionsApi") + "/ws/permissions-test",
            "WsPermissionsApi",
            {"x-test-scopes": scopes},
        )

        // needsRead requires Read and a string body. Bad body: an object — uncoercible to string.
        test("under-scoped caller + invalid body → FORBIDDEN (not VALIDATION_ERROR)", async () => {
            const conn = await openRaw(AppPermission.Admin)
            try {
                expect(await conn.call("needsRead", {x: 1})).toMatchObject({success: false, type: "FORBIDDEN"})
            } finally {
                conn.close()
            }
        })

        test("scoped caller + invalid body → VALIDATION_ERROR (validation still runs, after the gate)", async () => {
            const conn = await openRaw(AppPermission.Read)
            try {
                expect(await conn.call("needsRead", {x: 1})).toMatchObject({success: false, type: "VALIDATION_ERROR"})
            } finally {
                conn.close()
            }
        })

        // Like HTTP and MCP: a refusal the method doesn't list (publicMessage lists only SERVER_ERROR) answers as SERVER_ERROR.
        test("invalid body on a method that doesn't list VALIDATION_ERROR → SERVER_ERROR", async () => {
            const conn = await openRaw(AppPermission.Read)
            try {
                expect(await conn.call("publicMessage", {x: 1})).toMatchObject({success: false, type: "SERVER_ERROR"})
            } finally {
                conn.close()
            }
        })
    })
})
