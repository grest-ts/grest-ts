import type {GGSchemaDescription} from "../../GGSchemaDescription";
import type {ANY_ERROR_CLS} from "../ERROR";
import type {GGContractMethod} from "../GGContractClass";

/**
 * A permission an authority decides once the input is validated. grest-ts knows only what it needs to build the
 * contract and type its client: the input fields it reads, the errors it adds, how it reads in docs, and the
 * authority's own rules for the method it sits on. What it means is the authority's. Build them with the authority's
 * helpers.
 */
export interface GGRequirement<Field extends string = string, Errors extends ANY_ERROR_CLS = ANY_ERROR_CLS> {
    readonly __permission: "requirement"
    /** What the authority decides, by its own name. */
    readonly action: string
    /** Paths into the method's input it reads, e.g. `parent.id`: each a required field, checked at compile time and
     *  when the contract is built. */
    readonly reads: readonly Field[]
    /** What the authority can throw for it; merged into the method's `errors`. */
    readonly errors: readonly Errors[]
    /** One line for docs and reviews. */
    describe(): string
    /** The authority's own rules for the method it sits on, run when the contract is built: throw to refuse it. */
    check?(method: GGContractMethod, at: string): void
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

/** The input's required field at `path` (e.g. `parent.id`), for an authority's `check`; throws naming the method when
 *  the input lacks it or it is optional at any step. */
export function requiredInputField(input: GGSchemaDescription | undefined, path: string, at: string): GGSchemaDescription {
    if (input?.optional || input?.nullable) {
        throw new Error(`${at}: the requirement reads input.${path}, but the input itself is optional; make it required`)
    }
    let desc = input
    for (const part of path.split(".")) {
        const node = desc?.node
        if (node?.kind !== "object" || !(part in node.properties)) {
            throw new Error(`${at}: the requirement reads input.${path}, which the input doesn't have`)
        }
        desc = node.properties[part]!
        if (!node.required.includes(part) || desc.nullable) {
            throw new Error(`${at}: the requirement reads input.${path}, which is optional; make it required`)
        }
    }
    return desc!
}
