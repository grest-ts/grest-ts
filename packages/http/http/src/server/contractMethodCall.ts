import {ERROR, GGContractExecutor, GGContractMethod, GGPermissionChecker, OK, SERVER_ERROR} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";
import {GGLog} from "@grest-ts/logger";
import {GG_METRICS} from "@grest-ts/metrics";
import {GGHttpPermissionsChecker} from "../schema/GGHttpPermissionsChecker";
import {GGAuthority} from "../schema/GGAuthority";
import "../schema/GGAuthority.node.js";
import {GGRpcMetrics} from "./GGRpcMetrics";

export interface GGContractMethodCallConfig {
    /** The contract's name: what the authority and the logs see as the call's api. */
    api: string
    method: string
    /** The `transport` label of the call's metrics: `http`, `mcp`, `ws`. */
    transport: string
    contract: GGContractMethod
    implementation: object
    /** The schema's `use`: its wires grant the scopes `permission` asks, its GGAuthority decides the requirements. */
    use: readonly GGTransportMiddleware[]
    /** The transport's own input parsing (an HTTP codec's); by default the contract's input schema. */
    validateInput?: (rawInput: unknown) => unknown
    /** Scopes the wires already granted (a socket's, at connect); by default the wires are asked on every call. */
    grantedScopes?: ReadonlyArray<ReadonlyArray<string>>
    /** Check the implementation's result against the contract, for a transport with no response codec that does (a socket). */
    checkResult?: boolean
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
    const labels = {...call, transport: config.transport};
    const logAs = {name: api};
    const validate = config.validateInput ?? ((rawInput: unknown) => GGContractExecutor.parseInput(contract.input, rawInput));
    const {grantedScopes, checkResult} = config;

    return async (rawInput) => {
        const startTime = performance.now();
        let result: OK<unknown> | ERROR<string, unknown>;
        let ranImplementation = false;
        let logged = false;
        try {
            if (grantedScopes) permissionsChecker.assertGrants(api, method, grantedScopes, scopes);
            else await permissionsChecker.assert(api, method, scopes);
            const input = validate(rawInput);
            if (authority) await authority.authorize(call, requirements, input);
            // checkPermissionsAtStart guarantees an authority when there are requirements; fail closed if it was bypassed.
            else if (requirements.length) throw new Error(`${api}.${method} has requirements but no authority`);
            ranImplementation = true;
            const data = await implFn(input);
            result = data instanceof ERROR ? data : {success: true, type: "OK", data};
        } catch (error: unknown) {
            const failed: ERROR<string, unknown> = ERROR.fromUnknown(error);
            logged = failed instanceof SERVER_ERROR || (failed as ERROR<string, unknown>).hasDebugContext();
            if (logged) GGLog.error(logAs, failed);
            result = failed;
        }
        // The pipeline's own refusals (wires, input, authority) pass unchecked: a method needn't list them.
        if (checkResult && ranImplementation) {
            const checked = GGContractExecutor.toContractResult(contract, result);
            if (!checked.success && checked.type !== result.type && !logged) GGLog.error(logAs, checked);
            result = checked;
        }
        if (GG_METRICS.has()) {
            GGRpcMetrics.calls.inc(1, {...labels, result: result.type});
            GGRpcMetrics.callDuration.observe(performance.now() - startTime, labels);
        }
        return result;
    };
}
