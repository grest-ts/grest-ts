import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {RequirementNoAuthorityLiveApi} from "./api/RequirementApi"
import {USER_TOKEN_WIRE_HANDLER, WireUserService} from "./WireAuthService"

/** Intentionally misconfigured: a socket method declares a requirement, but its schema .use()s no authority. */
export class RequirementWsMissingAuthorityRuntime extends GGRuntime {
    public static readonly NAME = "requirement-ws-missing-authority"

    protected compose(): void {
        const server = new GGHttpServer()
        USER_TOKEN_WIRE_HANDLER.create(new WireUserService())
        new GGHttp(server).ws(RequirementNoAuthorityLiveApi, (incoming) => {
            incoming.on({read: async ({docId}) => docId})
        })
    }
}

RequirementWsMissingAuthorityRuntime.cli(import.meta.url).then()
