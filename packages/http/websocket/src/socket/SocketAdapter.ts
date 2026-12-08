export interface SocketAdapter {
    send(message: string): void;

    close(): void;

    onOpen(handler: () => void): void;

    onMessage(handler: (data: string) => void): void;

    /** `code` is the WebSocket close code (1006 when the link dropped without a close frame). */
    onClose(handler: (code: number) => void): void;

    onError(handler: (error: Error) => void): void;

    offOpen(handler: () => void): void;

    offMessage(handler: (data: string) => void): void;

    offClose(handler: (code: number) => void): void;

    offError(handler: (error: Error) => void): void;

    /**
     * Send a protocol-level PING frame. The peer auto-responds with a PONG.
     * Optional: browsers cannot initiate pings (the native WebSocket API does not expose it).
     * Node can; use this for dead-connection detection.
     */
    ping?(): void;

    /**
     * Register a handler for PONG frames received from the peer.
     * Paired with `ping()` — only supported by adapters that also support ping.
     */
    onPong?(handler: () => void): void;

    /**
     * Send a raw frame (binary bytes or text) — used by raw byte-stream sockets after
     * the handshake, bypassing the typed Message protocol.
     */
    sendRaw?(data: Uint8Array | string): void;

    /**
     * Receive raw frames as bytes — the byte-stream counterpart of `onMessage`. `isBinary`
     * preserves the WebSocket frame type (binary vs text), which an app protocol may rely on
     * (e.g. a terminal: text control JSON vs binary keystrokes).
     */
    onRawMessage?(handler: (data: Uint8Array, isBinary: boolean) => void): void;

    /**
     * Stop / restart reading inbound frames (backpressure for a byte stream piped elsewhere).
     * Optional: browsers can't pause a WebSocket.
     */
    pause?(): void;
    resume?(): void;

    /** Bytes queued for sending but not yet written to the network. */
    bufferedAmount?(): number;
}
