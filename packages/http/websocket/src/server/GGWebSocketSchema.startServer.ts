/**
 * Server-side startWebSocketServer for GGWebSocketSchema. Node.js only.
 */

import type {GGSocket} from "../socket/GGSocket"
import {GGWebSocketSchema} from "../schema/GGWebSocketSchema";
import {GGSocketServer} from "./GGSocketServer";
import {WebSocketIncoming, WebSocketOutgoing} from "../socket/WebSocketTypes";
import {GGConnectQuery, GGContractClient, GGContractExecutor, GGContractImplementation, GGContractMethod, GGDuplexContractDefinition, GGPromise} from "@grest-ts/schema";
import {contractMethodCall, DEFAULT_MAX_BODY_BYTES, isUnlistedRefusal} from "@grest-ts/http";
import {GGLog} from "@grest-ts/logger";
import {SocketServerConfig, prepareSocketServer} from "./prepareSocketServer";
import {GG_METRICS} from "@grest-ts/metrics";
import {GGWebSocketMetrics} from "./GGWebSocketMetrics";
import {GG_WS_SOCKET} from "./GG_WS_SOCKET";

export type GGWebSocketHandler<TDef extends GGDuplexContractDefinition> = (
    incoming: WebSocketIncoming<GGContractImplementation<TDef["clientToServer"]>>,
    outgoing: WebSocketOutgoing<GGContractClient<TDef["serverToClient"]>>,
    query: GGConnectQuery<TDef["connect"]>
) => void

// Room in a frame for the message's path, id and JSON framing around the input maxBodyBytes counts.
const ENVELOPE_BYTES = 16 * 1024;

// Schemas sharing a `group` (extensions of one GGWebSocketExtendableSchema) multiplex over a
// single GGSocketServer: the first one bound creates it (registering the path once); later
// siblings attach their connection contributor to the same server. A standalone schema is its
// own group, so it keeps the strict one-server-per-path behaviour.
const groupSocketServers = new WeakMap<object, WeakMap<object, GGSocketServer<any>>>();

function groupSocketServer(group: object, http: object, create: () => GGSocketServer<any>): GGSocketServer<any> {
    let byHttp = groupSocketServers.get(group);
    if (!byHttp) {
        byHttp = new WeakMap();
        groupSocketServers.set(group, byHttp);
    }
    let server = byHttp.get(http);
    if (!server) {
        server = create();
        byHttp.set(http, server);
    }
    return server;
}

export function startWebSocketServer(
    schema: GGWebSocketSchema<any>,
    onConnection: any,
    config: SocketServerConfig
): GGSocketServer<any> {
    const contract = schema.contract
    const logAs = {name: schema.name}
    const {schemaName, normalizedPath, middlewares, permissionsChecker, connectPermission, queryValidator} = prepareSocketServer(schema, config)
    for (const reserved of ["close", "onClose"]) {
        if (reserved in contract.serverToClient.methods) {
            throw new Error(`${schemaName}: serverToClient method "${reserved}" is reserved for the connection lifecycle.`);
        }
    }

    // The server receives a clientToServer method's input and the client's reply to a serverToClient request.
    const received: GGContractMethod[] = [
        ...Object.values<GGContractMethod>(contract.clientToServer.methods),
        ...Object.values<GGContractMethod>(contract.serverToClient.methods).filter(m => m.success),
    ]
    const maxFrameBytes = (received.length ? Math.max(...received.map(m => m.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)) : DEFAULT_MAX_BODY_BYTES)
        + ENVELOPE_BYTES
    const socketServer = groupSocketServer(schema.group, config.http, () => new GGSocketServer(config.http, {
        apiName: schemaName,
        path: normalizedPath,
        middlewares,
        queryValidator,
        heartbeat: config.heartbeat,
        teardownSpreadMs: config.teardownSpreadMs,
        maxFrameBytes,
    }));
    // Siblings share the server, so its cap is the largest any of them needs.
    socketServer.allowFrameBytes(maxFrameBytes);

    socketServer.onConnection(async (socket: GGSocket, queryArgs: any): Promise<void> => {
        const clientToServerContract = contract.clientToServer
        const serverToClientContract = contract.serverToClient
        const scopesOnConnection = await permissionsChecker.assert(schemaName, "", connectPermission)
        const incoming: any = {
            on(handlers: any) {
                // Built before any is registered: a missing handler closes the socket instead of leaving it half-served.
                let calls
                try {
                    calls = Object.keys(clientToServerContract.methods).map(methodName => ({
                        methodName,
                        method: clientToServerContract.methods[methodName],
                        call: contractMethodCall({
                            api: schemaName,
                            method: methodName,
                            transport: "ws",
                            contract: clientToServerContract.methods[methodName],
                            implementation: handlers,
                            use: schema.middlewares,
                            grantedScopes: scopesOnConnection,
                        }),
                    }))
                } catch (error: unknown) {
                    socket.close()
                    throw error
                }
                for (const {methodName, method, call} of calls) {
                    socket.registerHandler({
                        path: `${schemaName}.${methodName}`,
                        handler: (data: any) => new GGPromise(call(data).then(result => {
                            // An unlisted refusal goes out as itself, without data, as on HTTP.
                            const answer = !result.success && isUnlistedRefusal(method, result)
                                ? GGContractExecutor.createErrorObj({...result.toJSON(), data: undefined})
                                : GGContractExecutor.toContractResult(method, result)
                            // contractMethodCall already logged an error with debug context; a SERVER_ERROR keeps its type.
                            if (!answer.success && answer.type !== result.type && (result.success || !result.hasDebugContext())) GGLog.error(logAs, answer)
                            return answer
                        })),
                    });
                }
            }
        }

        const impl: Record<string, any> = {};
        for (const methodName of Object.keys(serverToClientContract.methods)) {
            const method = serverToClientContract.methods[methodName];
            const expectsResponse = method.success !== undefined;
            impl[methodName] = (data: any) => {
                return socket.send(`${schemaName}.${methodName}`, data, expectsResponse);
            };
        }

        const outgoingInstance = serverToClientContract.implement(impl, {skipLocatorRegistration: true});
        for (const methodName of Object.keys(serverToClientContract.methods)) {
            const push = (outgoingInstance as any)[methodName];
            (outgoingInstance as any)[methodName] = (data: any) => {
                const result = push(data);
                // A push nobody awaits would drop its error silently.
                void result.asResult().then((res: any) => {
                    if (res.success) return;
                    GGLog.warn("GGWebSocket", "Push to client failed", {api: schemaName, method: methodName, error: res.type});
                    if (GG_METRICS.has()) GGWebSocketMetrics.pushFailures.inc(1, {api: schemaName, method: methodName, reason: res.type});
                });
                return result;
            };
        }
        (outgoingInstance as any)[GG_WS_SOCKET] = socket;
        (outgoingInstance as any).onClose = (callback: () => void) => {
            socket.onClose(callback)
        };
        (outgoingInstance as any).close = () => socket.close();
        onConnection(incoming, outgoingInstance, queryArgs)
    });

    return socketServer;
}
