import {GGContractMethod} from "./GGContractClass";
import {GGContractFunction} from "./GGContractFunction";
import {assertNoRequirements} from "./permission/requirementMethod";

export interface GGRawSocketContractDefinition {
    connect: GGContractMethod
    customClient?: boolean
    protocols?: readonly string[]
    /** The largest frame a client may send, in bytes; a bigger one closes the connection. Default 1 MiB. */
    maxFrameBytes?: number
}

const DEFAULT_MAX_FRAME_BYTES = 1024 * 1024;

/**
 * Byte-stream socket contract — sibling of GGDuplexContract. Documents only `connect`
 * (path/auth/query/connect-errors); the body is opaque bytes, so there are no message maps.
 *
 * `customClient: true` is the foreign-passthrough mode (the client is not grest-ts: auth runs
 * at the HTTP upgrade, no in-band handshake, no grest-ts client). `protocols` (subprotocol echo)
 * applies only then. Default is a grest-ts-both-ends byte stream with handshake auth.
 */
export class GGRawSocketContract<TDef extends GGRawSocketContractDefinition> {

    public readonly name: string
    public readonly connect: GGContractFunction<TDef["connect"]>
    public readonly customClient: boolean
    public readonly protocols?: readonly string[]
    public readonly maxFrameBytes: number

    constructor(name: string, def: TDef) {
        this.name = name;
        assertNoRequirements(name, {connect: def.connect});
        this.connect = new GGContractFunction(def.connect);
        this.customClient = def.customClient === true;
        this.protocols = def.protocols;
        this.maxFrameBytes = def.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
        if (!Number.isInteger(this.maxFrameBytes) || this.maxFrameBytes <= 0) throw new Error(`${name}.maxFrameBytes must be a positive integer`);
        Object.freeze(this);
    }
}
