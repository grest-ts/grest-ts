import type http from "http";
import {GGContextKey} from "@grest-ts/context";
import {GGSchema, IsAny} from "@grest-ts/schema";

export type GGCallProgress = (progress: number, total?: number) => void

const NEVER_ABORTED = new AbortController().signal;

/**
 * The running contract call, whatever its transport. The transport sets the keys in the call's context; the
 * implementation reads `GGCall.signal` and reports with `GGCall.progress()`.
 */
export class GGCall {
    public static readonly SIGNAL = new GGContextKey<AbortSignal>("ggCallSignal", IsAny as unknown as GGSchema<AbortSignal>);
    public static readonly PROGRESS = new GGContextKey<GGCallProgress>("ggCallProgress", IsAny as unknown as GGSchema<GGCallProgress>);

    /** Aborts when the caller is gone: an HTTP client disconnected, an MCP call cancelled. Outside a call it never does. */
    public static get signal(): AbortSignal {
        return GGCall.SIGNAL.get() ?? NEVER_ABORTED;
    }

    /** Reports how far the call is, where the transport carries it (MCP, when the client asked); a no-op elsewhere. */
    public static progress(progress: number, total?: number): void {
        GGCall.PROGRESS.get()?.(progress, total);
    }
}

/** For a transport: a signal that aborts when the connection closes before the response was sent. */
export function abortedOnClose(res: http.ServerResponse): AbortSignal {
    const controller = new AbortController();
    res.once("close", () => {
        if (!res.writableFinished) controller.abort();
    });
    return controller.signal;
}
