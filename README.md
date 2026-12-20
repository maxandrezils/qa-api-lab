# QA API Lab

A senior SDET portfolio project demonstrating contract, integration, and security-negative testing for a REST and GraphQL catalog API backed by a WireMock payment dependency.

## What it demonstrates

- Fastify REST and Mercurius GraphQL microservice
- OpenAPI 3.1 request contract
- AJV schema validation and Faker-generated test data
- Authorization, malformed input, replay, conflict, and rate-limit cases
- Dockerized WireMock service virtualization
- Vitest JUnit and coverage output
- Generated HTML/JSON API coverage reports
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

```bash
npm install
docker compose up -d
npm run dev
```

- REST health: `http://localhost:3000/health`
- REST products: `http://localhost:3000/v1/products`
- GraphQL: `http://localhost:3000/graphiql`
- WireMock admin: `http://localhost:8080/__admin`

## Test

```bash
pnpm run verify
pnpm run test:coverage
```

Reports are written to:

- `artifacts/test-results.xml`
- `artifacts/api-coverage.html`
- `artifacts/api-coverage.json`
- `coverage/`

## Example order

```bash
curl -X POST http://localhost:3000/v1/orders \
  -H 'Authorization: Bearer customer-token' \
  -H 'Idempotency-Key: demo-order-001' \
  -H 'Content-Type: application/json' \
  -d '{"productId":"prd-100","quantity":2,"customerId":"cust-demo"}'
```
