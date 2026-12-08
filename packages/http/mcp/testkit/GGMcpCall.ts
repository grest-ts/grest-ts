import type {GGContext} from "@grest-ts/context";
import {GGHttpCall} from "@grest-ts/http/testkit";
import {ERROR, GGPromise, OK} from "@grest-ts/schema";
import type {GGMcpEndpoint} from "../src/schema/GGMcpEndpoint";
import type {GGMcpRequestOptions} from "../src/client/GGMcpSchema.createClient";

/** A test's MCP request: GGHttpCall's assertions, and a tool call's progress and cancellation. */
export class GGMcpCall<InputData, SuccessData, ErrorsUnion extends ERROR<any, any>> extends GGHttpCall<InputData, SuccessData, ErrorsUnion> {

    private readonly endpoint: GGMcpEndpoint;
    private readonly options: GGMcpRequestOptions;

    constructor(
        ctx: GGContext,
        endpoint: GGMcpEndpoint,
        name: string,
        data: unknown,
        run: (data: unknown, options: GGMcpRequestOptions) => Promise<OK<unknown> | ERROR<string, unknown>>,
    ) {
        const options: GGMcpRequestOptions = {};
        super(ctx, name, data, input => new GGPromise(run(input, options)), "MCP");
        this.endpoint = endpoint;
        this.options = options;
    }

    /** Sends the request to `<path>/<subPath>` of an endpoint with `subPaths`, e.g. `.at("work")` for `/mcp/work`. */
    public at(subPath: string): this {
        if (!this.endpoint.subPaths) throw new Error(`.at("${subPath}"): MCP endpoint '${this.endpoint.path}' has no subPaths.`);
        if (subPath === "" || subPath.startsWith("/") || subPath.endsWith("/")) throw new Error(`.at("${subPath}"): a sub path is non-empty, with no leading or trailing /.`);
        this.options.subPath = subPath;
        return this;
    }

    /** Sends the request to the server at `base` (scheme and host), one discovery doesn't find (`discoverable: false`). */
    public url(base: string): this {
        this.options.url = base;
        return this;
    }

    /** Gives the call `ms` to answer, for a tool that holds it longer than the client's default. */
    public timeout(ms: number): this {
        this.options.timeoutMs = ms;
        return this;
    }

    /** Sends a progress token and calls `listener` with each progress notification, as it arrives. */
    public onProgress(listener: (progress: number, total?: number) => void): this {
        this.options.onProgress = listener;
        return this;
    }

    /** Closes the call's stream once `trigger` settles: the server aborts its GGCall.signal, and the call ends
     *  with MCP_CANCELLED unless it answered first. `trigger` must still be pending: a settled one cancels before
     *  the request is sent. */
    public cancelWhen(trigger: PromiseLike<unknown>): this {
        const controller = new AbortController();
        const abort = () => controller.abort();
        trigger.then(abort, abort);
        this.options.signal = controller.signal;
        return this;
    }
}
