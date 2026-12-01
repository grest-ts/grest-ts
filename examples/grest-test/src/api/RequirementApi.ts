import {GGAuthority, GGHttpSchema, GGRpc} from "@grest-ts/http"
import {FORBIDDEN, GGContractClass, type GGRequirement, IsArray, IsLiteral, IsObject, IsString, NOT_AUTHORIZED, NOT_FOUND, SERVER_ERROR, VALIDATION_ERROR} from "@grest-ts/schema"
import {USER_TOKEN_WIRE, WirePermission} from "./WireAuthApi"

// An authority's own requirement: grest-ts reads `reads`, `errors` and `describe`; `target` is this authority's.
const ERRORS = [NOT_AUTHORIZED, FORBIDDEN, NOT_FOUND] as const
type Errors = typeof ERRORS[number]
export type DocsTarget = {type: string, field: string, hidden?: true} | {parent: string} | {list: true}
export interface DocsRequirement<F extends string = string> extends GGRequirement<F, Errors> {
    readonly target: DocsTarget
}
const requirement = <const F extends string>(action: string, reads: F[], target: DocsTarget, describe: string): DocsRequirement<F> =>
    Object.freeze({__permission: "requirement", action, reads, errors: ERRORS, target, describe: () => `${action} ${describe}`})
const on = <const F extends string>(action: string, type: string, field: F, hidden?: true): DocsRequirement<F> =>
    requirement(action, [field], {type, field, hidden}, `on ${type} from input.${field}`)
const within = <const F extends string>(action: string, field: F): DocsRequirement<F> =>
    requirement(action, [field], {parent: field}, `in input.${field}`)
const list = (action: string): DocsRequirement<never> => requirement(action, [], {list: true}, "(lists what the caller may see)")

export const DOCS_AUTHORITY = new GGAuthority("docs")

const IsPlace = IsObject({type: IsLiteral("docs:desk", "docs:folder"), id: IsString})

export const RequirementDocsApiContract = new GGContractClass("RequirementDocsApi", {
    read: {
        input: IsObject({docId: IsString}),
        success: IsString,
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: on("docs:Read", "docs:doc", "docId", true),
    },
    publish: {
        input: IsObject({docId: IsString, text: IsString.nonEmpty}),
        success: IsString,
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: {allOf: [WirePermission.ADMIN, on("docs:Write", "docs:doc", "docId")]},
    },
    create: {
        input: IsObject({folderId: IsString}),
        success: IsString,
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: on("docs:Write", "docs:folder", "folderId"),
    },
    update: {
        input: IsObject({docId: IsString}),
        success: IsString,
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: on("docs:Write", "docs:doc", "docId"),
    },
    file: {
        input: IsObject({docId: IsString, place: IsPlace}),
        success: IsString,
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: {allOf: [on("docs:Write", "docs:doc", "docId"), within("docs:Write", "place")]},
    },
    list: {
        success: IsArray(IsString),
        errors: [VALIDATION_ERROR, SERVER_ERROR],
        permission: list("docs:Read"),
    },
})

export const RequirementDocsApi = new GGHttpSchema({
    contract: RequirementDocsApiContract,
    pathPrefix: "api/requirement-docs",
    use: [USER_TOKEN_WIRE, DOCS_AUTHORITY],
    routes: {
        read: GGRpc.GET("read"),
        publish: GGRpc.POST("publish"),
        create: GGRpc.POST("create"),
        update: GGRpc.POST("update"),
        file: GGRpc.POST("file"),
        list: GGRpc.GET("list"),
    },
})
