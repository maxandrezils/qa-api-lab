# QA API Lab

A senior SDET portfolio project demonstrating contract, integration, and security-negative testing for a REST and GraphQL catalog API backed by a WireMock payment dependency.

## What it demonstrates

- Fastify REST and Mercurius GraphQL microservice
- OpenAPI 3.1 request contract
- Interactive Scalar API reference served at `/reference`
- Hand-written request validation and Faker-generated test data
- Bidirectional OpenAPI contract tests (request and response schemas) plus Spectral linting
- Biome linting and formatting (4-space indentation, as-needed semicolons)
- Authorization, malformed input, replay, conflict, and rate-limit cases
- Dockerized WireMock service virtualization
- Vitest JUnit and coverage output
- Execution-based HTML/JSON API coverage reports derived from recorded test traffic
- GitHub Actions quality gate

## Architecture

```mermaid
flowchart LR
  Tests[Vitest SDET Suite] --> Catalog[Catalog API]
  Catalog -->|HTTP| WireMock[WireMock Payment Mock]
  Tests -->|REST| Catalog
  Tests -->|GraphQL| Catalog
  CI[GitHub Actions] --> Tests
  Tests --> Reports[JUnit / Coverage / API Report]
```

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
pnpm run verify
pnpm run test:coverage
pnpm run lint
pnpm run lint:openapi
```

Reports are written to:

- `artifacts/test-results.xml`
- `artifacts/api-coverage.html`
- `artifacts/api-coverage.json`
- `coverage/`

## Documentation

More detail lives in [docs/](docs/README.md):

- [Architecture](docs/architecture.md)
- [Testing strategy](docs/testing-strategy.md)
- [API contract testing](docs/contract-testing.md)
- [Local development](docs/local-development.md)

## Example order

```bash
curl -X POST http://localhost:3000/v1/orders \
  -H 'Authorization: Bearer customer-token' \
  -H 'Idempotency-Key: demo-order-001' \
  -H 'Content-Type: application/json' \
  -d '{"productId":"prd-100","quantity":2,"customerId":"cust-demo"}'
```
