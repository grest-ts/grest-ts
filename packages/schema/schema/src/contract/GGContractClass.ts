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
    ? (data: I) => GGPromise<O, GGContractMethodErrors<Method> | typeof SERVER_ERROR.infer>
    : Method extends { success: { infer: infer O } }
        ? () => GGPromise<O, GGContractMethodErrors<Method> | typeof SERVER_ERROR.infer>
        : Method extends { input: { infer: infer I } }
            ? (data: I) => GGPromise<void, GGContractMethodErrors<Method> | typeof SERVER_ERROR.infer>
            : () => GGPromise<void, GGContractMethodErrors<Method> | typeof SERVER_ERROR.infer>

export type GGContractMethodErrors<Method> = (Method extends { errors: infer E }
    ? E extends { infer: infer F }[]
        ? F extends ANY_ERROR
            ? F
            : never
        : never
    : never) | (Method extends {input: {infer: any}} ? typeof VALIDATION_ERROR.infer : never) | GGRequirementErrors<Method>;

/** The method with the errors the framework raises for it added: VALIDATION_ERROR for an input, its requirements' errors. */
export function withImpliedErrors<M extends GGContractMethod>(method: M, at: string): M {
    const listed = method.errors ?? [];
    const implied = [...method.input ? [VALIDATION_ERROR] : [], ...requirementErrors(method, at)].filter(e => !listed.includes(e));
    return implied.length ? {...method, errors: [...listed, ...new Set(implied)]} : method;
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
            if (permission !== undefined && permission !== GG_NO_PERMISSIONS) {
                const errs = method.errors ?? [];
                if (!errs.includes(NOT_AUTHORIZED as any) || !errs.includes(FORBIDDEN as any)) {
                    throw new Error(
                        `Contract ${name}.${methodName} has a non-public permission but its 'errors' array must include both NOT_AUTHORIZED and FORBIDDEN`
                    );
                }
            }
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
