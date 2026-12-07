import {IPCServer} from "@grest-ts/ipc";
import {GGLocatorKey} from "@grest-ts/locator";
import {GGTestRuntimeWorker} from "@grest-ts/testkit";
import {GGHttpServer} from "../../src/server/GGHttpServer";

export interface GGHttpAddress {
    host: string
    port: number
}

export const GGHttpTestIPC = {
    addresses: IPCServer.defineRequest<GGHttpAddress[], void>("http/addresses"),
}

// Discovery knows where an API listens, not which runtime listens there; this ties a port to its runtime.
GGTestRuntimeWorker.onRuntimeStarted(async (worker) => {
    const scope = worker.runtime.scope;
    const servers = scope.getKeys()
        .map(name => scope.tryGet(new GGLocatorKey<unknown>(name)))
        .filter((value): value is GGHttpServer => value instanceof GGHttpServer);
    const addresses = [...new Set(servers)].flatMap(server => server.port === undefined ? [] : [{host: server.host, port: server.port}]);
    await worker.ipcClient.sendFrameworkRequest(GGHttpTestIPC.addresses, addresses);
});
