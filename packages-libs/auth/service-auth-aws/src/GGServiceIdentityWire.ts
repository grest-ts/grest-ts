import {GGHeader} from "@grest-ts/http"

export const SERVICE_IDENTITY_HEADER = "x-gg-service-identity"

/**
 * The header wire of an internal API that `audience` serves, for `GGServiceIdentity` to sign and verify.
 * `name` keeps one service's several wires apart (default: the audience).
 */
export class GGServiceIdentityWire extends GGHeader {

    public readonly audience: string

    constructor(audience: string, name: string = audience) {
        super(SERVICE_IDENTITY_HEADER, {key: `serviceIdentity:${name}`})
        this.audience = audience
    }
}
