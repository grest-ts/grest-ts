import {createServer, type IncomingMessage, type Server} from "node:http"
import type {AddressInfo} from "node:net"
import {AUDIENCE_HEADER, parseAmzDate, parseAuthorization, signIdentity, STS_BODY} from "./sts"

/** An identity the fake answers for: credentials a service signs with, and the ARN STS would return for them. */
export interface GGFakeStsIdentity {
    accessKeyId: string
    secretAccessKey: string
    /** E.g. `arn:aws:sts::000000000000:assumed-role/hub-role/i-local`. */
    arn: string
}

export interface GGFakeStsOptions {
    identities: readonly GGFakeStsIdentity[]
    region: string
    /** Default: a free port on 127.0.0.1. */
    port?: number
    host?: string
}

/**
 * A local STS that answers `GetCallerIdentity` for known fake credentials, for local dev and tests. It checks each
 * signature as STS does, so a wrong audience, body or region fails here too. Never point a deployment at it.
 */
export class GGFakeSts {

    /** Deterministic fake credentials for `role`, the session ARN the fake answers with, and the role ARN `callers` names. */
    public static identityFor(role: string, account = "000000000000"): GGFakeStsIdentity & {roleArn: string} {
        return {
            accessKeyId: `AKIAFAKE${role.toUpperCase().replace(/[^A-Z0-9]/g, "")}`,
            secretAccessKey: `fake-${role}-secret`,
            arn: `arn:aws:sts::${account}:assumed-role/${role}/fake`,
            roleArn: `arn:aws:iam::${account}:role/${role}`,
        }
    }

    /** Starts it; `endpoint` is what both callers' and receivers' `sts.endpoint` must name. */
    public static async start(options: GGFakeStsOptions): Promise<GGFakeSts> {
        const byKey = new Map(options.identities.map(i => [i.accessKeyId, i]))
        let fake: GGFakeSts | undefined
        const server = createServer((request, response) => {
            if (fake) fake.requests++
            readBody(request).then(async body => {
                const answer = await answerFor(request, body, byKey, options.region)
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
        fake = new GGFakeSts(server, `http://${host}:${(server.address() as AddressInfo).port}/`)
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

async function answerFor(request: IncomingMessage, body: string, byKey: Map<string, GGFakeStsIdentity>, region: string): Promise<Answer> {
    if (request.method !== "POST" || body !== STS_BODY) return {status: 400, body: {Error: {Code: "InvalidAction"}}}
    const header = (name: string): string | undefined => {
        const value = request.headers[name]
        return Array.isArray(value) ? value[0] : value
    }
    const authorization = header("authorization") ?? ""
    const amzDate = header("x-amz-date") ?? ""
    const auth = parseAuthorization(authorization)
    if (!auth || auth.region !== region || auth.service !== "sts") return denied("Malformed or misdirected signature")
    const identity = byKey.get(auth.accessKeyId)
    if (!identity) return {status: 403, body: {Error: {Code: "InvalidClientTokenId"}}}
    const at = parseAmzDate(amzDate)
    if (at === undefined || Math.abs(Date.now() - at) > 15 * 60_000) return denied("Signature expired")

    // Re-sign what arrived with the identity's secret: the same signature means the caller signed this very request.
    const expected = await signIdentity(
        {region, endpoint: `http://${header("host") ?? ""}/`},
        {accessKeyId: identity.accessKeyId, secretAccessKey: identity.secretAccessKey},
        header(AUDIENCE_HEADER) ?? "",
        new Date(at),
    )
    if (expected.authorization !== authorization) return denied("The request signature does not match")
    return {status: 200, body: {GetCallerIdentityResponse: {GetCallerIdentityResult: {Arn: identity.arn, Account: identity.arn.split(":")[4]}}}}
}

function readBody(request: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = []
        request.on("data", (chunk: Buffer) => chunks.push(chunk))
        request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
        request.on("error", reject)
    })
}
