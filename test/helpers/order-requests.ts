import type { OrderPayload, PostOrderOptions } from "@interfaces/order-requests.ts"
import type { FastifyInstance } from "fastify"

export const ORDERS_URL = "/v1/orders"

export const CUSTOMER_AUTH = { authorization: "Bearer customer-token" }

export function orderPayload(overrides: Partial<OrderPayload> = {}): OrderPayload {
    return { productId: "prd-100", quantity: 1, customerId: "cust-test", ...overrides }
}

export function orderRequest(
    payload: OrderPayload,
    { idempotencyKey, headers = CUSTOMER_AUTH }: PostOrderOptions = {},
) {
    return {
        method: "POST" as const,
        url: ORDERS_URL,
        headers: {
            ...headers,
            ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        },
        payload,
    }
}

export function postOrder(
    app: FastifyInstance,
    payload: OrderPayload,
    options: PostOrderOptions = {},
) {
    return app.inject(orderRequest(payload, options))
}
