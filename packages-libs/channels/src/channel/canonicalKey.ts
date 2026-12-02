/** UTF-8 bytes a canonical key may have: it becomes part of a bus subject. */
export const MAX_KEY_BYTES = 512;

const utf8 = new TextEncoder();

/**
 * The one serialization of a key both a publisher and a resolver produce, whatever version of this code they run:
 * JSON with object keys sorted by UTF-16 code unit, no whitespace, strings in NFC, `-0` as `0`, `undefined` fields
 * left out. A drift here loses events silently, so the format is frozen by the golden vectors in its test.
 */
export function canonicalJson(value: unknown): string {
    if (value === null) return "null";
    switch (typeof value) {
        case "string":
            return JSON.stringify(value.normalize("NFC"));
        case "number":
            if (!Number.isFinite(value)) throw new Error(`Channel key: ${value} has no JSON form`);
            return Object.is(value, -0) ? "0" : JSON.stringify(value);
        case "boolean":
            return value ? "true" : "false";
        case "object": {
            if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
            const fields = new Map<string, unknown>();
            for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
                if (v === undefined) continue;
                const name = k.normalize("NFC");
                if (fields.has(name)) throw new Error(`Channel key: fields "${name}" collide once normalized to NFC`);
                fields.set(name, v);
            }
            // Sorted after normalizing, so NFC and NFD spellings of a field name land in the same place.
            return "{" + [...fields.keys()].sort().map(k => JSON.stringify(k) + ":" + canonicalJson(fields.get(k))).join(",") + "}";
        }
        default:
            throw new Error(`Channel key: a ${typeof value} has no JSON form`);
    }
}

export function assertKeySize(key: string, channel: string): void {
    const bytes = utf8.encode(key).length;
    if (bytes > MAX_KEY_BYTES) {
        throw new Error(`Channel ${channel}: key is ${bytes} UTF-8 bytes, more than ${MAX_KEY_BYTES}`);
    }
}
