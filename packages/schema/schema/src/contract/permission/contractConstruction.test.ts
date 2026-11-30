import {describe, expect, it} from "vitest";
import {GGContractClass, type GGContractMethod} from "../GGContractClass";
import {GGContractFunction} from "../GGContractFunction";
import {FORBIDDEN, NOT_AUTHORIZED, VALIDATION_ERROR} from "../standardErrors";
import {GGDuplexContract} from "../GGDuplexContract";
import {redundantErrors} from "../redundantErrors";
import {SERVER_ERROR} from "../ERROR";
import {GG_NO_PERMISSIONS} from "./GGPermission";
import {IsString} from "../../schemas/IsString";

describe("contract construction: implied errors", () => {

    describe("GGContractClass", () => {

        it("method with permission omitted entirely is allowed at construction (strict-mode enforcement is per-server, at startup)", () => {
            expect(() => new GGContractClass("NoPerms", {
                hello: {success: IsString},
                world: {success: IsString, errors: [SERVER_ERROR]},
            })).not.toThrow();
        });

        it("mixed: one method declares permission, sibling omits — construction does not enforce", () => {
            expect(() => new GGContractClass("Mixed", {
                declared: {success: IsString, errors: [NOT_AUTHORIZED, FORBIDDEN, SERVER_ERROR], permission: "x"},
                undeclared: {success: IsString},
            })).not.toThrow();
        });

        it("public method does not require NOT_AUTHORIZED/FORBIDDEN in errors", () => {
            expect(() => new GGContractClass("Public", {
                ping: {success: IsString, errors: [SERVER_ERROR], permission: GG_NO_PERMISSIONS},
            })).not.toThrow();
        });

        it("public method works with no errors array at all", () => {
            expect(() => new GGContractClass("Public2", {
                ping: {success: IsString, permission: GG_NO_PERMISSIONS},
            })).not.toThrow();
        });

        it("implies SERVER_ERROR everywhere, NOT_AUTHORIZED and FORBIDDEN for a permission other than GG_NO_PERMISSIONS", () => {
            const contract = new GGContractClass("Implied", {
                read: {success: IsString, permission: "items:read"},
                ping: {success: IsString, permission: GG_NO_PERMISSIONS},
                thrown: {success: IsString, errors: [FORBIDDEN], permission: GG_NO_PERMISSIONS},
            });
            const read: GGContractMethod = contract.methods.read;
            const ping: GGContractMethod = contract.methods.ping;
            expect(read.errors).toEqual([SERVER_ERROR, NOT_AUTHORIZED, FORBIDDEN]);
            expect(ping.errors).toEqual([SERVER_ERROR]);
            expect(contract.methods.thrown.errors).toEqual([FORBIDDEN, SERVER_ERROR]);
        });

        it("allows a redundant listing, which redundantErrors names", () => {
            const contract = new GGContractClass("Redundant", {
                read: {input: IsString, success: IsString, errors: [NOT_AUTHORIZED, FORBIDDEN, SERVER_ERROR, VALIDATION_ERROR], permission: "items:read"},
                thrown: {success: IsString, errors: [FORBIDDEN, SERVER_ERROR], permission: GG_NO_PERMISSIONS},
            });
            expect(redundantErrors(contract)).toEqual([
                {method: "read", error: "NOT_AUTHORIZED"},
                {method: "read", error: "FORBIDDEN"},
                {method: "read", error: "SERVER_ERROR"},
                {method: "read", error: "VALIDATION_ERROR"},
                {method: "thrown", error: "SERVER_ERROR"},
            ]);
        });
    });

    describe("GGContractFunction", () => {

        it("function with permission omitted is allowed at construction", () => {
            expect(() => new GGContractFunction({
                success: IsString,
            })).not.toThrow();
        });

        it("public function does not require NOT_AUTHORIZED/FORBIDDEN", () => {
            expect(() => new GGContractFunction({
                success: IsString,
                errors: [SERVER_ERROR],
                permission: GG_NO_PERMISSIONS,
            })).not.toThrow();
        });

        it("a non-public function gets NOT_AUTHORIZED and FORBIDDEN implied", () => {
            const fn: GGContractMethod = new GGContractFunction({success: IsString, permission: "x"}).method;
            expect(fn.errors).toEqual([SERVER_ERROR, NOT_AUTHORIZED, FORBIDDEN]);
        });

        it("redundantErrors reads a function and a socket contract's connect and both directions", () => {
            expect(redundantErrors(new GGContractFunction({success: IsString, errors: [SERVER_ERROR]}))).toEqual([{method: "", error: "SERVER_ERROR"}]);
            const live = new GGDuplexContract("Live", {
                connect: {errors: [SERVER_ERROR]},
                clientToServer: {send: {input: IsString, errors: [VALIDATION_ERROR]}},
                serverToClient: {push: {input: IsString}},
            });
            expect(redundantErrors(live)).toEqual([
                {method: "connect", error: "SERVER_ERROR"},
                {method: "clientToServer.send", error: "VALIDATION_ERROR"},
            ]);
        });
    });

    describe("permission tree validation at construction time", () => {

        it("rejects empty allOf array (bypassed via `as`)", () => {
            expect(() => new GGContractClass("Bad", {
                x: {success: IsString, errors: [NOT_AUTHORIZED, FORBIDDEN, SERVER_ERROR], permission: {allOf: []} as any},
            })).toThrow(/at least one/);
        });

        it("rejects depth exceeding MAX_DEPTH", () => {
            const tooDeep: any = {anyOf: [{allOf: [{anyOf: [{allOf: [{anyOf: ["a"]}]}]}]}]};
            expect(() => new GGContractClass("Bad", {
                x: {success: IsString, errors: [NOT_AUTHORIZED, FORBIDDEN, SERVER_ERROR], permission: tooDeep},
            })).toThrow(/too deep/);
        });
    });
});
