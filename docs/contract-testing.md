# API contract testing

The REST API is described by `openapi/catalog.yaml` (OpenAPI 3.1). The file is the source of truth for request and response shapes, and the test suite enforces it in both directions.

## What the spec contains

- `paths` with one operation (`operationId`) per REST endpoint.
- `components.responses` for reusable error responses (`BadRequest`, `Unauthorized`, `NotFound`, `Conflict`, `RateLimited`).
- `components.schemas` for:
    - requests: `CreateOrder`
    - responses: `Health`, `Product`, `ProductList`, `ProductEnvelope`, `Order`, `OrderEnvelope`, `Error`, `ErrorDetail`, `RateLimitedError`

Every documented response has an `application/json` schema. Validation in tests uses Ajv's draft 2020-12 implementation (`ajv/dist/2020.js`) to match OpenAPI 3.1.

## Contract helper (`test/helpers/openapi.ts`)

| Function                      | Purpose                                                                                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loadOpenApi()`               | Parses `openapi/catalog.yaml` with the `yaml` package.                                                                                                                                        |
| `listOperations(spec)`        | Lists every `method` + `path` + `operationId` under `paths`.                                                                                                                                  |
| `createOpenApiContract(spec)` | Returns `validateRequest(operationId, body)` and `validateResponse({ method, url, statusCode, body, contentType })`. Local `$ref`s are resolved and schemas are compiled and cached with Ajv. |
| `registeredRoutes(app)`       | Parses `app.printRoutes({ commonPrefix: false })` into `{ method, url }` pairs.                                                                                                               |
| `openApiPath(url)`            | Converts Fastify `:id` syntax to OpenAPI `{id}` syntax.                                                                                                                                       |
| `injectAndValidate(...)`      | Injects a request into the app, asserts the expected status code, validates the response against the contract, and returns the response.                                                      |

Types for the helper (`OpenApiDocument`, `ContractRequest`, `OpenApiContract`, `ResponseValidationInput`, `ResponseValidationResult`, and others) live in `test/interfaces/openapi.ts` and are imported via `@interfaces/openapi.js`.

`validateResponse`:

- matches the concrete URL to the templated spec path (ignoring the query string),
- fails loudly if the status code is undocumented for that operation,
- fails if a response has content but no schema for the response media type,
- returns Ajv errors formatted as `path message`.

## What the tests assert

1. **Spec → implementation**: every documented operation can be found via `app.findRoute`.
2. **Implementation → spec**: every registered REST route (excluding `HEAD`, GraphQL internals, `/graphql`, `/graphiql`, and the Scalar docs routes under `/reference`) is documented in the spec.
3. **Requests**: Faker-generated `CreateOrder` payloads pass validation; invalid payloads fail.
4. **Responses**: live responses for documented success and error statuses are validated against their schemas via `injectAndValidate`.
5. **Rate limits**: a limited client receives `429 RATE_LIMITED` (validated against the spec) while a different client still gets `200`.
6. **Validator behaviour**: an invalid health payload and an undocumented `500` are rejected by the helper, so the checks cannot pass vacuously.
7. **Published document**: `/reference` serves the Scalar UI and `/reference/openapi.json` serves the parsed spec (`openapi: 3.1.0`, `createOrder` present).

## Adding or changing an endpoint

1. Update `openapi/catalog.yaml` with the path, operation, parameters, request body, and every response status including `content` schemas.
2. Implement or adjust the route in `src/app.ts`.
3. Add request/response cases to `test/app.test.ts` so the new status codes are exercised.
4. Run `pnpm run verify` (includes Spectral lint). For a single failing test, use `pnpm exec vitest run test/app.test.ts -t "<name>"`.
5. If the endpoint is REST and placed under `/v1/`, consider the rate-limit `429` response in the spec and tests.
6. Run the tests so the new route is recorded in `artifacts/route-coverage.json`; `pnpm run report` then marks it covered. There is no hardcoded operation list to update.

## Spectral linting

- Config: `.spectral.yaml` extends `spectral:oas`.
- Added error rules: `operation-description`, `operation-operationId`, `oas3-valid-schema-example`.
- Disabled: `info-contact`, `info-description`.
- Run with `pnpm run lint:openapi` (part of `pnpm run verify` and CI).

## Scope and limitations

- Only local `$ref` pointers (`#/...`) are supported by the test helper.
- Only JSON media types are validated; example values are not validated automatically beyond Spectral's schema-example rule.
- GraphQL is not described in the OpenAPI spec and is excluded from the route parity check. The Scalar API reference routes under `/reference` are also excluded because they serve the documentation UI rather than the catalog API.
- The helper validates responses in tests, not in production runtime; the running service does not enforce its OpenAPI response schemas.
- Scalar renders `openapi/catalog.yaml` for humans; tests still use the same file directly as the executable contract.
