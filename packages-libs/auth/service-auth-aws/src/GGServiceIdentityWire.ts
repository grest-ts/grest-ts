import {GGHeader} from "@grest-ts/http"

/**
 * The header wire of an internal API that `audience` serves, for `GGServiceIdentity` to sign and verify.
 * `name` keeps one service's several wires apart (default: the audience).
 */
export class GGServiceIdentityWire extends GGHeader {

    public readonly audience: string

    constructor(audience: string, name: string = audience) {
        super("x-gg-service-identity", {key: `serviceIdentity:${name}`})
        this.audience = audience
    }
}
