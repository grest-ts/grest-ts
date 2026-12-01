import {GGResource, GGSecret} from "@grest-ts/config";
import {GGLocator, GGLocatorKey, GGLocatorServiceType} from "@grest-ts/locator";
import {IsBoolean, IsObject, IsString} from "@grest-ts/schema";
import {GGChannelRedisBus} from "./GGChannelRedisBus";

const IsChannelRedisResource = IsObject({
    url: IsString,
    cluster: IsBoolean.orUndefined,
    sharded: IsBoolean.orUndefined,
});
export type GGChannelRedisHostData = typeof IsChannelRedisResource.infer

const IsChannelRedisUserData = IsObject({
    username: IsString.orUndefined,
    password: IsString.orUndefined,
});
export type GGChannelRedisUserData = typeof IsChannelRedisUserData.infer

/** Where the channel bus's Redis is, as config: a resource `{url, cluster?, sharded?}` and, optionally, a credentials secret. */
export class GGChannelRedisConfig {

    public readonly name: string;
    public readonly token: GGLocatorKey<GGChannelRedisBus>;
    public readonly host: GGResource<GGChannelRedisHostData>;
    public readonly user?: GGSecret<GGChannelRedisUserData>;

    constructor(name: string, options: {withUser?: boolean} = {}) {
        this.name = name;
        this.token = new GGLocatorKey<GGChannelRedisBus>(`ChannelRedis:${name}`);
        this.host = new GGResource(name + "/host", IsChannelRedisResource, "Redis for the channel bus");
        if (options.withUser) this.user = new GGSecret(name + "/user", IsChannelRedisUserData, "Redis credentials for the channel bus");
    }

    /** Call in `compose()`: the bus connects when the runtime starts and disconnects at teardown. */
    public newBus(): GGChannelRedisBus {
        const bus = new GGChannelRedisBus(() => ({...this.host.get(), ...this.user?.reveal()}));
        GGLocator.getScope().setWithLifecycle(this.token, bus, {
            type: GGLocatorServiceType.DATABASE,
            start: () => bus.start(),
            teardown: () => bus.close(),
        });
        return bus;
    }
}
