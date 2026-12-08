import {afterEach, describe, expect, it} from "vitest";
import {GGLocatorScope} from "@grest-ts/locator";
import {GG_DISCOVERY, GGDiscoveryClient, type GGServiceRegistration} from "@grest-ts/discovery";
import {GGContractClass, IsString} from "@grest-ts/schema";
import {GGHttpSchema} from "../schema/GGHttpSchema";
import {GGRpc} from "../rpc/GGHttpRouteRPC";
import {GGHttpServer, type GGHttpServerAdapterConfig} from "./GGHttpServer";
import {GGHttp} from "./GGHttp";
import "../index-node";

const PingApi = new GGHttpSchema({
    contract: new GGContractClass("DiscoverablePingApi", {ping: {success: IsString}}),
    pathPrefix: "api/ping",
    routes: {ping: GGRpc.GET("ping")},
});

class RecordingDiscovery extends GGDiscoveryClient {
    public readonly registered: GGServiceRegistration[] = [];
    public registerRoutes(registrations: GGServiceRegistration[]): void {
        this.registered.push(...registrations);
    }
    public async register(): Promise<void> {}
    public async unregister(): Promise<void> {}
    public async discoverApi(apiName: string): Promise<string> {
        throw new Error(`Not discoverable here: ${apiName}`);
    }
}

const started: GGHttpServer[] = [];

afterEach(async () => {
    await Promise.all(started.splice(0).map(server => server.teardown()));
});

async function announced(config: GGHttpServerAdapterConfig): Promise<string[]> {
    const discovery = new RecordingDiscovery();
    const scope = new GGLocatorScope("discoverable-test");
    scope.setLifecycleOwner(() => undefined);
    scope.set(GG_DISCOVERY, discovery);
    const server = scope.run(() => {
        const s = new GGHttpServer({host: "127.0.0.1", ...config});
        new GGHttp(s).http(PingApi, {ping: async () => "pong"});
        s.registerRoute("GET", "/raw", async (_req, res) => {
            res.end();
        });
        s.announce("/raw", "raw-owner");
        return s;
    });
    await scope.run(() => server.start());
    started.push(server);
    return discovery.registered.map(r => r.pathPrefix);
}

describe("GGHttpServer discoverable", () => {
    it("announces its schemas and raw routes by default", async () => {
        expect(await announced({})).toEqual(expect.arrayContaining(["/api/ping/", "/raw"]));
    });

    it("false: announces nothing", async () => {
        expect(await announced({discoverable: false})).toEqual([]);
    });
});
