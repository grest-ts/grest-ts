import {GGContextKey, type GGConnectionSettings, type GGOutbound, type GGTransportMiddleware} from "@grest-ts/context";
import {GGContextKeySynchronizer} from "./GGContextKeySynchronizer";
import {outboundWires} from "../schema/GGWireAlternatives";

/** A client request's wires: each context-key wire's value synced first, then every wire's headers and dial settings. */
export async function applyOutboundWires(middlewares: readonly GGTransportMiddleware[], outbound: GGOutbound): Promise<GGConnectionSettings | undefined> {
    for (const mw of outboundWires(middlewares)) {
        if (mw instanceof GGContextKey) {
            await GGContextKeySynchronizer.waitFor(mw)
        }
    }
    let settings: GGConnectionSettings | undefined
    for (const mw of middlewares) {
        mw.update?.(outbound)
        if (mw.connectionSettings) {
            settings ??= {}
            mw.connectionSettings(settings)
        }
    }
    return settings
}
