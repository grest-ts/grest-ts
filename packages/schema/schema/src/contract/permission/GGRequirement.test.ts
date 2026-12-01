import {describe, expect, it} from "vitest";
import {ERROR, SERVER_ERROR} from "../ERROR";
import {GGContractClass, type GGContractMethod, type GGContractMethodErrors} from "../GGContractClass";
import {GGContractFunction} from "../GGContractFunction";
import {GGDuplexContract} from "../GGDuplexContract";
import {FORBIDDEN, NOT_AUTHORIZED, NOT_FOUND, VALIDATION_ERROR} from "../standardErrors";
import {IsArray} from "../../schemas/IsArray";
import {IsDiscriminated} from "../../schemas/IsDiscriminated";
import {IsLiteral} from "../../schemas/IsLiteral";
import {IsObject} from "../../schemas/IsObject";
import {IsString} from "../../schemas/IsString";
import {GG_NO_PERMISSIONS} from "./GGPermission";
import {GGPermissionChecker} from "./GGPermissionChecker";
import {requiredInputField, type GGRequirement} from "./GGRequirement";
import type {GGRequirementErrors} from "./requirementMethod";

const APPROVAL_REQUIRED = ERROR.define("APPROVAL_REQUIRED", 403)
const ERRORS = [NOT_AUTHORIZED, FORBIDDEN, APPROVAL_REQUIRED] as const

// What an authority's builder returns: what grest-ts reads, the rest is the authority's.
type Errors = typeof ERRORS[number]
const on = <const F extends string>(action: string, field: F, extra?: Partial<GGRequirement<F, Errors>>): GGRequirement<F, Errors> =>
    Object.freeze({__permission: "requirement", action, reads: [field], errors: ERRORS, describe: () => `${action} on input.${field}`, ...extra})
const list = (action: string): GGRequirement<never, Errors> =>
    Object.freeze({__permission: "requirement", action, reads: [], errors: ERRORS, describe: () => `${action} (lists what the caller may see)`})

describe("GGRequirement in permission checks", () => {

    it("fails closed where nothing decides it; scopesOf leaves what the grants must satisfy", () => {
        const r = on("docs:Read", "docId")
        expect(GGPermissionChecker.satisfies(r, [["docs:Read"]])).toBe(false)
        expect(GGPermissionChecker.scopesOf(r)).toBe(GG_NO_PERMISSIONS)
        expect(GGPermissionChecker.scopesOf({allOf: [r, list("docs:Read")]})).toBe(GG_NO_PERMISSIONS)
        expect(GGPermissionChecker.scopesOf({allOf: ["admin", r]})).toEqual({allOf: ["admin"]})
        expect(GGPermissionChecker.scopesOf({anyOf: ["a", "b"]})).toEqual({anyOf: ["a", "b"]})
    })

    it("collects requirements from allOf and refuses them in anyOf", () => {
        const r = on("docs:Read", "docId")
        expect(GGPermissionChecker.requirementsOf({allOf: ["admin", r]})).toEqual([r])
        expect(() => GGPermissionChecker.validatePermission({anyOf: ["admin", r]})).toThrow("can't sit inside anyOf")
    })

    it("is described by its authority", () => {
        expect(GGPermissionChecker.describePermission({allOf: ["admin", on("docs:Write", "docId")]})).toBe(`allOf("admin", docs:Write on input.docId)`)
    })

    it("rejects a malformed requirement", () => {
        expect(() => GGPermissionChecker.validatePermission({...list("docs:Read"), action: ""})).toThrow("needs an action")
        expect(() => GGPermissionChecker.validatePermission({...list("docs:Read"), reads: [""]})).toThrow("needs the input fields it reads")
        expect(() => GGPermissionChecker.validatePermission({__permission: "requirement", action: "docs:Read", reads: [], errors: []} as never))
            .toThrow("needs describe()")
    })
})

describe("GGRequirement on contracts", () => {

    it("adds the requirement's errors to the method's own", () => {
        const Docs = new GGContractClass("Docs", {
            read: {input: IsObject({docId: IsString}), errors: [NOT_FOUND], permission: on("docs:Read", "docId")},
        })
        expect(Docs.methods.read.errors).toEqual([NOT_FOUND, SERVER_ERROR, VALIDATION_ERROR, NOT_AUTHORIZED, FORBIDDEN, APPROVAL_REQUIRED])

        // The client's error types include them too.
        const approval: GGContractMethodErrors<typeof Docs.methods.read>["type"] = "APPROVAL_REQUIRED"
        expect(approval).toBe("APPROVAL_REQUIRED")
        const added: GGRequirementErrors<typeof Docs.methods.read>["type"][] = ["NOT_AUTHORIZED", "FORBIDDEN", "APPROVAL_REQUIRED"]
        // @ts-expect-error only the requirement's own errors
        const other: GGRequirementErrors<typeof Docs.methods.read>["type"] = "NOT_FOUND"
        expect([...added, other]).toHaveLength(4)
    })

    it("refuses a field the input doesn't have, at build time and at compile time", () => {
        expect(() => new GGContractClass("Docs", {
            // @ts-expect-error the input has no docId
            read: {input: IsObject({id: IsString}), permission: on("docs:Read", "docId")},
        })).toThrow("reads input.docId, which the input doesn't have")
    })

    it("refuses a field that is optional, or read from an optional input", () => {
        expect(() => new GGContractClass("Docs", {
            read: {input: IsObject({docId: IsString}).orUndefined, permission: on("docs:Read", "docId")},
        })).toThrow("the input itself is optional")
        expect(() => new GGContractClass("Docs", {
            save: {input: IsObject({docId: IsString.orUndefined}), permission: on("docs:Write", "docId")},
        })).toThrow("which is optional")
        expect(() => new GGContractClass("Docs", {
            save: {input: IsObject({docId: IsString.orNull}), permission: on("docs:Write", "docId")},
        })).toThrow("which is optional")
    })

    it("allows a requirement that reads nothing", () => {
        new GGContractClass("Docs", {list: {permission: list("docs:Read")}})
    })

    it("runs the authority's own check on the method, whose throw refuses the contract", () => {
        const seen: string[] = []
        const listing = (action: string): GGRequirement<never, Errors> => ({
            ...list(action),
            check: (method: GGContractMethod, at: string) => {
                seen.push(at)
                if (method.success?.toSchemaDescription().node.kind !== "array") throw new Error(`${at}: a listing returns a list`)
            },
        })
        new GGContractClass("Docs", {list: {success: IsArray(IsString), permission: listing("docs:Read")}})
        expect(seen).toEqual(["Contract Docs.list"])
        expect(() => new GGContractClass("Docs", {count: {success: IsString, permission: listing("docs:Read")}}))
            .toThrow("Contract Docs.count: a listing returns a list")
    })

    it("checks single contract functions the same way", () => {
        const fn = new GGContractFunction({input: IsObject({docId: IsString}), permission: on("docs:Read", "docId")})
        const method: GGContractMethod = fn.method
        expect(method.errors).toContain(APPROVAL_REQUIRED)
    })

    it("is checked on a socket's clientToServer methods and refused on connect and serverToClient", () => {
        const watch = {input: IsObject({docId: IsString}), permission: on("docs:Read", "docId")}
        const live = new GGDuplexContract("Live", {connect: {}, clientToServer: {watch}, serverToClient: {}})
        const watched: GGContractMethod = live.clientToServer.methods.watch
        expect(watched.errors).toContain(APPROVAL_REQUIRED)
        expect(() => new GGDuplexContract("Live", {
            connect: {},
            // @ts-expect-error the requirement reads a field the input doesn't have
            clientToServer: {watch: {...watch, input: IsObject({id: IsString})}},
            serverToClient: {},
        })).toThrow("which the input doesn't have")
        expect(() => new GGDuplexContract("Live", {connect: watch, clientToServer: {}, serverToClient: {}}))
            .toThrow("requirements are decided per call")
        expect(() => new GGDuplexContract("Live", {connect: {}, clientToServer: {}, serverToClient: {watch}}))
            .toThrow("requirements are decided per call")
    })
})

const IsShelf = IsDiscriminated("type", {
    org: IsObject({type: IsLiteral("org")}),
    project: IsObject({type: IsLiteral("project"), projectId: IsString}),
})

describe("dotted requirement fields", () => {

    it("read nested input fields, checked at build time and at compile time", () => {
        new GGContractClass("Docs", {
            read: {input: IsObject({doc: IsObject({docId: IsString})}), permission: on("docs:Read", "doc.docId")},
        })
        expect(() => new GGContractClass("Docs", {
            // @ts-expect-error doc has no id
            read: {input: IsObject({doc: IsObject({docId: IsString})}), permission: on("docs:Read", "doc.id")},
        })).toThrow("reads input.doc.id, which the input doesn't have")
        expect(() => new GGContractClass("Docs", {
            read: {input: IsObject({doc: IsObject({docId: IsString}).orUndefined}), permission: on("docs:Read", "doc.docId")},
        })).toThrow("which is optional")
        expect(() => new GGContractClass("Docs", {
            // @ts-expect-error only the project variant has projectId
            read: {input: IsObject({shelf: IsShelf}), permission: on("org:ReadProject", "shelf.projectId")},
        })).toThrow("reads input.shelf.projectId, which the input doesn't have")
        expect(() => new GGContractClass("Docs", {
            // @ts-expect-error a path can't pass through a union, even to a field every variant has
            read: {input: IsObject({shelf: IsShelf}), permission: on("org:Read", "shelf.type")},
        })).toThrow("reads input.shelf.type, which the input doesn't have")
    })

    it("requiredInputField gives an authority the field's description", () => {
        const input = IsObject({place: IsObject({type: IsLiteral("org:project"), id: IsString})}).toSchemaDescription()
        expect(requiredInputField(input, "place", "at").node.kind).toBe("object")
        expect(requiredInputField(input, "place.type", "at").node).toMatchObject({kind: "literal", values: ["org:project"]})
    })
})
