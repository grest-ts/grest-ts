import {definePackage} from "#scripts/packager/definePackage";

definePackage({
    name: "@grest-ts/service-auth-aws",
    description: "Service-to-service authentication for grest-ts by AWS IAM identity: a caller proves its role with a signed STS GetCallerIdentity, no shared secret",
    keywords: ["auth", "service-to-service", "aws", "iam", "sts", "internal-api"],
    targets: {node: true, browser: true},
    publishToNpm: true,
    customExports: {
        "./fake-sts-setup": "./src/fakeStsSetup.ts"
    },
    hasTests: true,
    dependencies: {
        "@aws-sdk/credential-provider-node": "^3.972.0",
        "@smithy/signature-v4": "^5.7.0",
        "@smithy/types": "^4.0.0"
    }
})
