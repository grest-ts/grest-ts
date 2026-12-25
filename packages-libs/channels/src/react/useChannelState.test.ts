import {describe, expect, test} from "vitest";
import {createElement, type ReactNode} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {GGContractClass, IsNumber, IsObject} from "@grest-ts/schema";
import {GGChannel} from "../channel/GGChannel";
import {GGChannelState, type GGChannelSubscriber} from "../client/GGChannelState";
import type {GGChannelSubscription} from "../client/GGChannelClient";
import {useChannelState} from "./useChannelState";

const Counter = new GGChannel("counter", {
    events: new GGContractClass("CounterEvents", {added: {input: IsObject({by: IsNumber})}}),
    snapshot: IsObject({count: IsNumber}),
});

const counter = new GGChannelState(Counter, {initial: 0, on: {snapshot: (_, {count}) => count}});

function render(subscriber: GGChannelSubscriber | undefined): string {
    const Probe = (): ReactNode => String(useChannelState(counter, subscriber));
    return renderToStaticMarkup(createElement(Probe));
}

describe("useChannelState", () => {
    test("reads the state the subscriber's watchers share", () => {
        const subscriber = {
            subscribe: (_channel: unknown, handlers: {snapshot: (data: {count: number}) => void}) => {
                handlers.snapshot({count: 7});
                return {
                    state: "live",
                    onState: () => () => undefined,
                    resync: () => undefined,
                    close: () => undefined,
                } as GGChannelSubscription;
            },
        } as GGChannelSubscriber;
        const stop = counter.watch(subscriber, () => undefined);
        expect(render(subscriber)).toBe("7");
        stop();
    });

    test("without a subscriber gives initial", () => {
        expect(render(undefined)).toBe("0");
    });
});
