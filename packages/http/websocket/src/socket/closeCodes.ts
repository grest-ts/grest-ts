/**
 * Close codes a socket server (or a front) sends before the handshake completes. A grest-ts client
 * reads 4001 as NOT_AUTHORIZED and 4003 as FORBIDDEN; any other code before the handshake is a
 * retryable failure.
 */
export const CLOSE_UNAUTHORIZED = 4001;
export const CLOSE_FORBIDDEN = 4003;
/** No HANDSHAKE frame arrived in time. */
export const CLOSE_HANDSHAKE_TIMEOUT = 4008;
/** RFC 6455: the server hit an unexpected condition. */
export const CLOSE_INTERNAL_ERROR = 1011;
