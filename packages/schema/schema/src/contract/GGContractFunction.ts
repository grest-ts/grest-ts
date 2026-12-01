import {GGPromise} from "./GGPromise";
import {GGContractExecutor} from "./GGContractExecutor";
import {GGContractClientMethod, GGContractImplementationMethod, GGContractMethod, withImpliedErrors} from "./GGContractClass";
import {GGPermissionChecker} from "./permission/GGPermissionChecker";

export class GGContractFunction<Method extends GGContractMethod> {

    public readonly method: Method

    constructor(method: Method) {
        if (method.permission !== undefined) GGPermissionChecker.validatePermission(method.permission, "permission");
        this.method = withImpliedErrors(method, "Contract function");
        Object.freeze(this);
        Object.freeze(this.method);
    }

    public implement(handler: GGContractImplementationMethod<Method>): GGContractClientMethod<Method> {
        const method = this.method;
        return ((data: any) => new GGPromise(GGContractExecutor.call(method, data, undefined, handler))) as any;
    }
}
