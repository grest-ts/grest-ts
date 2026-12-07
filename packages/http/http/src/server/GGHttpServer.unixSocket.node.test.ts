import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {createServer, type Server} from "node:net";
import {chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {GGLocatorScope} from "@grest-ts/locator";
import {GGContractClass, IsObject, IsString} from "@grest-ts/schema";
import {GGHttpSchema} from "../schema/GGHttpSchema";
import {GGRpc} from "../rpc/GGHttpRouteRPC";
import {GGHttpServer, type GGHttpServerAdapterConfig} from "./GGHttpServer";
import {GGHttp} from "./GGHttp";
import {nodeDefaultTransport} from "../client/nodeConnectionTransport.node.js";
import "../index-node";

const EchoApi = new GGHttpSchema({
    contract: new GGContractClass("UnixEchoApi", {
        echo: {input: IsObject({text: IsString}), success: IsString},
    }),
    pathPrefix: "api/echo",
    routes: {echo: GGRpc.POST("echo")},
});

let dir: string;
let socketPath: string;
const started: GGHttpServer[] = [];

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gg-unix-"));
    socketPath = join(dir, "api.sock");
});

afterEach(async () => {
    await Promise.all(started.splice(0).map(server => server.teardown()));
    rmSync(dir, {recursive: true, force: true});
});

/** A server in a scope that owns its lifecycle, as a runtime would. */
function server(config: GGHttpServerAdapterConfig = {socketPath}, compose?: (server: GGHttpServer) => void): GGHttpServer {
    const scope = new GGLocatorScope("unix-socket-test");
    scope.setLifecycleOwner(() => undefined);
    return scope.run(() => {
        const s = new GGHttpServer(config);
        new GGHttp(s).http(EchoApi, {echo: async ({text}: {text: string}) => text});
        compose?.(s);
        return s;
    });
}

async function start(s: GGHttpServer): Promise<GGHttpServer> {
    await s.start();
    started.push(s);
    return s;
}

function listen(path: string): Promise<Server> {
    return new Promise(resolve => {
        const s = createServer();
        s.listen(path, () => resolve(s));
    });
}

function close(s: Server): Promise<void> {
    return new Promise(resolve => s.close(() => resolve()));
}

/** A socket file nobody listens on, as a killed process leaves it. */
async function staleSocket(path: string): Promise<void> {
    const s = await listen(path + ".tmp");
    renameSync(path + ".tmp", path);
    await close(s);
}

const echo = (text: string) => EchoApi.createClient({url: "http://localhost", connectionSettings: {socketPath}}).echo({text});

describe("GGHttpServer on a unix socket", () => {

    it("serves contract calls and streamed raw bodies, and removes the socket on stop", async () => {
        const gate = {release: () => {}};
        const released = new Promise<void>(resolve => { gate.release = resolve; });
        const s = await start(server({socketPath}, s => {
            s.registerRoute("GET", "/raw/stream", async (_req, res) => {
                res.writeHead(200, {"content-type": "application/octet-stream"});
                res.write("first ");
                await released;
                res.end("second");
            });
        }));
        expect(s.port).toBeUndefined();
        expect(lstatSync(socketPath).isSocket()).toBe(true);
        expect(await echo("hello")).toBe("hello");

        const response = await nodeDefaultTransport("http://localhost/raw/stream", {
            method: "GET",
            headers: {},
            body: undefined,
            signal: AbortSignal.timeout(5000),
            path: "/raw/stream",
            connectionSettings: {socketPath},
        });
        if (!response.body) throw new Error("no response body");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        // The first chunk arrives while the handler still holds the body open.
        expect(decoder.decode((await reader.read()).value)).toBe("first ");
        gate.release();
        let rest = "";
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += decoder.decode(chunk.value);
        expect(rest).toBe("second");

        await s.teardown();
        expect(existsSync(socketPath)).toBe(false);
    });

    it("replaces a stale socket", async () => {
        await staleSocket(socketPath);
        await start(server());
        expect(await echo("after stale")).toBe("after stale");
    });

    it("refuses a socket another server listens on", async () => {
        const other = await listen(socketPath);
        try {
            await expect(server().start()).rejects.toThrow(/another server is listening/);
            expect(lstatSync(socketPath).isSocket()).toBe(true);
        } finally {
            await close(other);
        }
    });

    it("refuses a symlink at the path, and touches neither it nor its target", async () => {
        const target = join(dir, "target");
        writeFileSync(target, "keep");
        symlinkSync(target, socketPath);
        await expect(server().start()).rejects.toThrow(/symlink, which is never followed/);
        expect(readlinkSync(socketPath)).toBe(target);
        expect(readFileSync(target, "utf8")).toBe("keep");
    });

    it("refuses any other file at the path", async () => {
        writeFileSync(socketPath, "keep");
        await expect(server().start()).rejects.toThrow(/is not a socket/);
        expect(readFileSync(socketPath, "utf8")).toBe("keep");
    });

    it("applies socketMode", async () => {
        await start(server({socketPath, socketMode: 0o600}));
        expect(statSync(socketPath).mode & 0o777).toBe(0o600);
        expect(await echo("private")).toBe("private");
    });

    it("writes only in the socket's own directory, and leaves just the socket there", async () => {
        const own = join(dir, "own");
        mkdirSync(own);
        chmodSync(dir, 0o555);
        try {
            await start(server({socketPath: join(own, "api.sock")}));
            expect(readdirSync(own)).toEqual(["api.sock"]);
        } finally {
            chmodSync(dir, 0o755);
        }
    });

    it("on stop, leaves a file that took the socket's path alone", async () => {
        const s = await start(server());
        unlinkSync(socketPath);
        writeFileSync(socketPath, "someone else's");
        await s.teardown();
        expect(readFileSync(socketPath, "utf8")).toBe("someone else's");
    });

    it("takes socketPath or port/host, not both", () => {
        expect(() => server({socketPath, port: 8080})).toThrow(/not both/);
        expect(() => server({socketMode: 0o600})).toThrow(/needs a socketPath/);
    });
});
