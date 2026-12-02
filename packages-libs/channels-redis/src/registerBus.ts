import type {GGChannelBus} from "@grest-ts/channels";
import {GGLocator, GGLocatorServiceType} from "@grest-ts/locator";
import type {GGChannelRedisConfig} from "./GGChannelRedisConfig";

/** A bus built from a `GGChannelRedisConfig` starts with the runtime and closes at its teardown. */
export function registerBus(config: GGChannelRedisConfig, bus: GGChannelBus & {start(): Promise<void>, close(): Promise<void>}): void {
    GGLocator.getScope().setWithLifecycle(config.token, bus, {
        type: GGLocatorServiceType.DATABASE,
        start: () => bus.start(),
        teardown: () => bus.close(),
    });
}
