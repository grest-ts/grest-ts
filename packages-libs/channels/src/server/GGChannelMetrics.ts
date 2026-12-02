import {GGCounterKey, GGGaugeKey, GGHistogramKey, GGMetrics} from "@grest-ts/metrics";

/** Labels are channel names (a static set) and outcomes, never key values. */
export const GGChannelMetrics = GGMetrics.define('/channels/', () => ({
    subscriptionsActive: new GGGaugeKey<{ channel: string }>('subscriptions_active', {
        help: 'Subscriptions (connection + id) this instance holds',
        labelNames: ['channel'],
    }),
    subjectsActive: new GGGaugeKey('subjects_active', {
        help: 'Bus subjects this instance is subscribed to',
    }),
    subscribes: new GGCounterKey<{ channel: string, result: string }>('subscribe_total', {
        help: 'Subscribe requests by outcome',
        labelNames: ['channel', 'result'],
    }),
    resyncs: new GGCounterKey<{ reason: string }>('resyncs_total', {
        help: 'Subscriptions re-synced with a fresh snapshot, by trigger',
        labelNames: ['reason'],
    }),
    framesDropped: new GGCounterKey<{ reason: string }>('frames_dropped_total', {
        help: 'Event frames not sent to a connection (it was stale or slow); its subscriptions resync',
        labelNames: ['reason'],
    }),
    busGaps: new GGCounterKey('bus_gaps_total', {
        help: 'Bus subscriptions that may have lost messages',
    }),
    hookCalls: new GGCounterKey<{ hook: string, result: string }>('hook_calls_total', {
        help: 'resolve/snapshot hook calls by outcome',
        labelNames: ['hook', 'result'],
    }),
    snapshotDuration: new GGHistogramKey('snapshot_duration_ms', {
        help: 'Snapshot hook duration in milliseconds',
        buckets: [5, 10, 25, 50, 100, 250, 500, 1000, 2500],
    }),
    published: new GGCounterKey<{ channel: string, result: string }>('published_total', {
        help: 'Frames put on the bus by outcome',
        labelNames: ['channel', 'result'],
    }),
    revokes: new GGCounterKey<{ channel: string }>('revokes_total', {
        help: 'Subscriptions ended by a revoke',
        labelNames: ['channel'],
    }),
}));
