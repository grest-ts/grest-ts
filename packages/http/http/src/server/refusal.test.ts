import {describe, expect, it} from "vitest";
import {ERROR, FORBIDDEN, GG_NO_PERMISSIONS, GGContractClass, IsString, NOT_AUTHORIZED, SERVER_ERROR} from "@grest-ts/schema";
import {GGWireContextKey} from "../schema/GGWireContextKey";
import {contractMethodCall} from "./contractMethodCall";
import {errorResponseSchema, isUnlistedRefusal} from "./refusal";

class RefusingWire extends GGWireContextKey {
    public hasPermissions(): boolean {
        return true;
    }

    public async getGrantedPermissions(): Promise<readonly string[]> {
        throw new NOT_AUTHORIZED();
    }
}

const {methods} = new GGContractClass("Api", {
    open: {success: IsString, permission: GG_NO_PERMISSIONS},
});

const failureOf = async (use: GGWireContextKey[], implementation: object): Promise<ERROR<string, unknown>> => {
    const result = await contractMethodCall({api: "Api", method: "open", transport: "http", contract: methods.open, implementation, use})(undefined);
    if (result.success) throw new Error("expected a failure");
    return result;
};

describe("refusals: errors raised before the method's implementation", () => {

    it("a wire refusing on a public method is sent as it is, though the contract doesn't list it", async () => {
        const refused = await failureOf([new RefusingWire("refusing", IsString.orUndefined)], {open: async () => "never"});
        expect(refused).toBeInstanceOf(NOT_AUTHORIZED);
        expect(isUnlistedRefusal(methods.open, refused)).toBe(true);
        expect(errorResponseSchema(methods.open, refused)).toBeUndefined();
    });

    it("the same error thrown by the handler must be listed: unlisted, it answers SERVER_ERROR", async () => {
        const thrown = await failureOf([], {open: async () => { throw new FORBIDDEN(); }});
        expect(isUnlistedRefusal(methods.open, thrown)).toBe(false);
        expect(() => errorResponseSchema(methods.open, thrown)).toThrow(SERVER_ERROR);
    });
});
