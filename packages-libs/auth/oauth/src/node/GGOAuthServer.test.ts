import {createHash, generateKeyPairSync, randomBytes, sign as cryptoSign} from "node:crypto"
import {decodeJwt, importJWK, SignJWT} from "jose"
import {createServer} from "node:net"
import {request} from "node:http"
import {GGRuntime} from "@grest-ts/runtime"
import {GG_HTTP_REQUEST, GGHttpServer} from "@grest-ts/http"
import {GG_TRACE} from "@grest-ts/trace"
import {FORBIDDEN, IsArray, IsObject, IsString, NOT_AUTHORIZED, NOT_FOUND} from "@grest-ts/schema"
import {GGAuthAccessToken, HmacSigner, JwksVerifier, JwsSigningStrategy, type JwsSigner} from "@grest-ts/auth"
import {ACCESS_TOKEN_JWKS_PATH, asPublicClient, deriveEs256Jwk, GGOAuthServer, type GGOAuthInteraction, type GGOAuthResource, type GGOAuthTokenClient} from "./GGOAuthServer"
import type {GGDynamoDb} from "@grest-ts/db-dynamodb"
import {InMemoryOAuthStore} from "./store/InMemoryOAuthStore"
import {DynamoOAuthStore} from "./store/DynamoOAuthStore"
import {GGOAuthResourceServer} from "./GGOAuthResourceServer"
import {GGOAuthServiceClient} from "./GGOAuthServiceClient"
import {SUBJECT_TOKEN_INVALID} from "./GGOAuthServiceApi"
import type {GGOAuthExternalSignIn} from "./GGOAuthExternalSignIn"
import {GGOAuthHeadlessBrowser, type GGOAuthHeadlessStep, type GGOAuthPageAnswer} from "./GGOAuthHeadlessBrowser"

const IsClaims = IsObject({permissions: IsArray(IsString)})
type Claims = typeof IsClaims.infer

const port = await freePort()
const ISSUER = `http://localhost:${port}`
const tlsPort = await freePort()
const TLS_ISSUER = `https://localhost:${tlsPort}`
const API = `${ISSUER}/api`
const SESSION_COOKIE = "app_session"
const FIRST_PARTY_REDIRECT = "https://app.example/callback"
const IDENTITY_REDIRECT = "https://auth.example/access/callback"
const THIRD_PARTY_REDIRECT = "https://claude.ai/api/mcp/auth_callback"
// A second first-party UI with an API of its own, which only it may get tokens for.
const REPORTS = `${ISSUER}/reports`
const REPORTS_REDIRECT = "https://reports.example/callback"
const reportsToken = new GGAuthAccessToken({signer: new HmacSigner("reports-token-secret"), claimSchema: IsClaims, audience: "app-reports"})

// The app's existing first-party user token: OAuth must issue exactly this kind.
const userToken = new GGAuthAccessToken({signer: new HmacSigner("app-token-secret"), claimSchema: IsClaims, audience: "app-user"})
const userPermissions = new Map<string, string[] | undefined>([["alice", ["read", "write"]]])
// Set to make the next claims lookup fail as if the store/IdP were down.
let failClaimsOnce = false
// How often the server read its resources, and how often it had by the end of compose.
let resourcesRead = 0
let resourcesReadAtCompose = -1


// Like a KMS key: it signs, but its private key never leaves it.
function sealedSigner(kid: string): JwsSigner {
    const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: "P-256"})
    return {
        alg: "ES256",
        kid: async () => kid,
        sign: async (input) => cryptoSign("sha256", input, {key: privateKey, dsaEncoding: "ieee-p1363"}),
        publicJwk: async () => ({...publicKey.export({format: "jwk"}), alg: "ES256", use: "sig", kid}),
    }
}

// A second resource, as for an MCP server: its own audience, tokens that grant no permissions, and an
// asymmetric signer the authorization server can't read the key of.
const MCP = `${ISSUER}/mcp`
// Whom the MCP resource's claims were last resolved for.
let mcpClient: GGOAuthTokenClient | undefined
const mcpToken = new GGAuthAccessToken({signer: new JwsSigningStrategy(sealedSigner("sealed-1")), claimSchema: IsClaims, audience: "app-mcp", issuer: () => ISSUER})
const mcp: GGOAuthResource<Claims> = {
    resource: () => MCP,
    accessToken: mcpToken,
    scopes: ["mcp"],
    subPaths: true,
    claims: async (sub, client) => {
        mcpClient = client
        return userPermissions.get(sub) ? {permissions: []} : undefined
    },
}
// The app's backend: a service client with its own resource, and the one that trades a user token
// for an org-scoped token (token exchange).
const INTERNAL = `${ISSUER}/internal`
// A resource served by another process's resource server (as an MCP hub beside the auth service): both define it alike.
const hubPort = await freePort()
const HUB = `http://localhost:${hubPort}/hub`
const hubDefinition = () => ({
    resource: () => HUB,
    accessToken: new GGAuthAccessToken({signer: new HmacSigner("hub-secret"), claimSchema: IsClaims, audience: "app-hub"}),
    scopes: ["hub"] as [string],
    subPaths: true,
})
const internalToken = new GGAuthAccessToken({signer: new HmacSigner("internal-secret"), claimSchema: IsClaims, audience: "app-internal"})
const ORG = `${ISSUER}/org`
const orgToken = new GGAuthAccessToken({signer: new JwsSigningStrategy(sealedSigner("sealed-org")), claimSchema: IsClaims, audience: "app-org"})
const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`

// What a client asks for: the first-party app its API, anyone else the MCP resource.
const target = (clientId: string) => clientId === "app" || clientId === "identity" ? {resource: API, scope: "api"}
    : clientId === "reports" ? {resource: REPORTS, scope: "reports"} : {resource: MCP, scope: "mcp"}
const APP = {clientId: "app", redirectUri: FIRST_PARTY_REDIRECT, ...target("app")}

let oauth!: GGOAuthServer
// A sign-in on an upstream (as an OIDC IdP or GitHub) whose callback is this server's /ext/callback.
let external!: GGOAuthExternalSignIn<{nonce: string}>
const UPSTREAM = "https://upstream.example"
// Every bearer value the tests saw: tokens, codes, approval tickets and the login session cookie.
const bearers = new Set<string>()

// DynamoDB as DynamoOAuthStore uses it: key lookups, the GSIs it queries, its model filters and its put and delete conditions.
function fakeDynamo() {
    const rows = new Map<string, Record<string, unknown>>()
    const query = async (_table: string, index: string, _condition: string, {":model": model, ...values}: Record<string, unknown>) => {
        const models = Object.entries(values).filter(([k]) => /^:m\d+$/.test(k)).map(([, v]) => v)
        return [...rows.values()].filter(r => r[index.replace("-index", "")] === Object.values(values)[0]
            && (!model || r.model === model) && (models.length === 0 || models.includes(r.model)))
    }
    const db = {
        get: async (_table: string, key: {pk: string}) => {
            const row = rows.get(key.pk)
            if (fake.slowReads) await new Promise(r => setTimeout(r, 20))
            return row
        },
        put: async (_table: string, item: {pk: string}) => { rows.set(item.pk, item) },
        putConditional: async (_table: string, item: {pk: string}, condition: string, values?: {":now": number}) => {
            const row = rows.get(item.pk)
            if (condition.startsWith("attribute_not_exists(pk) OR")) {
                if (row && (row.expiresAtSec as number) > values![":now"]) return false
                rows.set(item.pk, item)
                return true
            }
            if (!row || row.consumedAt !== undefined) return false
            rows.set(item.pk, item)
            return true
        },
        delete: async (_table: string, key: {pk: string}) => { rows.delete(key.pk) },
        deleteConditional: async (_table: string, key: {pk: string}, _condition: "grantId = :g", values: {":g": string}) => {
            if (rows.get(key.pk)?.grantId !== values[":g"]) return false
            rows.delete(key.pk)
            return true
        },
        query,
        queryPage: async (...args: Parameters<typeof query>) => ({items: await query(...args), cursor: undefined}),
    }
    const fake = {db: db as unknown as GGDynamoDb, rows, slowReads: false}
    return fake
}
const dynamo = fakeDynamo()
const store = new DynamoOAuthStore(dynamo.db, "oauth")

class OAuthTestRuntime extends GGRuntime {
    public static readonly NAME = "oauth-test"

    protected compose(): void {
        const server = new GGHttpServer({port})
        oauth = new GGOAuthServer({
            issuer: () => ISSUER,
            store,
            secret: () => "oauth-test-secret",
            // Read from config: a function, as config isn't readable at compose time.
            resources: () => (resourcesRead++, [{
                resource: () => REPORTS,
                accessToken: reportsToken,
                scopes: ["reports"],
                clients: (clientId) => clientId === "reports",
                claims: async () => ({permissions: ["reports"]}),
            }, {
                resource: () => API,
                accessToken: userToken,
                scopes: ["api"],
                clients: "firstParty",
                claims: async (sub) => {
                    if (failClaimsOnce) {
                        failClaimsOnce = false
                        throw new Error("store unavailable")
                    }
                    const permissions = userPermissions.get(sub)
                    return permissions ? {permissions} : undefined
                },
            }, mcp, {
                resource: () => INTERNAL,
                accessToken: internalToken,
                scopes: ["internal"],
                clients: "service",
                claims: async (clientId) => clientId === "backend" ? {permissions: ["internal"]} : undefined,
            }, {
                resource: () => ORG,
                accessToken: orgToken,
                scopes: ["org"],
                clients: "firstParty",
                claims: async () => undefined,
                exchange: {
                    from: userToken,
                    params: ["org_id"],
                    claims: async (sub, params) => params.org_id === "o1" && userPermissions.get(sub) ? {permissions: ["org:" + sub]} : undefined,
                },
            }, {...hubDefinition(), claims: async () => ({permissions: []})}]),
            serviceClients: () => [{clientId: "backend", secret: () => "backend-secret"}],
            // The app's sign-in pages, reduced to what a test drives: the page as JSON, and a "login" that trusts the posted subject.
            interactionPage: async ({res, method, action, form, interaction, login, consent, deny, html, redirect}) => {
                if (action === "html") return html(200, "<p>page</p>")
                if (action === "redirect") return redirect("https://elsewhere.example/")
                if (action === "peer") return html(200, JSON.stringify({userAgent: GG_HTTP_REQUEST.get()?.userAgent, traced: GG_TRACE.has()}))
                if (method === "GET") {
                    res.writeHead(200, {"content-type": "application/json"})
                    res.end(JSON.stringify({interaction}))
                    return
                }
                if (action === "login") return login({accountId: form.sub})
                if (action === "consent") return consent(form.org ? {org: form.org} : undefined)
                if (action === "deny") return deny()
                res.writeHead(404)
                res.end()
            },
            errorPage: (message) => `<p>${message}</p>`,
            extraParams: ["start_with"],
            sessionCookie: () => SESSION_COOKIE,
            firstPartyClients: () => [
                {clientId: "app", name: "The App", redirectUris: [FIRST_PARTY_REDIRECT], postLogoutRedirectUris: ["https://app.example/"]},
                {clientId: "identity", name: "The App", redirectUris: [IDENTITY_REDIRECT], refreshTokens: false},
                {clientId: "reports", name: "Reports", redirectUris: [REPORTS_REDIRECT]},
            ],
            dynamicRegistration: true,
            grantBound: ["AppNote"],
            clientIdMetadataDocument: {allowedUrlPrefixes: () => ["https://clients.example/oauth/"]},
            proxy: true,
        })
        oauth.mount(server)
        resourcesReadAtCompose = resourcesRead
        external = oauth.externalSignIn({callbackPath: "/ext/callback", fallbackUrl: () => `${ISSUER}/fallback`})
        server.registerRoute("GET", "/ext/start", async (req, res) => {
            const uid = new URL(req.url!, ISSUER).searchParams.get("uid")!
            external.send(res, await external.start(uid, async (state) => ({url: `${UPSTREAM}/authorize?state=${state}`, data: {nonce: "n1"}})))
        })
        server.registerRoute("GET", "/ext/callback", async (req, res) => {
            const redirect = await external.callback(req, async ({params, data}) => {
                if (params.get("error")) return {error: "cancelled"}
                if (data.nonce !== "n1") return {error: "lost data"}
                return {accountId: params.get("code")!, amr: ["ext"]}
            })
            if (redirect) return external.send(res, redirect)
            // A shared callback URL's other use (e.g. linking an account).
            res.writeHead(200)
            res.end("not a sign-in")
        })
        oauth.protect(server, mcp, "/mcp", async (_req, res, token) => {
            res.writeHead(200, {"content-type": "application/json"})
            res.end(JSON.stringify({hello: token.sub}))
        })
        const unreachableKeys = {
            resource: () => `${ISSUER}/mcp-down`,
            accessToken: new GGAuthAccessToken({signer: new JwksVerifier({jwks: () => "http://127.0.0.1:1/jwks"}), claimSchema: IsClaims, audience: "app-mcp", issuer: () => ISSUER}),
            scopes: ["mcp"] as [string],
        }
        new GGOAuthResourceServer({authorizationServer: () => ISSUER, resources: [unreachableKeys]}).protect(server, unreachableKeys, "/mcp-down", async (_req, res) => {
            res.writeHead(200)
            res.end()
        })
    }
}

const rootPort = await freePort()
const ROOT = `http://localhost:${rootPort}`
const rootSigner = new HmacSigner("root-secret")

class RootTestRuntime extends GGRuntime {
    public static readonly NAME = "oauth-root-test"

    protected compose(): void {
        const server = new GGHttpServer({port: rootPort})
        const root = {resource: () => ROOT, accessToken: new GGAuthAccessToken({signer: rootSigner, claimSchema: IsClaims, audience: "app-root"}), scopes: ["root"] as [string], subPaths: true}
        new GGOAuthResourceServer({authorizationServer: () => ISSUER, resources: [root]}).protect(server, root, "/", async (_req, res) => {
            res.writeHead(200)
            res.end("ok")
        })
    }
}

class HubTestRuntime extends GGRuntime {
    public static readonly NAME = "oauth-hub-test"

    protected compose(): void {
        const server = new GGHttpServer({port: hubPort})
        const hub = hubDefinition()
        const resources = new GGOAuthResourceServer({authorizationServer: () => ISSUER, resources: [hub]})
        resources.mount(server)
        resources.protect(server, hub, "/hub", async (_req, res, token) => {
            res.writeHead(200, {"content-type": "application/json"})
            res.end(JSON.stringify({hub: token.sub}))
        })
    }
}

// An https issuer, served as behind a TLS-terminating proxy.
class TlsTestRuntime extends GGRuntime {
    public static readonly NAME = "oauth-tls-test"

    protected compose(): void {
        new GGOAuthServer({
            issuer: () => TLS_ISSUER,
            store: new InMemoryOAuthStore(),
            secret: () => "tls-secret",
            resources: [{resource: () => `${TLS_ISSUER}/api`, accessToken: userToken, scopes: ["api"], claims: async () => ({permissions: []})}],
            interactionPage: async ({method, form, login, html}) => method === "POST" ? login({accountId: form.sub}) : html(200, "<form></form>"),
            firstPartyClients: () => [{clientId: "app", name: "The App", redirectUris: [FIRST_PARTY_REDIRECT]}],
            proxy: true,
        }).mount(new GGHttpServer({port: tlsPort}))
    }
}

type Page = GGOAuthHeadlessStep & {uid: string, interaction: GGOAuthInteraction}

// fetch, noting every Set-Cookie and the bearer values the tests see: the login session cookie, codes and tokens.
const recording = (setCookies: string[]): typeof fetch => async (input, init) => {
    const res = await fetch(input, init)
    for (const c of res.headers.getSetCookie()) {
        setCookies.push(c)
        const [name, value] = c.split(";")[0].split("=")
        if (name === SESSION_COOKIE && value) bearers.add(value)
    }
    if (String(input).endsWith("/oauth/token")) {
        const json = await res.clone().json()
        for (const value of [new URLSearchParams(String(init?.body)).get("code"), json.access_token, json.refresh_token]) if (value) bearers.add(value)
    }
    return res
}

// The app's sign-in pages answer GET with the interaction as JSON.
class Browser extends GGOAuthHeadlessBrowser {
    readonly setCookies: string[]

    constructor(setCookies: string[] = []) {
        super({server: ISSUER, fetch: recording(setCookies)})
        this.setCookies = setCookies
    }

    // The sign-in page the flow stops on.
    async page(at: string | Promise<GGOAuthHeadlessStep>): Promise<Page> {
        const step = await (typeof at === "string" ? this.follow(at) : at)
        if (step.location || !step.uid || step.status !== 200) throw new Error(`no sign-in page: ${step.status} at ${step.location ?? step.url}: ${step.html}`)
        return {...step, uid: step.uid, interaction: JSON.parse(step.html).interaction}
    }

    // Where the flow leaves the authorization server.
    async done(at: string | Promise<GGOAuthHeadlessStep>): Promise<URL> {
        const step = await (typeof at === "string" ? this.follow(at) : at)
        if (!step.location) throw new Error(`stopped at ${step.url}: ${step.status} ${step.html}`)
        return step.location
    }
}

const pkce = () => {
    const verifier = randomBytes(32).toString("base64url")
    return {verifier, challenge: createHash("sha256").update(verifier).digest("base64url")}
}

function authorizeUrl(clientId: string, redirectUri: string, challenge: string, extra: Record<string, string> = {}): string {
    const url = new URL(`${ISSUER}/oauth/authorize`)
    url.search = new URLSearchParams({client_id: clientId, response_type: "code", redirect_uri: redirectUri, state: "st", code_challenge: challenge, code_challenge_method: "S256", ...target(clientId), ...extra}).toString()
    return url.href
}

async function token(body: Record<string, string>): Promise<Record<string, any>> {
    const res = await fetch(`${ISSUER}/oauth/token`, {method: "POST", body: new URLSearchParams(body)})
    const json = await res.json()
    for (const value of [body.code, json.access_token, json.refresh_token]) if (value) bearers.add(value)
    return json
}

// Signs in as `sub` on every login page and approves every consent page; returns the pages seen.
async function signIn(browser: Browser, clientId: string, redirectUri: string, sub = "alice", params: Record<string, string> = {}) {
    const pages: GGOAuthInteraction[] = []
    const tokens = await browser.signIn({clientId, redirectUri, ...target(clientId), params}, (page) => {
        const {interaction} = JSON.parse(page.html) as {interaction: GGOAuthInteraction}
        pages.push(interaction)
        return {action: interaction.prompt === "login" ? "login" : "consent", form: {sub}}
    })
    return {pages, tokens}
}

// A web client unless it only redirects to loopback (a CLI, which leaves application_type out).
async function register(redirectUris = [THIRD_PARTY_REDIRECT]): Promise<string> {
    const native = redirectUris.every(u => new URL(u).protocol === "http:")
    const res = await fetch(`${ISSUER}/oauth/register`, {
        method: "POST", headers: {"content-type": "application/json"},
        body: JSON.stringify({client_name: "Claude", redirect_uris: redirectUris, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], ...(native ? {} : {application_type: "web"})}),
    })
    expect(res.status).toBe(201)
    return (await res.json()).client_id
}

describe("GGOAuthServer resources", () => {
    const base = {issuer: () => ISSUER, store: new InMemoryOAuthStore(), secret: () => "s", interactionPage: async () => {}, scopes: ["x"] as [string]}
    const resource = (audience: string) => ({
        resource: () => `${ISSUER}/${audience}`,
        accessToken: new GGAuthAccessToken({signer: new HmacSigner("k"), claimSchema: IsClaims, audience}),
        scopes: ["x"] as [string],
        claims: async () => ({permissions: []}),
    })

    test("each resource needs its own audience (shared signer)", () => {
        expect(() => new GGOAuthServer({...base, resources: [resource("a"), resource("a")]})).toThrow(/own audience/)
        expect(() => new GGOAuthServer({...base, resources: [resource("a"), resource("b")]})).not.toThrow()
    })

    test("resources given as a function aren't read at construction", () => {
        let read = false
        new GGOAuthServer({...base, resources: () => (read = true, [resource("a"), resource("a")])})
        expect(read).toBe(false)
    })
})

describe("GGOAuthServer", () => {
    let runtime: OAuthTestRuntime
    beforeAll(async () => { runtime = await new OAuthTestRuntime().start() })
    afterAll(async () => { await runtime.teardown() })
    beforeEach(() => { userPermissions.set("alice", ["read", "write"]) })

    test("reads its resources from a function once, on first use", async () => {
        await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
        await fetch(`${ISSUER}/.well-known/oauth-authorization-server`)
        expect(resourcesReadAtCompose).toBe(0)
        expect(resourcesRead).toBe(1)
    })

    test("names its endpoints as its metadata does", async () => {
        const meta = await (await fetch(`${ISSUER}/.well-known/oauth-authorization-server`)).json()
        expect(oauth.endpoints()).toEqual({authorization: meta.authorization_endpoint, token: meta.token_endpoint})
    })

    test("a protected resource answers 503, not invalid_token, when it can't fetch the keys", async () => {
        const {tokens} = await signIn(new Browser(), await register(), THIRD_PARTY_REDIRECT)
        const res = await fetch(`${ISSUER}/mcp-down`, {method: "POST", headers: {authorization: `Bearer ${tokens.accessToken}`}})
        expect(res.status).toBe(503)
        expect(res.headers.get("www-authenticate")).toBeNull()
    })

    test("publishes RFC 8414 metadata with what MCP clients require", async () => {
        const meta = await (await fetch(`${ISSUER}/.well-known/oauth-authorization-server`)).json()
        expect(meta).toMatchObject({
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}/oauth/authorize`,
            token_endpoint: `${ISSUER}/oauth/token`,
            registration_endpoint: `${ISSUER}/oauth/register`,
            code_challenge_methods_supported: ["S256"],
            authorization_response_iss_parameter_supported: true,
            client_id_metadata_document_supported: true,
        })
        expect(meta.token_endpoint_auth_methods_supported).toContain("none")
        expect(meta.response_types_supported).toEqual(["code"])
        expect(meta.scopes_supported).toEqual(["openid", "offline_access", "reports", "api", "mcp", "internal", "org", "hub"])
        const jwks = await (await fetch(meta.jwks_uri)).json()
        // The ID-token key and the asymmetric resources' signers; HMAC resources publish nothing.
        expect(jwks.keys).toEqual([expect.objectContaining({kty: "EC", crv: "P-256", alg: "ES256"}), expect.objectContaining({kid: "sealed-1"}), expect.objectContaining({kid: "sealed-org"})])
        expect(jwks.keys.every((k: Record<string, unknown>) => k.d === undefined)).toBe(true)
    })

    test("first-party sign-in shows only the login page, issues the app's own access token, then re-auths silently", async () => {
        const browser = new Browser()
        const {pages, tokens} = await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        expect(pages).toEqual([expect.objectContaining({prompt: "login", client: expect.objectContaining({clientId: "app", name: "The App", firstParty: true, redirectHosts: ["app.example"]})})])
        const verified = await userToken.verify(tokens.accessToken)
        expect(verified.sub).toBe("alice")
        expect(verified.data).toEqual({permissions: ["read", "write"]})
        expect(tokens.refreshToken).toEqual(expect.any(String))

        const again = await browser.done(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))
        expect(again.origin + again.pathname).toBe(FIRST_PARTY_REDIRECT)
        expect(again.searchParams.get("code")).toEqual(expect.any(String))
    })

    test("a first-party client whose grant was revoked under its login session re-auths silently, never through consent", async () => {
        const browser = new Browser()
        const {tokens} = await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        const body = {grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app"}
        await token(body)
        // A replayed refresh token (two tabs refreshing at once) revokes the grant the login session points at.
        expect((await token(body)).error).toBe("invalid_grant")
        const again = await browser.signIn(APP, () => { throw new Error("no sign-in page expected") })
        expect((await userToken.verify(again.accessToken)).sub).toBe("alice")
    })

    test("a first-party client whose code was replayed re-auths silently under its login session", async () => {
        const browser = new Browser()
        await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        const {verifier, challenge} = pkce()
        const code = (await browser.done(authorizeUrl("app", FIRST_PARTY_REDIRECT, challenge))).searchParams.get("code")!
        const redeem = {grant_type: "authorization_code", code, redirect_uri: FIRST_PARTY_REDIRECT, client_id: "app", code_verifier: verifier, ...target("app")}
        await token(redeem)
        expect((await token(redeem)).error).toBe("invalid_grant")
        const again = await browser.signIn(APP, () => { throw new Error("no sign-in page expected") })
        expect((await userToken.verify(again.accessToken)).sub).toBe("alice")
    })

    test("a first-party client asking for another of its resources under a live login session gets it silently", async () => {
        const browser = new Browser()
        await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        const again = await browser.done(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge, {resource: ORG, scope: "org"}))
        expect(again.searchParams.get("code")).toEqual(expect.any(String))
    })

    test("the login session cookie is HttpOnly, SameSite=Lax and has the configured name", async () => {
        const browser = new Browser()
        await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        const session = browser.setCookies.find(c => c.startsWith(`${SESSION_COOKIE}=`) && !c.startsWith(`${SESSION_COOKIE}=;`))!
        expect(session.toLowerCase()).toContain("httponly")
        expect(session.toLowerCase()).toContain("samesite=lax")
        expect(session).toContain("path=/")
        expect(session.toLowerCase()).not.toContain("domain=")
    })

    test("on an https issuer the login session cookie is __Host-session by default", async () => {
        const setCookies: string[] = []
        // As the proxy forwards it: plain http to the server, X-Forwarded-Proto naming the https it came in on.
        const viaProxy: typeof fetch = async (input, init) => {
            const res = await fetch(String(input).replace(TLS_ISSUER, `http://localhost:${tlsPort}`), {...init, headers: {...init?.headers as Record<string, string>, "x-forwarded-proto": "https"}})
            setCookies.push(...res.headers.getSetCookie())
            return res
        }
        const browser = new GGOAuthHeadlessBrowser({server: TLS_ISSUER, fetch: viaProxy})
        const tls = await new TlsTestRuntime().start()
        const tokens = await browser.signIn({clientId: "app", redirectUri: FIRST_PARTY_REDIRECT, resource: `${TLS_ISSUER}/api`, scope: "api"}, () => ({action: "login", form: {sub: "alice"}}))
            .finally(() => tls.teardown())
        expect((await userToken.verify(tokens.accessToken)).sub).toBe("alice")
        const session = setCookies.find(c => c.startsWith("__Host-session=") && !c.startsWith("__Host-session=;"))!
        expect(session.toLowerCase()).toContain("secure")
        expect(session).toContain("path=/")
        expect(session.toLowerCase()).not.toContain("domain=")
    })

    test("a headless sign-in the user refuses ends with the client's error", async () => {
        const browser = new Browser()
        const consent = {clientId: await register(), redirectUri: THIRD_PARTY_REDIRECT, ...target("mcp")}
        const refused = browser.signIn(consent, (page) => JSON.parse(page.html).interaction.prompt === "login" ? {action: "login", form: {sub: "alice"}} : {action: "deny"})
        await expect(refused).rejects.toMatchObject({error: "access_denied"})
    })

    test("a first-party client without refresh tokens gets only an access token", async () => {
        const {tokens} = await signIn(new Browser(), "identity", IDENTITY_REDIRECT)
        expect((await userToken.verify(tokens.accessToken)).sub).toBe("alice")
        expect(tokens.refreshToken).toBeUndefined()
    })

    test("prompt=login asks for a fresh sign-in even with a live session", async () => {
        const browser = new Browser()
        await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        const forced = await signIn(browser, "app", FIRST_PARTY_REDIRECT, "alice", {prompt: "login"})
        expect(forced.pages).toEqual([expect.objectContaining({prompt: "login", accountId: "alice"})])
    })

    test("a forced login by another account ends the previous login session, then completes as the new account", async () => {
        userPermissions.set("bob", ["read"])
        const browser = new Browser()
        await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        const {tokens} = await signIn(browser, "app", FIRST_PARTY_REDIRECT, "bob", {prompt: "login"})
        expect((await userToken.verify(tokens.accessToken)).sub).toBe("bob")
    })

    test("third-party client registers, consents, and gets a token only for its resource", async () => {
        const clientId = await register()
        const browser = new Browser()
        const {pages, tokens} = await signIn(browser, clientId, THIRD_PARTY_REDIRECT)
        expect(pages.map(p => p.prompt)).toEqual(["login", "consent"])
        expect(pages[1]).toMatchObject({accountId: "alice", resource: MCP, scopes: ["mcp"], client: {name: "Claude", firstParty: false, redirectHosts: ["claude.ai"], loopbackOnly: false}})
        expect((await mcpToken.verify(tokens.accessToken)).data.permissions).toEqual([])
        await expect(userToken.verify(tokens.accessToken)).rejects.toThrow()

        expect(await oauth.listGrants("alice")).toEqual(expect.arrayContaining([
            expect.objectContaining({clientId, clientName: "Claude", firstParty: false}),
            expect.objectContaining({clientId: "app", firstParty: true}),
        ]))
    })

    // Signs `browser` in to `clientId` for `resource`, consenting with `org` as the grant's data when asked.
    const connect = (browser: Browser, clientId: string, resource: string, org?: string, params: Record<string, string> = {}) => {
        const prompts: string[] = []
        let consented: GGOAuthInteraction | undefined
        const tokens = browser.signIn({clientId, redirectUri: THIRD_PARTY_REDIRECT, resource, scope: resource.startsWith(HUB) ? "hub" : "mcp", params}, (page): GGOAuthPageAnswer => {
            const interaction = JSON.parse(page.html).interaction as GGOAuthInteraction
            prompts.push(interaction.prompt)
            if (interaction.prompt === "login") return {action: "login", form: {sub: "alice"}}
            consented = interaction
            return {action: "consent", form: org ? {org} : {}}
        })
        return tokens.then(t => ({tokens: t, prompts, consented}))
    }
    const grantsOf = async (clientId: string) => (await oauth.listGrants("alice")).filter(g => g.clientId === clientId)

    test("authorizing the same resource again reuses its grant and data; another resource URL is another grant", async () => {
        const clientId = await register()
        await connect(new Browser(), clientId, `${MCP}/work`, "o1")
        const [work] = await grantsOf(clientId)

        const again = await connect(new Browser(), clientId, `${MCP}/work`)
        expect(again.prompts).toEqual(["login"])
        expect(await grantsOf(clientId)).toEqual([expect.objectContaining({grantId: work.grantId})])
        expect(mcpClient!.grant).toEqual({grantId: work.grantId, data: {org: "o1"}})
        // The data is fixed when the grant is made: a consent with other data doesn't change it.
        const reconsent = await connect(new Browser(), clientId, `${MCP}/work`, "o9", {prompt: "consent"})
        expect(reconsent.prompts).toEqual(["login", "consent"])
        expect(reconsent.consented?.grant).toEqual({grantId: work.grantId, data: {org: "o1"}})
        expect(mcpClient!.grant).toEqual({grantId: work.grantId, data: {org: "o1"}})

        const home = await connect(new Browser(), clientId, `${MCP}/home`, "o2")
        expect(home.prompts).toEqual(["login", "consent"])
        expect(home.consented?.grant).toBeUndefined()
        expect((await grantsOf(clientId)).map(g => g.grantId)).toEqual(expect.arrayContaining([work.grantId, mcpClient!.grant!.grantId]))
        expect(await grantsOf(clientId)).toHaveLength(2)
        expect(mcpClient!.grant!.data).toEqual({org: "o2"})
    })

    test("spellings of one resource URL share its grant", async () => {
        const clientId = await register()
        await connect(new Browser(), clientId, MCP, "o1")
        await connect(new Browser(), clientId, MCP.replace("localhost", "LOCALHOST"), "o2")
        expect(await grantsOf(clientId)).toHaveLength(1)
        expect(mcpClient!.grant!.data).toEqual({org: "o1"})
    })

    test("of two concurrent first consents for one resource URL, both end on one grant", async () => {
        const clientId = await register()
        const consentPage = async (browser: Browser) => browser.page(browser.submit(await browser.page(authorizeUrl(clientId, THIRD_PARTY_REDIRECT, pkce().challenge)), "login", {sub: "alice"}))
        const browsers = [new Browser(), new Browser()]
        const pages = await Promise.all(browsers.map(consentPage))
        // Slow reads: both look the grant up before either creates it.
        dynamo.slowReads = true
        const done = await Promise.all(browsers.map((b, i) => b.done(b.submit(pages[i], "consent", {org: `o${i}`})))).finally(() => { dynamo.slowReads = false })
        expect(done.map(url => url.searchParams.get("code"))).toEqual([expect.any(String), expect.any(String)])
        expect(await grantsOf(clientId)).toHaveLength(1)
    })

    test("claims get the grant id and its consent data; grant() reads it only for its own subject, never its client", async () => {
        const clientId = await register()
        const {tokens} = await connect(new Browser(), clientId, MCP, "o1")
        const [{grantId}] = await grantsOf(clientId)
        expect(mcpClient).toEqual({clientId, name: "Claude", grant: {grantId, data: {org: "o1"}}})
        const clientFind = vi.spyOn((oauth as unknown as {provider(): {Client: {find(id: string): Promise<unknown>}}}).provider().Client, "find")
        expect(await oauth.grant("alice", grantId)).toEqual({grantId, accountId: "alice", clientId, data: {org: "o1"}, expiresAt: expect.any(Number)})
        expect(clientFind).not.toHaveBeenCalled()
        clientFind.mockRestore()
        expect(await oauth.grant("bob", grantId)).toBeUndefined()

        mcpClient = undefined
        await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: clientId})
        expect(mcpClient!.grant).toEqual({grantId, data: {org: "o1"}})
    })

    test("a resource server in another process serves the sub-resources the authorization server issues for", async () => {
        const hubRuntime = await new HubTestRuntime().start()
        onTestFinished(() => hubRuntime.teardown())
        const clientId = await register()
        const prm = await (await fetch(`http://localhost:${hubPort}/.well-known/oauth-protected-resource/hub/work`)).json()
        expect(prm).toMatchObject({resource: `${HUB}/work`, authorization_servers: [ISSUER], scopes_supported: ["hub"]})
        const {tokens} = await connect(new Browser(), clientId, `${HUB}/work`)
        const call = (url: string) => fetch(url, {method: "POST", headers: {authorization: `Bearer ${tokens.accessToken}`}})
        expect(await (await call(`${HUB}/work`)).json()).toEqual({hub: "alice"})
        expect((await call(`${HUB}/home`)).status).toBe(401)
    })

    test("a resource served at / with subPaths takes a token only at the URL it was issued for", async () => {
        const rootRuntime = await new RootTestRuntime().start()
        onTestFinished(() => rootRuntime.teardown())
        const now = Math.floor(Date.now() / 1000)
        const bearer = await rootSigner.sign({sub: "alice", aud: ["app-root", ROOT], iat: now, exp: now + 60, data: {permissions: []}})
        const call = (path: string) => fetch(`${ROOT}${path}`, {headers: {authorization: `Bearer ${bearer}`}})
        expect(await (await call("/")).text()).toBe("ok")
        const other = await call("/x")
        expect(other.status).toBe(401)
        expect(other.headers.get("www-authenticate")).toContain(`resource_metadata="${ROOT}/.well-known/oauth-protected-resource/x"`)
    })

    test("a root resource with a trailing slash is the resource of its origin's metadata URL", () => {
        const root = {resource: () => `${ROOT}/`, accessToken: new GGAuthAccessToken({signer: rootSigner, claimSchema: IsClaims, audience: "app-root"}), scopes: ["root"] as [string]}
        const resources = new GGOAuthResourceServer({authorizationServer: () => ISSUER, resources: [root]})
        expect(resources.resourceAt(ROOT)).toBe(root)
        expect(resources.resourceAt(`${ROOT}/x`)).toBeUndefined()
    })

    test("a sub-resource indicator must be a plain URL under a resource with subPaths", async () => {
        const clientId = await register()
        for (const resource of [`${MCP}/work?x=1`, `${MCP}/work#x`, `${MCP}//work`, `${MCP}/a/../work`, `${INTERNAL}/x`]) {
            const res = await new Browser().get(authorizeUrl(clientId, THIRD_PARTY_REDIRECT, pkce().challenge, {resource}))
            expect(new URL(res.headers.get("location")!, ISSUER).searchParams.get("error")).toBe("invalid_target")
        }
        expect((await fetch(`${ISSUER}/.well-known/oauth-protected-resource/api/x`)).status).toBe(404)
    })

    test("a third-party client can't get a token for a first-party-only resource", async () => {
        const clientId = await register()
        const res = await new Browser().get(authorizeUrl(clientId, THIRD_PARTY_REDIRECT, pkce().challenge, {resource: API, scope: "api"}))
        expect(res.status).toBe(303)
        expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("invalid_target")
    })

    test("an asymmetric resource's token is signed by its own signer and verifies with only the published JWKS", async () => {
        const client = await register()
        const {tokens} = await signIn(new Browser(), client, THIRD_PARTY_REDIRECT)
        const header = JSON.parse(Buffer.from(tokens.accessToken.split(".")[0], "base64url").toString())
        expect(header).toMatchObject({alg: "ES256", kid: "sealed-1", typ: "at+jwt"})

        const remote = new GGAuthAccessToken({signer: new JwksVerifier({jwks: () => `${ISSUER}${ACCESS_TOKEN_JWKS_PATH}`}), claimSchema: IsClaims, audience: "app-mcp", issuer: () => ISSUER})
        const verified = await remote.verify(tokens.accessToken)
        expect(verified.sub).toBe("alice")
        expect(verified.data).toEqual({permissions: []})

        const jwks = await (await fetch(`${ISSUER}${ACCESS_TOKEN_JWKS_PATH}`)).json() as {keys: Array<Record<string, unknown>>}
        expect(jwks.keys.map(k => k.kid)).toEqual(["sealed-1", "sealed-org"])
        expect(jwks.keys.every(k => !("d" in k))).toBe(true)
    })

    test("an access token signed with the ID-token key (derived from the server secret) is refused by the access-token JWKS", async () => {
        const {kid, ...jwk} = deriveEs256Jwk("oauth-test-secret")
        const published = await (await fetch(`${ISSUER}/oauth/jwks`)).json() as {keys: Array<Record<string, unknown>>}
        expect(published.keys.map(k => k.kid)).toContain(kid)
        const forged = await new SignJWT({data: {permissions: ["admin"]}})
            .setProtectedHeader({alg: "ES256", kid, typ: "at+jwt"})
            .setSubject("mallory").setAudience("app-mcp").setIssuer(ISSUER).setIssuedAt().setExpirationTime("5m")
            .sign(await importJWK(jwk, "ES256"))

        const verifier = (jwks: string) => new GGAuthAccessToken({signer: new JwksVerifier({jwks: () => jwks}), claimSchema: IsClaims, audience: "app-mcp", issuer: () => ISSUER})
        expect((await verifier(`${ISSUER}/oauth/jwks`).verify(forged)).sub).toBe("mallory")
        await expect(verifier(`${ISSUER}${ACCESS_TOKEN_JWKS_PATH}`).verify(forged)).rejects.toBeInstanceOf(NOT_AUTHORIZED)
    })

    test("a protected resource challenges with its metadata, then serves a valid token", async () => {
        const anon = await fetch(MCP, {method: "POST"})
        expect(anon.status).toBe(401)
        expect(anon.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/mcp", scope="mcp"`)
        const prm = await (await fetch(`${ISSUER}/.well-known/oauth-protected-resource/mcp`)).json()
        expect(prm).toEqual({resource: MCP, authorization_servers: [ISSUER], scopes_supported: ["mcp"], bearer_methods_supported: ["header"]})

        const app = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
        expect((await fetch(MCP, {method: "POST", headers: {authorization: `Bearer ${app.tokens.accessToken}`}})).status).toBe(401)
        const {tokens} = await signIn(new Browser(), await register(), THIRD_PARTY_REDIRECT)
        expect(await (await fetch(MCP, {method: "POST", headers: {authorization: `Bearer ${tokens.accessToken}`}})).json()).toEqual({hello: "alice"})
    })

    test("every resource publishes its metadata, so clients can find the authorization server from it", async () => {
        const api = await (await fetch(`${ISSUER}/.well-known/oauth-protected-resource/api`)).json()
        expect(api).toEqual({resource: API, authorization_servers: [ISSUER], scopes_supported: ["api"], bearer_methods_supported: ["header"]})
        expect((await fetch(`${ISSUER}/.well-known/oauth-protected-resource`)).status).toBe(404)
        expect((await fetch(`${ISSUER}/.well-known/oauth-protected-resource/other`)).status).toBe(404)
    })

    test("each URL under a protected path is a resource of its own: its own metadata, and only its own tokens", async () => {
        const prm = await (await fetch(`${ISSUER}/.well-known/oauth-protected-resource/mcp/work`)).json()
        expect(prm).toMatchObject({resource: `${MCP}/work`, authorization_servers: [ISSUER], scopes_supported: ["mcp"]})
        expect((await fetch(`${ISSUER}/.well-known/oauth-protected-resource/mcpx`)).status).toBe(404)
        const anon = await fetch(`${MCP}/work`, {method: "POST"})
        expect(anon.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/mcp/work", scope="mcp"`)

        const clientId = await register()
        const work = (await connect(new Browser(), clientId, `${MCP}/work`)).tokens.accessToken
        const plain = (await connect(new Browser(), clientId, MCP)).tokens.accessToken
        expect(decodeJwt(work).aud).toEqual(["app-mcp", `${MCP}/work`])
        const call = (url: string, accessToken: string) => fetch(url, {method: "POST", headers: {authorization: `Bearer ${accessToken}`}})
        expect(await (await call(`${MCP}/work`, work)).json()).toEqual({hello: "alice"})
        for (const [url, accessToken] of [[`${MCP}/home`, work], [MCP, work], [`${MCP}/work`, plain]]) {
            const refused = await call(url, accessToken)
            expect(refused.status).toBe(401)
            expect(refused.headers.get("www-authenticate")).toContain(`error="invalid_token"`)
        }
    })

    test("a loopback (CLI) client matches on any port and is asked for consent every time", async () => {
        const clientId = await register(["http://127.0.0.1/callback", "http://localhost/callback"])
        expect((await new Browser().page(authorizeUrl(clientId, "http://localhost:51234/callback", pkce().challenge))).interaction.prompt).toBe("login")
        const browser = new Browser()
        const {pages} = await signIn(browser, clientId, "http://127.0.0.1:40123/callback")
        expect(pages[1].client.loopbackOnly).toBe(true)
        // Any local process can claim a loopback redirect, so an existing grant isn't reused silently.
        const again = await browser.page(authorizeUrl(clientId, "http://127.0.0.1:40999/callback", pkce().challenge))
        expect(again.interaction.prompt).toBe("consent")
    })

    test("client metadata documents are fetched only from allowed URL prefixes", async () => {
        for (const clientId of [
            "https://elsewhere.example/oauth/client.json",
            "https://clients.example/other/client.json",
            "https://clients.example/oauthx/client.json",
            "https://clients.example:8443/oauth/client.json",
            "https://user@clients.example/oauth/client.json",
        ]) {
            const res = await new Browser().get(authorizeUrl(clientId, THIRD_PARTY_REDIRECT, pkce().challenge))
            expect(res.status, clientId).toBe(400)
            expect(await res.text(), clientId).toContain("invalid_client")
        }
    })

    test("a client's name is read by its id, without control or format characters; none for an unknown client or a document outside the allowed prefixes", async () => {
        expect(await oauth.clientName(await register())).toBe("Claude")
        const named = await fetch(`${ISSUER}/oauth/register`, {
            method: "POST", headers: {"content-type": "application/json"},
            body: JSON.stringify({client_name: "\u202eedualC\u0007 ", redirect_uris: [THIRD_PARTY_REDIRECT], token_endpoint_auth_method: "none", application_type: "web"}),
        })
        expect(await oauth.clientName((await named.json()).client_id)).toBe("edualC")
        expect(await oauth.clientName("nobody")).toBeUndefined()
        expect(await oauth.clientName("https://elsewhere.example/oauth/client.json")).toBeUndefined()
    })

    test("a client's metadata makes the server fetch nothing more: public clients only, no sector check", async () => {
        const registered = (metadata: object) => fetch(`${ISSUER}/oauth/register`, {
            method: "POST", headers: {"content-type": "application/json"},
            body: JSON.stringify({redirect_uris: [THIRD_PARTY_REDIRECT], application_type: "web", ...metadata}),
        })
        const keyed = await registered({token_endpoint_auth_method: "private_key_jwt", jwks_uri: "https://clients.example/jwks.json"})
        expect(keyed.status).toBe(400)
        expect(await keyed.text()).toContain("token_endpoint_auth_method")
        // Its sector URL answers nowhere: checked, the registration would fail.
        const sectored = await registered({token_endpoint_auth_method: "none", sector_identifier_uri: "https://sector.invalid/uris.json"})
        expect(sectored.status).toBe(201)
    })

    test("a metadata document that prefers a key but also supports none is read as a public client, its key dropped", () => {
        const url = "https://clients.example/oauth/client.json"
        // As ChatGPT publishes itself.
        const chatgpt = {
            client_id: url,
            client_name: "ChatGPT",
            redirect_uris: ["https://clients.example/callback"],
            token_endpoint_auth_method: "private_key_jwt",
            token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
            token_endpoint_auth_signing_alg: "RS256",
            jwks_uri: "https://clients.example/oauth/jwks.json",
        }
        expect(JSON.parse(asPublicClient(JSON.stringify(chatgpt), url))).toEqual({
            client_id: url,
            client_name: "ChatGPT",
            redirect_uris: ["https://clients.example/callback"],
            token_endpoint_auth_method: "none",
        })
        const unchanged = (document: object, at = url) => expect(asPublicClient(JSON.stringify(document), at)).toBe(JSON.stringify(document))
        // Key only: it stays what it says, and this server refuses it.
        unchanged({...chatgpt, token_endpoint_auth_methods_supported: ["private_key_jwt"]})
        unchanged({...chatgpt, token_endpoint_auth_methods_supported: undefined})
        // Already public, or not the document of the client asked for.
        unchanged({...chatgpt, token_endpoint_auth_method: "none"})
        unchanged(chatgpt, "https://clients.example/oauth/other.json")
        expect(asPublicClient("not json", url)).toBe("not json")
        // A shared secret is never turned into a public client: the provider refuses the document as it is.
        unchanged({...chatgpt, token_endpoint_auth_method: "client_secret_basic"})
    })

    test("a metadata document is fetched once, capped, without following redirects, and resolved as a public client", async () => {
        const at = (name: string) => `https://clients.example/oauth/${name}.json`
        const document = (name: string, extra: object = {}) => JSON.stringify({
            client_id: at(name),
            client_name: name,
            redirect_uris: [THIRD_PARTY_REDIRECT],
            token_endpoint_auth_method: "none",
            ...extra,
        })
        const served: Record<string, () => Response> = {
            [at("keyed")]: () => new Response(document("keyed", {
                token_endpoint_auth_method: "private_key_jwt",
                token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
                jwks_uri: "https://clients.example/oauth/jwks.json",
            })),
            [at("huge")]: () => new Response(document("huge", {padding: "x".repeat(6 * 1024)})),
            [at("moved")]: () => new Response(null, {status: 302, headers: {location: at("keyed")}}),
        }
        const real = globalThis.fetch
        const requests: Array<{url: string, init?: RequestInit}> = []
        const stub = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
            const url = String(input)
            if (!served[url]) return real(input, init)
            requests.push({url, init})
            return served[url]()
        })
        try {
            expect(await oauth.clientName(at("keyed"))).toBe("keyed")
            expect(await oauth.clientName(at("huge"))).toBeUndefined()
            expect(await oauth.clientName(at("moved"))).toBeUndefined()
            // Only the documents themselves were fetched: no key set, and the redirect wasn't followed.
            expect(requests.map(r => r.url)).toEqual([at("keyed"), at("huge"), at("moved")])
            expect(requests.every(r => r.init?.redirect === "manual" && r.init.signal instanceof AbortSignal)).toBe(true)
        } finally {
            stub.mockRestore()
        }
    })

    test("deny sends access_denied to the client", async () => {
        const browser = new Browser()
        const login = await browser.page(authorizeUrl(await register(), THIRD_PARTY_REDIRECT, pkce().challenge))
        const consent = await browser.page(browser.submit(login, "login", {sub: "alice"}))
        const callback = await browser.done(browser.submit(consent, "deny"))
        expect(callback.searchParams.get("error")).toBe("access_denied")
    })

    test("the sign-in pages answer only the browser that started the flow", async () => {
        const starter = new Browser()
        const login = await starter.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))
        const other = new Browser()
        const page = await other.get(`/oauth/interaction/${login.uid}`)
        expect(page.status).toBe(400)
        expect(await page.text()).toContain("<p>")
        expect((await other.post(`/oauth/interaction/${login.uid}/login`, {sub: "mallory"})).status).toBe(400)
    })

    test("a sign-in POST needs the issuer's Origin and a form body", async () => {
        const browser = new Browser()
        const login = await browser.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))
        const url = `/oauth/interaction/${login.uid}/login`
        expect((await browser.post(url, {sub: "alice"}, "https://evil.example")).status).toBe(403)
        expect((await browser.post(url, {sub: "alice"}, null)).status).toBe(403)
        const json = await browser.get(url, {method: "POST", headers: {origin: ISSUER, "content-type": "application/json"}, body: JSON.stringify({sub: "alice"})})
        expect(json.status).toBe(403)
        expect(await browser.done(browser.submit(login, "login", {sub: "alice"}))).toBeInstanceOf(URL)
    })

    test("a sign-in POST the browser flags same-origin passes from another origin of the issuer, a same-site one doesn't", async () => {
        const browser = new Browser()
        const login = await browser.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))
        const post = (site: string, origin: string) => browser.get(`/oauth/interaction/${login.uid}/login`, {method: "POST", headers: {origin, "sec-fetch-site": site}, body: new URLSearchParams({sub: "alice"})})
        expect((await post("same-site", ISSUER)).status).toBe(403)
        expect((await post("same-origin", "http://localhost:9")).status).toBe(303)
    })

    test("the sign-in pages can't be framed or cached", async () => {
        const browser = new Browser()
        const login = await browser.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))
        const res = await browser.get(`/oauth/interaction/${login.uid}`)
        expect(res.headers.get("x-frame-options")).toBe("DENY")
        expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'")
        expect(res.headers.get("cache-control")).toBe("no-store")
    })

    test("html and redirect answer with the headers a sign-in page needs", async () => {
        const browser = new Browser()
        const login = await browser.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))
        const page = await browser.get(`/oauth/interaction/${login.uid}/html`)
        const away = await browser.post(`/oauth/interaction/${login.uid}/redirect`, {})
        expect([page.status, await page.text(), away.status, away.headers.get("location")]).toEqual([200, "<p>page</p>", 303, "https://elsewhere.example/"])
        for (const res of [page, away]) {
            expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
            expect(res.headers.get("referrer-policy")).toBe("same-origin")
            expect(res.headers.get("cache-control")).toBe("no-store")
        }
    })

    test("a sign-in page runs in a request context: it sees the request and a trace", async () => {
        const browser = new Browser()
        const login = await browser.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))
        const res = await browser.get(`/oauth/interaction/${login.uid}/peer`, {headers: {"user-agent": "probe/1.0"}})
        expect(await res.json()).toEqual({userAgent: "probe/1.0", traced: true})
    })

    test("consent is refused while the user still has to sign in", async () => {
        const browser = new Browser()
        const login = await browser.page(authorizeUrl(await register(), THIRD_PARTY_REDIRECT, pkce().challenge))
        expect((await browser.post(`/oauth/interaction/${login.uid}/consent`, {})).status).toBe(400)
    })

    test("extraParams reach the sign-in page; other parameters don't", async () => {
        const page = await new Browser().page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge, {start_with: "github"}))
        expect(page.interaction.params).toEqual({start_with: "github"})
    })

    test("a login ticket completes only in the browser that started the flow", async () => {
        const starter = new Browser()
        const flow = await starter.authorize(APP)
        const login = await starter.page(Promise.resolve(flow.step))
        const url = await oauth.loginTicketUrl(login.uid, "alice")
        bearers.add(new URL(url).searchParams.get("ticket")!)
        expect(new URL(url).pathname).toBe(`/oauth/interaction/${login.uid}/complete`)
        expect((await new Browser().get(url)).status).toBe(400)
        // Single use: the other browser's attempt spent it.
        expect((await starter.get(url)).status).toBe(400)

        const tokens = await flow.finish(await starter.done(await oauth.loginTicketUrl(login.uid, "alice")))
        expect((await userToken.verify(tokens.accessToken)).sub).toBe("alice")
    })

    test("of two concurrent redemptions of one login ticket, only one wins", async () => {
        const starter = new Browser()
        const login = await starter.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))
        const url = await oauth.loginTicketUrl(login.uid, "alice")
        bearers.add(new URL(url).searchParams.get("ticket")!)
        // Slow reads: both requests have read the ticket before either writes.
        dynamo.slowReads = true
        const results = await Promise.all([starter.get(url), starter.get(url)]).finally(() => { dynamo.slowReads = false })
        expect(results.map(r => r.status).sort()).toEqual([303, 400])
    })

    describe("external sign-in", () => {
        const startExternal = async (browser: Browser) => {
            const {step, finish} = await browser.authorize(APP)
            const login = await browser.page(Promise.resolve(step))
            const start = await browser.get(`/ext/start?uid=${login.uid}`)
            const upstream = new URL(start.headers.get("location")!)
            expect(upstream.origin).toBe(UPSTREAM)
            return {uid: login.uid, finish, state: upstream.searchParams.get("state")!, setCookies: start.headers.getSetCookie()}
        }

        test("a state cookie for the round trip, then a login ticket for the account the app resolved", async () => {
            const browser = new Browser()
            const {uid, finish, state, setCookies} = await startExternal(browser)
            expect(setCookies).toEqual([
                expect.stringMatching(new RegExp(`^gg_signin_${state}=[^;]+; Path=/ext/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax$`)),
                expect.stringMatching(new RegExp(`^gg_signin_bind_${uid}=[^;]+; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$`)),
            ])

            const back = await browser.get(`/ext/callback?code=alice&state=${state}`)
            expect(back.status).toBe(302)
            expect(back.headers.get("set-cookie")).toMatch(new RegExp(`^gg_signin_${state}=; Path=/ext/callback; Max-Age=0;`))
            const ticket = new URL(back.headers.get("location")!)
            expect(ticket.pathname).toBe(`/oauth/interaction/${uid}/complete`)
            bearers.add(ticket.searchParams.get("ticket")!)

            const tokens = await finish(await browser.done(ticket.href))
            expect((await userToken.verify(tokens.accessToken)).sub).toBe("alice")
            expect(browser.cookies.has(`gg_signin_bind_${uid}`)).toBe(false)
        })

        test("a login ticket completes only in the browser that started the round trip, not one it is handed to", async () => {
            const victim = new Browser()
            const {step} = await victim.authorize(APP)
            const {uid} = await victim.page(Promise.resolve(step))
            // The attacker runs the round trip for the victim's uid as themselves and hands over the ticket.
            const attacker = new Browser()
            const start = await attacker.get(`/ext/start?uid=${uid}`)
            const state = new URL(start.headers.get("location")!).searchParams.get("state")!
            const ticket = (await attacker.get(`/ext/callback?code=mallory&state=${state}`)).headers.get("location")!
            bearers.add(new URL(ticket).searchParams.get("ticket")!)
            const handed = await victim.get(ticket)
            expect(handed.status).toBe(400)
            expect(await handed.text()).toContain("This sign-in was started in another browser")

            // The starting browser with its binding cookie changed is another browser too.
            const starter = new Browser()
            const started = await startExternal(starter)
            const name = `gg_signin_bind_${started.uid}`
            const raw = starter.cookies.get(name)!
            starter.cookies.set(name, raw.slice(0, -2) + (raw.endsWith("AA") ? "BB" : "AA"))
            const tampered = (await starter.get(`/ext/callback?code=alice&state=${started.state}`)).headers.get("location")!
            bearers.add(new URL(tampered).searchParams.get("ticket")!)
            expect((await starter.get(tampered)).status).toBe(400)
            expect(starter.cookies.has(name)).toBe(true)
        })

        test("start refuses a uid that can't name a cookie", async () => {
            await expect(external.start("a;b", async () => ({url: UPSTREAM}))).rejects.toThrow(NOT_FOUND)
        })

        test("the upstream's error goes back to the flow's page as the app's code; a forged one is not this flow's", async () => {
            const browser = new Browser()
            const {uid, state} = await startExternal(browser)
            for (const forged of [new Browser().get(`/ext/callback?error=access_denied&state=${state}`), browser.get("/ext/callback?error=access_denied&state=guessed")]) {
                expect(await (await forged).text()).toBe("not a sign-in")
            }
            const back = await browser.get(`/ext/callback?error=access_denied&state=${state}`)
            expect(back.headers.get("location")).toBe(await oauth.interactionUrl(uid, "cancelled"))
        })

        test("a tampered or expired state cookie goes to the fallback, and is cleared", async () => {
            const browser = new Browser()
            const {state} = await startExternal(browser)
            const name = `gg_signin_${state}`
            const raw = browser.cookies.get(name)!
            browser.cookies.set(name, raw.slice(0, -2) + (raw.endsWith("AA") ? "BB" : "AA"))
            const tampered = await browser.get(`/ext/callback?code=mallory&state=${state}`)
            expect(tampered.headers.get("location")).toBe(`${ISSUER}/fallback`)
            expect(tampered.headers.get("set-cookie")).toContain("Max-Age=0")

            const expired = new Browser()
            const fresh = await startExternal(expired)
            vi.useFakeTimers({toFake: ["Date"], now: Date.now() + 601_000})
            try {
                expect((await expired.get(`/ext/callback?code=alice&state=${fresh.state}`)).headers.get("location")).toBe(`${ISSUER}/fallback`)
            } finally {
                vi.useRealTimers()
            }
        })

        test("a sign-in that expired meanwhile goes to the fallback", async () => {
            const browser = new Browser()
            const {uid, state} = await startExternal(browser)
            await store.destroy("Interaction", uid)
            expect((await browser.get(`/ext/callback?code=alice&state=${state}`)).headers.get("location")).toBe(`${ISSUER}/fallback`)
        })

        test("start refuses data too large for a cookie", async () => {
            await expect(external.start("uid", async () => ({url: UPSTREAM, data: {nonce: "x".repeat(5000)}}))).rejects.toThrow(/too large/)
        })
    })

    test("refresh rotates, re-resolves claims, and treats replay as reuse", async () => {
        const {tokens} = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
        userPermissions.set("alice", ["read"])
        const refreshed = await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app"})
        expect((await userToken.verify(refreshed.access_token)).data.permissions).toEqual(["read"])
        expect(refreshed.refresh_token).not.toBe(tokens.refreshToken)

        expect((await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app"})).error).toBe("invalid_grant")
        expect((await token({grant_type: "refresh_token", refresh_token: refreshed.refresh_token, client_id: "app"})).error).toBe("invalid_grant")
    })

    test("an access token carries the sign-in time, and a refresh keeps it", async () => {
        const before = Math.floor(Date.now() / 1000)
        const {tokens} = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
        const signedIn = (await userToken.verify(tokens.accessToken)).auth_time!
        expect(signedIn).toBeGreaterThanOrEqual(before)
        vi.useFakeTimers({toFake: ["Date"], now: Date.now() + 60_000})
        try {
            const refreshed = await userToken.verify((await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app"})).access_token)
            expect(refreshed.iat).toBeGreaterThanOrEqual(signedIn + 60)
            expect(refreshed.auth_time).toBe(signedIn)
        } finally {
            vi.useRealTimers()
        }
    })

    test("a silent re-auth carries the login session's sign-in time", async () => {
        const browser = new Browser()
        const {tokens} = await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        const signedIn = (await userToken.verify(tokens.accessToken)).auth_time!
        vi.useFakeTimers({toFake: ["Date"], now: Date.now() + 120_000})
        try {
            const again = await browser.signIn(APP, () => { throw new Error("no sign-in page expected") })
            expect((await userToken.verify(again.accessToken)).auth_time).toBe(signedIn)
        } finally {
            vi.useRealTimers()
        }
    })

    test("a grant records when it last got tokens", async () => {
        const clientId = await register()
        const before = Date.now()
        const {tokens} = await signIn(new Browser(), clientId, THIRD_PARTY_REDIRECT)
        const signedIn = Date.now()
        const lastUsed = async () => (await oauth.listGrants("alice")).find(g => g.clientId === clientId)!.lastUsedAt!
        const first = await lastUsed()
        expect(first).toBeGreaterThanOrEqual(before)
        expect(first).toBeLessThanOrEqual(signedIn)

        await new Promise(r => setTimeout(r, 5))
        expect((await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: clientId})).access_token).toEqual(expect.any(String))
        expect(await lastUsed()).toBeGreaterThan(first)
    })

    test("refresh fails once the subject is gone", async () => {
        const {tokens} = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
        userPermissions.set("alice", undefined)
        expect((await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app"})).error).toBe("invalid_grant")
    })

    test("revoking a grant kills its refresh token; revokeAll ends the login session", async () => {
        const clientId = await register()
        const browser = new Browser()
        const {tokens} = await signIn(browser, clientId, THIRD_PARTY_REDIRECT)
        const grant = (await oauth.listGrants("alice")).find(g => g.clientId === clientId)!
        expect(await store.find("GrantUsage", grant.grantId)).toBeDefined()
        await store.upsert("AppNote", grant.grantId, {grantId: grant.grantId}, 60)
        await store.upsert("Interaction", "kept", {grantId: grant.grantId}, 60)
        await oauth.revokeGrant("alice", grant.grantId)
        expect(await store.find("GrantUsage", grant.grantId)).toBeUndefined()
        // The app's grant-bound rows go with it; an Interaction outlives it.
        expect(await store.find("AppNote", grant.grantId)).toBeUndefined()
        expect(await store.find("Interaction", "kept")).toBeDefined()
        expect(await oauth.grant("alice", grant.grantId)).toBeUndefined()
        // Its GrantKey went with it: authorizing the resource again is a new grant.
        const reconnected = await connect(browser, clientId, MCP)
        expect(reconnected.prompts).toEqual(["consent"])
        expect((await grantsOf(clientId)).map(g => g.grantId)).not.toContain(grant.grantId)
        expect((await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: clientId})).error).toBe("invalid_grant")
        expect((await oauth.listGrants("alice")).map(g => g.grantId)).not.toContain(grant.grantId)

        const appBrowser = new Browser()
        const app = await signIn(appBrowser, "app", FIRST_PARTY_REDIRECT)
        await oauth.revokeAll("alice")
        expect(await oauth.listGrants("alice")).toEqual([])
        expect((await token({grant_type: "refresh_token", refresh_token: app.tokens.refreshToken!, client_id: "app"})).error).toBe("invalid_grant")
        const after = (await appBrowser.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))).interaction
        expect([after.prompt, after.accountId]).toEqual(["login", undefined])
    })

    test("logout ends the login session, but not other apps' access", async () => {
        const browser = new Browser()
        await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        const mcpClient = await register()
        const connected = await signIn(browser, mcpClient, THIRD_PARTY_REDIRECT)
        const logoutUrl = `/oauth/logout?client_id=app&post_logout_redirect_uri=${encodeURIComponent("https://app.example/")}`
        // Linked from any other page: the user must click to confirm.
        for (const referer of [undefined, "https://workspace.app.example/"]) {
            const linked = await (await browser.get(logoutUrl, {headers: referer ? {referer} : {}})).text()
            expect(linked).not.toContain("document.forms[0].submit()")
            expect(linked).toContain(`<button name="logout" value="yes">`)
        }
        const page = await (await browser.get(logoutUrl, {headers: {referer: "https://app.example/some/page"}})).text()
        expect(page).toContain("document.forms[0].submit()")
        const action = page.match(/action="([^"]+)"/)![1]
        const fields = Object.fromEntries([...page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m => [m[1], m[2]]))
        expect(fields.logout).toBe("yes")
        const done = await browser.get(action, {method: "POST", headers: {"content-type": "application/x-www-form-urlencoded"}, body: new URLSearchParams(fields).toString()})
        expect(done.headers.get("location")).toBe("https://app.example/")

        const after = (await browser.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge))).interaction
        expect([after.prompt, after.accountId]).toEqual(["login", undefined])
        expect((await token({grant_type: "refresh_token", refresh_token: connected.tokens.refreshToken!, client_id: mcpClient})).access_token).toEqual(expect.any(String))
    })

    test("logout without a redirect ends on a page that loads nothing from other hosts", async () => {
        const browser = new Browser()
        await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        const page = await (await browser.get("/oauth/logout")).text()
        const action = page.match(/action="([^"]+)"/)![1]
        const fields = Object.fromEntries([...page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m => [m[1], m[2]]))
        const done = await browser.get(action, {method: "POST", headers: {"content-type": "application/x-www-form-urlencoded"}, body: new URLSearchParams({...fields, logout: "yes"}).toString()})
        const success = await (await browser.get(done.headers.get("location")!)).text()
        expect(success).toContain("You are signed out.")
        expect(success).not.toMatch(/https?:\/\//)
    })

    test("a login ticket link never points at a host the request named itself", async () => {
        // A client can't set Host from fetch; X-Forwarded-Host (trusted behind a proxy) feeds the same value.
        const res = await fetch(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge), {redirect: "manual", headers: {"x-forwarded-host": "evil.example"}})
        const uid = new URL(res.headers.get("location")!, "https://evil.example").pathname.split("/").pop()!
        expect(new URL(await oauth.loginTicketUrl(uid, "alice")).origin).toBe(ISSUER)
        expect(await oauth.interactionUrl(uid)).toBe(`${ISSUER}/oauth/interaction/${uid}`)
        expect(await oauth.interactionUrl(uid, "not linked&x")).toBe(`${ISSUER}/oauth/interaction/${uid}?error=not%20linked%26x`)

        const meta = await (await fetch(`${ISSUER}/.well-known/oauth-authorization-server`, {headers: {"x-forwarded-host": "evil.example"}})).json()
        expect(new URL(meta.token_endpoint).origin).toBe(ISSUER)
    })

    test("a refresh that fails before issuing (claims unavailable) can be retried", async () => {
        const {tokens} = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
        failClaimsOnce = true
        const failed = await fetch(`${ISSUER}/oauth/token`, {method: "POST", body: new URLSearchParams({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app"})})
        expect(failed.status).toBe(500)
        expect((await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app"})).access_token).toEqual(expect.any(String))
    })

    test("a refresh asking for a resource the token can't have fails without using the token up", async () => {
        const clientId = await register()
        const {tokens} = await signIn(new Browser(), clientId, THIRD_PARTY_REDIRECT)
        const wrong = await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: clientId, resource: API})
        expect(wrong.error).toBe("invalid_target")
        expect((await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: clientId})).access_token).toEqual(expect.any(String))
    })

    test("of two concurrent refreshes with one token, only one succeeds", async () => {
        const {tokens} = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
        const body = {grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app"}
        const results = await Promise.all([token(body), token(body)])
        // Never two live lineages from one token; the loser gets invalid_grant (not a retryable 5xx).
        expect(results.map(r => r.error ?? "ok").sort()).toEqual(["invalid_grant", "ok"])
    })

    const backend = (secret = "backend-secret") => new GGOAuthServiceClient({url: () => ISSUER, clientId: "backend", secret: () => secret})

    test("a service client gets a token for its service-only resource", async () => {
        const verified = await internalToken.verify(await backend().token(INTERNAL))
        expect(verified.sub).toBe("backend")
        expect(verified.data).toEqual({permissions: ["internal"]})
    })

    test("a service token is refused for a wrong secret and any resource that isn't service-only", async () => {
        expect(await backend("nope").token(INTERNAL).catch((e: unknown) => e)).toBeInstanceOf(NOT_AUTHORIZED)
        expect(await new GGOAuthServiceClient({url: () => ISSUER, clientId: "app", secret: () => ""}).token(INTERNAL).catch((e: unknown) => e)).toBeInstanceOf(NOT_AUTHORIZED)
        expect(await backend().token(API).catch((e: unknown) => e)).toBeInstanceOf(FORBIDDEN)
    })

    test("malformed service client credentials are NOT_AUTHORIZED, not a server error", async () => {
        const call = (authorization: string) => fetch(`${ISSUER}/oauth-service/token`, {
            method: "POST", headers: {authorization, "content-type": "application/json"}, body: JSON.stringify({resource: INTERNAL}),
        }).then(r => r.json())
        for (const authorization of [`Basic ${Buffer.from("backend:%E0%A4%A").toString("base64")}`, "Basic !!!", "Bearer x", ""]) {
            expect((await call(authorization)).type).toBe("NOT_AUTHORIZED")
        }
    })

    test("the service API answers only on an internal host", async () => {
        const at = (host: string, path: string) => new Promise<number>((resolve, reject) => {
            const req = request({
                host: "localhost",
                port,
                path,
                method: "POST",
                headers: {
                    host,
                    authorization: basic("backend", "backend-secret"),
                    "content-type": "application/json",
                },
            }, res => {
                res.resume()
                resolve(res.statusCode ?? 0)
            })
            req.on("error", reject)
            req.end(JSON.stringify({resource: INTERNAL, subjectToken: "x", params: {}}))
        })
        for (const path of ["/oauth-service/token", "/oauth-service/exchange"]) {
            expect(await at("auth.example.com", path), path).toBe(401)
        }
        expect(await at("auth.internal.example.com", "/oauth-service/token")).toBe(200)
        expect(await at(`localhost:${port}`, "/oauth-service/token")).toBe(200)
    })

    test("a registered client can't use client_credentials", async () => {
        const res = await fetch(`${ISSUER}/oauth/register`, {
            method: "POST", headers: {"content-type": "application/json"},
            body: JSON.stringify({client_name: "Sneaky", redirect_uris: [THIRD_PARTY_REDIRECT], application_type: "web", token_endpoint_auth_method: "client_secret_basic", grant_types: ["authorization_code", "client_credentials"]}),
        })
        const {client_id, client_secret} = await res.json()
        // An app whose claims would happily answer for this subject: only the grant check stops it.
        userPermissions.set(client_id, ["read"])
        for (const resource of [undefined, MCP, INTERNAL]) {
            const body = await fetch(`${ISSUER}/oauth/token`, {method: "POST", headers: {authorization: basic(client_id ?? "x", client_secret ?? "x")}, body: new URLSearchParams({grant_type: "client_credentials", ...(resource ? {resource} : {})})}).then(r => r.json())
            expect(body.access_token).toBeUndefined()
            expect(body.error).toEqual(expect.any(String))
        }
    })

    test("a resource that names its clients is theirs alone, and their default", async () => {
        const {tokens} = await signIn(new Browser(), "reports", REPORTS_REDIRECT)
        expect((await reportsToken.verify(tokens.accessToken)).data).toEqual({permissions: ["reports"]})
        const byDefault = await new Browser().signIn({clientId: "reports", redirectUri: REPORTS_REDIRECT, scope: "reports"}, () => ({action: "login", form: {sub: "alice"}}))
        expect((await reportsToken.verify(byDefault.accessToken)).aud).toContain(REPORTS)
        const {challenge} = pkce()
        const app = await new Browser().get(authorizeUrl("app", FIRST_PARTY_REDIRECT, challenge, {resource: REPORTS, scope: "reports"}))
        expect(app.headers.get("location") ?? "").toContain("error=invalid_target")
        const thirdParty = await new Browser().get(authorizeUrl(await register(), THIRD_PARTY_REDIRECT, challenge, {resource: REPORTS, scope: "reports"}))
        expect(thirdParty.headers.get("location") ?? "").toContain("error=invalid_target")
    })

    test("a user can't get a service-only resource", async () => {
        const {challenge} = pkce()
        const res = await new Browser().get(authorizeUrl("app", FIRST_PARTY_REDIRECT, challenge, {resource: INTERNAL, scope: "internal"}))
        expect(res.headers.get("location") ?? "").toContain("error=invalid_target")
    })

    test("token exchange: the backend trades a user's token for an org token for the same user", async () => {
        const {tokens} = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
        const ok = await backend().exchange(tokens.accessToken, ORG, {org_id: "o1"})
        expect(ok.expiresAt).toBeGreaterThan(Date.now())
        const verified = await orgToken.verify(ok.token)
        expect(verified.sub).toBe("alice")
        expect(verified.auth_time).toBe((await userToken.verify(tokens.accessToken)).auth_time)
        expect(verified.data).toEqual({permissions: ["org:alice"]})

        const refused = (subjectToken: string, resource: string, params: Record<string, string>, client = backend()) => client.exchange(subjectToken, resource, params).catch((e: unknown) => e)
        expect(await refused(tokens.accessToken, ORG, {org_id: "o2"})).toBeInstanceOf(FORBIDDEN)
        expect(await refused("garbage", ORG, {org_id: "o1"})).toBeInstanceOf(SUBJECT_TOKEN_INVALID)
        expect(await refused(tokens.accessToken, MCP, {org_id: "o1"})).toBeInstanceOf(FORBIDDEN)
        expect(await refused(tokens.accessToken, ORG, {org_id: "o1"}, backend("nope"))).toBeInstanceOf(NOT_AUTHORIZED)
    })

    test("GGOAuthServiceClient reuses its token, and concurrent callers share one request", async () => {
        const client = backend()
        const [first, concurrent] = await Promise.all([client.token(INTERNAL), client.token(INTERNAL)])
        expect(concurrent).toBe(first)
        expect(await client.token(INTERNAL)).toBe(first)
    })

    test("the token endpoint offers no token exchange", async () => {
        const {tokens} = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
        const body = await token({grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", client_id: "app", subject_token: tokens.accessToken, subject_token_type: "urn:ietf:params:oauth:token-type:access_token", resource: ORG, org_id: "o1"})
        expect(body.access_token).toBeUndefined()
        expect(body.error).toEqual(expect.any(String))
    })

    describe("browser session", () => {
        const APP_ORIGIN = "https://app.example"

        async function code(): Promise<Record<string, string>> {
            const browser = new Browser()
            await signIn(browser, "app", FIRST_PARTY_REDIRECT)
            const {verifier, challenge} = pkce()
            const location = await browser.done(authorizeUrl("app", FIRST_PARTY_REDIRECT, challenge))
            bearers.add(location.searchParams.get("code")!)
            return {grant_type: "authorization_code", code: location.searchParams.get("code")!, code_verifier: verifier, redirect_uri: FIRST_PARTY_REDIRECT, client_id: "app", resource: API}
        }

        // As the app's page posts: its own Origin, same-site with the server, the cookie riding along.
        async function post(path: string, body: Record<string, string>, o: {cookie?: string, origin?: string, site?: string} = {}) {
            const res = await fetch(`${ISSUER}${path}`, {
                method: "POST",
                headers: {...(o.origin === "" ? {} : {origin: o.origin ?? APP_ORIGIN}), "sec-fetch-site": o.site ?? "same-site", ...(o.cookie ? {cookie: `gg_refresh_YXBw=${o.cookie}`} : {})},
                body: new URLSearchParams(body),
            })
            const json = await res.json().catch(() => undefined) as Record<string, any> | undefined
            const setCookie = res.headers.getSetCookie().find(c => c.startsWith("gg_refresh_YXBw="))
            const cookie = setCookie?.split(";")[0].slice("gg_refresh_YXBw=".length)
            for (const value of [json?.access_token, cookie]) if (value) bearers.add(value)
            return {res, json, setCookie, cookie}
        }
        const refresh = (cookie?: string) => post("/oauth/browser/token", {grant_type: "refresh_token", client_id: "app", resource: API}, {cookie})

        test("the metadata names the browser endpoints beside the token endpoint", async () => {
            const meta = await (await fetch(`${ISSUER}/.well-known/oauth-authorization-server`)).json()
            expect(meta.gg_browser_token_endpoint).toBe(`${ISSUER}/oauth/browser/token`)
            expect(meta.gg_browser_logout_endpoint).toBe(`${ISSUER}/oauth/browser/logout`)
        })

        test("code and refresh keep the refresh token in an HttpOnly, SameSite=Strict cookie, never in the body", async () => {
            const signedIn = await post("/oauth/browser/token", await code())
            expect(signedIn.res.status).toBe(200)
            expect((await userToken.verify(signedIn.json!.access_token)).sub).toBe("alice")
            expect(signedIn.json!.refresh_token).toBeUndefined()
            expect(signedIn.res.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN)
            expect(signedIn.res.headers.get("access-control-allow-credentials")).toBe("true")
            expect(signedIn.setCookie).toMatch(/^gg_refresh_YXBw=[\w-]+; path=\/; expires=[^;]+; samesite=strict; httponly$/)
            expect(Date.parse(signedIn.setCookie!.match(/expires=([^;]+)/)![1]) - Date.now()).toBeGreaterThan(29 * 24 * 3600 * 1000)

            const refreshed = await refresh(signedIn.cookie)
            expect((await userToken.verify(refreshed.json!.access_token)).sub).toBe("alice")
            expect(refreshed.json!.refresh_token).toBeUndefined()
            expect(refreshed.cookie).toEqual(expect.any(String))
            expect(refreshed.cookie).not.toBe(signedIn.cookie)
        })

        test("over https (as the proxy forwards it) the cookie is __Host- and Secure", async () => {
            const res = await fetch(`${ISSUER}/oauth/browser/token`, {method: "POST", headers: {origin: APP_ORIGIN, "x-forwarded-proto": "https"}, body: new URLSearchParams(await code())})
            const setCookie = res.headers.getSetCookie()[0]
            bearers.add(setCookie.split(";")[0].split("=")[1])
            expect(setCookie).toMatch(/^__Host-gg_refresh_YXBw=[\w-]+; path=\/; expires=[^;]+; samesite=strict; secure; httponly$/)
        })

        test("a replayed cookie is reuse: refused, cleared, and the rotated one dies too", async () => {
            const {cookie} = await post("/oauth/browser/token", await code())
            const rotated = (await refresh(cookie)).cookie
            const replay = await refresh(cookie)
            expect(replay.json!.error).toBe("invalid_grant")
            expect(replay.setCookie).toContain("expires=Thu, 01 Jan 1970")
            expect((await refresh(rotated)).json!.error).toBe("invalid_grant")
        })

        test("a page-held refresh token is taken once and moves into the cookie", async () => {
            const {tokens} = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
            const moved = await post("/oauth/browser/token", {grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app", resource: API})
            expect(moved.json!.access_token).toEqual(expect.any(String))
            expect(moved.json!.refresh_token).toBeUndefined()
            expect((await refresh(moved.cookie)).json!.access_token).toEqual(expect.any(String))
        })

        test("without a cookie a refresh is invalid_grant", async () => {
            const res = await refresh()
            expect(res.res.status).toBe(400)
            expect(res.json!.error).toBe("invalid_grant")
        })

        test("only the client's own origin on the same site reaches the cookie; any other request is the plain endpoint", async () => {
            const {cookie} = await post("/oauth/browser/token", await code())
            for (const o of [{origin: "https://evil.example"}, {origin: "https://sibling.app.example"}, {origin: ""}, {origin: "null"}, {site: "cross-site"}, {site: "none"}]) {
                const plain = await post("/oauth/browser/token", {grant_type: "refresh_token", client_id: "app", resource: API}, {cookie, ...o})
                expect(plain.json!.error).toBe("invalid_request")
                expect(plain.setCookie).toBeUndefined()
            }
            expect((await refresh(cookie)).json!.access_token).toEqual(expect.any(String))
        })

        test("the app on another site than the server gets its refresh token in the body", async () => {
            const {tokens} = await signIn(new Browser(), "app", FIRST_PARTY_REDIRECT)
            const crossSite = await post("/oauth/browser/token", {grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app", resource: API}, {site: "cross-site"})
            expect(crossSite.json!.refresh_token).toEqual(expect.any(String))
            bearers.add(crossSite.json!.refresh_token)
            expect(crossSite.setCookie).toBeUndefined()
        })

        test("a dead token the page sent leaves the cookie alone", async () => {
            const {cookie} = await post("/oauth/browser/token", await code())
            const stale = await post("/oauth/browser/token", {grant_type: "refresh_token", refresh_token: "not-a-token", client_id: "app", resource: API}, {cookie})
            expect(stale.json!.error).toBe("invalid_grant")
            expect(stale.setCookie).toBeUndefined()
            expect((await refresh(cookie)).json!.access_token).toEqual(expect.any(String))
        })

        test("a failed code exchange leaves the cookie alone", async () => {
            const {cookie} = await post("/oauth/browser/token", await code())
            const used = await code()
            await post("/oauth/browser/token", used)
            const again = await post("/oauth/browser/token", used, {cookie})
            expect(again.json!.error).toBe("invalid_grant")
            expect(again.setCookie).toBeUndefined()
        })

        test("any other client gets the plain token endpoint: its refresh token in the body, no cookie", async () => {
            const clientId = await register()
            const {tokens} = await signIn(new Browser(), clientId, THIRD_PARTY_REDIRECT)
            const thirdParty = await post("/oauth/browser/token", {grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: clientId}, {origin: "https://claude.ai", site: "cross-site"})
            expect(thirdParty.json!.refresh_token).toEqual(expect.any(String))
            bearers.add(thirdParty.json!.refresh_token)
            expect(thirdParty.setCookie).toBeUndefined()
            expect(thirdParty.res.headers.get("access-control-allow-origin")).toBe("https://claude.ai")
        })

        test("logout revokes the cookie's token and clears the cookie", async () => {
            const {cookie} = await post("/oauth/browser/token", await code())
            const out = await post("/oauth/browser/logout", {client_id: "app"}, {cookie})
            expect(out.res.status).toBe(200)
            expect(out.setCookie).toContain("expires=Thu, 01 Jan 1970")
            expect((await refresh(cookie)).json!.error).toBe("invalid_grant")
        })
    })

    test("no stored row holds a bearer value, in its key or payload", async () => {
        const browser = new Browser()
        const {tokens} = await signIn(browser, "app", FIRST_PARTY_REDIRECT)
        await token({grant_type: "refresh_token", refresh_token: tokens.refreshToken!, client_id: "app"})
        // Left pending: its Interaction copies the login session, and its ticket is never redeemed.
        const pending = await browser.page(authorizeUrl("app", FIRST_PARTY_REDIRECT, pkce().challenge, {prompt: "login"}))
        bearers.add(new URL(await oauth.loginTicketUrl(pending.uid, "alice")).searchParams.get("ticket")!)
        const stored = [...dynamo.rows.values()].map(row => JSON.stringify(row))
        for (const bearer of bearers) expect(stored.filter(row => row.includes(bearer))).toEqual([])
    })
})

async function freePort(): Promise<number> {
    return await new Promise((resolve) => {
        const s = createServer().listen(0, () => {
            const p = (s.address() as {port: number}).port
            s.close(() => resolve(p))
        })
    })
}
