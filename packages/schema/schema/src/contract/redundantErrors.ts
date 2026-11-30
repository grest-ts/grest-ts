import type {GGContractApiDefinition} from "./GGContractClass";
import {frameworkErrors, listedErrors, GGContractClass} from "./GGContractClass";
import {GGContractFunction} from "./GGContractFunction";
import {GGDuplexContract} from "./GGDuplexContract";
import {GGRawSocketContract} from "./GGRawSocketContract";

type AnyContract = GGContractClass<any> | GGContractFunction<any> | GGDuplexContract<any> | GGRawSocketContract<any>

/**
 * The errors a contract lists although the framework already implies them (frameworkErrors). Construction allows them;
 * assert this is empty in a test to keep contracts listing only what their handlers throw.
 */
export function redundantErrors(contract: AnyContract): {method: string, error: string}[] {
    const methods: [string, GGContractApiDefinition[string]][] =
        contract instanceof GGContractClass ? Object.entries(contract.methods)
        : contract instanceof GGContractFunction ? [["", contract.method]]
        : contract instanceof GGDuplexContract ? [
            ["connect", contract.connect.method],
            ...Object.entries(contract.clientToServer.methods).map(([name, m]): [string, typeof m] => [`clientToServer.${name}`, m]),
            ...Object.entries(contract.serverToClient.methods).map(([name, m]): [string, typeof m] => [`serverToClient.${name}`, m]),
        ]
        : [["connect", contract.connect.method]];
    return methods.flatMap(([method, def]) => {
        const implied = frameworkErrors(def);
        return listedErrors(def).filter(e => implied.includes(e)).map(e => ({method, error: e.TYPE}));
    });
}
