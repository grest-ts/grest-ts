import {GGChannelRedisConfig} from "@grest-ts/channels-redis"
import {GGConfig, GGConfigLocator, GGConfigStoreLocal, GGResource, GGSecret, createLocalConfig} from "@grest-ts/config"
import {GGSharedSecret} from "@grest-ts/service-auth"
import {IsString} from "@grest-ts/schema"
import {CHANNELS_INTERNAL_SECRET} from "../api/ChannelsExampleApi"

export const ChannelsConfig = GGConfig.define("/channels_example/", () => ({
    settings: {
        internalSecret: new GGSecret("internal_secret", IsString, "What the app and socket services present to each other"),
    },
    // Unset here: one socket instance per process on the memory bus (under GGTest, shared by the test runner).
    bus: new GGChannelRedisConfig("bus", {optional: true}),
}))

export const CHANNELS_SECRET_HANDLER = GGSharedSecret.verify(CHANNELS_INTERNAL_SECRET)

/** Local config for the example; a deployment reads the secret from its secret store. */
export function useChannelsConfig(): void {
    const local = createLocalConfig(ChannelsConfig, {
        settings: {internalSecret: "local-channels-secret"},
        bus: {host: undefined},
    })
    new GGConfigLocator(ChannelsConfig)
        .add(GGSecret, new GGConfigStoreLocal(ChannelsConfig, local))
        .add(GGResource, new GGConfigStoreLocal(ChannelsConfig, local))
    CHANNELS_SECRET_HANDLER.create(ChannelsConfig.settings.internalSecret)
}

/** The wire a client of the internal contracts attaches. */
export const presentChannelsSecret = () => GGSharedSecret.attach(CHANNELS_INTERNAL_SECRET, ChannelsConfig.settings.internalSecret)
