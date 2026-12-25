import {GGHistogramKey, GGMetrics} from "@grest-ts/metrics";

describe("GGHistogramKey buckets", () => {

    test("sorts its own copy and leaves the caller's array untouched", () => {
        const buckets = [1, 0.1, 0.5];
        const metrics = GGMetrics.define("/histogram-buckets-copy/", () => ({
            latency: new GGHistogramKey("latency_seconds", {help: "h", buckets}),
        }));

        expect(metrics.latency.buckets).toEqual([0.1, 0.5, 1]);
        expect(Object.isFrozen(metrics.latency.buckets)).toBe(true);
        expect(buckets).toEqual([1, 0.1, 0.5]);
        expect(Object.isFrozen(buckets)).toBe(false);
    });

    test("accepts a frozen buckets array", () => {
        const buckets = Object.freeze([0.5, 0.1, 1]);
        const metrics = GGMetrics.define("/histogram-buckets-frozen/", () => ({
            latency: new GGHistogramKey("latency_seconds", {help: "h", buckets}),
        }));

        expect(metrics.latency.buckets).toEqual([0.1, 0.5, 1]);
    });
});
