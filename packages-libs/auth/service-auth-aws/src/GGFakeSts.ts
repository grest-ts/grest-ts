import {createServer, type IncomingMessage, type Server} from "node:http"
import type {AddressInfo} from "node:net"
import type {GGServiceIdentityValues} from "./GGServiceIdentity"
import {AUDIENCE_HEADER, parseAmzDate, parseAuthorization, signIdentity, STS_BODY} from "./sts"

const KEY_PREFIX = "fake-"
const ACCOUNT = "000000000000"

/** A role's fake credentials, the session ARN the fake answers with for them, and the role ARN `callers` names. */
export interface GGFakeStsIdentity {
    accessKeyId: string
    secretAccessKey: string
    arn: string
    roleArn: string
}

export interface GGFakeStsOptions {
    /** Default: a free port. */
    port?: number
    /** Default: 127.0.0.1. */
    host?: string
}

/**
 * A local STS that answers `GetCallerIdentity` for the fake credentials of any role (`identityFor`), for local dev
 * and tests. It checks each signature as STS does, so a wrong audience, body or region fails here too. Never point a
 * deployment at it.
 */
export class GGFakeSts {

    public static readonly REGION = "eu-local-1"
    /** The fake's endpoint for `local()`; unset: http://localhost:4599/. `setup` (`./fake-sts-setup`) sets it. */
    public static readonly ENDPOINT_ENV = "GG_FAKE_STS"

    /** Deterministic fake credentials for `role`: the fake knows them without being told. */
    public static identityFor(role: string): GGFakeStsIdentity {
        return {
            accessKeyId: `${KEY_PREFIX}${role}`,
            secretAccessKey: `fake-${role}-secret`,
            arn: `arn:aws:sts::${ACCOUNT}:assumed-role/${role}/fake`,
            roleArn: `arn:aws:iam::${ACCOUNT}:role/${role}`,
        }
    }

    /** Identity values for local dev and tests: sign as `role` on the fake at `ENDPOINT_ENV`, and admit `callers`
     *  (role → caller name). */
    public static local(role: string, callers: Record<string, string> = {}): GGServiceIdentityValues {
        const {accessKeyId, secretAccessKey} = GGFakeSts.identityFor(role)
        return {
            sts: {region: GGFakeSts.REGION, endpoint: process.env[GGFakeSts.ENDPOINT_ENV] ?? "http://localhost:4599/"},
            credentials: {accessKeyId, secretAccessKey},
            callers: Object.fromEntries(Object.entries(callers).map(([r, name]) => [GGFakeSts.identityFor(r).roleArn, name])),
        }
    }

    /** Starts it in `REGION`; `endpoint` is what both callers' and receivers' `sts.endpoint` must name. */
    public static async start(options: GGFakeStsOptions = {}): Promise<GGFakeSts> {
        let fake: GGFakeSts | undefined
        const server = createServer((request, response) => {
            if (fake) fake.requests++
            readBody(request).then(async body => {
                const answer = await answerFor(request, body)
                response.writeHead(answer.status, {"content-type": "application/json"})
                response.end(JSON.stringify(answer.body))
            }).catch((err: unknown) => {
                response.writeHead(500, {"content-type": "application/json"})
                response.end(JSON.stringify({Error: {Code: "InternalFailure", Message: (err as Error).message}}))
            })
        })
        const host = options.host ?? "127.0.0.1"
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject)
            server.listen(options.port ?? 0, host, resolve)
        })
        const port = (server.address() as AddressInfo).port
        const reachable = host === "::" ? "localhost" : host === "0.0.0.0" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host
        fake = new GGFakeSts(server, `http://${reachable}:${port}/`)
        return fake
    }

    public readonly endpoint: string
    /** GetCallerIdentity requests answered so far, to see a verifier's cache at work. */
    public requests = 0
    readonly #server: Server

    private constructor(server: Server, endpoint: string) {
        this.#server = server
        this.endpoint = endpoint
    }

    public close(): Promise<void> {
        return new Promise((resolve, reject) => this.#server.close(err => err ? reject(err) : resolve()))
    }
}

interface Answer {
    status: number
    body: unknown
}

const denied = (message: string): Answer => ({status: 403, body: {Error: {Code: "SignatureDoesNotMatch", Message: message}}})

async function answerFor(request: IncomingMessage, body: string): Promise<Answer> {
    const region = GGFakeSts.REGION
    if (request.method !== "POST" || body !== STS_BODY) return {status: 400, body: {Error: {Code: "InvalidAction"}}}
    const header = (name: string): string | undefined => {
        const value = request.headers[name]
        return Array.isArray(value) ? value[0] : value
    }
    const authorization = header("authorization") ?? ""
    const amzDate = header("x-amz-date") ?? ""
    const auth = parseAuthorization(authorization)
    if (!auth || auth.region !== region || auth.service !== "sts") return denied("Malformed or misdirected signature")
    if (!auth.accessKeyId.startsWith(KEY_PREFIX)) return {status: 403, body: {Error: {Code: "InvalidClientTokenId"}}}
    const identity = GGFakeSts.identityFor(auth.accessKeyId.slice(KEY_PREFIX.length))
    // No expiry check, unlike STS: a test's fake clock doesn't reach this process, and a verifier refuses old
    // signatures itself, by its own clock.
    const at = parseAmzDate(amzDate)
    if (at === undefined) return denied("Malformed x-amz-date")

    // Re-sign what arrived with the identity's secret: the same signature means the caller signed this very request.
    const expected = await signIdentity(
        {region, endpoint: `http://${header("host") ?? ""}/`},
        identity,
        header(AUDIENCE_HEADER) ?? "",
        new Date(at),
    )
    if (expected.authorization !== authorization) return denied("The request signature does not match")
    return {status: 200, body: {GetCallerIdentityResponse: {GetCallerIdentityResult: {Arn: identity.arn, Account: ACCOUNT}}}}
}

function readBody(request: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = []
        request.on("data", (chunk: Buffer) => chunks.push(chunk))
        request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
        request.on("error", reject)
    })
}
