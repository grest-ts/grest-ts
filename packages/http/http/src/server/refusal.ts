import {ERROR, FORBIDDEN, GGContractExecutor, GGContractMethod, GGSchema, NOT_AUTHORIZED} from "@grest-ts/schema";

const REFUSED = new WeakSet<ERROR<string, unknown>>();
const REFUSAL_TYPES: ReadonlySet<string> = new Set([NOT_AUTHORIZED.TYPE, FORBIDDEN.TYPE]);

/** Marks an error raised before the method's implementation ran: by a wire, the permission gate or the authority. */
export function markRefusal(error: ERROR<string, unknown>): void {
    REFUSED.add(error);
}

/** A NOT_AUTHORIZED or FORBIDDEN raised before the method ran, which its contract doesn't list: sent as it is. */
export function isUnlistedRefusal(contract: GGContractMethod, error: ERROR<string, unknown>): boolean {
    return REFUSED.has(error) && REFUSAL_TYPES.has(error.type) && !contract.errors?.some(e => e.TYPE === error.type);
}

/** The schema an error's data is sent with: none for an unlisted refusal, else the contract's (throws when unlisted). */
export function errorResponseSchema(contract: GGContractMethod, error: ERROR<string, unknown>): GGSchema<unknown> | undefined {
    return isUnlistedRefusal(contract, error) ? undefined : GGContractExecutor.getResponseSchema(contract, error);
}
