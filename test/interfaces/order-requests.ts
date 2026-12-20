export type OrderPayload = {
    productId: string
    quantity: number
    customerId: string
}

export type PostOrderOptions = {
    idempotencyKey?: string
    headers?: Record<string, string>
}
