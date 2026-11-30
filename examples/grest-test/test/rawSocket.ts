import WebSocket from "ws"

const DELIM = ":"
const HANDSHAKE = "h", HANDSHAKE_OK = "k", HANDSHAKE_ERR = "x", REQ = "r", RES = "s"
const frame = (type: string, path: string, id: string, data: unknown): string =>
    `${type}${DELIM}${path}${DELIM}${id}${DELIM}${data !== undefined ? JSON.stringify(data) : ""}`
const parseFrame = (raw: unknown): {type: string; id: string; data: any} => {
    const parts = String(raw).split(DELIM)
    const dataStr = parts.length > 3 ? parts.slice(3).join(DELIM) : undefined
    let data: any = undefined
    if (dataStr) { try { data = JSON.parse(dataStr) } catch { /* keep undefined */ } }
    return {type: parts[0], id: parts[2], data}
}

export interface RawSocket {
    call(method: string, data: unknown): Promise<any>
    close(): void
}

/**
 * A socket that sends frames as given: the typed clients validate input before sending, so a test that needs the
 * server to see invalid input uses this. Authenticates with `headers` in the in-band handshake.
 */
export const openRawSocket = (url: string, api: string, headers: Record<string, string>): Promise<RawSocket> =>
    new Promise((resolve, reject) => {
        const ws = new WebSocket(url)
        let nextId = 1
        let settled = false
        const pending = new Map<string, (data: any) => void>()
        ws.on("open", () => ws.send(frame(HANDSHAKE, "", "", headers)))
        ws.on("message", (raw: Buffer) => {
            const msg = parseFrame(raw)
            if (msg.type === HANDSHAKE_OK) {
                settled = true
                resolve({
                    call: (method, data) => new Promise<any>((res2, rej2) => {
                        const id = String(nextId++)
                        const timer = setTimeout(() => { pending.delete(id); rej2(new Error(`ws ${method} timed out`)) }, 5000)
                        pending.set(id, (d) => { clearTimeout(timer); res2(d) })
                        ws.send(frame(REQ, `${api}.${method}`, id, data))
                    }),
                    close: () => ws.close(),
                })
            } else if (msg.type === HANDSHAKE_ERR) {
                settled = true; ws.close(); reject(msg.data ?? {type: "UNKNOWN"})
            } else if (msg.type === RES) {
                const cb = pending.get(msg.id)
                if (cb) { pending.delete(msg.id); cb(msg.data) }
            }
        })
        ws.on("error", (err) => { if (!settled) { settled = true; reject(err) } })
        ws.on("close", () => { if (!settled) { settled = true; reject(new Error("closed before handshake")) } })
    })
