import {GG_TEST_RUNNER, GGCallInterceptor, GGCallInterceptorConfig, GGMockWith, GGSpyWith, GGTestRunner} from "@grest-ts/testkit"
import {GGHttpDefaultAnswer, GGHttpInterceptorsServer, GGHttpRoute} from "./GGHttpInterceptorsServer";
import {parseContractResponse} from "../utils/validateContractResponse";
import {HttpMethod} from "@grest-ts/common";
import {GGHttpCodec, GGHttpSchema} from "../../src/schema/GGHttpSchema";
import {ANY_ERROR_CLS, ERROR, GGContractApiDefinition, GGContractExecutor, Raw} from "@grest-ts/schema";

declare module "../../src/schema/GGHttpSchema" {
    interface GGHttpSchema<TContract extends GGContractApiDefinition> {
        readonly mock: ApiMockMethods<TContract>
        readonly spy: ApiSpyMethods<TContract>
    }
}

type ApiMockMethods<TContract> = {
    readonly [K in keyof TContract]: GGHttpMockWith
}

/** A schema method's mock; `.byDefault()` answers it for a whole describe block. */
export class GGHttpMockWith extends GGMockWith {

    private readonly config: HttpMockConfig;

    constructor(config: HttpMockConfig) {
        super(GGHttpInterceptor, config);
        this.config = config;
    }

    /**
     * Called in a describe body: answers every call of the method in the block, a running service's included, as
     * `.andReturn()` does. A test's own mock of the method answers instead while it is active.
     */
    public byDefault(reply: Raw<unknown> | ((input: any) => Raw<unknown> | Promise<Raw<unknown>>)): void {
        const {method, apiName, pathPrefix, pathSuffix, route} = this.config;
        const path = pathPrefix + pathSuffix;
        const key = `${method} ${path}`;
        const answer: GGHttpDefaultAnswer = {
            apiName,
            route,
            answer: async input => typeof reply === "function" ? reply(input) : reply,
        };
        const server = () => GG_TEST_RUNNER.get().getExtensionInstance(GGHttpInterceptorsServer);
        beforeAll(() => server().addStanding(key, answer, method, path));
        afterAll(() => server().removeStanding(key, answer, method, path));
    }
}

type ApiSpyMethods<TContract> = {
    readonly [K in keyof TContract]: GGSpyWith
}

Object.defineProperty(GGHttpSchema.prototype, 'mock', {
    get(this: GGHttpSchema<any>) {
        const name = this.name;
        const methods = this.codec;
        const contract = this.contract;
        const fullPathPrefix = "/" + this.pathPrefix + "/"
        return new Proxy({}, {
            get(_target, prop: string) {
                const methodDef: GGHttpCodec = methods[prop]
                if (!methodDef) {
                    return undefined
                }
                return new GGHttpMockWith({
                    apiName: name,
                    method: methodDef.method,
                    pathPrefix: fullPathPrefix,
                    pathSuffix: methodDef.path,
                    route: {codec: methodDef, contract: contract.methods[prop]}
                });
            }
        })
    },
    enumerable: false,
    configurable: true
})

Object.defineProperty(GGHttpSchema.prototype, 'spy', {
    get(this: GGHttpSchema<any>) {
        const fullPathPrefix = "/" + this.pathPrefix + "/"
        const name = this.name;
        const methods = this.codec;
        const contract = this.contract;
        return new Proxy({}, {
            get(_target, prop: string) {
                const methodDef: GGHttpCodec = methods[prop]
                if (!methodDef) {
                    return undefined
                }
                return new GGSpyWith(GGHttpInterceptor, {
                    apiName: name,
                    method: methodDef.method,
                    pathPrefix: fullPathPrefix,
                    pathSuffix: methodDef.path,
                    route: {codec: methodDef, contract: contract.methods[prop]},
                    errors: contract.methods[prop]?.errors
                })
            }
        })
    },
    enumerable: false,
    configurable: true
})

type HttpMockConfig = Pick<HttpInterceptorConfig, "apiName" | "method" | "pathPrefix" | "pathSuffix" | "route">

export interface HttpInterceptorConfig extends GGCallInterceptorConfig {
    method: HttpMethod;
    apiName: string;
    pathPrefix: string;
    pathSuffix: string;
    route: GGHttpRoute;
    /** The method's contract errors: a spied error JSON is rebuilt as the client would. */
    errors?: ANY_ERROR_CLS[];
}

export class GGHttpInterceptor extends GGCallInterceptor {

    public readonly method: HttpMethod;
    public readonly apiName: string;
    public readonly pathPrefix: string;
    public readonly pathSuffix: string;
    public readonly route: GGHttpRoute;
    private readonly errors?: ANY_ERROR_CLS[];

    constructor(test: GGTestRunner, config: HttpInterceptorConfig) {
        super(test, config);
        this.method = config.method;
        this.apiName = config.apiName;
        this.pathPrefix = config.pathPrefix;
        this.pathSuffix = config.pathSuffix;
        this.route = config.route;
        this.errors = config.errors;
    }

    public getKey(): string {
        return `${this.method} ${this.pathPrefix}${this.pathSuffix}`;
    }

    protected checkTarget(): void {
    }

    protected doRegister(): void {
        this.test.getExtensionInstance(GGHttpInterceptorsServer).addInterceptor(this);
    }

    protected doUnregister(): void {
        this.test.getExtensionInstance(GGHttpInterceptorsServer).deleteInterceptor(this);
    }

    protected spyGetsResponses(): boolean {
        return true;
    }

    protected parseResponseData(result: any): any {
        return parseContractResponse(ERROR.isJson(result) ? GGContractExecutor.createErrorObj(result, this.errors) : result, this.expectError, this.expectErrorContext);
    }
}
