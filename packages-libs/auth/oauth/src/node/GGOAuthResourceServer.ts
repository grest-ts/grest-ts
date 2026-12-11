import type {IncomingMessage, ServerResponse} from "node:http"
import {GG_HTTP_REQUEST, type GGHttpServer} from "@grest-ts/http"
import {SERVER_ERROR} from "@grest-ts/schema"
import type {GGAccessPayload, GGAuthAccessToken, TokenVerifier} from "@grest-ts/auth"
import {RESOURCE_METADATA, resourceMetadataUrl} from "../shared/resourceMetadata"

// An API that accepts the authorization server's tokens. It verifies them and holds no AS state.
export interface GGOAuthProtectedResource<C extends object> {
    // Absolute URL identifying the API; for an MCP server, its URL exactly as users enter it.
    resource: () => string
    // Verifies this resource's tokens (audience, issuer, signature).
    accessToken: GGAuthAccessToken<C, TokenVerifier>
    scopes: [string, ...string[]]
    // Every plain URL under `resource` is a resource of its own too (e.g. /mcp/<label>, so a client can add it
    // more than once), with tokens only for exactly that URL. Set it alike wherever the resource is defined.
    subPaths?: boolean
}

export interface GGOAuthResourceServerOptions<R extends GGOAuthProtectedResource<any> = GGOAuthProtectedResource<any>> {
    // The authorization server clients are sent to (its issuer URL).
    authorizationServer: () => string
    // A function is read on every use.
    resources: R[] | (() => R[])
}

// The resource-server half of OAuth: RFC 9728 metadata for each resource, and `protect` for routes
// that must answer an invalid token with the discovery challenge. Runs with or without the
// authorization server in the same process.
export class GGOAuthResourceServer<R extends GGOAuthProtectedResource<any> = GGOAuthProtectedResource<any>> {

    private readonly options: GGOAuthResourceServerOptions<R>

    constructor(options: GGOAuthResourceServerOptions<R>) {
        this.options = options
    }

    public mount(server: GGHttpServer): void {
        server.registerRoute("GET", RESOURCE_METADATA, this.resourceMetadata, "GGOAuthResourceServer")
        server.registerRoute("GET", `${RESOURCE_METADATA}/*`, this.resourceMetadata, "GGOAuthResourceServer")
        server.announce(RESOURCE_METADATA, "GGOAuthResourceServer")
    }

    // Serves `path` (with `subPaths`, the URLs under it too), each taking only tokens issued for exactly its URL; any
    // other request gets 401 + `WWW-Authenticate: Bearer resource_metadata=…`, the discovery MCP clients run first.
    public protect<C extends object>(
        server: GGHttpServer,
        resource: GGOAuthProtectedResource<C>,
        path: string,
        handle: (req: IncomingMessage, res: ServerResponse, token: GGAccessPayload<C>) => Promise<void>,
    ): void {
        const guarded = async (req: IncomingMessage, res: ServerResponse) => {
            const path = new URL(req.url ?? "/", "http://x").pathname
            const auth = req.headers.authorization
            const bearer = auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7) : undefined
            let token: GGAccessPayload<C> | undefined
            try {
                token = await this.verify(resource, path, bearer)
            } catch (err) {
                // The keys can't be fetched: an invalid_token answer would send the client to sign in again.
                if (err instanceof SERVER_ERROR) {
                    res.writeHead(503)
                    res.end()
                    return
                }
            }
            if (!token) {
                res.writeHead(401, {"www-authenticate": this.challenge(resource)(auth !== undefined)})
                res.end()
                return
            }
            await handle(req, res, token)
        }
        const paths = resource.subPaths ? [path, `${path.replace(/\/$/, "")}/*`] : [path]
        for (const method of ["GET", "POST", "DELETE"] as const) for (const p of paths) server.registerRoute(method, p, guarded, "GGOAuthResourceServer")
        server.announce(path, "GGOAuthResourceServer")
    }

    // `bearer` when it is a token of `resource` issued for exactly `path` (its query left out) on the resource's origin, else undefined. For a
    // route that checks tokens itself (a wire), as `protect` does; a SERVER_ERROR means the keys can't be fetched.
    public async verify<C extends object>(resource: GGOAuthProtectedResource<C>, path: string, bearer: string | undefined): Promise<GGAccessPayload<C> | undefined> {
        if (!bearer) return undefined
        const url = urlAt(resource, path)
        let token: GGAccessPayload<C>
        try {
            token = await resource.accessToken.verify(bearer)
        } catch (err) {
            if (err instanceof SERVER_ERROR) throw err
            return undefined
        }
        return token.aud.some(aud => URL.parse(aud)?.href === url) ? token : undefined
    }

    // A wire handler's `challenge`: the `WWW-Authenticate` of a 401 at the request's path, the discovery MCP clients run
    // first, `invalid_token` when one was sent.
    public challenge(resource: GGOAuthProtectedResource<any>): (sent: boolean) => string {
        return sent => {
            const url = urlAt(resource, new URL(GG_HTTP_REQUEST.assert().path, "http://x").pathname)
            return `Bearer resource_metadata="${resourceMetadataUrl(url)}", scope="${resource.scopes.join(" ")}"${sent ? `, error="invalid_token"` : ""}`
        }
    }

    // What `url` is a resource of: a resource's own URL, or a plain URL (no query, fragment, `//`, `.` or `..`) under
    // one with `subPaths`. The innermost one answers.
    public resourceAt(url: string | undefined): R | undefined {
        if (url === undefined) return undefined
        const href = URL.parse(url)?.href
        const resources = this.resources()
        return resources.find(r => new URL(r.resource()).href === href) ?? (isPlainUrl(url)
            ? resources.filter(r => r.subPaths && `${url}/`.startsWith(`${r.resource().replace(/\/$/, "")}/`)).sort((a, b) => b.resource().length - a.resource().length)[0]
            : undefined)
    }

    private resources(): R[] {
        const resources = this.options.resources
        return typeof resources === "function" ? resources() : resources
    }

    // Served by the URL's path on any host: the resource whose own origin gives a URL it answers for.
    private resourceMetadata = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        const path = new URL(req.url ?? "/", "http://x").pathname.slice(RESOURCE_METADATA.length)
        for (const r of this.resources()) {
            const url = new URL(r.resource()).origin + path
            const resource = this.resourceAt(url)
            if (!resource) continue
            res.writeHead(200, {"content-type": "application/json"})
            res.end(JSON.stringify({
                resource: new URL(resource.resource()).href === new URL(url).href ? resource.resource() : url,
                authorization_servers: [this.options.authorizationServer()],
                scopes_supported: resource.scopes,
                bearer_methods_supported: ["header"],
            }))
            return
        }
        res.writeHead(404)
        res.end()
    }
}

function urlAt(resource: GGOAuthProtectedResource<any>, path: string): string {
    const url = new URL(path, resource.resource())
    return url.origin + url.pathname
}

function isPlainUrl(url: string): boolean {
    const parsed = URL.parse(url)
    return !!parsed && !/[?#]/.test(url) && !parsed.pathname.includes("//") && (url === parsed.origin || url === parsed.origin + parsed.pathname)
}
