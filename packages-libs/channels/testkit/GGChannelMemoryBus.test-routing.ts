import {GG_TEST_RUNTIME_WORKER, GGTestRuntimeWorker} from "@grest-ts/testkit";
import type {GGChannelBusHandlers, GGChannelBusMessage, GGChannelBusSubscription} from "../src/bus/GGChannelBus";
import {GGChannelMemoryBus} from "../src/bus/GGChannelMemoryBus";
import {boundServers} from "../src/server/boundServers";
import {GGChannelsIPC} from "./GGChannelsIPC";

// Inside a test runtime, a memory bus publishes through the runner's GGChannelsTestBus, so every runtime of the test
// shares it. Outside one (a plain unit test) it stays in-process.

const busesByWorker = new WeakMap<GGTestRuntimeWorker, Set<GGChannelMemoryBus>>();
const localPublish = GGChannelMemoryBus.prototype.publish;
const localSubscribe = GGChannelMemoryBus.prototype.subscribe;

GGChannelMemoryBus.prototype.publish = async function (this: GGChannelMemoryBus, subject: string, message: GGChannelBusMessage): Promise<void> {
    const worker = GG_TEST_RUNTIME_WORKER.tryGet();
    if (!worker) return localPublish.call(this, subject, message);
    await worker.ipcClient.sendFrameworkRequest(GGChannelsIPC.test.publish, {subject, message});
};

GGChannelMemoryBus.prototype.subscribe = function (this: GGChannelMemoryBus, subject: string, handlers: GGChannelBusHandlers): GGChannelBusSubscription {
    const worker = GG_TEST_RUNTIME_WORKER.tryGet();
    const local = localSubscribe.call(this, subject, handlers);
    if (!worker) return local;
    let buses = busesByWorker.get(worker);
    if (!buses) {
        buses = new Set();
        busesByWorker.set(worker, buses);
    }
    buses.add(this);
    const runtimeId = worker.config.runtimeId;
    const live = worker.ipcClient.sendFrameworkRequest(GGChannelsIPC.test.subscribe, {runtimeId, subject});
    return {
        whenLive: () => live,
        close: () => {
            local.close();
            if (this.hasSubscribers(subject)) return;
            void worker.ipcClient.sendFrameworkRequest(GGChannelsIPC.test.unsubscribe, {runtimeId, subject}).catch(() => {
                // The runner may already be gone when a runtime tears down; nothing is left to unsubscribe from.
            });
        },
    };
};

GGTestRuntimeWorker.onBeforeRuntimeStart(() => {
    const worker = GG_TEST_RUNTIME_WORKER.get();
    worker.ipcClient.onFrameworkRequest(GGChannelsIPC.worker.deliver, async ({subject, message}) => {
        worker.runtime.scope.run(() => {
            for (const bus of busesByWorker.get(worker) ?? []) bus.deliver(subject, message);
        });
    });
    worker.ipcClient.onFrameworkRequest(GGChannelsIPC.worker.gap, async ({channel, key}) => {
        const matchers = boundServers(worker.runtime.scope).map(server => server.subjects(channel, key));
        return worker.runtime.scope.run(() => {
            let signalled = 0;
            for (const bus of busesByWorker.get(worker) ?? []) signalled += bus.signalGap(subject => matchers.some(matches => matches(subject)));
            return signalled;
        });
    });
    worker.ipcClient.onFrameworkRequest(GGChannelsIPC.worker.address, async () =>
        boundServers(worker.runtime.scope).flatMap(({http}) => http.port === undefined ? [] : [{host: http.host, port: http.port}]));
    worker.ipcClient.onFrameworkRequest(GGChannelsIPC.worker.publish, async ({frames}) => {
        const [server] = boundServers(worker.runtime.scope);
        if (!server) return false;
        await worker.runtime.scope.run(() => server.publish(frames));
        return true;
    });
});
