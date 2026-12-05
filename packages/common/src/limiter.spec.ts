import {describe, expect, test} from "vitest";
import {limiter} from "./limiter";

describe("limiter", () => {
    test("runs at most n at once, the rest in order, and a failed task frees its slot", async () => {
        const slot = limiter(2);
        const started: number[] = [];
        const finish: Array<(ok: boolean) => void> = [];
        const runs = [0, 1, 2, 3].map(i => slot(() => new Promise<void>((resolve, reject) => {
            started.push(i);
            finish[i] = ok => ok ? resolve() : reject(new Error("failed"));
        })));
        await Promise.resolve();
        expect(started).toEqual([0, 1]);
        finish[0](false);
        await expect(runs[0]).rejects.toThrow("failed");
        expect(started).toEqual([0, 1, 2]);
        finish[1](true);
        finish[2](true);
        await runs[2];
        finish[3](true);
        await Promise.all(runs.slice(1));
        expect(started).toEqual([0, 1, 2, 3]);
    });
});
