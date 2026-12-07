import {GGLocatorScope} from "@grest-ts/locator";
import {GGContractClass, IsObject, IsString} from "@grest-ts/schema";
import {GGHttpSchema} from "../schema/GGHttpSchema";
import {GGRpc} from "../rpc/GGHttpRouteRPC";
import {GGHttpServer} from "./GGHttpServer";
import {GGHttp} from "./GGHttp";
import "../index-node";

// Spawned by GGHttpServer.unixSocket.node.test.ts with a listening socket as fd 3, as systemd socket activation
// passes one. Says "started" over IPC once serving, and stops on the next message.

const EchoApi = new GGHttpSchema({
    contract: new GGContractClass("UnixEchoApi", {
        echo: {input: IsObject({text: IsString}), success: IsString},
    }),
    pathPrefix: "api/echo",
    routes: {echo: GGRpc.POST("echo")},
});

const scope = new GGLocatorScope("inherited-fd-test");
scope.setLifecycleOwner(() => undefined);
const server = scope.run(() => {
    const s = new GGHttpServer({socketFd: 3});
    new GGHttp(s).http(EchoApi, {echo: async ({text}: {text: string}) => text});
    return s;
});
await server.start();
process.send?.("started");
process.once("message", async () => {
    await server.teardown();
    process.disconnect();
});
