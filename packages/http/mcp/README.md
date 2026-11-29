<!-- GREST-TS-BANNER-START -->
> Part of the [grest-ts](https://github.com/grest-ts/grest-ts) framework.
> [Documentation](https://github.com/grest-ts/grest-ts#readme) | [All packages](https://github.com/grest-ts/grest-ts#package-reference)
<!-- GREST-TS-BANNER-END -->


# @grest-ts/mcp

Serves contract methods as [MCP](https://modelcontextprotocol.io) tools over Streamable HTTP. MCP is one more transport,
like HTTP: a method opts in with a tag, and a call runs the same wires, input validation and `GGAuthority` as its HTTP
route would.

- **Shared schema** — `GGMcpSchema` holds no backend code; the contract stays shareable.
- **Tool names by construction** — `<namespace>_<snake_case(method)>`: `listFiles` of `sites` is `sites_list_files`.
- **One pipeline** — the schema's `use` (wires, a `GGAuthority`) decides every call, through the HTTP server's own call path.
- **Schemas from the contract** — `inputSchema`/`outputSchema` are JSON Schema from the input and success schemas, `.docs()` included.
- **Hooks** — annotations, per-caller visibility and listing, argument adapters, fields filled or defaulted from context, text format, extra tools, a wrapper per call.

## Installation

```bash
npm install @grest-ts/mcp
```

## Tag the methods

Tags are a generic `@grest-ts/schema` method field. Declare yours once, so a misspelled tag fails to compile:

```typescript
declare module "@grest-ts/schema" {
    interface GGMethodTags {
        mcp: true
    }
}

export const SitesApiContract = new GGContractClass("SitesApi", {
    list: {success: IsArray(IsSite), errors: [SERVER_ERROR], permission: Sites.Read.list(), description: "Your sites.", tags: ["mcp"]},
    rollback: {input: IsRollback, success: IsSite, errors: [SERVER_ERROR], permission: Sites.Rollback.on("siteId"), description: "Serves an earlier version.", tags: ["mcp"]},
    save: {input: IsSaveSite, success: IsSite, errors: [SERVER_ERROR], permission: Sites.Create.on(Org.types.org)},   // untagged: no tool
})
```

## Define the MCP schema (shared)

```typescript
import {GGMcpSchema} from "@grest-ts/mcp"

export const AppMcp = new GGMcpSchema({
    name: "my-app",                 // the server name reported on initialize
    path: "mcp",                    // served at /mcp
    subPaths: true,                 // and /mcp/<anything> (optional: a client adds the server more than once)
    use: [USER_TOKEN_WIRE, APP_AUTHORITY],
    tags: ["mcp"],                  // serves the methods carrying any of these
    contracts: {sites: SitesApiContract, workspaces: WorkspaceApiContract},   // key = namespace
})

// Another server, a superset:
export const AgentMcp = new GGMcpSchema({
    name: "my-app-agent", path: "agent/mcp", use: [AGENT_WIRE, APP_AUTHORITY], tags: ["mcp", "mcp-agent"],
    contracts: {...AppMcp.contracts, flows: FlowsApiContract},
})
```

`AppMcp.tools` lists `{name, namespace, method, contract, def}` for each tool. The constructor throws when a name isn't
`[a-zA-Z0-9_-]+`, is longer than `maxNameLength` (default 64) or is taken twice, when a listed contract has no tagged
method, when a served method has no `description`, or when its input isn't an object.

## Mount it (node)

```typescript
import "@grest-ts/mcp"

protected compose(): void {
    const server = new GGHttpServer()
    USER_TOKEN_WIRE_HANDLER.create(users)
    APP_AUTHORITY_HANDLER.create(policy)
    new GGHttp(server)
        .http(SitesApi, sites)
        .http(WorkspaceApi, workspaces)
        .mcp(AppMcp, {version: "1.0.0"})
}
```

Each contract's implementation is the one its HTTP schema was mounted with on the same server (`implementationOf`), so
mount `.mcp()` after those `.http()` calls. A contract with no HTTP mount takes `implementations: {namespace: impl}`;
with neither, `.mcp()` throws at boot, naming the method.

The server is stateless: `POST /<path>` carries one MCP message; `GET`/`DELETE` answer 405.

### How a call runs

1. The schema's `use` and the `GGHttp`'s middlewares run on the HTTP request. A refused wire is the HTTP status of its
   error with `{"error": "<type>", "message": "<displayMessage or type>"}` (a missing credential: 401, with
   `wwwAuthenticate(req)` as its `WWW-Authenticate` header when given).
2. `tools/call` runs in a context of its own: `input`, filled and defaulted fields, then the wires' scopes for `permission`, the contract's input
   schema, the `GGAuthority` for its requirements, and the implementation, all as its HTTP route runs them.
3. Success: `structuredContent` is the success value and the text content its JSON. MCP's structured content is an
   object, so a success that isn't one (an array, a string, a nullable object) is `{result: value}`, and so is its
   `outputSchema`. A method with no `success` has no `outputSchema` and answers the text `OK`.
4. A contract error: `isError: true`, its text `{"error": "<type>", "message": "<displayMessage or type>", "data"?: …}`,
   never its debug context. An error the contract doesn't declare, or any other failure, is a logged `SERVER_ERROR`.

The server's start checks (wires implemented, requirements decidable, permission strict mode) cover the MCP schema's
tools the way they cover HTTP schemas.

## Hooks

All optional, in `.mcp(schema, options)`. A hook's `ctx` is the MCP request (`request`, `signal`, `progressToken`,
`sendNotification`); who calls is in context, where the schema's wires put it.

```typescript
.mcp(AppMcp, {
    // ToolAnnotations: readOnlyHint, destructiveHint, idempotentHint, openWorldHint, title
    annotate: tool => ({readOnlyHint: tool.method.startsWith("list")}),

    // The tools the caller may call, once per request; one left out is an unknown tool, and isn't listed.
    visible: (tools, ctx) => UserContext.get().isAdmin ? tools : tools.filter(tool => tool.namespace !== "admin"),

    // What tools/list lists, of the visible tools. Only the listing: the rest stay callable by name and through an
    // extra tool's `tools` (list a few, search the rest).
    listed: (tools, ctx) => tools.filter(tool => CORE.includes(tool.name)),

    // How a tool's arguments look, mapped back to its contract's input. The contract and its HTTP route don't change.
    // `inputSchema` maps the listed JSON Schema (after fill and defaults); `input` maps a call's arguments, before fill,
    // defaults and the contract's input schema. A contract error it throws is the tool's isError.
    inputSchema: (tool, schema) => tool.name === "sites_rollback"
        ? {...schema, properties: {...schema.properties, versionId: {type: "string", description: "A version id, or latest"}}}
        : schema,
    input: async (tool, args, ctx) => args.versionId === "latest" ? {...args, versionId: await latestVersion(args.siteId)} : args,

    // false: listed tools carry no outputSchema (a smaller list); structuredContent is sent either way. Default true.
    outputSchema: false,

    // Input fields from the caller's context: left out of inputSchema, and a call that sends one is a VALIDATION_ERROR.
    // A record applies to every tool whose input has the field; a function picks per tool.
    fill: {orgUserId: () => OrgContext.get().orgUserId},

    // Like fill, but the caller may set it: listed as optional (its description says it defaults), and only a call
    // that leaves it out gets the context's value. A field can't be both filled and defaulted (throws at mount).
    defaults: {workspaceId: () => AgentContext.get().workspaceId},

    // The success as the caller gets it, structured and as text: e.g. leave out a signed URL. Keep it within the
    // listed outputSchema, or list none (outputSchema: false).
    output: (tool, output) => tool.name === "sites_list_files" ? withoutUrls(output) : output,

    // The text content of a success (structuredContent stays the value).
    format: (tool, output) => tool.name === "sites_list" ? (output as {result: Site[]}).result.map(s => s.name).join("\n") : JSON.stringify(output),

    // Wraps every contract tool call: audit, in-flight caps, timeouts.
    onCall: async (tool, ctx, next) => {
        const result = await next()
        await audit(tool.name, result.isError ? "failed" : "ran")
        return result
    },

    // Tools of your own, served alongside. `tools` lists and calls the caller's tools (a search, a dispatcher).
    extraTools: [{
        tool: {name: "app_search", description: "Finds a tool.", inputSchema: {type: "object", properties: {query: {type: "string"}}}},
        listed: ctx => ctx.request.headers["x-tool-listing"] === "search",   // optional: listed only to some callers
        call: async (args, ctx, tools) => ({content: [{type: "text", text: JSON.stringify(rank(await tools.list(), args.query))}]}),
    }],
})
```

## Testing

Call it with the MCP SDK's client over real HTTP; the runtime's routing URL serves `/<path>`:

```typescript
import {Client} from "@modelcontextprotocol/sdk/client/index.js"
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js"

GGTest.startInline(AppRuntime)

test("lists the tools", async () => {
    const url = `${GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl(SitesApi.name)}/mcp`
    const client = new Client({name: "test", version: "0"})
    await client.connect(new StreamableHTTPClientTransport(new URL(url), {requestInit: {headers: {authorization: "Bearer alice"}}}))
    expect((await client.listTools()).tools.map(t => t.name)).toContain("sites_list")
})
```

`mockOf`/`spyOn` reach the implementations a tool calls, as for any request.
