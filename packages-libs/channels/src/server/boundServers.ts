import type {GGHttpServer} from "@grest-ts/http";
import type {GGLocatorScope} from "@grest-ts/locator";

const bound = new WeakMap<GGLocatorScope, GGHttpServer[]>();

/** Which http servers a runtime serves channels on: the testkit connects a test subscriber to a chosen instance. */
export function registerBoundServer(scope: GGLocatorScope, http: GGHttpServer): void {
    const list = bound.get(scope) ?? [];
    list.push(http);
    bound.set(scope, list);
}

export function boundServers(scope: GGLocatorScope): readonly GGHttpServer[] {
    return bound.get(scope) ?? [];
}
