import {GGContractClass, IsObject, IsString, IsArray} from "@grest-ts/schema"
import {GGRpc, GGHttpSchema} from "@grest-ts/http"
import {INVALID_CREDENTIALS, UNAUTHORIZED, NOT_FOUND} from "./errors"
import {IsUser, IsOrganization, IsOrgId} from "./schemas"
import {GG_USER_TOKEN, GG_ORG_TOKEN} from "../auth/AuthContext"

const IsLoginRequest = IsObject({
    username: IsString,
    password: IsString,
})

const IsLoginResponse = IsObject({
    userToken: IsString,
    user: IsUser,
})

const IsSelectOrgRequest = IsObject({
    orgId: IsOrgId,
})

const IsSelectOrgResponse = IsObject({
    orgToken: IsString,
    org: IsOrganization,
})

const IsRefreshTokenResponse = IsObject({
    userToken: IsString,
})

const IsRefreshOrgTokenResponse = IsObject({
    orgToken: IsString,
})

const IsMeResponse = IsObject({
    user: IsUser,
    org: IsOrganization.orUndefined,
})

export const AuthApiContract = new GGContractClass("AuthApi", {
    login: {
        input: IsLoginRequest,
        success: IsLoginResponse,
        errors: [INVALID_CREDENTIALS],
    },
    listOrgs: {
        success: IsArray(IsOrganization),
        errors: [UNAUTHORIZED],
    },
    selectOrg: {
        input: IsSelectOrgRequest,
        success: IsSelectOrgResponse,
        errors: [UNAUTHORIZED, NOT_FOUND],
    },
    refreshUserToken: {
        success: IsRefreshTokenResponse,
        errors: [UNAUTHORIZED],
    },
    refreshOrgToken: {
        success: IsRefreshOrgTokenResponse,
        errors: [UNAUTHORIZED],
    },
    me: {
        success: IsMeResponse,
        errors: [UNAUTHORIZED],
    },
})

// Login has no auth. listOrgs/selectOrg/refreshUserToken/me need user token only.
// refreshOrgToken needs both user token and org token.
export const AuthApi = new GGHttpSchema({
    contract: AuthApiContract,
    pathPrefix: "api/auth",
    use: [GG_USER_TOKEN, GG_ORG_TOKEN],
    routes: {
        login: GGRpc.POST("login"),
        listOrgs: GGRpc.GET("orgs"),
        selectOrg: GGRpc.POST("select-org"),
        refreshUserToken: GGRpc.POST("refresh-user"),
        refreshOrgToken: GGRpc.POST("refresh-org"),
        me: GGRpc.GET("me"),
    },
})
