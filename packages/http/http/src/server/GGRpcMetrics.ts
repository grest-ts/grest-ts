import {GGCounterKey, GGHistogramKey, GGMetrics} from "@grest-ts/metrics";

/** A contract method's calls, whichever transport served them: one series per method across HTTP and MCP. */
export const GGRpcMetrics = GGMetrics.define('/rpc/', () => ({
    calls: new GGCounterKey<{ api: string, method: string, transport: string, result: string }>('calls_total', {
        help: 'Contract method calls. result is OK or the error type; transport is http or mcp',
        labelNames: ['api', 'method', 'transport', 'result'],
        groupBy: {labels: ["api", "method"], template: "{api}.{method}"}
    }),
    callDuration: new GGHistogramKey<{ api: string, method: string, transport: string }>('call_duration_ms', {
        help: 'Contract method call duration in milliseconds: wire scopes, validation, the authority and the method',
        labelNames: ['api', 'method', 'transport'],
        buckets: [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
        groupBy: {labels: ["api", "method"], template: "{api}.{method}"}
    }),
}));
