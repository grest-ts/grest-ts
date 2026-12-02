import type {GGHttpServer} from "@grest-ts/http";
import type {GGLocatorScope} from "@grest-ts/locator";
import type {GGChannelFrame, GGChannelKey} from "../channel/frames";

/** What the testkit needs of a bound channel server: where it listens, and a way to publish through it. */
export interface BoundChannelServer {
    http: GGHttpServer
    publish(frames: readonly GGChannelFrame[]): Promise<void>
    /** Which bus subjects carry a channel's keys (all subjects without a channel; one key's with a key). */
    subjects(channel?: string, key?: GGChannelKey): (subject: string) => boolean
}

const bound = new WeakMap<GGLocatorScope, BoundChannelServer[]>();

/** Which channel servers a runtime runs: the testkit connects a test subscriber to one, or publishes through it. */
export function registerBoundServer(scope: GGLocatorScope, server: BoundChannelServer): void {
    const list = bound.get(scope) ?? [];
    list.push(server);
    bound.set(scope, list);
}

export function boundServers(scope: GGLocatorScope): readonly BoundChannelServer[] {
    return bound.get(scope) ?? [];
}
