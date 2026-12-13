import {createHash} from "node:crypto"
import {defaultProvider} from "@aws-sdk/credential-provider-node"
import {GGResource, GGSecret} from "@grest-ts/config"
import {GGContextKey} from "@grest-ts/context"
import type {GGHttpClientWire, GGWireHandlerRegistration} from "@grest-ts/http"
import {GGLog} from "@grest-ts/logger"
import {IsObject, IsRecord, IsString, NOT_AUTHORIZED} from "@grest-ts/schema"
import type {AwsCredentialIdentity, AwsCredentialIdentityProvider} from "@smithy/types"
import {GGServiceIdentityWire, SERVICE_IDENTITY_HEADER as HEADER} from "./GGServiceIdentityWire"
import {identityProblem, parseAmzDate, parseAuthorization, principalArn, signIdentity, STS_BODY, stsErrorCode, stsRequestHeaders, stsUrl, type SignedIdentity, type StsHost} from "./sts"

const MINUTE = 60_000
// STS accepts a signature for 15 minutes; a caller re-signs well before, a verifier trusts one no longer.
const RESIGN_AFTER_MS = 5 * MINUTE
const ACCEPT_FOR_MS = 14 * MINUTE
const FUTURE_SKEW_MS = 5 * MINUTE
const STS_TIMEOUT_MS = 5_000
const MAX_CACHED = 10_000
// Anyone who reaches a verifying endpoint makes it ask STS: a bound on the asks pending at once, one for access keys a
// caller in `callers` signed with before and one for the rest, so forged signatures can't hold up a known caller.
const MAX_STS_ASKS = 64
const MAX_KNOWN_KEYS = 1_000
// STS's own trouble, worth a retry; any other error answer refuses the signature.
const RETRYABLE = new Set(["Throttling", "RequestLimitExceeded", "ServiceUnavailable", "InternalFailure"])

const IsStsHost = IsObject({region: IsString.nonEmpty, endpoint: IsString.orUndefined})
const IsCredentials = IsObject({accessKeyId: IsString, secretAccessKey: IsString})
const IsSignedIdentity = IsObject({authorization: IsString, amzDate: IsString, securityToken: IsString.orUndefined})

/** The caller of the current request, by its `callers` name, once a service-identity wire verified it. */
export const GG_SERVICE_CALLER = new GGContextKey<string>("serviceCaller", IsString)

/** A service's identity config: where STS is, optional fixed credentials, and who may call it. */
export class GGServiceIdentityConfig {

    public readonly sts: GGResource<typeof IsStsHost.infer>
    public readonly credentials: GGSecret<typeof IsCredentials.infer | undefined>
    public readonly callers: GGResource<Record<string, string> | undefined>

    constructor(name = "identity") {
        this.sts = new GGResource(
            `${name}/sts`,
            IsStsHost,
            "STS that callers sign for and this service checks callers with: its region, and an endpoint only for a local fake",
        )
        this.credentials = new GGSecret(
            `${name}/credentials`,
            IsCredentials.orUndefined,
            "Fixed AWS credentials this service signs as (local dev and tests); absent: the SDK's default chain (the instance role)",
        )
        this.callers = new GGResource(
            `${name}/callers`,
            IsRecord(IsString, IsString).orUndefined,
            "Who may call this service: IAM role ARN -> caller name. Absent or empty refuses every caller",
        )
    }
}

// A wire takes one .define() per process, and a runtime's compose() runs once per runtime instance.
const VERIFIED = new WeakMap<GGServiceIdentityWire, GGWireHandlerRegistration<VerifyDeps>>()

interface VerifyDeps {
    identity: GGServiceIdentity
    allow?: readonly string[]
}

/** Fixed identity values, for a client outside any runtime (a test's). */
export interface GGServiceIdentityValues {
    sts: typeof IsStsHost.infer
    credentials?: typeof IsCredentials.infer
    callers?: Record<string, string>
}

interface Signed {
    value: Promise<string>
    at: number
}

interface Verified {
    principal: Promise<string>
    until: number
}

/**
 * Service-to-service authentication by AWS IAM identity. A caller signs an STS `GetCallerIdentity` request for the
 * receiving service (its audience) and sends the signature; the receiver forwards it to its own STS endpoint, gets
 * the caller's role and looks it up in its `callers`. No secret is shared. One instance per runtime.
 */
export class GGServiceIdentity {

    readonly #sts: () => typeof IsStsHost.infer
    readonly #fixedCredentials: () => typeof IsCredentials.infer | undefined
    readonly #callers: () => Record<string, string> | undefined
    readonly #signed = new Map<string, Signed>()
    readonly #verified = new Map<string, Verified>()
    #provider: AwsCredentialIdentityProvider | undefined
    readonly #stsAsks = {known: 0, unknown: 0}
    readonly #knownKeys = new Set<string>()

    /** Reads `config` on each use, so it may be built before the config store is live. */
    constructor(config: GGServiceIdentityConfig | GGServiceIdentityValues) {
        if (config instanceof GGServiceIdentityConfig) {
            this.#sts = () => config.sts.get()
            this.#fixedCredentials = () => config.credentials.reveal()
            this.#callers = () => config.callers.get()
        } else {
            this.#sts = () => config.sts
            this.#fixedCredentials = () => config.credentials
            this.#callers = () => config.callers
        }
    }

    /** For a client's `wires`: signs each call as this service, for the wire's audience. */
    public attach(wire: GGServiceIdentityWire): GGHttpClientWire {
        return {wire, value: () => this.sign(wire.audience)}
    }

    /** The wire's server half for this runtime: refuses any caller not in `allow` (names from `callers`); without
     *  `allow`, every caller `callers` names. */
    public verify(wire: GGServiceIdentityWire, allow?: readonly string[]): void {
        let registration = VERIFIED.get(wire)
        if (!registration) {
            registration = defineVerify(wire)
            VERIFIED.set(wire, registration)
        }
        registration.create({identity: this, allow})
    }

    /** This service's signed identity for `audience`, as the header carries it. */
    public sign(audience: string): Promise<string> {
        const cached = this.#signed.get(audience)
        if (cached && Date.now() - cached.at < RESIGN_AFTER_MS) return cached.value
        const at = Date.now()
        const value = this.#credentials()
            .then(credentials => signIdentity(this.#sts(), credentials, audience, new Date(at)))
            .then(identity => Buffer.from(JSON.stringify(identity)).toString("base64url"))
        const entry = {value, at}
        this.#signed.set(audience, entry)
        value.catch(() => {
            if (this.#signed.get(audience) === entry) this.#signed.delete(audience)
        })
        return value
    }

    /** The caller name of a signed identity sent to `audience`. Throws NOT_AUTHORIZED for anything STS or `callers` refuse. */
    public async callerOf(header: string, audience: string): Promise<string> {
        const principal = await this.#principalOf(header, audience)
        const callers = this.#callers() ?? {}
        const name = Object.hasOwn(callers, principal) ? callers[principal] : undefined
        if (name === undefined) {
            GGLog.warn("GGServiceIdentity", "Call from a role that isn't a caller", {audience, principal})
            throw new NOT_AUTHORIZED({debugMessage: "Not a caller"})
        }
        const accessKeyId = accessKeyOf(decode(header))
        if (!this.#knownKeys.has(accessKeyId)) {
            if (this.#knownKeys.size >= MAX_KNOWN_KEYS) this.#knownKeys.clear()
            this.#knownKeys.add(accessKeyId)
        }
        return name
    }

    async #credentials(): Promise<AwsCredentialIdentity> {
        const fixed = this.#fixedCredentials()
        if (fixed) return fixed
        this.#provider ??= defaultProvider()
        return this.#provider()
    }

    #principalOf(header: string, audience: string): Promise<string> {
        const key = createHash("sha256").update(audience).update("\n").update(header).digest("base64")
        const now = Date.now()
        const cached = this.#verified.get(key)
        if (cached && now < cached.until) return cached.principal
        const identity = decode(header)
        const signedAt = parseAmzDate(identity.amzDate)
        if (signedAt === undefined || now - signedAt > ACCEPT_FOR_MS || signedAt - now > FUTURE_SKEW_MS) {
            throw refuse(audience, "signature too old or from the future")
        }
        const sts = this.#sts()
        const problem = identityProblem(identity, sts.region)
        if (problem) throw refuse(audience, problem)

        const pool = this.#knownKeys.has(accessKeyOf(identity)) ? "known" : "unknown"
        if (this.#stsAsks[pool] >= MAX_STS_ASKS) throw new Error(`${MAX_STS_ASKS} signatures already wait on STS`)
        this.#stsAsks[pool]++
        const principal = askSts(sts, identity, audience)
        this.#remember(key, {principal, until: signedAt + ACCEPT_FOR_MS}, now)
        principal.then(() => { this.#stsAsks[pool]-- }, () => {
            this.#stsAsks[pool]--
            this.#verified.delete(key)
        })
        return principal
    }

    #remember(key: string, entry: Verified, now: number): void {
        if (this.#verified.size >= MAX_CACHED) {
            for (const [k, v] of this.#verified) if (v.until <= now) this.#verified.delete(k)
            for (const oldest of this.#verified.keys()) {
                if (this.#verified.size < MAX_CACHED) break
                this.#verified.delete(oldest)
            }
        }
        this.#verified.set(key, entry)
    }
}

function defineVerify(wire: GGServiceIdentityWire): GGWireHandlerRegistration<VerifyDeps> {
    const {audience} = wire
    return wire.define(({identity, allow}: VerifyDeps) => ({
        process: async () => {
            const header = wire.get()
            if (!header) {
                GGLog.warn("GGServiceIdentity", `Call without ${HEADER}`, {audience})
                throw new NOT_AUTHORIZED({debugMessage: `Missing ${HEADER}`})
            }
            const caller = await identity.callerOf(header, audience)
            if (allow && !allow.includes(caller)) {
                GGLog.warn("GGServiceIdentity", "Caller not allowed here", {audience, wire: wire.name, caller})
                throw new NOT_AUTHORIZED({debugMessage: `${caller} may not call this`})
            }
            GG_SERVICE_CALLER.set(caller)
        },
    }))
}

const accessKeyOf = (identity: SignedIdentity): string => parseAuthorization(identity.authorization)?.accessKeyId ?? ""

function decode(header: string): SignedIdentity {
    let parsed: unknown
    try {
        parsed = JSON.parse(Buffer.from(header, "base64url").toString("utf8"))
    } catch {
        throw new NOT_AUTHORIZED({debugMessage: `Malformed ${HEADER}`})
    }
    if (!IsSignedIdentity.is(parsed)) throw new NOT_AUTHORIZED({debugMessage: `Malformed ${HEADER}`})
    return parsed
}

function refuse(audience: string, reason: string): InstanceType<typeof NOT_AUTHORIZED> {
    GGLog.warn("GGServiceIdentity", "Refused a signed identity", {audience, reason})
    return new NOT_AUTHORIZED({debugMessage: `Invalid ${HEADER}: ${reason}`})
}

const IsStsAnswer = IsObject({
    GetCallerIdentityResponse: IsObject({GetCallerIdentityResult: IsObject({Arn: IsString})}),
})

// Always this service's own STS endpoint: a caller never chooses where its signature is sent.
async function askSts(sts: StsHost, identity: SignedIdentity, audience: string): Promise<string> {
    const response = await fetch(stsUrl(sts), {
        method: "POST",
        headers: stsRequestHeaders(identity, audience),
        body: STS_BODY,
        redirect: "error",
        signal: AbortSignal.timeout(STS_TIMEOUT_MS),
    })
    const text = await response.text()
    if (!response.ok) {
        const code = stsErrorCode(text)
        if (response.status >= 500 || (code !== undefined && RETRYABLE.has(code))) {
            throw new Error(`STS answered ${response.status}: ${text.slice(0, 200)}`)
        }
        throw refuse(audience, `STS answered ${response.status} ${code ?? ""}`)
    }
    const answer: unknown = JSON.parse(text)
    if (!IsStsAnswer.is(answer)) throw new Error(`Unexpected STS answer: ${text.slice(0, 200)}`)
    return principalArn(answer.GetCallerIdentityResponse.GetCallerIdentityResult.Arn)
}
