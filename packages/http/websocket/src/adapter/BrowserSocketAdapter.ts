import {SocketAdapter} from "../socket/SocketAdapter";

export class BrowserSocketAdapter implements SocketAdapter {
    private ws: globalThis.WebSocket;
    private messageWrappers = new WeakMap<(data: string) => void, (event: MessageEvent) => void>();
    private errorWrappers = new WeakMap<(error: Error) => void, (event: Event) => void>();
    private closeWrappers = new WeakMap<(code: number) => void, (event: CloseEvent) => void>();

    constructor(url: string, options?: {socketPath?: string, protocols?: string[]}) {
        if (options?.socketPath !== undefined) {
            throw new Error("connectionSettings.socketPath is node-only: a browser can't dial a unix socket.");
        }
        this.ws = new WebSocket(url, options?.protocols);
        // Binary frames surface as ArrayBuffer (raw sockets); text frames are unaffected,
        // so the typed Message path keeps receiving strings.
        this.ws.binaryType = 'arraybuffer';
    }

    send(message: string): void {
        this.ws.send(message);
    }

    close(): void {
        this.ws.close();
    }

    onOpen(handler: () => void): void {
        this.ws.addEventListener('open', handler);
    }

    onMessage(handler: (data: string) => void): void {
        const wrapper = (event: MessageEvent) => handler(event.data);
        this.messageWrappers.set(handler, wrapper);
        this.ws.addEventListener('message', wrapper);
    }

    onClose(handler: (code: number) => void): void {
        const wrapper = (event: CloseEvent) => handler(event.code);
        this.closeWrappers.set(handler, wrapper);
        this.ws.addEventListener('close', wrapper);
    }

    onError(handler: (error: Error) => void): void {
        const wrapper = (event: Event) => handler(new Error('WebSocket error: ' + event.type));
        this.errorWrappers.set(handler, wrapper);
        this.ws.addEventListener('error', wrapper);
    }

    offOpen(handler: () => void): void {
        this.ws.removeEventListener('open', handler);
    }

    offMessage(handler: (data: string) => void): void {
        const wrapper = this.messageWrappers.get(handler);
        if (wrapper) {
            this.ws.removeEventListener('message', wrapper);
            this.messageWrappers.delete(handler);
        }
    }

    offClose(handler: (code: number) => void): void {
        const wrapper = this.closeWrappers.get(handler);
        if (wrapper) {
            this.ws.removeEventListener('close', wrapper);
            this.closeWrappers.delete(handler);
        }
    }

    offError(handler: (error: Error) => void): void {
        const wrapper = this.errorWrappers.get(handler);
        if (wrapper) {
            this.ws.removeEventListener('error', wrapper);
            this.errorWrappers.delete(handler);
        }
    }

    sendRaw(data: Uint8Array | string): void {
        // lib.dom over-narrows BufferSource to ArrayBuffer-backed views (excludes SharedArrayBuffer);
        // a plain Uint8Array is always valid input to WebSocket.send.
        this.ws.send(data as unknown as ArrayBufferView<ArrayBuffer>);
    }

    onRawMessage(handler: (data: Uint8Array, isBinary: boolean) => void): void {
        this.ws.addEventListener('message', (event: MessageEvent) => {
            const d = event.data;
            // A text frame arrives as a string; a binary frame as ArrayBuffer (binaryType above).
            if (typeof d === 'string') handler(new TextEncoder().encode(d), false);
            else handler(new Uint8Array(d as ArrayBuffer), true);
        });
    }

    bufferedAmount(): number {
        return this.ws.bufferedAmount;
    }
}
