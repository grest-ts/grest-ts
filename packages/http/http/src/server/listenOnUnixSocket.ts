import type http from "http";
import {connect} from "net";
import {chmod, lstat, mkdtemp, rename, rm, unlink} from "fs/promises";
import type {Stats} from "fs";
import {dirname, join} from "path";

/** The socket file a server bound: removed on stop only while the path still holds that file. */
export interface GGBoundUnixSocket {
    path: string;
    dev: number;
    ino: number;
}

/**
 * Listens on a unix socket at `path`. It binds inside a fresh private directory, applies `mode`, then renames the
 * socket into place, so nobody can connect before the mode holds. A stale socket at `path` (nobody listening) is
 * replaced; a live one, a symlink (never followed) or any other file is refused.
 */
export async function listenOnUnixSocket(server: http.Server, path: string, mode: number | undefined): Promise<GGBoundUnixSocket> {
    await assertReplaceable(path);
    const dir = await mkdtemp(join(dirname(path), ".gg-"));
    try {
        const bound = join(dir, "s");
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(bound, () => {
                server.removeListener("error", reject);
                resolve();
            });
        });
        try {
            if (mode !== undefined) await chmod(bound, mode);
            const {dev, ino} = await lstat(bound);
            await rename(bound, path);
            return {path, dev, ino};
        } catch (error) {
            server.close();
            throw error;
        }
    } finally {
        await rm(dir, {recursive: true, force: true});
    }
}

/** Removes the socket file, unless something else has taken its path since. */
export async function removeUnixSocket(socket: GGBoundUnixSocket): Promise<void> {
    const stat = await lstatOrUndefined(socket.path);
    if (stat?.dev === socket.dev && stat.ino === socket.ino) await unlink(socket.path);
}

async function assertReplaceable(path: string): Promise<void> {
    const stat = await lstatOrUndefined(path);
    if (!stat) return;
    if (!stat.isSocket()) {
        const what = stat.isSymbolicLink() ? "a symlink, which is never followed" : "not a socket";
        throw new Error(`GGHttpServer: ${path} exists and is ${what}. Remove it or choose another socketPath.`);
    }
    if (await isListening(path)) {
        throw new Error(`GGHttpServer: another server is listening on ${path}.`);
    }
}

function isListening(path: string): Promise<boolean> {
    return new Promise((resolve, reject) => {
        const probe = connect(path);
        probe.once("connect", () => {
            probe.destroy();
            resolve(true);
        });
        probe.once("error", (error: NodeJS.ErrnoException) => {
            if (error.code === "ECONNREFUSED" || error.code === "ENOENT") resolve(false);
            else reject(error);
        });
    });
}

async function lstatOrUndefined(path: string): Promise<Stats | undefined> {
    try {
        return await lstat(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
    }
}
