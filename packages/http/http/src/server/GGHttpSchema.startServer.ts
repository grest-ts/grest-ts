/**
 * Server-side registerHttpSchema for GGHttpSchema. Node.js only.
 */

import http from "http";
import {GGLocator} from "@grest-ts/locator";
import {ClientHttpRouteToRpcTransformServerCodec, GGHttpCodec, GGHttpSchema} from "../schema/GGHttpSchema";
import {ERROR, GGContractApiDefinition, GGContractImplementation, GGContractMethod, OK, SERVER_ERROR} from "@grest-ts/schema";
import {GG_DISCOVERY} from "@grest-ts/discovery";
import type {GGTransportMiddleware} from "@grest-ts/context";
import {GG_COOKIE_WRITES} from "../schema/GGCookie";
import {GGHttpServer} from "./GGHttpServer";
import {GGLog} from "@grest-ts/logger";
import {contractMethodCall} from "./contractMethodCall";
import {markRefusal} from "./refusal";
import {abortedOnClose, GGCall} from "./GGCall";
import {wireChallengeOf} from "../schema/GGWireContextKey.node.js";

export interface GGHttpRegisterConfig {
    http: GGHttpServer;
    middlewares?: GGTransportMiddleware[];
}

export function registerHttpSchema<TContract extends GGContractApiDefinition>(
    schema: GGHttpSchema<TContract>,
    implementation: GGContractImplementation<TContract>,
    config: GGHttpRegisterConfig
): void {
    setupRoutes(schema, implementation, config)
}

function setupRoutes<TContract extends GGContractApiDefinition>(
    httpSchema: GGHttpSchema<TContract>,
    implementation: GGContractImplementation<TContract>,
    config: GGHttpRegisterConfig
) {
    if (!httpSchema.contract) throw new Error(`HttpApiSchema "${httpSchema.name}" has no contract.`);

    const server = config.http;
    server._registerSchema(httpSchema, implementation);

    const pathPrefix = "/" + httpSchema.pathPrefix + "/"
    const apiMiddlewares = httpSchema.apiMiddlewares;
    const scope = GGLocator.getScope();

    for (const mw of apiMiddlewares) {
        const hKeys = Object.keys(mw.headers ?? {});
        const rhKeys = Object.keys(mw.responseHeaders ?? {});
        if (hKeys.length) server.registerCorsHeaders(hKeys);
        if (rhKeys.length) server.registerCorsExposeHeaders(rhKeys);
    }
    for (const methodName in httpSchema.codec) {
        const codec: GGHttpCodec = httpSchema.codec[methodName];
        const rhKeys = Object.keys(codec?.responseHeaders ?? {});
        if (rhKeys.length) server.registerCorsExposeHeaders(rhKeys);
    }

    server.onStart(() => {
        const port = server.port;
        if (port === undefined) throw new Error("HTTP server port is not set; onStart ran before listen completed.");
        GG_DISCOVERY.tryGet()?.registerRoutes([{
            runtime: scope.serviceName,
            api: httpSchema.name,
            pathPrefix: pathPrefix,
            protocol: server.protocol,
            host: server.host,
            port: port
        }]);
    })

    // Info: Contract instance is auto-registered in GGLocator via patched implement()
    // @TODO This is not really used and only for testkit so it would register implementation of the contract... Not cool
    httpSchema.contract.implement(implementation);

    for (const methodName in httpSchema.codec) {
        // Wire format.
        const codec: GGHttpCodec = httpSchema.codec[methodName]
        if (!codec) throw new Error(`Contract for "${httpSchema.name}.${methodName}" is missing wire format!`)

        const contractFunctionSchema: GGContractMethod = httpSchema.contract.methods[methodName as keyof TContract]
        if (!contractFunctionSchema) throw new Error(`Contract for "${httpSchema.name}.${methodName}" is missing contract function schema!`)

        // build request mapping
        const requestParser: ClientHttpRouteToRpcTransformServerCodec = codec.createForServer({
            contract: contractFunctionSchema,
            middlewares: [...apiMiddlewares, ...(config.middlewares ?? [])]
        })
        const call = contractMethodCall({
            api: httpSchema.name,
            method: methodName,
            transport: "http",
            contract: contractFunctionSchema,
            implementation,
            use: apiMiddlewares,
            validateInput: requestParser.validateInput,
        })
        const cookieWriteNames = new Set((codec.updatesCookies ?? []).map(k => k.name))
        server._registerRoute(codec.method, pathPrefix + codec.path, async (req: http.IncomingMessage, res: http.ServerResponse): Promise<string> => {
            GG_COOKIE_WRITES.set(cookieWriteNames);
            GGCall.SIGNAL.set(abortedOnClose(res));
            let rpcResult: ERROR<string, unknown> | OK<unknown>
            try {
                const input = await requestParser.readRequest(req).catch((error: unknown) => {
                    const refused = ERROR.fromUnknown(error)
                    markRefusal(refused)
                    throw refused
                })
                rpcResult = await call(input)
                await requestParser.sendResponse(res, rpcResult) // can throw
            } catch (error: unknown) {
                rpcResult = ERROR.fromUnknown(error)
                // A refusing wire's challenge (RFC 6750); wires run in readRequest.
                const challenge = wireChallengeOf(rpcResult)
                if (challenge) res.setHeader("www-authenticate", challenge)
                await requestParser.sendResponse(res, rpcResult).catch(async (unlisted: unknown) => {
                    // An error the contract can't answer with (a wire's own, unlisted) goes out as SERVER_ERROR.
                    rpcResult = ERROR.fromUnknown(unlisted)
                    await requestParser.sendResponse(res, rpcResult)
                })
                // A client's own mistake (a refused wire, a body too large or unreadable) isn't the server's error.
                if (rpcResult instanceof SERVER_ERROR || (rpcResult as ERROR<string, unknown>).hasDebugContext()) GGLog.error(httpSchema, rpcResult)
            }
            return rpcResult.type
        }, `${httpSchema.name}.${methodName}`, {api: httpSchema.name, method: codec.path})
    }
}
