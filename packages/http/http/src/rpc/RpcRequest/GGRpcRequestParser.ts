import type http from "http";
import type {HttpMethod} from "@grest-ts/common";
import {ERROR, GGContractExecutor, GGContractMethod, PAYLOAD_TOO_LARGE, VALIDATION_ERROR} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";
import {ClientHttpRouteToRpcTransformServerConfig} from "../../schema/GGHttpSchema";
import {applyRequestMiddleware} from "../../server/applyRequestMiddleware";

export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

export class GGRpcRequestParser {

    private readonly pathTemplate: string;
    private readonly pathParams: string[];
    private readonly hasBody: boolean;
    protected readonly contract: GGContractMethod
    private readonly middlewares: readonly GGTransportMiddleware[]

    constructor(
        method: HttpMethod,
        pathTemplate: string,
        config: ClientHttpRouteToRpcTransformServerConfig
    ) {
        this.pathTemplate = pathTemplate
        this.pathParams = (pathTemplate.match(/:(\w+)/g) || []).map(m => m.slice(1))
        this.hasBody = method === "POST" || method === "PUT" || method === "PATCH"
        this.contract = config.contract
        this.middlewares = config.middlewares
    }

    // Resolve identity (run the wire pipeline) and extract the raw, unvalidated input.
    // Validation is deferred to validateInput so the permission gate can run in between.
    public readRequest = async (req: http.IncomingMessage): Promise<unknown> => {
        const url = req.url || '/'
        const qIndex = url.indexOf('?')
        const queryArgs = this.parseQueryString(qIndex === -1 ? '' : url.substring(qIndex + 1))
        await applyRequestMiddleware(req, queryArgs, this.middlewares)

        if (this.hasBody) {
            return await this.parseBody(req);
        } else if (this.pathParams.length > 0) {
            return {
                ...this.extractPathParams(qIndex === -1 ? url : url.substring(0, qIndex)),
                ...queryArgs
            };
        } else {
            return queryArgs;
        }
    }

    public validateInput = (rawInput: unknown): unknown => {
        return GGContractExecutor.parseInput(this.contract.input, rawInput);
    }

    private parseQueryString(rawQuery: string): Record<string, string | string[]> {
        const result: Record<string, string | string[]> = {}
        if (rawQuery) {
            const params = new URLSearchParams(rawQuery)
            for (const [key, value] of params.entries()) {
                result[key] = value
            }
        }
        return result;
    }

    private extractPathParams(actualPath: string): Record<string, string> {
        const result: Record<string, string> = {}
        const templateParts = this.pathTemplate.split('/').filter(p => p)
        const actualParts = actualPath.split('/').filter(p => p)
        const offset = actualParts.length - templateParts.length
        if (offset >= 0) {
            for (let i = 0; i < templateParts.length; i++) {
                const templatePart = templateParts[i]
                if (templatePart.startsWith(':')) {
                    const paramName = templatePart.slice(1)
                    result[paramName] = decodeURIComponent(actualParts[offset + i] || '')
                }
            }
        }
        return result;
    }

    private async parseBody(req: http.IncomingMessage): Promise<unknown> {
        // A method without input never sees its body, so it can't fail on one; it is still drained before answering.
        if (!this.contract.input) return void await drainBody(req)
        const contentType = req.headers['content-type'] || ''
        if (contentType.toLowerCase().startsWith('multipart/form-data')) {
            throw new VALIDATION_ERROR([], {displayMessage: "This route takes a JSON body, not multipart/form-data"})
        }
        const rawBody = await readBody(req, this.contract.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)
        if (rawBody.length === 0) return undefined
        try {
            return JSON.parse(rawBody.toString('utf-8'))
        } catch {
            throw new VALIDATION_ERROR([], {displayMessage: "Request body is not valid JSON"})
        }
    }
}

/** A body the client stopped sending part way, by hanging up: unreadable, and the client's doing. */
export function bodyEndedEarly(): ERROR<"VALIDATION_ERROR", unknown> {
    return new VALIDATION_ERROR([], {displayMessage: "The request body ended before it was complete"})
}

/**
 * Reads the request body to its end without keeping it; VALIDATION_ERROR when the client hangs up first. Answering
 * before the end closes a `Connection: close` request (as proxies send) on a body still arriving, and the proxy then
 * fails its write with a broken pipe instead of passing the answer on.
 */
function drainBody(req: http.IncomingMessage): Promise<void> {
    return new Promise((resolve, reject) => {
        if (req.destroyed) return reject(bodyEndedEarly())
        req.on('end', () => resolve())
        req.on('error', () => reject(bodyEndedEarly()))
        req.resume()
    })
}

/** The request body; PAYLOAD_TOO_LARGE past `maxBytes`, VALIDATION_ERROR when the client hangs up before its end. */
export function readBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        // A request the client dropped before this read began (a slow wire ran first) emits nothing more.
        if (req.destroyed) return reject(bodyEndedEarly())
        const chunks: Buffer[] = []
        let total = 0
        req.on('data', (chunk: Buffer) => {
            total += chunk.length
            // Over the cap: stop buffering (drop what we have so memory stays bounded) but keep draining to 'end'.
            // Destroying the socket mid-request would surface as a 502 / hang through a proxy; a fully-consumed
            // request lets the 413 be delivered.
            if (total > maxBytes) chunks.length = 0
            else chunks.push(chunk)
        })
        req.on('end', () => {
            if (total > maxBytes) reject(new PAYLOAD_TOO_LARGE({displayMessage: `Request body exceeds the limit of ${maxBytes} bytes`}))
            else resolve(Buffer.concat(chunks))
        })
        req.on('error', () => reject(bodyEndedEarly()))
    })
}
