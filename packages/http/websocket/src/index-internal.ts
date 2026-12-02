// Internal entry — for this package's own tests and sibling framework packages. Not public API; no stability guarantee.
export {GGSocketPool} from "./client/GGSocketPool";
export type {SocketAdapter} from "./socket/SocketAdapter";
export {assertValidSocketPath} from "./schema/socketPath";
export {GG_WS_SOCKET} from "./server/GG_WS_SOCKET";
export {startWebSocketServer} from "./server/GGWebSocketSchema.startServer";
export {Message} from "./socket/SocketMessage";
export type {GGSocket} from "./socket/GGSocket";
