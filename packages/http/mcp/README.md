<!-- GREST-TS-BANNER-START -->
> Part of the [grest-ts](https://github.com/grest-ts/grest-ts) framework.
> [Documentation](https://github.com/grest-ts/grest-ts#readme) | [All packages](https://github.com/grest-ts/grest-ts#package-reference)
<!-- GREST-TS-BANNER-END -->


# @grest-ts/mcp

Serves a contract's methods as [MCP](https://modelcontextprotocol.io) tools (protocol revision **2026-07-28**, Streamable
HTTP). MCP is one more transport next to HTTP: one contract, one implementation, served by `.http()` and `.mcp()`, and
every MCP call runs the same wires, input validation and `GGAuthority` as its HTTP route.

- **A schema per contract**, like `GGHttpSchema`: `GGMcpSchema` lists which methods are tools and how they read. Shared
  code, no backend code. The contract doesn't change.
- **Every method decided**: `tools` names each method of the contract, with options or `false`. A method added or removed
  without updating it fails to compile.
- **Schemas on one path are one endpoint**: each module mounts its own, the server merges them.
- **The authority lists too**: an optional `canList` keeps a tool every call would refuse out of a caller's list.

## Installation

```bash
npm install @grest-ts/mcp
```

## Define the MCP schema (shared)

```typescript
import {GGMcpSchema} from "@grest-ts/mcp"

export const SitesMcp = new GGMcpSchema({
    contract: SitesApiContract,
    path: "mcp",                                  // served at /mcp
    namespace: "sites",                           // tool names: sites_<snake_case(method)>
    use: [USER_TOKEN_WIRE, APP_AUTHORITY],
    tools: {
        list: {readOnly: true},
        setAccess: {description: "Who can open a site. `public` puts it on the internet."},
        delete: {destructive: true, title: "Delete a site"},
        presignUpload: false,                     // no tool
    },
})
```

`tools` takes, per method, `false` or `GGMcpToolOptions`:

| Option | MCP |
|---|---|
| `title` | `annotations.title` |
| `description` | the tool's `description`, in place of the contract's |
| `readOnly` | `annotations.readOnlyHint` |
| `destructive` | `annotations.destructiveHint` |
| `idempotent` | `annotations.idempotentHint` |
| `openWorld` | `annotations.openWorldHint` |

The constructor throws when a tool name isn't 1-64 characters of `[A-Za-z0-9_.-]`, when a tool has no description (in
the contract or its options), or when a method's input isn't an object. `inputSchema` and `outputSchema` are JSON
Schema from the contract's input and success, `.docs()` included; a method with no input lists `{type: "object"}`.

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

`.mcp(schema, implementation)` has `.http()`'s shape. Another module mounts its own schema at the same `path`, and its
tools join the same endpoint, in mount order. At mount, the server refuses:

- a tool name two schemas of the path both have, naming both contracts;
- caller wires that differ between schemas of the path, naming both schemas. The caller wires are every member of `use`
  that isn't a `GGAuthority`, plus the `GGHttp`'s `.use()` middleware, compared by reference. `tools/list` belongs to
  no one schema, so the path has to know who calls without picking one. Only the authority may differ per schema.

The server's start checks (wires implemented, requirements need an authority, permission strict mode) cover each
schema's tools as they cover HTTP schemas. `path` may use the HTTP router's wildcard: `"mcp/*"` serves every path under
`/mcp/`.

## The protocol

Every message is its own `POST /<path>`: `server/discover`, `tools/list` and `tools/call`. There are no sessions; `GET`
and `DELETE` answer 405. A request needs the `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method` and (for `tools/call`)
`Mcp-Name` headers, matching its body; else 400 with `-32020` (HeaderMismatch) or `-32022` (UnsupportedProtocolVersion).
An unknown method is 404 with `-32601`. A body over 1 MB is 413.

1. **The `Origin`** of a browser request must be allowed, else 403 (against DNS rebinding): one of the
   `GGHttpServer`'s `cors.origins`, or without a `cors` config the request's own host. A request without `Origin`
   passes. Set `cors.origins` when browsers on other origins call the endpoint, or when a proxy in front rewrites
   `Host`.
2. **The caller wires** run on the request. A refused wire answers its error's status and `{"error", "message"}` (its
   display message). On a 401, the wire handler's `challenge` is the `WWW-Authenticate` header (see below).
3. **`tools/list`** lists the tools in mount order, 100 per page (`nextCursor`), with `ttlMs` (5 minutes) and
   `cacheScope: "private"` when any tool of the path has an authority, else `"public"`. `listChanged` is `false`.
4. **`tools/call`** runs `contractMethodCall`: the wires' scopes, the contract's input schema, the authority, the
   implementation.
    - Success: `structuredContent` is the success value, and the text content its JSON. A method with no success
      answers the text `OK`.
    - A contract error, a validation failure or the authority's refusal: an `isError` result whose text is
      `{"error": "<type>", "message": "<displayMessage or type>", "data"?: …}`, never its debug context. A success
      the contract doesn't allow is a logged `SERVER_ERROR`.
    - An unknown tool, or one the caller's `canList` hides: JSON-RPC `-32602`.

## Listing per caller: `canList`

`tools/list` asks each schema's authority whether to show a tool. "May ever allow": a requirement on an input field
can't be decided without the input, so answer false only when every call would be refused. Without `canList`, every
tool is listed and each call is decided.

```typescript
APP_AUTHORITY.define((policy: Policy) => ({
    authorize: async (call, requirements, input) => policy.assert(Caller.assert(), requirements, input),
    canList: async (call, requirements) => policy.mayEverAllow(Caller.assert(), requirements),
}))
```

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

Boot the runtime and POST JSON-RPC to the runtime's routing URL; `mockOf`/`spyOn` reach the implementation as for any
request.

```typescript
GGTest.startInline(AppRuntime)

test("lists the tools", async () => {
    const res = await fetch(`${GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(SitesHttp.name)}/mcp`, {
        method: "POST",
        headers: {authorization: "Bearer alice", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list"},
        body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "tools/list", params: {_meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
        }}}),
    })
    expect((await res.json()).result.tools.map((t: {name: string}) => t.name)).toContain("sites_list")
})
```
