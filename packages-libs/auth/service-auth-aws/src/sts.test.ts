import {identityProblem, parseAmzDate, principalArn, signIdentity, stsErrorCode, stsRetryable, type SignedIdentity} from "./sts"

const credentials = {accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret"}
const sts = {region: "eu-north-1"}
const at = new Date(Date.UTC(2026, 11, 13, 12, 0, 0))

describe("signIdentity", () => {
    test("signs host, date and audience for sts in the region, and nothing else", async () => {
        const signed = await signIdentity(sts, credentials, "fleet", at)
        expect(signed.amzDate).toBe("20261213T120000Z")
        expect(signed.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261213\/eu-north-1\/sts\/aws4_request, ?SignedHeaders=content-type;host;x-amz-date;x-gg-audience, ?Signature=[0-9a-f]{64}$/)
        expect(signed.securityToken).toBeUndefined()
        expect(identityProblem(signed, "eu-north-1")).toBeUndefined()
    })

    test("signs the session token of temporary credentials", async () => {
        const signed = await signIdentity(sts, {...credentials, sessionToken: "token"}, "fleet", at)
        expect(signed.securityToken).toBe("token")
        expect(signed.authorization).toContain("x-amz-security-token")
        expect(identityProblem(signed, "eu-north-1")).toBeUndefined()
    })

    test("another audience gives another signature", async () => {
        const fleet = await signIdentity(sts, credentials, "fleet", at)
        const bosun = await signIdentity(sts, credentials, "bosun", at)
        expect(fleet.authorization).not.toBe(bosun.authorization)
    })
})

describe("identityProblem", () => {
    const valid = async (): Promise<SignedIdentity> => await signIdentity(sts, credentials, "fleet", at)
    const signature = `Signature=${"a".repeat(64)}`
    const withAuthorization = (authorization: string): SignedIdentity => ({authorization, amzDate: "20261213T120000Z"})

    test("refuses another region", async () => {
        expect(identityProblem(await valid(), "eu-west-1")).toMatch(/region/)
    })

    test("refuses another service", () => {
        expect(identityProblem(withAuthorization(`AWS4-HMAC-SHA256 Credential=AKIA/20261213/eu-north-1/s3/aws4_request, SignedHeaders=host;x-amz-date;x-gg-audience, ${signature}`), "eu-north-1"))
            .toMatch(/s3/)
    })

    test("refuses an unsigned audience", () => {
        expect(identityProblem(withAuthorization(`AWS4-HMAC-SHA256 Credential=AKIA/20261213/eu-north-1/sts/aws4_request, SignedHeaders=host;x-amz-date, ${signature}`), "eu-north-1"))
            .toMatch(/x-gg-audience is not signed/)
    })

    test("refuses a header it would not forward", () => {
        expect(identityProblem(withAuthorization(`AWS4-HMAC-SHA256 Credential=AKIA/20261213/eu-north-1/sts/aws4_request, SignedHeaders=host;x-amz-date;x-forwarded-for;x-gg-audience, ${signature}`), "eu-north-1"))
            .toMatch(/x-forwarded-for/)
    })

    test("refuses a security token that wasn't signed, or a signed one that wasn't sent", async () => {
        expect(identityProblem({...await valid(), securityToken: "token"}, "eu-north-1")).toMatch(/security token/)
        const temporary = await signIdentity(sts, {...credentials, sessionToken: "token"}, "fleet", at)
        expect(identityProblem({authorization: temporary.authorization, amzDate: temporary.amzDate}, "eu-north-1")).toMatch(/security token/)
    })

    test("refuses a credential date other than the signing date", async () => {
        expect(identityProblem({...await valid(), amzDate: "20261214T000000Z"}, "eu-north-1")).toMatch(/date/)
    })

    test("refuses a malformed authorization", () => {
        expect(identityProblem(withAuthorization("Bearer x"), "eu-north-1")).toMatch(/malformed/)
    })
})

describe("parseAmzDate", () => {
    test("reads the SigV4 timestamp as UTC", () => {
        expect(parseAmzDate("20261213T120000Z")).toBe(at.getTime())
        expect(parseAmzDate("2026-12-13T12:00:00Z")).toBeUndefined()
    })
})

describe("principalArn", () => {
    test("an assumed-role session is its role", () => {
        expect(principalArn("arn:aws:sts::123456789012:assumed-role/web-role/i-0abc")).toBe("arn:aws:iam::123456789012:role/web-role")
        expect(principalArn("arn:aws-cn:sts::123456789012:assumed-role/r/s")).toBe("arn:aws-cn:iam::123456789012:role/r")
    })

    test("any other principal stays as it is", () => {
        expect(principalArn("arn:aws:iam::123456789012:user/ci")).toBe("arn:aws:iam::123456789012:user/ci")
    })
})

describe("stsErrorCode", () => {
    test("reads the code of a JSON or an XML error answer", () => {
        expect(stsErrorCode(`{"Error":{"Code":"Throttling","Message":"Rate exceeded","Type":"Sender"},"RequestId":"r"}`)).toBe("Throttling")
        expect(stsErrorCode("<ErrorResponse><Error><Type>Sender</Type><Code>SignatureDoesNotMatch</Code></Error></ErrorResponse>"))
            .toBe("SignatureDoesNotMatch")
        expect(stsErrorCode("Service Unavailable")).toBeUndefined()
    })
})

describe("stsRetryable", () => {
    test("STS's own trouble is retryable; a refusal of the signature isn't", () => {
        expect(stsRetryable(400, `{"Error":{"Code":"Throttling"}}`)).toBe(true)
        expect(stsRetryable(503, "")).toBe(true)
        expect(stsRetryable(429, "Too Many Requests")).toBe(true)
        expect(stsRetryable(403, `{"Error":{"Code":"SignatureDoesNotMatch"}}`)).toBe(false)
        expect(stsRetryable(403, `{"Error":{"Code":"InvalidClientTokenId"}}`)).toBe(false)
        expect(stsRetryable(400, "Bad Request")).toBe(false)
    })
})
