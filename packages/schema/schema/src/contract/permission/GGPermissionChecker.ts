import {GG_ANY_PERMISSION, GG_NO_PERMISSIONS, GGPermission} from "./GGPermission";
import {GGRequirement, isRequirement} from "./GGRequirement";

const MAX_DEPTH = 3;

export class GGPermissionChecker {

    /** A permission someone has to hold: set, and not GG_NO_PERMISSIONS. */
    public static isNonPublic(permission: GGPermission | undefined): boolean {
        return permission !== undefined && permission !== GG_NO_PERMISSIONS
    }

    /** A requirement never passes here: it needs an authority. Check `scopesOf(permission)` and run the requirements through the authority. */
    public static satisfies(required: GGPermission, granted: undefined | ReadonlyArray<ReadonlyArray<string>>): boolean {
        if (required === GG_NO_PERMISSIONS || required === undefined) return true
        if (required === GG_ANY_PERMISSION) return granted !== undefined && granted.length > 0
        if (typeof required === "string") {
            if (granted === undefined || granted.length === 0) return false;
            for (let i = 0; i < granted.length; i++) {
                if (granted[i].indexOf(required) >= 0) {
                    return true;
                }
            }
            return false
        }
        if (required && typeof required === "object") {
            if ("allOf" in required) return required.allOf.every(p => this.satisfies(p, granted))
            if ("anyOf" in required) return required.anyOf.some(p => this.satisfies(p, granted))
        }
        return false
    }

    /** The requirements in a permission: itself, or the members of an `allOf` (they can't sit in `anyOf`). */
    public static requirementsOf(p: GGPermission | undefined): GGRequirement[] {
        if (isRequirement(p)) return [p]
        if (p && typeof p === "object" && "allOf" in p) return p.allOf.flatMap(c => this.requirementsOf(c))
        return []
    }

    /** A permission without its requirements: what the caller's granted scopes must satisfy. */
    public static scopesOf(p: GGPermission): GGPermission {
        if (isRequirement(p)) return GG_NO_PERMISSIONS
        if (p && typeof p === "object" && "allOf" in p) {
            const rest = p.allOf.map(c => this.scopesOf(c)).filter(c => c !== GG_NO_PERMISSIONS)
            return rest.length ? {allOf: rest as [GGPermission, ...GGPermission[]]} : GG_NO_PERMISSIONS
        }
        return p
    }

    public static describePermission(p: GGPermission | undefined): string {
        if (p === undefined) return "undefined";
        if (p === GG_NO_PERMISSIONS) return "GG_NO_PERMISSIONS";
        if (p === GG_ANY_PERMISSION) return "GG_ANY_PERMISSION";
        if (typeof p === "string") return JSON.stringify(p);
        if (isRequirement(p)) return p.describe();
        if ("allOf" in p) return `allOf(${p.allOf.map(c => this.describePermission(c)).join(", ")})`;
        if ("anyOf" in p) return `anyOf(${p.anyOf.map(c => this.describePermission(c)).join(", ")})`;
        return String(p);
    }

    public static validatePermission(permission: GGPermission, path: string = ""): void {
        this._walk(permission, path, 0, false);
    }

    private static _walk(p: unknown, path: string, depth: number, inAnyOf: boolean): void {
        if (depth > MAX_DEPTH) {
            throw new Error(`Permission tree too deep at ${path || "root"}: max depth is ${MAX_DEPTH}`);
        }
        if (p === GG_NO_PERMISSIONS || p === GG_ANY_PERMISSION) return;
        if (isRequirement(p)) {
            if (inAnyOf) throw new Error(`Permission at ${path || "root"}: a requirement can't sit inside anyOf`);
            validateRequirement(p, path || "root");
            return;
        }
        if (typeof p === "string") {
            if (p.length === 0) throw new Error(`Permission scope at ${path || "root"} must be a non-empty string`);
            return;
        }
        if (p !== null && typeof p === "object") {
            if ("allOf" in p) {
                const here = `${path}.allOf`;
                const list = (p as { allOf: unknown }).allOf;
                if (!Array.isArray(list) || list.length === 0) {
                    throw new Error(`Permission at ${here} must contain at least one entry`);
                }
                list.forEach((c, i) => this._walk(c, `${here}[${i}]`, depth + 1, inAnyOf));
                return;
            }
            if ("anyOf" in p) {
                const here = `${path}.anyOf`;
                const list = (p as { anyOf: unknown }).anyOf;
                if (!Array.isArray(list) || list.length === 0) {
                    throw new Error(`Permission at ${here} must contain at least one entry`);
                }
                list.forEach((c, i) => this._walk(c, `${here}[${i}]`, depth + 1, true));
                return;
            }
        }
        throw new Error(`Permission at ${path || "root"} has unknown shape: ${String(p)}`);
    }


}

function validateRequirement(r: GGRequirement, path: string): void {
    if (typeof r.action !== "string" || r.action.length === 0) throw new Error(`Requirement at ${path} needs an action`)
    if (!Array.isArray(r.reads) || r.reads.some(f => typeof f !== "string" || f.length === 0)) {
        throw new Error(`Requirement at ${path} needs the input fields it reads`)
    }
    if (!Array.isArray(r.errors)) throw new Error(`Requirement at ${path} needs its errors`)
    if (typeof r.describe !== "function") throw new Error(`Requirement at ${path} needs describe()`)
}
