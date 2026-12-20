# Copilot Instructions

TypeScript (ESM, run via `tsx`) Fastify REST + Mercurius GraphQL catalog API, tested with Vitest. It calls a payment service that is mocked by WireMock.

## Commands

```bash
pnpm install
docker compose up -d wiremock   # payment mock on :8080 (needed for `pnpm run dev`, CI, and the Docker stack; unit tests start their own mock)
pnpm run dev                    # tsx watch src/server.ts, port 3000
pnpm run check                  # tsc --noEmit (type gate)
pnpm run lint                   # biome check . (lint, format, import order; 4 spaces, semicolons as needed)
pnpm run lint:fix               # biome check --write .
pnpm run lint:openapi           # Spectral lint of openapi/catalog.yaml
pnpm test                       # vitest run + JUnit at artifacts/test-results.xml
pnpm run test:coverage          # vitest run --coverage (what CI runs)
pnpm run report                 # generates artifacts/api-coverage.{json,html}
pnpm run verify                 # check + lint + lint:openapi + test + report

pnpm exec vitest run test/app.test.ts -t "returns healthy service metadata"   # single test
```

CI (`.github/workflows/api-tests.yml`): `pnpm install --frozen-lockfile`, start wiremock, `check`, `lint`, `lint:openapi`, `test:coverage`, `report`.

Project docs live in `docs/` (architecture, testing-strategy, contract-testing, local-development). `test/helpers/openapi.ts` validates requests/responses against `openapi/catalog.yaml` with Ajv and provides `injectAndValidate`; when adding an endpoint, update the spec and the contract tests. Shared test types live in `test/interfaces/`, and `tsconfig.json` + `vitest.config.ts` provide the `@helpers/*` and `@interfaces/*` path aliases.

## Architecture

- `src/app.ts` — everything lives in `buildApp(options)`: REST routes, a `/v1/*` preHandler rate limiter, order validation, idempotency, payment call, the inline GraphQL schema/resolvers, and the Scalar API reference at `/reference` (built from `openapi/catalog.yaml`, which is parsed with `yaml` at startup). State (products, orders, idempotency store, rate windows) is in-memory and per-`buildApp` instance, so each test app starts clean.
- `src/server.ts` — thin entrypoint; reads `PORT` and `PAYMENT_URL` env (`RATE_LIMIT_MAX` is read inside `buildApp`).
- `test/app.test.ts` — uses `app.inject()` against `buildApp`; orders go through `test/helpers/order-requests.ts` (`orderPayload`, `orderRequest`, `postOrder`), the payment stub comes from `test/helpers/payment-stub.ts` (ephemeral `127.0.0.1` port; `reset`, `requests`, `postAuthorize`, `close`), and isolated apps are built with `withApp` from `test/helpers/with-app.ts`. It does not use WireMock by default, but an env-gated test runs against `WIREMOCK_URL` when set (CI sets it). Payment stub contract schemas live in `test/helpers/payment-contract.ts`; the WireMock mapping in `wiremock/mappings/payment-authorize.json` is validated against them in the tests. Contract response checks go through `injectAndValidate` in `test/helpers/openapi.ts`. Shared types live in `test/interfaces/`.
- `vitest.config.ts` — mirrors the `@helpers` and `@interfaces` aliases from `tsconfig.json` for the test runner.
- `.vscode/settings.json` — Biome is the only formatter and import organizer; VS Code's built-in TS/JS formatter and organize-imports actions are disabled, and semicolon insertion is turned off to match `biome.json` (`semicolons: "asNeeded"`).
- `openapi/catalog.yaml` — the API contract; a test reads it as text and asserts against it.
- `wiremock/mappings/` — WireMock stubs for `/payments/authorize`, used by docker-compose.
- `scripts/generate-api-coverage.ts` — builds the API coverage report by intersecting `openapi/catalog.yaml` operations with requests recorded during tests in `artifacts/route-coverage.json` (written by `test/helpers/route-coverage.ts` via the `onResponse` callback passed to `buildApp`). Operations with no recorded request are reported uncovered and fail the script; there is no hardcoded operation list. Run tests before `pnpm run report`.

## Conventions

- Request validation is hand-written (`validateCreateOrder`), not AJV/Fastify schemas. Errors use the shape `{ error: "CODE", message, details? }` with codes like `VALIDATION_ERROR`, `UNAUTHORIZED`, `NOT_FOUND`, `RATE_LIMITED`, `IDEMPOTENCY_CONFLICT`.
- `POST /v1/orders` check order matters: auth (`Bearer customer-token` / `Bearer admin-token`) → `Idempotency-Key` required → body validation → idempotency replay/conflict (compares serialized body) → product lookup → payment. Payment failure, timeout (2s), or a non-authorized response becomes status `declined` (HTTP 422); authorized is 201.
- Rate limit keys on `x-forwarded-for` or the request IP, and applies only to `/v1/` paths (not `/health` or GraphQL).
- Imports in TS use the `.js` extension (e.g. `../src/app.js`), with `@helpers/*` for runtime helper modules and `@interfaces/*` for type-only definitions in `test/interfaces/`.
- `tsconfig.json` has `allowJs` and `checkJs` enabled, so `pnpm run check` type-checks JS as well as TS.
- Linting/formatting is owned by Biome (`biome.json`: 4 spaces, `semicolons: "asNeeded"`); use `pnpm run lint:fix` rather than editor built-in organize-imports.
- Tests generate data with `@faker-js/faker` and cover security-negative cases (auth, malformed input, replay, conflict, rate limit) in addition to happy paths.
