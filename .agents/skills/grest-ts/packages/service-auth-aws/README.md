<!-- GREST-TS-BANNER-START -->
> Part of the [grest-ts](https://github.com/grest-ts/grest-ts) framework.
> [Documentation](https://github.com/grest-ts/grest-ts#readme) | [All packages](https://github.com/grest-ts/grest-ts#package-reference)
<!-- GREST-TS-BANNER-END -->


# @grest-ts/service-auth-aws

Authentication between your own services by their AWS IAM identity, with no shared secret. A caller signs an STS
`GetCallerIdentity` request with its own credentials (on EC2, ECS or Lambda: its role) and sends the signature in a
header. The receiving service forwards it to STS, which answers with the caller's role, and looks that role up in
its `callers`. AWS rotates the credentials; there is nothing to create, copy or rotate yourself.

For a secret both sides share, use [`@grest-ts/service-auth`](../service-auth/README.md) instead. Keep internal
APIs off public hosts with its `GGInternalOnly` either way.

## 1. Declare the wire and use it on the internal schema

The wire names its **audience**: the service that serves the API. A caller signs for exactly that audience, so a
signature one service receives can't be replayed to another.

```ts
// api package (browser-safe)
import {GGServiceIdentityWire} from "@grest-ts/service-auth-aws"

export const FLEET_IDENTITY = new GGServiceIdentityWire("fleet")

export const FleetApi = new GGHttpSchema({
    contract: FleetApiContract,
    pathPrefix: "internal/fleet",
    use: [GGInternalOnly, FLEET_IDENTITY],
    routes: {...},
})
```

A service with several internal APIs gives each its own wire, with a name to tell them apart:
`new GGServiceIdentityWire("hub", "hub-callbacks")`.

## 2. Config

Each service has a `GGServiceIdentityConfig` in its `GGConfig`:

```ts
export const FleetConfig = GGConfig.define("/fleet/", () => ({
    identity: new GGServiceIdentityConfig(),   // identity/sts, identity/credentials, identity/callers
}))
```

- `identity/sts` (resource): `{region}`, the region both sides sign and verify in; `endpoint` only for a local fake.
- `identity/callers` (resource, receivers only): IAM role ARN → caller name, e.g.
  `{"arn:aws:iam::123456789012:role/hub-role": "hub"}`. Absent or empty refuses every caller.
- `identity/credentials` (secret, optional): fixed keys to sign with, for local dev and tests. Absent: the SDK's
  default chain, i.e. the instance role in AWS.

## 3. Runtime — verify and attach

One `GGServiceIdentity` per runtime:

```ts
protected compose(): void {
    const identity = new GGServiceIdentity(FleetConfig.identity)
    identity.verify(FLEET_IDENTITY, ["hub", "bosun"])   // only these callers' names, from identity/callers

    const hub = HubApi.createClient({wires: [identity.attach(HUB_IDENTITY)]})
    new GGHttp(new GGHttpServer()).http(FleetApi, new FleetService(hub))
}
```

In a handler, `GG_SERVICE_CALLER.get()` is the verified caller's name.

A call is refused with `NOT_AUTHORIZED` when the header is missing or malformed, the signature is older than
14 minutes, it was signed for another region, service or audience, it signs headers the verifier doesn't send,
STS rejects it, or the role isn't in `callers` or not allowed on this wire. If STS can't be reached or fails some
other way (`Throttling`, a 429 or 5xx), or 64 signatures already wait on it, the call fails with `SERVER_ERROR`, and
the caller may retry.

- **Keep internal APIs on a network only your services reach.** Anyone who reaches a verifying endpoint can make it
  ask STS, and a flood of forged signatures fills its 64 waits, so real callers' new signatures fail until it stops.
- **Where the signature goes**: always the receiver's own `identity/sts`, never a host the caller names.
- **Cost**: a caller re-signs each audience every 5 minutes, and a receiver asks STS once per signature, so it makes
  about one STS call per caller per 5 minutes. `sts:GetCallerIdentity` needs no IAM permission, but the receiver must
  be able to reach STS.
- **Identity is the role**: instances that share a role are one caller.

## 4. Local dev and tests

`GGFakeSts` answers `GetCallerIdentity` for the fake credentials of any role, and checks each signature as STS does.
`GGFakeSts.local(role, callers?)` gives a service's identity values on it: sign as `role`, admit `callers`
(role → caller name):

```ts
// local config
identity: GGFakeSts.local("fleet", {"hub-role": "hub"}),
// a test client outside any runtime
const hub = new GGServiceIdentity(GGFakeSts.local("hub-role"))
FleetApi.createClient({wires: [hub.attach(FLEET_IDENTITY)]})
```

`local` names the fake at `GG_FAKE_STS` (`GGFakeSts.ENDPOINT_ENV`), default `http://localhost:4599/`. Local dev
starts one there (`GGFakeSts.start({port: 4599})`); tests add `"@grest-ts/service-auth-aws/fake-sts-setup"` to
vitest's `globalSetup`, which starts one on a free port and sets the variable before the workers start.
[`examples/grest-test/test/service-identity.test.ts`](https://github.com/grest-ts/grest-ts/blob/dev/examples/grest-test/test/service-identity.test.ts)
covers both halves end to end.

## Reference

`GGServiceIdentityWire(audience, name?)` (node and browser): the header wire of an internal API.

`GGServiceIdentity(config | values)` (node only), one per runtime, or with fixed `{sts, credentials?, callers?}`:
- `verify(wire, allow?)`: the wire's server half; refuses callers not named in `allow`, or, without it, not in `callers`.
- `attach(wire)` → a `GGHttpClientWire` that signs each call for the wire's audience.
- `sign(audience)` / `callerOf(header, audience)`: the two halves, for a transport other than HTTP.

`GGServiceIdentityConfig(name = "identity")`, `GG_SERVICE_CALLER`, `GGFakeSts.start({port?, host?})` →
`{endpoint, requests, close()}`, `GGFakeSts.local(role, callers?)`, `GGFakeSts.identityFor(role)` (its fake keys,
session ARN and `roleArn`).
