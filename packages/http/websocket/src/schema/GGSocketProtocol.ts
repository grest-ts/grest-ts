import {type GGInbound, type GGOutbound} from "@grest-ts/context"
import {IsString} from "@grest-ts/schema"
import {GGWireContextKey} from "@grest-ts/http"

/**
 * The plain subprotocol a grest-ts client offers first whenever it offers any, and the only one a
 * grest-ts socket server selects (besides a custom-client schema's own `protocols`). Browsers fail a
 * connection whose offered protocols were all ignored, so one must always be selectable.
 */
export const GG_WS_PROTOCOL = "grest"

// RFC 7230 token: what a Sec-WebSocket-Protocol entry may contain.
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const BASE64URL = /^[A-Za-z0-9_-]*$/

/**
 * A WebSocket credential carried as an offered subprotocol on the upgrade request: the only
 * place besides the URL a browser can put one, and visible to a front that authenticates the
 * upgrade. The client offers `prefix + base64url(value)`; the server reads the one offered entry
 * with that prefix and never selects it.
 *
 *   const TOKEN_WIRE = new GGSocketProtocol("app.bearer.")
 *
 * Verified vs ambient as for GGHeader (`.define()`). Two matching entries, or one that doesn't
 * decode, read as absent. A WebSocket-only wire: on HTTP it neither sends nor reads anything.
 */
export class GGSocketProtocol extends GGWireContextKey {

    private readonly prefix: string

    /** `key` names the context key when it isn't the prefix. */
    constructor(prefix: string, options?: { key?: string }) {
        super(options?.key ?? prefix, IsString.orUndefined)
        if (!TOKEN.test(prefix)) throw new Error(`GGSocketProtocol prefix ${JSON.stringify(prefix)} is not a valid subprotocol token.`)
        this.prefix = prefix
    }

    public parse(inbound: GGInbound): void {
        const value = this.read(inbound)
        if (value !== undefined) this.set(value)
    }

    public update(outbound: GGOutbound): void {
        const value = this.get()
        if (value !== undefined) outbound.protocols?.push(this.entry(value))
    }

    /** The offered subprotocol that carries `value`: for a client that writes its own protocols. */
    public entry(value: string): string {
        return this.prefix + encodeBase64Url(value)
    }

    /** The value the upgrade carries for this wire, without setting it: for a middleware that checks it itself. */
    public read(inbound: GGInbound): string | undefined {
        const [match, ...others] = inbound.upgrade?.protocols.filter(p => p.startsWith(this.prefix)) ?? []
        if (match === undefined || others.length > 0) return undefined
        return decodeBase64Url(match.slice(this.prefix.length))
    }
}

function encodeBase64Url(value: string): string {
    let binary = ""
    for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function decodeBase64Url(encoded: string): string | undefined {
    if (!BASE64URL.test(encoded) || encoded.length % 4 === 1) return undefined
    const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"))
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0))
    try {
        return new TextDecoder("utf-8", {fatal: true}).decode(bytes)
    } catch {
        // Not UTF-8: a malformed credential, read as absent.
        return undefined
    }
}
