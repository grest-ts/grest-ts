import {existsSync, readFileSync, readdirSync, rmSync} from "fs"
import {dirname, join, relative, resolve, sep} from "path"
import {PackagerFile} from "./PackagerFile"
import type {GGPackageInfo} from "./GGParser"

const PLUGIN_MANIFEST = {
    name: "grest-ts",
    description: "Framework conventions, anti-patterns, per-package reference docs, and a scalability review for grest-ts. Activates whenever Claude works in a project that uses @grest-ts/* packages.",
    author: {name: "grest-ts"},
    homepage: "https://github.com/grest-ts/grest-ts",
    repository: "https://github.com/grest-ts/grest-ts",
}

/** Generate project guides and bundle published package docs with the portable framework skill.
 * The Claude marketplace distributes the same .agents tree, including its review command adapter. */
export class GGAiRulesBuilder {
    private readonly rootDir: string
    private readonly packages: GGPackageInfo[]
    constructor(
        rootDir: string,
        packages: GGPackageInfo[],
    ) {
        this.rootDir = rootDir
        this.packages = packages
    }

    build(): PackagerFile[] {
        const projectBody = this.read("scripts/ai-rules/project-context.md")
        const contributingBody = this.read("scripts/ai-rules/contributing.md")

        if (!projectBody || !contributingBody) return []

        const starterDir = join(this.rootDir, "packages-tooling", "create-starter", "template")
        const skillDir = join(this.rootDir, ".agents", "skills", "grest-ts")

        // Only bundle packages that are user-facing: published to npm and not hidden.
        // Internal packages (framework infra, benchmarks, experimental) are excluded.
        const publishedPackages = this.packages.filter(
            p => p.config.publishToNpm === true && p.config.hidden !== true
        )

        const packageReadmes = this.copyPackageReadmes(skillDir, publishedPackages)

        // Prune orphaned package dirs left behind by removed/renamed packages.
        this.pruneSkillBundleOrphans(skillDir, publishedPackages)

        return [
            PackagerFile.copy(join(this.rootDir, "AGENTS.md"), contributingBody),
            PackagerFile.copy(join(starterDir, "project-context.md"), projectBody),
            // Claude Code marketplace manifest — version synced from root package.json
            PackagerFile.copy(
                join(this.rootDir, ".claude-plugin", "marketplace.json"),
                this.buildMarketplaceJson(),
            ),
            PackagerFile.copy(join(skillDir, "references", "packages.md"), this.buildPackageReferences(publishedPackages)),
            ...packageReadmes,
        ]
    }

    /** Generate marketplace.json with version synced from the root package.json. */
    private buildMarketplaceJson(): string {
        const rootPackageJson = JSON.parse(this.read("package.json") ?? "{}")
        const version = rootPackageJson.version ?? "0.0.0"
        const manifest = {
            name: "grest-ts",
            owner: {
                name: "grest-ts",
                url: "https://github.com/grest-ts",
            },
            description: "Claude Code knowledge plugin for grest-ts — the contract-first TypeScript framework",
            plugins: [
                {
                    ...PLUGIN_MANIFEST,
                    source: "./.agents",
                    version,
                    category: "framework",
                },
            ],
        }
        return JSON.stringify(manifest, null, 2) + "\n"
    }

    /** Copy every README*.md from each package into skills/grest-ts/packages/<shortName>/. */
    private copyPackageReadmes(skillDir: string, packages: GGPackageInfo[]): PackagerFile[] {
        const bundled = new Map<string, string>()
        for (const pkg of packages) {
            for (const readme of this.findReadmes(pkg.path)) {
                bundled.set(join(pkg.path, readme), join(skillDir, "packages", pkg.shortName, readme))
            }
        }

        // Site aliases and monorepo paths break when a skill is copied out of the checkout.
        // Prefer offline copies. Examples, images and unpublished packages stay in the source repo.
        const byName = new Map(this.packages.map(pkg => [pkg.shortName, pkg.path]))
        return [...bundled].map(([source, destination]) => {
            const content = readFileSync(source, "utf-8").replace(
                /\]\(((?:@pkg\/|@guide\/|\.\.?\/)[^#)\s]+)(#[^)\s]*)?\)/g,
                (link, path: string, anchor = "") => {
                    let target = resolve(dirname(source), path)
                    if (path.startsWith("@pkg/")) {
                        const dir = byName.get(path.slice(5))
                        if (!dir) return link
                        target = join(dir, "README.md")
                    }
                    if (path.startsWith("@guide/")) target = join(this.rootDir, `README-${path.slice(7)}.md`)
                    const local = bundled.get(target)
                    const href = local
                        ? relative(dirname(destination), local)
                        : "https://github.com/grest-ts/grest-ts/blob/dev/" + relative(this.rootDir, target)
                    return `](${href.split(sep).join("/")}${anchor})`
                },
            )
            return PackagerFile.copy(destination, content)
        })
    }

    private findReadmes(packageDir: string): string[] {
        if (!existsSync(packageDir)) return []
        return readdirSync(packageDir).filter((f: string) => /^README.*\.md$/.test(f)).sort()
    }

    /** Build an index listing every bundled package and its READMEs. */
    private buildPackageReferences(packages: GGPackageInfo[]): string {
        const sorted = [...packages].sort((a, b) => a.shortName.localeCompare(b.shortName))
        const lines: string[] = [
            "# Package references",
            "",
            "Read these only when you need package-specific detail (exact API, options, advanced patterns). Paths are relative to this index.",
            "",
        ]
        for (const pkg of sorted) {
            const readmes = this.findReadmes(pkg.path)
            if (readmes.length === 0) continue
            const links = readmes.map(r => `[${r}](../packages/${pkg.shortName}/${r})`).join(", ")
            lines.push(`- **${pkg.name}** — ${links}`)
        }
        lines.push("")
        return lines.join("\n")
    }

    /**
     * Remove orphans under <skillDir>/packages/:
     *   - whole dirs for packages that no longer exist (renamed, deleted, gone unpublished)
     *   - individual README files inside kept packages that no longer exist upstream
     */
    private pruneSkillBundleOrphans(skillDir: string, packages: GGPackageInfo[]): void {
        const packagesDir = join(skillDir, "packages")
        if (!existsSync(packagesDir)) return

        const expected = new Map<string, Set<string>>(
            packages.map(p => [p.shortName, new Set(this.findReadmes(p.path))])
        )

        for (const entry of readdirSync(packagesDir)) {
            const entryPath = join(packagesDir, entry)
            const expectedReadmes = expected.get(entry)

            if (!expectedReadmes) {
                rmSync(entryPath, {recursive: true, force: true})
                console.log(`   🗑️  Pruned orphaned skill package: ${entry}`)
                continue
            }

            for (const file of readdirSync(entryPath)) {
                if (!expectedReadmes.has(file)) {
                    rmSync(join(entryPath, file), {force: true})
                    console.log(`   🗑️  Pruned orphaned README: ${entry}/${file}`)
                }
            }
        }
    }

    private read(relativePath: string): string | null {
        const fullPath = join(this.rootDir, relativePath)
        if (!existsSync(fullPath)) {
            console.warn(`⚠️  AI rules source not found: ${fullPath}`)
            return null
        }
        return readFileSync(fullPath, "utf-8")
    }
}
