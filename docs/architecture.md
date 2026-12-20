# Architecture

QA API Lab is a single Fastify service that exposes a REST catalog API, a GraphQL endpoint, and an order flow backed by an external payment authorization dependency.

```mermaid
flowchart LR
  Tests[Vitest suite] -->|REST + GraphQL via app.inject| API[Catalog API]
  Compose[docker compose] --> API
  API -->|POST /payments/authorize| Payment[WireMock payment stub]
  Tests -->|local node:http stub| PaymentMock[Payment mock on ephemeral port]
  API --> Contract[openapi/catalog.yaml]
  Tests --> Contract
```

## Components

| Path                               | Responsibility                                                                                                                                                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app.ts`                       | Everything lives in `buildApp(options)`: REST routes, rate limiting, order validation, idempotency, payment call, inline GraphQL schema/resolvers, and the Scalar API reference at `/reference` built from `openapi/catalog.yaml`. |
| `src/server.ts`                    | Thin entrypoint. Reads `PORT` and `PAYMENT_URL` and starts the Fastify server.                                                                                                                                                     |
| `openapi/catalog.yaml`             | OpenAPI 3.1 contract for the REST API, including request and response schemas.                                                                                                                                                     |
| `test/app.test.ts`                 | Vitest suite: functional, security-negative, and contract tests.                                                                                                                                                                   |
| `test/helpers/openapi.ts`          | Contract helper: loads the spec, resolves local `$ref`s, compiles schemas with Ajv (draft 2020-12), validates requests/responses, and provides `injectAndValidate`.                                                                |
| `test/helpers/order-requests.ts`   | Builders for `POST /v1/orders` requests (`orderPayload`, `orderRequest`, `postOrder`) with default auth and optional idempotency key.                                                                                              |
| `test/helpers/payment-contract.ts` | Shared Ajv schemas and validators for the payment authorize request/response contract.                                                                                                                                             |
| `test/helpers/payment-stub.ts`     | Starts the in-process `node:http` payment stub on an ephemeral port, records authorize requests, and exposes `reset`, `postAuthorize`, and `close`.                                                                                |
| `test/helpers/route-coverage.ts`   | Test-only `onResponse` recorder that collects exercised method + route template + status codes and writes `artifacts/route-coverage.json`.                                                                                         |
| `test/helpers/with-app.ts`         | `withApp(options, run)` builds and readies a Fastify instance, records route coverage, and always closes it in `finally`.                                                                                                          |
| `test/interfaces/`                 | Type-only definitions shared by tests and helpers (`OpenApiDocument`, `OpenApiContract`, `ContractRequest`, `OrderPayload`, `PaymentStub`, `RecordedOperation`, ...).                                                              |
| `scripts/generate-api-coverage.ts` | Generates the HTML/JSON API coverage report by intersecting `openapi/catalog.yaml` with routes actually executed during tests (`artifacts/route-coverage.json`).                                                                   |
| `wiremock/`                        | WireMock mappings used by Docker Compose.                                                                                                                                                                                          |
| `docs/`                            | Project documentation.                                                                                                                                                                                                             |

## REST API

- `GET /health` — static service metadata (`status`, `service`).
- `GET /v1/products` — lists products; optional `category` query filter (case-insensitive).
- `GET /v1/products/:id` — returns one product or `404 NOT_FOUND`.
- `POST /v1/orders` — creates an order.

GraphQL is served at `/graphql` with GraphiQL at `/graphiql`. The GraphQL schema is defined inline in `src/app.ts` and is **not** described by `openapi/catalog.yaml`; the contract route checks explicitly ignore `/graphql` and `/graphiql`.

## API documentation

The REST contract is rendered interactively with [Scalar](https://scalar.com/) via `@scalar/fastify-api-reference`:

- `/reference` — Scalar API reference UI
- `/reference/openapi.json` — the OpenAPI document served as JSON
- `/reference/openapi.yaml` — the OpenAPI document served as YAML

At startup `buildApp` parses `openapi/catalog.yaml` and passes it to Scalar as the document content, so the rendered reference always matches the file used by the contract tests and Spectral. The Scalar routes are implementation details of the docs UI and are excluded from the OpenAPI route-parity check. Docker Compose serves the reference from the `catalog-api` container on port `3000` with no extra service required.

## Order flow

`POST /v1/orders` checks run in this order:

1. `Authorization` must be `Bearer customer-token` or `Bearer admin-token` → otherwise `401 UNAUTHORIZED`.
2. `Idempotency-Key` header is required → otherwise `400 IDEMPOTENCY_KEY_REQUIRED`.
3. Body validation (`validateCreateOrder`, hand-written): only `productId`, `quantity` (integer 1–10), and `customerId` matching `^cust-[A-Za-z0-9-]+$` are allowed → otherwise `400 VALIDATION_ERROR` with per-field `details`.
4. Idempotency lookup: same key with a different serialized body → `409 IDEMPOTENCY_CONFLICT`; same key and body → replays the stored response.
5. Product lookup → `404 NOT_FOUND` if missing.
6. Payment authorization call to `PAYMENT_URL` with a 2 second timeout. Network errors, timeouts, non-2xx responses, or `{ "authorized": false }` produce an order with status `declined` and HTTP `422`; an authorized payment produces HTTP `201`.

## Rate limiting

A global `preHandler` hook applies to every path under `/v1/` (not `/health` or GraphQL). It keys windows on `x-forwarded-for` or the request IP, allows `RATE_LIMIT_MAX` requests (default `30`) per 60 seconds, and responds with `429 RATE_LIMITED` plus `retryAfterSeconds`.

## State

All state is in-memory and scoped to a single `buildApp` instance:

- products (static seed data)
- orders
- idempotency store
- rate-limit windows

Each test creates a fresh app, so tests do not leak state into each other. Restarting the process resets everything.

## Workspace configuration

- **Path aliases** — `tsconfig.json` maps `@helpers/*` to `test/helpers/*` and `@interfaces/*` to `test/interfaces/*`. `vitest.config.ts` mirrors both aliases at runtime so tests can import helpers through the same specifiers TypeScript resolves. Interface imports are type-only and erased at runtime.
- **Type checking** — `tsconfig.json` enables `allowJs` and `checkJs`, so `pnpm run check` applies the same strict type checking to `.js` files as to TypeScript.
- **Editor** — `.vscode/settings.json` selects Biome as the default formatter for TS/JS/JSON, runs Biome fixes and import organization on save, and disables the built-in TypeScript/JavaScript formatter and organize-imports actions so editor saves match `biome.json` (4 spaces, as-needed semicolons). `.vscode/extensions.json` recommends the `biomejs.biome` extension.

## Dependencies

- **Fastify 5** — HTTP server and routing.
- **Mercurius / GraphQL** — GraphQL endpoint.
- **WireMock 3.13** — payment stub used by `docker compose`.
- **Vitest 4** — test runner and coverage.
- **Ajv 8 + yaml** — OpenAPI contract validation in tests.
- **Spectral** — OpenAPI linting in CI.
- **Scalar (`@scalar/fastify-api-reference`)** — interactive API reference served at `/reference`.

## What is simulated

- Bearer tokens (`customer-token`, `admin-token`) are fake and hardcoded; there is no real identity provider.
- Product data is a static in-memory list.
- Payment authorization is a WireMock stub (Docker/local dev) or the local `node:http` stub from `test/helpers/payment-stub.ts` (tests); no real payment provider is involved. Both stubs are kept aligned with a shared Ajv contract in `test/helpers/payment-contract.ts`, and the WireMock mapping is asserted against it in tests.
- API coverage is measured at the operation level (method + route template executed, with tested status codes). It is derived from requests recorded during the Vitest run, not from production traffic or line coverage.
