import {useCallback, useSyncExternalStore} from "react";
import {canonicalJson} from "../channel/canonicalKey";
import type {GGChannel} from "../channel/GGChannel";
import type {GGChannelState, GGChannelStateParams, GGChannelSubscriber} from "../client/GGChannelState";

/** `state` for `subscriber` and `params`, subscribed while the component is mounted: `undefined` for the subscriber
 *  stays unsubscribed and gives `initial`. */
export function useChannelState<C extends GGChannel<any, any, any, any>, S>(
    state: GGChannelState<C, S>,
    subscriber: GGChannelSubscriber | undefined,
    ...params: GGChannelStateParams<C>
): S {
    // Stands for params: a new object with the same fields must not resubscribe.
    const key = canonicalJson(params[0] ?? null);
    const subscribe = useCallback(
        (listener: () => void) => subscriber ? state.watch(subscriber, listener, ...params) : () => undefined,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [state, subscriber, key],
    );
    const read = () => state.get(subscriber, ...params);
    return useSyncExternalStore(subscribe, read, read);
}
