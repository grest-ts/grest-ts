import {IsNumber, IsObject, IsString, type GGSchemaDescription} from "@grest-ts/schema";

// Structural, not GGSchema<T>: GGSchema is invariant in T, so a typed field would reject branded header schemas.
export interface GGHeaderSchema {
    toSchemaDescription(): GGSchemaDescription;
}

/**
 * Inbound credentials a server reads. Headers are flattened to a single value by the
 * runtime, so middleware never deals with `string[]`.
 */
export interface GGInbound {
    headers: Record<string, string | undefined>;
    /**
     * The raw `Cookie` request header — every cookie packed into one string
     * (`a=1; b=2`), exactly as the client sends it (RFC 6265 allows only one Cookie
     * header). A binding splits out its own named cookie. For WebSocket this is filled
     * only from the real HTTP upgrade request, never from the spoofable in-band message.
     */
    cookie?: string;
    query: Record<string, string | undefined>;
    /**
     * The transport's remote peer address, as the OS reports it (HTTP `req.socket.remoteAddress`,
     * WebSocket the upgrade socket's address). Server-populated from the connection, never from a
     * client-supplied header, so it is not spoofable — on WebSocket it comes from the real upgrade,
     * not the in-band message. `undefined` when the transport can't report it (e.g. a closed socket).
     * A middleware gating a loopback-only endpoint reads this.
     */
    peerAddress?: string;
    /**
     * The `Origin` header of the real HTTP request (WebSocket: the upgrade request, never the
     * spoofable in-band message). Browsers set it and pages can't forge it, so a middleware
     * rejecting cross-site WebSocket hijacking reads this. `undefined` for non-browser clients.
     */
    origin?: string;
    /**
     * WebSocket only: the HTTP upgrade request, kept apart from `headers` (the client-written
     * handshake frame). A header here came over the real upgrade, so it can carry what a trusted
     * front added; a frame header can't impersonate it. `undefined` on HTTP.
     */
    upgrade?: GGInboundUpgrade;
}

/** The HTTP upgrade request behind a WebSocket connection. */
export interface GGInboundUpgrade {
    /** Upgrade request headers, lowercase names; multi-value headers joined with ", ". */
    headers: Record<string, string | undefined>;
    /** The subprotocols the client offered in `Sec-WebSocket-Protocol`, in order. */
    protocols: readonly string[];
}

/** Outbound credentials a client writes — request headers (HTTP) or handshake headers (WS). */
export interface GGOutbound {
    headers: Record<string, string>;
    /**
     * WebSocket only: subprotocols to offer on the upgrade request, the one place a browser can put a
     * credential besides the URL. `undefined` on HTTP.
     */
    protocols?: string[];
}

/**
 * Pin a server's TLS cert by SHA-256 fingerprint — the verification, not the dial target
 * (host/port live on GGConnectionSettings). Node only: browsers can't access the TLS layer.
 */
export const IsTlsPin = IsObject({
    fingerprint256: IsString.docs({title: "Server cert SHA-256 fingerprint", description: "Hex, ':'-separated or not."}),
    servername: IsString.orUndefined.docs({title: "SNI servername", description: "Optional; omitted by default."}),
});
export type GGTlsPin = typeof IsTlsPin.infer;

/** A client certificate to present for mutual TLS (mTLS). PEM strings. */
export const IsClientCert = IsObject({
    cert: IsString.docs({title: "Client certificate (PEM)"}),
    key: IsString.docs({title: "Client private key (PEM)"}),
    passphrase: IsString.orUndefined.docs({title: "Private key passphrase", description: "Only if the key is encrypted."}),
});
export type GGClientCert = typeof IsClientCert.infer;

/**
 * Transport-level request settings beyond headers: where to dial and how to secure the
 * connection. A middleware writes the fields it controls (via `connectionSettings`); the node
 * transport maps them onto the underlying dispatcher. Plain data, extensible (proxy, ca, mTLS,
 * timeouts, …) without new hooks. Today every field is node-only. "Where" (host/port, socketPath) is kept
 * separate from "how to verify" (tlsPin) so a known URL can be pinned, or a per-request host
 * dialed, independently.
 */
export const IsConnectionSettings = IsObject({
    host: IsString.orUndefined.docs({title: "Dial host", description: "Overrides the client URL's host — for url-less clients or a per-request target. The client URL supplies it when omitted."}),
    port: IsNumber.orUndefined.docs({title: "Dial port", example: 9600}),
    socketPath: IsString.orUndefined.docs({title: "Unix socket path", description: "Dial this unix domain socket instead of a host and port. The URL still gives the path and the Host header.", example: "/run/app/api.sock"}),
    tlsPin: IsTlsPin.orUndefined,
    ca: IsString.orUndefined.docs({title: "Trusted CA certificate(s) (PEM)", description: "Verify the server against these roots instead of the system defaults (e.g. a private PKI). Replaces the default CA list. Ignored when tlsPin is set."}),
    clientCert: IsClientCert.orUndefined.docs({title: "Client certificate for mTLS"}),
});
export type GGConnectionSettings = typeof IsConnectionSettings.infer;

/** Response headers a server writes. `string[]` carries multiple set-cookie lines. */
export interface GGResponse {
    headers: Record<string, string | string[]>;
}

/**
 * One middleware for both HTTP and WebSocket. The runtime calls the relevant subset of
 * hooks per side and transport: a client runs `update`; a server runs `parse → process →
 * respond`. A middleware implements only the hooks it needs and never knows its transport.
 */
export interface GGTransportMiddleware {

    /** Inbound headers this middleware reads/writes — CORS Allow-Headers + OpenAPI/AsyncAPI docs. */
    readonly headers?: Record<string, GGHeaderSchema>;
    /** Response headers this middleware sets — CORS Expose-Headers + OpenAPI response-header docs. */
    readonly responseHeaders?: Record<string, GGHeaderSchema>;
    /** Cookies this middleware reads — emitted as `in: cookie` OpenAPI params. */
    readonly cookieParams?: Record<string, GGHeaderSchema>;

    /** Client: write outbound credentials (request headers; on a WebSocket, also offered subprotocols). */
    update?(outbound: GGOutbound): void;

    /** Client: contribute transport-level request settings beyond headers (dial target, TLS pin). */
    connectionSettings?(settings: GGConnectionSettings): void;

    /** Server: read inbound credentials into context. */
    parse?(inbound: GGInbound): void;

    /** Server: async validation after all parsing is done. Throwing rejects the request/connection. */
    process?(): Promise<void>;

    /**
     * Server: drop any ephemeral inbound value after process() and before the handler runs.
     * A smart wire clears its raw credential here so handlers read undefined, never the token.
     */
    clear?(): void;

    /** Server: write response headers (set-cookie etc.). */
    respond?(response: GGResponse): void;
}
