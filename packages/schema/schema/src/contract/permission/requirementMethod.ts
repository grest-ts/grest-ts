import type {ANY_ERROR} from "../ERROR";
import type {GGContractMethod} from "../GGContractClass";
import {requiredInputField, type GGRequirement} from "./GGRequirement";
import {GGPermissionChecker} from "./GGPermissionChecker";

type RequirementsIn<P> = P extends GGRequirement<any> ? P : P extends {allOf: readonly (infer E)[]} ? RequirementsIn<E> : never
// A field typed plain `string` can't be checked here; contract construction still checks it.
type Literal<F> = string extends F ? never : F
type RequirementFields<P> = RequirementsIn<P> extends infer R
    ? R extends {__permission: "requirement", reads: readonly (infer F)[]} ? F extends string ? Literal<F> : never : never
    : never
type InputOf<M> = M extends {input: {infer: infer I}} ? NonNullable<I> : never
type PermissionOf<M> = M extends {permission: infer P} ? P : never
/** The fields of `F` (paths such as `doc.folderId`) that `I` doesn't have. A path can't pass through a union. */
type MissingFields<F, I> = F extends keyof I ? never
    : F extends `${infer H}.${infer R}` ? H extends keyof I
        ? IsUnion<NonNullable<I[H]>> extends true ? F
        : [MissingFields<R, NonNullable<I[H]>>] extends [never] ? never : F
        : F
    : F
type IsUnion<T, U = T> = T extends unknown ? [U] extends [T] ? false : true : never
type MethodMissing<M> = MissingFields<RequirementFields<PermissionOf<M>>, InputOf<M>>

/** The errors a method's requirements add, for the client's error types. */
export type GGRequirementErrors<Method> = RequirementsIn<PermissionOf<Method>> extends {errors: readonly (infer E)[]}
    ? E extends {infer: infer F} ? F extends ANY_ERROR ? F : never : never
    : never

/** Compile-time half of the field check: a requirement may only read fields its method's input has. */
export type GGCheckRequirements<Methods> = {
    [K in keyof Methods]: [MethodMissing<Methods[K]>] extends [never]
        ? unknown
        : {permission: `requirement reads input.${MethodMissing<Methods[K]> & string}, which the input doesn't have`}
}

/**
 * Checks a method's requirements against its input and adds their errors to its own. Other methods pass unchanged.
 * Expects an already validated permission.
 */
export function withRequirements<M extends GGContractMethod>(method: M, at: string): M {
    const requirements = GGPermissionChecker.requirementsOf(method.permission)
    if (!requirements.length) return method
    const input = method.input?.toSchemaDescription()
    const errors = [...method.errors ?? []]
    for (const r of requirements) {
        for (const path of r.reads) requiredInputField(input, path, at)
        r.check?.(method, at)
        for (const e of r.errors) if (!errors.includes(e)) errors.push(e)
    }
    return {...method, errors}
}

/** Requirements need an authority, which only the HTTP server runs. */
export function assertNoRequirements(name: string, methods: Record<string, GGContractMethod | undefined>): void {
    for (const [at, m] of Object.entries(methods)) {
        if (GGPermissionChecker.requirementsOf(m?.permission).length) throw new Error(`Socket contract ${name}.${at}: requirements are only supported on HTTP methods`)
    }
}
