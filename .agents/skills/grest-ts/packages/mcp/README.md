<!-- GREST-TS-BANNER-START -->
> Part of the [grest-ts](https://github.com/grest-ts/grest-ts) framework.
> [Documentation](https://github.com/grest-ts/grest-ts#readme) | [All packages](https://github.com/grest-ts/grest-ts#package-reference)
<!-- GREST-TS-BANNER-END -->


# @grest-ts/mcp

Serves a contract's methods as [MCP](https://modelcontextprotocol.io) tools (protocol revision **2026-07-28**, Streamable
HTTP). MCP is one more transport next to HTTP: one contract, one implementation, served by `.http()` and `.mcp()`, and
every MCP call runs the same wires, input validation and `GGAuthority` as its HTTP route.

- **One endpoint**, `GGMcpEndpoint`: the path, the wires and the authority every tool of it shares.
- **A schema per contract**, like `GGHttpSchema`: `GGMcpSchema` lists which methods are tools of an endpoint and how
  they read. Shared code, no backend code. The contract doesn't change.
- **Every method decided**: `tools` names each method of the contract, `GGMcp.tool(...)` or `false`. A method added or
  removed without updating it fails to compile.
- **One list for every caller**: `tools/list` shows every tool; the authority decides each call.

## Installation

```bash
npm install @grest-ts/mcp
```

## Define the endpoint and the schemas (shared)

```typescript
import {GGMcp, GGMcpEndpoint, GGMcpSchema} from "@grest-ts/mcp"

export const APP_MCP = new GGMcpEndpoint({
    path: "mcp",                                  // served at /mcp
    use: [USER_TOKEN_WIRE, APP_AUTHORITY],
    instructions: "Sites are static websites; files are uploaded to a site, then published.",
})

export const SitesMcp = new GGMcpSchema({
    contract: SitesApiContract,
    endpoint: APP_MCP,
    namespace: "sites",                           // tool names: sites_<snake_case(method)>
    tools: {
        list: GGMcp.tool({readOnly: true}),
        setAccess: GGMcp.tool({description: "Who can open a site. `public` puts it on the internet."}),
        delete: GGMcp.tool({destructive: true, title: "Delete a site"}),
        presignUpload: false,                     // no tool
    },
})
```

`GGMcpEndpoint` takes:

| Option | |
|---|---|
| `path` | Where it is served: `"mcp"` serves `/mcp`. A static path, no wildcard or parameter. |
| `subPaths` | Also serve every path under it, `/mcp/*`, and nothing else: for a client URL that carries a segment of its own. |
| `use` | Wires and a `GGAuthority`, as on `GGHttpSchema`, for every tool of the endpoint. |
| `instructions` | `server/discover`'s `instructions`: how the tools fit together, for the model. |

`GGMcp.tool(options?)` takes:

| Option | MCP |
|---|---|
| `title` | `annotations.title` |
| `description` | the tool's `description`, in place of the contract's |
| `readOnly` | `annotations.readOnlyHint` |
| `destructive` | `annotations.destructiveHint` |
| `idempotent` | `annotations.idempotentHint` |
| `openWorld` | `annotations.openWorldHint` |
| `listed` | `false` leaves the tool out of `tools/list`; it is still called by name (by another service, not the model). Not access control: anyone may call it |

The schema keeps the map as written in `entries`, typed: `GGMcpToolMethods<typeof SitesMcp.entries>` is the methods
it serves as tools (`"list" | "setAccess" | "delete"`), which the typed clients offer.

The schema's constructor throws when a tool name isn't 1-64 characters of `[A-Za-z0-9_.-]`, when a tool has no
description (in the contract or its options), when a method's input isn't an object (an optional one is: its
arguments may be left out), or when its input takes a file (set it to `false`). `inputSchema` and `outputSchema` are
JSON Schema from the contract's input and success, `.docs()` included; a method with no input lists
`{type: "object"}`, and only an object success lists an `outputSchema` (earlier client revisions refuse a whole list
with any other).

## Mount it (node)

```typescript
import "@grest-ts/mcp"

protected compose(): void {
    const server = new GGHttpServer()
    USER_TOKEN_WIRE_HANDLER.create(users)
    APP_AUTHORITY_HANDLER.create(policy)
    const sites = new SitesService(db)
    new GGHttp(server)
        .http(SitesHttp, sites)
        .mcp(SitesMcp, sites)                     // the same implementation
}
```

`.mcp(schema, implementation)` has `.http()`'s shape. Another module mounts its own schema of the same endpoint, and
its tools join the same list, in mount order. At mount, the server refuses:

- a tool name two schemas of the endpoint both have, naming both contracts;
- schemas of one endpoint mounted through `GGHttp`s whose `.use()` middleware differs: the endpoint runs one set of
  wires for every request.

Two endpoints with one path are a route conflict. The server's start checks (wires implemented, requirements need an
authority, permission strict mode) cover each schema's tools as they cover HTTP schemas.

## Call it from another service (node)

```typescript
const sites = SitesMcp.createClient({url: "https://api.example.com", wires: [{wire: USER_TOKEN_WIRE, value: () => token}]})
const list = await sites.list()                                   // typed as the contract's success
const refused = await sites.delete({siteId: "x"}).asResult()      // the contract's error class, as over HTTP
```

`createClient(config?)` offers the schema's tools only, each a `GGPromise` like an HTTP client's: the result is parsed
by the contract, and an `isError` result is the contract's error again. `url` defaults to service discovery, `wires`
(each one a wire the endpoint uses) to the endpoint's wires read from the context, `timeout` to 15 000 ms (a call that
holds needs more) and `subPath` to none. A tool the endpoint doesn't serve is `MCP_UNKNOWN_TOOL`.

## Front another server: `mcpUpstream` (node)

A gateway serves an endpoint's path in front of the server that has its tools, and adds tools of its own:

```typescript
new GGHttp(server)
    .mcpUpstream(GATEWAY_MCP, {url: () => config.upstreamUrl})   // once, before the endpoint's schemas
    .mcp(GatewayMcp, gateway)
```

- `tools/list` lists the gateway's own tools, then every upstream tool it has none of by that name, asked of the
  upstream as the caller (every page), with `cacheScope: "private"`; `server/discover` is the gateway's own.
- A call to a tool the gateway doesn't serve goes to the upstream as sent (up to 1 MB), at the request's path, with the
  MCP headers, `User-Agent` and the endpoint's wire headers; the answer (a progress stream included) comes back as it comes, and closing the
  caller's stream closes the upstream's. The upstream's refusals and errors reach the caller unchanged.
- The gateway's own wires run first. The upstream decides again for itself: the gateway's check can be the cheaper one
  (a token's signature, where the upstream also loads its grant).
- `wires` (as a client's) go with every call to the upstream, over a caller's header of the same name: the gateway's
  own credential there, e.g. `[GGSharedSecret.attach(GATEWAY_SECRET, secret)]` for an upstream only the gateway may call.
- `url` defaults to service discovery of the path. The gateway's endpoint isn't announced, since discovery routes by
  path and would find either server there: clients reach it by its own host. A gateway that also serves the upstream's
  other paths (its OAuth resource metadata) runs on `new GGHttpServer({discoverable: false})`, which announces nothing.

## The protocol

Every message is its own `POST /<path>`: `server/discover`, `tools/list` and `tools/call`. There are no sessions; `GET`
and `DELETE` answer 405. A request needs the `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method` and (for `tools/call`)
`Mcp-Name` headers, matching its body; else 400 with `-32020` (HeaderMismatch) or `-32022` (UnsupportedProtocolVersion).
An unknown method is 404 with `-32601`. A `tools/call` body over its tool's `maxBodyBytes` (the tool its
`Mcp-Name` names; 1 MB by default) plus 64 KB for the JSON-RPC envelope, and any other body over 1 MB, is 413; so are
a tool call's arguments over its tool's `maxBodyBytes`, as its HTTP body would be.

1. **The `Origin`** of a browser request must be allowed, else 403 (against DNS rebinding): one of the
   `GGHttpServer`'s `cors.origins`, or without a `cors` config the request's own host. A request without `Origin`
   passes. Set `cors.origins` when browsers on other origins call the endpoint, or when a proxy in front rewrites
   `Host`.
2. **The caller wires** run on the request. A refused wire answers its error's status and `{"error", "message"}` (its
   display message). On a 401, the wire handler's `challenge` is the `WWW-Authenticate` header (see below).
3. **`tools/list`** lists the tools in mount order, 100 per page (`nextCursor`), with `ttlMs` (5 minutes) and
   `cacheScope: "public"`: every caller gets the same list. `listChanged` is `false`.
4. **`tools/call`** runs `contractMethodCall`: the wires' scopes, the contract's input schema, the authority, the
   implementation.
    - Success: the text content is the success value's JSON, and an object is also its `structuredContent`. A method
      with no success answers the text `OK`.
    - A contract error, a validation failure or the authority's refusal: an `isError` result whose text is
      `{"error": "<type>", "message": "<displayMessage or type>", "data"?: …}`, never its debug context. A success
      the contract doesn't allow is a logged `SERVER_ERROR`.
    - An unknown tool: JSON-RPC `-32602`, with `data: {unknownTool: <name>}`.
    - Without `arguments` (or with `null`), a method whose input is optional gets `undefined`, as over HTTP; any other
      gets `{}`. Its `inputSchema` is the object's, so `{}` is validated as the object: a client that always sends
      `arguments` needs the object's fields to be optional for an empty call.

## Metrics

With a `GGMetricsLoader` in the runtime:

| Metric | Labels |
|---|---|
| `/mcp/requests_total`, `/mcp/request_duration_ms` | `endpoint` (`/mcp`), `method` (`server/discover`, `tools/list`, `tools/call`, or `other`), `result` (`OK`, `FORWARDED` to the upstream, `CANCELLED` for a call its caller left, the refusal's error type such as `NOT_AUTHORIZED`, or the JSON-RPC error such as `INVALID_PARAMS`) |
| `/rpc/calls_total`, `/rpc/call_duration_ms` (`@grest-ts/http`) | `api`, `method` (the contract's), `transport` (`mcp`; `http` for the same method over HTTP), `result` (`OK` or the error type) |

A tool call that answers an `isError` result is `OK` in `/mcp/` and its error type in `/rpc/`.

## Cancellation and progress: `GGCall`

Transport-neutral, from `@grest-ts/http`, read in the implementation:

```typescript
import {GGCall} from "@grest-ts/http"

public export = async ({siteId}: {siteId: string}): Promise<Export> => {
    const files = await this.files.list(siteId, {signal: GGCall.signal})
    for (const [i, file] of files.entries()) {
        GGCall.progress(i + 1, files.length)
        await this.pack(file)
    }
    return this.finish()
}
```

- `GGCall.signal` aborts when the caller is gone: an HTTP client disconnected, an MCP call's stream dropped.
- `GGCall.progress(progress, total?)`: over MCP, when the client sent a `progressToken`, each is a
  `notifications/progress` and the answer becomes an SSE stream ending with the result. Elsewhere it does nothing.
  Progress must increase with each call.

## The 401 challenge

A wire handler may give the `WWW-Authenticate` of the 401 it refuses with, sent on the MCP endpoint and on the HTTP
routes of a schema that uses the wire (RFC 6750). `GGOAuthResourceServer.challenge(resource)` gives the OAuth
resource-metadata one MCP clients start their sign-in from:

```typescript
export const APP_TOKEN_WIRE_HANDLER = APP_TOKEN_WIRE.define((oauth: GGOAuthResourceServer) => ({
    process: async () => {
        const token = await oauth.verify(MCP_RESOURCE, GG_HTTP_REQUEST.assert().path, APP_TOKEN_WIRE.get())
        if (!token) throw new NOT_AUTHORIZED()
        Caller.set(callerOf(token))
    },
    challenge: oauth.challenge(MCP_RESOURCE),   // (sent) => `Bearer resource_metadata="…"`
}))
```

## Testing

`@grest-ts/mcp/testkit` (loaded by `@grest-ts/testkit-vitest` like every testkit) calls an endpoint as a client
would: a real JSON-RPC request through the test router, carrying the caller's wires from the test context.

```typescript
import {callOn, GGTest, GGTestContext, mockOf} from "@grest-ts/testkit"
import {MCP_CANCELLED, MCP_UNKNOWN_TOOL} from "@grest-ts/mcp"
import {callTool, discover, listTools} from "@grest-ts/mcp/testkit"

GGTest.startInline(AppRuntime)
const alice = new GGTestContext("Alice").beforeAll(() => {
    alice.set(USER_TOKEN_WIRE, "alice-token")
})

test("sites over MCP", async () => {
    await callOn(SitesMcp, alice).list().toHaveLength(2)                       // typed as the contract's success
    await callOn(SitesMcp, alice).delete({siteId: "x"}).toBeError(NOT_FOUND).withContext({displayMessage: "No site x"})
    await callOn(SitesMcp, alice).list().with(mockOf(SiteStore).list.andReturn([])).toEqual([])
    await listTools(SitesMcp, alice).toMatchObject([{name: "sites_list"}])     // or listTools(APP_MCP): the endpoint's
    await callTool(APP_MCP, "sites_presign_upload", {}, alice).toBeError(MCP_UNKNOWN_TOOL)
})
```

- As with HTTP APIs, `ctx.callOn(SitesMcp)` and `new GGTestContext("Alice").apis({sites: SitesMcp})` (then
  `alice.sites.list()`) are the same calls; one context may hold HTTP and MCP schemas side by side.
- `callOn(schema, ctx?)` offers the schema's tools only (`GGMcpToolMethods`): a method set to `false` is a tsc error.
  Each call is a `GGHttpCall`: `.toEqual`, `.toMatchObject`, `.toBeError(TYPE).withContext(…)`, `.with(mockOf(…))`. An
  `isError` result becomes its contract error class again, data and display message included.
- A success that is both optional and nullable reads `null` when the method returns `undefined`: the tool's text is
  `null` either way, where HTTP leaves the value out.
- `.onProgress((progress, total) => …)` sends a progress token and sees each notification as it arrives.
- `.cancelWhen(promise)` closes the call's stream once the promise settles: the tool's `GGCall.signal` aborts, and the
  call ends with `MCP_CANCELLED` (unless it answered first).
- `listTools(endpoint | schema)` is `tools/list`, every page. `callTool(endpoint, name, args?)` calls a tool by name,
  untyped; a name the endpoint doesn't have is `MCP_UNKNOWN_TOOL`. `discover(endpoint)` is `server/discover`.
- `.at("work")` sends any of these to `/<path>/work` of an endpoint with `subPaths`.
- `.url(base)` sends it to a server discovery doesn't find (one on `discoverable: false`); `.timeout(ms)` waits longer
  than the client's default for a tool that holds the call.
- `.result()` resolves to the `OK` or the error, without throwing, as on any schema call.

### One case over HTTP and MCP

The HTTP schema and the MCP schema of a contract answer the same calls, so a case can run over both:

```typescript
describe.each([{transport: "HTTP", sites: SitesHttp}, {transport: "MCP", sites: SitesMcp}])("sites over $transport", ({sites}) => {
    GGTest.startInline(AppRuntime)

    test("a missing site", async () => {
        await callOn(sites, alice).delete({siteId: "x"}).toBeError(NOT_FOUND)
    })
})
```

Only methods that are tools typecheck there.
