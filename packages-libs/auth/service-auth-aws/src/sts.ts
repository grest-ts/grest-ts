import {createHash, createHmac} from "node:crypto"
import {SignatureV4} from "@smithy/signature-v4"
import type {AwsCredentialIdentity, Checksum, SourceData} from "@smithy/types"

export const STS_BODY = "Action=GetCallerIdentity&Version=2011-06-15"
export const AUDIENCE_HEADER = "x-gg-audience"
const CONTENT_TYPE = "application/x-www-form-urlencoded; charset=utf-8"
// What a caller may sign: exactly what the verifier rebuilds. Anything else would fail at STS anyway, but
// refusing it here keeps a caller from making the verifier forward headers it never meant to send.
const SIGNABLE = new Set(["content-type", "host", "x-amz-date", "x-amz-security-token", AUDIENCE_HEADER])
const REQUIRED_SIGNED = ["host", "x-amz-date", AUDIENCE_HEADER]

/** Where STS is: `region` always, `endpoint` only to point at another STS (a local fake). Both sides must agree. */
export interface StsHost {
    region: string
    endpoint?: string
}

/** The signed request's parts a caller sends; the verifier rebuilds the rest itself. */
export interface SignedIdentity {
    authorization: string
    amzDate: string
    securityToken?: string
}

export function stsUrl(sts: StsHost): URL {
    return new URL(sts.endpoint ?? `https://sts.${sts.region}.amazonaws.com/`)
}

class Sha256 implements Checksum {
    readonly #hash
    constructor(secret?: SourceData) {
        this.#hash = secret === undefined ? createHash("sha256") : createHmac("sha256", toBuffer(secret))
    }
    update(data: Uint8Array): void {
        this.#hash.update(data)
    }
    async digest(): Promise<Uint8Array> {
        return this.#hash.digest()
    }
    reset(): void {
        throw new Error("Sha256 is single-use")
    }
}

function toBuffer(data: SourceData): Buffer {
    if (typeof data === "string") return Buffer.from(data, "utf8")
    if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    return Buffer.from(data)
}

/** Signs GetCallerIdentity for `audience`, as of `at`. */
export async function signIdentity(
    sts: StsHost,
    credentials: AwsCredentialIdentity,
    audience: string,
    at: Date = new Date(),
): Promise<SignedIdentity> {
    const url = stsUrl(sts)
    const signer = new SignatureV4({service: "sts", region: sts.region, credentials, sha256: Sha256, applyChecksum: false})
    const signed = await signer.sign({
        method: "POST",
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port === "" ? undefined : Number(url.port),
        path: url.pathname,
        query: {},
        headers: {"host": url.host, "content-type": CONTENT_TYPE, [AUDIENCE_HEADER]: audience},
        body: STS_BODY,
    }, {signingDate: at})
    return {
        authorization: signed.headers["authorization"],
        amzDate: signed.headers["x-amz-date"],
        ...signed.headers["x-amz-security-token"] !== undefined && {securityToken: signed.headers["x-amz-security-token"]},
    }
}

/** The headers of the GetCallerIdentity request `identity` signed for `audience`, to send to `stsUrl`. */
export function stsRequestHeaders(identity: SignedIdentity, audience: string): Record<string, string> {
    return {
        "accept": "application/json",
        "content-type": CONTENT_TYPE,
        "authorization": identity.authorization,
        "x-amz-date": identity.amzDate,
        ...identity.securityToken !== undefined && {"x-amz-security-token": identity.securityToken},
        [AUDIENCE_HEADER]: audience,
    }
}

export interface ParsedAuthorization {
    accessKeyId: string
    date: string
    region: string
    service: string
    signedHeaders: string[]
}

const AUTHORIZATION = /^AWS4-HMAC-SHA256 Credential=([^/,\s]+)\/(\d{8})\/([a-z0-9-]+)\/([a-z0-9-]+)\/aws4_request, ?SignedHeaders=([a-z0-9;-]+), ?Signature=[0-9a-f]{64}$/

export function parseAuthorization(authorization: string): ParsedAuthorization | undefined {
    const m = AUTHORIZATION.exec(authorization)
    if (!m) return undefined
    return {accessKeyId: m[1], date: m[2], region: m[3], service: m[4], signedHeaders: m[5].split(";")}
}

const AMZ_DATE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/

export function parseAmzDate(amzDate: string): number | undefined {
    const m = AMZ_DATE.exec(amzDate)
    if (!m) return undefined
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
}

/** Why a signed identity can't be what a verifier in `region` expects for `audience`, or undefined when it can. */
export function identityProblem(identity: SignedIdentity, region: string): string | undefined {
    const auth = parseAuthorization(identity.authorization)
    if (!auth) return "malformed authorization"
    if (auth.service !== "sts") return `signed for ${auth.service}, not sts`
    if (auth.region !== region) return `signed for region ${auth.region}, not ${region}`
    if (auth.date !== identity.amzDate.slice(0, 8)) return "credential date differs from x-amz-date"
    const signed = new Set(auth.signedHeaders)
    for (const header of REQUIRED_SIGNED) {
        if (!signed.has(header)) return `${header} is not signed`
    }
    for (const header of signed) {
        if (!SIGNABLE.has(header)) return `unexpected signed header ${header}`
    }
    if (signed.has("x-amz-security-token") !== (identity.securityToken !== undefined)) return "security token not signed as sent"
    return undefined
}

const ASSUMED_ROLE = /^arn:(aws[a-z-]*):sts::(\d{12}):assumed-role\/([\w+=,.@-]+)\/[\w+=,.@-]+$/

/** The IAM role an assumed-role session ARN belongs to; any other ARN as it is. */
export function principalArn(callerArn: string): string {
    const m = ASSUMED_ROLE.exec(callerArn)
    return m ? `arn:${m[1]}:iam::${m[2]}:role/${m[3]}` : callerArn
}

// STS's own trouble, worth a retry; any other error answer refuses the signature.
const RETRYABLE = new Set(["Throttling", "RequestLimitExceeded", "ServiceUnavailable", "InternalFailure"])

/** Whether an STS error answer is STS's own trouble (a retry may pass) rather than a refusal of the signature. */
export function stsRetryable(status: number, text: string): boolean {
    if (status >= 500 || status === 429) return true
    const code = stsErrorCode(text)
    return code !== undefined && RETRYABLE.has(code)
}

/** The error code of an STS error answer, JSON (`Accept: application/json`) or XML. */
export function stsErrorCode(text: string): string | undefined {
    const json = /"Code"\s*:\s*"([^"]+)"/.exec(text)
    return json?.[1] ?? /<Code>([^<]+)<\/Code>/.exec(text)?.[1]
}
