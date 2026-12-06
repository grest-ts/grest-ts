import type http from "http";
import type {HttpMethod} from "@grest-ts/common";
import {GGContractExecutor, GGContractMethod, GGSchemaBinaryData, PAYLOAD_TOO_LARGE, VALIDATION_ERROR} from "@grest-ts/schema";
import {ClientHttpRouteToRpcTransformServerConfig, applyRequestMiddleware, bodyEndedEarly} from "@grest-ts/http";
import type {GGTransportMiddleware} from "@grest-ts/context";
import Busboy from "busboy";

type NonJsonDecoder = (raw: GGSchemaBinaryData) => Promise<unknown>;

/** The cap on an upload's whole multipart body when its contract method sets no `maxBodyBytes`. */
const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export class GGFileUploadRequestParser {

    protected readonly contract: GGContractMethod
    private readonly middlewares: readonly GGTransportMiddleware[]
    private readonly decoderMap: Map<string, NonJsonDecoder>

    constructor(
        _method: HttpMethod,
        _pathTemplate: string,
        config: ClientHttpRouteToRpcTransformServerConfig
    ) {
        this.contract = config.contract
        this.middlewares = config.middlewares
        this.decoderMap = this.contract.input?.collectNonJsonDecoders() ?? new Map()
    }

    public readRequest = async (req: http.IncomingMessage): Promise<unknown> => {
        const url = req.url || '/'
        const qIndex = url.indexOf('?')
        const queryArgs = this.parseQueryString(qIndex === -1 ? '' : url.substring(qIndex + 1))
        await applyRequestMiddleware(req, queryArgs, this.middlewares)

        return await this.parseMultipartBody(req);
    }

    public validateInput = (rawInput: unknown): unknown => {
        return GGContractExecutor.parseInput(this.contract.input, rawInput);
    }

    private parseQueryString(rawQuery: string): Record<string, string | string[]> {
        const result: Record<string, string | string[]> = {}
        if (rawQuery) {
            const params = new URLSearchParams(rawQuery)
            for (const [key, value] of params.entries()) {
                result[key] = value
            }
        }
        return result;
    }

    private async parseMultipartBody(req: http.IncomingMessage): Promise<unknown> {
        const {jsonStr, files} = await this.parseBusboy(req);

        const parsed = jsonStr ? parseJsonPart(jsonStr) : {};

        // Decode each binary part and set at its path in the parsed object
        const decodePromises: Promise<void>[] = [];
        for (const {path, blob, filename} of files) {
            const decoder = this.findDecoder(path);
            if (!decoder) continue;

            const raw: GGSchemaBinaryData = {path, blob, filename};
            decodePromises.push(
                decoder(raw).then(value => {
                    setAtPath(parsed, path, value);
                })
            );
        }
        await Promise.all(decodePromises);

        return parsed;
    }

    private findDecoder(fieldName: string): NonJsonDecoder | undefined {
        // Exact match first
        const exact = this.decoderMap.get(fieldName);
        if (exact) return exact;

        // Replace numeric segments with * for array element matching
        // e.g. "files.0" -> "files.*", "meta.docs.2" -> "meta.docs.*"
        const wildcardPath = fieldName.replace(/\.\d+/g, '.*');
        if (wildcardPath !== fieldName) {
            return this.decoderMap.get(wildcardPath);
        }
        return undefined;
    }

    private parseBusboy(req: http.IncomingMessage): Promise<{jsonStr: string | undefined, files: GGSchemaBinaryData[]}> {
        const maxBytes = this.contract.maxBodyBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
        return new Promise((resolve, reject) => {
            // A request the client dropped before this read began emits nothing more.
            if (req.destroyed) return reject(bodyEndedEarly());
            let jsonStr: string | undefined;
            const files: GGSchemaBinaryData[] = [];
            let busboy: Busboy.Busboy;
            try {
                busboy = Busboy({headers: req.headers, limits: {fieldSize: maxBytes}});
            } catch {
                // Busboy throws on a content type it can't parse: not multipart, or no boundary.
                throw new VALIDATION_ERROR([], {displayMessage: "Upload body is not multipart/form-data"});
            }

            let total = 0;
            const count = (chunk: Buffer) => {
                total += chunk.length;
                if (total <= maxBytes) return;
                // Past the cap the rest isn't parsed, but it's read to its end so the 413 reaches the client, through a
                // proxy too.
                req.off('data', count).unpipe(busboy).resume();
                req.once('end', () => reject(new PAYLOAD_TOO_LARGE({displayMessage: `Upload exceeds the limit of ${maxBytes} bytes`})));
            };
            req.on('data', count);
            req.on('error', () => reject(bodyEndedEarly()));

            busboy.on('field', (fieldName: string, value: string) => {
                if (fieldName === '__json') {
                    jsonStr = value;
                }
            });

            // An application/octet-stream part with no filename is a file too.
            busboy.on('file', (fieldName: string, stream: NodeJS.ReadableStream, info: { filename?: string, encoding: string, mimeType: string }) => {
                const chunks: Buffer<ArrayBuffer>[] = [];
                stream.on('data', (chunk: Buffer<ArrayBuffer>) => chunks.push(chunk));
                stream.on('end', () => {
                    // Busboy decodes filenames as Latin-1, but browsers send UTF-8.
                    const filename = info.filename && Buffer.from(info.filename, 'latin1').toString('utf-8');
                    files.push({path: fieldName, blob: new Blob(chunks, {type: info.mimeType}), filename});
                });
            });

            busboy.on('finish', () => resolve({jsonStr, files}));
            busboy.on('error', () => reject(new VALIDATION_ERROR([], {displayMessage: "Upload body is not valid multipart/form-data"})));

            req.pipe(busboy);
        });
    }
}

function parseJsonPart(jsonStr: string): unknown {
    try {
        return JSON.parse(jsonStr);
    } catch {
        throw new VALIDATION_ERROR([], {displayMessage: "Upload's __json part is not valid JSON"});
    }
}

// --------------------------------------------------------------------------------------------------------
// Path utility
// --------------------------------------------------------------------------------------------------------

function setAtPath(obj: any, path: string, value: unknown): void {
    const parts = path.split(".");
    let current = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        const nextPart = parts[i + 1];
        if (current[part] === undefined || current[part] === null) {
            // Create array for numeric next parts, object otherwise
            current[part] = /^\d+$/.test(nextPart) ? [] : {};
        }
        current = current[part];
    }
    const lastPart = parts[parts.length - 1];
    current[lastPart] = value;
}
