import type {ANY_ERROR_CLS} from "../ERROR";

/**
 * Where a requirement's resource id comes from: an input field, or a source the authority resolves from the
 * request context (e.g. the calling workspace). No id at all means the authority's default scope (e.g. the
 * caller's tenant).
 */
export type GGRequirementId<Field extends string = string> =
    | {readonly field: Field}
    | {readonly context: string}

/** The input field holding a parent as `{type, id}`, and the types it may name. */
export interface GGRequirementParent<Field extends string = string> {
    readonly field: Field
    readonly types: readonly string[]
}

export interface GGRequirementResource<Field extends string = string> {
    readonly type: string
    readonly id?: GGRequirementId<Field>
    /** The parent the input names. Alone: a `type` inside it, decided on that parent (a create or a list). With an `id`
     *  field: the `type` that id names inside that parent, for ids unique only within their parent. */
    readonly in?: GGRequirementParent<Field>
}

/**
 * A resource-scoped permission: the caller must be allowed `action` on `resource`. Pure data, so contracts stay
 * shareable with the browser; an authority registered on the API decides it after the input is validated.
 * Build them with a model library's helpers rather than by hand.
 */
export interface GGRequirement<Field extends string = string, Errors extends ANY_ERROR_CLS = ANY_ERROR_CLS> {
    readonly __permission: "requirement"
    readonly action: string
    /** Omitted only with `list`. */
    readonly resource?: GGRequirementResource<Field>
    /** For an upsert: check this resource (the parent) instead when `resource`'s id field is absent from the input. A
     *  `createOn` with `in` (the parent the input names) also applies while the id names nothing, yet or any more. */
    readonly createOn?: GGRequirementResource<Field>
    /** No check before the handler; the handler filters what it returns. */
    readonly list?: true
    /** A denial answers NOT_FOUND, so the resource's existence doesn't leak. */
    readonly hidden?: true
    /** What the authority can throw for it; merged into the method's `errors`. */
    readonly errors: readonly Errors[]
}

export function isRequirement(p: unknown): p is GGRequirement {
    return typeof p === "object" && p !== null && (p as {__permission?: unknown}).__permission === "requirement"
}

/** The value at a requirement's field path, e.g. `parent.id`. */
export function requirementField(input: unknown, path: string): unknown {
    let value = input
    for (const part of path.split(".")) value = value === null || typeof value !== "object" ? undefined : (value as Record<string, unknown>)[part]
    return value
}
