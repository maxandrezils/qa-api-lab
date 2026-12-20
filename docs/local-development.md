# Local development

## Prerequisites

- Node.js 24
- pnpm 12 (`corepack enable` is enough; CI and the Dockerfile pin `pnpm@12.30.1`)
- Docker with Compose, for the WireMock payment stub and the containerized API

## First run

```bash
pnpm install
docker compose up -d wiremock   # payment stub only; pnpm dev runs the API on :3000
pnpm dev
```

- Scalar API reference: `http://localhost:3000/reference`
- OpenAPI document: `http://localhost:3000/reference/openapi.json` (also `/reference/openapi.yaml`)
- API: `http://localhost:3000`
- Health: `http://localhost:3000/health`
- Products: `http://localhost:3000/v1/products`
- GraphiQL: `http://localhost:3000/graphiql`
- WireMock admin: `http://localhost:8080/__admin`

`pnpm dev` watches `src/` and restarts the server through `tsx`. The payment dependency defaults to `http://localhost:8080/payments/authorize`; override it with `PAYMENT_URL`. `PORT` defaults to `3000`; `RATE_LIMIT_MAX` defaults to `30`.

## Docker Compose

`docker-compose.yml` defines two services:

- `wiremock` — `wiremock/wiremock:3.13.1`, mounts `./wiremock` and runs with response templating enabled.
- `catalog-api` — built from `Dockerfile`, exposes port `3000`, points `PAYMENT_URL` at `http://wiremock:8080/payments/authorize`, and serves the Scalar API reference from the same port.

Start the full stack (API, WireMock, and Scalar docs):

```bash
docker compose up -d --build
```

Then open `http://localhost:3000/reference`. The app reads `openapi/catalog.yaml` at startup, which the Dockerfile copies into the image with `COPY . .`, so the reference always shows the same contract that is linted and tested. Scalar also exposes `/reference/openapi.json` and `/reference/openapi.yaml`.

The Dockerfile uses Node 24 Alpine, activates pnpm 12.30.1 through Corepack, installs dependencies with `pnpm install --frozen-lockfile`, and starts the app with `pnpm start`. Because the app runs through `tsx`, dev dependencies are present in the image.

Stop services with `docker compose down`. Rebuild the API after dependency, contract, or Dockerfile changes with `docker compose up -d --build catalog-api`. To run only the payment stub while developing the API locally, use `docker compose up -d wiremock` (the `catalog-api` container also binds port `3000`, so it would conflict with `pnpm dev`).

## Commands

```bash
pnpm dev                  # tsx watch src/server.ts
pnpm start                # tsx src/server.ts
pnpm run check            # tsc --noEmit (type-checks TS and JS)
pnpm run lint             # Biome lint + format check
pnpm run lint:fix         # Biome lint + format check with safe fixes
pnpm run format           # Biome formatter only
pnpm run lint:openapi     # Spectral lint of openapi/catalog.yaml
pnpm test                 # Vitest with JUnit output
pnpm run test:coverage    # Vitest with V8 coverage
pnpm run report           # artifacts/api-coverage.{json,html} (run tests first)
pnpm run verify           # check + lint + lint:openapi + test + report
```

`pnpm run report` derives coverage from `artifacts/route-coverage.json`, which the test run writes. Without a prior test run it exits with an error explaining how to generate the data.

## Path aliases and editor setup

- `tsconfig.json` defines `@helpers/*` → `test/helpers/*` and `@interfaces/*` → `test/interfaces/*`. `vitest.config.ts` mirrors both aliases at runtime for the test runner. Shared types live in `test/interfaces/`; test helpers live in `test/helpers/`.
- `tsconfig.json` enables `allowJs` and `checkJs`, so `pnpm run check` type-checks JavaScript files with the same strict settings as TypeScript.
- `.vscode/settings.json` makes Biome the default formatter for TS/JS/JSON and runs Biome fixes/import organization on save. VS Code's built-in TypeScript/JavaScript formatter and organize-imports actions are disabled, so editor saves follow `biome.json` (4-space indentation, as-needed semicolons, Biome import order) instead of re-adding semicolons or reordering imports differently. Install the recommended `biomejs.biome` extension (listed in `.vscode/extensions.json`) for these settings to take effect.

To run the WireMock-backed payment integration test against a running stub:

```bash
docker compose up -d wiremock
WIREMOCK_URL=http://localhost:8080 pnpm test
```

## Example order

```bash
curl -X POST http://localhost:3000/v1/orders \
  -H 'Authorization: Bearer customer-token' \
  -H 'Idempotency-Key: demo-order-001' \
  -H 'Content-Type: application/json' \
  -d '{"productId":"prd-100","quantity":2,"customerId":"cust-demo"}'
```

Use a new `Idempotency-Key` for a different payload, otherwise the API returns `409 IDEMPOTENCY_CONFLICT`. Reusing a key with the same payload replays the first response.

## Troubleshooting

- **`pnpm install` complains about ignored build scripts** — pnpm blocks dependency build scripts unless they are approved in `pnpm-workspace.yaml` (`allowBuilds`). `esbuild` is approved; `@scarf/scarf` is explicitly denied.
- **Orders return `422` locally** — make sure WireMock is running (`docker compose up -d wiremock`) so `PAYMENT_URL` resolves.
- **API reference is blank or fails to load** — confirm `openapi/catalog.yaml` is present in the working directory (or baked into the image) and that the browser can reach the Scalar assets used by the reference page.
- **Docker image fails to build** — confirm `pnpm-lock.yaml` and `pnpm-workspace.yaml` are present alongside `package.json`; the Dockerfile copies all three before installing. Docker is not required for tests, which start their own payment stub.
- **Rate limits while testing by hand** — `RATE_LIMIT_MAX` counts requests per client per minute for `/v1/*`; restart the server or raise the limit.
