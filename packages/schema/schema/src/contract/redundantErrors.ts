import {frameworkErrors, listedErrors, GGContractClass, type GGContractMethod} from "./GGContractClass";
import {GGContractFunction} from "./GGContractFunction";
import {GGDuplexContract} from "./GGDuplexContract";
import {GGRawSocketContract} from "./GGRawSocketContract";

type AnyContract = GGContractClass<any> | GGContractFunction<any> | GGDuplexContract<any> | GGRawSocketContract<any>
type Redundant = {method: string, error: string}

function inMethod(method: string, def: GGContractMethod): Redundant[] {
    const implied = frameworkErrors(def);
    return listedErrors(def).filter(e => implied.includes(e)).map(e => ({method, error: e.TYPE}));
}

/**
 * The errors a contract lists although the framework already implies them (frameworkErrors). Construction allows them;
 * assert this is empty in a test to keep contracts listing only what their handlers throw.
 */
export function redundantErrors(contract: AnyContract, prefix = ""): Redundant[] {
    if (contract instanceof GGContractFunction) return inMethod(prefix, contract.method);
    if (contract instanceof GGContractClass) {
        return Object.entries<GGContractMethod>(contract.methods).flatMap(([name, def]) => inMethod(prefix + name, def));
    }
    const parts = contract instanceof GGDuplexContract
        ? [redundantErrors(contract.clientToServer, `${prefix}clientToServer.`), redundantErrors(contract.serverToClient, `${prefix}serverToClient.`)]
        : [];
    return [...redundantErrors(contract.connect, `${prefix}connect`), ...parts.flat()];
}
