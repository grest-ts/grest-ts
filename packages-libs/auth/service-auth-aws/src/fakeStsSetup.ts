import {GGFakeSts} from "./GGFakeSts"

let sts: GGFakeSts | undefined

/** Vitest globalSetup: starts a `GGFakeSts` and sets `GGFakeSts.ENDPOINT_ENV`, which the workers vitest starts after it inherit. */
export async function setup(): Promise<void> {
    sts = await GGFakeSts.start()
    process.env[GGFakeSts.ENDPOINT_ENV] = sts.endpoint
}

export async function teardown(): Promise<void> {
    await sts?.close()
}
