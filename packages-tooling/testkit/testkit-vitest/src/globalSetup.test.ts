import {execFileSync} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it, onTestFinished} from "vitest";

it("keeps live slots distinct across temp directories and reuses them after exit", () => {
    const home = mkdtempSync(join(tmpdir(), "gg-slots-"));
    onTestFinished(() => rmSync(home, {recursive: true, force: true}));
    const claim = () => execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
        import {setup} from "@grest-ts/testkit-vitest/globalSetup";
        for (const dir of ["a", "b"]) {
            process.env.TMPDIR = process.env.TEMP = process.env.TMP = process.env.HOME + "/" + dir;
            delete process.env.GG_TEST_SLOT;
            setup({provide() {}, config: {}});
            console.log(process.env.GG_TEST_SLOT);
        }
    `], {env: {...process.env, HOME: home, USERPROFILE: home}, encoding: "utf8", timeout: 10000});
    expect(claim()).toBe("0\n1\n");
    expect(claim()).toBe("0\n1\n");
}, 25000);
