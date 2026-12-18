import assert from "node:assert/strict"
import {execFileSync, spawnSync} from "node:child_process"
import {existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {dirname, join, resolve} from "node:path"
import {test} from "node:test"

const root = resolve(import.meta.dirname, "../..")
const read = file => readFileSync(join(root, file), "utf8")
const skills = ".agents/skills"
const temporary = t => {
    const dir = mkdtempSync(join(tmpdir(), "grest-guidance-"))
    t.after(() => rmSync(dir, {recursive: true, force: true}))
    return dir
}

test("the marketplace exports the portable skills and their bundled references", () => {
    const plugin = JSON.parse(read(".claude-plugin/marketplace.json")).plugins[0]
    assert.equal(plugin.source, "./.agents")
    for (const name of ["grest-ts", "grest-ts-review", "scalability-review"]) {
        const body = read(join(skills, name, "SKILL.md"))
        assert.ok(body.startsWith(`---\nname: ${name}\ndescription: `))
        for (const [, file] of body.matchAll(/`(references\/[\w.-]+\.md)`/g)) read(join(skills, name, file))
    }
    const github = "https://github.com/grest-ts/grest-ts/blob/dev/"
    for (const file of globSync(skills + "/grest-ts/**/*.md", {cwd: root})) {
        for (const [, href] of read(file).matchAll(/\]\(([^)#\s]+)(?:#[^)]+)?\)/g)) {
            if (/^https?:/.test(href) && !href.startsWith(github)) continue
            const target = href.startsWith(github) ? href.slice(github.length) : join(dirname(file), href)
            assert.ok(existsSync(join(root, target)), file + " links to missing " + href)
        }
    }
})

test("the portable checker runs outside the repository and reports a misplaced import", t => {
    const cwd = temporary(t)
    writeFileSync(join(cwd, "service.ts"), 'import {mockable} from "@grest-ts/testkit"')
    const checker = join(root, skills, "grest-ts-review/scripts/grest-conventions-check.mjs")
    const result = spawnSync(process.execPath, [checker, "--json", "service.ts"], {cwd, encoding: "utf8"})
    assert.equal(result.status, 1, result.stderr)
    assert.equal(JSON.parse(result.stdout).findings[0].rule, "GR001")
})

test("the repository and packed starter deliver only AGENTS.md as project guidance", t => {
    const cwd = temporary(t)
    const starter = join(root, "packages-tooling/create-starter")
    const archive = execFileSync("npm", ["pack", "--silent", "--pack-destination", cwd], {cwd: starter, encoding: "utf8"}).trim()
    execFileSync("tar", ["-xzf", archive], {cwd})
    execFileSync(process.execPath, ["package/index.mjs", "sample"], {cwd})
    const project = join(cwd, "sample")
    for (const dir of [root, project]) {
        for (const name of [".cursor", ".cursorrules", "CLAUDE.md", "CODEX.md", "GEMINI.md", "project-context.md"]) {
            assert.ok(!existsSync(join(dir, name)), join(dir, name))
        }
    }
    assert.equal(read("AGENTS.md"), read("scripts/ai-rules/contributing.md"))
    const guide = readFileSync(join(project, "AGENTS.md"), "utf8")
    assert.equal(guide, read("scripts/ai-rules/project-context.md"))
    assert.match(guide, /^# Project context/)
    assert.doesNotMatch(guide, /Claude Code|\/plugin install|@newproject\//)
})
