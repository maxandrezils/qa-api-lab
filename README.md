# QA API Lab

A senior SDET portfolio project demonstrating contract, API-level integration, and security-negative testing for a REST and GraphQL catalog API whose order flow depends on a payment authorization service (stubbed by WireMock in Docker/local development and by a local HTTP stub in tests).

## What it demonstrates

- Fastify REST and Mercurius GraphQL service
- OpenAPI 3.1 contract covering request and response schemas
- Interactive Scalar API reference for the REST contract served at `/reference` (GraphQL is not part of the OpenAPI spec)
- Hand-written request validation and Faker-generated test data
- Bidirectional OpenAPI contract tests: request/response schema validation of live responses plus route parity, and Spectral linting
- Biome linting and formatting (4-space indentation, as-needed semicolons), with VS Code workspace settings configured to use Biome as the only formatter and import organizer
- Security-negative and idempotency cases: bearer authorization, malformed input, replay, conflict, and rate limits
- Reusable test helpers under `test/helpers/` (order requests, payment stub, app lifecycle, contract validation) and type-only definitions under `test/interfaces/`, imported through the `@helpers/*` and `@interfaces/*` path aliases
- Dockerized WireMock payment stub in Docker Compose; the Vitest suite uses an in-process `node:http` payment stub and does not require Docker or WireMock (both are checked against a shared payment contract, and an env-gated test verifies the WireMock mapping through the API)
- Vitest JUnit and V8 coverage output
- Execution-based HTML/JSON API coverage reports derived from requests recorded during the test run (operation-level: method + route + tested status codes)
- GitHub Actions workflow running typecheck, Biome, Spectral, tests with coverage, and the coverage report on push and pull requests

## Architecture

```mermaid
flowchart LR
  Tests[Vitest suite via app.inject] -->|REST + GraphQL| Catalog[Catalog API]
  Catalog -->|PAYMENT_URL| Payment[Payment stub: WireMock or test node:http mock]
  CI[GitHub Actions] --> Tests
  Tests --> Reports[JUnit / Coverage / API Report]
```

Everything is simulated: bearer tokens are hardcoded demo values, products/orders/rate-limit state are in-memory and reset on restart, and no real payment provider is called.

## Run locally

Requires [pnpm](https://pnpm.io/installation) (via Corepack: `corepack enable`).

```bash
pnpm install
docker compose up -d wiremock   # payment stub on :8080
pnpm dev                        # API + Scalar reference on :3000
```

- Scalar API reference: `http://localhost:3000/reference`
- OpenAPI document: `http://localhost:3000/reference/openapi.json`
- REST health: `http://localhost:3000/health`
- REST products: `http://localhost:3000/v1/products`
- GraphQL: `http://localhost:3000/graphiql`
- WireMock admin: `http://localhost:8080/__admin`

## Run with Docker

Builds both services and serves the Scalar API reference from the containerized API:

```bash
docker compose up -d --build
```

- Scalar API reference: `http://localhost:3000/reference`
- OpenAPI document: `http://localhost:3000/reference/openapi.json`
- REST API: `http://localhost:3000`
- WireMock admin: `http://localhost:8080/__admin`

Stop the stack with `docker compose down`.

## Test

```bash
pnpm run verify        # tsc + Biome + Spectral + tests + API coverage report
pnpm run test:coverage # Vitest with V8 coverage
pnpm run lint          # Biome lint/format check
pnpm run lint:openapi  # Spectral lint of openapi/catalog.yaml
```

To run the WireMock-backed payment integration test against a running stub:

```bash
docker compose up -d wiremock
WIREMOCK_URL=http://localhost:8080 pnpm test
```

Reports are written to:

- `artifacts/test-results.xml` — JUnit results from `pnpm test` / `pnpm run verify`
- `artifacts/route-coverage.json` — raw route hits recorded by the test run
- `artifacts/api-coverage.html` / `artifacts/api-coverage.json` — written by `pnpm run report` (run as part of `verify`; requires a prior test run)
- `coverage/` — V8 coverage, only when `pnpm run test:coverage` is run

## Documentation

More detail lives in [docs/](docs/README.md):

- [Architecture](docs/architecture.md)
- [Testing strategy](docs/testing-strategy.md)
- [API contract testing](docs/contract-testing.md)
- [Local development](docs/local-development.md)

## Example order

With the API and WireMock running:

```bash
curl -X POST http://localhost:3000/v1/orders \
  -H 'Authorization: Bearer customer-token' \
  -H 'Idempotency-Key: demo-order-001' \
  -H 'Content-Type: application/json' \
  -d '{"productId":"prd-100","quantity":2,"customerId":"cust-demo"}'
```

`customer-token` is a simulated bearer token. The response is `201` when the payment stub authorizes the charge and `422` with a `declined` order when it does not. Reuse the same `Idempotency-Key` with a different payload to get `409`.
