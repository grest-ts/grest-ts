import {readdirSync} from "node:fs"
import {GGContractClass, GGContractFunction, GGDuplexContract, GGRawSocketContract, redundantErrors} from "@grest-ts/schema"

const API_DIR = new URL("../src/api/", import.meta.url)

function contractOf(value: unknown) {
    const contract = value !== null && typeof value === "object" && "contract" in value ? value.contract : value
    const known = contract instanceof GGContractClass || contract instanceof GGContractFunction
        || contract instanceof GGDuplexContract || contract instanceof GGRawSocketContract
    return known ? contract : undefined
}

describe("contracts list only what their handlers throw", () => {
    test("no example contract lists an error the framework implies", async () => {
        const found: string[] = []
        let checked = 0
        for (const file of readdirSync(API_DIR).filter(f => f.endsWith(".ts"))) {
            const module: Record<string, unknown> = await import(new URL(file, API_DIR).href)
            for (const [name, value] of Object.entries(module)) {
                const contract = contractOf(value)
                if (!contract) continue
                checked++
                found.push(...redundantErrors(contract).map(r => `${file} ${name}.${r.method}: ${r.error}`))
            }
        }
        expect(checked).toBeGreaterThan(50)
        expect(found).toEqual([])
    })
})
