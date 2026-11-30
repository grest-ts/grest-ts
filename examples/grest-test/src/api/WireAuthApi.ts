import {GGRpc, GGHeader, GGHttpSchema, GGWireAlternatives} from "@grest-ts/http"
import {GGWebSocketSchema} from "@grest-ts/websocket"
import {GGContractClass, GG_NO_PERMISSIONS, IsArray, IsEnum, IsObject, IsString, NOT_AUTHORIZED, GGDuplexContract} from "@grest-ts/schema"
import {enumOf, type Values} from "@grest-ts/common"

export const WirePermission = enumOf({
    ADMIN: "WIRE_ADMIN",
})
export type WirePermission = Values<typeof WirePermission>
export const IsWirePermission = IsEnum(WirePermission)

export const IsWireUser = IsObject({
    id: IsString,
    username: IsString,
    permissions: IsArray(IsWirePermission),
})
export type WireUser = typeof IsWireUser.infer

// Smart wire: `Authorization: Bearer <token>`. Ephemeral — the raw token is readable only
// inside the server handler's process(), then cleared before the handler runs.
export const USER_TOKEN_WIRE = new GGHeader("authorization", {scheme: "bearer"})

export const WireUserApiContract = new GGContractClass("WireUserApi", {
    // The wire refuses an anonymous caller with NOT_AUTHORIZED; a public method needn't list what a wire throws.
    me: {
        success: IsWireUser,
        permission: GG_NO_PERMISSIONS,
    },
    adminOnly: {
        success: IsString,
        permission: WirePermission.ADMIN,
    },
    // Returns the raw wire value as seen by the handler — proves the credential is cleared
    // after process() (a handler reads undefined, never the token).
    echoToken: {
        success: IsString,
        errors: [NOT_AUTHORIZED],
        permission: GG_NO_PERMISSIONS,
    },
})

export const WireUserApi = new GGHttpSchema({
    contract: WireUserApiContract,
    pathPrefix: "api/wire-user",
    use: [USER_TOKEN_WIRE],
    routes: {
        me: GGRpc.GET("me"),
        adminOnly: GGRpc.GET("admin"),
        echoToken: GGRpc.GET("echo"),
    }
})

export const WirePublicApiContract = new GGContractClass("WirePublicApi", {
    ping: {
        success: IsString,
        permission: GG_NO_PERMISSIONS,
    },
})

export const WirePublicApi = new GGHttpSchema({
    contract: WirePublicApiContract,
    pathPrefix: "api/wire-public",
    routes: {
        ping: GGRpc.GET("ping"),
    }
})

// ---- second wire (org-like), for multi-wire AND-across-sources -------------------------------
export const OrgWirePermission = enumOf({
    ORG_MEMBER: "WIRE_ORG_MEMBER",
})
export type OrgWirePermission = Values<typeof OrgWirePermission>
export const IsOrgWirePermission = IsEnum(OrgWirePermission)

export const ORG_TOKEN_WIRE = new GGHeader("x-org-token", {})

export const WireOrgScopedApiContract = new GGContractClass("WireOrgScopedApi", {
    // Requires the org membership permission (from ORG_TOKEN_WIRE); the user wire still authenticates.
    orgInfo: {
        success: IsString,
        permission: OrgWirePermission.ORG_MEMBER,
    },
})

export const WireOrgScopedApi = new GGHttpSchema({
    contract: WireOrgScopedApiContract,
    pathPrefix: "api/wire-org",
    use: [USER_TOKEN_WIRE, ORG_TOKEN_WIRE],
    routes: {
        orgInfo: GGRpc.GET("info"),
    }
})

// ---- WebSocket smart-wire schema: the user wire authenticates at handshake; per-message gate ----
export const WireLiveApiContract = new GGDuplexContract("WireLiveApi", {
    // The wire refuses an anonymous handshake with NOT_AUTHORIZED, unlisted.
    connect: {},
    clientToServer: {
        // Anyone authenticated (the wire is required-or-throw at handshake) can call.
        whoami: {success: IsString, errors: [NOT_AUTHORIZED], permission: GG_NO_PERMISSIONS},
        // Per-message gate: needs the user wire's ADMIN permission.
        adminPing: {success: IsString, permission: WirePermission.ADMIN},
    },
    serverToClient: {},
})

export const WireLiveApi = new GGWebSocketSchema({
    contract: WireLiveApiContract,
    path: "ws/wire-live",
    use: [USER_TOKEN_WIRE],
})

// ---- alternative wires: a user's token OR an agent's token + workspace hint ------------------
export const AGENT_TOKEN_WIRE = new GGHeader("x-agent-token", {})
export const AGENT_WORKSPACE_WIRE = new GGHeader("x-agent-workspace")

export const WireEitherApiContract = new GGContractClass("WireEitherApi", {
    whoami: {
        success: IsString,
        errors: [NOT_AUTHORIZED],
        permission: GG_NO_PERMISSIONS,
    },
    adminOnly: {
        success: IsString,
        permission: WirePermission.ADMIN,
    },
})

export const WireEitherApi = new GGHttpSchema({
    contract: WireEitherApiContract,
    pathPrefix: "api/wire-either",
    use: [new GGWireAlternatives([USER_TOKEN_WIRE], [AGENT_TOKEN_WIRE, AGENT_WORKSPACE_WIRE])],
    routes: {
        whoami: GGRpc.GET("whoami"),
        adminOnly: GGRpc.GET("admin"),
    }
})
