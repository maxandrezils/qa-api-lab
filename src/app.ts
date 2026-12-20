import { readFile } from "node:fs/promises"
import scalarFastifyApiReference from "@scalar/fastify-api-reference"
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify"
import mercurius from "mercurius"
import { parse } from "yaml"

const OPENAPI_SPEC_PATH = "openapi/catalog.yaml"

export type Product = {
    id: string
    name: string
    category: string
    price: number
    inStock: number
}

type Order = {
    id: string
    productId: string
    quantity: number
    customerId: string
    status: "authorized" | "declined"
}

export type BuildAppOptions = {
    paymentUrl?: string
    rateLimitMax?: number
    onResponse?: (request: FastifyRequest, reply: FastifyReply) => void
}

const products: Product[] = [
    { id: "prd-100", name: "Trail Boots", category: "footwear", price: 129.95, inStock: 8 },
    { id: "prd-200", name: "Ultralight Tent", category: "camping", price: 249.5, inStock: 3 },
    { id: "prd-300", name: "Thermal Flask", category: "accessories", price: 34.99, inStock: 21 },
]

function validateCreateOrder(body: unknown): {
    valid: boolean
    errors: Array<{ path: string; message: string }>
} {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { valid: false, errors: [{ path: "$", message: "Request body must be an object" }] }
    }
    const input = body as Record<string, unknown>
    const allowed = ["productId", "quantity", "customerId"]
    const unexpected = Object.keys(input).filter((key) => !allowed.includes(key))
    const errors: Array<{ path: string; message: string }> = unexpected.map((key) => ({
        path: `/${key}`,
        message: "Additional property is not allowed",
    }))
    if (
        typeof input.productId !== "string" ||
        input.productId.length < 1 ||
        input.productId.length > 64
    ) {
        errors.push({ path: "/productId", message: "Must be a string between 1 and 64 characters" })
    }
    if (
        !Number.isInteger(input.quantity) ||
        Number(input.quantity) < 1 ||
        Number(input.quantity) > 10
    ) {
        errors.push({ path: "/quantity", message: "Must be an integer between 1 and 10" })
    }
    if (
        typeof input.customerId !== "string" ||
        !/^cust-[A-Za-z0-9-]+$/.test(input.customerId) ||
        input.customerId.length > 64
    ) {
        errors.push({ path: "/customerId", message: "Must match ^cust-[A-Za-z0-9-]+$" })
    }
    return { valid: errors.length === 0, errors }
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
    const app = Fastify({ logger: false })
    if (options.onResponse) {
        const onResponse = options.onResponse
        app.addHook("onResponse", async (request, reply) => {
            onResponse(request, reply)
        })
    }
    const paymentUrl = options.paymentUrl ?? "http://localhost:8080/payments/authorize"
    const rateLimitMax = options.rateLimitMax ?? Number(process.env.RATE_LIMIT_MAX ?? 30)
    const idempotencyStore = new Map<string, { body: string; status: number; payload: Order }>()
    const requestWindows = new Map<string, number[]>()
    const orders = new Map<string, Order>()

    app.addHook("preHandler", async (request, reply) => {
        if (!request.url.startsWith("/v1/")) return
        const now = Date.now()
        const key = request.headers["x-forwarded-for"]?.toString() ?? request.ip
        const window = (requestWindows.get(key) ?? []).filter(
            (timestamp) => now - timestamp < 60_000,
        )
        if (window.length >= rateLimitMax) {
            return reply.code(429).send({
                error: "RATE_LIMITED",
                message: "Too many requests",
                retryAfterSeconds: 60,
            })
        }
        window.push(now)
        requestWindows.set(key, window)
    })

    app.get("/health", async () => ({ status: "ok", service: "catalog" }))

    app.get<{ Querystring: { category?: string } }>("/v1/products", async (request) => {
        const category = request.query.category?.toLowerCase()
        return {
            data: category ? products.filter((product) => product.category === category) : products,
        }
    })

    app.get<{ Params: { id: string } }>("/v1/products/:id", async (request, reply) => {
        const product = products.find((item) => item.id === request.params.id)
        if (!product)
            return reply.code(404).send({ error: "NOT_FOUND", message: "Product not found" })
        return { data: product }
    })

    app.post<{ Body: unknown }>("/v1/orders", async (request, reply) => {
        if (
            request.headers.authorization !== "Bearer customer-token" &&
            request.headers.authorization !== "Bearer admin-token"
        ) {
            return reply.code(401).send({ error: "UNAUTHORIZED", message: "Bearer token required" })
        }

        const idempotencyKey = request.headers["idempotency-key"]?.toString()
        if (!idempotencyKey) {
            return reply
                .code(400)
                .send({ error: "IDEMPOTENCY_KEY_REQUIRED", message: "Idempotency-Key is required" })
        }

        const validation = validateCreateOrder(request.body)
        if (!validation.valid) {
            return reply.code(400).send({
                error: "VALIDATION_ERROR",
                message: "Request body failed schema validation",
                details: validation.errors,
            })
        }

        const body = JSON.stringify(request.body)
        const existing = idempotencyStore.get(idempotencyKey)
        if (existing) {
            if (existing.body !== body) {
                return reply.code(409).send({
                    error: "IDEMPOTENCY_CONFLICT",
                    message: "Idempotency-Key was reused with a different payload",
                })
            }
            return reply.code(existing.status).send({ data: existing.payload })
        }

        const input = request.body as { productId: string; quantity: number; customerId: string }
        const product = products.find((item) => item.id === input.productId)
        if (!product)
            return reply.code(404).send({ error: "NOT_FOUND", message: "Product not found" })

        let status: "authorized" | "declined"
        try {
            const authorization = await fetch(paymentUrl, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    amount: Number((product.price * input.quantity).toFixed(2)),
                    customerId: input.customerId,
                }),
                signal: AbortSignal.timeout(2_000),
            })
            if (!authorization.ok) status = "declined"
            else {
                const payment = (await authorization.json()) as { authorized?: boolean }
                status = payment.authorized ? "authorized" : "declined"
            }
        } catch {
            status = "declined"
        }

        const order: Order = {
            id: `ord-${crypto.randomUUID().slice(0, 8)}`,
            productId: input.productId,
            quantity: input.quantity,
            customerId: input.customerId,
            status,
        }
        const responseStatus = status === "authorized" ? 201 : 422
        orders.set(order.id, order)
        idempotencyStore.set(idempotencyKey, { body, status: responseStatus, payload: order })
        return reply.code(responseStatus).send({ data: order })
    })

    app.register(mercurius, {
        graphiql: true,
        schema: `
      type Product {
        id: ID!
        name: String!
        category: String!
        price: Float!
        inStock: Int!
      }
      type Query {
        products(category: String): [Product!]!
        product(id: ID!): Product
      }
    `,
        resolvers: {
            Query: {
                products: (_: unknown, args: { category?: string }) => {
                    const category = args.category?.toLowerCase()
                    return category
                        ? products.filter((product) => product.category === category)
                        : products
                },
                product: (_: unknown, args: { id: string }) =>
                    products.find((product) => product.id === args.id) ?? null,
            },
        },
    })

    const openApiDocument = parse(await readFile(OPENAPI_SPEC_PATH, "utf8")) as Record<
        string,
        unknown
    >
    await app.register(scalarFastifyApiReference, {
        routePrefix: "/reference",
        configuration: {
            content: openApiDocument,
            pageTitle: "QA API Lab - API Reference",
        },
    })

    return app
}
