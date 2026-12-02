import {GGLog} from "@grest-ts/logger";
import {GG_TEST_RUNNER, GGTestComponent, GGTestRunner} from "@grest-ts/testkit";
import type {GGChannelFrame} from "../src/channel/frames";
import {GGChannelsIPC} from "./GGChannelsIPC";

/**
 * Under GGTest, every runtime's GGChannelMemoryBus is this one bus: the runner relays each publish to the runtimes
 * subscribed to its subject, so several socket-server instances in one test share it without Redis.
 */
export class GGChannelsTestBus implements GGTestComponent {

    private readonly runner: GGTestRunner;
    private readonly subscribers = new Map<string, Set<string>>();
    private inFlight = 0;
    private readonly idle: Array<() => void> = [];
    /** Feeds a test opened, closed after it so a failed one leaves no socket behind; those opened outside a test live until teardown. */
    private readonly testFeeds = new Set<{close(): void}>();
    private readonly suiteFeeds = new Set<{close(): void}>();
    private inTest = false;

    constructor(runner: GGTestRunner) {
        this.runner = runner;
        const ipc = runner.ipcServer;
        ipc.onFrameworkMessage(GGChannelsIPC.test.subscribe, async ({runtimeId, subject}) => {
            let set = this.subscribers.get(subject);
            if (!set) {
                set = new Set();
                this.subscribers.set(subject, set);
            }
            set.add(runtimeId);
        });
        ipc.onFrameworkMessage(GGChannelsIPC.test.unsubscribe, async ({runtimeId, subject}) => {
            this.subscribers.get(subject)?.delete(runtimeId);
        });
        // Delivered one runtime after another before answering, so a publisher's next message can't overtake it.
        ipc.onFrameworkMessage(GGChannelsIPC.test.publish, async ({subject, message}) => {
            this.inFlight++;
            try {
                for (const runtimeId of [...this.subscribers.get(subject) ?? []]) {
                    try {
                        await ipc.sendFrameworkMessage(runtimeId, GGChannelsIPC.worker.deliver, {subject, message});
                    } catch (error) {
                        // A runtime that stopped without unsubscribing must not block delivery to the others.
                        GGLog.warn(this, `Dropping channel subscriptions of ${runtimeId}: it no longer answers`, error instanceof Error ? error : new Error(String(error)));
                        for (const set of this.subscribers.values()) set.delete(runtimeId);
                    }
                }
            } finally {
                if (--this.inFlight === 0) this.idle.splice(0).forEach(resolve => resolve());
            }
        });
    }

    /** Resolves once everything published so far has been handed to every subscribed runtime. */
    public settle(): Promise<void> {
        if (this.inFlight === 0) return Promise.resolve();
        return new Promise(resolve => this.idle.push(resolve));
    }

    /** As if the bus lost messages: every subscription of `subject` (all when omitted) gets a gap, then is live again. */
    public async gap(subject?: string): Promise<void> {
        const runtimes = new Set<string>();
        for (const [s, set] of this.subscribers) if (subject === undefined || s === subject) set.forEach(r => runtimes.add(r));
        for (const runtimeId of runtimes) {
            await this.runner.ipcServer.sendFrameworkMessage(runtimeId, GGChannelsIPC.worker.gap, {subject});
        }
    }

    /** Publish through a channel server of the test (the first one that answers), as a service would. */
    public async publish(frames: GGChannelFrame[]): Promise<void> {
        const servers = new Set<string>();
        for (const [subject, set] of this.subscribers) if (subject.endsWith(":v1:~revoke")) set.forEach(r => servers.add(r));
        for (const runtimeId of servers) {
            if (await this.runner.ipcServer.sendFrameworkMessage(runtimeId, GGChannelsIPC.worker.publish, {frames})) return;
        }
        throw new Error("GGChannelsTest.publish: no runtime of this test serves channels");
    }

    public track(feed: {close(): void}): void {
        (this.inTest ? this.testFeeds : this.suiteFeeds).add(feed);
    }

    public async beforeEach(): Promise<void> {
        this.inTest = true;
    }

    public async afterEach(): Promise<void> {
        this.inTest = false;
        closeAll(this.testFeeds);
    }

    public async teardown(): Promise<void> {
        closeAll(this.testFeeds);
        closeAll(this.suiteFeeds);
        this.subscribers.clear();
    }
}

function closeAll(feeds: Set<{close(): void}>): void {
    for (const feed of feeds) feed.close();
    feeds.clear();
}

GGTestRunner.registerExtension(GGChannelsTestBus);

/** Test controls for channels. */
export const GGChannelsTest = {
    /** Make every bus subscription (or one subject's) report lost messages; subscribers resync. */
    gap: (subject?: string): Promise<void> => GG_TEST_RUNNER.get().getExtensionInstance(GGChannelsTestBus).gap(subject),
    /** Resolves once everything published so far reached every socket-server runtime. */
    settle: (): Promise<void> => GG_TEST_RUNNER.get().getExtensionInstance(GGChannelsTestBus).settle(),
    /** Publish frames from the test, through a channel server of the test: `GGChannelsTest.publish([Channel.frame(key).event(data)])`. */
    publish: (frames: GGChannelFrame[]): Promise<void> => GG_TEST_RUNNER.get().getExtensionInstance(GGChannelsTestBus).publish(frames),
};
