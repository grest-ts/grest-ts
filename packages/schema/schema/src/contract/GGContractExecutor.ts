import {ANY_ERROR, ANY_ERROR_CLS, ERROR, ERROR_JSON, SERVER_ERROR} from "./ERROR";
import {GGSchema} from "../GGSchema";
import {GGContractMethod} from "./GGContractClass";
import {EXISTS, FORBIDDEN, NOT_AUTHORIZED, NOT_FOUND, PAYLOAD_TOO_LARGE, ROUTE_NOT_FOUND, VALIDATION_ERROR} from "./standardErrors";
import {OK} from "./OK";
import {GGPromise} from "./GGPromise";

const REFUSAL_TYPES: ReadonlySet<string> = new Set([NOT_AUTHORIZED.TYPE, FORBIDDEN.TYPE]);

export class GGContractExecutor {

    private static readonly SYSTEM_ERRORS: readonly ANY_ERROR_CLS[] = [NOT_AUTHORIZED, FORBIDDEN, NOT_FOUND, ROUTE_NOT_FOUND, EXISTS, VALIDATION_ERROR, SERVER_ERROR];

    /**
     * Throws in case of validation error.
     */
    public static parseInput<RequestData>(
        schema: GGSchema<RequestData> | undefined,
        data: RequestData | unknown
    ): RequestData {
        if (schema) {
            const parsed = schema.safeParse(data, true)
            if (parsed.success === true) {
                return parsed.value
            } else {
                throw new VALIDATION_ERROR(parsed.issues.toJSON(), {displayMessage: "Invalid arguments"})
            }
        } else {
            return undefined as RequestData; // if not input validator, we do not pass data through for security reasons.
        }
    }

    /**
     * throws if resolving schema is not possible (Meaning invalid response)
     */
    public static getResponseSchema<RequestData, ResponseData, ErrorsUnion extends ANY_ERROR_CLS>(
        contract: GGContractMethod<RequestData, ResponseData, ErrorsUnion>,
        rawResponse: { type: string }
    ): GGSchema<any> | undefined {

        const type: string = rawResponse?.type;
        if (type === "OK") {
            return contract.success

        } else if (type === SERVER_ERROR.TYPE || type === PAYLOAD_TOO_LARGE.TYPE) {
            return undefined;

        } else if (type === undefined) {
            throw new SERVER_ERROR({
                displayMessage: "Invalid response",
                debugMessage: "Tried to reply with invalid response data!",
                debugData: {
                    expected: "object",
                    received: typeof rawResponse,
                    response: rawResponse
                }
            })

        } else {
            // Check if error is listed in contract (system errors must also be listed)
            const errorCls = contract.errors?.find(e => e.TYPE === type);
            if (!errorCls) {
                // Error type not listed in contract
                throw new SERVER_ERROR({
                    displayMessage: "Invalid response",
                    debugMessage: "Tried to reply with not listed error code!",
                    debugData: {
                        expected: "One in: " + (contract.errors?.map(e => e.TYPE) || []),
                        received: type,
                        data: rawResponse
                    }
                })
            }
            return errorCls.schema as GGSchema<any> | undefined
        }
    }

    /**
     * Validate response against a schema. Throws if validation fails.
     */
    public static parseOutputData<DataOrError, T extends any>(
        schema: GGSchema<DataOrError> | undefined,
        responseData: T,
    ): T {
        if (!schema) {
            return undefined as T;
        }
        const parsed = schema.safeParse(responseData, true)
        if (parsed.success === true) {
            return parsed.value as any
        } else {
            throw new SERVER_ERROR({
                displayMessage: "Invalid response",
                debugMessage: "Response validation failed!",
                debugData: parsed.issues
            })
        }
    }

    /**
     * Convert error response JSON to error class instance.
     */
    public static createErrorObj<Type extends string, Data>(result: ERROR_JSON<Type, Data>, customErrors?: ANY_ERROR_CLS[]): ERROR<Type, Data> | typeof SERVER_ERROR.infer {
        return ERROR.fromJson(result, {allowed: [...this.SYSTEM_ERRORS, ...customErrors ?? []]}) as ERROR<Type, Data>
    }

    /**
     * Validate response against a schema. Throws if validation fails.
     */
    public static assertResponse<DataOrError>(
        schema: GGSchema<DataOrError> | undefined,
        rawResponse: OK<any> | ANY_ERROR,
    ): void {
        if (schema && !schema.is(rawResponse?.data)) {
            const parsed = schema.safeParse(rawResponse?.data, false)
            throw new SERVER_ERROR({
                displayMessage: "Invalid response",
                debugMessage: "Response validation failed!",
                debugData: parsed.success === true ? [] : parsed.issues
            })
        }
    }

    /**
     * Never throws, returns either response or error.
     * @deprecated Kind of deprecated, as contracts alone are not really used and wire codecs validate themselves.
     */
    public static async call<RequestData, ResponseData, ErrorsUnion extends ANY_ERROR_CLS>(
        contract: GGContractMethod<RequestData, ResponseData, ErrorsUnion>,
        data: RequestData | unknown,
        options: GGContractExecutorOptions | undefined,
        next: (data: RequestData) => void | Promise<ResponseData | ErrorsUnion["infer"]> | GGPromise<ResponseData, ErrorsUnion["infer"]>,
    ): Promise<OK<ResponseData> | ErrorsUnion["infer"]> {
        try {
            const noValidation = options?.noValidation === true;

            // Input validation
            const validatedBody = noValidation ? data : this.parseInput(contract.input, data)

            // Execution - normalize to plain mutable {success, type, data} object
            let resData: { success: boolean, type: string, data: any, context?: any };
            try {
                const handlerResult: any = await next(validatedBody as any);
                if (handlerResult instanceof ERROR) {
                    resData = handlerResult.toJSON();
                } else if (handlerResult?.success === false && typeof handlerResult?.type === "string") {
                    resData = handlerResult;
                } else if (handlerResult?.success === true && handlerResult?.type === "OK") {
                    resData = handlerResult;
                } else {
                    resData = {success: true, type: "OK", data: handlerResult};
                }
            } catch (error) {
                resData = (error instanceof ERROR ? error : ERROR.fromUnknown(error)).toJSON();
            }

            if (!noValidation) return this.toContractResult(contract, resData, options?.acceptRefusals);
            return resData.success === true ? resData as OK<ResponseData> : this.createErrorObj(resData as any, contract.errors);
        } catch (error) {
            return ERROR.fromUnknown(error);
        }
    }

    /**
     * A NOT_AUTHORIZED or FORBIDDEN its contract doesn't list. A server sends one only as a refusal raised before the
     * method ran (a wire, the permission gate, the authority), so a client accepts it.
     */
    public static isUnlistedRefusal(contract: GGContractMethod, type: string): boolean {
        return REFUSAL_TYPES.has(type) && !contract.errors?.some(e => e.TYPE === type);
    }

    /**
     * A result as its contract answers it: data parsed by its schema (dropped without one), an error rebuilt as its class.
     * Never throws: an error the contract doesn't list, or invalid data, becomes SERVER_ERROR, except an unlisted refusal
     * when `acceptRefusals` (a client's).
     */
    public static toContractResult<ResponseData>(
        contract: GGContractMethod<any, ResponseData, any>,
        result: ANY_ERROR | {success: boolean, type: string, data: unknown},
        acceptRefusals = false,
    ): OK<ResponseData> | ANY_ERROR {
        try {
            const resData = result instanceof ERROR ? result.toJSON() : result;
            const schema = acceptRefusals && this.isUnlistedRefusal(contract, resData.type) ? undefined : this.getResponseSchema(contract, resData);
            const data = schema ? this.parseOutputData(schema, resData.data) : undefined;
            return resData.success ? {success: true, type: "OK", data} as OK<ResponseData> : this.createErrorObj({...resData, data} as any, contract.errors);
        } catch (error) {
            return ERROR.fromUnknown(error);
        }
    }

}

export interface GGContractExecutorOptions {
    /**
     * This flag is used in tests for example, so test would not locally validate errors, but actually call through.
     * Can also be useful if you want to disable validation in clients. Never use this on server side!
     */
    noValidation?: boolean

    /**
     * When true, implement() skips auto-registering the client in GGLocator for callOn lookup.
     * Used by transports that produce per-connection or per-client impls which have no business
     * in the shared registry (e.g. WebSocket server's per-connection handlers, or client stubs
     * in createClient).
     */
    skipLocatorRegistration?: boolean

    /** A client's: accept an unlisted NOT_AUTHORIZED / FORBIDDEN, which a server sends only as a refusal (isUnlistedRefusal). */
    acceptRefusals?: boolean
}

