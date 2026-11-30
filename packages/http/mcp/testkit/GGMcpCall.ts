import type {GGContext} from "@grest-ts/context";
import {GGHttpCall} from "@grest-ts/http/testkit";
import {ERROR, GGPromise, OK} from "@grest-ts/schema";
import type {GGMcpRequestOptions} from "./mcpTestClient";

/** A test's MCP request: GGHttpCall's assertions, and a tool call's progress and cancellation. */
export class GGMcpCall<InputData, SuccessData, ErrorsUnion extends ERROR<any, any>> extends GGHttpCall<InputData, SuccessData, ErrorsUnion> {

    private readonly options: GGMcpRequestOptions;

    constructor(ctx: GGContext, name: string, data: unknown, run: (data: unknown, options: GGMcpRequestOptions) => Promise<OK<unknown> | ERROR<string, unknown>>) {
        const options: GGMcpRequestOptions = {};
        super(ctx, name, data, input => new GGPromise(run(input, options)), "MCP");
        this.options = options;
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
