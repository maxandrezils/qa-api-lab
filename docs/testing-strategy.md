# Testing strategy

The suite runs with [Vitest](https://vitest.dev/) and drives the real Fastify instance through `app.inject()`, so no network listener is needed for the API itself.

```bash
pnpm run verify        # typecheck + Biome + OpenAPI lint + tests + coverage report
pnpm run check         # tsc --noEmit
pnpm run lint          # biome check . (lint, format, import order)
pnpm run lint:fix      # biome check --write .
pnpm run lint:openapi  # Spectral lint of openapi/catalog.yaml
pnpm test              # Vitest run with JUnit output
pnpm run test:coverage # Vitest run with V8 coverage
pnpm run report        # regenerate artifacts/api-coverage.{json,html}
```

To run one test:

```bash
pnpm exec vitest run test/app.test.ts -t "validates live REST responses"
```

To also exercise the WireMock mapping from `wiremock/` through the API, start the stub and point the suite at it:

```bash
docker compose up -d wiremock
WIREMOCK_URL=http://localhost:8080 pnpm test
```

Without `WIREMOCK_URL`, the WireMock integration test is reported as skipped; CI sets it after starting WireMock.

## Layers

### Functional and security-negative tests (`test/app.test.ts`)

These exercise the API end to end through `app.inject()`:

- Health metadata, product listing/filtering, product lookup and 404.
- Order creation happy path and idempotent replay.
- Unauthorized, missing idempotency key, malformed body, conflict, and payment decline (`422`).
- GraphQL product query.
- Scalar API reference at `/reference` and the served OpenAPI JSON at `/reference/openapi.json`.

Order requests go through `orderPayload`/`orderRequest`/`postOrder` from `test/helpers/order-requests.ts`. The suite starts a local payment stub from `test/helpers/payment-stub.ts` bound to an ephemeral `127.0.0.1` port (`listen(0)`) once in `beforeAll`, and tests that need isolated state (rate limits, the WireMock integration) build a temporary app through `withApp` from `test/helpers/with-app.ts`, which always closes it. Shared types live in `test/interfaces/` and are imported through `@interfaces/*` (helpers through `@helpers/*`); Vitest resolves the same aliases via `vitest.config.ts`.

### Contract tests (`describe("OpenAPI contract")`)

The OpenAPI spec is treated as executable, not just documentation:

1. **Route parity** — every operation documented in `openapi/catalog.yaml` must exist in Fastify (`app.findRoute`), and every non-GraphQL REST route registered in Fastify must appear in the spec. The check uses `app.printRoutes()` and ignores GraphQL endpoints.
2. **Request schema validation** — Faker-generated order payloads are validated against `CreateOrder`; invalid variants are asserted to fail.
3. **Response schema validation** — live `app.inject()` responses are checked against the documented status code and response schema for `200`, `201`, `400`, `401`, `404`, `409`, `422`, and `429` through `injectAndValidate` in `test/helpers/openapi.ts`.
4. **Rate limiting** — a temporary app with `rateLimitMax: 1` blocks a repeated client with `429 RATE_LIMITED`, the `429` body is validated against the documented contract, and another client is still served `200`.
5. **Validator self-check** — a deliberately broken payload and an undocumented status code prove the validator actually rejects drift.

See [API contract testing](contract-testing.md) for details.

### Payment stub contract (`describe("Payment stub contract")`)

To prevent the local test stub and the WireMock mapping from drifting apart, `test/helpers/payment-contract.ts` defines one Ajv-validated contract for the payment dependency:

- authorize request: `{ amount: number > 0, customerId: "cust-..." }`, no extra properties
- authorize response: `{ authorized: boolean, authorizationId: non-empty string }`, no extra properties

Tests using that contract:

- **WireMock mapping as data** — `wiremock/mappings/payment-authorize.json` must declare `POST /payments/authorize`, a JSON content-type matcher, status `200`, and a `jsonBody` that satisfies the response schema.
- **Local stub conformance** — the `node:http` stub in `test/helpers/payment-stub.ts` validates every incoming request against the request schema (returning `400` otherwise) and builds responses with `buildAuthorizeResponse`. The test resets the stub's recorded requests, asserts the two order calls produced exactly two valid authorize requests, and checks direct `postAuthorize` calls for authorized, declined, and malformed bodies.
- **WireMock integration (env-gated)** — when `WIREMOCK_URL` is set, the suite builds an app pointed at that WireMock and asserts `POST /v1/orders` returns `201` with `authorized` through the real mapping. CI sets `WIREMOCK_URL=http://localhost:8080` after starting WireMock via Docker Compose; locally the test is skipped unless you set the variable.

### OpenAPI linting

Spectral runs the `spectral:oas` ruleset plus stricter error rules (`.spectral.yaml`) against `openapi/catalog.yaml` in `pnpm run verify` and CI.

## Test isolation and simulation

- **Payment stub** — `test/helpers/payment-stub.ts` starts an in-process `node:http` stub on an ephemeral `127.0.0.1` port. It validates requests against the shared payment contract, authorizes normally, and declines when `customerId` starts with `cust-decline`. It does not use WireMock; the WireMock mappings in `wiremock/` serve the Docker Compose stack and are checked both as data and (when `WIREMOCK_URL` is set) through the real stub.
- **App state** — products, orders, idempotency keys, and rate-limit windows are all per-`buildApp` instance.
- **GraphQL** — covered by a single query test; GraphQL is outside the OpenAPI contract.

## CI

`.github/workflows/api-tests.yml` runs on push and pull request:

1. `pnpm install --frozen-lockfile`
2. `docker compose up -d wiremock` and wait for the admin API
3. `pnpm run check`
4. `pnpm run lint`
5. `pnpm run lint:openapi`
6. `pnpm run test:coverage` with `WIREMOCK_URL=http://localhost:8080`, enabling the WireMock integration test
7. `pnpm run report`
8. Upload `artifacts/` and `coverage/`

## Reports

- `artifacts/test-results.xml` — JUnit results from `pnpm test`
- `coverage/` — V8 coverage from `pnpm run test:coverage`
- `artifacts/route-coverage.json` — raw requests recorded during the test run
- `artifacts/api-coverage.{json,html}` — generated by `pnpm run report`

## API coverage measurement

`buildApp` accepts an optional `onResponse(request, reply)` callback, registered as a Fastify `onResponse` hook before any routes. Tests pass `recordRouteCoverage` from `test/helpers/route-coverage.ts`, which records the HTTP method, the Fastify route template (e.g. `/v1/products/:id`), and the response status codes into a per-run map. `afterAll` writes the collected data to `artifacts/route-coverage.json`.

`pnpm run report` reads that file plus `openapi/catalog.yaml`, matches spec paths to Fastify routes (converting `{id}` to `:id`), and marks an operation covered only when at least one matching request was recorded. The report includes the tested status codes per operation. Unmatched operations are reported as uncovered, written to the artifacts, and cause the script to exit with an error, so `pnpm run verify` and CI fail if an operation has no test traffic.

`pnpm run report` requires a test run first because the coverage file only exists after tests execute. `artifacts/` is gitignored, so the data is always fresh from the current run.

## Known gaps

- **Operation-level granularity** — coverage counts method + route, not individual status codes or branches; the tested statuses are listed for transparency but not enforced against the spec's documented responses.
- **Payment timeout branch** — the 2 second timeout path is not explicitly tested.
- **GraphQL error paths** — no negative GraphQL tests yet.
- **WireMock decline scenario** — the WireMock mapping only models an authorized response; declined payments are simulated by the local test stub. Request-body validation for WireMock relies on the mapping's content-type matcher, not a schema matcher.
