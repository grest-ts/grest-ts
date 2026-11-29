import {ERROR, GGContractExecutor, GGContractMethod, GGPermissionChecker, OK, SERVER_ERROR} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";
import {GGLog} from "@grest-ts/logger";
import {GGHttpPermissionsChecker} from "../schema/GGHttpPermissionsChecker";
import {GGAuthority} from "../schema/GGAuthority";
import "../schema/GGAuthority.node.js";

export interface GGContractMethodCallConfig {
    /** The contract's name: what the authority and the logs see as the call's api. */
    api: string
    method: string
    contract: GGContractMethod
    implementation: object
    /** The schema's `use`: its wires grant the scopes `permission` asks, its GGAuthority decides the requirements. */
    use: readonly GGTransportMiddleware[]
    /** The transport's own input parsing (an HTTP codec's); by default the contract's input schema. */
    validateInput?: (rawInput: unknown) => unknown
    /** What its failures are logged as; by default the api name. */
    logAs?: object
}

/** Runs one call of a contract method once its transport has read the request and run its middleware. Never throws. */
export type GGContractMethodCall = (rawInput: unknown) => Promise<OK<unknown> | ERROR<string, unknown>>

/**
 * The pipeline every transport runs a contract method through: the wires' scopes, input validation, the authority,
 * then the implementation. Throws at construction when the implementation lacks the method.
 */
export function contractMethodCall(config: GGContractMethodCallConfig): GGContractMethodCall {
    const {api, method, contract} = config;
    const implMethod = (config.implementation as Record<string, unknown>)[method] as ((data?: unknown) => Promise<unknown>) | undefined;
    const implFn = implMethod?.bind(config.implementation);
    if (!implFn) throw new Error(`Implementation for "${api}.${method}" is missing implementation method!`);
    const permissionsChecker = new GGHttpPermissionsChecker(config.use);
    const authority = config.use.find((mw): mw is GGAuthority => mw instanceof GGAuthority);
    const scopes = contract.permission && GGPermissionChecker.scopesOf(contract.permission);
    const requirements = GGPermissionChecker.requirementsOf(contract.permission);
    const call = {api, method};
    const logAs = config.logAs ?? {name: api};
    const validate = config.validateInput ?? ((rawInput: unknown) => GGContractExecutor.parseInput(contract.input, rawInput));

    return async (rawInput) => {
        let rpcResult: OK<unknown> | ERROR<string, unknown>;
        try {
            await permissionsChecker.assert(api, method, scopes);
            const input = validate(rawInput);
            if (authority) await authority.authorize(call, requirements, input);
            // checkPermissionsAtStart guarantees an authority when there are requirements; fail closed if it was bypassed.
            else if (requirements.length) throw new Error(`${api}.${method} has requirements but no authority`);
            rpcResult = {success: true, type: "OK", data: await implFn(input)};
        } catch (error: unknown) {
            rpcResult = ERROR.fromUnknown(error);
            if (rpcResult instanceof SERVER_ERROR || (rpcResult as ERROR<string, unknown>).hasDebugContext()) {
                GGLog.error(logAs, rpcResult);
            }
        }
        return rpcResult;
    };
}
