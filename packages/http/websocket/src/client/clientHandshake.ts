import {FORBIDDEN, GGContractExecutor, GGValidator, NOT_AUTHORIZED, SERVER_ERROR, VALIDATION_ERROR} from "@grest-ts/schema";
import {GGContext, GGContextKey, GGContextStore, GGOutbound, type GGTransportMiddleware} from "@grest-ts/context";
import {GGContextKeySynchronizer, outboundWires} from "@grest-ts/http";
import {withTimeout} from "@grest-ts/common";
import {GG_TRACE} from "@grest-ts/trace";
import {SocketAdapter} from "../socket/SocketAdapter";
import {GG_WS_CONNECTION} from "../server/GG_WS_CONNECTION";
import {Message, MessageType} from "../socket/SocketMessage";
import {GG_WS_PROTOCOL} from "../schema/GGSocketProtocol";
import {CLOSE_FORBIDDEN, CLOSE_UNAUTHORIZED} from "../socket/closeCodes";

export function buildWsUrl(domain: string, path: string, query: any): string {
    let url = domain + path;
    if (query) {
        const entries: [string, string][] = Object.entries(query).map(([k, v]) => [k, String(v)]);
        url += '?' + new URLSearchParams(entries).toString();
    }
    return url;
}

export function validateWsQuery(validator: GGValidator<any> | undefined, query: any): any {
    if (!validator || query === undefined) return query;
    const parsed = validator.safeParse(query, true);
    if (parsed.success === false) {
        throw new VALIDATION_ERROR(parsed.issues.toJSON(), {displayMessage: "Invalid query parameters"});
    }
    return parsed.value;
}

/** What one connection attempt sends: the upgrade's offered subprotocols and the handshake frame's headers. */
export type GGSocketOutbound = Required<GGOutbound>;

/** The subprotocols to offer: none, or the plain one first and then what the middlewares wrote. */
export function offeredProtocols(outbound: GGSocketOutbound): string[] | undefined {
    return outbound.protocols.length > 0 ? [GG_WS_PROTOCOL, ...outbound.protocols] : undefined;
}

/**
 * Await GGContextKeySynchronizer.waitFor for each middleware that carries a context
 * key, so a freshly-set credential (auth token, session) is read at its current value
 * rather than a stale one. Call before reading middleware keys / building headers.
 */
async function gateMiddlewares(middlewares: readonly GGTransportMiddleware[] | undefined): Promise<void> {
    if (!middlewares) return;
    for (const mw of outboundWires(middlewares)) {
        if (mw instanceof GGContextKey) {
            await GGContextKeySynchronizer.waitFor(mw);
        }
    }
}

/**
 * Reconstruct the typed error the server threw during handshake.
 *
 * The server sends `error.toJSON()` which has `{success:false, type, data?, context?}`.
 * System errors (NOT_AUTHORIZED, FORBIDDEN, VALIDATION_ERROR, etc.) are reconstructed
 * as real instances so callers can `.toBeError(NOT_AUTHORIZED)`. Anything we can't
 * identify (non-ERROR throw, custom error class the client doesn't know) falls back
 * to SERVER_ERROR carrying the original payload for inspection.
 */
export function reconstructHandshakeError(payload: any): Error {
    if (payload && typeof payload === 'object' && typeof payload.type === 'string') {
        return GGContractExecutor.createErrorObj(payload) as unknown as Error;
    }
    return new SERVER_ERROR({
        displayMessage: 'WebSocket handshake failed',
        originalError: payload,
    });
}

/** One connection attempt, prepared before the socket opens. */
export interface ClientAttempt {
    /** The connection's context, parented to the connecting one so context-keyed credentials resolve. */
    context: GGContext;
    /** Built once per attempt: the same values go on the upgrade and in the handshake frame. */
    outbound: GGSocketOutbound;
}

/** Run the middlewares for one attempt, inside the connection's fresh context. */
export function prepareClientAttempt(domain: string, middlewares: readonly GGTransportMiddleware[] | undefined, contextName: string): Promise<ClientAttempt> {
    const context = new GGContext(contextName, GGContextStore.tryGetContext());
    return context.run(async () => {
        GG_TRACE.init();
        GG_WS_CONNECTION.set({port: undefined, path: domain});
        await gateMiddlewares(middlewares);
        const outbound: GGSocketOutbound = {headers: {}, protocols: []};
        for (const m of middlewares ?? []) m.update?.(outbound);
        return {context, outbound};
    });
}

/**
 * Open one client socket for a prepared attempt: wait for the transport to connect, send the
 * in-band handshake and resolve `makeSocket(adapter, context)` once HANDSHAKE_OK lands. Shared by
 * the typed (GGSocket) and raw (GGRawSocket) clients.
 */
export function openClientConnection<T>(opts: {
    adapter: SocketAdapter;
    attempt: ClientAttempt;
    handshakeTimeoutMs: number;
    makeSocket: (adapter: SocketAdapter, context: GGContext) => T;
}): Promise<T> {
    const {adapter, attempt: {context, outbound}, handshakeTimeoutMs, makeSocket} = opts;
    return new Promise<T>((resolve, reject) => {
        adapter.onOpen(() => {
            void context.run(async () => {
                try {
                    adapter.send(Message.create(MessageType.HANDSHAKE, "", "", outbound.headers));
                    // Build on OK, not after it: ws can deliver OK and a following server frame
                    // back-to-back, so the socket's listener must exist the instant OK lands.
                    resolve(await awaitHandshakeResponse(adapter, handshakeTimeoutMs, () => makeSocket(adapter, context)));
                } catch (error) {
                    reject(error);
                }
            });
        });
        adapter.onError(reject);
        // A front that refuses the upgrade completes it and closes before any frame (closeCodes.ts). After a
        // HANDSHAKE_ERR or OK this reject is a no-op.
        adapter.onClose(code => reject(closedBeforeHandshake(code)));
    });
}

function closedBeforeHandshake(code: number): Error {
    const debugMessage = `Socket closed with ${code} before the handshake completed`;
    if (code === CLOSE_UNAUTHORIZED) return new NOT_AUTHORIZED({debugMessage});
    if (code === CLOSE_FORBIDDEN) return new FORBIDDEN({debugMessage});
    return new SERVER_ERROR({debugMessage});
}

/**
 * Listen for the handshake response. The caller actually SENDS the HANDSHAKE frame.
 * `build` runs synchronously when HANDSHAKE_OK is parsed (before the next frame is
 * dispatched) and its result resolves the promise.
 */
export function awaitHandshakeResponse<T>(adapter: SocketAdapter, timeoutMs: number, build: () => T): Promise<T> {
    return withTimeout(new Promise<T>((resolve, reject) => {
        const onMsg = (data: string) => {
            const msg = Message.parse(data);
            if (!msg) return;
            if (msg.type === MessageType.HANDSHAKE_OK) {
                adapter.offMessage(onMsg);
                resolve(build());
            } else if (msg.type === MessageType.HANDSHAKE_ERR) {
                adapter.offMessage(onMsg);
                reject(reconstructHandshakeError(msg.data));
            }
        };
        adapter.onMessage(onMsg);
        adapter.onError(reject);
    }), timeoutMs, 'Handshake timeout');
}
