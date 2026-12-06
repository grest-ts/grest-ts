import {GGContractExecutor, GGContractExecutorOptions} from "./GGContractExecutor";
import {ANY_ERROR, ANY_ERROR_CLS, SERVER_ERROR} from "./ERROR";
import {GGSchema} from "../GGSchema";
import {GGPromise} from "./GGPromise";
import {FORBIDDEN, NOT_AUTHORIZED, VALIDATION_ERROR} from "./standardErrors";
import {GG_NO_PERMISSIONS, GGPermission} from "./permission/GGPermission";
import {GGPermissionChecker} from "./permission/GGPermissionChecker";
import {GGCheckRequirements, GGRequirementErrors, requirementErrors} from "./permission/requirementMethod";

/**
 * Per-method metadata the framework carries but never interprets — e.g. for generating tool
 * definitions or docs from a contract. Apps declare their fields by augmentation:
 * `declare module "@grest-ts/schema" { interface GGContractMethodMeta { audit?: string } }`
 */
export interface GGContractMethodMeta {}

export interface GGContractMethod<Request = any, Response = any, ErrorsUnion extends ANY_ERROR_CLS = any> {
    input?: GGSchema<Request>
    success?: GGSchema<Response>;
    errors?: ErrorsUnion[];
    permission?: GGPermission;
    /** The request body's cap: 1 MiB by default, 50 MiB for a file upload. Past it the call fails with PAYLOAD_TOO_LARGE.
     *  On a socket method it caps what the server receives for it, the client's reply for a serverToClient one; the socket
     *  takes the largest of its methods' caps for every frame, past which the connection closes (1009). */
    maxBodyBytes?: number;
    /** What the method does, for a reader who sees only the contract at runtime: API docs, a tool catalog. */
    description?: string;
    meta?: GGContractMethodMeta;
}

export type GGContractApiDefinition = Record<string, GGContractMethod>

/** The query type a socket `connect` declares via its `input` schema, or `undefined` if it has none. */
export type GGConnectQuery<TConnect> = TConnect extends {input: {infer: infer Q}} ? Q : undefined

export type GGContractImplementation<ContractMethods extends Record<string, GGContractMethod>> = {
    [K in keyof ContractMethods]: GGContractImplementationMethod<ContractMethods[K]>
}

export type GGContractImplementationMethod<Method> = Method extends { input: { infer: infer I }, success: { infer: infer O } }
    ? (data: I) => Promise<O>
    : Method extends { success: { infer: infer O } }
        ? () => Promise<O>
        : Method extends { input: { infer: infer I } }
            ? (data: I) => Promise<void>
            : () => Promise<void>

export type GGContractClient<ContractMethods extends GGContractApiDefinition> = {
    [K in keyof ContractMethods]: GGContractClientMethod<ContractMethods[K]>
}

export type GGContractClientMethod<Method> = Method extends { input: { infer: infer I }, success: { infer: infer O } }
    ? (data: I) => GGPromise<O, GGContractMethodErrors<Method>>
    : Method extends { success: { infer: infer O } }
        ? () => GGPromise<O, GGContractMethodErrors<Method>>
        : Method extends { input: { infer: infer I } }
            ? (data: I) => GGPromise<void, GGContractMethodErrors<Method>>
            : () => GGPromise<void, GGContractMethodErrors<Method>>

export type GGContractMethodErrors<Method> = (Method extends { errors: infer E }
    ? E extends { infer: infer F }[]
        ? F extends ANY_ERROR
            ? F
            : never
        : never
    : never) | GGFrameworkErrors<Method> | GGRequirementErrors<Method>;

/** The errors the framework raises for a method itself: SERVER_ERROR, VALIDATION_ERROR for an input, NOT_AUTHORIZED and
 *  FORBIDDEN for a permission other than GG_NO_PERMISSIONS. A contract lists only what its handler throws. A public
 *  method can still be refused before it runs (a wire, the authority, GGInternalOnly) with NOT_AUTHORIZED or FORBIDDEN:
 *  the refusal arrives as itself, though this type doesn't name it. */
export type GGFrameworkErrors<Method> = typeof SERVER_ERROR.infer
    | (Method extends {input: {infer: any}} ? typeof VALIDATION_ERROR.infer : never)
    | (Method extends {permission: infer P} ? [P] extends [GG_NO_PERMISSIONS | undefined] ? never : typeof NOT_AUTHORIZED.infer | typeof FORBIDDEN.infer : never);

/** The runtime half of GGFrameworkErrors. */
export function frameworkErrors(method: GGContractMethod): ANY_ERROR_CLS[] {
    return [
        SERVER_ERROR,
        ...method.input ? [VALIDATION_ERROR] : [],
        ...GGPermissionChecker.isNonPublic(method.permission) ? [NOT_AUTHORIZED, FORBIDDEN] : [],
    ];
}

// One result per definition: a definition shared by several contracts (an extendable socket's connect) stays one object.
const WITH_IMPLIED = new WeakMap<GGContractMethod, GGContractMethod>();

/** The method with the errors the framework raises for it added (frameworkErrors, its requirements' errors). Listing one
 *  of frameworkErrors throws: a contract lists only what its handler throws. */
export function withImpliedErrors<M extends GGContractMethod>(method: M, at: string): M {
    const known = WITH_IMPLIED.get(method);
    if (known) return known as M;
    const listed = method.errors ?? [];
    const framework = frameworkErrors(method);
    const redundant = listed.filter(e => framework.includes(e));
    if (redundant.length) throw new Error(`${at} lists ${redundant.map(e => e.TYPE).join(", ")}, which the framework implies`);
    const implied = [...framework, ...requirementErrors(method, at)].filter(e => !listed.includes(e));
    const result = implied.length ? {...method, errors: [...listed, ...new Set(implied)]} : method;
    WITH_IMPLIED.set(method, result);
    WITH_IMPLIED.set(result, result);
    return result;
}

export class GGContractClass<ContractMethods extends GGContractApiDefinition> {

    public readonly name: string
    public readonly methods: ContractMethods
    declare readonly infer: GGContractImplementation<ContractMethods>

    constructor(name: string, methods: ContractMethods & NoInfer<GGCheckRequirements<ContractMethods>>) {
        this.name = name;
        this.methods = methods;
        for (const methodName in this.methods) {
            const permission = this.methods[methodName].permission;
            if (permission !== undefined) GGPermissionChecker.validatePermission(permission, `${name}.${methodName}.permission`);
            const method = withImpliedErrors(this.methods[methodName], `Contract ${name}.${methodName}`);
            this.methods[methodName] = method;
            if (method.maxBodyBytes !== undefined && (!Number.isInteger(method.maxBodyBytes) || method.maxBodyBytes <= 0)) {
                throw new Error(`Contract ${name}.${methodName}.maxBodyBytes must be a positive integer`);
            }
            Object.freeze(method);
        }
        Object.freeze(this);
    }

    public create<Args extends any[]>(
        factory: (
            $: (impl: GGContractImplementation<ContractMethods>) => GGContractImplementation<ContractMethods>,
            ...args: Args
        ) => GGContractImplementation<ContractMethods>,
    ): (...args: Args) => GGContractImplementation<ContractMethods> {
        const validate: (impl: GGContractImplementation<ContractMethods>) => GGContractImplementation<ContractMethods> = impl => impl
        return (...args: Args) => factory(validate, ...args)
    }

    public implement(
        instance: GGContractImplementation<ContractMethods>,
        options?: GGContractExecutorOptions
    ): GGContractClient<ContractMethods> {
        const client: any = {};
        for (const methodName in this.methods) {
            if (!instance[methodName]) throw new Error("Handler missing for " + this.name + "." + methodName)
            const contractFnDef = this.methods[methodName];
            client[methodName] = (data: any) => {
                return new GGPromise(GGContractExecutor.call(contractFnDef, data, options, async (data) => {
                    return (instance[methodName] as any)(data)
                }))
            }
        }
        return client;
    }
}
