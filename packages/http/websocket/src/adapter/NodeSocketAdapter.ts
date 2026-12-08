import WebSocket from "ws";
import type {Socket} from "net";
import {SocketAdapter} from "../socket/SocketAdapter";

export interface NodeSocketAdapterOptions {
    headers?: Record<string, string>;
    /** Dial this unix socket instead of the URL's host; the URL still gives the path and Host header. */
    socketPath?: string;
    /** Subprotocols to offer on the upgrade (`Sec-WebSocket-Protocol`). */
    protocols?: string[];
}

// Registered by the node entry: getDefaultAdapter's import() brings this file into the browser bundle, so no `net` here.
let connectUnix: ((socketPath: string) => Socket) | undefined;

export function _registerUnixConnect(connect: (socketPath: string) => Socket): void {
    connectUnix = connect;
}

export class NodeSocketAdapter implements SocketAdapter {
    private ws: WebSocket;
    private messageWrappers = new WeakMap<(data: string) => void, (rawMessage: Buffer) => void>();

    constructor(urlOrSocket: string | WebSocket, options?: NodeSocketAdapterOptions) {
        if (typeof urlOrSocket === 'string') {
            const socketPath = options?.socketPath;
            this.ws = new WebSocket(urlOrSocket, options?.protocols, {
                headers: options?.headers,
                createConnection: socketPath === undefined ? undefined : () => {
                    if (!connectUnix) throw new Error("WebSocket over a unix socket needs the node entry of @grest-ts/websocket.");
                    return connectUnix(socketPath);
                },
            });
        } else {
            this.ws = urlOrSocket;
        }
    }

    send(message: string): void {
        this.ws.send(message);
    }

    close(): void {
        this.ws.close();
    }

    onOpen(handler: () => void): void {
        this.ws.on('open', handler);
    }

    onMessage(handler: (data: string) => void): void {
        const wrapper = (rawMessage: Buffer) => handler(String(rawMessage))
        this.messageWrappers.set(handler, wrapper);
        this.ws.on('message', wrapper);
    }

    onClose(handler: (code: number) => void): void {
        this.ws.on('close', handler);
    }

    onError(handler: (error: Error) => void): void {
        this.ws.on('error', handler);
    }

    offOpen(handler: () => void): void {
        this.ws.off('open', handler);
    }

    offMessage(handler: (data: string) => void): void {
        const wrapper = this.messageWrappers.get(handler);
        if (wrapper) {
            this.ws.off('message', wrapper);
            this.messageWrappers.delete(handler);
        }
    }

    offClose(handler: (code: number) => void): void {
        this.ws.off('close', handler);
    }

    offError(handler: (error: Error) => void): void {
        this.ws.off('error', handler);
    }

    ping(): void {
        this.ws.ping();
    }

    onPong(handler: () => void): void {
        this.ws.on('pong', handler);
    }

    sendRaw(data: Uint8Array | string): void {
        this.ws.send(data);
    }

    pause(): void {
        this.ws.pause();
    }

    resume(): void {
        this.ws.resume();
    }

    bufferedAmount(): number {
        return this.ws.bufferedAmount;
    }

    onRawMessage(handler: (data: Uint8Array, isBinary: boolean) => void): void {
        // node `ws` delivers every frame as a Buffer (a Uint8Array subclass) plus the frame type.
        this.ws.on('message', (raw: Buffer, isBinary: boolean) => handler(raw, isBinary));
    }
}
