---
name: grest-ts
description: Use whenever the user is using or considering grest-ts (contract-first TypeScript framework). Trigger signals: package.json contains @grest-ts/*; mentions of grest-ts, GGContractClass, GGRuntime, GGHttpSchema, GGTest, GGTestContext, mockOf, @mockable, @testable, GGContextKey, GGConfig; user asks to scaffold a grest-ts service, design an API contract, or write integration tests with testkit.
---

# grest-ts coding rules

grest-ts is a **contract-first** TypeScript framework. The pattern is always:
1. Define a contract → 2. Implement it → 3. Wire in a Runtime → 4. Test with GGTest

Never generate Express / NestJS / Fastify patterns. Never use decorators for routing or DI. Never use `req`/`res` objects. All wiring lives in `compose()`.

---

## 1. Contracts

Contracts live in a shared `api/` package, imported by both server and client.

```typescript
// api/src/api/ItemApi.ts
import {GGContractClass, IsObject, IsString, IsBoolean, IsArray, IsUint, NOT_FOUND} from "@grest-ts/schema"
import {GGHttpSchema, GGRpc} from "@grest-ts/http"

// --- Type schemas ---
export const IsItem = IsObject({
    id: IsUint,
    title: IsString,
    done: IsBoolean,
})
export type Item = typeof IsItem.infer

export const IsCreateItemRequest = IsObject({
    title: IsString.nonEmpty,
})
export type CreateItemRequest = typeof IsCreateItemRequest.infer

// --- Contract ---
export const ItemApiContract = new GGContractClass("ItemApi", {
    list: {
        success: IsArray(IsItem),
    },
    get: {
        input: IsObject({id: IsUint}),
        success: IsItem,
        errors: [NOT_FOUND],
    },
    create: {
        input: IsCreateItemRequest,
        success: IsItem,
    },
    delete: {
        input: IsObject({id: IsUint}),
        errors: [NOT_FOUND],
    },
})

// --- HTTP binding ---
export const ItemApi = new GGHttpSchema({
    contract: ItemApiContract,
    pathPrefix: "api/items",
    routes: {
        list:   GGRpc.GET("list"),
        get:    GGRpc.GET("get/:id"),
        create: GGRpc.POST("create"),
        delete: GGRpc.DELETE("delete/:id"),
    },
})
```

**Rules:**
- `GGContractClass(name, methods)` — first arg is a string name, second is a map of method definitions.
- `input`, `success` and `errors` are all optional. `errors` lists only what the handler throws: the framework adds `SERVER_ERROR`, `VALIDATION_ERROR` for a method with `input`, and `NOT_AUTHORIZED` + `FORBIDDEN` for a `permission` other than `GG_NO_PERMISSIONS`. Any other error the handler throws but doesn't list reaches the caller as `SERVER_ERROR`.
- `success` with no value means the method returns `void`.
- `new GGHttpSchema({contract, pathPrefix, routes})` — every route key must match a method key in the contract (add a `use: [WIRE]` array for auth wires; omit it for a public API).
- HTTP verbs: `GGRpc.GET`, `GGRpc.POST`, `GGRpc.PUT`, `GGRpc.DELETE`.
- GET/DELETE: input fields become query params (or path params when named in path with `:param`).
- POST/PUT: input becomes JSON body.
- Export both `IsXxx` validators (for reuse) and inferred `type Xxx = typeof IsXxx.infer`.

---

## 2. Custom errors

```typescript
import {ERROR, IsObject, IsNumber} from "@grest-ts/schema"

// No data, HTTP 400
const INVALID_COUPON = ERROR.badRequest("INVALID_COUPON")

// With typed data, HTTP 400
const INSUFFICIENT_FUNDS = ERROR.badRequest("INSUFFICIENT_FUNDS", IsObject({
    required: IsNumber,
    available: IsNumber,
}))

// Custom status code
const RATE_LIMITED = ERROR.define("RATE_LIMITED", 429)

// Throw in implementation
throw new INVALID_COUPON()
throw new INSUFFICIENT_FUNDS({required: 100, available: 50})
throw new INSUFFICIENT_FUNDS({required: 100, available: 50}, {displayMessage: "Not enough funds"})
```

**Standard errors** (import from `@grest-ts/schema`):
- `VALIDATION_ERROR` (422) — input schema failed (implied by `input`)
- `NOT_FOUND` (404)
- `NOT_AUTHORIZED` (401) — implied by a permission; list it on a `GG_NO_PERMISSIONS` method only if its handler throws it
- `FORBIDDEN` (403) — same as `NOT_AUTHORIZED`
- `EXISTS` (409)
- `BAD_REQUEST` (400)
- `SERVER_ERROR` (500) — implied on every method

**Error constructor context** (optional second arg):
```typescript
throw new NOT_FOUND({displayMessage: "Item not found", ref: "my-ref", debugMessage: "db row missing"})
```

---

## 3. Implementation

The implementation is a **plain class** — no base class, no decorators for routing.
Method signatures must match what the contract expects.

```typescript
// server/src/services/ItemApiImpl.ts
import type {CreateItemRequest, Item} from "@myapp/api/api/ItemApi"
import {NOT_FOUND} from "@grest-ts/schema"

export class ItemApiImpl {
    private items = new Map<number, Item>()
    private nextId = 1

    public list = async (): Promise<Item[]> => {
        return [...this.items.values()]
    }

    public get = async ({id}: {id: number}): Promise<Item> => {
        const item = this.items.get(id)
        if (!item) throw new NOT_FOUND()
        return item
    }

    public create = async (input: CreateItemRequest): Promise<Item> => {
        const item: Item = {id: this.nextId++, title: input.title, done: false}
        this.items.set(item.id, item)
        return item
    }

    public delete = async ({id}: {id: number}): Promise<void> => {
        if (!this.items.has(id)) throw new NOT_FOUND()
        this.items.delete(id)
    }
}
```

**Rules:**
- Methods are arrow functions assigned as class properties (not prototype methods), so `this` is always bound.
- Signature for methods with input: `(input: InputType) => Promise<SuccessType>`
- Signature for methods without input: `() => Promise<SuccessType>`
- Signature for void methods: `(...) => Promise<void>`
- Dependencies are passed via constructor — no DI container, no service locator in production code.
- The class does NOT extend or implement any framework type — the framework infers compatibility structurally.

---

## 4. Runtime — compose()

All wiring lives in `compose()`. No DI, no hidden resolution.

```typescript
// server/src/AppRuntime.ts
import {GGRuntime} from "@grest-ts/runtime"
import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GG_LOG} from "@grest-ts/logger"
import {GGLoggerConsole} from "@grest-ts/logger-console"
import {ItemApi} from "@myapp/api/api/ItemApi"
import {ItemApiImpl} from "./services/ItemApiImpl"

export class AppRuntime extends GGRuntime {
    public static readonly NAME = "app"   // used for service discovery

    protected compose(): void {
        GG_LOG.get().addLogger(new GGLoggerConsole({showData: true}))

        const httpServer = new GGHttpServer()

        new GGHttp(httpServer)
            .http(ItemApi, new ItemApiImpl())
    }
}

AppRuntime.cli(import.meta.url).then()
```

**Rules:**
- `extends GGRuntime`, override `compose()`.
- `public static readonly NAME` — required, identifies the service for discovery.
- `new GGHttpServer()` — creates an HTTP server (auto-assigns port).
- `new GGHttp(httpServer).http(ApiSchema, implementation)` — binds contract to implementation.
- Chain `.http(...)` calls on the same `GGHttp` instance to register multiple APIs on the same server.
- `AppRuntime.cli(import.meta.url).then()` — entry point; starts the runtime when run directly.
- Use `tsx src/AppRuntime.ts` to run locally.

### Multiple APIs / auth wires

Auth rides on **wires** declared on the schema (`.use(WIRE)`), not on a `GGHttp` chain. The
schema carries the wire; the runtime binds the wire's deps once with `WIRE_HANDLER.create(deps)`.
A schema with no wire is public. See `@grest-ts/http` → "Authentication & Context" for the
wire's `.define()`/`.create()` model.

```typescript
protected compose(): void {
    const httpServer = new GGHttpServer()

    // Bind the auth wire's handler into this runtime's scope (once per runtime).
    USER_TOKEN_WIRE_HANDLER.create(userService)

    new GGHttp(httpServer)
        .http(PublicApi, new PublicApiImpl())   // schema has no wire → public
        .http(ItemApi, new ItemApiImpl(db))     // ItemApi schema .use(USER_TOKEN_WIRE)
        .http(UserApi, userService)
}
```

### Internal APIs (service to service only)

A schema only your own services call starts its `use` with `GGInternalOnly` (`@grest-ts/service-auth`), which refuses
requests that didn't come to loopback or a `<service>.internal.<domain>` host, then its credential wire:
`use: [GGInternalOnly, INTERNAL_SECRET_WIRE]`. See the service-auth README.

### Service-to-service client

```typescript
protected compose(): void {
    // Create a typed client to another service (uses service discovery)
    const inventoryClient = InventoryApi.createClient()

    const orderService = new OrderService(inventoryClient)

    new GGHttp(new GGHttpServer())
        .http(OrderApi, orderService)
}
```

---

## 5. Integration tests

Default to integration/component tests: boot the runtime, call the contract, and mock only the part you want to skip — usually a third party (`@mockable` around its SDK) or another service (`Api.mock.x`). Several classes are tested together the way they run, with less setup than injecting fakes into a constructed class. Write a unit test (one class, hand-made fakes) only for pure logic with many cases — parsers, validators, calculations.

```typescript
// server/test/integration/item.test.ts
import {GGTest} from "@grest-ts/testkit"
import {AppRuntime} from "../../src/AppRuntime"
import {ItemApi} from "@myapp/api/api/ItemApi"
import {TestContext} from "../TestContext"

describe("Item API", () => {
    GGTest.startWorker(AppRuntime)   // starts the runtime in a worker thread, isolated port

    const ctx = new TestContext("Items")
        .apis({item: ItemApi})        // registers typed client as ctx.item

    test("create item", async () => {
        await ctx.item.create({title: "Buy groceries"})
            .toMatchObject({id: 1, title: "Buy groceries", done: false})
    })

    test("get missing item", async () => {
        await ctx.item.get({id: 999})
            .toBeError(NOT_FOUND)
    })

    test("list is empty initially", async () => {
        await ctx.item.list()
            .toHaveLength(0)
    })
})
```

### TestContext file (extend for auth helpers)

```typescript
// server/test/TestContext.ts
import {GGTestContext} from "@grest-ts/testkit"

export class TestContext extends GGTestContext {}
```

```typescript
// With auth
export class TestContext extends GGTestContext {
    public async login(credentials: LoginRequest) {
        const result = await this.callOn(AuthApi).login(credentials)
        this.set(AUTH_TOKEN, result.token)
        return result
    }
}
```

### Assertion chain

All `ctx.api.method(...)` calls return a `GGTestAction` (PromiseLike). Assertions run on `await`.

```typescript
// Data assertions
await ctx.item.get({id: 1}).toEqual({id: 1, title: "foo", done: false})
await ctx.item.get({id: 1}).toMatchObject({title: "foo"})
await ctx.item.list().toHaveLength(3)
await ctx.item.list().arrayToContain({title: "foo"})
await ctx.item.delete({id: 1}).toBeUndefined()

// Error assertions
await ctx.item.get({id: 999}).toBeError(NOT_FOUND)
await ctx.item.create({title: ""}).toBeError(VALIDATION_ERROR).toMatchObject({
    title: {__issue: {message: "Value must not be empty"}}
})
await ctx.item.create({title: "x"}).toBeError(SERVER_ERROR).withContext({displayMessage: "Upstream refused"})   // matches the error's context

// Chain with interceptors (mocks, spies) — see §6
await ctx.item.create({title: "foo"})
    .with(mockOf(GeocodeService).resolve.andReturn({lat: 0, lng: 0}))
    .toMatchObject({title: "foo"})
```

### Lifecycle hooks

```typescript
const alice = new TestContext("Alice")
    .apis({item: ItemApi})
    .beforeAll(async () => {
        await alice.login({username: "alice", password: "secret"})
    })
    .beforeEach(async () => { /* reset state */ })
    .resetAfterEach()   // resets context headers/state after each test
```

### Database cloning

```typescript
describe("my tests", () => {
    GGTest.startWorker(AppRuntime)

    GGTest.with(AppConfig.mysql).clone({
        from: localConfig.mysql,
        seedFiles: ["./test/seed/data.sql"],
    })
    // Each test suite gets its own schema clone; auto-cleaned up after.
})
```

### Multi-service test

```typescript
describe("cross-service flow", () => {
    GGTest.startWorker([OrderRuntime, InventoryRuntime])
    // Both services run and discover each other automatically.
})
```

Service tokens (`@grest-ts/oauth` `GGOAuthServiceClient`) need no test setup: with the auth runtime
running they are real; without it they are placeholders that only mocked APIs (`Api.mock.x`) accept.

### Runtime start rules

- Runtimes of a `describe` start in parallel: never call a peer service from a runtime's `start()`; call it when a request needs it. Discovery doesn't wait for a booting peer, so such a call fails as "not registered".
- `compose()` must be re-entrant: under vitest `isolate: false` (with the testkit `globalSetup`) a runtime's worker is reused and `compose()` runs again in an already-loaded module graph. No module-level `.define()`, cache or registry filled from `compose()`; keep state on the instances it creates.

### Periodic jobs

Under `GGTest`, a runtime's `GGJob`s don't run on their own. Run one when the test needs it — it goes through the real runner (settings, lock) and sees the action's mocks:

```typescript
await t.jobs.run("expired-sessions")
    .with(mockOf(Mailer).send.andReturn(undefined))
    .toMatchObject({result: "DONE", rows: 2, failed: 0})
```

`t[1].jobs.run(...)` picks an instance; `await t.jobs.start()` starts the schedules for a test about scheduling. Never sleep waiting for a timed run.

### Time

`await GGTest.clock.set(date)` / `.advance(ms)` / `.freeze(date?)` / `.resume()` moves `Date` in the test and every runtime. Time only moves forward: the next test in the `describe` goes on from where the last one left it; each top `describe` starts on real time. Freeze it when asserting on timers or exact times. Use it instead of `now` parameters or backdated deadlines. Don't also fake `Date` with `vi.useFakeTimers`.

`advance` also fires, once, the due timers set with `GGLocator.setTimeout/setInterval` (job schedules included) and waits for the promises they return. Business timers that tests must control use `GGLocator.setTimeout`, not raw `setTimeout`; raw timers stay on real time. Never sleep waiting for a timer: `await t.jobs.start()` then `await GGTest.clock.advance(ms)`.

---

## 6. @mockable and mockOf

This is the most important pattern AI tools consistently get wrong. Read carefully.

### Mark a class as mockable

```typescript
// server/src/services/GeocoderService.ts
import {mockable} from "@grest-ts/testkit-runtime"

@mockable
export class GeocoderService {
    public resolveAddress = async (address: string): Promise<{lat: number, lng: number}> => {
        return await this.geocodingApi.lookup(address)
    }
}
```

**Rules:**
- Import `mockable` from `@grest-ts/testkit-runtime` (not `@grest-ts/testkit`).
- **Async** methods and async arrow-function fields (`foo = async () => …`) are interceptable. Sync methods are not wrapped, and `mockOf(S).foo` throws for them.
- Zero production overhead — the wrapper only activates when a test context is present.
- The decorator goes on the production class. It is safe to ship to production.

### Use mockOf in tests

```typescript
import {mockOf, spyOn} from "@grest-ts/testkit"
// NOT from "@grest-ts/testkit-runtime"

test("mock external geocoder", async () => {
    await ctx.item.create({title: "Visit Times Square", address: "Times Square"})
        .with(
            mockOf(GeocoderService).resolveAddress
                .toEqual("Times Square")          // assert input
                .andReturn({lat: 40.758, lng: -73.985})      // return fake data
        )
        .toMatchObject({lat: 40.758})
})

test("spy — call through but validate", async () => {
    await ctx.item.create({title: "Visit Times Square", address: "Times Square"})
        .with(
            spyOn(GeocoderService).resolveAddress
                .toEqual("Times Square")              // assert input
                .responseToMatchObject({lat: 40.758})            // assert real response
        )
})
```

**Rules:**
- `mockOf(ServiceClass).methodName` — creates a mock interceptor for that method.
- `.toEqual(...)` / `.toMatchObject(...)` after `mockOf(S).method` — validates the input the mock received. A method's only argument is matched as itself (`run(input: {id})` → `{id}`, `get(id: string)` → `"a"`); several arguments as a typed tuple (`pair(id, count)` → `["a", 2]`).
- `.andReturn(value)` — the mock returns this value instead of calling real code.
- `.andReturn(input => value)` — answers each call from its input; may be `async` (e.g. run a competing write, then return).
- `.andReturn(new MY_ERROR())`, or a callback that throws it — the caller gets `MY_ERROR` thrown, class and data intact, if the runtime loads the code that defines it (else it arrives as `SERVER_ERROR`).
- `.times(n)` — expect exactly n calls (fewer or more fails); `.times(0)` = never called; `.atLeastOnce()` = one or more; `.times(min, max)` = a range (from 0 only when the test asserts the outcome itself).
- `.sleep(ms)` — add delay before returning.
- `.on(t.hub[1])` — only calls that happen at that one runtime instance (also on `Api.mock.x` / `Api.spy.x`: only calls routed to it). Use it when a test runs several instances; exactly one interceptor handles a call, and a targeted one wins over an untargeted one.
- `spyOn(S).method` — calls real method but validates input/output.
- `.responseToMatchObject(...)` — on a spyOn interceptor, validates the real return value.
- `.toBeError(MY_ERROR).withContext({displayMessage}).toMatchObject(data)` — on a spy, the real call must throw it.
- Mocks reach only calls made inside a runtime the testkit started. A service the test constructs and calls itself is never intercepted; call it through its API, or mark it `@testable` and use `callOn(S).m(...).with(mockOf(...))`.
- `Api.mock.x` / `Api.spy.x` reach every schema client call in a test runtime: discovery (`Api.createClient()`), a fixed `url`, or a host in connection settings (a `GGConnectionSettingsKey`). `.on(GGTest.target("host:port"))` targets an address no test runtime listens at. A client with a custom `transport` is never mocked — wrap it in a `@mockable` class.
- A mock is active while its action runs — any call to that method in that window hits it, including from parallel requests. Unmocked `@mockable` calls run for real.
- `.with(a, b, …)` takes one or more interceptors as separate arguments (not an array); calls can also be chained.

### @testable — call any class directly from tests

```typescript
// server/src/services/WeatherService.ts
import {testable} from "@grest-ts/testkit-runtime"
import {mockable} from "@grest-ts/testkit-runtime"

@testable
@mockable
export class WeatherService {
    async getWeather(city: string): Promise<WeatherData> {
        return await this.weatherClient.fetch(city)
    }
}
```

```typescript
// In tests
import {callOn, mockOf} from "@grest-ts/testkit"

test("call WeatherService directly", async () => {
    await callOn(WeatherService)
        .getWeather("Miami")
        .toMatchObject({temperature: expect.any(Number)})
})

test("call with mock on dependency", async () => {
    await callOn(WeatherService)
        .getWeather("Alaska")
        .with(mockOf(ExternalWeatherClient).fetch.andReturn({temperature: -10}))
        .toMatchObject({temperature: -10})
})
```

**Rules:**
- `@testable` registers the instance in GGLocator at construction time (during `compose()`).
- `callOn(ServiceClass).method(...)` returns a `GGTestAction` — same assertion chain as API calls.
- Combine `@testable` + `@mockable` for full testing control at any depth.

### Third-party services

- Put each third party behind one thin `@mockable` adapter that sends the request, parses the response with a schema
  and returns only the fields you use. Mock the adapter (`mockOf(GitHubApi)`) everywhere above it, failures included.
- Don't unit-test the adapter: only a real call proves it. Build a fake service only for inbound or non-Node traffic
  or a local dev environment. See the testkit README, "Third-party services".

---

## 7. GGSchemaDocs — `.docs()`

Every schema supports `.docs({title, description, example})`. Use this for OpenAPI documentation and IDE hints. AI tools almost always omit this — add it when building reusable schemas.

```typescript
export const IsUserId = IsInt.brand("UserId").docs({
    title: "User ID",
    description: "Unique identifier for a user",
    example: 42,
})

export const IsEmail = IsString
    .refine(isValidEmail, emailError)
    .brand("email")
    .docs({
        title: "Email address",
        example: "user@example.com",
    })

export const IsTimestamp = IsInt.range(0, 32503680000).brand("timestamp").docs({
    title: "Unix timestamp in seconds",
    description: "year 1970-3000",
})

export const IsSearchRequest = IsObject({
    term: IsString.nonEmpty.docs({title: "Search term", example: "coffee"}),
    page: IsUint.orUndefined.docs({title: "Page number (1-based)", example: 1}),
    limit: IsUint.orUndefined.docs({title: "Results per page", example: 20}),
})
```

`.docs()` can be chained on any schema: `IsString`, `IsNumber`, `IsObject`, `IsArray`, `IsUnion`, branded types, etc.

---

## 8. Per-request context

Use `GGContextKey` for data that must be accessible anywhere in the call stack without parameter threading.

Every request, job run, event and scope timer fire runs in a fresh, strict context of its own: a key can be set once
there (a second `set()` throws unless the key is `{mutable: true}`), and child contexts are strict too. A
`GGLocator.setTimeout` set inside a request doesn't see the request's values when it fires: read what it needs before
scheduling. A running runtime's root context is sealed: `set()` there throws. Work you start outside a request (a raw `setTimeout`, an emitter listener from
compose) runs in that root, so wrap it in `runInFreshContext(name, fn)` from `@grest-ts/trace`, or use
`GGLocator.setTimeout`.

```typescript
// server/src/auth/UserContext.ts
import {GGContextKey} from "@grest-ts/context"
import {IsObject, IsString} from "@grest-ts/schema"

const IsAuthUser = IsObject({id: IsString, role: IsString})
export type AuthUser = typeof IsAuthUser.infer

export const UserContext = new GGContextKey<AuthUser>("userData", IsAuthUser)
```

```typescript
// Populated by a smart auth wire's server handler (.define()) — verifies the credential
// at the request boundary and mints the durable principal. See @grest-ts/http → "Auth".
export const USER_TOKEN_WIRE_HANDLER = USER_TOKEN_WIRE.define((users: UserService) => ({
    process: async () => {
        const user = await users.verifyAccessToken(USER_TOKEN_WIRE.get())
        if (!user) throw new NOT_AUTHORIZED()
        UserContext.set(user)
    },
}))
```

```typescript
// Read anywhere — no parameter threading needed
export class AuditService {
    async log(action: string): Promise<void> {
        const user = UserContext.get()   // available anywhere in the request
        await this.db.audit.insert({userId: user.id, action})
    }
}
```

> For credentials, prefer this wire model over a hand-written `GGTransportMiddleware` — the
> token stays ephemeral and can't leak into handler code. A bare `GGTransportMiddleware` is
> still the right tool for *non-credential* ambient context (client version, locale).

---

## 9. Typed client (browser / other services)

```typescript
import {ItemApi} from "@myapp/api/api/ItemApi"

// Browser same-origin
const client = ItemApi.createClient({url: ""})

// Explicit URL
const client = ItemApi.createClient({url: "http://localhost:3000"})

// Service-to-service (uses service discovery — no URL needed)
const client = ItemApi.createClient()

// Calling
const items = await client.list()
const item  = await client.get({id: 1})

// Explicit error handling
const result = await client.create({title: "foo"}).asResult()
if (result.success) {
    result.data   // Item
} else {
    result.error.type  // "VALIDATION_ERROR" | "SERVER_ERROR"
}

// Fallback
const item = await client.get({id: 1}).orDefault(() => defaultItem)
```

---

## 10. Package locations

| What | Package | Import |
|---|---|---|
| Schema validators, contract, errors | `@grest-ts/schema` | `IsObject`, `IsString`, `GGContractClass`, `ERROR`, `NOT_FOUND`, … |
| HTTP binding & client | `@grest-ts/http` | `GGHttpSchema`, `GGRpc`, `GGHttp`, `GGHttpServer` |
| Runtime bootstrap | `@grest-ts/runtime` | `GGRuntime` |
| Test framework | `@grest-ts/testkit` | `GGTest`, `GGTestContext`, `mockOf`, `spyOn`, `callOn` |
| @mockable / @testable decorators | `@grest-ts/testkit-runtime` | `mockable`, `testable` |
| Per-request context | `@grest-ts/context` | `GGContextKey` |
| Config management | `@grest-ts/config` | `GGConfig`, `GGResource`, `GGSecret` |
| Logging | `@grest-ts/logger`, `@grest-ts/logger-console` | `GG_LOG`, `GGLoggerConsole` |
| WebSocket | `@grest-ts/websocket` | `GGWebSocketSchema`, `GGRawWebSocketSchema` (contracts: `GGDuplexContract`, `GGRawSocketContract` from `@grest-ts/schema`) |
| Push to an audience (keyed, snapshot then updates, across instances) | `@grest-ts/channels` | `GGChannel`, `GGChannelSchema`, `GGChannelServer`, `new GGHttp(server).channels(schema, server)`, `client.subscribe(channel, params, handlers)` |
| Periodic jobs, locks | `@grest-ts/job`, `@grest-ts/lock` | `GGJob`, `GGJobRunner`, `IsGGJobSettings`, `withLock` |
| MySQL | `@grest-ts/db-mysql` | `GGMysql`, `GGMysqlConfig` |
| PostgreSQL | `@grest-ts/db-postgre` | `GGPostgre` |
| Internal APIs between your services | `@grest-ts/service-auth` | `GGInternalOnly`, `GGSharedSecret` |
| Internal APIs by AWS IAM identity (no shared secret) | `@grest-ts/service-auth-aws` | `GGServiceIdentityWire`, `GGServiceIdentity`, `GGServiceIdentityConfig`, `GGFakeSts` |
| MCP tools: a contract served over MCP | `@grest-ts/mcp` | `GGMcpEndpoint`, `GGMcpSchema`, `GGMcp.tool`, `new GGHttp(server).mcp(schema, impl)` |

---

## 11. Anti-patterns — never generate these

```typescript
// ❌ Express / raw HTTP
app.get("/api/items", (req, res) => { ... })

// ❌ NestJS decorators
@Controller("items") @Get() @Injectable()

// ❌ DI container / service locator in production code
@Injectable() constructor(@Inject(TOKEN) private svc: Service) {}

// ❌ Implementing a named interface instead of letting TS infer
class ItemApiImpl implements IItemApi { ... }

// ❌ Prototype methods in implementations (breaks `this` binding)
public async list(): Promise<Item[]> { ... }
// ✅ Arrow function properties instead:
public list = async (): Promise<Item[]> => { ... }

// ❌ setInterval for periodic work: it runs once per instance and tests can't control it
setInterval(() => cleanup(), 60_000)
// ✅ A GGJob on the runtime's GGJobRunner (@grest-ts/job); in tests: await t.jobs.run("cleanup")

// ❌ Raw setTimeout for a business timer (an expiry, a grace period): GGTest.clock can't fire it
setTimeout(() => socket.close(), expiresAt - Date.now())
// ✅ A scope timer follows GGTest.clock and is cleared when the runtime stops:
GGLocator.setTimeout(() => socket.close(), expiresAt - Date.now())

// ❌ Constructing a service in the test body and mocking its dependency: the call runs outside any runtime, so the mock never fires
const orders = new OrderStore(db, payments)
await orders.place({sku: "A1"})   // mockOf(PaymentsApi) doesn't apply here
// ✅ Build it in compose() as @testable and call it through callOn (or its API); for a true unit test, pass a fake to the constructor
await callOn(OrderStore).place({sku: "A1"}).with(mockOf(PaymentsApi).charge.andReturn({id: "ch_1"}))

// ❌ Module mocks in integration tests (jest.mock / vi.mock) — use @mockable + mockOf.
//    Fine in a plain unit test of a single class.
jest.mock("./GeocoderService")

// ❌ Listing an error the framework implies (SERVER_ERROR; VALIDATION_ERROR for input; NOT_AUTHORIZED/FORBIDDEN for a permission)
errors: [NOT_FOUND, SERVER_ERROR]
// ✅ List only what the handler throws (the contract throws at construction otherwise):
errors: [NOT_FOUND]

// ❌ Importing mockable from testkit
import {mockable} from "@grest-ts/testkit"
// ✅ mockable lives in testkit-runtime:
import {mockable} from "@grest-ts/testkit-runtime"

// ❌ Importing mockOf from testkit-runtime
import {mockOf} from "@grest-ts/testkit-runtime"
// ✅ mockOf lives in testkit:
import {mockOf} from "@grest-ts/testkit"

// ❌ Listing via query()/scan() — they load everything and throw past 10,000 rows
const all = await table.query("orgId-index", "orgId = :o", {":o": orgId})
// ✅ Page it:
const {items, cursor} = await table.queryPage("orgId-index", "orgId = :o", {":o": orgId}, {limit: 50, cursor: input.cursor})

// ❌ get → modify → put (lost update with concurrent writers)
await table.put({...await table.get(id), name})
// ✅ Partial write (only these fields, only while the row exists); use putConditional + a version for contended fields:
const current = await table.get(id)
if (!current || !await table.updateFields(current, {name})) throw new NOT_FOUND()
```

---

## Package reference deep-dives

Read these only when you need package-specific detail (exact API, options, advanced patterns). Paths are relative to this skill's directory.

- **@grest-ts/api-docs** — `packages/api-docs/README.md`
- **@grest-ts/asyncapi** — `packages/asyncapi/README.md`
- **@grest-ts/auth** — `packages/auth/README.md`
- **@grest-ts/channels** — `packages/channels/README.md`
- **@grest-ts/channels-redis** — `packages/channels-redis/README.md`
- **@grest-ts/cli** — `packages/cli/README.md`
- **@grest-ts/common** — `packages/common/README.md`
- **@grest-ts/config** — `packages/config/README-extending.md`, `packages/config/README.md`
- **@grest-ts/config-aws** — `packages/config-aws/README.md`
- **@grest-ts/context** — `packages/context/README.md`
- **@grest-ts/create-starter** — `packages/create-starter/README.md`
- **@grest-ts/db-dynamodb** — `packages/db-dynamodb/README.md`
- **@grest-ts/db-mysql** — `packages/db-mysql/README.md`
- **@grest-ts/db-postgre** — `packages/db-postgre/README.md`
- **@grest-ts/discovery** — `packages/discovery/README.md`
- **@grest-ts/discovery-local** — `packages/discovery-local/README.md`
- **@grest-ts/discovery-static** — `packages/discovery-static/README.md`
- **@grest-ts/http** — `packages/http/README.md`
- **@grest-ts/http-file** — `packages/http-file/README.md`
- **@grest-ts/ipc** — `packages/ipc/README.md`
- **@grest-ts/job** — `packages/job/README-patterns.md`, `packages/job/README.md`
- **@grest-ts/locator** — `packages/locator/README.md`
- **@grest-ts/lock** — `packages/lock/README.md`
- **@grest-ts/lock-dynamodb** — `packages/lock-dynamodb/README.md`
- **@grest-ts/logger** — `packages/logger/README-extending.md`, `packages/logger/README-testkit.md`, `packages/logger/README-usage.md`, `packages/logger/README.md`
- **@grest-ts/logger-console** — `packages/logger-console/README.md`
- **@grest-ts/mcp** — `packages/mcp/README.md`
- **@grest-ts/metrics** — `packages/metrics/README-extending.md`, `packages/metrics/README-testkit.md`, `packages/metrics/README-usage.md`, `packages/metrics/README.md`
- **@grest-ts/oauth** — `packages/oauth/README.md`
- **@grest-ts/openapi** — `packages/openapi/README.md`
- **@grest-ts/plugins** — `packages/plugins/README.md`
- **@grest-ts/runtime** — `packages/runtime/README.md`
- **@grest-ts/schema** — `packages/schema/README-codec.md`, `packages/schema/README-contract.md`, `packages/schema/README-extending.md`, `packages/schema/README-localization.md`, `packages/schema/README-usage.md`, `packages/schema/README.md`
- **@grest-ts/schema-file** — `packages/schema-file/README.md`
- **@grest-ts/service-auth** — `packages/service-auth/README.md`
- **@grest-ts/service-auth-aws** — `packages/service-auth-aws/README.md`
- **@grest-ts/sql** — `packages/sql/README.md`
- **@grest-ts/struct** — `packages/struct/README.md`
- **@grest-ts/testkit** — `packages/testkit/README-extending.md`, `packages/testkit/README.md`
- **@grest-ts/testkit-runtime** — `packages/testkit-runtime/README.md`
- **@grest-ts/testkit-vitest** — `packages/testkit-vitest/README.md`
- **@grest-ts/trace** — `packages/trace/README.md`
- **@grest-ts/trace-http** — `packages/trace-http/README.md`
- **@grest-ts/websocket** — `packages/websocket/README.md`
