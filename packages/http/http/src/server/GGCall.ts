import type http from "http";
import {GGContextKey} from "@grest-ts/context";
import {IsAny} from "@grest-ts/schema";

export type GGCallProgress = (progress: number, total?: number) => void

const NEVER_ABORTED = new AbortController().signal;

/**
 * The running contract call, whatever its transport. The transport sets the keys in the call's context; the
 * implementation reads `GGCall.signal` and reports with `GGCall.progress()`.
 */
export class GGCall {
    /** The call's signal, built on first read: most calls never read it. */
    public static readonly SIGNAL = new GGContextKey<() => AbortSignal>("ggCallSignal", IsAny);
    public static readonly PROGRESS = new GGContextKey<GGCallProgress>("ggCallProgress", IsAny);

    /** Aborts when the caller is gone: an HTTP client disconnected, an MCP call cancelled. Outside a call it never does. */
    public static get signal(): AbortSignal {
        return GGCall.SIGNAL.get()?.() ?? NEVER_ABORTED;
    }

    /** Reports how far the call is, where the transport carries it (MCP, when the client asked); a no-op elsewhere. */
    public static progress(progress: number, total?: number): void {
        GGCall.PROGRESS.get()?.(progress, total);
    }
}

/** For a transport: a signal that aborts when the connection closes before the response was sent, built once on first call. */
export function abortedOnClose(res: http.ServerResponse): () => AbortSignal {
    let signal: AbortSignal | undefined;
    return () => {
        if (signal) return signal;
        const controller = new AbortController();
        const abort = () => {
            if (!res.writableFinished) controller.abort();
        };
        if (res.closed) abort();
        else res.once("close", abort);
        return signal = controller.signal;
    };
}
