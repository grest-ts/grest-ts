import {createECDH, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual} from "node:crypto"
import type {IncomingMessage, ServerResponse} from "node:http"
import {decodeJwt} from "jose"
import Provider, {errors as oidcErrors, type ClientMetadata, type Configuration, type InteractionResults, type KoaContextWithOIDC} from "oidc-provider"
import {FORBIDDEN, IsString, NOT_AUTHORIZED, NOT_FOUND} from "@grest-ts/schema"
import {GGLog} from "@grest-ts/logger"
import {GGContextKey} from "@grest-ts/context"
import {GGHttp, type GGHttpServer} from "@grest-ts/http"
import type {GGAccessPayload, GGAccessTokenData, GGAuthAccessToken, TokenVerifier} from "@grest-ts/auth"
import {GGOAuthResourceServer, type GGOAuthProtectedResource} from "./GGOAuthResourceServer"
import {GRANT_BOUND, GRANT_KEY, GRANT_USAGE, toOidcAdapter, type GGOAuthStore} from "./store/GGOAuthStore"
import {GG_OAUTH_SERVICE_CLIENT, GGOAuthServiceApi, SUBJECT_TOKEN_INVALID} from "./GGOAuthServiceApi"
import {GGOAuthExternalSignIn, readCookie, type GGOAuthExternalSignInOptions} from "./GGOAuthExternalSignIn"
import {signState, verifyState} from "./signedState"

export interface GGOAuthFirstPartyClient {
    clientId: string
    name: string
    redirectUris: string[]
    postLogoutRedirectUris?: string[]
    // false: codes buy only an access token — for a client that reads the identity once and keeps nothing.
    refreshTokens?: boolean
}

// One API the server issues tokens for (RFC 8707 resource indicator → its own audience and claims).
// `accessToken`: tokens for this resource ARE this token kind (signer, audience, TTL, claim schema),
// so the wire already verifying it accepts them. Any signer works (HMAC, a private key, KMS): the
// token is signed through it; its public keys join the JWKS. `scopes`: at least one; a request
// granting none is refused. What they permit is up to the app.
export interface GGOAuthResource<C extends object> extends GGOAuthProtectedResource<C> {
    accessToken: GGAuthAccessToken<C>
    // Re-run at every issuance (code exchange and each refresh), like GGAuthRefreshToken's resolve:
    // permission changes apply on refresh. undefined = subject gone → invalid_grant.
    claims: (subject: string, client: GGOAuthTokenClient) => Promise<C | undefined>
    // Who may get tokens for it. "any" (default): every client that signs a user in. "firstParty": only
    // pre-registered first-party clients. "service": only service clients, by GGOAuthServiceApi.token
    // (the subject is the client id); service clients get no other resource. A function: only the
    // first-party clients it accepts, read on every request (a client's default resource is the first it accepts).
    clients?: "any" | "firstParty" | "service" | ((clientId: string) => boolean)
    // Issuable by GGOAuthServiceApi.exchange: a service client trades a valid `from` token for one for
    // this resource, for the same subject. `params` are the extra request parameters `claims` reads.
    exchange?: {
        // The token kind the subject presents (usually another resource's accessToken).
        from: GGAuthAccessToken<any, TokenVerifier>
        params?: string[]
        claims: (subject: string, params: Record<string, string | undefined>) => Promise<C | undefined>
    }
}

export type GGOAuthResources = [GGOAuthResource<any>, ...GGOAuthResource<any>[]]

// What the app stores on a grant at consent (e.g. which org the connection acts in).
export type GGOAuthGrantData = Record<string, string>

// Who a token is issued to, and the grant it is issued under (none for a service client).
export interface GGOAuthTokenClient {
    clientId: string
    name: string
    grant?: {grantId: string, data: GGOAuthGrantData}
}

// A user's grant to a client for one resource URL. Authorizing the same resource again reuses it; a client
// added at two URLs (e.g. /mcp/work and /mcp/home) holds two.
export interface GGOAuthGrant {
    grantId: string
    accountId: string
    clientId: string
    data: GGOAuthGrantData
    // ms since epoch: when the grant, and every row bound to it, ends.
    expiresAt: number
}

export interface GGOAuthServiceClientRegistration {
    clientId: string
    secret: () => string
}

export interface GGOAuthInteractionClient {
    clientId: string
    name: string
    // Pre-registered by the app (its own UI). Third-party clients must be shown a consent screen.
    firstParty: boolean
    // Hosts the authorization code is sent to — show these on the consent screen.
    redirectHosts: string[]
    // Every redirect is a loopback address: any local process could be posing as this client.
    loopbackOnly: boolean
}

export interface GGOAuthInteraction {
    uid: string
    // "login": sign the user in (no login session, prompt=login or max_age).
    // "consent": the signed-in user approves a third-party client.
    prompt: "login" | "consent"
    // The login session's account, if there is one.
    accountId?: string
    client: GGOAuthInteractionClient
    scopes: string[]
    // The resource (API) the client asks for access to.
    resource: string
    // The user's grant to the client for this resource, while prompt is "consent": consenting keeps its data.
    grant?: {grantId: string, data: GGOAuthGrantData}
    // The authorization request's `extraParams`.
    params: Record<string, string>
}

// One request to the app's sign-in pages, under /oauth/interaction/:uid. Only reaches the app from the browser
// that started the flow (it holds the interaction cookie); a POST also came from the page's own origin.
export interface GGOAuthInteractionRequest {
    req: IncomingMessage
    res: ServerResponse
    interaction: GGOAuthInteraction
    // The path below /oauth/interaction/:uid ("" for the page itself).
    action: string
    method: "GET" | "POST"
    // The POST's form fields (application/x-www-form-urlencoded).
    form: Record<string, string>
    // Answer with a page, or send the browser on (303). Both send the headers sign-in pages need.
    html: (status: number, body: string) => void
    redirect: (url: string) => void
    // Each ends the request with a redirect back into the flow.
    login: (result: {accountId: string, amr?: string[]}) => Promise<void>
    // Grants what the client asked for, on the user's grant to it for this resource URL. A new grant keeps `data`
    // for its lifetime; an existing one keeps what it has. Only while prompt is "consent".
    consent: (data?: GGOAuthGrantData) => Promise<void>
    deny: () => Promise<void>
}

export interface GGOAuthServerOptions {
    // Public origin of the authorization server, no path (e.g. https://auth.example.com).
    issuer: () => string
    store: GGOAuthStore
    // Derives the cookie-signing key and the ES256 key of ID tokens. Rotating it signs everyone out
    // of the authorization server; issued access/refresh tokens are unaffected.
    secret: () => string
    // The first is the default for first-party clients; others default to the first one they may use.
    // A function is read once, on first use (config isn't readable at compose time).
    resources: GGOAuthResources | (() => GGOAuthResources)
    // The app's login and consent pages: it signs the user in (its own login session is the server's)
    // and finishes through the request's login/consent/deny.
    interactionPage: (request: GGOAuthInteractionRequest) => Promise<void>
    // HTML for the server's own error pages (an expired sign-in, an invalid request); plain text without.
    errorPage?: (message: string) => string
    // Authorization request parameters passed through to interactionPage (e.g. a sign-in method to start).
    extraParams?: string[]
    // Name of the login session cookie. Default: "__Host-session" on an https issuer.
    sessionCookie?: () => string
    // Pre-registered app clients: no consent screen, silent re-auth while the login session lives.
    // Read once, on first use (config isn't readable at compose time).
    firstPartyClients?: () => GGOAuthFirstPartyClient[]
    // Read once, on first use, like firstPartyClients.
    serviceClients?: () => GGOAuthServiceClientRegistration[]
    // Let any client self-register (RFC 7591).
    dynamicRegistration?: boolean
    // Accept clients identified by a metadata document URL (CIMD, what MCP clients prefer), fetched
    // only from https URLs on the default port under one of these prefixes (end each with "/"),
    // e.g. a vendor's hosted client documents: "https://claude.ai/oauth/".
    clientIdMetadataDocument?: {allowedUrlPrefixes: () => string[]}
    // Absolute refresh lifetime: rotation never extends it (OAuth for browser apps, RFC 10017).
    refreshTtlSec?: number
    sessionTtlSec?: number
    // The app's own store models whose rows carry a `grantId`: revoking the grant removes them too. Write them with
    // the grant's remaining lifetime (`grant().expiresAt`) to end with it.
    grantBound?: string[]
    // Trust X-Forwarded-Proto (behind a TLS-terminating load balancer). X-Forwarded-Host is never
    // trusted: clients can send it through a load balancer that doesn't set it.
    proxy?: boolean
}

const BASE = "/oauth"
const AUTHORIZATION_PATH = `${BASE}/authorize`
const TOKEN_PATH = `${BASE}/token`
const REVOCATION_PATH = `${BASE}/revoke`
const BROWSER_TOKEN_PATH = `${BASE}/browser/token`
const BROWSER_LOGOUT_PATH = `${BASE}/browser/logout`
// Each browser endpoint is the provider's own endpoint with the refresh token kept in a cookie.
const BROWSER_TARGETS: Record<string, string> = {[BROWSER_TOKEN_PATH]: TOKEN_PATH, [BROWSER_LOGOUT_PATH]: REVOCATION_PATH}
// Only the resources' access-token keys: what a resource server should trust. /oauth/jwks also lists
// the ID-token key, derived from `secret`, so trusting it would let that secret mint access tokens.
export const ACCESS_TOKEN_JWKS_PATH = `${BASE}/access-token-jwks`
const OIDC_SCOPES = ["openid", "offline_access"]
const INTERACTION_PATH = /^\/oauth\/interaction\/([\w-]+)(?:\/([\w-]+))?$/
const MAX_FORM_BYTES = 16 * 1024
// no-referrer would make browsers post `Origin: null`, which the interaction pages refuse.
const PAGE_HEADERS = {"content-type": "text/html; charset=utf-8", "referrer-policy": "same-origin", "cache-control": "no-store"}
const TICKET = "GGOAuthTicket"
const BINDING_TTL_SEC = 600
const BINDING_UID = /^[\w-]{1,64}$/
// Claims resolved during a refresh before the presented token was consumed (see rotateRefreshToken).
const prefetchedClaims = new WeakMap<object, {resource: string, claims: object}>()
// Comparing fixed-length HMAC digests keeps timingSafeEqual from leaking the secret's length.
const COMPARE_KEY = randomBytes(32)

const SERVICE_CLIENT = new GGContextKey<string>("ggOAuthServiceClient", IsString)
const SERVICE_CLIENT_HANDLER = GG_OAUTH_SERVICE_CLIENT.define((authenticate: (authorization: string | undefined) => string) => ({
    process: async () => {
        SERVICE_CLIENT.set(authenticate(GG_OAUTH_SERVICE_CLIENT.get()))
    },
}))

// binding: SHA-256 of the starting browser's binding cookie value (see bindBrowser).
type Ticket = {uid: string, result: InteractionResults, binding?: string}
type Grant = InstanceType<Provider["Grant"]> & {appData?: GGOAuthGrantData}

// OAuth 2.1 authorization server on a GGHttpServer. Protocol (PKCE, DCR, CIMD, resource indicators,
// RFC 9207 iss, refresh rotation + reuse revocation, revocation, discovery) is panva oidc-provider;
// this class owns the grest-ts seams: mounting, storage, token claims and the login/consent handoff.
export class GGOAuthServer {

    private _provider: Provider | undefined
    private _callback: ReturnType<Provider["callback"]> | undefined
    private _firstParty: Map<string, GGOAuthFirstPartyClient> | undefined
    private readonly grantBound: ReadonlySet<string>
    private _service: Map<string, GGOAuthServiceClientRegistration> | undefined
    private _resources: GGOAuthResources | undefined
    private readonly options: GGOAuthServerOptions
    private readonly resourceServer: GGOAuthResourceServer<GGOAuthResource<any>>

    constructor(options: GGOAuthServerOptions) {
        this.options = options
        this.grantBound = new Set([...GRANT_BOUND, ...options.grantBound ?? []])
        if (Array.isArray(options.resources)) this._resources = withOwnAudiences(options.resources)
        this.resourceServer = new GGOAuthResourceServer({authorizationServer: options.issuer, resources: () => this.resources})
    }

    private get resources(): GGOAuthResources {
        const resources = this.options.resources
        this._resources ??= withOwnAudiences(typeof resources === "function" ? resources() : resources)
        return this._resources
    }

    private get firstParty(): Map<string, GGOAuthFirstPartyClient> {
        this._firstParty ??= new Map((this.options.firstPartyClients?.() ?? []).map(c => [c.clientId, c]))
        return this._firstParty
    }

    private get service(): Map<string, GGOAuthServiceClientRegistration> {
        this._service ??= new Map((this.options.serviceClients?.() ?? []).map(c => [c.clientId, c]))
        return this._service
    }

    // Where a client of this server sends the browser and redeems codes, on `origin` (default: the issuer).
    public endpoints(origin = this.options.issuer()): {authorization: string, token: string} {
        return {authorization: `${origin}${AUTHORIZATION_PATH}`, token: `${origin}${TOKEN_PATH}`}
    }

    public mount(server: GGHttpServer): void {
        const handle = async (req: IncomingMessage, res: ServerResponse) => {
            delete req.headers["x-forwarded-host"]
            const path = new URL(req.url ?? "/", "http://x").pathname
            if (path === ACCESS_TOKEN_JWKS_PATH && req.method === "GET") {
                res.writeHead(200, {"content-type": "application/jwk-set+json"})
                res.end(JSON.stringify({keys: await this.resourceJwks()}))
                return
            }
            const interaction = path.match(INTERACTION_PATH)
            if (interaction && (req.method === "GET" || req.method === "POST")) {
                res.setHeader("cache-control", "no-store")
                res.setHeader("x-frame-options", "DENY")
                res.setHeader("content-security-policy", "frame-ancestors 'none'")
                const [, uid, action = ""] = interaction
                if (action === "complete" && req.method === "GET") return this.finishInteraction(req, res, uid)
                return this.interactionPage(req, res, uid, action)
            }
            this._callback ??= this.provider().callback()
            await this._callback(req, res)
        }
        for (const method of ["GET", "POST"] as const) server.registerRoute(method, `${BASE}/*`, handle, "GGOAuthServer")
        server.registerRoute("GET", "/.well-known/openid-configuration", handle, "GGOAuthServer")
        server.registerRoute("GET", "/.well-known/oauth-authorization-server", handle, "GGOAuthServer")
        this.resourceServer.mount(server)
        SERVICE_CLIENT_HANDLER.create(this.authenticateServiceClient)
        new GGHttp(server).http(GGOAuthServiceApi, {token: this.serviceToken, exchange: this.exchange})

        server.announce(`${BASE}/`, "GGOAuthServer")
        server.announce("/.well-known/openid-configuration", "GGOAuthServer")
        server.announce("/.well-known/oauth-authorization-server", "GGOAuthServer")
    }

    // A resource the server issues for, served in this process (see GGOAuthResourceServer.protect).
    public protect<C extends object>(
        server: GGHttpServer,
        resource: GGOAuthResource<C>,
        path: string,
        handle: (req: IncomingMessage, res: ServerResponse, token: GGAccessPayload<C>) => Promise<void>,
    ): void {
        this.resourceServer.protect(server, resource, path, handle)
    }

    // Signs `accountId` in to the flow from outside it (e.g. a callback on another host): the browser that
    // started the flow must follow the returned URL.
    public loginTicketUrl = async (uid: string, accountId: string, amr?: string[]): Promise<string> =>
        this.loginTicket(uid, accountId, amr)

    // The flow's sign-in page, on the origin it started on: where a sign-in that failed on another host returns
    // to, with `error` (the app's own code) as ?error=.
    public interactionUrl = async (uid: string, error?: string): Promise<string> =>
        `${this.origin()}${BASE}/interaction/${(await this.findInteraction(uid)).uid}${error ? `?error=${encodeURIComponent(error)}` : ""}`

    // A sign-in that completes on an upstream whose callback is on another host (see GGOAuthExternalSignIn).
    // Its state cookie is signed with a key derived from `secret`.
    public externalSignIn = <D = undefined>(options: GGOAuthExternalSignInOptions): GGOAuthExternalSignIn<D> =>
        new GGOAuthExternalSignIn<D>({
            loginTicketUrl: (uid, accountId, amr, binding) => this.loginTicket(uid, accountId, amr, binding),
            interactionUrl: this.interactionUrl,
            bindBrowser: uid => this.bindBrowser(uid),
        }, () => hkdf(this.options.secret(), "@grest-ts/oauth external sign-in"), options)

    public listGrants = async (subject: string): Promise<Array<{grantId: string, clientId: string, clientName: string, firstParty: boolean, data: GGOAuthGrantData, createdAt: number, lastUsedAt?: number}>> => {
        const p = this.provider()
        const grants: (Grant | undefined)[] = await Promise.all((await this.options.store.listGrantIds(subject)).map(id => p.Grant.find(id)))
        return await Promise.all(grants
            .filter(g => g?.clientId && g.accountId === subject)
            .map(async g => {
                const [client, usage] = await Promise.all([
                    // A client metadata document may be unreachable; the grant must still be listed (and revocable).
                    p.Client.find(g!.clientId!).catch(() => undefined),
                    this.options.store.find(GRANT_USAGE, g!.jti),
                ])
                return {
                    grantId: g!.jti,
                    clientId: g!.clientId!,
                    clientName: this.nameOf(g!.clientId!, client),
                    firstParty: this.firstParty.has(g!.clientId!),
                    data: g!.appData ?? {},
                    createdAt: (g!.iat ?? 0) * 1000,
                    lastUsedAt: usage?.lastUsedAt as number | undefined,
                }
            }))
    }

    // undefined for an unknown client, or a metadata document that isn't allowed or can't be read.
    public clientName = async (clientId: string): Promise<string | undefined> => {
        const client = await this.provider().Client.find(clientId).catch(() => undefined)
        return client && this.nameOf(clientId, client)
    }

    // A third party's name is its own claim, shown to people: without control and format characters (a bidi
    // override would reorder the text around it).
    private nameOf(clientId: string, client: {clientName?: unknown} | undefined): string {
        return this.firstParty.get(clientId)?.name
            ?? (String(client?.clientName ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "").trim() || clientId)
    }

    // undefined once the grant is revoked or expired. One store read: never the client (a metadata document fetch).
    public grant = async (subject: string, grantId: string): Promise<GGOAuthGrant | undefined> => {
        const grant: Grant | undefined = await this.provider().Grant.find(grantId)
        if (grant?.accountId !== subject) return undefined
        return {grantId, accountId: subject, clientId: grant.clientId!, data: grant.appData ?? {}, expiresAt: grant.exp! * 1000}
    }

    // Kills the grant's refresh tokens and codes now; already-issued access tokens live out their TTL.
    public revokeGrant = async (subject: string, grantId: string): Promise<void> => {
        const grant = await this.provider().Grant.find(grantId)
        if (!grant || grant.accountId !== subject) throw new NOT_FOUND()
        await this.options.store.revokeByGrantId(grantId, this.grantBound)
        // A grant row isn't grant-bound, so revokeByGrantId leaves it.
        await this.options.store.destroy("Grant", grantId)
    }

    // "Log out everywhere": every grant and login session of the subject.
    public revokeAll = async (subject: string): Promise<void> => {
        const store = this.options.store
        await Promise.all([
            store.destroySessions(subject),
            store.listGrantIds(subject).then(ids => Promise.all(ids.map(id => Promise.all([store.revokeByGrantId(id, this.grantBound), store.destroy("Grant", id)])))),
        ])
    }

    private async interactionPage(req: IncomingMessage, res: ServerResponse, uid: string, action: string): Promise<void> {
        const p = this.provider()
        const found = await p.interactionDetails(req, res).catch((err: unknown) => {
            if (err instanceof oidcErrors.SessionNotFound) return undefined
            throw err
        })
        if (found?.uid !== uid) return this.fail(res, 400, "This sign-in request has expired or was started in another browser. Start again from the app.")
        const method = req.method as "GET" | "POST"
        let form: Record<string, string> = {}
        if (method === "POST") {
            // The SameSite interaction cookie already keeps other sites out; this catches what it can't (a same-site page).
            // A browser's own same-origin flag also admits a flow served on another origin of the issuer (e.g. localhost).
            const site = req.headers["sec-fetch-site"]
            if (site ? site !== "same-origin" : req.headers.origin !== this.origin()) return this.fail(res, 403, "Request refused")
            const body = await readForm(req)
            if (!body) return this.fail(res, 403, "Request refused")
            form = body
        }
        const finish = (result: InteractionResults) => p.interactionFinished(req, res, result, {mergeWithLastSubmission: false})
        const accountId = found.session?.accountId
        const clientId = String(found.params.client_id)
        const indicator = this.requestedIndicator(found.params, clientId)
        const existing = found.prompt.name === "consent" && accountId ? await this.connectionGrant(accountId, clientId, indicator) : undefined
        await this.options.interactionPage({
            req, res, action, method, form,
            html: (status, body) => {
                res.writeHead(status, PAGE_HEADERS)
                res.end(body)
            },
            redirect: (url) => {
                res.writeHead(303, {...PAGE_HEADERS, location: url})
                res.end()
            },
            interaction: await this.describeInteraction(found, existing),
            login: ({accountId, amr}) => finish({login: {accountId, amr}}),
            consent: async (data = {}) => {
                if (found.prompt.name !== "consent" || !accountId) return this.fail(res, 400, "Sign in first")
                const grant = existing ?? await this.newConnectionGrant(accountId, clientId, indicator, data)
                this.grantRequested(grant, found.params)
                await p.interactionFinished(req, res, {consent: {grantId: await grant.save()}}, {mergeWithLastSubmission: true})
            },
            deny: () => finish({error: "access_denied", error_description: "The user denied the request"}),
        })
    }

    private async describeInteraction(interaction: InstanceType<Provider["Interaction"]>, grant: Grant | undefined): Promise<GGOAuthInteraction> {
        const clientId = String(interaction.params.client_id)
        const client = await this.provider().Client.find(clientId)
        if (!client) throw new NOT_FOUND({debugMessage: "Unknown OAuth client"})
        const hosts = [...new Set((client.redirectUris ?? []).map(u => new URL(u).host))]
        const extra = this.options.extraParams ?? []
        return {
            uid: interaction.uid,
            prompt: interaction.prompt.name === "consent" ? "consent" : "login",
            accountId: interaction.session?.accountId,
            client: {
                clientId,
                name: this.nameOf(clientId, client),
                firstParty: this.firstParty.has(clientId),
                redirectHosts: hosts,
                loopbackOnly: hosts.length > 0 && hosts.every(h => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h)),
            },
            scopes: requestedScopes(interaction.params),
            resource: this.requestedIndicator(interaction.params, clientId),
            ...grant && {grant: {grantId: grant.jti, data: grant.appData ?? {}}},
            params: Object.fromEntries(extra.filter(k => typeof interaction.params[k] === "string").map(k => [k, String(interaction.params[k])])),
        }
    }

    private origin(): string {
        return new URL(this.options.issuer()).origin
    }

    private fail(res: ServerResponse, status: number, message: string): void {
        const html = this.options.errorPage?.(message)
        res.writeHead(status, {"content-type": html ? "text/html; charset=utf-8" : "text/plain"})
        res.end(html ?? message)
    }

    private async findInteraction(uid: string): Promise<InstanceType<Provider["Interaction"]>> {
        const interaction = await this.provider().Interaction.find(uid)
        if (!interaction) throw new NOT_FOUND({debugMessage: "Unknown or expired OAuth interaction"})
        return interaction
    }

    // The result is applied only when the browser that started the flow (it holds the interaction
    // cookie) follows the redirect: a user approving someone else's flow can't hand them a code.
    // With `binding` (an external sign-in's) the browser must also present the binding cookie its start set.
    private async loginTicket(uid: string, accountId: string, amr: string[] | undefined, binding?: string): Promise<string> {
        return this.ticket(await this.findInteraction(uid), {login: {accountId, amr, ts: Math.floor(Date.now() / 1000)}}, binding)
    }

    private async ticket(interaction: InstanceType<Provider["Interaction"]>, result: InteractionResults, binding?: string): Promise<string> {
        const uid = interaction.uid
        const id = randomBytes(24).toString("base64url")
        await this.options.store.upsert(TICKET, id, {uid, result, binding} satisfies Ticket, 120)
        return `${this.origin()}${BASE}/interaction/${uid}/complete?ticket=${id}`
    }

    private async finishInteraction(req: IncomingMessage, res: ServerResponse, uid: string): Promise<void> {
        const id = new URL(req.url ?? "/", "http://x").searchParams.get("ticket") ?? ""
        const ticket = id ? await this.takeTicket(id) : undefined
        if (!ticket || ticket.uid !== uid) return this.fail(res, 400, "Invalid or expired sign-in link")
        if (ticket.binding !== undefined) {
            const bound = verifyState<{uid: string, binding: string}>(this.bindingKey(), readCookie(req, this.bindingCookieName(uid)) ?? "")
            // Left in place on a refusal: a ticket someone else got this browser to open mustn't end its own sign-in.
            if (bound?.uid !== uid || !equalSecrets(sha256(bound.binding), ticket.binding)) {
                return this.fail(res, 400, "This sign-in was started in another browser")
            }
            res.setHeader("set-cookie", this.bindingCookie(uid, "", 0))
        }
        try {
            await this.provider().interactionFinished(req, res, ticket.result, {mergeWithLastSubmission: false})
        } catch (err) {
            if (!(err instanceof oidcErrors.SessionNotFound)) throw err
            this.fail(res, 400, "This sign-in was started in another browser")
        }
    }

    // An external sign-in's start: a cookie naming the browser it started in, so its login ticket can't be completed
    // in a browser it was handed to. Host-only: the start must be served on the issuer's host. One per uid: tabs don't clash.
    private bindBrowser(uid: string): {binding: string, setCookie: string} {
        if (!BINDING_UID.test(uid)) throw new NOT_FOUND({debugMessage: "Unknown OAuth interaction"})
        const binding = randomBytes(24).toString("base64url")
        const value = signState(this.bindingKey(), {uid, binding}, BINDING_TTL_SEC * 1000)
        return {binding: sha256(binding), setCookie: this.bindingCookie(uid, value, BINDING_TTL_SEC)}
    }

    // SameSite=Lax: /complete is reached by redirects that start on the upstream's site.
    private bindingCookie(uid: string, value: string, maxAgeSec: number): string {
        return `${this.bindingCookieName(uid)}=${value}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Lax`
    }

    // Plain http (local dev) can't keep a __Host- cookie.
    private bindingCookieName(uid: string): string {
        return `${new URL(this.options.issuer()).protocol === "https:" ? "__Host-" : ""}gg_signin_bind_${uid}`
    }

    private bindingKey(): Buffer {
        return hkdf(this.options.secret(), "@grest-ts/oauth sign-in binding")
    }

    // consume is the store's atomic once-only mark: of two concurrent redemptions only one gets past it.
    private async takeTicket(id: string): Promise<Ticket | undefined> {
        const store = this.options.store
        try {
            await store.consume(TICKET, id)
        } catch (err) {
            if (err instanceof oidcErrors.InvalidGrant) return undefined
            throw err
        }
        const ticket = await store.find(TICKET, id) as Ticket | undefined
        await store.destroy(TICKET, id)
        return ticket
    }

    private grantRequested(grant: InstanceType<Provider["Grant"]>, params: Record<string, unknown>): void {
        const requested = requestedScopes(params)
        const oidc = requested.filter(s => OIDC_SCOPES.includes(s))
        if (oidc.length) grant.addOIDCScope(oidc.join(" "))
        const indicator = this.requestedIndicator(params, String(grant.clientId))
        const resourceScopes = requested.filter(s => this.resourceServer.resourceAt(indicator)!.scopes.includes(s))
        if (resourceScopes.length) grant.addResourceScope(indicator, resourceScopes.join(" "))
    }

    private requestedIndicator(params: Record<string, unknown>, clientId: string): string {
        const indicator = typeof params.resource === "string" ? params.resource : undefined
        return indicator && this.resourceServer.resourceAt(indicator) ? indicator : this.defaultResource(clientId).resource()
    }

    // The user's grant to a third-party client for this resource URL, by its GrantKey row: what a re-authorization reuses.
    private async connectionGrant(accountId: string, clientId: string, indicator: string): Promise<Grant | undefined> {
        const key = grantKey(accountId, clientId, indicator)
        const pointer = await this.options.store.find(GRANT_KEY, key)
        const grant: Grant | undefined = pointer && await this.provider().Grant.find(String(pointer.grantId))
        // Left by a revocation that failed half-way (oidc-provider removes the grant and its rows concurrently). By grantId,
        // so a concurrent consent's fresh row survives.
        if (pointer && !grant) await this.options.store.revokeByGrantId(String(pointer.grantId), new Set([GRANT_KEY]))
        return grant
    }

    // Of two concurrent first consents, the one that loses the GrantKey row drops its grant and joins the winner's.
    private async newConnectionGrant(accountId: string, clientId: string, indicator: string, data: GGOAuthGrantData): Promise<Grant> {
        const grant: Grant = new (this.provider().Grant)({accountId, clientId})
        grant.appData = data
        await grant.save()
        if (await this.options.store.insert(GRANT_KEY, grantKey(accountId, clientId, indicator), {grantId: grant.jti}, grant.remainingTTL)) return grant
        await grant.destroy()
        const winner = await this.connectionGrant(accountId, clientId, indicator)
        if (!winner) throw new Error("GGOAuthServer: a concurrent consent's grant is gone")
        return winner
    }

    private exactResource(indicator: string | undefined): GGOAuthResource<any> | undefined {
        return this.resources.find(r => r.resource() === indicator)
    }

    // The token endpoint has loaded the code's or refresh token's grant.
    private clientOf(ctx: KoaContextWithOIDC): GGOAuthTokenClient {
        const client = ctx.oidc.client!
        const grant: Grant = ctx.oidc.entities.Grant!
        const name = this.nameOf(client.clientId, client)
        return {clientId: client.clientId, name, grant: {grantId: grant.jti, data: grant.appData ?? {}}}
    }

    private usableResource(indicator: string, clientId: string): GGOAuthResource<any> {
        const resource = this.resourceServer.resourceAt(indicator)
        if (!resource) throw new oidcErrors.InvalidTarget()
        if (!this.mayUse(resource, clientId)) throw new oidcErrors.InvalidTarget("resource not available to this client")
        return resource
    }

    private defaultResource(clientId: string): GGOAuthResource<any> {
        return this.resources.find(r => this.mayUse(r, clientId)) ?? this.resources[0]
    }

    private mayUse(resource: GGOAuthResource<any>, clientId: string): boolean {
        const clients = resource.clients ?? "any"
        if (typeof clients === "function") return this.firstParty.has(clientId) && clients(clientId)
        return clients === "any" || (clients === "firstParty" && this.firstParty.has(clientId))
    }

    // oidc-provider can only sign with key material it holds, and the resource's signer may hold none
    // (KMS). It signs with a per-process placeholder key; the claims are re-signed here before the token
    // leaves. A placeholder-signed token that escaped any other way verifies nowhere.
    private async resign(token: string): Promise<string> {
        const claims = decodeJwt(token)
        const resource = this.resourceServer.resourceAt(String(claims["aud"]))
        if (!resource) throw new Error("GGOAuthServer: issued an access token for an unknown audience")
        // The token kind's audience (what its wire verifies) and the exact resource URL it was issued for.
        return resource.accessToken.signer.sign({...claims, aud: [resource.accessToken.audience, claims["aud"]]})
    }

    private authenticateServiceClient = (authorization: string | undefined): string => {
        const [scheme, encoded] = (authorization ?? "").split(" ")
        const [id, secret] = Buffer.from(encoded ?? "", "base64").toString().split(":").map(safeDecode)
        const client = scheme?.toLowerCase() === "basic" && id ? this.service.get(id) : undefined
        const expected = client?.secret()
        if (!client || !expected || !equalSecrets(secret ?? "", expected)) throw new NOT_AUTHORIZED({debugMessage: "Unknown service client or wrong secret"})
        return client.clientId
    }

    private serviceToken = async ({resource}: {resource: string}): Promise<GGAccessTokenData> => {
        const clientId = SERVICE_CLIENT.get()!
        const target = this.exactResource(resource)
        if (target?.clients !== "service") throw new FORBIDDEN({debugMessage: "Resource is not available to service clients"})
        const claims = await target.claims(clientId, {clientId, name: clientId})
        if (!claims) throw new FORBIDDEN({debugMessage: "No token for this client"})
        return await target.accessToken.issue(clientId, claims)
    }

    // Same subject, no actor: the service asks on the subject's behalf with the subject's own token.
    private exchange = async ({subjectToken, resource, params}: {subjectToken: string, resource: string, params: Record<string, string>}): Promise<GGAccessTokenData> => {
        const target = this.exactResource(resource)
        if (!target?.exchange) throw new FORBIDDEN({debugMessage: "Resource is not issuable by exchange"})
        const subject = await target.exchange.from.verify(subjectToken).catch((err: unknown) => {
            if (err instanceof NOT_AUTHORIZED) return undefined
            throw err
        })
        if (!subject) throw new SUBJECT_TOKEN_INVALID()
        const declared = Object.fromEntries((target.exchange.params ?? []).map(name => [name, params[name]]))
        const claims = await target.exchange.claims(subject.sub, declared)
        if (!claims) throw new FORBIDDEN({debugMessage: "No token for this subject"})
        return await target.accessToken.issue(subject.sub, claims, {authTime: subject.auth_time})
    }

    private ttlOf(indicator: string | undefined): number {
        const resource = this.resourceServer.resourceAt(indicator)
        return resource ? Math.floor(resource.accessToken.accessTtlMs / 1000) : 600
    }

    private async resourceJwks(): Promise<object[]> {
        const all = (await Promise.all(this.resources.map(r => r.accessToken.signer.publicJwks?.() ?? []))).flat()
        return [...new Map(all.map(k => [k.kid ?? JSON.stringify(k), k])).values()]
    }

    private provider(): Provider {
        if (this._provider) return this._provider
        const o = this.options
        const refreshTtlSec = o.refreshTtlSec ?? 30 * 24 * 3600
        const firstParty = this.firstParty
        const placeholderKey = randomBytes(32)

        const config: Configuration = {
            adapter: toOidcAdapter(o.store, this.grantBound),
            jwks: {keys: [deriveEs256Jwk(o.secret())]},
            cookies: {
                keys: [hkdf(o.secret(), "@grest-ts/oauth cookies").toString("base64url")],
                names: {session: o.sessionCookie?.() ?? (new URL(o.issuer()).protocol === "https:" ? "__Host-session" : "_session")},
            },
            clients: [...firstParty.values()].map(c => ({
                client_id: c.clientId,
                client_name: c.name,
                redirect_uris: c.redirectUris,
                post_logout_redirect_uris: c.postLogoutRedirectUris ?? [],
                token_endpoint_auth_method: "none",
                grant_types: c.refreshTokens === false ? ["authorization_code"] : ["authorization_code", "refresh_token"],
                response_types: ["code"],
                application_type: "web",
            }) satisfies ClientMetadata),
            clientDefaults: {
                grant_types: ["authorization_code", "refresh_token"],
                response_types: ["code"],
                token_endpoint_auth_method: "none",
                id_token_signed_response_alg: "ES256",
                // Undeclared = native: CLI clients (e.g. Claude Code's metadata document) redirect to a
                // loopback address on a per-run port, which oidc-provider only port-matches for native.
                application_type: "native",
            },
            routes: {
                authorization: AUTHORIZATION_PATH, token: TOKEN_PATH, registration: `${BASE}/register`,
                jwks: `${BASE}/jwks`, revocation: REVOCATION_PATH, end_session: `${BASE}/logout`, userinfo: `${BASE}/userinfo`,
                introspection: `${BASE}/introspect`, pushed_authorization_request: `${BASE}/par`, code_verification: `${BASE}/device`,
                device_authorization: `${BASE}/device/auth`, backchannel_authentication: `${BASE}/backchannel`, challenge: `${BASE}/challenge`,
            },
            interactions: {url: (_ctx, interaction) => `${BASE}/interaction/${interaction.uid}`},
            extraParams: o.extraParams ?? [],
            scopes: OIDC_SCOPES,
            responseTypes: ["code"],
            pkce: {required: () => true},
            // A client's metadata names no further URL this server fetches: with public clients only, `jwks_uri` is
            // never read, and `sector_identifier_uri` isn't checked (subjects are public, nothing uses it).
            clientAuthMethods: ["none"],
            sectorIdentifierUriValidate: () => false,
            fetch: fetchAsPublicClient,
            features: {
                devInteractions: {enabled: false},
                revocation: {enabled: true},
                registration: {enabled: !!o.dynamicRegistration},
                ...(o.clientIdMetadataDocument ? {clientIdMetadataDocument: {
                    enabled: true,
                    ack: "draft-02",
                    allowFetch: async (_ctx: unknown, clientId: string) => isAllowedDocumentUrl(clientId, o.clientIdMetadataDocument!.allowedUrlPrefixes()),
                }} : {}),
                rpInitiatedLogout: {
                    enabled: true,
                    // Skip the provider's "do you want to sign out?" page. `logout=yes` is that page's
                    // button value: without it only the requesting client is signed out, not the session.
                    logoutSource: async (ctx, form) => {
                        if (!form.includes("</form>")) throw new Error("GGOAuthServer: oidc-provider's logout form changed; can't confirm logout")
                        // Any page can link here; only a first-party client's own page (its redirect origin as
                        // Referer) skips the confirmation click.
                        const client = ctx.oidc.client && firstParty.get(ctx.oidc.client.clientId)
                        const referer = URL.parse(ctx.get("referer"))?.origin
                        if (client && referer && isClientOrigin(client, referer)) {
                            const confirmed = form.replace("</form>", `<input type="hidden" name="logout" value="yes"/></form>`)
                            ctx.body = `<!DOCTYPE html><html><body>${confirmed}<script>document.forms[0].submit()</script></body></html>`
                            return
                        }
                        ctx.body = `<!DOCTYPE html><html><body>${form.replace("</form>", `<button name="logout" value="yes">Sign out</button></form>`)}</body></html>`
                    },
                    // The provider's default page @imports Google Fonts.
                    postLogoutSuccessSource: async (ctx) => {
                        ctx.body = `<!DOCTYPE html><html><body><p>You are signed out.</p></body></html>`
                    },
                },
                resourceIndicators: {
                    enabled: true,
                    defaultResource: (_ctx, client) => this.defaultResource(client.clientId).resource(),
                    useGrantedResource: () => true,
                    getResourceServerInfo: (ctx, indicator, client) => {
                        const resource = this.usableResource(indicator, client.clientId)
                        return {
                            scope: resource.scopes.join(" "),
                            audience: indicator,
                            accessTokenTTL: Math.floor(resource.accessToken.accessTtlMs / 1000),
                            accessTokenFormat: "jwt",
                            // Placeholder: the token endpoint re-signs every access token with the resource's own signer.
                            jwt: {sign: {alg: "HS256", key: placeholderKey}},
                        }
                    },
                },
            },
            // First-party clients never see a consent screen: an existing login session is enough. A third-party
            // client gets the user's grant to it for the requested resource, whichever session made it.
            loadExistingGrant: async (ctx) => {
                const client = ctx.oidc.client!
                const session = ctx.oidc.session!
                const consented = ctx.oidc.result?.consent?.grantId
                if (consented) return ctx.oidc.provider.Grant.find(consented)
                if (!session.accountId) return undefined
                if (!firstParty.has(client.clientId)) return this.connectionGrant(session.accountId, client.clientId, this.requestedIndicator(ctx.oidc.params as Record<string, unknown>, client.clientId))
                // The session's grant may be gone (oidc-provider revokes it on a replayed refresh token or code) or lack
                // what this request asks for: either way a first-party client gets it granted, never a consent prompt.
                const existing = session.grantIdFor(client.clientId)
                const found = existing ? await ctx.oidc.provider.Grant.find(existing) : undefined
                const grant = found ?? new ctx.oidc.provider.Grant({accountId: session.accountId, clientId: client.clientId})
                const granted = () => JSON.stringify([grant.openid, grant.resources])
                const before = found && granted()
                this.grantRequested(grant, ctx.oidc.params as Record<string, unknown>)
                if (granted() !== before) await grant.save()
                session.ensureClientContainer(client.clientId)
                session.grantIdFor(client.clientId, grant.jti)
                return grant
            },
            // MCP clients don't reliably request offline_access; every code-flow client gets a refresh token.
            issueRefreshToken: async (_ctx, client) => client.grantTypeAllowed("refresh_token"),
            // Only first-party sign-ins end with the login session: signing out of the app must not
            // disconnect the other apps the user connected (revoked explicitly instead).
            expiresWithSession: async (ctx) => firstParty.has(ctx.oidc.client!.clientId),
            // Runs before the presented refresh token is consumed. Resolve the claims here, so a failure
            // (store/IdP down) leaves it redeemable — after consumption, the client's retry is reuse and
            // revokes the grant.
            rotateRefreshToken: async (ctx) => {
                const rt = ctx.oidc.entities.RefreshToken!
                const clientId = String(rt.clientId)
                // Which resource the new access token will be for, as oidc-provider resolves it (the
                // request's resource first, then the granted one), validated now rather than after consume.
                const granted = [rt.resource ?? []].flat() as string[]
                const requested = ctx.oidc.params?.resource
                if (typeof requested === "string" && !granted.includes(requested)) throw new oidcErrors.InvalidTarget()
                const indicator = typeof requested === "string" ? requested : granted.length === 1 ? granted[0] : undefined
                const resource = indicator ? this.usableResource(indicator, clientId) : this.defaultResource(clientId)
                const claims = await resource.claims(String(rt.accountId), this.clientOf(ctx))
                if (!claims) throw new oidcErrors.InvalidGrant("subject is no longer valid")
                prefetchedClaims.set(ctx, {resource: resource.resource(), claims})
                return true
            },
            extraTokenClaims: async (_ctx: KoaContextWithOIDC, token) => {
                if (token.kind !== "AccessToken") return undefined
                const at = token as InstanceType<Provider["AccessToken"]>
                const resource = this.resourceServer.resourceAt(at.resourceServer?.identifier())
                if (!resource) return undefined
                const prefetched = prefetchedClaims.get(_ctx)
                const claims = prefetched?.resource === resource.resource() ? prefetched.claims : await resource.claims(String(at.accountId), this.clientOf(_ctx))
                if (!claims) throw new oidcErrors.InvalidGrant("subject is no longer valid")
                // On refresh, the sign-in time the refresh token copied from its code: a refresh never makes a token fresh.
                const authTime = (_ctx.oidc.entities.AuthorizationCode ?? _ctx.oidc.entities.RefreshToken)?.authTime
                return {data: resource.accessToken.encodeClaims(claims), auth_time: authTime}
            },
            findAccount: async (_ctx, sub) => ({accountId: sub, claims: async () => ({sub})}),
            ttl: {
                AccessToken: (_ctx, token) => this.ttlOf(token.resourceServer?.identifier()),
                AuthorizationCode: 60,
                Interaction: 30 * 60,
                Session: o.sessionTtlSec ?? 30 * 24 * 3600,
                Grant: 365 * 24 * 3600,
                RefreshToken: (ctx, token) => {
                    const rotated = ctx?.oidc.entities.RotatedRefreshToken
                    return rotated && !token.isSenderConstrained() ? rotated.remainingTTL : refreshTtlSec
                },
            },
            renderError: async (ctx, out) => {
                const message = `${out.error}: ${out.error_description ?? ""}`
                const html = o.errorPage?.(message)
                ctx.type = html ? "html" : "text/plain"
                ctx.body = html ?? message
            },
        }
        const provider = new Provider(o.issuer(), config)
        // The app's data rides in the grant's own row: written with it in one put, revoked with it.
        const inPayload: unknown = provider.Grant.IN_PAYLOAD
        if (!Array.isArray(inPayload) || !inPayload.includes("accountId")) throw new Error("GGOAuthServer: oidc-provider's Grant model changed; can't keep grant data on it")
        Object.defineProperty(provider.Grant, "IN_PAYLOAD", {value: [...inPayload, "appData"]})
        provider.proxy = !!o.proxy
        provider.use(async (ctx, next) => {
            const target = ctx.method === "POST" ? BROWSER_TARGETS[ctx.path] : undefined
            if (!target) return next()
            // Before any refusal: a page has to be able to read why. Nothing here reads the cookie for an origin
            // other than the client's own.
            const origin = ctx.get("origin")
            if (origin && origin !== "null") {
                ctx.set("access-control-allow-origin", origin)
                ctx.set("access-control-allow-credentials", "true")
                ctx.vary("Origin")
            }
            ctx.set("cache-control", "no-store")
            const form = await readForm(ctx.req)
            if (!form) return void (ctx.status = 400)
            const client = firstParty.get(form.client_id ?? "")
            const site = ctx.get("sec-fetch-site")
            // Only the client's exact origin (not SameSite alone: a sibling subdomain is same-site and its requests
            // carry the cookie), and not from another site. Anything else gets the plain endpoint, token in the body:
            // a third-party SPA, or an app on another site than this server, which can't keep a SameSite cookie.
            const keepsCookie = !!client && client.refreshTokens !== false && isClientOrigin(client, origin) && (!site || site === "same-origin" || site === "same-site")
            // Plain http (local dev) can't keep a __Host- cookie.
            const name = `${ctx.secure ? "__Host-" : ""}gg_refresh_${Buffer.from(client?.clientId ?? "").toString("base64url")}`
            const setCookie = (value: string | null, maxAgeSec?: number) =>
                ctx.cookies.set(name, value, {httpOnly: true, secure: ctx.secure, sameSite: "strict", path: "/", maxAge: maxAgeSec && maxAgeSec * 1000, overwrite: true, signed: false})
            const cookie = keepsCookie ? ctx.cookies.get(name, {signed: false}) : undefined
            // A token the page still holds (from before the server kept it) is taken once: its rotation moves into the cookie.
            const fromCookie = keepsCookie && target === TOKEN_PATH && form.grant_type === "refresh_token" && !form.refresh_token
            if (keepsCookie && target === TOKEN_PATH && form.grant_type === "refresh_token") {
                form.refresh_token ||= cookie ?? ""
                if (!form.refresh_token) {
                    ctx.status = 400
                    ctx.body = {error: "invalid_grant", error_description: "no refresh token"}
                    return
                }
            }
            if (keepsCookie && target === REVOCATION_PATH) {
                if (!cookie) {
                    setCookie(null)
                    ctx.body = ""
                    return
                }
                form.token = cookie
            }
            // oidc-provider reads a pre-parsed body when the stream is already consumed.
            ;(ctx.req as IncomingMessage & {body?: unknown}).body = form
            ctx.path = target
            await next()
            if (!keepsCookie) return
            const body = ctx.body as {refresh_token?: unknown, error?: unknown} | undefined
            if (ctx.status === 200 && typeof body?.refresh_token === "string") {
                setCookie(body.refresh_token, ctx.oidc.entities.RotatedRefreshToken?.remainingTTL ?? refreshTtlSec)
                delete body.refresh_token
            } else if (target === REVOCATION_PATH || (body?.error === "invalid_grant" && fromCookie)) {
                setCookie(null)
            }
        })
        // Resource scopes aren't OIDC scopes, so the provider leaves them out of its metadata.
        provider.use(async (ctx, next) => {
            await next()
            if (ctx.oidc?.route === "discovery") {
                const meta = ctx.body as {scopes_supported: string[], token_endpoint: string, gg_browser_token_endpoint?: string, gg_browser_logout_endpoint?: string}
                meta.scopes_supported = [...OIDC_SCOPES, ...new Set(this.resources.flatMap(r => r.scopes))]
                meta.gg_browser_token_endpoint = new URL(BROWSER_TOKEN_PATH, meta.token_endpoint).href
                meta.gg_browser_logout_endpoint = new URL(BROWSER_LOGOUT_PATH, meta.token_endpoint).href
            }
            // A new body: oidc-provider reuses its own between requests.
            if (ctx.oidc?.route === "jwks") ctx.body = {keys: [...(ctx.body as {keys: object[]}).keys, ...await this.resourceJwks()]}
            const body = ctx.body as {access_token?: unknown} | undefined
            if (ctx.oidc?.route === "token" && typeof body?.access_token === "string") body.access_token = await this.resign(body.access_token)
        })
        provider.use(async (ctx, next) => {
            await next()
            if (ctx.oidc?.route !== "token" || ctx.status !== 200) return
            const grant = ctx.oidc.entities.Grant
            if (!grant) return
            // The tokens are already issued (a refresh token already rotated): failing now would strand the client.
            await o.store.upsert(GRANT_USAGE, grant.jti, {grantId: grant.jti, lastUsedAt: Date.now()}, Math.max(1, grant.remainingTTL))
                .catch(error => GGLog.error(this, "Recording grant usage failed", {error}))
        })
        this._provider = provider
        return provider
    }
}

// Resources sharing a signer are told apart only by audience: a token for one must never verify as
// another's (e.g. an app's MCP token as the first-party API token).
function withOwnAudiences(resources: GGOAuthResources): GGOAuthResources {
    const audiences = resources.map(r => r.accessToken.audience)
    if (new Set(audiences).size !== audiences.length) {
        throw new Error("GGOAuthServer: every resource's accessToken needs its own audience")
    }
    return resources
}

// "null" is every opaque origin (a custom-scheme redirect's, a sandboxed frame's), never one client's.
function isClientOrigin(client: GGOAuthFirstPartyClient, origin: string): boolean {
    return origin !== "" && origin !== "null" && client.redirectUris.some(u => new URL(u).origin === origin)
}

const DOCUMENT_LIMIT = 5 * 1024

// A metadata document may prefer a key and still list `none` as supported (ChatGPT's does): that client connects as
// a public one, so its document is read as one. The provider's `fetch` is its only hook before validating a document;
// with public clients only it fetches nothing else, and a feature that fetches more must not go through this cap.
async function fetchAsPublicClient(url: string | URL | Request, options?: RequestInit): Promise<Response> {
    const response = await fetch(url, options)
    if (response.status !== 200 || !response.body) return response
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length
        if (size > DOCUMENT_LIMIT) throw new Error("response too large")
        chunks.push(chunk)
    }
    const text = Buffer.concat(chunks).toString()
    const headers = new Headers(response.headers)
    headers.delete("content-length")
    headers.delete("content-encoding")
    return new Response(asPublicClient(text, url instanceof Request ? url.url : String(url)), {status: 200, headers})
}

export function asPublicClient(text: string, url: string): string {
    let document: unknown
    try {
        document = JSON.parse(text)
    } catch {
        return text
    }
    if (typeof document !== "object" || document === null) return text
    const {token_endpoint_auth_method: method, token_endpoint_auth_methods_supported: supported, ...rest} = document as Record<string, unknown>
    if (rest.client_id !== url || method !== "private_key_jwt") return text
    if (!Array.isArray(supported) || !supported.includes("none")) return text
    delete rest.jwks_uri
    delete rest.jwks
    delete rest.token_endpoint_auth_signing_alg
    return JSON.stringify({...rest, token_endpoint_auth_method: "none"})
}

function isAllowedDocumentUrl(clientId: string, prefixes: string[]): boolean {
    const url = URL.parse(clientId)
    if (!url || url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false
    return prefixes.some(prefix => (url.origin + url.pathname).startsWith(prefix))
}

// Keyed by the URL's href, as resourceAt matches it: `https://h` and `https://h/` are one resource, so one grant.
function grantKey(accountId: string, clientId: string, indicator: string): string {
    return createHash("sha256").update(JSON.stringify([accountId, clientId, new URL(indicator).href])).digest("base64url")
}

function requestedScopes(params: Record<string, unknown>): string[] {
    return String(params.scope ?? "").split(" ").filter(Boolean)
}

function safeDecode(value: string): string | undefined {
    try {
        return decodeURIComponent(value)
    } catch {
        return undefined
    }
}

function equalSecrets(a: string, b: string): boolean {
    return timingSafeEqual(createHmac("sha256", COMPARE_KEY).update(a).digest(), createHmac("sha256", COMPARE_KEY).update(b).digest())
}

function sha256(value: string): string {
    return createHash("sha256").update(value).digest("base64url")
}

function hkdf(secret: string, info: string): Buffer {
    return Buffer.from(hkdfSync("sha256", secret, "", info, 32))
}

// Deterministic, so every instance publishes the same key without distributing a key file.
export function deriveEs256Jwk(secret: string) {
    const d = hkdf(secret, "@grest-ts/oauth es256")
    const ecdh = createECDH("prime256v1")
    ecdh.setPrivateKey(d)
    const point = ecdh.getPublicKey()
    const x = point.subarray(1, 33).toString("base64url")
    const y = point.subarray(33).toString("base64url")
    const kid = createHash("sha256").update(x + y).digest("base64url").slice(0, 16)
    return {kty: "EC", crv: "P-256", d: d.toString("base64url"), x, y, alg: "ES256", use: "sig", kid}
}

async function readForm(req: IncomingMessage): Promise<Record<string, string> | undefined> {
    if (!(req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) return undefined
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length
        if (size > MAX_FORM_BYTES) return undefined
        chunks.push(chunk)
    }
    return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()))
}
