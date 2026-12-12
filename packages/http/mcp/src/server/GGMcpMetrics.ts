import {GGCounterKey, GGHistogramKey, GGMetrics} from "@grest-ts/metrics";

/** MCP endpoint requests; a tool call's own outcome is in `/rpc/` with transport `mcp`. */
export const GGMcpMetrics = GGMetrics.define('/mcp/', () => ({
    requests: new GGCounterKey<{ endpoint: string, method: string, result: string }>('requests_total', {
        help: 'MCP requests per JSON-RPC method (other for any it doesn\'t serve). result is OK, FORWARDED to the upstream, CANCELLED, the refusal\'s error type, or the JSON-RPC error',
        labelNames: ['endpoint', 'method', 'result'],
        groupBy: {labels: ["endpoint", "method"], template: "{endpoint} {method}"}
    }),
    requestDuration: new GGHistogramKey<{ endpoint: string, method: string }>('request_duration_ms', {
        help: 'MCP request duration in milliseconds',
        labelNames: ['endpoint', 'method'],
        buckets: [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
        groupBy: {labels: ["endpoint", "method"], template: "{endpoint} {method}"}
    }),
}));
