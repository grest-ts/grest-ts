import {GGTest, mockOf} from "@grest-ts/testkit"
import type {} from "@grest-ts/config/testkit"
import type {} from "@grest-ts/job/testkit"
import {sleep} from "@grest-ts/common"
import {COUNTING, CountingSource, JobTestConfig, JobTestRuntime, processed} from "./JobTestRuntime"

describe("GGJobRunner in a GGTest runtime", () => {
    const t = GGTest.startInline(JobTestRuntime)

    test("jobs don't run on their own", async () => {
        await sleep(300)
        expect(processed).toEqual([])
    })

    test("t.jobs.run runs a job now and reports it", async () => {
        await t.jobs.run("counting").toEqual({result: "DONE", rows: 1, failed: 0, batches: 1})
        expect(processed).toHaveLength(1)
    })

    test("a run sees the test's mocks", async () => {
        await t.jobs.run("counting")
            .with(mockOf(CountingSource).rows.andReturn([7, -1, 8]))
            .toEqual({result: "DONE", rows: 3, failed: 1, batches: 1})
    })

    test("a disabled job reports DISABLED", async () => {
        await t.config.update(JobTestConfig.counting, {...COUNTING, enabled: false})
        await t.jobs.run("counting").toMatchObject({result: "DISABLED", rows: 0})
        await t.config.update(JobTestConfig.counting, COUNTING)
    })

    test("a run that fails, or of an unknown job, fails the test action", async () => {
        await expect(t.jobs.run("counting").with(mockOf(CountingSource).rows.andReturn(() => { throw new Error("db down") }))).rejects.toThrow(/db down/)
        await expect(t.jobs.run("nope")).rejects.toThrow(/No job nope/)
    })

    test("t.jobs.start runs them on their schedule, and settings apply live", async () => {
        await GGTest.clock.freeze()
        await t.jobs.start()
        // Past the lock a failed run of an earlier test may still hold.
        await GGTest.clock.advance(COUNTING.timeoutMs)
        const started = processed.length
        await GGTest.clock.advance(COUNTING.intervalMs)
        await GGTest.clock.advance(COUNTING.intervalMs)
        expect(processed.length).toBeGreaterThan(started + 1)

        await t.config.update(JobTestConfig.counting, {...COUNTING, enabled: false})
        const count = processed.length
        await GGTest.clock.advance(COUNTING.intervalMs)
        await GGTest.clock.advance(COUNTING.intervalMs)
        expect(processed.length).toBe(count)

        await t.config.update(JobTestConfig.counting, {...COUNTING, enabled: true})
        await GGTest.clock.advance(COUNTING.intervalMs)
        expect(processed.length).toBeGreaterThan(count)
    })
})
