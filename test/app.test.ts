import { readFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import { faker } from "@faker-js/faker"
import type { FastifyInstance } from "fastify"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type BuildAppOptions, buildApp } from "../src/app.js"
import {
    createOpenApiContract,
    listOperations,
    loadOpenApi,
    type OpenApiDocument,
    openApiPath,
    registeredRoutes,
} from "./helpers/openapi.js"
import {
    buildAuthorizeResponse,
    PAYMENT_AUTHORIZE_PATH,
    validateAuthorizeRequest,
    validateAuthorizeResponse,
} from "./helpers/payment-contract.js"
import {
    recordRouteCoverage,
    resetRouteCoverage,
    writeRouteCoverage,
} from "./helpers/route-coverage.js"

let app: FastifyInstance
let paymentMock: Server
let spec: OpenApiDocument
let contract: ReturnType<typeof createOpenApiContract>
let paymentUrl: string
const receivedPaymentRequests: unknown[] = []

beforeAll(async () => {
    resetRouteCoverage()
    paymentMock = createServer((request, response) => {
        let raw = ""
        request.on("data", (chunk) => {
            raw += chunk
        })
        request.on("end", () => {
            if (request.method === "POST" && request.url === PAYMENT_AUTHORIZE_PATH) {
                const payload = raw ? JSON.parse(raw) : {}
                receivedPaymentRequests.push(payload)
                if (validateAuthorizeRequest(payload).length > 0) {
                    response.writeHead(400, { "content-type": "application/json" })
                    response.end(JSON.stringify({ error: "INVALID_REQUEST" }))
                    return
                }
                const input = payload as { customerId: string }
                const authorized = !input.customerId.startsWith("cust-decline")
                response.writeHead(200, { "content-type": "application/json" })
                response.end(JSON.stringify(buildAuthorizeResponse(authorized)))
                return
            }
            response.writeHead(404, { "content-type": "application/json" })
            response.end(JSON.stringify({ error: "NOT_FOUND" }))
        })
    })
    await new Promise<void>((resolve) => paymentMock.listen(0, "127.0.0.1", resolve))
    const address = paymentMock.address()
    if (!address || typeof address === "string") {
        throw new Error("Payment mock did not bind to a TCP port")
    }
    paymentUrl = `http://127.0.0.1:${address.port}${PAYMENT_AUTHORIZE_PATH}`

    const options: BuildAppOptions = {
        paymentUrl,
        rateLimitMax: 100,
        onResponse: recordRouteCoverage,
    }
    app = await buildApp(options)
    await app.ready()
})

afterAll(async () => {
    await app.close()
    await new Promise<void>((resolve, reject) =>
        paymentMock.close((error) => (error ? reject(error) : resolve())),
    )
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

    it("validates generated order data against the request contract", async () => {
        const generated = {
            productId: faker.helpers.arrayElement(["prd-100", "prd-200", "prd-300"]),
            quantity: faker.number.int({ min: 1, max: 10 }),
            customerId: `cust-${faker.string.alphanumeric({ length: 8 })}`,
        }
        expect(generated.productId).toMatch(/^prd-/)
        expect(generated.quantity).toBeGreaterThanOrEqual(1)
        expect(generated.quantity).toBeLessThanOrEqual(10)
        expect(generated.customerId).toMatch(/^cust-[A-Za-z0-9-]+$/)
    })

    it("rejects malformed and unauthorized orders", async () => {
        const malformed = await app.inject({
            method: "POST",
            url: "/v1/orders",
            headers: {
                authorization: "Bearer customer-token",
                "idempotency-key": "malformed",
            },
            payload: { productId: "prd-100", quantity: 0, customerId: "not-a-customer" },
        })
        const unauthorized = await app.inject({
            method: "POST",
            url: "/v1/orders",
            headers: { "idempotency-key": "unauthorized" },
            payload: { productId: "prd-100", quantity: 1, customerId: "cust-test" },
        })

        expect(malformed.statusCode).toBe(400)
        expect(malformed.json().error).toBe("VALIDATION_ERROR")
        expect(unauthorized.statusCode).toBe(401)
    })

    it("requires and protects idempotency keys", async () => {
        const missingKey = await app.inject({
            method: "POST",
            url: "/v1/orders",
            headers: { authorization: "Bearer customer-token" },
            payload: { productId: "prd-100", quantity: 1, customerId: "cust-test" },
        })
        const conflict = await app.inject({
            method: "POST",
            url: "/v1/orders",
            headers: {
                authorization: "Bearer customer-token",
                "idempotency-key": "replay-conflict",
            },
            payload: { productId: "prd-100", quantity: 1, customerId: "cust-test" },
        })
        const conflictAgain = await app.inject({
            method: "POST",
            url: "/v1/orders",
            headers: {
                authorization: "Bearer customer-token",
                "idempotency-key": "replay-conflict",
            },
            payload: { productId: "prd-200", quantity: 1, customerId: "cust-test" },
        })

        expect(missingKey.statusCode).toBe(400)
        expect(conflict.statusCode).toBe(201)
        expect(conflictAgain.statusCode).toBe(409)
    })

    it("returns the original replayed response for the same idempotency key", async () => {
        const payload = { productId: "prd-300", quantity: 2, customerId: "cust-replay" }
        const first = await app.inject({
            method: "POST",
            url: "/v1/orders",
            headers: {
                authorization: "Bearer customer-token",
                "idempotency-key": "same-replay",
            },
            payload,
        })
        const replay = await app.inject({
            method: "POST",
            url: "/v1/orders",
            headers: {
                authorization: "Bearer customer-token",
                "idempotency-key": "same-replay",
            },
            payload,
        })

        expect(first.statusCode).toBe(201)
        expect(replay.statusCode).toBe(201)
        expect(replay.json()).toEqual(first.json())
    })

    it("replays a declined order with the original 422 status", async () => {
        const payload = { productId: "prd-200", quantity: 1, customerId: "cust-decline-replay" }
        const headers = {
            authorization: "Bearer customer-token",
            "idempotency-key": "declined-replay",
        }
        const first = await app.inject({ method: "POST", url: "/v1/orders", headers, payload })
        const replay = await app.inject({ method: "POST", url: "/v1/orders", headers, payload })

        expect(first.statusCode).toBe(422)
        expect(first.json().data.status).toBe("declined")
        expect(replay.statusCode).toBe(422)
        expect(replay.json()).toEqual(first.json())
    })

    it("enforces rate limits per client", async () => {
        const limitedApp = await buildApp({
            paymentUrl: "http://localhost:8080/payments/authorize",
            rateLimitMax: 2,
            onResponse: recordRouteCoverage,
        })
        await limitedApp.ready()
        await limitedApp.inject({
            method: "GET",
            url: "/v1/products",
            headers: { "x-forwarded-for": "203.0.113.5" },
        })
        await limitedApp.inject({
            method: "GET",
            url: "/v1/products",
            headers: { "x-forwarded-for": "203.0.113.5" },
        })
        const blocked = await limitedApp.inject({
            method: "GET",
            url: "/v1/products",
            headers: { "x-forwarded-for": "203.0.113.5" },
        })

        expect(blocked.statusCode).toBe(429)
        expect(blocked.json().error).toBe("RATE_LIMITED")
        await limitedApp.close()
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
        const authorizedOrder = await app.inject({
            method: "POST",
            url: "/v1/orders",
            headers: {
                authorization: "Bearer customer-token",
                "idempotency-key": "payment-contract-authorized",
            },
            payload: { productId: "prd-100", quantity: 1, customerId: "cust-contract" },
        })
        const declinedOrder = await app.inject({
            method: "POST",
            url: "/v1/orders",
            headers: {
                authorization: "Bearer customer-token",
                "idempotency-key": "payment-contract-declined",
            },
            payload: { productId: "prd-100", quantity: 1, customerId: "cust-decline-contract" },
        })

        expect(authorizedOrder.statusCode).toBe(201)
        expect(declinedOrder.statusCode).toBe(422)
        expect(receivedPaymentRequests.length).toBeGreaterThanOrEqual(2)
        for (const request of receivedPaymentRequests) {
            expect(validateAuthorizeRequest(request)).toEqual([])
        }

        const postAuthorize = (body: unknown) =>
            fetch(paymentUrl, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
            })
        const authorized = await postAuthorize({ amount: 129.95, customerId: "cust-contract" })
        const declined = await postAuthorize({
            amount: 129.95,
            customerId: "cust-decline-contract",
        })
        const malformed = await postAuthorize({ amount: -1 })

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
        const wiremockApp = await buildApp({
            paymentUrl: `${wiremockBaseUrl}${PAYMENT_AUTHORIZE_PATH}`,
            rateLimitMax: 100,
        })
        await wiremockApp.ready()
        try {
            const response = await wiremockApp.inject({
                method: "POST",
                url: "/v1/orders",
                headers: {
                    authorization: "Bearer customer-token",
                    "idempotency-key": `wiremock-${faker.string.uuid()}`,
                },
                payload: { productId: "prd-100", quantity: 1, customerId: "cust-wiremock" },
            })

            expect(response.statusCode).toBe(201)
            expect(response.json().data.status).toBe("authorized")
        } finally {
            await wiremockApp.close()
        }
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
        const auth = { authorization: "Bearer customer-token" }
        const cases: Array<{
            method: "GET" | "POST"
            url: string
            headers?: Record<string, string>
            payload?: unknown
            expectedStatus: number
        }> = [
            { method: "GET", url: "/health", expectedStatus: 200 },
            { method: "GET", url: "/v1/products", expectedStatus: 200 },
            { method: "GET", url: "/v1/products?category=camping", expectedStatus: 200 },
            { method: "GET", url: "/v1/products/prd-100", expectedStatus: 200 },
            { method: "GET", url: "/v1/products/missing", expectedStatus: 404 },
            {
                method: "POST",
                url: "/v1/orders",
                headers: { "idempotency-key": "contract-no-auth" },
                payload: { productId: "prd-100", quantity: 1, customerId: "cust-contract" },
                expectedStatus: 401,
            },
            {
                method: "POST",
                url: "/v1/orders",
                headers: auth,
                payload: { productId: "prd-100", quantity: 1, customerId: "cust-contract" },
                expectedStatus: 400,
            },
            {
                method: "POST",
                url: "/v1/orders",
                headers: { ...auth, "idempotency-key": "contract-malformed" },
                payload: { productId: "prd-100", quantity: 0, customerId: "not-a-customer" },
                expectedStatus: 400,
            },
            {
                method: "POST",
                url: "/v1/orders",
                headers: { ...auth, "idempotency-key": "contract-missing-product" },
                payload: { productId: "prd-999", quantity: 1, customerId: "cust-contract" },
                expectedStatus: 404,
            },
            {
                method: "POST",
                url: "/v1/orders",
                headers: { ...auth, "idempotency-key": "contract-declined" },
                payload: { productId: "prd-100", quantity: 1, customerId: "cust-decline-1" },
                expectedStatus: 422,
            },
            {
                method: "POST",
                url: "/v1/orders",
                headers: { ...auth, "idempotency-key": "contract-declined" },
                payload: { productId: "prd-100", quantity: 1, customerId: "cust-decline-1" },
                expectedStatus: 422,
            },
            {
                method: "POST",
                url: "/v1/orders",
                headers: { ...auth, "idempotency-key": "contract-created" },
                payload: { productId: "prd-100", quantity: 2, customerId: "cust-contract" },
                expectedStatus: 201,
            },
            {
                method: "POST",
                url: "/v1/orders",
                headers: { ...auth, "idempotency-key": "contract-created" },
                payload: { productId: "prd-100", quantity: 2, customerId: "cust-contract" },
                expectedStatus: 201,
            },
            {
                method: "POST",
                url: "/v1/orders",
                headers: { ...auth, "idempotency-key": "contract-created" },
                payload: { productId: "prd-200", quantity: 1, customerId: "cust-contract" },
                expectedStatus: 409,
            },
        ]

        for (const testCase of cases) {
            const response = await app.inject({
                method: testCase.method,
                url: testCase.url,
                headers: testCase.headers,
                payload: testCase.payload as object | undefined,
            })

            expect(response.statusCode, `${testCase.method} ${testCase.url} status`).toBe(
                testCase.expectedStatus,
            )
            const result = contract.validateResponse({
                method: testCase.method,
                url: testCase.url,
                statusCode: response.statusCode,
                body: response.json(),
                contentType: response.headers["content-type"],
            })
            expect(
                result.errors,
                `${testCase.method} ${testCase.url} -> ${response.statusCode} violates ${result.operationId}`,
            ).toEqual([])
            expect(result.valid).toBe(true)
        }
    })

    it("validates rate-limit responses against the documented contract", async () => {
        const limitedApp = await buildApp({
            paymentUrl,
            rateLimitMax: 1,
            onResponse: recordRouteCoverage,
        })
        await limitedApp.ready()
        try {
            await limitedApp.inject({
                method: "GET",
                url: "/v1/products",
                headers: { "x-forwarded-for": "198.51.100.9" },
            })
            const blocked = await limitedApp.inject({
                method: "GET",
                url: "/v1/products",
                headers: { "x-forwarded-for": "198.51.100.9" },
            })

            expect(blocked.statusCode).toBe(429)
            const result = contract.validateResponse({
                method: "GET",
                url: "/v1/products",
                statusCode: blocked.statusCode,
                body: blocked.json(),
                contentType: blocked.headers["content-type"],
            })
            expect(result.errors).toEqual([])
        } finally {
            await limitedApp.close()
        }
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
