import { readFile } from "node:fs/promises"
import { faker } from "@faker-js/faker"
import {
    createOpenApiContract,
    injectAndValidate,
    listOperations,
    loadOpenApi,
    openApiPath,
    registeredRoutes,
} from "@helpers/openapi.js"
import { orderPayload, orderRequest, postOrder } from "@helpers/order-requests.js"
import {
    PAYMENT_AUTHORIZE_PATH,
    validateAuthorizeRequest,
    validateAuthorizeResponse,
} from "@helpers/payment-contract.js"
import { startPaymentStub } from "@helpers/payment-stub.js"
import {
    recordRouteCoverage,
    resetRouteCoverage,
    writeRouteCoverage,
} from "@helpers/route-coverage.js"
import { withApp } from "@helpers/with-app.js"
import type { OpenApiContract, OpenApiDocument } from "@interfaces/openapi.ts"
import type { OrderPayload, PostOrderOptions } from "@interfaces/order-requests.ts"
import type { PaymentStub } from "@interfaces/payment-stub.ts"
import type { FastifyInstance } from "fastify"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type BuildAppOptions, buildApp } from "../src/app.js"

let app: FastifyInstance
let paymentStub: PaymentStub
let spec: OpenApiDocument
let contract: OpenApiContract

beforeAll(async () => {
    resetRouteCoverage()
    paymentStub = await startPaymentStub()

    const options: BuildAppOptions = {
        paymentUrl: paymentStub.url,
        rateLimitMax: 100,
        onResponse: recordRouteCoverage,
    }
    app = await buildApp(options)
    await app.ready()
})

afterAll(async () => {
    await app.close()
    await paymentStub.close()
    await writeRouteCoverage()
})

describe("Catalog REST API", () => {
    it("returns healthy service metadata", async () => {
        const response = await app.inject({ method: "GET", url: "/health" })
        expect(response.statusCode).toBe(200)
        expect(response.json()).toEqual({ status: "ok", service: "catalog" })
    })

    it("lists and filters products", async () => {
        const all = await app.inject({ method: "GET", url: "/v1/products" })
        const filtered = await app.inject({ method: "GET", url: "/v1/products?category=camping" })

        expect(all.statusCode).toBe(200)
        expect(all.json().data).toHaveLength(3)
        expect(filtered.statusCode).toBe(200)
        expect(filtered.json().data).toEqual([
            expect.objectContaining({ id: "prd-200", category: "camping" }),
        ])
    })

    it("returns a product or a stable not-found response", async () => {
        const found = await app.inject({ method: "GET", url: "/v1/products/prd-100" })
        const missing = await app.inject({ method: "GET", url: "/v1/products/missing" })

        expect(found.statusCode).toBe(200)
        expect(found.json().data.id).toBe("prd-100")
        expect(missing.statusCode).toBe(404)
        expect(missing.json().error).toBe("NOT_FOUND")
    })

    it("rejects malformed and unauthorized orders", async () => {
        const malformed = await postOrder(
            app,
            orderPayload({ quantity: 0, customerId: "not-a-customer" }),
            { idempotencyKey: "malformed" },
        )
        const unauthorized = await postOrder(app, orderPayload(), {
            idempotencyKey: "unauthorized",
            headers: {},
        })

        expect(malformed.statusCode).toBe(400)
        expect(malformed.json().error).toBe("VALIDATION_ERROR")
        expect(unauthorized.statusCode).toBe(401)
    })

    it("requires and protects idempotency keys", async () => {
        const missingKey = await postOrder(app, orderPayload())
        const conflict = await postOrder(app, orderPayload(), { idempotencyKey: "replay-conflict" })
        const conflictAgain = await postOrder(app, orderPayload({ productId: "prd-200" }), {
            idempotencyKey: "replay-conflict",
        })

        expect(missingKey.statusCode).toBe(400)
        expect(conflict.statusCode).toBe(201)
        expect(conflictAgain.statusCode).toBe(409)
    })

    it("returns the original replayed response for the same idempotency key", async () => {
        const payload = orderPayload({
            productId: "prd-300",
            quantity: 2,
            customerId: "cust-replay",
        })
        const first = await postOrder(app, payload, { idempotencyKey: "same-replay" })
        const replay = await postOrder(app, payload, { idempotencyKey: "same-replay" })

        expect(first.statusCode).toBe(201)
        expect(replay.statusCode).toBe(201)
        expect(replay.json()).toEqual(first.json())
    })

    it("replays a declined order with the original 422 status", async () => {
        const payload = orderPayload({
            productId: "prd-200",
            customerId: "cust-decline-replay",
        })
        const first = await postOrder(app, payload, { idempotencyKey: "declined-replay" })
        const replay = await postOrder(app, payload, { idempotencyKey: "declined-replay" })

        expect(first.statusCode).toBe(422)
        expect(first.json().data.status).toBe("declined")
        expect(replay.statusCode).toBe(422)
        expect(replay.json()).toEqual(first.json())
    })
})

describe("Catalog GraphQL API", () => {
    it("queries products through GraphQL", async () => {
        const response = await app.inject({
            method: "POST",
            url: "/graphql",
            payload: {
                query: `query {
          products(category: "camping") {
            id
            name
            price
          }
        }`,
            },
        })

        expect(response.statusCode).toBe(200)
        expect(response.json().errors).toBeUndefined()
        expect(response.json().data.products).toEqual([
            expect.objectContaining({ id: "prd-200", name: "Ultralight Tent" }),
        ])
    })
})

describe("API reference", () => {
    it("serves the Scalar API reference and the OpenAPI document", async () => {
        const reference = await app.inject({ method: "GET", url: "/reference/" })
        expect(reference.statusCode).toBe(200)
        expect(reference.headers["content-type"]).toContain("text/html")
        expect(reference.body).toContain("Scalar")

        const specResponse = await app.inject({ method: "GET", url: "/reference/openapi.json" })
        expect(specResponse.statusCode).toBe(200)
        const servedSpec = specResponse.json()
        expect(servedSpec.openapi).toBe("3.1.0")
        expect(servedSpec.paths["/v1/orders"].post.operationId).toBe("createOrder")
    })
})

describe("Payment stub contract", () => {
    it("keeps the WireMock mapping aligned with the payment contract", async () => {
        const mapping = JSON.parse(
            await readFile("wiremock/mappings/payment-authorize.json", "utf8"),
        )
        expect(mapping.request.method).toBe("POST")
        expect(mapping.request.url).toBe(PAYMENT_AUTHORIZE_PATH)
        expect(mapping.request.headers["Content-Type"].matches).toMatch(/^application\/json/)
        expect(mapping.response.status).toBe(200)
        expect(mapping.response.headers["Content-Type"]).toContain("application/json")
        expect(validateAuthorizeResponse(mapping.response.jsonBody)).toEqual([])
    })

    it("sends valid authorize requests and returns valid responses from the local stub", async () => {
        paymentStub.reset()
        const authorizedOrder = await postOrder(
            app,
            orderPayload({ customerId: "cust-contract" }),
            { idempotencyKey: "payment-contract-authorized" },
        )
        const declinedOrder = await postOrder(
            app,
            orderPayload({ customerId: "cust-decline-contract" }),
            { idempotencyKey: "payment-contract-declined" },
        )

        expect(authorizedOrder.statusCode).toBe(201)
        expect(declinedOrder.statusCode).toBe(422)
        expect(paymentStub.requests).toHaveLength(2)
        for (const request of paymentStub.requests) {
            expect(validateAuthorizeRequest(request)).toEqual([])
        }

        const authorized = await paymentStub.postAuthorize({
            amount: 129.95,
            customerId: "cust-contract",
        })
        const declined = await paymentStub.postAuthorize({
            amount: 129.95,
            customerId: "cust-decline-contract",
        })
        const malformed = await paymentStub.postAuthorize({ amount: -1 })

        expect(authorized.status).toBe(200)
        expect(validateAuthorizeResponse(await authorized.json())).toEqual([])
        expect(declined.status).toBe(200)
        const declinedBody = await declined.json()
        expect(declinedBody.authorized).toBe(false)
        expect(validateAuthorizeResponse(declinedBody)).toEqual([])
        expect(malformed.status).toBe(400)
    })
})

const wiremockBaseUrl = process.env.WIREMOCK_URL ?? ""

describe.skipIf(!wiremockBaseUrl)("WireMock payment stub integration", () => {
    it("authorizes an order through the WireMock mapping", async () => {
        await withApp(
            { paymentUrl: `${wiremockBaseUrl}${PAYMENT_AUTHORIZE_PATH}`, rateLimitMax: 100 },
            async (wiremockApp) => {
                const response = await postOrder(
                    wiremockApp,
                    orderPayload({ customerId: "cust-wiremock" }),
                    { idempotencyKey: `wiremock-${faker.string.uuid()}` },
                )

                expect(response.statusCode).toBe(201)
                expect(response.json().data.status).toBe("authorized")
            },
        )
    })
})

describe("OpenAPI contract", () => {
    beforeAll(async () => {
        spec = await loadOpenApi()
        contract = createOpenApiContract(spec)
    })

    it("implements every documented operation and documents every REST route", () => {
        const documented = listOperations(spec).map((operation) => ({
            method: operation.method,
            path: openApiPath(operation.path),
        }))

        for (const operation of documented) {
            const concreteUrl = operation.path.replace(/\{[^}]+\}/g, "prd-100")
            const found = app.findRoute({ method: operation.method as "GET", url: concreteUrl })
            expect(
                found,
                `${operation.method} ${operation.path} is missing from Fastify`,
            ).toBeTruthy()
        }

        const ignoredPrefixes = ["/graphql", "/graphiql", "/reference"]
        const registered = registeredRoutes(app)
            .filter((route) => route.method !== "head" && route.method !== "query")
            .filter(
                (route) =>
                    !ignoredPrefixes.some(
                        (prefix) => route.url === prefix || route.url.startsWith(`${prefix}/`),
                    ),
            )
            .map((route) => ({ method: route.method.toUpperCase(), path: openApiPath(route.url) }))

        const documentedKeys = new Set(documented.map((item) => `${item.method} ${item.path}`))
        const undocumented = registered.filter(
            (item) => !documentedKeys.has(`${item.method} ${item.path}`),
        )
        expect(undocumented, "Fastify routes missing from openapi/catalog.yaml").toEqual([])

        const registeredKeys = new Set(registered.map((item) => `${item.method} ${item.path}`))
        const unimplemented = documented.filter(
            (item) => !registeredKeys.has(`${item.method} ${item.path}`),
        )
        expect(unimplemented, "OpenAPI operations with no Fastify route").toEqual([])
    })

    it("validates faker-generated order payloads against the request schema", () => {
        const payload = {
            productId: faker.helpers.arrayElement(["prd-100", "prd-200", "prd-300"]),
            quantity: faker.number.int({ min: 1, max: 10 }),
            customerId: `cust-${faker.string.alphanumeric({ length: 8 })}`,
        }

        expect(contract.validateRequest("createOrder", payload)).toEqual([])
        expect(contract.validateRequest("createOrder", { ...payload, quantity: 11 })).not.toEqual(
            [],
        )
        expect(contract.validateRequest("createOrder", { ...payload, extra: true })).not.toEqual([])
    })

    it("validates live REST responses against the documented response contracts", async () => {
        const orderCase = (
            payload: OrderPayload,
            options: PostOrderOptions,
            expectedStatus: number,
        ) => ({ ...orderRequest(payload, options), expectedStatus })

        const cases: Array<{
            method: "GET" | "POST"
            url: string
            headers?: Record<string, string>
            payload?: OrderPayload
            expectedStatus: number
        }> = [
            { method: "GET", url: "/health", expectedStatus: 200 },
            { method: "GET", url: "/v1/products", expectedStatus: 200 },
            { method: "GET", url: "/v1/products?category=camping", expectedStatus: 200 },
            { method: "GET", url: "/v1/products/prd-100", expectedStatus: 200 },
            { method: "GET", url: "/v1/products/missing", expectedStatus: 404 },
            orderCase(
                orderPayload({ customerId: "cust-contract" }),
                { idempotencyKey: "contract-no-auth", headers: {} },
                401,
            ),
            orderCase(orderPayload({ customerId: "cust-contract" }), {}, 400),
            orderCase(
                orderPayload({ quantity: 0, customerId: "not-a-customer" }),
                { idempotencyKey: "contract-malformed" },
                400,
            ),
            orderCase(
                orderPayload({ productId: "prd-999", customerId: "cust-contract" }),
                { idempotencyKey: "contract-missing-product" },
                404,
            ),
            orderCase(
                orderPayload({ customerId: "cust-decline-1" }),
                { idempotencyKey: "contract-declined" },
                422,
            ),
            orderCase(
                orderPayload({ customerId: "cust-decline-1" }),
                { idempotencyKey: "contract-declined" },
                422,
            ),
            orderCase(
                orderPayload({ quantity: 2, customerId: "cust-contract" }),
                { idempotencyKey: "contract-created" },
                201,
            ),
            orderCase(
                orderPayload({ quantity: 2, customerId: "cust-contract" }),
                { idempotencyKey: "contract-created" },
                201,
            ),
            orderCase(
                orderPayload({ productId: "prd-200", customerId: "cust-contract" }),
                { idempotencyKey: "contract-created" },
                409,
            ),
        ]

        for (const testCase of cases) {
            const { expectedStatus, ...request } = testCase
            await injectAndValidate(app, contract, request, expectedStatus)
        }
    })

    it("enforces and documents rate-limit responses per client", async () => {
        await withApp({ paymentUrl: paymentStub.url, rateLimitMax: 1 }, async (limitedApp) => {
            const headers = { "x-forwarded-for": "198.51.100.9" }
            await limitedApp.inject({ method: "GET", url: "/v1/products", headers })

            const blocked = await injectAndValidate(
                limitedApp,
                contract,
                { method: "GET", url: "/v1/products", headers },
                429,
            )
            expect(blocked.json().error).toBe("RATE_LIMITED")

            const otherClient = await limitedApp.inject({
                method: "GET",
                url: "/v1/products",
                headers: { "x-forwarded-for": "198.51.100.10" },
            })
            expect(otherClient.statusCode).toBe(200)
        })
    })

    it("flags responses that drift from the contract", async () => {
        const health = await app.inject({ method: "GET", url: "/health" })
        const broken = { ...health.json(), status: "degraded" }
        const validation = contract.validateResponse({
            method: "GET",
            url: "/health",
            statusCode: 200,
            body: broken,
        })

        expect(validation.valid).toBe(false)
        expect(validation.errors.join(" ")).toContain("status")

        expect(() =>
            contract.validateResponse({
                method: "GET",
                url: "/health",
                statusCode: 500,
                body: { error: "INTERNAL_ERROR", message: "boom" },
            }),
        ).toThrow(/Undocumented status 500/)
    })
})
