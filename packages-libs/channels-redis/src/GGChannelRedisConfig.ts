import {GGResource, GGSecret} from "@grest-ts/config";
import {GGLocatorKey} from "@grest-ts/locator";
import {IsBoolean, IsObject, IsString} from "@grest-ts/schema";
import type {GGChannelBus} from "@grest-ts/channels";
import {GGChannelOptionalRedisBus} from "./GGChannelOptionalRedisBus";
import {GGChannelRedisBus, type GGChannelRedisBusConfig} from "./GGChannelRedisBus";

export const IsChannelRedisResource = IsObject({
    url: IsString,
    cluster: IsBoolean.orUndefined,
    sharded: IsBoolean.orUndefined,
});
export type GGChannelRedisHostData = typeof IsChannelRedisResource.infer

export const IsChannelRedisUserData = IsObject({
    username: IsString.orUndefined,
    password: IsString.orUndefined,
});
export type GGChannelRedisUserData = typeof IsChannelRedisUserData.infer

export interface GGChannelRedisConfigOptions {
    withUser?: boolean
    /**
     * Redis only when the host resource is set: without it the bus is the in-process memory bus, for one socket
     * instance (development, small deployments). Configure Redis to run several.
     */
    optional?: boolean
}

/** Where the channel bus's Redis is, as config: a resource `{url, cluster?, sharded?}` and, optionally, a credentials secret. */
export class GGChannelRedisConfig {

    public readonly name: string;
    public readonly token: GGLocatorKey<GGChannelBus>;
    public readonly host: GGResource<GGChannelRedisHostData | undefined>;
    public readonly user?: GGSecret<GGChannelRedisUserData>;
    private readonly optional: boolean;

    constructor(name: string, options: GGChannelRedisConfigOptions = {}) {
        this.name = name;
        this.optional = options.optional ?? false;
        this.token = new GGLocatorKey<GGChannelBus>(`ChannelRedis:${name}`);
        this.host = this.optional
            ? new GGResource(name + "/host", IsChannelRedisResource.orUndefined, "Redis for the channel bus; unset: one instance, in memory")
            : new GGResource(name + "/host", IsChannelRedisResource, "Redis for the channel bus");
        if (options.withUser) this.user = new GGSecret(name + "/user", IsChannelRedisUserData, "Redis credentials for the channel bus");
    }

    /**
     * Call in `compose()`: the bus connects when the runtime starts and disconnects at teardown. With `optional`, it is
     * Redis when the host resource is set and the memory bus otherwise.
     */
    public newBus(): GGChannelBus {
        return this.optional ? new GGChannelOptionalRedisBus(this) : new GGChannelRedisBus(this);
    }

    /** The bus config from the resource and secret; undefined while the host resource is unset. */
    public connection(): GGChannelRedisBusConfig | undefined {
        const host = this.host.get();
        return host ? {...host, ...this.user?.reveal()} : undefined;
    }
}
