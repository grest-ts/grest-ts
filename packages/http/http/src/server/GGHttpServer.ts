import http from "http";
import https from "https";
import {HttpMethod, HttpStatusCode} from "@grest-ts/common";
import {GGLocator, GGLocatorKey, GGLocatorScope, GGLocatorServiceType} from "@grest-ts/locator";
import {GG_HTTP_SERVER} from "./GG_HTTP_SERVER";
import {GGLog} from "@grest-ts/logger";
import {GG_DISCOVERY} from "@grest-ts/discovery";
import findMyWay, {HTTPMethod} from "find-my-way";
import type {GGHttpSchema} from "../schema/GGHttpSchema";
import {checkWiresImplemented} from "./checkers/checkWiresImplemented";
import {checkPermissionsAtStart} from "./checkers/checkPermissionsAtStart";
import {checkWireConflicts} from "./checkers/checkWireConflicts";
import "../schema/GGWireContextKey.node.js";
import type {GGContractApiDefinition, GGContractImplementation, GGContractMethod} from "@grest-ts/schema";
import type {GGTransportMiddleware} from "@grest-ts/context";
import {runInFreshContext} from "@grest-ts/trace";
import {GG_HTTP_REQUEST, requestPeer} from "./GG_HTTP_REQUEST";
import {GG_METRICS} from "@grest-ts/metrics";
import {GGHttpMetrics} from "./GGHttpMetrics";
import {listenOnUnixSocket, removeUnixSocket, type GGBoundUnixSocket} from "./listenOnUnixSocket";
// Forward declaration — actual type lives in @grest-ts/websocket to avoid circular dep.
// GGHttpServer only stores the array; callers cast as needed. `contract` is absent for
// byte-stream schemas (they carry no per-message methods).
type AnyWebSocketSchema = {
    name: string;
    path: string;
    contract: {
        connect: {method: GGContractMethod};
        clientToServer?: {methods: Record<string, GGContractMethod>};
        serverToClient?: {methods: Record<string, GGContractMethod>};
    };
    middlewares: readonly GGTransportMiddleware[];
};

/** Contract methods a transport serves over a route of its own, checked at start like a schema's. */
export interface GGContractSurface {
    name: string;
    apiMiddlewares: readonly GGTransportMiddleware[];
    contract: {methods: Record<string, GGContractMethod>};
}

export interface GGCorsConfig {
    /**
     * Allowed cross-origin origins. Either an exact-match list or a predicate.
     * Only a matching Origin is echoed back — an arbitrary origin is never
     * reflected (that would be a credential-leak / CSRF hole with credentials on).
     */
    origins: string[] | ((origin: string) => boolean);
    /**
     * When true, adds Access-Control-Allow-Credentials: true so the browser will
     * send/store cross-origin cookies. Requires an exact-origin echo (never `*`),
     * which this enforces by construction.
     */
    credentials?: boolean;
}

export interface GGHttpServerAdapterConfig {
    key?: GGLocatorKey<GGHttpServer>;
    port?: number;
    /** Interface to bind. Defaults to `0.0.0.0`; pass `127.0.0.1` for a loopback-only listener. */
    host?: string;
    /**
     * Listen on this unix socket path instead of `host`/`port`. A stale socket there is replaced; a live one, a
     * symlink or another file fails `start()`. The socket is removed on stop. Not announced to service discovery:
     * clients dial it with `connectionSettings: {socketPath}`.
     */
    socketPath?: string;
    /** File mode of the `socketPath` socket (e.g. `0o660`), set before anyone can connect. Default: from the umask. */
    socketMode?: number;
    /**
     * Listen on this inherited descriptor, already bound and listening (systemd socket activation passes fd 3),
     * instead of `socketPath` or `host`/`port`. It belongs to whoever passed it: nothing is unlinked or chmodded.
     * Not announced to service discovery, and the server has no `port`.
     */
    socketFd?: number;
    /** Connections past this many open ones are closed as they arrive. Default: unlimited. */
    maxConnections?: number;
    /** false: nothing on this server is announced to service discovery; clients reach it only by its own URL. Default: true. */
    discoverable?: boolean;
    /**
     * Cross-origin policy. Omitted (default) keeps the permissive
     * `Access-Control-Allow-Origin: *` with no credentials — backward compatible.
     * When set, switches to allowlisted mode: only an Origin in `origins` is echoed
     * (never `*`), and `credentials: true` enables cross-origin cookies.
     */
    cors?: GGCorsConfig;
    /**
     * If provided, the server listens over HTTPS using this cert+key. Both
     * must be PEM-encoded strings or Buffers. Leaving undefined keeps the
     * default plain-HTTP listener. Useful for self-signed TLS on internal
     * endpoints where the caller pins the fingerprint; public-facing
     * services should typically still terminate TLS at a real edge (ALB,
     * Caddy, etc.) rather than provide certs here.
     */
    tls?: {
        cert: string | Buffer;
        key: string | Buffer;
    };    /** How long teardown waits for in-flight requests after it stops accepting new ones. Default 3000. */
    drainTimeoutMs?: number;
}

export class GGHttpServer {

    protected _port: number | undefined;
    protected teardownPromise: Promise<void> | undefined;
    protected readonly scope: GGLocatorScope;
    protected readonly runtimeName: string;
    private readonly configuredPort: number;
    private readonly configuredHost: string;
    private readonly configuredSocketPath?: string;
    private readonly socketMode?: number;
    private readonly socketFd?: number;
    private readonly configuredDiscoverable: boolean;
    private boundSocket: GGBoundUnixSocket | undefined;
    private readonly cors?: GGCorsConfig;
    private readonly drainTimeoutMs: number;

    private readonly _onStart: Array<() => void> = [];
    private readonly _onTeardown: Array<() => void> = [];

    /**
     * Mutable during compose(); frozen and exposed as ReadonlyArray once the server starts.
     * Framework-internal — only setupRoutes() (in GGHttpSchema.startServer.ts) should push here.
     */
    private readonly _registeredSchemas: GGHttpSchema<any>[] = [];
    private readonly _implementations = new Map<GGHttpSchema<any>, object>();
    private readonly _registeredWebSocketSchemas: AnyWebSocketSchema[] = [];
    private readonly _contractSurfaces: GGContractSurface[] = [];

    public readonly httpServer: http.Server;
    private readonly _routeOwners = new Map<string, string>();
    private activeRequests = 0;
    private router = findMyWay<findMyWay.HTTPVersion.V1>();

    private static readonly DEFAULT_CORS_HEADERS = ['Content-Type'];
    private readonly _corsHeaders = new Set<string>(GGHttpServer.DEFAULT_CORS_HEADERS);
    private _corsHeadersCache: string = GGHttpServer.DEFAULT_CORS_HEADERS.join(', ');

    private readonly _corsExposeHeaders = new Set<string>();
    private _corsExposeHeadersCache: string = '';

    constructor(config?: GGHttpServerAdapterConfig) {

        this.scope = GGLocator.getScope();
        this.runtimeName = this.scope.serviceName;
        this.configuredPort = config?.port ?? (process.env.PORT ? Number(process.env.PORT) : 0);
        this.configuredHost = config?.host ?? '0.0.0.0';
        const listenTargets = [config?.socketPath, config?.socketFd, config?.port ?? config?.host].filter(target => target !== undefined);
        if (listenTargets.length > 1) {
            throw new Error("GGHttpServer: give only one of socketPath, socketFd or port/host.");
        }
        if (config?.socketMode !== undefined && config.socketPath === undefined) {
            throw new Error("GGHttpServer: socketMode needs a socketPath.");
        }
        this.configuredSocketPath = config?.socketPath;
        this.socketMode = config?.socketMode;
        this.socketFd = config?.socketFd;
        this.configuredDiscoverable = config?.discoverable ?? true;
        this.cors = config?.cors;
        this.drainTimeoutMs = config?.drainTimeoutMs ?? 3000;

        this.scope.setWithLifecycle(config?.key ?? GG_HTTP_SERVER, this, {
            type: GGLocatorServiceType.HTTP,
            // Stop taking requests before the services that handle them are torn down.
            teardownType: GGLocatorServiceType.SERVICE_DISCOVERY - 1,
            start: this.start.bind(this),
            teardown: this.teardown.bind(this)
        });

        const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
            if (this.teardownPromise) {
                res.statusCode = HttpStatusCode.ServerTemporarilyNotAvailable503;
                res.end();
                return;
            }
            this.activeRequests++;
            const startTime = performance.now();
            let labels: RouteStore["labels"] | undefined;
            let result: string | void = undefined;
            try {
                const cors = corsResponseHeaders(req.headers.origin, this.cors, this._corsHeadersCache, this._corsExposeHeadersCache);
                for (const name in cors) res.setHeader(name, cors[name]);
                if (req.method === 'OPTIONS') {
                    res.writeHead(204);
                    res.end();
                } else {
                    const resolved = this.router.find(req.method as HTTPMethod, req.url ?? "")
                    if (resolved) {
                        const route = resolved.store as RouteStore;
                        labels = route.labels;
                        this.scope.ensureEntered();
                        result = await runInFreshContext("REQ", () => {
                            GG_HTTP_REQUEST.set({
                                port: this._port ?? 0,
                                method: req.method ?? "",
                                path: req.url ?? "",
                                pathTemplate: route.path,
                                ...requestPeer(req),
                            });
                            return (resolved.handler as unknown as GGHttpRouteHandler)(req, res);
                        });
                    } else {
                        res.writeHead(404);
                        res.end();
                    }
                }
            } catch (error) {
                GGLog.error(this, error instanceof Error ? error : new Error(String(error)));
                if (!res.headersSent) {
                    res.writeHead(500).end();
                } else if (!res.writableEnded) {
                    result = "500";
                    res.destroy();
                }
            } finally {
                this.activeRequests--;
                if (labels) recordRequest(labels, result ?? String(res.statusCode), startTime);
            }
        };

        this.httpServer = config?.tls
            ? https.createServer({cert: config.tls.cert, key: config.tls.key}, handler)
            : http.createServer(handler);
        if (config?.maxConnections !== undefined) this.httpServer.maxConnections = config.maxConnections;
    }

    /**
     * Register custom header names for CORS Access-Control-Allow-Headers.
     * Called automatically during schema registration based on middleware declarations.
     */
    public registerCorsHeaders(headers: readonly string[]): void {
        let changed = false;
        for (const h of headers) {
            if (!this._corsHeaders.has(h)) {
                this._corsHeaders.add(h);
                changed = true;
            }
        }
        if (changed) {
            this._corsHeadersCache = Array.from(this._corsHeaders).join(', ');
        }
    }

    /**
     * Register custom header names for CORS Access-Control-Expose-Headers.
     * Called automatically during schema registration based on codec and middleware declarations.
     */
    public registerCorsExposeHeaders(headers: readonly string[]): void {
        let changed = false;
        for (const h of headers) {
            if (!this._corsExposeHeaders.has(h)) {
                this._corsExposeHeaders.add(h);
                changed = true;
            }
        }
        if (changed) {
            this._corsExposeHeadersCache = Array.from(this._corsExposeHeaders).join(', ');
        }
    }

    /**
     * Whether a request's `Origin` may use this server, for an endpoint that must refuse other origins (MCP, against
     * DNS rebinding): none sent (not a browser), one of `cors.origins`, or without a cors config the request's own host.
     */
    public allowsOrigin(req: http.IncomingMessage): boolean {
        const origin = req.headers.origin;
        if (origin === undefined) return true;
        return this.cors ? corsAllows(origin, this.cors) : URL.parse(origin)?.host === req.headers.host;
    }

    /**
     * Current port the server is listening to.
     * May be undefined before start() is called.
     */
    get port(): number | undefined {
        return this._port;
    }

    get host(): string {
        return this.configuredHost;
    }

    /** The unix socket path the server listens on instead of a port, if configured. */
    get socketPath(): string | undefined {
        return this.configuredSocketPath;
    }

    /** Whether service discovery can route to this server: false when configured so, and on a `socketPath` or `socketFd`, which have no port. */
    get discoverable(): boolean {
        return this.configuredDiscoverable && this.configuredSocketPath === undefined && this.socketFd === undefined;
    }

    get protocol(): "http" | "https" {
        return this.httpServer instanceof https.Server ? "https" : "http";
    }

    // =========================================================================
    // Common implementation
    // =========================================================================

    /** @internal Called by setupRoutes() during compose(). Do not call directly. */
    public _registerSchema<T extends GGContractApiDefinition>(schema: GGHttpSchema<T>, implementation: GGContractImplementation<T>): void {
        this._registeredSchemas.push(schema);
        this._implementations.set(schema, implementation);
    }

    /**
     * The implementation a registered schema's routes call, for running its methods in-process (a tool catalog, a
     * dispatcher). Undefined for a schema this server doesn't serve.
     */
    public implementationOf<T extends GGContractApiDefinition>(schema: GGHttpSchema<T>): GGContractImplementation<T> | undefined {
        return this._implementations.get(schema) as GGContractImplementation<T> | undefined;
    }

    /**
     * All GGHttpSchema instances registered on this server, in registration order.
     * Available from the moment compose() begins; frozen (no further push allowed) once start() is called.
     */
    get registeredSchemas(): ReadonlyArray<GGHttpSchema<any>> {
        return this._registeredSchemas;
    }

    /** @internal Called by GGHttp.ws()/.wsRaw(). Do not call directly. */
    public _registerWebSocketSchema(schema: AnyWebSocketSchema): void {
        this._registeredWebSocketSchemas.push(schema);
    }

    /** @internal Called by transports that serve contract methods on their own route (@grest-ts/mcp). Do not call directly. */
    public _registerContractSurface(surface: GGContractSurface): void {
        this._contractSurfaces.push(surface);
    }

    /**
     * All GGWebSocketSchema instances registered on this server, in registration order.
     * Populated when a socket schema is registered via GGHttp.ws()/.wsRaw().
     */
    get registeredWebSocketSchemas(): ReadonlyArray<AnyWebSocketSchema> {
        return this._registeredWebSocketSchemas;
    }

    /** The handler runs in a fresh request context with `GG_TRACE` and `GG_HTTP_REQUEST` already set. */
    public registerRoute(method: HttpMethod, path: string, handler: GGHttpRequestCallback, owner?: string): void {
        this._registerRoute(method, path, handler, owner, {api: owner ?? "raw", method: path});
    }

    /** @internal Called by setupRoutes(): a contract route labels its metrics with its api and method, and returns its RPC result type. */
    public _registerRoute(method: HttpMethod, path: string, handler: GGHttpRouteHandler, owner: string | undefined, labels: {api: string, method: string}): void {
        const route = `${method} ${path}`;
        const existing = this._routeOwners.get(route);
        if (existing !== undefined) {
            throw new Error(
                `GGHttpServer: route ${route} is declared by both ${existing} and ${owner ?? "another route"}. ` +
                `Give each route a distinct path (change a pathPrefix or route path).`
            );
        }
        this._routeOwners.set(route, owner ?? path);
        const store: RouteStore = {path, labels: {...labels, path: route}}
        this.router.on(method as HTTPMethod, path, handler as unknown as findMyWay.Handler<findMyWay.HTTPVersion.V1>, store);
    }

    public async start(): Promise<void> {
        Object.freeze(this._registeredSchemas);
        const surfaces = [...this.registeredSchemas, ...this._contractSurfaces];
        checkWireConflicts(surfaces, this.registeredWebSocketSchemas);
        checkWiresImplemented(surfaces, this.registeredWebSocketSchemas);
        checkPermissionsAtStart(surfaces, this.registeredWebSocketSchemas);
        if (this.configuredSocketPath !== undefined) {
            this.boundSocket = await listenOnUnixSocket(this.httpServer, this.configuredSocketPath, this.socketMode);
        } else if (this.socketFd !== undefined) {
            const fd = this.socketFd;
            await new Promise<void>((resolve, reject) => {
                this.httpServer.once('error', reject);
                this.httpServer.listen({fd}, () => {
                    this.httpServer.removeListener('error', reject);
                    resolve();
                });
            });
        } else {
            this._port = await new Promise((resolve, reject) => {
                this.httpServer.once('error', reject);
                this.httpServer.listen(this.configuredPort, this.configuredHost, () => {
                    this.httpServer.removeListener('error', reject);
                    const port = (this.httpServer.address() as any).port;
                    resolve(port);
                });
            });
        }
        this._onStart.forEach(callback => callback());
        const target = this.boundSocket ? {socketPath: this.boundSocket.path}
            : this.socketFd !== undefined ? {socketFd: this.socketFd}
            : {host: this.configuredHost, port: this._port};
        GGLog.info(this, `HTTP server started`, {...target, runtime: this.runtimeName});
    }

    public async teardown(): Promise<void> {
        if (this.teardownPromise) {
            return this.teardownPromise;
        }
        return this.teardownPromise = (async () => {
            await Promise.all(this._onTeardown.map(callback => callback()));
            this.httpServer.close();
            const deadline = performance.now() + this.drainTimeoutMs;
            while (this.activeRequests > 0 && performance.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            if (this.boundSocket) await removeUnixSocket(this.boundSocket);
            GGLog.info(this, `HTTP server stopped`);
        })();
    }

    /**
     * Publishes a raw route's path prefix to service discovery (e.g. the local dev router), as a schema
     * does for its own — a path-routing proxy only forwards prefixes it was told about.
     */
    public announce(path: string, owner: string): void {
        // A route pattern announces its static part: `x/:id` and `x/*` as `/x`.
        const pathPrefix = path.replace(/\/[*:].*$/, "");
        this.onStart(() => {
            if (!this.discoverable) return;
            // Discovery keys routes by api name: one per prefix, or announcements replace each other.
            GG_DISCOVERY.tryGet()?.registerRoutes([{
                runtime: this.scope.serviceName,
                api: announcedApi(owner, pathPrefix),
                pathPrefix,
                protocol: this.protocol,
                host: this.host,
                port: this.port!,
            }]);
        });
    }

    public onStart(callback: () => Promise<void> | void): this {
        this._onStart.push(callback);
        return this;
    }

    public onTeardown(callback: () => Promise<void> | void): this {
        this._onTeardown.push(callback);
        return this;
    }
}

/** The api name service discovery knows an announced prefix by, for a client that discovers it. */
export function announcedApi(owner: string, pathPrefix: string): string {
    return `${owner}:${pathPrefix}`;
}

interface RouteStore {
    path: string
    labels: {api: string, method: string, path: string}
}

export type GGHttpRequestCallback = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;
/** A route handler that returns the `result` label of its request metric; the response status code when it returns nothing. */
type GGHttpRouteHandler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<string | void>;

function recordRequest(labels: RouteStore["labels"], result: string, startTime: number): void {
    if (!GG_METRICS.has()) return;
    GGHttpMetrics.requests.inc(1, {...labels, result});
    GGHttpMetrics.requestDuration.observe(performance.now() - startTime, labels);
}

/**
 * How long a browser may reuse a preflight result. Without it browsers fall back to their
 * own default (~5s in Chrome), so a cross-origin API pays an extra OPTIONS round-trip on
 * practically every call. What this answers with is static per origin, so it is cacheable.
 */
const PREFLIGHT_MAX_AGE_SEC = 600;

// Never the literal "null" origin (sandboxed iframe / file:// / opaque origins): the classic null-origin credential-leak footgun.
function corsAllows(origin: string, cors: GGCorsConfig): boolean {
    return origin !== "null" && (Array.isArray(cors.origins) ? cors.origins.includes(origin) : cors.origins(origin));
}

/**
 * Computes CORS response headers for a request Origin. Pure (no req/res) so it is
 * unit-testable. Default (no config) = permissive `*`, no credentials. With config =
 * allowlisted: only a matching Origin is echoed (never `*`), `credentials` adds
 * Allow-Credentials, and Vary: Origin is always set so caches key on the origin.
 */
export function corsResponseHeaders(
    origin: string | undefined,
    cors: GGCorsConfig | undefined,
    allowHeaders: string,
    exposeHeaders: string
): Record<string, string> {
    if (!origin) return {};
    const headers: Record<string, string> = {};
    if (cors) {
        headers['Vary'] = 'Origin';
        if (!corsAllows(origin, cors)) return headers;
        headers['Access-Control-Allow-Origin'] = origin;
        if (cors.credentials) headers['Access-Control-Allow-Credentials'] = 'true';
    } else {
        headers['Access-Control-Allow-Origin'] = '*';
    }
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
    headers['Access-Control-Allow-Headers'] = allowHeaders;
    headers['Access-Control-Max-Age'] = String(PREFLIGHT_MAX_AGE_SEC);
    if (exposeHeaders) headers['Access-Control-Expose-Headers'] = exposeHeaders;
    return headers;
}
